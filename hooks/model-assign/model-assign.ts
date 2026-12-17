import { dataDir, keelHome } from "../lib/hookkit/env.ts";
import { FireLog } from "../lib/hookkit/fires.ts";
import { getField, isNonEmptyString, isRecord, textField } from "../lib/hookkit/fields.ts";
import { joinPath } from "../lib/hookkit/paths.ts";
import { SPACE_CHARS, WORD_CHARS } from "../lib/hookkit/text.ts";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isFile, isSystemError, linesFromEnd, resolveSymlinksKeepingMissingTail, tryReadText } from "../lib/hookkit/files.ts";
import { parseJson, parsePayload } from "../lib/hookkit/json.ts";
import { findToplevel } from "../lib/hookkit/repo.ts";
import { describeError, RecursionError, ValueError } from "../lib/hookkit/errors.ts";
import { readStdin } from "../lib/hookkit/stdio.ts";
import * as protocol from "../lib/hookkit/protocol.ts";
import type { Payload } from "../lib/hookkit/protocol.ts";
import { isOwnerPrompt, parseEntry } from "../lib/hookkit/transcript.ts";
import { BRIEF_SKILL_LOADED } from "../principles/delegation-cue.ts";

const HOOK = "model-assign";
const RULE = "C-dispatch";
const FORK_TYPE = "fork";
const KEEL_PLUGIN_PREFIX = "keel:";
const READ_ONLY_TYPES: ReadonlySet<string> = new Set(["explore"]);
const WORD_START = `(?<![${WORD_CHARS}])`;
const WORD_END = `(?![${WORD_CHARS}])`;
const JUDGMENT_RE = new RegExp(`${WORD_START}(?:VERDICT|NEEDS_FIXES|review-lenses)${WORD_END}`, "u");
const REQUIRED_SCRIPT_OPTIONS: ReadonlyArray<readonly [string, RegExp]> = ["model", "effort"].map((key) => [
  key, new RegExp(`${WORD_START}${key}${WORD_END}["']?[${SPACE_CHARS}]*:`, "u"),
]);
const BRIEF_HINT_MIN_CHARS = 500;
const BRIEF_HINT_OWNERS: ReadonlySet<string> = new Set(["keel:auditor", "keel:reporter", "keel:comment-reviewer"]);
const K4 = "K4";
const NOT_OWNER_BRIEF_TYPES: ReadonlySet<string> = new Set([
  ...BRIEF_HINT_OWNERS, "keel-comment-reviewer", "explore", "web-fetch", "claude-code-guide", "statusline-setup",
]);
const REVIEW_WORKFLOWS: ReadonlySet<string> = new Set(["keel:lens-review", "keel:adversarial-audit"]);
const OWNER_ORIGIN_TEXT = '"human"';
const BRIEF_SKILL_DENY_MARKER = "brief-skill-deny";
export const LOAD_BRIEF_SKILL =
  "Load /deepening-prompts (/authoring-agents for a new agent or brief form), rewrite the brief from it, then send the call again.";
const STATE_NAME_UNSAFE = new RegExp(`[^${WORD_CHARS}.-]`, "gu");
const BRIEF_HINT =
  "keel: a long agent brief - load /deepening-prompts (one-reading but loose request) or /authoring-agents " +
  "(new agent or brief form) first if not loaded this session.";
const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---/;
const OPUS = "opus";
const SONNET = "sonnet";
const HAIKU = "haiku";
const PINS_BELOW_OPUS: ReadonlyArray<string> = [HAIKU, SONNET, "inherit"];
const AUTO_MODE = "auto";
const AUTO_MODE_NEXT_STEP = "Then go on; this needs no user input.";
const PLAIN_TOOL_LIST_RE = /^[\w*:.()-]+(?:[\s,]+[\w*:.()-]+)*$/u;
const WORKFLOW_GUIDE =
  "Set opts per agent: model 'haiku' for read-only census or probing, 'sonnet' for implementation, " +
  "'opus' for review or judgment, 'fable' only for long unattended orchestration; effort 'medium' " +
  "for census and implementation, 'high' for review. Any explicit value passes.";

type Choice = readonly [value: string, why: string];

type BriefSkillState = "loaded" | "not-loaded" | "no-owner-prompt";

type AgentFile = { readonly model: string; readonly pinsEffort: boolean; readonly canEdit: boolean };

const NO_AGENT_FILE: AgentFile = { model: "", pinsEffort: false, canEdit: true };

