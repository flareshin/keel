import { closeSync, existsSync, mkdirSync, openSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname as pathDirname } from "node:path";
import * as contract from "../lib/hookkit/contract.ts";
import * as protocol from "../lib/hookkit/protocol.ts";
import type { Payload } from "../lib/hookkit/protocol.ts";
import { basename, joinPath, normalizePath } from "../lib/hookkit/paths.ts";
import { FieldTypeError, getField, isNonEmptyString, isRecord, jsonTypeName, textField } from "../lib/hookkit/fields.ts";
import { arraysEqual, partition, trimSpace, truncate, WORD_BOUNDARY, WORD_CHARS } from "../lib/hookkit/text.ts";
import { compareCodePoints } from "../../measure/lib/measurekit/json.ts";
import { isFile } from "../lib/hookkit/files.ts";
import { decodeStrict, splitLines } from "../../measure/lib/measurekit/files.ts";
import { firesLogName } from "../../measure/lib/measurekit/fireslog.ts";
import { shlexQuote } from "../../measure/lib/measurekit/shlex.ts";
import { parseJson } from "../lib/hookkit/json.ts";
import { AttributeError, describeError, pythonTypeName, RecursionError, ValueError } from "../lib/hookkit/errors.ts";
import { readStdin, writeStderr } from "../lib/hookkit/stdio.ts";
import {
  attachedGhRepo, configKey, configOverrides, dashedGitSubcommand, GH_REPO_OPTIONS, ghSubcommandArgv, gitDirectory, gitSubcommandIndex,
  interpretPush, isConfigRead, nextWord, routesPushes,
} from "../lib/hookkit/gitargs.ts";
import { RUN_TIME_WORD_RE } from "../lib/hookkit/commands.ts";
import type { SimpleCommand } from "../lib/hookkit/commands.ts";
import { SHELLS } from "../lib/hookkit/parser.ts";
import { namesLiteralAbsoluteDirectory, shellMayBeElsewhere } from "../lib/hookkit/shell-location.ts";
import { steps } from "../lib/hookkit/steps.ts";
import type { Step } from "../lib/hookkit/steps.ts";
import { appendRecord, dataDir, iso, stateDir, utcNow } from "../../lib/evidence/env.ts";
import * as autoMerge from "../../lib/evidence/auto_merge.ts";
import * as compileCache from "../../lib/evidence/compile-cache.ts";
import * as gc from "../../lib/evidence/gc.ts";
import * as gitcmd from "../../lib/evidence/gitcmd.ts";
import * as pushDestination from "../../lib/evidence/push_destination.ts";
import * as registry from "../../lib/evidence/registry.ts";
import { EvidenceTooDeepError } from "../../lib/evidence/store.ts";
import type { GatedRepo } from "../../lib/evidence/registry.ts";
import { runCaptured } from "../../lib/evidence/subprocess.ts";
import * as verify from "../../lib/evidence/verify.ts";
import type { Reason } from "../../lib/evidence/verify.ts";
import { judgeStop } from "./stop-turn.ts";
import * as mcpWrites from "./mcp-writes.ts";
import { parsePullRequestUrl } from "./pull-url.ts";

