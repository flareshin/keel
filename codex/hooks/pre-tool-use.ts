import { readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname } from "node:path";
import { expandUser, glob } from "../../hooks/lib/hookkit/paths.ts";
import { splitlines, trimSpace } from "../../hooks/lib/hookkit/text.ts";
import { steps } from "../../hooks/lib/hookkit/steps.ts";
import { resolveDirectory } from "../../hooks/lib/hookkit/variables.ts";
import { writeTargets } from "../../hooks/lib/hookkit/writes.ts";
import { run } from "../../hooks/lib/hookkit/subprocess.ts";
import type { CompletedProcess } from "../../hooks/lib/hookkit/subprocess.ts";
import { isGitHostingWrite } from "../../hooks/ship-gate/mcp-writes.ts";
import { decodeStrict } from "../../measure/lib/measurekit/files.ts";
import { emit } from "../lib/command.ts";
import type { CommandResult } from "../lib/command.ts";
import { completeEdit, HOOK_CALLER_FRAMES, validateUpdate } from "../lib/config_policy.ts";
import { readText } from "../lib/files.ts";
import { asciiJson, isJsonObject, parseHookJson } from "../lib/json.ts";
import type { JsonValue } from "../lib/json.ts";
import { childPath, hasGlobMagic, isStrictAncestor, pathExists, resolvePath } from "../lib/paths.ts";
import { Refusal, refusalMessage } from "../lib/refusal.ts";

const KEEL = dirname(dirname(dirname(resolvePath(import.meta.filename))));
const GUARD_TIMEOUT_SECONDS = 35;
const GUARDED_TOOLS = ["Bash", "Edit", "Write"];
const PATCH_PREFIXES = ["*** Add File: ", "*** Update File: ", "*** Delete File: ", "*** Move to: "];
const HUNK_HEADER = "@@";
const END_OF_FILE_MARKER = "*** End of File";
const HUNK_LINE_PREFIXES = [" ", "+", "-"];
const BLANK_CONTEXT_LINE = " ";
const ADAPTER_FILES = ["AGENTS.md", "hooks.json", "keel-codex-state.json"];
const SKILL_REGISTRY_FILES = ["keel-codex-skills.json", "keel-codex-skills.lock"];
const SESSION_FOLDERS = ["sessions", "archived_sessions"];
const GLOB_MARKERS = ["*", "?", "["];

export interface Call {
  tool_name: string;
  tool_input: Record<string, unknown>;
  [field: string]: unknown;
}

export type GuardRunner = (command: readonly string[], input: string) => CompletedProcess;

export function main(readInput: () => Buffer, runner: GuardRunner = spawnGuard): CommandResult {
  try {
    const calls = normalize(parseHookJson(decodeStrict(readInput(), "stdin")));
    const contexts: string[] = [];
    for (const call of calls) {
      if (isGitHostingWrite(call.tool_name)) {
        contexts.push(...runGuard("ship-gate", call, runner));
        continue;
      }
      protectAdapter(call);
      contexts.push(...runGuard("git-guard", call, runner));
      if (call.tool_name === "Bash") contexts.push(...runGuard("ship-gate", call, runner));
    }
    if (contexts.length === 0) return { code: 0, stdout: "", stderr: "" };
    const output = { hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: contexts.join("\n") } };
    return { code: 0, stdout: JSON.stringify(output) + "\n", stderr: "" };
  } catch (error) {
    const message = refusalMessage(error);
    if (message === null) throw error;
    const decision = {
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `keel Codex guard: ${message}` },
    };
    return { code: 0, stdout: JSON.stringify(decision) + "\n", stderr: "" };
  }
}

export function normalize(payload: unknown): Call[] {
  if (!isJsonObject(payload)) throw new Refusal("payload must be an object");
  const name = payload["tool_name"];
  const tool = payload["tool_input"];
  if (!isJsonObject(tool)) throw new Refusal("tool_input must be an object");
  if (typeof name === "string" && isGitHostingWrite(name)) return [payload as Call];
  if (typeof name === "string" && GUARDED_TOOLS.includes(name)) {
    if (name === "Bash" && typeof tool["command"] !== "string") throw new Refusal("Bash command is missing");
    return [payload as Call];
  }
  if (name !== "apply_patch") throw new Refusal(`unsupported guarded tool: ${typeof name === "string" ? name : JSON.stringify(name)}`);
  const patch = tool["command"];
  if (typeof patch !== "string") throw new Refusal("apply_patch command is missing");
  const calls: Call[] = [];
  let path: string | null = null;
  let hunks: string[][] = [];
  let anchors: string[] = [];
  let endsAtEndOfFile = false;
  for (const line of splitlines(patch)) {
    const prefix = PATCH_PREFIXES.find((item) => line.startsWith(item));
    if (prefix !== undefined) {
      if (path !== null) calls.push(editCall(payload, path, hunks, anchors, !endsAtEndOfFile));
      path = line.slice(prefix.length);
      hunks = [];
      anchors = [];
      endsAtEndOfFile = false;
    } else if (line.startsWith(HUNK_HEADER)) {
      hunks.push([]);
      anchors.push(trimSpace(line.slice(HUNK_HEADER.length)));
    } else if (HUNK_LINE_PREFIXES.some((item) => line.startsWith(item))) {
      if (hunks.length === 0) {
        hunks.push([]);
        anchors.push("");
      }
      hunks.at(-1)?.push(line);
    } else if (line === END_OF_FILE_MARKER) {
      endsAtEndOfFile = true;
    } else if (line === "" && hunks.length > 0) {
      hunks.at(-1)?.push(BLANK_CONTEXT_LINE);
    }
  }
  if (path !== null) calls.push(editCall(payload, path, hunks, anchors, !endsAtEndOfFile));
  if (calls.length === 0) throw new Refusal("apply_patch has no recognized file operations");
  return calls;
}