function main(): number {
  let payload: Payload;
  try {
    payload = parsePayload(readStdin());
  } catch (error) {
    if (error instanceof ValueError) return protocol.EXIT_PASS;
    if (!(error instanceof RecursionError)) throw error;
    new FireLog(HOOK, null).append(RULE, "error", { detail: describeError(error) });
    return protocol.EXIT_PASS;
  }
  const fires = new FireLog(HOOK, getField(payload, "session_id") as string | null);
  try {
    return assignDispatch(payload, fires);
  } catch (error) {
    fires.append(RULE, "error", { detail: describeError(error) });
    return protocol.EXIT_PASS;
  }
}

function assignDispatch(payload: Payload, fires: FireLog): number {
  const name = protocol.toolName(payload);
  const toolArgs = protocol.toolInput(payload);
  const briefSkillDenial = denyOnceWithoutBriefSkill(payload, name, toolArgs, fires);
  if (briefSkillDenial !== null) return protocol.deny(briefSkillDenial);
  if (name === "workflow") return checkWorkflowScript(toolArgs, fires);
  if (name !== "agent" && name !== "task") return protocol.EXIT_PASS;
  const agentType = textField(toolArgs, "subagent_type").toLowerCase();
  const judgment = JUDGMENT_RE.test(`${textField(toolArgs, "prompt")} ${textField(toolArgs, "description")}`);
  const agentFile = readAgentFile(agentType, textField(payload, "cwd"));
  const namedModel = textField(toolArgs, "model");
  const modelChoice = namedModel === "" && agentFile.model !== ""
    ? resolvePinnedModel(agentFile, judgment)
    : resolveModel(namedModel, READ_ONLY_TYPES.has(agentType), judgment);
  const choices: Array<[string, Choice | null]> = agentType === FORK_TYPE ? [] : [
    ["model", modelChoice],
    ...(agentFile.pinsEffort ? [] : [["effort", resolveEffort(textField(toolArgs, "effort"), judgment)] as [string, Choice | null]]),
  ];
  const assigned = choices.flatMap(([key, choice]) => (choice ? [[key, choice] as const] : []));
  const hint = briefHint(payload, toolArgs, agentType, fires);
  if (assigned.length === 0) {
    fires.append(RULE, "pass");
    return hint === null ? protocol.EXIT_PASS : protocol.warn("PreToolUse", hint);
  }
  const note = assigned.map(([key, [value, why]]) => `${key} -> ${value} (${why})`).join(", ");
  if (getField(payload, "permission_mode") === AUTO_MODE) return denyForExplicitValues(toolArgs, choices, note, hint, fires);
  fires.append(RULE, "record", { detail: note });
  const values = Object.fromEntries(assigned.map(([key, [value]]) => [key, value]));
  return protocol.rewriteInput({ ...toolArgs, ...values }, note, hint);
}

function denyForExplicitValues(
  toolArgs: Payload, choices: ReadonlyArray<readonly [string, Choice | null]>, note: string, hint: string | null, fires: FireLog,
): number {
  fires.append(RULE, "deny", { detail: `auto mode: ${note}` });
  const values = choices
    .map(([key, choice]) => [key, choice ? choice[0] : textField(toolArgs, key)] as const)
    .filter(([, value]) => value !== "")
    .map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
    .join(", ");
  const text = `Issue the same Agent call again with ${values} set (${note}). Auto mode reviews the call as written, ` +
    "so a hook rewrite would be refused as unreviewed input." + (hint === null ? "" : ` ${hint}`);
  return protocol.deny(protocol.formatMessage(HOOK, "name the model and effort in the call", [[RULE, text]], AUTO_MODE_NEXT_STEP));
}

function denyOnceWithoutBriefSkill(payload: Payload, tool: string, toolArgs: Payload, fires: FireLog): string | null {
  try {
    const session = getField(payload, "session_id");
    const transcript = getField(payload, "transcript_path");
    if (!isNonEmptyString(session) || !isNonEmptyString(transcript) || !isOwnerBriefDispatch(payload, tool, toolArgs)) return null;
    if (briefSkillState(transcript) !== "not-loaded") return null;
    if (!claimSessionMarker(session, BRIEF_SKILL_DENY_MARKER)) {
      fires.append(K4, "pass", { detail: "dispatch before a brief skill loaded, after this session's one deny" });
      return null;
    }
    fires.append(K4, "deny", { detail: "dispatch before a brief skill loaded" });
    const text = "This call hands work to an agent, and this session has loaded neither /deepening-prompts nor /authoring-agents. " +
      "This deny comes once per session.";
    return protocol.formatMessage(HOOK, "load a brief skill before the first dispatch", [[K4, text]], LOAD_BRIEF_SKILL);
  } catch (error) {
    fires.append(K4, "error", { detail: describeError(error) });
    return null;
  }
}