const HOOK = "ship-gate";
const FIRES_DETAIL_LIMIT = 200;
const F_IRREVERSIBLE = verify.F_IRREVERSIBLE;
const DECISION_HINT = new RegExp(`${WORD_BOUNDARY}(git|gh|push|merge)${WORD_BOUNDARY}`, "u");
const PUSH_OR_MERGE_WORD = new RegExp(`${WORD_BOUNDARY}(push|merge(?!-base${WORD_BOUNDARY}))${WORD_BOUNDARY}`, "u");
const PUSH_OR_MERGE_WORDS: ReadonlySet<string> = new Set(["push", "merge"]);
const PUSH_OR_MERGE_WITHOUT_THE_WORD = new RegExp(
  `${WORD_BOUNDARY}send-pack${WORD_BOUNDARY}|(?<![${WORD_CHARS}.-])merges(?![${WORD_CHARS}.-])|(?<![${WORD_CHARS}.])git/refs${WORD_BOUNDARY}`,
  "u",
);
const PUSHES_OUTSIDE_GIT_PUSH: ReadonlySet<string> = new Set(["send-pack", "http-push"]);
const QUOTING = /['"\\]/g;
const PULL_MERGE_ENDPOINT = /\/pulls\/[^/]+\/merge\/?(?=\n?$)/u;
const BRANCH_MERGE_ENDPOINT = /\/merges\/?(?:\?|(?=\n?$))/u;
const REF_ENDPOINT = /(?:^|\/)git\/refs(?:\/|\?|(?=\n?$))/u;
const GRAPHQL_BRANCH_CHANGE = new RegExp(
  `${WORD_BOUNDARY}(?:mergePullRequest|mergeBranch|enablePullRequestAutoMerge|createRef|updateRefs?|deleteRef)${WORD_BOUNDARY}`,
  "u",
);
const GH_API_METHOD_OPTIONS: ReadonlySet<string> = new Set(["-X", "--method"]);
const GH_API_FIELD_OPTIONS: readonly string[] = ["-f", "-F", "--field", "--raw-field"];
const GH_API_BODY_OPTIONS: readonly string[] = [...GH_API_FIELD_OPTIONS, "--input"];
const READ_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD"]);
const GH_API_CALL = new RegExp(`${WORD_BOUNDARY}gh${WORD_BOUNDARY}.*${WORD_BOUNDARY}api${WORD_BOUNDARY}`, "u");
const URL_ORIGIN = /^[a-z][a-z0-9+.-]*:\/\/[^/]*/iu;
const QUERY_OR_FRAGMENT = /[?#][\s\S]*$/u;
const ENTERPRISE_REST_PREFIX = ["api", "v3"];
const GRAPHQL_ENDPOINTS: readonly string[][] = [["graphql"], ["api", "graphql"]];
const REPO_SCOPE = "repos";
const REPO_ID_SCOPE = "repositories";
const OWNER_REPO_PLACEHOLDERS: readonly string[][] = [["{owner}", "{repo}"], [":owner", ":repo"]];
const PLACEHOLDER_SIGN = /^:|[{}]/u;
const UNREADABLE_SEGMENT = /^\.{1,2}$|%/u;
const ANY_SEGMENT = "*";
const DISCUSSION_ENDPOINTS: readonly string[][] = [
  "issues", "issues/*", "issues/*/comments", "issues/comments/*", "issues/*/labels", "issues/*/labels/*",
  "issues/*/assignees", "issues/*/reactions", "issues/*/reactions/*", "issues/comments/*/reactions",
  "issues/comments/*/reactions/*", "labels", "labels/*", "pulls/*/comments", "pulls/*/comments/*/replies",
  "pulls/comments/*", "pulls/comments/*/reactions", "pulls/comments/*/reactions/*",
].map((pattern) => pattern.split("/"));
const DISCUSSION_MUTATIONS: ReadonlySet<string> = new Set([
  "addComment", "updateIssueComment", "deleteIssueComment", "addReaction", "removeReaction", "addLabelsToLabelable",
  "removeLabelsFromLabelable", "clearLabelsFromLabelable", "addAssigneesToAssignable", "removeAssigneesFromAssignable",
  "createIssue", "updateIssue", "closeIssue", "reopenIssue", "minimizeComment", "unminimizeComment",
]);
const GRAPHQL_QUERY_FIELD = "query";
const TYPED_FIELD_OPTIONS: ReadonlySet<string> = new Set(["-F", "--field"]);
const FILE_VALUE_SIGN = "@";
const GRAPHQL_TOKEN = /"""(?:\\"""|[\s\S])*?"""|"(?:[^"\\]|\\.)*"|#[^\n\r]*|\.\.\.|[_A-Za-z][_0-9A-Za-z]*|[^\s,]/gu;
const GRAPHQL_NAME = /^[_A-Za-z]/u;
const GRAPHQL_OPERATION_KEYWORDS: ReadonlySet<string> = new Set(["query", "mutation", "subscription", "fragment"]);
const GRAPHQL_MUTATION = "mutation";
const GRAPHQL_SPREAD = "...";
const GRAPHQL_DIRECTIVE = "@";
const GRAPHQL_ALIAS = ":";
const GRAPHQL_UNCLOSED_STRING = '"';
const GH_API_VALUE_OPTIONS: ReadonlySet<string> = new Set([
  ...GH_API_METHOD_OPTIONS, ...GH_API_BODY_OPTIONS, "-H", "--header", "-q", "--jq", "-t", "--template", "--hostname", "-p", "--preview",
  "--cache",
]);
const URL_FORM = /^[^/]*:/u;
const PROGRAMS_THAT_MAY_PUSH: ReadonlySet<string> = new Set(["git", "gh", ...SHELLS]);
export const ARGV_FORWARDERS: ReadonlySet<string> = new Set([
  "xargs", "parallel", "env", "sudo", "exec", "nice", "nohup", "time", "timeout", "gtimeout", "command",
]);
const XARGS = "xargs";
const XARGS_FLAGS: ReadonlySet<string> = new Set([
  "-0", "-o", "-p", "-r", "-t", "-x", "--null", "--interactive", "--no-run-if-empty", "--verbose", "--exit", "--open-tty",
  "--show-limits",
]);
const XARGS_VALUE_OPTIONS: ReadonlySet<string> = new Set([
  "-a", "-d", "-E", "-I", "-J", "-L", "-n", "-P", "-R", "-S", "-s", "--arg-file", "--delimiter", "--max-args", "--max-procs",
  "--max-chars", "--process-slot-var",
]);
const XARGS_ATTACHED_VALUE_OPTIONS: ReadonlySet<string> = new Set(["-e", "-i", "-l", "--eof", "--replace", "--max-lines"]);
const XARGS_REPLACE_OPTIONS: ReadonlySet<string> = new Set(["-I", "-J"]);
const XARGS_SHORT_REPLACE = "-i";
const XARGS_REPLACE = "--replace";
const XARGS_DEFAULT_REPLACE = "{}";
const GIT_SUBCOMMANDS_THAT_ONLY_READ: ReadonlySet<string> = new Set([
  "log", "show", "cat-file", "rev-parse", "rev-list", "diff", "diff-tree", "ls-files", "ls-tree", "blame", "merge-base",
  "name-rev", "describe", "show-ref", "for-each-ref", "shortlog", "cherry", "status",
]);
const PR_VIEW_FIELDS ="statusCheckRollup,baseRefName";
const FAILED_CHECKS: ReadonlySet<string> = new Set(["FAILURE", "CANCELLED", "TIMED_OUT", "ERROR", "STARTUP_FAILURE", "ACTION_REQUIRED"]);
const PENDING_CHECKS: ReadonlySet<string> = new Set(["IN_PROGRESS", "QUEUED", "PENDING", "EXPECTED", "WAITING", "REQUESTED"]);
export const GH_TIMEOUT_SECONDS = 12;
const GC_INTERVAL_SECONDS = 24 * 3600;
const MERGE_VALUE_FLAGS: ReadonlySet<string> = new Set(["-A", "--author-email", "-b", "--body", "-F", "--body-file", "-t", "--subject"]);
const REPOINTING_OPTIONS: ReadonlySet<string> = new Set(["--git-dir", "--work-tree"]);
const REPOINTING_VARIABLES = ["GIT_DIR", "GIT_WORK_TREE"];
const GH_DEFAULT_VIEW_OPTIONS: ReadonlySet<string> = new Set(["-v", "--view"]);
const RECURSION_LEAVING_SUBMODULES_UNPUSHED: ReadonlySet<string> = new Set(["check", "no", "false", "off", "0"]);
const CONFIG_VARIABLE_PREFIX = "GIT_CONFIG";
const REMOTE_EDITS: ReadonlySet<string> = new Set(["set-url", "add", "rename"]);
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const HEAD = "HEAD";
const K1 = verify.K1;
const RISK = verify.RISK;
const TAG_REF_PREFIX = pushDestination.TAG_REF_PREFIX;
const PLAIN_BRANCH_NAME = /^[A-Za-z0-9_][A-Za-z0-9._/-]*$/;
const UNSEEN_SHELL_MOVE = "an earlier step may move the shell in a way the gate cannot follow (eval, builtin, source, a function)";
const RUN_FROM_THE_CLONE = "run it from inside the clone it pushes or merges (`cd <clone>` or `git -C <clone>`), then retry";

export class GateError extends Error {
  override name = "GateError";
  readonly nextStep: string | null;

  constructor(message: string, nextStep: string | null = null) {
    super(message);
    this.nextStep = nextStep;
  }
}

class NotAClone extends GateError {}

export class UnclearTarget extends Error {
  override name = "UnclearTarget";
  readonly addedWords: string[];

  constructor(why: string, addedWords: readonly string[] = []) {
    super(why);
    this.addedWords = [...addedWords];
  }
}

export interface Refspec {
  source: string;
  destination: string | null;
}

export interface Push {
  kind: "push";
  workdir: string;
  words: string[];
  remote: string | null;
  refspecs: Refspec[];
  deletedRefs: string[];
  deletesOnly: boolean;
  tagsOnly: boolean;
  wholeRepo: boolean;
  dryRun: boolean;
  recurseSubmodules: string | null;
}

export interface Merge {
  kind: "merge";
  workdir: string;
  words: string[];
  selector: string | null;
  repoFlag: string | null;
  repoEnv: string | null;
  auto: boolean;
  matchHead: string | null;
}

export interface Unattributable {
  kind: "unattributable";
  workdir: string;
  words: string[];
  why: string;
  userCommand: string | null;
}

export interface PrCreate {
  kind: "prCreate";
  workdir: string;
  words: string[];
}

export type GhApiTarget =
  | { kind: "named"; key: string }
  | { kind: "ghDefault"; ghRepoEnv: string | null }
  | { kind: "unknown"; why: string };

export interface GhApiWrite {
  kind: "ghApiWrite";
  workdir: string;
  words: string[];
  endpoint: string;
  target: GhApiTarget;
}

export type Action = Push | Merge | Unattributable | PrCreate | GhApiWrite;
type Environment = Map<string, string>;
type Where = Record<string, unknown>;
type Target = [repoRoot: string, repoKey: string | null, row: GatedRepo | null];

export function pushSources(push: Push): string[] {
  return push.refspecs.map((spec) => spec.source);
}

class Report {
  readonly session: string;
  readonly event: string;
  readonly blocks: string[] = [];
  readonly context: string[] = [];
  private readonly landings: autoMerge.Landing[] = [];

  constructor(payload: Payload, event: string) {
    const session = getField(payload, "session_id");
    this.session = isNonEmptyString(session) ? session : "-";
    this.event = event;
  }

  deny(reasons: readonly Reason[], summary: string, hint: string | null, where: Where = {}): void {
    this.logEach(reasons, "deny", where);
    this.blocks.push(denyMessage(summary, reasons, hint));
  }

  warn(reasons: readonly Reason[], summary: string, where: Where = {}): void {
    this.logEach(reasons, "warn", where);
    this.context.push(message(summary, reasons));
  }

  passed(repo: string | null, where: Where = {}): void {
    this.fire(RISK, "pass", { repo, ...where });
  }

  record(detail: string, where: Where = {}): void {
    this.fire(K1, "record", { detail, ...where });
  }

  decide(outgoing: autoMerge.OutgoingToTarget, summary: string, hint: string): void {
    const decision = verify.judge(outgoing);
    const { repoKey: repo, head, mergeBase: base } = outgoing;
    const where = { head, base, risk: decision.riskClass, root_run_id: decision.rootRunId, files: decision.files, lines: decision.lines };
    if (decision.ok) {
      this.passed(repo, { detail: decision.k3Waiver ? "K3 waived: " + decision.k3Waiver : null, ...where });
      const landing = autoMerge.landingWithoutApproval(outgoing, decision, this.session);
      if (landing !== null) this.landings.push(landing);
      return;
    }
    this.deny(decision.reasons, `${summary} (risk ${decision.riskClass || "none"})`, hint, { repo, ...where });
  }

  contractMiss(missing: string[], payload: Payload): void {
    this.fire(K1, contract.OUTCOME, { detail: contract.missDetail(payload, missing) });
  }

  error(error: unknown, failClosed: boolean, hint: string | null, repo: string | null = null, nextStep: string | null = null): void {
    const detail = describeError(error);
    if (failClosed) {
      const reasons = [...(nextStep === null ? [] : [{ ruleId: K1, text: "next step: " + nextStep }]), { ruleId: K1, text: detail }];
      this.blocks.push(denyMessage("internal error; failing closed for a gated repo", reasons, hint));
    }
    this.fire(K1, "error", { repo, detail });
  }

  emit(): number {
    if (this.blocks.length > 0) return protocol.deny(backslashReplaced(this.blocks.join("\n\n")));
    this.recordLandingsWithoutApproval();
    if (this.context.length > 0) return protocol.warn(this.event, this.context.join("\n"));
    return protocol.EXIT_PASS;
  }

  private recordLandingsWithoutApproval(): void {
    for (const landing of this.landings) {
      const written = autoMerge.record(landing);
      if (written !== null) this.record(`auto_merge ${written.evidence_id}`, { repo: landing.repo, head: landing.head });
    }
  }

  private logEach(reasons: readonly Reason[], outcome: string, where: Where): void {
    const firstText = new Map<string, string>();
    for (const reason of reasons) if (!firstText.has(reason.ruleId)) firstText.set(reason.ruleId, reason.text);
    for (const [ruleId, text] of firstText) this.fire(ruleId, outcome, { detail: text, ...where });
  }

  private fire(ruleId: string, outcome: string, where: Where): void {
    const line: Record<string, unknown> = { ts: iso(utcNow()), rule_id: ruleId, hook: HOOK, outcome, session: this.session };
    for (const [key, value] of Object.entries(where)) {
      if (value !== null && value !== undefined && value !== "") line[key] = value;
    }
    if (typeof line["detail"] === "string") line["detail"] = truncate(line["detail"], FIRES_DETAIL_LIMIT);
    appendRecord(firesLogName(this.session, dataDir()), line);
  }
}

function backslashReplaced(text: string): string {
  return text.replace(LONE_SURROGATE, (surrogate) => "\\u" + surrogate.charCodeAt(0).toString(16).padStart(4, "0"));
}

function main(): number {
  const raw = readStdin();
  try {
    return dispatch(parseJson(raw));
  } catch (error) {
    return failClosedIfGuarded(raw, error);
  }
}

function dispatch(payload: unknown): number {
  if (!isRecord(payload)) {
    throw new AttributeError(`'${pythonTypeName(payload)}' object has no attribute 'get'`);
  }
  const eventField = getField(payload, "hook_event_name");
  const event = typeof eventField === "string" ? eventField : "";
  if (event === "Stop") return judgeStop(payload);
  const report = new Report(payload, event);
  if (event === "PreToolUse") guardTool(payload, report);
  else if (event === "PreSkillShellCommand" && getField(payload, "tool_name") === "Bash") guardBash(payload, report);
  return report.emit();
}

function guardTool(payload: Payload, report: Report): void {
  const toolName = getField(payload, "tool_name");
  if (toolName === "Bash") guardBash(payload, report);
  else if (toolName === protocol.TERMINAL_TOOL) guardBash(protocol.asBashCall(payload), report);
  else if (toolName === mcpWrites.AUTO_MERGE_TOOL) guardAutoMerge(protocol.toolInput(payload), report);
  else if (typeof toolName === "string" && mcpWrites.isGitHostingWrite(toolName) && mcpWrites.writesARef(toolName, protocol.toolInput(payload))) {
    judgeMcpWrite(mcpWrites.gitHostingWrite(toolName, protocol.toolInput(payload)), report);
  }
}

function guardAutoMerge(input: Payload, report: Report): void {
  if (mcpWrites.enablesAutoMerge(input)) judgeMcpWrite(mcpWrites.autoMergeWrite(input), report);
}

function judgeMcpWrite(write: mcpWrites.McpWrite, report: Report): void {
  let gated: boolean;
  try {
    gated = write.repoKey === null ? registry.gatesAnyRepo() : registry.isGated(registry.lookup(write.repoKey));
  } catch (error) {
    report.error(error, true, write.ownerCommand, write.repoKey);
    return;
  }
  if (!gated) return;
  const target = write.repoKey === null
    ? `a repo the gate cannot name (no owner and repo, or project_id, in its input)`
    : write.repoKey;
  const text = `\`${write.tool}\` pushes, merges or moves a ref of ${target} through an MCP server, where ship-gate ` +
    "cannot check review, tests and approval; change a branch through `git push` or `gh pr merge`";
  report.deny([{ ruleId: F_IRREVERSIBLE, text }], `MCP write to ${write.repoKey ?? "an unnamed repo"} denied`, write.ownerCommand, { repo: write.repoKey });
}

export function isRecursionError(error: unknown): boolean {
  return error instanceof RecursionError || error instanceof EvidenceTooDeepError;
}

function failClosedIfGuarded(raw: string, error: unknown): number {
  if (isRecursionError(error)) return denyTooDeep(raw, error);
  const detail = describeError(error);
  let command: string;
  try {
    command = bashCommandOf(raw);
  } catch (inner) {
    if (isRecursionError(inner)) return denyTooDeep(raw, inner);
    throw inner;
  }
  if (!mayPushOrMerge(command) && !mcpWrites.spellsMcpWrite(raw)) {
    writeStderr(backslashReplaced(`ship-gate: internal error on a command that is not a push or merge: ${detail}\n`));
    return protocol.EXIT_PASS;
  }
  return protocol.deny(backslashReplaced(message("internal error; failing closed", [{ ruleId: K1, text: detail }], command)));
}

function denyTooDeep(raw: string, error: unknown): number {
  return protocol.deny(backslashReplaced(message("internal error; failing closed", [{ ruleId: K1, text: describeError(error) }], raw)));
}

function isGuardedShellCall(payload: Payload): boolean {
  const event = getField(payload, "hook_event_name");
  const toolName = getField(payload, "tool_name");
  if (event === "PreSkillShellCommand") return toolName === "Bash";
  return event === "PreToolUse" && (toolName === "Bash" || toolName === protocol.TERMINAL_TOOL);
}

function bashCommandOf(raw: string): string {
  let payload: unknown;
  try {
    payload = parseJson(raw);
  } catch (error) {
    if (error instanceof ValueError) return raw;
    throw error;
  }
  if (!isRecord(payload)) return "";
  if (!isGuardedShellCall(payload)) return "";
  const command = getField(protocol.toolInput(payload), "command");
  if (command === null) return "";
  return typeof command === "string" ? command : raw;
}

function commandOf(payload: Payload): string {
  return textField(protocol.toolInput(payload), "command");
}

function guardBash(payload: Payload, report: Report): void {
  const missing = contract.missingFields(payload, "tool_input.command");
  if (missing.length > 0) report.contractMiss(missing, payload);
  const command = commandOf(payload);
  if (!DECISION_HINT.test(command)) return;
  const cwd = textField(payload, "cwd") || process.cwd();
  const actions = callActions(command, cwd);
  for (const action of actions) judgeAction(action, report);
  if (actions.some((action) => action.kind === "push" || action.kind === "merge")) collectGarbageIfDue(report);
}

export function mayPushOrMerge(call: string): boolean {
  const unquoted = unquote(call);
  const runtimeGitOrGh = DECISION_HINT.test(unquoted) && RUN_TIME_WORD_RE.test(unquoted);
  return spellsPushOrMerge(call) || runtimeGitOrGh || GH_API_CALL.test(unquoted);
}

function spellsPushOrMerge(call: string): boolean {
  const unquoted = unquote(call);
  return PUSH_OR_MERGE_WORD.test(unquoted) || PUSH_OR_MERGE_WITHOUT_THE_WORD.test(unquoted) || GRAPHQL_BRANCH_CHANGE.test(call);
}

function unquote(command: string): string {
  return command.replace(QUOTING, "");
}

export function callActions(call: string, cwd: string): Action[] {
  const actions: Action[] = [];
  const unattributable = new Set<SimpleCommand>();
  const callSteps = steps(call, cwd);
  callSteps.forEach((step, index) => {
    if (runsUnder(step.command, unattributable)) return;
    const stepActions = actionsOf(step, call, cwd).map((action) => placedAction(action, step, callSteps.slice(0, index)));
    if (stepActions.some((action) => action.kind === "unattributable")) unattributable.add(step.command);
    actions.push(...stepActions);
  });
  return actions;
}

function placedAction(action: Action, step: Step, earlierSteps: readonly Step[]): Action {
  const remedy = unseenMoveRemedy(action);
  if (remedy === null || !registry.gatesAnyRepo() || !shellMayBeElsewhere(step, earlierSteps, namesLiteralAbsoluteDirectory(step.argv))) return action;
  return unattributable(action.workdir, action.words, `${UNSEEN_SHELL_MOVE}; ${remedy}`);
}

function unseenMoveRemedy(action: Action): string | null {
  if (action.kind === "push") return action.dryRun ? null : "name the clone with `git -C <absolute path>`";
  if (action.kind === "merge") return repoNamingSources(action).some(([, name]) => name) ? null : "name the repo with `--repo <owner/repo>`";
  return null;
}

function runsUnder(command: SimpleCommand, runners: ReadonlySet<SimpleCommand>): boolean {
  for (let parent = command.parent; parent !== null; parent = parent.parent) {
    if (runners.has(parent)) return true;
  }
  return false;
}

export function actionsOf(step: Step, call: string = "", callCwd: string = ""): Action[] {
  const words = step.argv;
  const workdir = step.directory;
  const first = words[0];
  if (first === undefined) return [];
  const hidden = hiddenPushOrMerge(step, call);
  if (hidden !== null) {
    return [resolvedAtRunTime(workdir, words, `\`${basename(step.command.argv[0] ?? "")}\` wraps it${hidden}`, call, callCwd)];
  }
  const program = basename(first);
  if (program === "git") return gitActions(step, call, callCwd);
  if (program === "gh") return ghActions(ghSubcommandArgv(words), workdir, step.environment, call, callCwd);
  if (RUN_TIME_WORD_RE.test(first) && runtimeNameMayPushOrMerge(words, call)) {
    return [resolvedAtRunTime(workdir, words, `\`${first}\` is resolved only at run time`, call, callCwd)];
  }
  return [];
}

function ghActions(words: string[], workdir: string, environment: Environment, call: string, callCwd: string): Action[] {
  if (RUN_TIME_WORD_RE.test(words[1] ?? "") && (ghApiWrites(words.slice(2)) || spellsPushOrMerge(call))) {
    return [resolvedAtRunTime(workdir, words, "the `gh` subcommand is resolved only at run time", call, callCwd)];
  }
  if (arraysEqual(words.slice(1, 3), ["pr", "merge"])) {
    const merge = parseMerge(words, workdir, environment.get("GH_REPO") ?? null);
    const namesRepo = repoNamingSources(merge).some(([, name]) => name);
    const redirected = namesRepo ? null : ghDefaultChangeIn(call, callCwd);
    if (redirected) {
      return [resolvedAtRunTime(workdir, words, `\`${redirected}\` changes the repo gh merges in`, call, callCwd)];
    }
    return [merge];
  }
  if (arraysEqual(words.slice(1, 3), ["pr", "create"])) return [{ kind: "prCreate", workdir, words }];
  if (!arraysEqual(words.slice(1, 2), ["api"])) return [];
  const args = words.slice(2);
  if (ghApiChangesABranch(args)) {
    return [unattributable(workdir, words, "`gh api` merges or moves a branch outside the gate")];
  }
  if (ghApiHidesItsTarget(args)) {
    return [resolvedAtRunTime(workdir, words, "`gh api` writes to an endpoint resolved at run time", call, callCwd)];
  }
  const [options, operands] = readGhApi(args);
  const endpoint = operands[0] ?? "";
  const target = ghApiWriteTarget(endpointSegments(endpoint), options, args, environment);
  const redirected = target?.kind === "ghDefault" ? ghDefaultChangeIn(call, callCwd) : null;
  if (redirected) {
    return [resolvedAtRunTime(workdir, words, `\`${redirected}\` changes the repo gh fills the placeholders from`, call, callCwd)];
  }
  return target ? [{ kind: "ghApiWrite", workdir, words, endpoint, target }] : [];
}

function endpointSegments(endpoint: string): string[] {
  const path = endpoint.replace(URL_ORIGIN, "").replace(QUERY_OR_FRAGMENT, "");
  const segments = path.split("/").filter((segment) => segment).map((segment) => segment.toLowerCase());
  return arraysEqual(segments.slice(0, 2), ENTERPRISE_REST_PREFIX) ? segments.slice(2) : segments;
}

function ghApiWriteTarget(segments: string[], options: GhApiOption[], args: string[], environment: Environment): GhApiTarget | null {
  if (GRAPHQL_ENDPOINTS.some((graphql) => arraysEqual(segments, graphql))) return graphqlWriteTarget(options);
  if (!ghApiWrites(args)) return null;
  if (segments.some((segment) => UNREADABLE_SEGMENT.test(segment))) {
    return unknownTarget("its endpoint holds a dot or percent-encoded segment");
  }
  const [scope, owner, repo, ...path] = segments;
  if (scope === REPO_ID_SCOPE) return isDiscussionEndpoint(segments.slice(2)) ? null : unknownTarget("it names the repo by id");
  if (scope !== REPO_SCOPE || isDiscussionEndpoint(path)) return null;
  if (owner === undefined || repo === undefined) return unknownTarget("it names no owner/repo");
  if (OWNER_REPO_PLACEHOLDERS.some((placeholders) => arraysEqual([owner, repo], placeholders))) {
    return { kind: "ghDefault", ghRepoEnv: environment.get("GH_REPO") ?? null };
  }
  if (PLACEHOLDER_SIGN.test(owner) || PLACEHOLDER_SIGN.test(repo)) return unknownTarget("only part of owner/repo is a placeholder");
  return { kind: "named", key: `${owner}/${repo}` };
}

function isDiscussionEndpoint(path: string[]): boolean {
  return DISCUSSION_ENDPOINTS.some((pattern) =>
    pattern.length === path.length && pattern.every((segment, index) => segment === ANY_SEGMENT || segment === path[index]));
}

function unknownTarget(why: string): GhApiTarget {
  return { kind: "unknown", why };
}

function graphqlWriteTarget(options: GhApiOption[]): GhApiTarget | null {
  if (options.some(([option]) => option === "--input")) return unknownTarget("it reads the request body from a file");
  const queries = options
    .filter(([option, value]) => GH_API_FIELD_OPTIONS.includes(option) && partition(value, "=")[0] === GRAPHQL_QUERY_FIELD)
    .map(([option, value]): [string, string] => [option, partition(value, "=")[2]]);
  if (queries.some(([option, query]) => TYPED_FIELD_OPTIONS.has(option) && query.startsWith(FILE_VALUE_SIGN))) {
    return unknownTarget("it reads the query from a file");
  }
  const fields: string[] = [];
  for (const [, query] of queries) {
    const mutationFields = topLevelMutationFields(query);
    if (mutationFields === null) return unknownTarget("the gate cannot read every field of its mutation");
    fields.push(...mutationFields);
  }
  return fields.every((field) => DISCUSSION_MUTATIONS.has(field)) ? null : unknownTarget("a GraphQL mutation names repos by node id");
}

function topLevelMutationFields(document: string): string[] | null {
  const tokens = [...document.matchAll(GRAPHQL_TOKEN)].map((match) => match[0]).filter((token) => !token.startsWith("#"));
  if (tokens.includes(GRAPHQL_UNCLOSED_STRING)) return null;
  const fields: string[] = [];
  let braces = 0;
  let parens = 0;
  let operation = "";
  let inMutation = false;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (token === "(") parens += 1;
    else if (token === ")") parens -= 1;
    else if (parens > 0) continue;
    else if (token === "{") {
      if (braces === 0) inMutation = operation === GRAPHQL_MUTATION;
      braces += 1;
    } else if (token === "}") {
      braces -= 1;
      if (braces === 0) operation = "";
    } else if (braces === 0 && operation === "" && GRAPHQL_OPERATION_KEYWORDS.has(token)) {
      operation = token;
    } else if (braces === 1 && inMutation) {
      if (token === GRAPHQL_SPREAD) return null;
      if (token === GRAPHQL_DIRECTIVE) index += 1;
      else if (GRAPHQL_NAME.test(token) && tokens[index + 1] !== GRAPHQL_ALIAS) fields.push(token);
    }
  }
  return braces === 0 && parens === 0 ? fields : null;
}

function ghApiChangesABranch(args: string[]): boolean {
  const branchChanges = [PULL_MERGE_ENDPOINT, BRANCH_MERGE_ENDPOINT, GRAPHQL_BRANCH_CHANGE];
  if (args.some((arg) => branchChanges.some((pattern) => pattern.test(arg)))) return true;
  return args.some((arg) => REF_ENDPOINT.test(arg)) && ghApiWrites(args);
}

function ghApiHidesItsTarget(args: string[]): boolean {
  const [options, operands] = readGhApi(args);
  const fields = options.filter(([option]) => GH_API_FIELD_OPTIONS.includes(option)).map(([, value]) => partition(value, "="));
  const runTimeQuery = fields.some(([name, , value]) =>
    RUN_TIME_WORD_RE.test(name) || (name === "query" && RUN_TIME_WORD_RE.test(value)));
  const runTimeWord = [...operands, ...options.map(([option]) => option)].some((word) => RUN_TIME_WORD_RE.test(word));
  return (runTimeQuery || runTimeWord) && ghApiWrites(args);
}

function ghApiWrites(args: string[]): boolean {
  const [options, operands] = readGhApi(args);
  if (options.some(([option]) => RUN_TIME_WORD_RE.test(option))) return true;
  if (operands.length > 1 && operands.some((word) => RUN_TIME_WORD_RE.test(word))) return true;
  const methods = options.filter(([option]) => GH_API_METHOD_OPTIONS.has(option)).map(([, value]) => value);
  const lastMethod = methods.at(-1);
  if (lastMethod !== undefined) return !READ_METHODS.has(lastMethod.toUpperCase());
  return options.some(([option]) => GH_API_BODY_OPTIONS.includes(option));
}

type GhApiOption = [option: string, value: string];

function readGhApi(args: string[]): [GhApiOption[], string[]] {
  const options: GhApiOption[] = [];
  const operands: string[] = [];
  const words = args.values();
  for (const word of words) {
    if (word.startsWith("--")) {
      const [option, separator, value] = partition(word, "=");
      const takesNext = !separator && GH_API_VALUE_OPTIONS.has(option);
      options.push([option, takesNext ? (nextWord(words) ?? "") : value]);
    } else if (word.startsWith("-")) {
      options.push(...readGhApiCluster(word.slice(1), words));
    } else {
      operands.push(word);
    }
  }
  return [options, operands];
}

function readGhApiCluster(letters: string, words: ArrayIterator<string>): GhApiOption[] {
  const options: GhApiOption[] = [];
  let rest = letters;
  while (rest) {
    const option = "-" + rest[0];
    rest = rest.slice(1);
    if (GH_API_VALUE_OPTIONS.has(option)) {
      options.push([option, rest.startsWith("=") ? rest.slice(1) : rest || (nextWord(words) ?? "")]);
      break;
    }
    options.push([option, ""]);
  }
  return options;
}

function runtimeNameMayPushOrMerge(words: string[], call: string): boolean {
  const ghApiWrite = arraysEqual(words.slice(1, 2), ["api"]) && ghApiWrites(words.slice(2));
  return spellsPushOrMerge(call) || words.slice(1).some((word) => PUSH_OR_MERGE_WORDS.has(word)) || ghApiWrite;
}

function hiddenPushOrMerge(step: Step, call: string): string | null {
  const keptForwarder = ARGV_FORWARDERS.has(basename(step.argv[0] ?? "")) && step.argv[0] !== "command";
  if (!(keptForwarder || step.unattributableOptions.length > 0)) return null;
  const forwarded = step.command.argv.slice(1);
  const forwardsPushOrMerge = forwarded.some((word) => PUSH_OR_MERGE_WORDS.has(word)) || forwardsAGhApiWrite(forwarded, keptForwarder);
  if (!(spellsPushOrMerge(call) || forwardsPushOrMerge)) return null;
  const xargs = basename(step.argv[0] ?? "") === XARGS && step.unattributableOptions.length === 0 ? readXargs(step.argv.slice(1)) : null;
  return xargs === null ? opaqueWordIn(forwarded) : xargsInputSlot(xargs);
}

function forwardsAGhApiWrite(words: string[], appendsArguments: boolean): boolean {
  const gh = words.findIndex((word) => basename(word) === "gh");
  return gh >= 0 && words[gh + 1] === "api" && (appendsArguments || ghApiWrites(words.slice(gh + 2)));
}

interface XargsCall {
  command: string[];
  replaceStrings: string[];
}

function readXargs(args: readonly string[]): XargsCall | null {
  const replaceStrings: string[] = [];
  const words = args.values();
  for (const word of words) {
    if (word === "--") return { command: [...words], replaceStrings };
    if (!word.startsWith("-")) return { command: [word, ...words], replaceStrings };
    const read = word.startsWith("--") ? readXargsLongOption(word, words) : readXargsCluster(word.slice(1), words);
    if (read === null) return null;
    replaceStrings.push(...read);
  }
  return { command: [], replaceStrings };
}

function readXargsLongOption(word: string, words: ArrayIterator<string>): string[] | null {
  const [option, separator, attached] = partition(word, "=");
  if (XARGS_FLAGS.has(option) && !separator) return [];
  if (XARGS_ATTACHED_VALUE_OPTIONS.has(option)) return option === XARGS_REPLACE ? [separator ? attached : XARGS_DEFAULT_REPLACE] : [];
  if (!XARGS_VALUE_OPTIONS.has(option)) return null;
  if (!separator) nextWord(words);
  return [];
}

function readXargsCluster(letters: string, words: ArrayIterator<string>): string[] | null {
  const cluster = Array.from(letters);
  for (const [index, letter] of cluster.entries()) {
    const option = "-" + letter;
    const attached = cluster.slice(index + 1).join("");
    if (XARGS_ATTACHED_VALUE_OPTIONS.has(option)) return option === XARGS_SHORT_REPLACE ? [attached || XARGS_DEFAULT_REPLACE] : [];
    if (XARGS_VALUE_OPTIONS.has(option)) {
      const value = attached || (nextWord(words) ?? "");
      return XARGS_REPLACE_OPTIONS.has(option) ? [value] : [];
    }
    if (!XARGS_FLAGS.has(option)) return null;
  }
  return [];
}

function xargsInputSlot({ command, replaceStrings }: XargsCall): string | null {
  const fromInput = (word: string) => RUN_TIME_WORD_RE.test(word) || replaceStrings.some((replace) => word.includes(replace));
  const program = command[0];
  if (program === undefined) return null;
  if (fromInput(program)) return `: the program \`${program}\` is resolved only at run time`;
  if (ARGV_FORWARDERS.has(basename(program))) return opaqueWordIn(command) ?? `: its input may become the command \`${program}\` runs`;
  if (basename(program) !== "git") {
    const pusher = command.find(mayRunAPush);
    return pusher === undefined ? null : `: it runs \`${pusher}\``;
  }
  const index = gitSubcommandIndex(command);
  if (index === null) return ": its input becomes the git subcommand";
  const globalOption = command.slice(1, index).find(fromInput);
  if (globalOption !== undefined) return `: the git option word \`${globalOption}\` is resolved only at run time`;
  const subcommand = command[index]!;
  if (fromInput(subcommand)) return `: the git subcommand \`${subcommand}\` is resolved only at run time`;
  return GIT_SUBCOMMANDS_THAT_ONLY_READ.has(subcommand) ? null : `: its input becomes arguments of \`git ${subcommand}\``;
}

function opaqueWordIn(words: readonly string[]): string | null {
  for (const word of words) {
    if (mayRunAPush(word)) return `: it runs \`${word}\``;
    if (RUN_TIME_WORD_RE.test(word)) return `: \`${word}\` is resolved only at run time`;
  }
  return null;
}

function mayRunAPush(word: string): boolean {
  return PROGRAMS_THAT_MAY_PUSH.has(basename(word)) || dashedGitSubcommand(word) !== null;
}

function gitActions(step: Step, call: string, callCwd: string): Action[] {
  const index = gitSubcommandIndex(step.argv);
  if (index === null) return [];
  const subcommand = step.argv[index] ?? "";
  const args = step.argv.slice(index + 1);
  const workdir = gitDirectory(step.argv, step.directory, step.expansion);
  const words = [...withoutDirectoryOptions(step.argv.slice(0, index)), ...step.argv.slice(index)];
  if (RUN_TIME_WORD_RE.test(subcommand)) {
    return [resolvedAtRunTime(workdir, words, `the git subcommand \`${subcommand}\` is resolved only at run time`, call, callCwd)];
  }
  if (PUSHES_OUTSIDE_GIT_PUSH.has(subcommand) || (subcommand === "subtree" && args.includes("push"))) {
    return [unattributable(workdir, words, `\`git ${subcommand}\` pushes outside the gate`)];
  }
  if (subcommand !== "push") return [];
  const repointed = repointing(step.argv.slice(1), step.environment);
  if (repointed) return [unattributable(workdir, words, `\`${repointed}\` points git at another repository`)];
  const reconfigured = configOverride(step.argv.slice(1, index), step.environment) || configChangeIn(call, callCwd);
  if (reconfigured) {
    return [resolvedAtRunTime(workdir, words, `\`${reconfigured}\` changes git config the gate reads from the clone`, call, callCwd)];
  }
  const push = parsePush(words, args, workdir);
  if (push.remote && RUN_TIME_WORD_RE.test(push.remote)) {
    return [resolvedAtRunTime(workdir, words, `the push remote \`${push.remote}\` is resolved only at run time`, call, callCwd)];
  }
  return [push];
}

function unattributable(workdir: string, words: string[], why: string, userCommand: string | null = null): Unattributable {
  return { kind: "unattributable", workdir, words, why, userCommand };
}

function resolvedAtRunTime(workdir: string, words: string[], why: string, call: string, callCwd: string): Unattributable {
  const userCommand = call ? `cd ${shlexQuote(callCwd || workdir)} && ${call}` : null;
  return unattributable(workdir, words, why, userCommand);
}

function withoutDirectoryOptions(gitWords: string[]): string[] {
  const kept: string[] = [];
  const words = gitWords.values();
  for (const word of words) {
    if (word === "-C") words.next();
    else kept.push(word);
  }
  return kept;
}

function repointing(args: string[], environment: Environment): string | null {
  for (const word of args) {
    if (REPOINTING_OPTIONS.has(partition(word, "=")[0])) return word;
  }
  for (const name of REPOINTING_VARIABLES) {
    if (environment.has(name)) return `${name}=${environment.get(name)}`;
  }
  return null;
}

function configOverride(globalWords: string[], environment: Environment): string | null {
  const routing = configOverrides(globalWords).settings.find((setting) => routesPushes(setting.key));
  if (routing !== undefined) return routing.spelling;
  const variable = [...environment.keys()].find((name) => name.startsWith(CONFIG_VARIABLE_PREFIX));
  return variable === undefined ? null : `${variable}=${environment.get(variable)}`;
}

function configChangeIn(call: string, callCwd: string): string | null {
  for (const step of call ? steps(call, callCwd) : []) {
    const index = gitSubcommandIndex(step.argv);
    if (index !== null && changesConfig(step.argv[index] ?? "", step.argv.slice(index + 1))) return shellJoin(step.argv);
  }
  return null;
}

function ghDefaultChangeIn(call: string, callCwd: string): string | null {
  for (const step of steps(call, callCwd)) {
    const words = ghSubcommandArgv(step.argv);
    const setsDefault = arraysEqual(words.slice(1, 3), ["repo", "set-default"]);
    if (step.name === "gh" && setsDefault && !words.slice(3).some((word) => GH_DEFAULT_VIEW_OPTIONS.has(word))) {
      return shellJoin(step.argv);
    }
  }
  return configChangeIn(call, callCwd);
}

function shellJoin(words: readonly string[]): string {
  return words.map(shlexQuote).join(" ");
}

function changesConfig(subcommand: string, args: string[]): boolean {
  if (subcommand === "config") return writesPushRouting(args);
  if (subcommand === "remote") {
    const operand = args.find((arg) => !arg.startsWith("-"));
    return operand !== undefined && REMOTE_EDITS.has(operand);
  }
  return false;
}

function writesPushRouting(configArgs: string[]): boolean {
  if (isConfigRead(configArgs)) return false;
  const key = configKey(configArgs);
  return key === null || routesPushes(key);
}

export function parsePush(words: string[], args: string[], workdir: string): Push {
  const push = interpretPush(args);
  const refspecs = push.refspecs.filter((spec) => !spec.deletesDestination)
    .map((spec): Refspec => ({ source: spec.source, destination: spec.destination }));
  return {
    kind: "push", workdir, words, remote: push.remote, refspecs,
    deletedRefs: push.refspecs.filter((spec) => push.deletes || spec.deletesDestination).map((spec) => spec.destination ?? spec.source),
    deletesOnly: push.deletes || (push.refspecs.length > 0 && refspecs.length === 0),
    tagsOnly: push.tags && push.refspecs.length === 0,
    wholeRepo: push.wholeRepo,
    dryRun: push.dryRun,
    recurseSubmodules: push.recurseSubmodules,
  };
}

export function parseMerge(words: string[], workdir: string, repoEnv: string | null): Merge {
  let repoFlag: string | null = null;
  let selector: string | null = null;
  let matchHead: string | null = null;
  let auto = false;
  const remaining = words.slice(3).values();
  for (const arg of remaining) {
    const attachedRepo = attachedGhRepo(arg);
    if (GH_REPO_OPTIONS.has(arg)) {
      repoFlag = nextOrNull(remaining);
    } else if (attachedRepo !== null) {
      repoFlag = attachedRepo;
    } else if (arg === "--match-head-commit") {
      matchHead = nextOrNull(remaining);
    } else if (arg.startsWith("--match-head-commit=")) {
      matchHead = partition(arg, "=")[2];
    } else if (arg === "--auto") {
      auto = true;
    } else if (MERGE_VALUE_FLAGS.has(arg)) {
      remaining.next();
    } else if (!arg.startsWith("-") && selector === null) {
      selector = arg;
    }
  }
  return { kind: "merge", workdir, words, selector, repoFlag, repoEnv, auto, matchHead };
}

function nextOrNull(words: ArrayIterator<string>): string | null {
  const next = words.next();
  return next.done ? null : next.value;
}

function judgeAction(action: Action, report: Report): void {
  const hint = (action.kind === "unattributable" && action.userCommand) || userCommand(action.workdir, action.words);
  const irreversible = action.kind !== "prCreate";
  if (action.kind === "ghApiWrite") {
    judgeGhApiWrite(action, report, hint);
    return;
  }
  let target: Target;
  try {
    target = resolveTarget(action, report);
  } catch (error) {
    if (error instanceof NotAClone && action.kind === "push" && action.dryRun) {
      report.passed(null);
    } else if (error instanceof UnclearTarget) {
      denyUnclearTarget(action, error, report);
    } else if (error instanceof NotAClone && action.kind === "unattributable" && registry.gatesAnyRepo()) {
      denyUnattributable(action, null, report, hint);
    } else {
      report.error(error, irreversible && registry.gatesAnyRepo(), hint, null, error instanceof GateError ? error.nextStep : null);
    }
    return;
  }
  const [repoRoot, repoKey, row] = target;
  const gated = registry.isGated(row);
  try {
    if (action.kind === "push") judgePush(action, repoRoot, repoKey, row, report, hint);
    else if (action.kind === "merge") judgeMerge(action, repoRoot, repoKey, row, report, hint);
    else if (action.kind === "unattributable") denyUnattributable(action, repoKey, report, hint);
    else earlyWarning(repoRoot, repoKey, row, report);
  } catch (error) {
    report.error(error, irreversible && gated, hint, repoKey, nextStepAfter(error, repoRoot, repoKey));
  }
}

function nextStepAfter(error: unknown, repoRoot: string, repoKey: string | null): string | null {
  if (error instanceof gitcmd.MissingCommit) {
    return fetchTheMissingCommit(repoRoot, repoKey, error.commit, "review the change again on a base this clone has");
  }
  return error instanceof GateError ? error.nextStep : null;
}

function fetchTheMissingCommit(repoRoot: string, repoKey: string | null, commit: string, ifOriginLacksIt: string): string {
  return `fetch commit ${commit} into ${repoRoot} from ${repoKey ?? "its origin"} ` +
    `(\`git -C ${shlexQuote(repoRoot)} fetch origin ${commit}\`), then retry; ` +
    `if origin lacks it too, ${ifOriginLacksIt}`;
}

function readAsWritten(word: string): string {
  return `the gate reads \`${word}\` as written and does not expand it`;
}

function userCommand(workdir: string, words: readonly string[]): string {
  return `cd ${shlexQuote(workdir)} && ${shellJoin(words)}`;
}

function resolveTarget(action: Action, report: Report): Target {
  const repoRoot = gitcmd.toplevel(action.workdir);
  if (repoRoot === null) throw new NotAClone("not a git repository: " + action.workdir, runFromTheClone(action.workdir));
  const repoKey = targetKey(action, repoRoot);
  if (!isFile(registry.registryPath())) {
    warnRegistryAbsentOnce(report);
    return [repoRoot, repoKey, null];
  }
  return [repoRoot, repoKey, registry.lookup(repoKey)];
}

function runFromTheClone(workdir: string): string {
  if (RUN_TIME_WORD_RE.test(workdir)) return `${readAsWritten(workdir)}; name the clone's path in the command (\`git -C <clone>\`)`;
  return RUN_FROM_THE_CLONE;
}

function targetKey(action: Action, repoRoot: string): string | null {
  if (action.kind === "push") return pushTargetKey(action, repoRoot);
  if (action.kind === "merge") return mergeTargetKey(action) ?? ghDefaultKey(repoRoot);
  return registry.originKey(repoRoot);
}

function pushTargetKey(push: Push, repoRoot: string): string {
  const remote = push.remote || gitcmd.pushRemote(repoRoot);
  const urls = gitcmd.pushUrls(repoRoot, remote);
  const keys = (urls.length > 0 ? urls : [remote]).map((url) => registry.normalizeRepoKey(located(url, repoRoot)));
  const known = keys.filter((key): key is string => key !== null);
  if (known.length < keys.length) throw new UnclearTarget(`the push target \`${remote}\` resolves to no URL or existing path`);
  return judgedKey(known, registry.originKey(repoRoot));
}

function located(url: string, repoRoot: string): string | null {
  if (URL_FORM.test(url)) return url;
  const path = normalizePath(joinPath(repoRoot, url));
  return existsSync(path) ? path : null;
}

function judgedKey(keys: string[], ownKey: string | null): string {
  const gated = keys.filter((key) => registry.isGated(registry.lookup(key)));
  return gated.find((key) => key !== ownKey) ?? (gated.length > 0 ? gated : keys)[0]!;
}

function repoNamingSources(merge: Merge): Array<[source: string, name: string | null]> {
  const pullUrl = parsePullRequestUrl(merge.selector ?? "");
  return [["the PR URL", pullUrl && pullUrl.repo], ["--repo", merge.repoFlag], ["GH_REPO", merge.repoEnv]];
}

export function mergeTargetKey(merge: Merge): string | null {
  for (const [source, name] of repoNamingSources(merge)) {
    if (!name) continue;
    const key = registry.normalizeRepoKey(name);
    if (key === null) throw new GateError(`${source} ${name} does not name owner/repo`);
    return key;
  }
  return null;
}

function ghDefaultKey(repoRoot: string): string | null {
  const standard = gitcmd.ghDefaultRemote(repoRoot);
  if (standard && standard.resolved !== gitcmd.GH_RESOLVED_BASE) {
    const stored = registry.normalizeRepoKey(standard.resolved);
    if (stored === null) {
      throw new GateError(`gh's default repo ${JSON.stringify(standard.resolved)} on remote ${standard.remote} names no owner/repo`);
    }
    return stored;
  }
  if (standard) return registry.normalizeRepoKey(gitcmd.remoteUrl(repoRoot, standard.remote));
  const named = new Set<string>();
  for (const name of gitcmd.remotes(repoRoot)) {
    const key = registry.normalizeRepoKey(gitcmd.remoteUrl(repoRoot, name));
    if (key !== null) named.add(key);
  }
  const keys = [...named].sort(compareCodePoints);
  if (keys.length <= 1) return keys[0] ?? null;
  const gated = keys.filter((key) => registry.isGated(registry.lookup(key)));
  if (gated.length > 0) {
    throw new UnclearTarget(
      `gh pr merge names no repo and this clone's remotes point at ${keys.join(", ")}; add \`--repo <owner/repo>\``,
      ["--repo", gated[0]!],
    );
  }
  return registry.originKey(repoRoot);
}

function warnRegistryAbsentOnce(report: Report): void {
  const stamp = joinPath(stateDir(), "sessions", `${report.session}.registry-warned`);
  if (existsSync(stamp)) return;
  mkdirSync(pathDirname(stamp), { recursive: true });
  writeFileSync(stamp, "");
  report.warn(
    [{ ruleId: K1, text: `no gated-repos.tsv in the overlay (${registry.registryPath()}): every repo is off` }],
    "registry absent",
  );
}

function judgePush(push: Push, repoRoot: string, repoKey: string | null, row: GatedRepo | null, report: Report, hint: string): void {
  const gatedBySubmodulePush = push.dryRun ? [] : gatedReposASubmodulePushReaches(push, repoRoot, repoKey, row);
  if (gatedBySubmodulePush.length > 0) {
    report.deny(
      [{
        ruleId: F_IRREVERSIBLE,
        text: "git push --recurse-submodules=on-demand/only pushes submodule commits the gate does not judge; "
          + "push each submodule on its own first, then this repo with --recurse-submodules=check",
      }],
      `push into submodules of ${gatedBySubmodulePush.join(", ")} denied`, hint, { repo: gatedBySubmodulePush[0]! },
    );
    return;
  }
  const protectedDelete = registry.isGated(row) && !push.dryRun ? protectedBranchDeleted(push, row!) : null;
  if (protectedDelete !== null) {
    report.deny([protectedDelete.reason], `delete of ${protectedDelete.branch} in ${repoKey} denied`, hint, { repo: repoKey! });
    return;
  }
  if (!registry.isGated(row) || push.deletesOnly || push.tagsOnly || push.dryRun) {
    report.passed(repoKey, { head: gitcmd.commitSha(repoRoot, pushSources(push)[0] ?? HEAD) });
    return;
  }
  const gatedRow = row!;
  const gatedKey = repoKey!;
  const foreign = foreignCloneReason(repoRoot, gatedKey, "git push");
  if (foreign) {
    report.deny([foreign], `push to ${gatedKey} denied`, hint, { repo: gatedKey });
    return;
  }
  if (pushesEveryRef(push, repoRoot)) {
    report.deny(
      [{ ruleId: F_IRREVERSIBLE, text: "git push --all/--mirror cannot be attributed to one branch; push one branch" }],
      `push of every branch in ${gatedKey} denied`, hint, { repo: gatedKey },
    );
    return;
  }
  for (const target of pushDestination.pushTargets(push.remote, push.refspecs)) {
    const { spec } = target;
    const head = gitcmd.commitSha(repoRoot, spec.source);
    if (head === null) {
      throw new GateError(`refspec source ${spec.source} does not name a commit`, createTheSource(repoRoot, gatedKey, spec.source));
    }
    if (pushesTag(repoRoot, spec)) {
      report.passed(gatedKey, { head });
      continue;
    }
    const production = registry.productionBranch(gatedRow);
    if (production !== null && pushDestination.mayLandOn(repoRoot, production, target)) {
      report.deny([verify.productionPushReason(production)], `push of ${spec.source} onto ${production} in ${gatedKey} denied`, hint, { repo: gatedKey, head });
      continue;
    }
    const baseRef = resolveBase(repoRoot, gatedRow);
    const needsApproval = registry.pushNeedsApproval(gatedRow) || pushDestination.mayLandOn(repoRoot, gatedRow.integrationBase, target);
    const outgoing = outgoingOf(repoRoot, gatedKey, gatedRow, head, baseRef, needsApproval, false);
    report.decide(outgoing, `push of ${spec.source} in ${gatedKey} denied`, hint);
  }
}

function protectedBranchDeleted(push: Push, row: GatedRepo): { branch: string; reason: Reason } | null {
  const deletes = (branch: string) => push.deletedRefs.some((ref) => pushDestination.deletesBranch(ref, branch));
  const production = registry.productionBranch(row);
  if (production !== null && deletes(production)) return { branch: production, reason: verify.productionDeleteReason(production) };
  if (deletes(row.integrationBase)) return { branch: row.integrationBase, reason: verify.baseDeleteReason(row.integrationBase) };
  return null;
}

function createTheSource(repoRoot: string, repoKey: string, source: string): string {
  const clone = shlexQuote(repoRoot);
  if (RUN_TIME_WORD_RE.test(source)) return `${readAsWritten(source)}; name the branch in the command (\`git push origin <branch>\`)`;
  if (gitcmd.isObjectId(source)) return fetchTheMissingCommit(repoRoot, repoKey, source, "push a commit that exists");
  const tag = source.startsWith(TAG_REF_PREFIX) ? source.slice(TAG_REF_PREFIX.length) : null;
  if (tag !== null && PLAIN_BRANCH_NAME.test(tag)) {
    return `no tag ${tag} is in ${repoRoot}; create it first (\`git -C ${clone} tag ${shlexQuote(tag)}\`)`;
  }
  if (tag === null && source !== HEAD && PLAIN_BRANCH_NAME.test(source)) {
    return `no branch, tag or commit named ${source} is in ${repoRoot}; ` +
      `create the branch first (\`git -C ${clone} branch ${shlexQuote(source)}\`) or push one that exists`;
  }
  return `\`${source}\` names no commit in ${repoRoot}; push a branch, tag or commit that exists`;
}

function gatedReposASubmodulePushReaches(push: Push, repoRoot: string, repoKey: string | null, row: GatedRepo | null): string[] {
  if (!pushRecursesIntoSubmodules(push, repoRoot)) return [];
  const submoduleKeys = gitcmd.submoduleRoots(repoRoot).map((root) => registry.originKey(root));
  if (submoduleKeys.length === 0) return [];
  const gatedSubmodules = submoduleKeys.filter((key): key is string => key !== null && registry.isGated(registry.lookup(key)));
  return registry.isGated(row) ? [repoKey!, ...gatedSubmodules] : gatedSubmodules;
}

function pushesEveryRef(push: Push, repoRoot: string): boolean {
  if (push.wholeRepo) return true;
  const mirror = gitcmd.pushRemoteMirror(repoRoot, push.remote || null);
  if (mirror === "unreadable") throw new GateError(`git config cannot read whether remote ${push.remote || "of this push"} is a mirror`);
  return mirror === "mirror";
}

function pushRecursesIntoSubmodules(push: Push, repoRoot: string): boolean {
  if (push.recurseSubmodules !== null) return recursesIntoSubmodules(push.recurseSubmodules);
  const stored = gitcmd.storedConfig(repoRoot, ["push.recurseSubmodules"]);
  const submoduleRecurse = gitcmd.storedConfig(repoRoot, ["--type=bool", "submodule.recurse"]) === "true";
  return (stored !== null && recursesIntoSubmodules(stored)) || submoduleRecurse;
}

function recursesIntoSubmodules(recursion: string): boolean {
  return !RECURSION_LEAVING_SUBMODULES_UNPUSHED.has(recursion.toLowerCase());
}

function pushesTag(repoRoot: string, spec: Refspec): boolean {
  if (spec.destination !== null) return spec.destination.startsWith(TAG_REF_PREFIX);
  return spec.source.startsWith(TAG_REF_PREFIX) || gitcmd.refExists(repoRoot, TAG_REF_PREFIX + spec.source);
}

function judgeMerge(merge: Merge, repoRoot: string, repoKey: string | null, row: GatedRepo | null, report: Report, hint: string): void {
  if (!registry.isGated(row)) {
    report.passed(repoKey);
    return;
  }
  const gatedRow = row!;
  const gatedKey = repoKey!;
  const summary = `merge of PR ${merge.selector || "(current branch)"} in ${gatedKey} denied`;
  const foreign = foreignCloneReason(repoRoot, gatedKey, "gh pr merge");
  if (foreign) {
    report.deny([foreign], summary, hint, { repo: gatedKey });
    return;
  }
  if (!merge.matchHead) {
    report.deny(
      [{ ruleId: F_IRREVERSIBLE, text: "gh pr merge needs --match-head-commit <sha> so the gate knows what merges" }],
      summary, hint, { repo: gatedKey },
    );
    return;
  }
  const pullRequest = fetchPullRequest(merge);
  const notGreen = checksNotGreen(pullRequest, merge.auto);
  if (notGreen.length > 0) {
    report.deny(
      [{ ruleId: F_IRREVERSIBLE, text: "checks not green: " + notGreen.join(", ") }],
      summary, hint, { repo: gatedKey, head: merge.matchHead },
    );
    return;
  }
  const head = fetchedCommit(repoRoot, merge.matchHead, merge.selector);
  const baseRef = fetchedRemoteBranch(repoRoot, pullRequest["baseRefName"]);
  const promote = pullRequest["baseRefName"] !== gatedRow.integrationBase;
  const outgoing = outgoingOf(repoRoot, gatedKey, gatedRow, head, baseRef, true, promote);
  report.decide(outgoing, summary, hint);
}

function foreignCloneReason(repoRoot: string, repoKey: string, command: string): Reason | null {
  const clone = registry.originKey(repoRoot);
  if (clone === repoKey) return null;
  return {
    ruleId: F_IRREVERSIBLE,
    text: `run ${command} from a clone of ${repoKey} (this clone is ${clone || "without an origin"}); the gate reads the head and base there`,
  };
}

function fetchPullRequest(merge: Merge): Record<string, unknown> {
  const argv = [process.env["KEEL_GH"] || "gh", "pr", "view"];
  if (merge.selector) argv.push(merge.selector);
  if (merge.repoFlag) argv.push("--repo", merge.repoFlag);
  argv.push("--json", PR_VIEW_FIELDS);
  const environment = merge.repoEnv ? { ...process.env, GH_REPO: merge.repoEnv } : undefined;
  const completed = runCaptured(argv, { cwd: merge.workdir, env: environment, timeoutSeconds: GH_TIMEOUT_SECONDS });
  if (completed.returncode !== 0) {
    throw new GateError("gh pr view failed: " + trimSpace(splitLines(decodeStrict(completed.stderr, "gh pr view stderr")).join("\n")));
  }
  const pullRequest: unknown = parseJson(decodeStrict(completed.stdout, "gh pr view output"));
  if (!isRecord(pullRequest) || !isNonEmptyString(pullRequest["baseRefName"])) throw new GateError("gh pr view returned no baseRefName");
  return pullRequest;
}

export function checksNotGreen(pullRequest: Record<string, unknown>, auto: boolean): string[] {
  const notGreen: string[] = [];
  for (const check of checkRollup(pullRequest["statusCheckRollup"])) {
    if (!isRecord(check)) throw new AttributeError(`'${pythonTypeName(check)}' object has no attribute 'get'`);
    const outcome = checkOutcome(check);
    if (isBlocking(outcome, auto)) notGreen.push(`${checkLabel(check)}=${outcome}`);
  }
  return notGreen;
}

function checkRollup(value: unknown): unknown[] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value;
  throw new FieldTypeError(`statusCheckRollup must be a list, not ${jsonTypeName(value)}`);
}

function checkOutcome(check: Record<string, unknown>): string {
  for (const key of ["conclusion", "status", "state"]) {
    const value = getField(check, key);
    if (value === null || value === "") continue;
    if (typeof value === "string") return value;
    throw new FieldTypeError(`check ${key} must be a string, not ${jsonTypeName(value)}`);
  }
  return "";
}

function checkLabel(check: Record<string, unknown>): string {
  return ["name", "context"].map((key) => getField(check, key)).find(isNonEmptyString) ?? "?";
}

function isBlocking(outcome: string, auto: boolean): boolean {
  return FAILED_CHECKS.has(outcome) || (!auto && PENDING_CHECKS.has(outcome));
}

function denyUnattributable(action: Unattributable, repoKey: string | null, report: Report, hint: string): void {
  report.deny(
    [{
      ruleId: K1,
      text: `cannot attribute this push or merge to one repo and branch: ${action.why}; run ` +
        "`git push <remote> <branch>` or `gh pr merge <number> --match-head-commit <sha>` plainly",
    }],
    `unattributable push or merge in ${repoKey || action.workdir} denied`, hint, { repo: repoKey },
  );
}

function judgeGhApiWrite(write: GhApiWrite, report: Report, hint: string): void {
  let repo: [key: string | null, why: string];
  try {
    repo = ghApiWriteRepo(write);
  } catch (error) {
    if (!(error instanceof UnclearTarget)) {
      report.error(error, registry.gatesAnyRepo(), hint);
      return;
    }
    repo = [null, "its placeholders could name several of this clone's remotes"];
  }
  const [key, why] = repo;
  if (key === null) {
    if (!registry.gatesAnyRepo()) return;
    denyGhApiWrite(`\`gh api\` writes to a repo the gate cannot name (${why}): ${write.endpoint}`, "gh api write denied", hint, null, report);
  } else if (registry.isGated(registry.lookup(key))) {
    denyGhApiWrite(`\`gh api\` writes to ${key} outside the allow-list (issue, comment, label, assignee and reaction writes): ` +
      `${write.endpoint}; change a branch through \`git push\` or \`gh pr merge\``, `gh api write to ${key} denied`, hint, key, report);
  }
}

function ghApiWriteRepo(write: GhApiWrite): [key: string | null, why: string] {
  const target = write.target;
  if (target.kind === "unknown") return [null, target.why];
  if (target.kind === "named") return [registry.normalizeRepoKey(target.key), "it names no owner/repo"];
  if (target.ghRepoEnv !== null) {
    const key = registry.normalizeRepoKey(target.ghRepoEnv);
    if (key === null) throw new GateError(`GH_REPO ${target.ghRepoEnv} does not name owner/repo`);
    return [key, ""];
  }
  const repoRoot = gitcmd.toplevel(write.workdir);
  if (repoRoot === null) return [null, "its placeholders need a clone and it runs outside one"];
  return [ghDefaultKey(repoRoot), "the clone has no remote that names a repo"];
}

function denyGhApiWrite(text: string, summary: string, hint: string, repoKey: string | null, report: Report): void {
  report.deny([{ ruleId: F_IRREVERSIBLE, text }], summary, hint, { repo: repoKey });
}

function denyUnclearTarget(action: Action, unclear: UnclearTarget, report: Report): void {
  const words = [...action.words, ...unclear.addedWords];
  denyUnattributable(unattributable(action.workdir, words, unclear.message), null, report, userCommand(action.workdir, words));
}

function resolveBase(repoRoot: string, row: GatedRepo): string {
  const baseRef = "origin/" + row.integrationBase;
  if (!gitcmd.refExists(repoRoot, "refs/remotes/" + baseRef)) throw new GateError(`base ${baseRef} is missing: run \`git fetch origin\``);
  return baseRef;
}

function outgoingOf(
  repoRoot: string, repoKey: string, row: GatedRepo, head: string, baseRef: string, needsApproval: boolean, promote: boolean,
): autoMerge.OutgoingToTarget {
  const mergeBase = gitcmd.mergeBase(repoRoot, baseRef, head);
  if (mergeBase === null) throw new GateError(`no merge base between ${baseRef} and ${Array.from(head).slice(0, 10).join("")}`);
  return { repoRoot, repoKey, row, head, mergeBase, needsApproval, promote, targetRef: baseRef };
}

function fetchedCommit(repoRoot: string, sha: string, selector: string | null): string {
  if (gitcmd.commitSha(repoRoot, sha) === null) gitcmd.fetch(repoRoot, ["origin"]);
  const head = gitcmd.commitSha(repoRoot, sha);
  if (head === null) throw new GateError(`commit ${sha} is not in this clone even after fetching origin`, passThePullRequestHead(repoRoot, sha, selector));
  return head;
}

function passThePullRequestHead(repoRoot: string, sha: string, selector: string | null): string {
  const view = `\`gh pr view ${selector === null ? "" : shlexQuote(selector) + " "}--json headRefOid\``;
  if (RUN_TIME_WORD_RE.test(sha)) return `${readAsWritten(sha)}; pass the head commit itself (${view})`;
  return `commit ${sha} is not in ${repoRoot} or on its origin; pass the pull request's head commit (${view})`;
}

function fetchedRemoteBranch(repoRoot: string, name: unknown): string {
  if (typeof name !== "string") throw new TypeError(`can only concatenate str (not "${pythonTypeName(name)}") to str`);
  if (!gitcmd.refExists(repoRoot, "refs/remotes/origin/" + name)) gitcmd.fetch(repoRoot, ["origin"]);
  if (!gitcmd.refExists(repoRoot, "refs/remotes/origin/" + name)) {
    throw new GateError(`origin/${name} is not in this clone even after fetching origin`);
  }
  return "origin/" + name;
}

function earlyWarning(repoRoot: string, repoKey: string | null, row: GatedRepo | null, report: Report): void {
  if (!registry.isGated(row)) return;
  const head = gitcmd.commitSha(repoRoot, HEAD);
  if (head === null) return;
  const branch = gitcmd.currentBranch(repoRoot);
  const baseRef = resolveBase(repoRoot, row!);
  const decision = verify.judge(outgoingOf(repoRoot, repoKey!, row!, head, baseRef, true, false));
  const label = `${branch || Array.from(head).slice(0, 10).join("")} of ${repoKey} (risk ${decision.riskClass || "none"})`;
  const where = { repo: repoKey, head, risk: decision.riskClass, root_run_id: decision.rootRunId };
  if (decision.ok) {
    report.warn([{ ruleId: K1, text: "review, tests and approval cover the outgoing change" }], "ready to ship " + label, where);
  } else {
    report.warn(decision.reasons, "not ready to ship " + label, where);
  }
}

function collectGarbageIfDue(report: Report): void {
  const stamp = joinPath(stateDir(), "gc.stamp");
  try {
    if (existsSync(stamp) && Date.now() / 1000 - statSync(stamp).mtimeMs / 1000 < GC_INTERVAL_SECONDS) return;
    mkdirSync(pathDirname(stamp), { recursive: true });
    touch(stamp);
    report.record(`evidence gc deleted ${gc.collect()}`);
    const removed = compileCache.trim();
    if (removed.files > 0) report.record(`compile cache removed ${removed.files} files ${removed.bytes} bytes`);
  } catch (error) {
    report.error(error, false, "");
  }
}

function touch(path: string): void {
  closeSync(openSync(path, "a"));
  const now = new Date();
  utimesSync(path, now, now);
}

function message(summary: string, reasons: readonly Reason[], userCommandText: string | null = null): string {
  if (userCommandText === null) return protocol.formatWarning(HOOK, summary, bulletsOf(reasons));
  return denyMessage(summary, reasons, userCommandText);
}

function denyMessage(summary: string, reasons: readonly Reason[], userCommandText: string | null): string {
  const nextStep = userCommandText === null ? protocol.ASK_USER : protocol.runYourself(userCommandText);
  return protocol.formatMessage(HOOK, summary, bulletsOf(reasons), nextStep);
}

function bulletsOf(reasons: readonly Reason[]): protocol.Bullet[] {
  return reasons.map((reason): protocol.Bullet => [reason.ruleId, reason.text]);
}

if (import.meta.main) process.exitCode = main();