function editCall(payload: Record<string, unknown>, path: string, hunks: string[][], anchors: string[], replayable: boolean): Call {
  const lines = hunks.flat();
  const added = lines.filter((line) => line.startsWith("+")).map((line) => line.slice(1));
  const removed = lines.filter((line) => line.startsWith("-")).map((line) => line.slice(1));
  const tool_input = { file_path: path, content: added.join("\n"), keel_removed: removed.join("\n"), keel_partial: true, keel_hunks: replayable ? hunks : [], keel_anchors: replayable ? anchors : [] };
  return { ...payload, tool_name: "Write", tool_input };
}

export function protectAdapter(call: Call, accountHome: string = userInfo().homedir): void {
  const home = expandUser("~");
  const profile = resolvePath(process.env["KEEL_CODEX_HOME"] ?? childPath(home, ".codex"));
  const agentsHome = resolvePath(process.env["KEEL_AGENTS_HOME"] ?? childPath(home, ".agents"));
  const protectedPaths = new Set([
    ...ADAPTER_FILES.map((name) => resolvePath(childPath(profile, name))),
    ...SKILL_REGISTRY_FILES.map((name) => resolvePath(childPath(agentsHome, name))),
  ]);
  const defaultProfile = childPath(accountHome, ".codex");
  const records = new Set([profile, defaultProfile].flatMap((root) => SESSION_FOLDERS.map((name) => resolvePath(childPath(root, name)))));
  const config = resolvePath(childPath(profile, "config.toml"));
  const cwd = workingDirectory(call);
  if (call.tool_name === "Bash") {
    protectShell(call.tool_input["command"] as string, cwd, new Set([...protectedPaths, config]), records);
    return;
  }
  const path = resolvePath(childPath(cwd, filePathOf(call.tool_input)));
  protectRecords(path, records);
  if (protectedPaths.has(path)) {
    throw new Refusal(`generated Codex configuration must be changed through codex/bin/link: ${path}`);
  }
  if (path === config) {
    const candidate = completeEdit(path, call.tool_input);
    validateUpdate(pathExists(path) ? readText(path) : "", candidate, HOOK_CALLER_FRAMES);
  }
}

function workingDirectory(call: Call): string {
  const cwd = call["cwd"];
  if (cwd === undefined || cwd === null || cwd === "") return process.cwd();
  if (typeof cwd !== "string") throw new Refusal("cwd must be a string");
  return cwd;
}

function filePathOf(tool: Record<string, unknown>): string {
  const filePath = Object.hasOwn(tool, "file_path") ? tool["file_path"] : "";
  if (typeof filePath !== "string") throw new TypeError(`file_path must be a string, not ${typeof filePath}`);
  return filePath;
}

function protectRecords(path: string, roots: ReadonlySet<string>): void {
  for (const root of roots) {
    if (path === root || isStrictAncestor(root, path) || isStrictAncestor(path, root)) {
      throw new Refusal("Codex session provenance is read-only to agent tools");
    }
  }
}

function protectShell(command: string, cwd: string, protectedPaths: ReadonlySet<string>, records: ReadonlySet<string>): void {
  for (const step of steps(command, cwd)) {
    const targets = writeTargets(step.command);
    for (const target of [...targets.written, ...targets.removed]) {
      const path = resolvePath(resolveDirectory(step.directory, target, step.expansion));
      protectRecords(shellTargetPrefix(path), records);
      if (hasGlobMagic(path)) {
        for (const matched of glob(path)) protectRecords(resolvePath(matched), records);
      }
      if (protectedPaths.has(path) || Array.from(protectedPaths).some((item) => isStrictAncestor(path, item))) {
        throw new Refusal("shell config edits cannot be verified; use codex/bin/config --file <complete TOML>");
      }
    }
  }
}

function shellTargetPrefix(path: string): string {
  let prefix = "";
  for (const part of path.split("/").filter((item) => item !== "")) {
    if (GLOB_MARKERS.some((marker) => part.includes(marker))) return prefix === "" ? "/" : prefix;
    prefix += "/" + part;
  }
  return path;
}

function guardCommand(name: string): string[] {
  return [process.execPath, childPath(KEEL, `hooks/${name}/${name}.ts`)];
}

function spawnGuard(command: readonly string[], input: string): CompletedProcess {
  return run(command, GUARD_TIMEOUT_SECONDS, { input });
}

export function runGuard(name: string, call: Record<string, unknown>, runner: GuardRunner = spawnGuard): string[] {
  const completed = runner(guardCommand(name), asciiJson(call as JsonValue));
  if (completed.returncode !== 0) throw new Refusal(trimSpace(completed.stderr) || `${name} exited ${completed.returncode}`);
  if (trimSpace(completed.stdout) === "") return [];
  const output = parseHookJson(completed.stdout);
  if (!isJsonObject(output)) throw new Refusal(`${name} returned a non-object response`);
  const specific = Object.hasOwn(output, "hookSpecificOutput") ? output["hookSpecificOutput"] : {};
  if (!isJsonObject(specific)) throw new Refusal(`${name} returned invalid hook output`);
  const context = Object.hasOwn(specific, "additionalContext") ? specific["additionalContext"] : null;
  if (context !== null && typeof context !== "string") throw new Refusal(`${name} returned invalid context`);
  return context === null || context === "" ? [] : [context];
}

if (import.meta.main) {
  emit(main(() => readFileSync(0)));
}