function isOwnerBriefDispatch(payload: Payload, tool: string, toolArgs: Payload): boolean {
  if (protocol.isSubagent(payload)) return false;
  if (tool === "workflow") return !isNonEmptyString(getField(toolArgs, "resumeFromRunId")) && !REVIEW_WORKFLOWS.has(lowerText(toolArgs, "name"));
  return (tool === "agent" || tool === "task") && !NOT_OWNER_BRIEF_TYPES.has(lowerText(toolArgs, "subagent_type"));
}

function lowerText(toolArgs: Payload, key: string): string {
  const value = getField(toolArgs, key);
  return typeof value === "string" ? value.toLowerCase() : "";
}

function briefSkillState(transcriptPath: string): BriefSkillState {
  try {
    return judgeBriefSkillLines(linesFromEnd(transcriptPath));
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOENT") return "no-owner-prompt";
    throw error;
  }
}

function judgeBriefSkillLines(lines: Iterable<string>): BriefSkillState {
  let ownerPromptSeen = false;
  for (const line of lines) {
    if (BRIEF_SKILL_LOADED.test(line)) return "loaded";
    if (!ownerPromptSeen && line.includes(OWNER_ORIGIN_TEXT)) {
      const entry = parseEntry(line);
      ownerPromptSeen = entry !== null && getField(entry, "isSidechain") !== true && isOwnerPrompt(entry);
    }
  }
  return ownerPromptSeen ? "not-loaded" : "no-owner-prompt";
}

function briefHint(payload: Payload, toolArgs: Payload, agentType: string, fires: FireLog): string | null {
  const session = textField(payload, "session_id");
  if (session === "" || protocol.isSubagent(payload) || BRIEF_HINT_OWNERS.has(agentType)) return null;
  if (textField(toolArgs, "prompt").length < BRIEF_HINT_MIN_CHARS) return null;
  try {
    if (!claimSessionMarker(session, "brief-hint")) return null;
  } catch (error) {
    if (!isSystemError(error)) throw error;
    return null;
  }
  fires.append(RULE, "warn", { detail: "long brief skill hint" });
  return BRIEF_HINT;
}

function claimSessionMarker(session: string, name: string): boolean {
  const marker = joinPath(dataDir(), "state", "keel", "sessions", `${session.replace(STATE_NAME_UNSAFE, "_")}.${name}`);
  mkdirSync(dirname(marker), { recursive: true });
  try {
    writeFileSync(marker, "", { flag: "wx" });
  } catch (error) {
    if (isSystemError(error) && error.code === "EEXIST") return false;
    throw error;
  }
  return true;
}

function resolveModel(model: string, readOnlyType: boolean, judgment: boolean): Choice | null {
  const named = model.trim().toLowerCase();
  const namesHaiku = named.includes(HAIKU);
  if (named !== "" && !namesHaiku) return null;
  if (judgment) return [OPUS, "judgment marker"];
  if (namesHaiku) return readOnlyType ? null : [SONNET, "floor"];
  return readOnlyType ? [HAIKU, "read-only type"] : [SONNET, "default"];
}

function resolvePinnedModel(agentFile: AgentFile, judgment: boolean): Choice | null {
  const pinned = agentFile.model;
  if (judgment) return PINS_BELOW_OPUS.some((name) => pinned.includes(name)) ? [OPUS, "judgment marker"] : null;
  if (pinned.includes(HAIKU) && agentFile.canEdit) return [SONNET, "floor"];
  return null;
}

function resolveEffort(effort: string, judgment: boolean): Choice | null {
  if (effort !== "") return null;
  return judgment ? ["high", "judgment marker"] : ["medium", "default"];
}

function checkWorkflowScript(toolArgs: Payload, fires: FireLog): number {
  if (isNonEmptyString(getField(toolArgs, "resumeFromRunId"))) return protocol.EXIT_PASS;
  const script = workflowScript(toolArgs);
  if (!script || !script.includes("agent(")) return protocol.EXIT_PASS;
  const missing = REQUIRED_SCRIPT_OPTIONS.filter(([, pattern]) => !pattern.test(script)).map(([key]) => key);
  if (missing.length === 0) {
    fires.append(RULE, "pass");
    return protocol.EXIT_PASS;
  }
  fires.append(RULE, "deny", { detail: `workflow script names no ${missing.join("/")}` });
  let text = `The agent() calls name no opts.${missing.join(" / opts.")}, so every agent inherits main's. ${WORKFLOW_GUIDE}`;
  const scriptPath = getField(toolArgs, "scriptPath");
  if (isNonEmptyString(scriptPath)) text += ` Edit ${scriptPath} and invoke it again.`;
  return protocol.deny(protocol.formatMessage(HOOK, "workflow agents need a model and an effort", [[RULE, text]]));
}

function readAgentFile(agentType: string, cwd: string): AgentFile {
  const path = agentType ? agentFilePath(agentType, cwd) : null;
  if (path === null) return NO_AGENT_FILE;
  const frontmatter = FRONTMATTER_RE.exec(readFileSync(path, "utf8"))?.[1];
  if (frontmatter === undefined) return NO_AGENT_FILE;
  return {
    model: (frontmatterField(frontmatter, "model") ?? "").toLowerCase(),
    pinsEffort: frontmatterField(frontmatter, "effort") !== null,
    canEdit: toolsCanEdit(frontmatterField(frontmatter, "tools")),
  };
}

function agentFilePath(agentType: string, cwd: string): string | null {
  if (agentType.startsWith(KEEL_PLUGIN_PREFIX)) {
    return existingFile([joinPath(keelHome(), "agents", `${agentType.slice(KEEL_PLUGIN_PREFIX.length)}.md`)]);
  }
  const separator = agentType.indexOf(":");
  if (separator !== -1) {
    const agentName = agentType.slice(separator + 1);
    return existingFile(pluginInstallPaths(agentType.slice(0, separator)).map((root) => joinPath(root, "agents", `${agentName}.md`)));
  }
  const projectAgents = projectDirectories(cwd).map((directory) => joinPath(directory, ".claude", "agents", `${agentType}.md`));
  return existingFile([...projectAgents, joinPath(dataDir(), "agents", `${agentType}.md`)]);
}

function projectDirectories(cwd: string): string[] {
  const toplevel = cwd === "" ? null : findToplevel(cwd);
  if (toplevel === null) return [];
  const directories: string[] = [];
  let directory = resolveSymlinksKeepingMissingTail(cwd);
  while (directory !== toplevel && directory.startsWith(`${toplevel}/`)) {
    directories.push(directory);
    directory = dirname(directory);
  }
  return [...directories, toplevel];
}

function pluginInstallPaths(plugin: string): string[] {
  const text = tryReadText(joinPath(dataDir(), "plugins", "installed_plugins.json"));
  if (text === null) return [];
  let record: unknown;
  try {
    record = parseJson(text);
  } catch (error) {
    if (error instanceof ValueError || error instanceof RecursionError) return [];
    throw error;
  }
  const plugins = isRecord(record) ? getField(record, "plugins") : null;
  if (!isRecord(plugins)) return [];
  return Object.entries(plugins)
    .filter(([key]) => key.split("@")[0] === plugin)
    .flatMap(([, installs]) => (Array.isArray(installs) ? installs : []))
    .map((install) => (isRecord(install) ? getField(install, "installPath") : null))
    .filter(isNonEmptyString);
}

function existingFile(paths: readonly string[]): string | null {
  return paths.find(isFile) ?? null;
}

function toolsCanEdit(tools: string | null): boolean {
  if (tools === null || !PLAIN_TOOL_LIST_RE.test(tools)) return true;
  return tools.toLowerCase().split(/[\s,]+/u).some((tool) => protocol.FILE_EDIT_TOOLS.has(tool.split("(")[0] ?? ""));
}

function frontmatterField(frontmatter: string, key: string): string | null {
  const line = new RegExp(`(?<![^\\n])${key}[${SPACE_CHARS}]*:(.*)`, "u").exec(frontmatter);
  return line ? (line[1] ?? "").trim() : null;
}

function workflowScript(toolArgs: Payload): string | null {
  const script = getField(toolArgs, "script");
  const scriptPath = getField(toolArgs, "scriptPath");
  if (typeof script === "string") return script;
  if (typeof scriptPath !== "string" || !isFile(scriptPath)) return null;
  return readFileSync(scriptPath, "utf8");
}

if (import.meta.main) process.exitCode = main();
