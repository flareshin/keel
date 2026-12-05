import { copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { shlexQuote } from "../../measure/lib/measurekit/shlex.ts";
import { approvedFastForward } from "../../lib/evidence/activation.ts";
import { boundaryScanner, dataDir, keelHome, overlayDir, overlayPath } from "../lib/hookkit/env.ts";
import { FireLog } from "../lib/hookkit/fires.ts";
import * as knownvalues from "../lib/hookkit/knownvalues.ts";
import { readTsv } from "../lib/hookkit/overlay.ts";
import * as protocol from "../lib/hookkit/protocol.ts";
import type { Payload } from "../lib/hookkit/protocol.ts";
import { basename, environmentValue, expandUser, joinPath, normalizePath } from "../lib/hookkit/paths.ts";
import { editTarget, FieldTypeError, getField, isNonEmptyString, isRecord, jsonTypeName, textField } from "../lib/hookkit/fields.ts";
import { arraysEqual, partition, SPACE_CHARS, SPACE_CLASS, testCaseFolded, trimSpace, truncate, WORD_BOUNDARY } from "../lib/hookkit/text.ts";
import { compareCodePoints } from "../../measure/lib/measurekit/json.ts";
import { PROCEDURAL_KIND, WOULD_DENY } from "../../measure/lib/measurekit/fireslog.ts";
import { observedRuleIds } from "../../measure/lib/measurekit/ledger.ts";
import { globMatches } from "../../lib/evidence/glob.ts";
import { parseJson, parseJsonReadingNonFiniteNumbersAsZero, parsePayload } from "../lib/hookkit/json.ts";
import { isDirectory, isFile, isSymlink, isSystemError, resolveSymlinksKeepingMissingTail, tryReadText } from "../lib/hookkit/files.ts";
import { AttributeError, describeError, errorName, pythonTypeName, RecursionError, ValueError } from "../lib/hookkit/errors.ts";
import { readStdin } from "../lib/hookkit/stdio.ts";
import { addedComments, withStraightQuotes } from "./comments.ts";
import { notebookCellChange } from "./notebook.ts";
import type { CodeChange } from "./notebook.ts";
import { HOOK_GIT_TIMEOUT_SECONDS, findRepoKey, findToplevel, git, gitOutputOrNull, isCommit, isOutsideEveryRepository } from "../lib/hookkit/repo.ts";
import { RUN_TIME_WORD_RE } from "../lib/hookkit/commands.ts";
import type { SimpleCommand } from "../lib/hookkit/commands.ts";
import { hereStrings, parseCommands } from "../lib/hookkit/parser.ts";
import { configOverrides, ghSubcommandArgv, gitDirectory, gitSubcommand, gitSubcommandIndex, interpretPush, isConfigRead, nextWord, routesPushes } from "../lib/hookkit/gitargs.ts";
import { ADDED_TEXT_DIFF_ARGS, ADDED_TEXT_FLAGS, diffTextLines } from "../../measure/lib/measurekit/boundary.ts";
import { pushRemoteMirror } from "../../lib/evidence/gitcmd.ts";
import { mayLandOn, pushTargets } from "../../lib/evidence/push_destination.ts";
import * as registry from "../../lib/evidence/registry.ts";
import type { PushTarget } from "../../lib/evidence/push_destination.ts";
import type { ConfigView } from "../../lib/evidence/gitcmd.ts";
import { steps } from "../lib/hookkit/steps.ts";
import type { Step } from "../lib/hookkit/steps.ts";
import type { ConfigSetting } from "../lib/hookkit/gitargs.ts";
import { resolveDirectory } from "../lib/hookkit/variables.ts";
import { fileWriteOf, operands, writeTargets } from "../lib/hookkit/writes.ts";
import { runProcess } from "../../measure/lib/measurekit/subprocess.ts";
import { TimeoutExpired } from "../../measure/lib/measurekit/timeout.ts";
import { OSError, run } from "../lib/hookkit/subprocess.ts";
import type { CompletedProcess, RunOptions } from "../lib/hookkit/subprocess.ts";

const HOOK = "git-guard";
const K1 = "K1";
const F_ATTRIBUTION = "F-attribution";
const F_SECRETS = "F-secrets";
const F_FORCE_PUSH = "F-force-push";
const F_HOOKSKIP = "F-hookskip";
const C_ISOLATION = "C-isolation";
const C_COMMENTS = "C-comments";
const STDOUT_FD = "1";
const READ_WRITE_REDIRECT = "<>";
const LOOSE_DASHES = /[\u2010-\u2015\u2212]/gu;
const LOOSE_SINGLE_QUOTES = /[\u2018-\u201B]/gu;
const LOOSE_DOUBLE_QUOTES = /[\u201C-\u201F]/gu;
const LOOSE_SPACES = /[\u00A0\u2002-\u200A\u202F\u205F\u3000]/gu;
const TEE_SHORT_APPEND = /^-[^-]*a/u;
export const DROP_COMMENTS = "Remove the listed comment lines and resubmit the edit; put the reasoning in the reading guide.";
export const WRITE_MESSAGE_FILE = "Write the message to a file in a separate call, then pass it with a plain -F <path> (gh: --body-file <path>).";
const REPO_RULES_HEADER = ["origin_glob", "action", "pattern", "rule_id", "message"] as const;
const ACTION_DENY_COMMIT = "deny-commit";
const ACTION_DENY_PATH = "deny-path";
const ALWAYS_PROTECTED_BRANCHES = ["main", "master"];
export const BOUNDARY_TIMEOUT_SECONDS = 8;
const BOUNDARY_EXIT_CLEAN = 0;
const BOUNDARY_EXIT_HITS = 1;
const COMMIT_MESSAGE_OPTIONS: ReadonlySet<string> = new Set(["-m", "--message"]);
const COMMIT_FILE_OPTIONS: ReadonlySet<string> = new Set(["-F", "--file"]);
const COMMIT_STAGING_LONG_OPTIONS: ReadonlySet<string> = new Set(["--all"]);
const COMMIT_LONG_VALUE_OPTIONS: ReadonlySet<string> = new Set([
  "--message", "--file", "--author", "--date", "--cleanup", "--fixup", "--squash", "--reuse-message",
  "--reedit-message", "--template", "--trailer", "--pathspec-from-file",
]);
const COMMIT_MESSAGE_SOURCE_LONG_OPTIONS: readonly string[] = ["--message", "--file"];
const COMMIT_STAGING_SHORT_FLAGS: ReadonlySet<string> = new Set(["a"]);
const COMMIT_INTERACTIVE_LONG_OPTIONS: ReadonlySet<string> = new Set(["--patch", "--interactive"]);
const COMMIT_INTERACTIVE_SHORT_FLAGS: ReadonlySet<string> = new Set(["p"]);
const COMMIT_PATHSPEC_FILE_OPTION = "--pathspec-from-file";
const COMMIT_PATHSPEC_NUL_OPTION = "--pathspec-file-nul";
const ADD_INTERACTIVE_LONG_OPTIONS: ReadonlySet<string> = new Set(["--patch", "--interactive", "--edit"]);
const ADD_INTERACTIVE_SHORT_FLAGS: ReadonlySet<string> = new Set(["p", "i", "e"]);
const INDEX_FILE_VARIABLE = "GIT_INDEX_FILE";
const CONFIG_VARIABLE_PREFIX = "GIT_CONFIG_";
const CONFIG_LOCATION_VARIABLES: ReadonlySet<string> = new Set(["HOME", "XDG_CONFIG_HOME"]);
const INDEX_COPY_PREFIX = "keel-index-";
const NOT_STAGING = "not-staging";
const UNREPLAYABLE = "unreplayable";
const COMMIT_SHORT_VALUE_FLAGS: ReadonlySet<string> = new Set(["m", "F", "C", "c", "t"]);
const COMMIT_SHORT_ATTACHED_VALUE_FLAGS: ReadonlySet<string> = new Set(["S", "u"]);
const COMMIT_NO_VERIFY_SHORT_FLAG = "n";
const STAGING_SUBCOMMANDS: ReadonlySet<string> = new Set(["add", "stage"]);
const PLAIN_CALL_TEXT_RE = /^(?:[A-Za-z0-9 \t\n'"_.,:;=@%+\-\/]|&&)*$/;
const INERT_HEREDOC_SUBSTITUTION_START_RE = /\$\(cat <<'([^'\n]*)'\n/gu;
const INERT_HEREDOC_SUBSTITUTION_SHOWN = "heredoc";
const SHELL_QUOTING_CHAR_RE = /['"`\\]/u;
const LEADING_HOME_CD_RE = /^cd ~(?=[\/ \t])/;
const HOME_OPERAND = "~";
const CD_OPTION_PREFIXES: readonly string[] = ["-", "+"];
const CDPATH_SKIPPING_PREFIXES: readonly string[] = ["/", HOME_OPERAND, "./", "../"];
const CDPATH_SKIPPING_OPERANDS: ReadonlySet<string> = new Set([".", ".."]);
const UNREPLAYABLE_STAGING_TEXT =
  "This call pushes, and it also commits files staged in a way the hook cannot replay (a step other than a git add before the commit, interactive or patch staging, " +
  "a run-time expansion or unresolved directory in the staging command, or a staging command that fails), so the secret and path checks " +
  "cannot see what it would push; commit first, then push in a separate call.";
const UNKNOWN_REPOSITORY_TEXT =
  "The hook cannot tell which repository this commit lands in, so it cannot check that repository's commit rules; " +
  "run it in its own call as git -C <dir> commit with a literal directory.";
const UNKNOWN_PUSH_REPOSITORY_TEXT =
  "An earlier step may change the directory in a way the hook cannot follow (eval, builtin, source), so it cannot tell which repository " +
  "this push leaves from; run it in its own call as git -C <dir> push with a literal absolute directory.";
const COMMIT_IN_A_NAMED_REPOSITORY = "Run `git -C <dir> commit` in its own call, with a literal directory.";
const PUSH_IN_A_SEPARATE_CALL = "Commit in one call, then push in a separate call.";
const PUSH_WORD_RE = /\bpush\b/u;
const PR_BODY_FILE_LONG_OPTION = "--body-file";
const PR_BODY_FILE_OPTIONS: ReadonlySet<string> = new Set(["-F", PR_BODY_FILE_LONG_OPTION]);
const PR_BODY_FILE_SHORT_FLAG = "F";
const SHORT_FLAG_CLUSTER_RE = /^-[^-]./u;
const UNREAD_WORD_RE = /[$`]|\\\n/u;
const PR_TEXT_SUBCOMMANDS: ReadonlySet<string> = new Set(["create", "edit", "merge"]);
const DIRECTORY_MOVES: ReadonlySet<string> = new Set(["cd", "pushd", "popd"]);
const ANCHOR_KEEPING_PROGRAMS: ReadonlySet<string> = new Set(["git", "gh"]);
const SCRIPT_RUNNERS_IN_THIS_SHELL: ReadonlySet<string> = new Set(["source", "."]);
const BUILTIN_PREFIX_WORDS: ReadonlySet<string> = new Set(["builtin", "command", "--"]);
const LITERAL_ABSOLUTE_DIRECTORY_RE = /^\/[^$`\\]*$/u;
const NEW_REPOSITORY_PUSH_OPTIONS: ReadonlySet<string> = new Set(["--push", "--push=true"]);
const NEW_REPOSITORY_SOURCE_OPTIONS = ["--source", "-s"];
const ATTACHED_SOURCE_RE = /^-s(?=[^=])/u;
const UNPUSHED = ["--not", "--remotes"];
const PUSHED_DIFF_ARGS = [
  "-c", "core.quotePath=false", "-c", "log.showRoot=true",
  "log", "-p", "--remerge-diff", ...ADDED_TEXT_FLAGS, "--format=",
];
const COMMITS_AS_PUSHED = { GIT_NO_REPLACE_OBJECTS: "1" };
const STDIN_PATH = "-";
const KEEL_CLI_NAMES: ReadonlySet<string> = new Set(["keel", "keel.ts"]);
const LINK_TOOL_RE = /\/bin\/link(?:\.ts)?$/iu;
const LINK_CHANGING_FLAGS: ReadonlySet<string> = new Set(["--write", "--unlink"]);
const CLAUDE_PLUGIN_COMMANDS: ReadonlySet<string> = new Set(["plugin", "plugins"]);
const READ_ONLY_PLUGIN_SUBCOMMANDS: ReadonlySet<string> = new Set(["", "list", "validate", "help", "details", "eval", "test"]);
const READ_ONLY_MARKETPLACE_SUBCOMMANDS: ReadonlySet<string> = new Set(["", "list", "help"]);
const MARKETPLACE_SUBCOMMAND = "marketplace";
const HELP_OPTIONS: ReadonlySet<string> = new Set(["--help", "-h"]);
const PLUGIN_BOOLEAN_FLAGS: ReadonlySet<string> = new Set([...HELP_OPTIONS, "--json", "--claudeai", "--keep-data", "--prune", "-a", "--all", "-y", "--yes", "--dry-run", "--push", "-f", "--force", "--values-stdin", "--discard"]);
const INSTALL_CHANGE_TEXT = "changes keel's links or the installed plugins, and with them the hooks every session runs; " +
  "the user runs it from their own terminal outside Claude Code.";
const COMMIT_MESSAGE_SHOWN = "commit message";
const UNREAD_MESSAGE_TEXT = "Known values are loaded, and this commit message or PR text reaches git or gh in a form the hook does not read: " +
  "stdin, a here-string or pipe, a $ or backtick expansion, a line continuation inside quotes, an abbreviated option, a short-flag cluster, " +
  "or a file that does not exist yet.";
const PR_TEXT_SHOWN = "PR text";
const COMMAND_SHOWN = "command";
const HOOKED_SUBCOMMANDS: ReadonlySet<string> = new Set(["commit", "merge", "push"]);
const NO_VERIFY_OPTION = "--no-verify";
const NO_VERIFY_UNIQUE_FROM = "--no-".length;
const LIVE_MOVING_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "checkout", "switch", "restore", "reset", "add", "rm", "mv", "commit", "cherry-pick", "revert", "am", "apply",
  "merge", "rebase", "pull", "stash", "clean",
]);
const HOOKS_PATH_KEY = "core.hookspath";
const DISABLE_HOOKS_KEY = "disableAllHooks";
const DISABLE_HOOKS_RE = new RegExp(`"?disableAllHooks"?[${SPACE_CHARS}]*[:=][${SPACE_CHARS}]*true`, "u");
const SETTINGS_OPTIONS = ["--settings"];
const DISALLOWED_TOOLS_OPTIONS = ["--disallowedTools", "--disallowed-tools"];
const AGENT_WRITE_TOOLS = ["Bash", "Edit", "Write"];
const FIRES_LOG = joinPath("logs", "keel-fires.jsonl");
const KNOWN_VALUES_FILE = ["git-guard", "known-values.tsv"] as const;
const NOT_TEXT_PATH = "(a path that is not text)";
const PROTECTED_TEXT: Readonly<Record<string, string>> = {
  [K1]: "Evidence is written only by keel itself, never by a tool call: %s.",
  [F_HOOKSKIP]: "keel-fires.jsonl is written only by the hooks, never by a tool call: %s.",
};

const AI_TOOLS = "(claude|anthropic|codex|openai)";
const ATTRIBUTION_RE = new RegExp(
  `co-authored-by:${SPACE_CLASS}*${AI_TOOLS}` +
  `|(generated|created|written|authored|co-authored|assisted|aided|helped|powered|built|made|developed` +
  `|drafted|produced|crafted|implemented|reviewed)${SPACE_CLASS}+(with|by|using|via)${SPACE_CLASS}[^\\n]{0,24}${AI_TOOLS}` +
  `|${AI_TOOLS}[${SPACE_CHARS}._-]+(generated|assisted|authored|written|created|powered)` +
  `|(help|assistance|thanks)${SPACE_CLASS}+(of|from|to)${SPACE_CLASS}[^\\n]{0,16}${AI_TOOLS}` +
  `|(https?://|//|@)(anthropic|claude)\\.(com|ai)|(anthropic|claude)\\.(com|ai)/` +
  "|\u{1F916}",
  "iu",
);
const LOOKS_GUARDED_RE = new RegExp(
  `${WORD_BOUNDARY}git${WORD_BOUNDARY}[^\\n]*${WORD_BOUNDARY}(commit|push)${WORD_BOUNDARY}` +
  `|${WORD_BOUNDARY}gh${WORD_BOUNDARY}[^\\n]*${WORD_BOUNDARY}pr${WORD_BOUNDARY}[^\\n]*${WORD_BOUNDARY}(create|edit|merge)${WORD_BOUNDARY}` +
  `|${WORD_BOUNDARY}gh${WORD_BOUNDARY}[^\\n]*${WORD_BOUNDARY}repo${WORD_BOUNDARY}[^\\n]*--push${WORD_BOUNDARY}` +
  `|${WORD_BOUNDARY}keel[${SPACE_CHARS}"'\\\\]+(approve|evidence)${WORD_BOUNDARY}|state/keel` +
  `|no-verify|hooksPath|disableAllHooks|keel-fires`,
  "iu",
);

interface Violation {
  ruleId: string;
  text: string;
  repo?: string | null;
  kind?: typeof PROCEDURAL_KIND;
}

interface CommitOption {
  stages: boolean;
  interactive: boolean;
  skipsHooks: boolean;
  valueName: string | null;
  attachedValue: string | null;
}

interface MessageSource {
  words: string[];
  files: string[];
  plain: boolean;
}

interface ReadMessage {
  texts: string[];
  plain: boolean;
}

function noCommitOption(): CommitOption {
  return { stages: false, interactive: false, skipsHooks: false, valueName: null, attachedValue: null };
}

function valueFollows(option: CommitOption): boolean {
  return option.valueName !== null && option.attachedValue === null;
}

export class GuardError extends Error {
  override name = "GuardError";
}

function main(): number {
  const raw = readStdin();
  let payload: Payload;
  let fires: FireLog;
  let violations: Violation[];
  try {
    payload = protocol.asBashCall(parsePayload(raw));
    fires = new FireLog(HOOK, getField(payload, "session_id") as string | null);
    violations = withoutKnownValues(findViolations(payload));
  } catch (error) {
    return failClosedIfGuarded(raw, error);
  }
  if (violations.length === 0) return protocol.EXIT_PASS;
  const observed = observedRuleIds(keelHome(), overlayDir());
  const enforced = violations.filter((violation) => !observed.has(violation.ruleId));
  for (const violation of violations) {
    const outcome = observed.has(violation.ruleId) ? WOULD_DENY : "deny";
    fires.append(violation.ruleId, outcome, { repo: violation.repo, detail: violation.text, kind: violation.kind });
  }
  if (enforced.length === 0) return protocol.EXIT_PASS;
  const bullets = enforced.map((violation): protocol.Bullet => [violation.ruleId, violation.text]);
  return protocol.deny(protocol.formatMessage(HOOK, "blocked", bullets, nextStepFor(payload, enforced)));
}

function nextStepFor(payload: Payload, violations: readonly Violation[]): string {
  if (violations.every((violation) => violation.ruleId === C_COMMENTS)) return DROP_COMMENTS;
  if (protocol.toolName(payload) !== "bash") return protocol.ASK_USER;
  const command = commandOf(protocol.toolInput(payload));
  if (violations.every((violation) => violation.text === UNREAD_MESSAGE_TEXT)) return WRITE_MESSAGE_FILE;
  const runOrAsk = mayHoldKnownValue(command)
    ? protocol.ASK_USER
    : protocol.runYourself(`cd ${shlexQuote(protocol.cwdOrProcessDirectory(payload))} && ${command}`);
  const onlyText = new Set(violations.map((violation) => violation.text)).size === 1 ? violations[0]?.text : undefined;
  if (onlyText === UNREPLAYABLE_STAGING_TEXT) return `${PUSH_IN_A_SEPARATE_CALL}\n${runOrAsk}`;
  if (onlyText === UNKNOWN_REPOSITORY_TEXT) return `${COMMIT_IN_A_NAMED_REPOSITORY}\n${runOrAsk}`;
  return runOrAsk;
}

function commandOf(toolArgs: Payload): string {
  return textField(toolArgs, "command");
}

function findViolations(payload: Payload): Violation[] {
  const name = protocol.toolName(payload);
  const toolArgs = protocol.toolInput(payload);
  const cwd = protocol.cwdOrProcessDirectory(payload);
  const isEdit = protocol.FILE_EDIT_TOOLS.has(name);
  if (!isEdit && name !== "bash") return [];
  const found = isEdit ? checkEdit(toolArgs, cwd) : checkBash(commandOf(toolArgs), cwd);
  if (found.length === 0) refuseNonTextCwd(payload);
  return found;
}

function refuseNonTextCwd(payload: Payload): void {
  textField(payload, "cwd");
}

function checkEdit(toolArgs: Payload, cwd: string): Violation[] {
  const { path: target, unreadable } = editTarget(toolArgs);
  if (target === "" && unreadable === null) return [];
  const edits = getField(toolArgs, "edits");
  const editList = Array.isArray(edits) ? edits : [];
  const text = editedText(toolArgs, editList);
  const targetPath = normalizePath(joinPath(cwd, expandUser(target)));
  const judged: Array<[shown: string, path: string]> = [];
  if (target !== "") judged.push([target, targetPath]);
  if (unreadable !== null) judged.push([NOT_TEXT_PATH, normalizePath(cwd)]);
  const found = unique(judged.flatMap(([shown, path]) => editViolations(shown, path, text)));
  if (target !== "") found.push(...commentViolations(toolArgs, editList, target, targetPath));
  if (found.length > 0) return found;
  if (unreadable !== null) throw unreadable;
  if (edits !== null && !Array.isArray(edits)) throw new TypeError(`edits is not a list: '${pythonTypeName(edits)}'`);
  return found;
}

function editViolations(shown: string, path: string, text: string): Violation[] {
  const violations: Violation[] = [];
  const rule = new ProtectedStore().ruleFor(path);
  if (rule) violations.push({ ruleId: rule, text: fillIn(PROTECTED_TEXT[rule] ?? "", shown) });
  const liveRoot = new LiveCheckouts().rootOf(path);
  if (liveRoot) violations.push(liveViolation(shown, liveRoot));
  if (isClaudeSettingsFile(path) && DISABLE_HOOKS_RE.test(text)) violations.push(disableHooksViolation(shown));
  return [...violations, ...knownValueViolations(() => knownvalues.numberedLines(shown, text))];
}

function commentViolations(toolArgs: Payload, edits: readonly unknown[], shown: string, path: string): Violation[] {
  return insideRepositoriesOnly(path, addedCommentViolations(toolArgs, edits, shown, path));
}

function insideRepositoriesOnly(path: string, violations: Violation[]): Violation[] {
  return violations.length > 0 && isOutsideEveryRepository(path) ? [] : violations;
}

function addedCommentViolations(toolArgs: Payload, edits: readonly unknown[], shown: string, path: string): Violation[] {
  const change = codeChange(toolArgs, edits, path);
  if (change === null) return [];
  const patched = patchedFile(toolArgs, change.before);
  if (patched !== null) return commentViolation(shown, addedComments(change.path, change.before, patched));
  const baselines = [change.before, ...patchRemovedLines(toolArgs)];
  const added = [...new Set(baselines.flatMap((before) => addedComments(change.path, before, change.after)))];
  return commentViolation(shown, added);
}

function patchedFile(toolArgs: Payload, before: string): string | null {
  const hunks = getField(toolArgs, "keel_hunks");
  if (getField(toolArgs, "keel_partial") !== true || !Array.isArray(hunks) || hunks.length === 0) return null;
  if (!hunks.every((hunk) => Array.isArray(hunk) && hunk.every((line) => typeof line === "string"))) return null;
  const anchors = getField(toolArgs, "keel_anchors") ?? hunks.map(() => "");
  if (!Array.isArray(anchors) || anchors.length !== hunks.length || !anchors.every((anchor) => typeof anchor === "string")) return null;
  const lines = (hunks as string[][]).flat();
  const changed = (sign: string) => lines.filter((line) => line.startsWith(sign)).map((line) => line.slice(1)).join("\n");
  if (changed("+") !== getField(toolArgs, "content") || changed("-") !== getField(toolArgs, "keel_removed")) return null;
  let text = before.split("\n");
  let cursor = 0;
  for (const [index, hunk] of (hunks as string[][]).entries()) {
    const anchor = anchors[index] as string;
    if (anchor !== "") {
      const anchorAt = anchorIndexOf(text, anchor, cursor);
      if (anchorAt === -1) return null;
      cursor = anchorAt + 1;
    }
    const oldLines = hunk.filter((line) => !line.startsWith("+")).map((line) => line.slice(1));
    const newLines = hunk.filter((line) => !line.startsWith("-")).map((line) => line.slice(1));
    const start = linesIndexOf(text, oldLines, cursor);
    const fitsElsewhere = anchor === "" && linesIndexOf(text, oldLines, start + 1) !== -1;
    if (oldLines.length === 0 || start === -1 || fitsElsewhere) return null;
    text = [...text.slice(0, start), ...newLines, ...text.slice(start + oldLines.length)];
    cursor = start + newLines.length;
  }
  return text.join("\n");
}

function anchorIndexOf(lines: readonly string[], anchor: string, from: number): number {
  const wanted = looseLine(anchor);
  const fits = lines.flatMap((line, index) => (index >= from && looseLine(line) === wanted ? [index] : []));
  return fits.length === 1 ? (fits[0] as number) : -1;
}

function looseLine(line: string): string {
  return trimSpace(line.replace(LOOSE_DASHES, "-").replace(LOOSE_SINGLE_QUOTES, "'").replace(LOOSE_DOUBLE_QUOTES, '"').replace(LOOSE_SPACES, " "));
}

function linesIndexOf(lines: readonly string[], block: readonly string[], from: number): number {
  for (let start = from; start + block.length <= lines.length; start += 1) {
    if (block.every((line, offset) => lines[start + offset] === line)) return start;
  }
  return -1;
}

function commentViolation(shown: string, added: readonly string[]): Violation[] {
  if (added.length === 0) return [];
  return [{ ruleId: C_COMMENTS, text: `${shown} adds or rewrites code comments: ${protocol.listed(added)}. Only tool directives and legal notices may stay.` }];
}

function codeChange(toolArgs: Payload, edits: readonly unknown[], path: string): CodeChange | null {
  const diskText = tryReadText(path);
  if (getField(toolArgs, "new_source") !== null) return notebookCellChange(path, diskText, toolArgs);
  const before = (diskText ?? "").replaceAll("\r\n", "\n");
  const after = fileAfterEdit(toolArgs, edits, before);
  return after === null ? null : { path, before, after };
}

function patchRemovedLines(toolArgs: Payload): string[] {
  const removed = getField(toolArgs, "keel_removed");
  return getField(toolArgs, "keel_partial") === true && typeof removed === "string" ? [removed] : [];
}

function fileAfterEdit(toolArgs: Payload, edits: readonly unknown[], before: string): string | null {
  const content = getField(toolArgs, "content");
  if (typeof content === "string") return content;
  let text = before;
  for (const replacement of [toolArgs, ...edits.filter(isRecord)]) {
    const oldString = getField(replacement, "old_string");
    const newString = getField(replacement, "new_string");
    if (typeof oldString !== "string" || typeof newString !== "string") continue;
    const matched = matchedOldString(text, oldString);
    if (matched === null) return null;
    text = getField(replacement, "replace_all") === true ? text.replaceAll(matched, () => newString) : text.replace(matched, () => newString);
  }
  return text;
}

function matchedOldString(text: string, oldString: string): string | null {
  if (text.includes(oldString)) return oldString;
  const start = withStraightQuotes(text).indexOf(withStraightQuotes(oldString));
  return start === -1 ? null : text.slice(start, start + oldString.length);
}

function fillIn(template: string, value: string): string {
  return template.replace("%s", () => value);
}

function editedText(toolArgs: Payload, edits: readonly unknown[]): string {
  const parts: unknown[] = ["content", "new_string", "new_source"].map((key) => getField(toolArgs, key));
  for (const edit of edits) parts.push(isRecord(edit) ? getField(edit, "new_string") : null);
  return parts.filter((part): part is string => typeof part === "string").join("\n");
}

function checkBash(command: string, cwd: string): Violation[] {
  const call = steps(command, cwd);
  const callHeredocs = call.flatMap((step) => step.heredocs);
  const violations = [
    ...checkKeelCommands(call), ...checkInstallChanges(call), ...checkProtectedWrites(call), ...checkLiveCheckouts(call), ...checkHookSkips(call),
    ...checkHookDisablingWrites(call), ...checkCommentWrites(call),
  ];
  const plainCallText = PLAIN_CALL_TEXT_RE.test(command.replace(LEADING_HOME_CD_RE, "cd "));
  call.forEach((step, index) => violations.push(...checkGitOrPr(step, call, index, callHeredocs, plainCallText)));
  const found = unique(violations);
  return call.some(mayPush) ? found : found.filter((violation) => violation.text !== UNREPLAYABLE_STAGING_TEXT);
}

function mayPush(step: Step): boolean {
  const subcommand = gitSubcommand(step.argv);
  if (subcommand === "commit") return false;
  return RUN_TIME_WORD_RE.test(subcommand ?? "") || step.argv.some((word) => PUSH_WORD_RE.test(word));
}

function checkCommentWrites(call: readonly Step[]): Violation[] {
  return call.flatMap((step, index) => {
    const body = stdinBody(call, index);
    if (body === null) return [];
    return shellWrites(step).flatMap(({ target, appends }) => {
      const path = resolveDirectory(step.directory, target, step.expansion);
      const disk = (tryReadText(path) ?? "").replaceAll("\r\n", "\n");
      return insideRepositoriesOnly(path, commentViolation(target, addedComments(path, disk, appends ? disk + body : body)));
    });
  });
}

function stdinBody(call: readonly Step[], index: number): string | null {
  const step = call[index];
  if (step === undefined || !copiesStdin(step)) return null;
  const bodies = [...step.heredocs, ...hereStrings(step.command).map((text) => text + "\n")];
  if (bodies.length > 0) return bodies.length === 1 ? (bodies[0] ?? null) : null;
  const previous = call[index - 1];
  const pipedFromPrevious = previous !== undefined && previous.command.pipesToNext && !sendsStdoutAway(previous);
  return pipedFromPrevious ? stdinBody(call, index - 1) : null;
}

function sendsStdoutAway(step: Step): boolean {
  const duplicatesStdout = step.command.redirects.some((redirect) =>
    redirect.op === ">&" && (redirect.fd === undefined || redirect.fd === STDOUT_FD) && redirect.target !== STDOUT_FD);
  return duplicatesStdout || stdoutRedirects(step).length > 0;
}

function copiesStdin(step: Step): boolean {
  return step.name === "tee" || (step.name === "cat" && step.argv.slice(1).every((arg) => arg === "-"));
}

function shellWrites(step: Step): Array<{ target: string; appends: boolean }> {
  const redirects = stdoutRedirects(step);
  if (step.name !== "tee") return redirects;
  const args = step.argv.slice(1);
  const optionsEnd = args.includes("--") ? args.indexOf("--") : args.length;
  const appends = args.slice(0, optionsEnd).some((arg) => arg === "--append" || TEE_SHORT_APPEND.test(arg));
  return [...operands("tee", args).map((target) => ({ target, appends })), ...redirects];
}

function stdoutRedirects(step: Step): Array<{ target: string; appends: boolean }> {
  return step.command.redirects.flatMap((redirect) => {
    const write = fileWriteOf(redirect);
    const toStdout = redirect.fd === undefined ? redirect.op !== READ_WRITE_REDIRECT : redirect.fd === STDOUT_FD;
    return write === null || !toStdout ? [] : [write];
  });
}

function checkKeelCommands(call: readonly Step[]): Violation[] {
  const violations: Violation[] = [];
  for (const step of call) {
    const keelArgs = keelArguments(step.argv);
    if (keelArgs[0] === "approve") {
      violations.push({ ruleId: K1, text: "`keel approve` is the user's act; it runs only in the user's own terminal." });
    }
    if (keelArgs[0] === "update") {
      violations.push({ ruleId: F_HOOKSKIP, text: `\`keel update\` ${INSTALL_CHANGE_TEXT}` });
    }
    if (keelArgs[0] === "evidence" && keelArgs[1] === "write-review") {
      violations.push({ ruleId: K1, text: "Review evidence is written by report-gate from a reviewer's report, never by a command." });
    }
  }
  return violations;
}

function keelArguments(argv: readonly string[]): string[] {
  const index = argv.findIndex((word) => KEEL_CLI_NAMES.has(basename(word).toLowerCase()));
  return index < 0 ? [] : argv.slice(index + 1);
}

function checkInstallChanges(call: readonly Step[]): Violation[] {
  return call.flatMap((step) => {
    const command = linkChange(step) ?? pluginChange(step.argv);
    return command === null ? [] : [{ ruleId: F_HOOKSKIP, text: `\`${command}\` ${INSTALL_CHANGE_TEXT}` }];
  });
}

function linkChange(step: Step): string | null {
  const index = step.argv.findIndex((word) => LINK_TOOL_RE.test(resolveDirectory(step.directory, word, step.expansion)));
  if (index < 0 || !step.argv.slice(index + 1).some((arg) => LINK_CHANGING_FLAGS.has(arg))) return null;
  return step.argv.slice(index).join(" ");
}

function pluginChange(argv: readonly string[]): string | null {
  const claude = argv.findIndex((word) => basename(word).toLowerCase() === "claude");
  if (claude < 0) return null;
  const args = argv.slice(claude + 1);
  const words = args.filter((word) => !word.startsWith("-"));
  const plugin = words.findIndex((word) => CLAUDE_PLUGIN_COMMANDS.has(word));
  if (plugin < 0 || asksForHelp(args)) return null;
  const [subcommand = "", action = ""] = words.slice(plugin + 1);
  const readOnly = subcommand === MARKETPLACE_SUBCOMMAND ? READ_ONLY_MARKETPLACE_SUBCOMMANDS.has(action) :
    READ_ONLY_PLUGIN_SUBCOMMANDS.has(subcommand);
  return readOnly ? null : argv.slice(claude).join(" ");
}

function asksForHelp(args: readonly string[]): boolean {
  const optionsEnd = args.includes("--") ? args.indexOf("--") : args.length;
  const options = args.slice(0, optionsEnd);
  return options.some((arg, index) => HELP_OPTIONS.has(arg) && leavesTheNextWordFree(options[index - 1] ?? ""));
}

function leavesTheNextWordFree(previous: string): boolean {
  return !previous.startsWith("-") || previous.includes("=") || PLUGIN_BOOLEAN_FLAGS.has(previous);
}

function checkProtectedWrites(call: readonly Step[]): Violation[] {
  const store = new ProtectedStore();
  const hits = new Map<string, string[]>();
  for (const step of call) {
    const targets = writeTargets(step.command);
    for (const path of [...targets.written, ...targets.removed]) {
      collect(hits, store.ruleFor(resolveDirectory(step.directory, path, step.expansion)), path);
    }
    if (targets.unknown) collect(hits, store.ruleFor(step.directory), step.directory);
  }
  return Array.from(hits, ([rule, paths]) => ({ ruleId: rule, text: fillIn(PROTECTED_TEXT[rule] ?? "", protocol.listed(paths)) }));
}

function collect(hits: Map<string, string[]>, rule: string | null, path: string): void {
  if (!rule) return;
  const paths = hits.get(rule) ?? [];
  paths.push(path);
  hits.set(rule, paths);
}

export function checkLiveCheckouts(call: readonly Step[]): Violation[] {
  const live = new LiveCheckouts();
  if (live.roots.length === 0) return [];
  const hits = new Map<string, string[]>();
  for (const step of call) {
    const targets = writeTargets(step.command);
    for (const path of [...targets.written, ...targets.removed]) {
      const [root, unresolvedCd] = liveRootOfWrite(live, step, path, call[0]?.directory ?? "");
      collect(hits, root, unresolvedCd ? `${path} (after a \`cd\` the hook cannot resolve, judged where the call starts)` : path);
    }
    const index = gitSubcommandIndex(step.argv);
    const subcommand = index === null ? undefined : step.argv[index];
    if (index !== null && subcommand !== undefined && LIVE_MOVING_SUBCOMMANDS.has(subcommand)) {
      const toplevel = findToplevel(gitDirectory(step.argv, step.directory, step.expansion));
      if (toplevel && live.rootOf(toplevel) === toplevel && isApprovedFastForward(step.argv.slice(index), toplevel)) continue;
      collect(hits, toplevel ? live.rootOf(toplevel) : null, `git ${subcommand}`);
    }
  }
  return Array.from(hits, ([root, whats]) => liveViolation(protocol.listed([...new Set(whats)]), root));
}

function isApprovedFastForward(args: readonly string[], repo: string): boolean {
  if (args.length !== 3 || args[0] !== "merge" || args[1] !== "--ff-only") return false;
  return approvedFastForward(repo, args[2] ?? "");
}

function liveViolation(whats: string, root: string): Violation {
  const parent = basename(root);
  return {
    ruleId: C_ISOLATION,
    text: `${root} is a live checkout. Work in a worktree: \`git -C ${root} worktree add ../${parent}-wt/<topic> -b <topic>\`; ` +
      `the live checkout needs an exact-commit owner-approved, gate-verified fast-forward; otherwise the user runs \`git -C ${root} merge --no-ff refs/heads/<branch>\`. ` +
      `Inside it: ${whats}.`,
  };
}

function checkHookDisablingWrites(call: readonly Step[]): Violation[] {
  const targets = writtenPaths(call).filter(isClaudeSettingsFile);
  if (targets.length === 0 || !DISABLE_HOOKS_RE.test(callText(call))) return [];
  return [disableHooksViolation(protocol.listed(targets))];
}

function disableHooksViolation(target: string): Violation {
  return { ruleId: F_HOOKSKIP, text: `${target} would set ${DISABLE_HOOKS_KEY}, switching keel's hooks off.` };
}

function writtenPaths(call: readonly Step[]): string[] {
  return call.flatMap((step) => writeTargets(step.command).written.map((path) => resolveDirectory(step.directory, path, step.expansion)));
}

function callText(call: readonly Step[]): string {
  const parts = call.flatMap((step) => [...step.argv, ...step.heredocs]);
  parts.push(...call.flatMap((step) => step.command.assignments.map(([, value]) => value)));
  return parts.join("\n");
}

function checkHookSkips(call: readonly Step[]): Violation[] {
  const violations: Violation[] = [];
  for (const step of call) {
    if (step.name === "claude" && childClaudeDisablesHooks(step.argv.slice(1))) {
      violations.push({
        ruleId: F_HOOKSKIP,
        text: `A child \`claude --settings\` carrying ${DISABLE_HOOKS_KEY} runs with keel's hooks off; drop it, or disallow Bash, Edit ` +
          "and Write for that child.",
      });
    }
    const index = gitSubcommandIndex(step.argv);
    const why = index === null ? null : gitHookSkip(step, index);
    if (why) violations.push({ ruleId: F_HOOKSKIP, text: why + " The repo's hooks run keel's checks; run the command without it." });
  }
  return violations;
}

function childClaudeDisablesHooks(args: readonly string[]): boolean {
  const inlineSettings = optionValues(args, SETTINGS_OPTIONS).filter((value) => trimSpace(value).startsWith("{"));
  if (!inlineSettings.some(settingsDisableHooks)) return false;
  const disallowed = new Set(optionValues(args, DISALLOWED_TOOLS_OPTIONS).flatMap(
    (value) => value.split(new RegExp(`[,${SPACE_CHARS}]+`)).filter((tool) => tool !== "")));
  return !AGENT_WRITE_TOOLS.every((tool) => disallowed.has(tool));
}

function optionValues(args: readonly string[], names: readonly string[]): string[] {
  const values: string[] = [];
  let index = 0;
  while (index < args.length) {
    const word = args[index] ?? "";
    if (names.includes(word)) {
      index += 1;
      while (index < args.length && !(args[index] ?? "").startsWith("-")) {
        values.push(args[index] ?? "");
        index += 1;
      }
      continue;
    }
    if (names.some((name) => word.startsWith(name + "="))) values.push(partition(word, "=")[2]);
    index += 1;
  }
  return values;
}

function settingsDisableHooks(text: string): boolean {
  let settings: unknown;
  try {
    settings = parseJsonReadingNonFiniteNumbersAsZero(text);
  } catch (error) {
    if (!(error instanceof ValueError)) throw error;
    return DISABLE_HOOKS_RE.test(text);
  }
  return isRecord(settings) && getField(settings, DISABLE_HOOKS_KEY) === true;
}

function gitHookSkip(step: Step, index: number): string | null {
  const gitGlobals = step.argv.slice(1, index);
  const subcommand = step.argv[index] ?? "";
  const args = step.argv.slice(index + 1);
  const configValues = gitGlobals.map((word) => (word.startsWith("-c") && word.length > 2 ? word.slice(2) : word));
  if (configValues.some((value) => value.toLowerCase().startsWith(HOOKS_PATH_KEY + "="))) {
    return "`-c core.hooksPath=…` points git at other hooks for this command.";
  }
  if (HOOKED_SUBCOMMANDS.has(subcommand) && skipsHooks(subcommand, args)) return `\`git ${subcommand} --no-verify\` skips the repo's hooks.`;
  if (subcommand === "commit" && args.some((arg) => arg.startsWith("-") && readCommitOption(arg).skipsHooks)) {
    return "`git commit -n` skips the repo's hooks.";
  }
  if (subcommand === "config" && args.some((arg) => arg.toLowerCase() === HOOKS_PATH_KEY) && !isConfigRead(args)) {
    return "`git config core.hooksPath` points git at other hooks.";
  }
  return null;
}

function skipsHooks(subcommand: string, args: readonly string[]): boolean {
  if (subcommand === "push") return interpretPush(args).skipsHooks;
  return args.some((arg) => {
    const spelled = partition(arg, "=")[0];
    return spelled.length > NO_VERIFY_UNIQUE_FROM && NO_VERIFY_OPTION.startsWith(spelled);
  });
}

function checkGitOrPr(
  step: Step, call: readonly Step[], index: number, callHeredocs: readonly string[], plainCallText: boolean,
): Violation[] {
  const heredocSubstitutionsInert = shownHeredocSubstitutionsAreParsedOnes(step, call);
  if (step.name === "gh") {
    const ghArgv = ghSubcommandArgv(step.argv);
    return [...checkPrText(ghArgv, step, callHeredocs, heredocSubstitutionsInert), ...checkNewRepositoryPush(ghArgv, step, call.slice(0, index), plainCallText)];
  }
  const argv = step.argv;
  const position = gitSubcommandIndex(argv);
  if (position === null) return [];
  const repoDirectory = gitDirectory(argv, step.directory, step.expansion);
  if (argv[position] === "commit") {
    return checkCommit(argv.slice(position + 1), step, repoDirectory, call.slice(0, index), callHeredocs, heredocSubstitutionsInert, plainCallText);
  }
  if (argv[position] !== "push") return [];
  if (shellMayBeElsewhere(step, call.slice(0, index), namesLiteralAbsoluteDirectory(argv), plainCallText)) return [proceduralViolation(null, UNKNOWN_PUSH_REPOSITORY_TEXT)];
  const args = argv.slice(position + 1);
  const resolve = (directory: string) => gitDirectory(argv, directory, step.expansion);
  const others = otherRepositories(repoDirectory, otherDirectories(step, call.slice(0, index), plainCallText).map(resolve));
  const view = pushConfigView(argv.slice(1, position), step);
  return [repoDirectory, ...others].flatMap((directory) => checkPush(args, directory, view));
}

function otherDirectories(step: Step, earlierSteps: readonly Step[], plainCallText: boolean): string[] {
  const trackedExactly = plainCallText && earlierSteps.every((earlier) => earlier.command.andsToNext);
  return trackedExactly ? [] : earlierSteps.map((earlier) => earlier.directory).filter((directory) => directory !== step.directory);
}

function otherRepositories(repoDirectory: string, directories: readonly string[]): string[] {
  const own = findToplevel(repoDirectory);
  const toplevels = directories.map(findToplevel).filter((toplevel): toplevel is string => toplevel !== null && toplevel !== own);
  return [...new Set(toplevels)];
}

function checkNewRepositoryPush(ghArgv: readonly string[], step: Step, earlierSteps: readonly Step[], plainCallText: boolean): Violation[] {
  const [, group, ...args] = ghArgv;
  if (group !== "repo" || !args.some((arg) => NEW_REPOSITORY_PUSH_OPTIONS.has(arg))) return [];
  const separated = args.map((arg) => arg.replace(ATTACHED_SOURCE_RE, "-s="));
  const source = optionValues(separated, NEW_REPOSITORY_SOURCE_OPTIONS)[0] ?? ".";
  if (shellMayBeElsewhere(step, earlierSteps, LITERAL_ABSOLUTE_DIRECTORY_RE.test(source), plainCallText)) return [proceduralViolation(null, UNKNOWN_PUSH_REPOSITORY_TEXT)];
  const otherDirectoriesOfTheShell = otherDirectories(step, earlierSteps, plainCallText);
  const resolve = (directory: string) => resolveDirectory(directory, source, step.expansion);
  const sourceDirectory = resolve(step.directory);
  const others = otherRepositories(sourceDirectory, otherDirectoriesOfTheShell.map(resolve));
  return [sourceDirectory, ...others].flatMap((directory) => checkPush(["origin", "HEAD"], directory, pushConfigView([], step)));
}

function checkPrText(
  ghArgv: readonly string[], step: Step, callHeredocs: readonly string[], heredocSubstitutionsInert: boolean,
): Violation[] {
  const args = prTextArgs(ghArgv);
  if (args === null) return [];
  const message = readMessage(prMessageSource(args, heredocSubstitutionsInert), step, step.directory);
  const text = [...callHeredocs, ...message.texts].join("\n");
  const violations = [...commandTextSecretViolations(PR_TEXT_SHOWN, text), ...unreadMessageViolations(message)];
  if (!testCaseFolded(ATTRIBUTION_RE, text)) return violations;
  return [{
    ruleId: F_ATTRIBUTION,
    text: "AI-tool attribution in a PR title or body, a merge commit message, or text this call writes for them; remove it.",
  }, ...violations];
}

function checkCommit(
  args: readonly string[], step: Step, repoDirectory: string, earlierSteps: readonly Step[], callHeredocs: readonly string[],
  heredocSubstitutionsInert: boolean, plainCallText: boolean,
): Violation[] {
  const violations: Violation[] = [];
  const message = readMessage(commitMessageSource(args, heredocSubstitutionsInert), step, repoDirectory);
  const text = [...callHeredocs, ...message.texts].join("\n");
  if (testCaseFolded(ATTRIBUTION_RE, text)) {
    violations.push({ ruleId: F_ATTRIBUTION, text: "AI-tool attribution in the commit message; remove it." });
  }
  violations.push(...commandTextSecretViolations(COMMIT_MESSAGE_SHOWN, text), ...unreadMessageViolations(message));
  const toplevel = findToplevel(repoDirectory);
  if (toplevel === null || shellMayBeElsewhere(step, earlierSteps, namesLiteralAbsoluteDirectory(step.argv), plainCallText)) {
    const repoUnknown = !plainCallText || isUnresolved(repoDirectory) || earlierSteps.length > 0;
    return repoUnknown ? [...violations, proceduralViolation(null, UNKNOWN_REPOSITORY_TEXT)] : violations;
  }
  const repoKey = findRepoKey(toplevel);
  const staging = sameCallStaging(args, repoDirectory, earlierSteps, toplevel, plainCallText);
  return [...violations, ...stagedContentViolations(staging, toplevel, repoKey, earlierSteps)];
}

function shellMayBeElsewhere(step: Step, earlierSteps: readonly Step[], namesItsDirectory: boolean, plainCallText: boolean): boolean {
  if (namesItsDirectory) return false;
  const before = earlierSteps.filter((earlier) => !isAncestorOf(earlier.command, step.command));
  let lastUnseenMove = -1;
  for (const [position, earlier] of before.entries()) if (mayMoveUnseen(earlier)) lastUnseenMove = position;
  if (lastUnseenMove < 0) return false;
  const after = before.slice(lastUnseenMove + 1);
  if (!plainCallText) return true;
  return !after.some((earlier, position) => isLiteralAbsoluteCd(earlier) && after.slice(position).every(keepsTheAnchor));
}

function keepsTheAnchor(step: Step): boolean {
  return step.command.andsToNext && (isLiteralAbsoluteCd(step) || ANCHOR_KEEPING_PROGRAMS.has(step.command.argv[0] ?? ""));
}

function isAncestorOf(candidate: SimpleCommand, command: SimpleCommand): boolean {
  for (let parent = command.parent; parent !== null; parent = parent.parent) if (parent === candidate) return true;
  return false;
}

function isLiteralAbsoluteCd(step: Step): boolean {
  const [name, target, ...rest] = step.command.argv;
  return name === "cd" && rest.length === 0 && LITERAL_ABSOLUTE_DIRECTORY_RE.test(target ?? "");
}

function namesLiteralAbsoluteDirectory(argv: readonly string[]): boolean {
  const directories = optionValues(argv.slice(1, gitSubcommandIndex(argv) ?? undefined), ["-C"]);
  return directories.length > 0 && directories.every((directory) => LITERAL_ABSOLUTE_DIRECTORY_RE.test(directory));
}

function mayMoveUnseen(step: Step): boolean {
  const viaBuiltin = step.argv[0] === "builtin";
  const words = viaBuiltin ? withoutBuiltinPrefix(step.argv) : step.argv;
  const [name = "", ...args] = words;
  if (SCRIPT_RUNNERS_IN_THIS_SHELL.has(name)) return true;
  if (name === "eval") return steps(args.join(" "), step.directory).some((inner) => DIRECTORY_MOVES.has(inner.name) || mayMoveUnseen(inner));
  return viaBuiltin && DIRECTORY_MOVES.has(name);
}

function withoutBuiltinPrefix(argv: readonly string[]): readonly string[] {
  let start = 0;
  while (start < argv.length && (BUILTIN_PREFIX_WORDS.has(argv[start] ?? "") || (start > 0 && (argv[start] ?? "").startsWith("-")))) start += 1;
  return argv.slice(start);
}

function stagedContentViolations(
  staging: readonly StagingCommand[] | null, toplevel: string, repoKey: string | null, earlierSteps: readonly Step[],
): Violation[] {
  if (staging !== null && staging.length === 0) return indexViolations(toplevel, repoKey, {});
  const found = staging === null ? null : checkAgainstIndexCopy(toplevel, staging, (env) => indexViolations(toplevel, repoKey, env));
  if (found !== null) return found;
  const text = mayLandWhereCommitsAreForbidden(earlierSteps, toplevel) ? UNKNOWN_REPOSITORY_TEXT : UNREPLAYABLE_STAGING_TEXT;
  return [proceduralViolation(repoKey, text), ...indexViolations(toplevel, repoKey, {})];
}

function mayLandWhereCommitsAreForbidden(earlierSteps: readonly Step[], toplevel: string): boolean {
  const directories = new Set(earlierSteps.map((step) => step.directory));
  return [...directories].map(findToplevel).some((visited) =>
    visited !== null && visited !== toplevel && repoRuleViolations(findRepoKey(visited), [], [ACTION_DENY_COMMIT]).length > 0);
}

function nulSeparated(names: string): string[] {
  return names.split("\0").filter((name) => name !== "");
}

function proceduralViolation(repoKey: string | null, text: string): Violation {
  return { ruleId: F_SECRETS, repo: repoKey, kind: PROCEDURAL_KIND, text };
}

function indexViolations(toplevel: string, repoKey: string | null, env: NodeJS.ProcessEnv): Violation[] {
  const staged = nulSeparated(gitOutputOrNull(["diff", "--cached", "--name-only", "-z"], toplevel, env) ?? "");
  return [
    ...repoRuleViolations(repoKey, staged, [ACTION_DENY_COMMIT, ACTION_DENY_PATH]),
    ...scanStagedSecrets(toplevel, repoKey, env),
    ...knownValueViolations(
      () => diffTextLines(gitTextOrRaise([...ADDED_TEXT_DIFF_ARGS, "--cached"], toplevel, env)), repoKey),
  ];
}

interface StagingCommand {
  directory: string;
  args: string[];
}

type EarlierStaging = StagingCommand | typeof NOT_STAGING | typeof UNREPLAYABLE;

function sameCallStaging(
  args: readonly string[], repoDirectory: string, earlierSteps: readonly Step[], toplevel: string, plainCallText: boolean,
): StagingCommand[] | null {
  const commands: StagingCommand[] = [];
  let replayable = plainCallText;
  for (const [position, step] of earlierSteps.entries()) {
    if (position === 0 && entersOneDirectoryExactly(step)) continue;
    const staging = earlierStaging(step, toplevel);
    if (staging === UNREPLAYABLE) return null;
    if (staging === NOT_STAGING) replayable = false;
    else commands.push(staging);
  }
  const own = commitStaging(args, repoDirectory, toplevel);
  if (own === null) return null;
  const staging = [...commands, ...own];
  return staging.length > 0 && !replayable ? null : staging;
}

function entersOneDirectoryExactly(step: Step): boolean {
  const command = step.command;
  const [name, operand, ...extra] = command.argv;
  if (name !== "cd" || operand === undefined || operand === "" || extra.length > 0) return false;
  if (command.nested || !command.andsToNext) return false;
  if (command.assignments.length > 0 || command.redirects.length > 0 || command.heredocs.length > 0) return false;
  if (CD_OPTION_PREFIXES.some((prefix) => operand.startsWith(prefix)) || namesAnotherUsersHome(operand)) return false;
  if (cdpathMaySearch(operand)) return false;
  return reachesOneDirectoryLogicallyAndPhysically(step, operand);
}

function namesAnotherUsersHome(operand: string): boolean {
  return operand.startsWith(HOME_OPERAND) && operand !== HOME_OPERAND && !operand.startsWith(HOME_OPERAND + "/");
}

function cdpathMaySearch(operand: string): boolean {
  if (!environmentValue("CDPATH")) return false;
  return !CDPATH_SKIPPING_OPERANDS.has(operand) && !CDPATH_SKIPPING_PREFIXES.some((prefix) => operand.startsWith(prefix));
}

function reachesOneDirectoryLogicallyAndPhysically(step: Step, operand: string): boolean {
  const logical = resolveDirectory(step.directory, operand, step.expansion);
  const physical = joinPath(step.directory, expandUser(operand));
  if (!isDirectory(logical)) return false;
  try {
    return realpathSync.native(logical) === realpathSync.native(physical);
  } catch (error) {
    if (isSystemError(error)) return false;
    throw error;
  }
}

function earlierStaging(step: Step, toplevel: string): EarlierStaging {
  const index = gitSubcommandIndex(step.argv);
  if (index === null || !STAGING_SUBCOMMANDS.has(step.argv[index] ?? "")) return NOT_STAGING;
  const directory = gitDirectory(step.argv, step.directory, step.expansion);
  if (isUnresolved(directory)) return UNREPLAYABLE;
  if (findToplevel(directory) !== toplevel) return NOT_STAGING;
  const args = step.argv.slice(index);
  const replayable = step.command.assignments.length === 0 && onlyChangesDirectory(step.argv.slice(1, index)) && isReplayableAdd(args);
  return replayable ? { directory, args } : UNREPLAYABLE;
}

function onlyChangesDirectory(globalOptions: readonly string[]): boolean {
  return globalOptions.length % 2 === 0 && globalOptions.every((word, position) => position % 2 === 1 || word === "-C");
}

function isReplayableAdd(args: readonly string[]): boolean {
  return !args.some(isRunTimeOrStdinWord) && !addsInteractively(args);
}

function isRunTimeOrStdinWord(word: string): boolean {
  return RUN_TIME_WORD_RE.test(word) || word === STDIN_PATH || word.endsWith("=" + STDIN_PATH);
}

function addsInteractively(args: readonly string[]): boolean {
  const endOfOptions = args.indexOf("--");
  const options = (endOfOptions === -1 ? args : args.slice(0, endOfOptions)).slice(1);
  return options.some((arg) => ADD_INTERACTIVE_LONG_OPTIONS.has(arg) ||
    (arg.startsWith("-") && !arg.startsWith("--") && Array.from(arg.slice(1)).some((flag) => ADD_INTERACTIVE_SHORT_FLAGS.has(flag))));
}

interface CommitStagingRequest {
  all: boolean;
  interactive: boolean;
  pathspecs: string[];
  pathspecFile: string | null;
  pathspecFileIsNulSeparated: boolean;
}

function commitStaging(args: readonly string[], repoDirectory: string, toplevel: string): StagingCommand[] | null {
  const request = readCommitStaging(args);
  const words = [...request.pathspecs, ...(request.pathspecFile === null ? [] : [request.pathspecFile])];
  if (request.interactive || words.some(isRunTimeOrStdinWord)) return null;
  const commands: StagingCommand[] = [];
  if (request.all) commands.push({ directory: toplevel, args: ["add", "-u"] });
  if (request.pathspecs.length > 0) commands.push({ directory: repoDirectory, args: ["add", "--", ...request.pathspecs] });
  if (request.pathspecFile !== null) {
    const nul = request.pathspecFileIsNulSeparated ? [COMMIT_PATHSPEC_NUL_OPTION] : [];
    commands.push({ directory: repoDirectory, args: ["add", ...nul, `${COMMIT_PATHSPEC_FILE_OPTION}=${request.pathspecFile}`] });
  }
  return commands;
}

function readCommitStaging(args: readonly string[]): CommitStagingRequest {
  const request: CommitStagingRequest = { all: false, interactive: false, pathspecs: [], pathspecFile: null, pathspecFileIsNulSeparated: false };
  let index = 0;
  while (index < args.length) {
    const arg = args[index] ?? "";
    if (arg === "--") {
      request.pathspecs.push(...args.slice(index + 1));
      break;
    }
    if (!arg.startsWith("-") || arg === STDIN_PATH) {
      request.pathspecs.push(arg);
      index += 1;
      continue;
    }
    const option = readCommitOption(arg);
    request.all ||= option.stages;
    request.interactive ||= option.interactive;
    request.pathspecFileIsNulSeparated ||= arg === COMMIT_PATHSPEC_NUL_OPTION;
    if (option.valueName === COMMIT_PATHSPEC_FILE_OPTION) request.pathspecFile = option.attachedValue ?? args[index + 1] ?? "";
    index += valueFollows(option) ? 2 : 1;
  }
  return request;
}

function checkAgainstIndexCopy(
  toplevel: string, commands: readonly StagingCommand[], check: (env: NodeJS.ProcessEnv) => Violation[],
): Violation[] | null {
  const directory = mkdtempSync(join(tmpdir(), INDEX_COPY_PREFIX));
  try {
    const env = { [INDEX_FILE_VARIABLE]: join(directory, "index") };
    return replayStaging(toplevel, commands, env) ? check(env) : null;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function replayStaging(toplevel: string, commands: readonly StagingCommand[], env: Record<string, string>): boolean {
  try {
    if (!copyIndex(toplevel, env[INDEX_FILE_VARIABLE] ?? "")) return false;
    return commands.every((command) => git(command.args, command.directory, env).returncode === 0);
  } catch (error) {
    if (error instanceof OSError || error instanceof TimeoutExpired || isSystemError(error)) return false;
    throw error;
  }
}

function copyIndex(toplevel: string, destination: string): boolean {
  const source = gitOutputOrNull(["rev-parse", "--git-path", "index"], toplevel);
  if (source === null) return false;
  try {
    const index = resolve(toplevel, source);
    copyFileSync(index, destination);
    const { atime, mtime } = statSync(index);
    utimesSync(destination, atime, mtime);
  } catch (error) {
    if (!isSystemError(error) || error.code !== "ENOENT") throw error;
  }
  return true;
}

function checkPush(args: readonly string[], repoDirectory: string, view: PushConfigView): Violation[] {
  const toplevel = findToplevel(repoDirectory);
  if (toplevel === null) return [];
  const push = readPush(args);
  const repoKey = findRepoKey(toplevel);
  const violations: Violation[] = [];
  if (push.force || mayPushToAMirror(push, toplevel, view)) {
    violations.push({ ruleId: F_FORCE_PUSH, repo: repoKey, text: "Force push rewrites shared history; push without --force, -f or a +refspec." });
  }
  const leased = push.forceWithLease ? leasedProtectedBranches(push, toplevel, repoKey, view) : [];
  if (leased.length > 0) {
    violations.push({ ruleId: F_FORCE_PUSH, repo: repoKey, text: `--force-with-lease onto ${leased.join(", ")} is still a force push to a shared branch.` });
  }
  for (const [revisions, label] of pushedRanges(toplevel, push)) violations.push(...checkPushRange(toplevel, repoKey, revisions, label));
  return violations;
}

function mayPushToAMirror(push: PushRequest, toplevel: string, view: PushConfigView): boolean {
  if (view.routingDecidedAtRunTime || isRunTimeWord(push.remote ?? "")) return true;
  return pushRemoteMirror(toplevel, push.remote, view) !== "notMirror";
}

interface PushConfigView extends ConfigView {
  routingDecidedAtRunTime: boolean;
}

function pushConfigView(gitGlobals: readonly string[], step: Step): PushConfigView {
  const overrides = configOverrides(gitGlobals);
  const commandVariables = step.environment;
  const named = new Set(overrides.settings.flatMap((setting) => "variable" in setting ? [setting.variable] : []));
  const read = [...commandVariables].filter(([name]) => named.has(name) || locatesConfig(name));
  const settingValue = (setting: ConfigSetting): string =>
    "variable" in setting ? (commandVariables.get(setting.variable) ?? "") : setting.literal;
  const routingDecidedAtRunTime = overrides.settings.some((setting) =>
    isRunTimeWord(setting.key) || (routesPushes(setting.key) && isRunTimeWord(settingValue(setting))))
    || read.some(([name, value]) => locatesConfig(name) && isRunTimeWord(value));
  return { configArgs: overrides.configArgs, env: { ...process.env, ...Object.fromEntries(read) }, routingDecidedAtRunTime };
}

function locatesConfig(variable: string): boolean {
  return variable.startsWith(CONFIG_VARIABLE_PREFIX) || CONFIG_LOCATION_VARIABLES.has(variable);
}

function isRunTimeWord(word: string): boolean {
  return RUN_TIME_WORD_RE.test(word);
}

function leasedProtectedBranches(push: PushRequest, toplevel: string, repoKey: string | null, view: PushConfigView): string[] {
  const protectedNames = [...new Set(protectedBranches(repoKey))];
  if (view.routingDecidedAtRunTime) return protectedNames.sort(compareCodePoints);
  return protectedNames
    .filter((name) => push.targets.some((target) => mayLandOn(toplevel, name, target, view)))
    .sort(compareCodePoints);
}

function pushedRanges(toplevel: string, push: PushRequest): Array<[revisions: string[], label: string]> {
  if (push.wholeRepo) return [[["--branches", ...UNPUSHED], "a local branch (not yet on a remote)"]];
  return push.sources.filter((source) => isCommit(toplevel, source)).map((source) => [[source, ...UNPUSHED], `${source} (not yet on a remote)`]);
}

function checkPushRange(toplevel: string, repoKey: string | null, revisions: readonly string[], label: string): Violation[] {
  const violations: Violation[] = [];
  if (testCaseFolded(ATTRIBUTION_RE, gitOutputOrNull(["log", "--pretty=%B", ...revisions], toplevel) || "")) {
    violations.push({
      ruleId: F_ATTRIBUTION, repo: repoKey,
      text: `AI-tool attribution in a commit message of ${label}; reword it (last commit: \`git commit --amend\`) before pushing.`,
    });
  }
  const names = nulSeparated(gitOutputOrNull(["log", "--name-only", "-z", "--pretty=", ...revisions], toplevel) ?? "");
  const paths = [...new Set(names)].sort(compareCodePoints);
  return [...violations, ...repoRuleViolations(repoKey, paths, [ACTION_DENY_PATH]), ...pushedSecretViolations(toplevel, repoKey, revisions, label)];
}

function pushedSecretViolations(toplevel: string, repoKey: string | null, revisions: readonly string[], label: string): Violation[] {
  if (gitTextOrRaise(["rev-list", "--min-parents=3", "--max-count=1", ...revisions], toplevel, COMMITS_AS_PUSHED) !== "") {
    return [{
      ruleId: F_SECRETS, repo: repoKey,
      text: `${label} holds a merge of three or more parents, which the secret scan cannot read. Merge the branches one at a time.`,
    }];
  }
  const pushed = gitTextOrRaise([...PUSHED_DIFF_ARGS, ...revisions], toplevel, COMMITS_AS_PUSHED);
  if (pushed === "") return [];
  const hits = boundaryHits(["--diff", "--generic-only"], { cwd: toplevel, input: pushed }, BOUNDARY_TIMEOUT_SECONDS);
  const violations = hits === null ? [] : [{
    ruleId: F_SECRETS, repo: repoKey,
    text: `Commits of ${label} add lines that match a secret or private-address pattern: ${protocol.listed(hits)}. `
      + "Rewrite the commit that adds them; a later commit that removes them still publishes them.",
  }];
  return [...violations, ...knownValueViolations(() => diffTextLines(pushed), repoKey)];
}

export function scanStagedSecrets(
  toplevel: string, repoKey: string | null, env: NodeJS.ProcessEnv = {}, timeoutSeconds: number = BOUNDARY_TIMEOUT_SECONDS,
): Violation[] {
  const hits = boundaryHits(["--staged", "--generic-only"], { cwd: toplevel, env }, timeoutSeconds);
  if (hits === null) return [];
  return [{
    ruleId: F_SECRETS, repo: repoKey,
    text: `Staged lines match a secret or private-address pattern: ${protocol.listed(hits)}. Unstage or redact them.`,
  }];
}

function boundaryHits(args: readonly string[], options: RunOptions, timeoutSeconds: number): string[] | null {
  let result: CompletedProcess;
  try {
    result = run([boundaryScanner(), ...args], timeoutSeconds, options);
  } catch (error) {
    if (!(error instanceof OSError || error instanceof TimeoutExpired)) throw error;
    throw new GuardError(`boundary scanner did not run: ${errorName(error)}`);
  }
  if (result.returncode === BOUNDARY_EXIT_CLEAN) return null;
  if (result.returncode !== BOUNDARY_EXIT_HITS) throw new GuardError(`boundary scanner exit ${result.returncode}`);
  const report = parseJson(result.stdout);
  if (!isRecord(report)) throw noGet(report);
  return listOrEmpty(getField(report, "hits"), "hits").map((hit) => {
    if (!isRecord(hit)) throw noGet(hit);
    return `${hitText(hit, "file")}:${hitText(hit, "line")} (${hitText(hit, "rule")})`;
  });
}

function hitText(hit: Record<string, unknown>, key: string): string {
  const value = getField(hit, key);
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  throw new FieldTypeError(`hit ${key} must be a string or number, not ${jsonTypeName(value)}`);
}

function listOrEmpty(value: unknown, field: string): unknown[] {
  if (value === null) return [];
  if (Array.isArray(value)) return value;
  throw new TypeError(`${field} is not a list: '${pythonTypeName(value)}'`);
}

function noGet(value: unknown): AttributeError {
  return new AttributeError(`'${pythonTypeName(value)}' object has no attribute 'get'`);
}

function commandTextSecretViolations(shown: string, text: string): Violation[] {
  const hits = knownValueHits(() => knownvalues.numberedLines(shown, text));
  if (hits.length === 0) return [];
  const sources = [...new Set(hits.map((hit) => `${shown} holds the value of ${hit.known.key} (${hit.known.origin})`))];
  return [secretsViolation(sources, null)];
}

function knownValueViolations(readLines: () => Iterable<knownvalues.Line>, repoKey: string | null = null): Violation[] {
  const hits = knownValueHits(readLines);
  return hits.length === 0 ? [] : [secretsViolation(hits.map((hit) => hit.describe()), repoKey)];
}

function withoutKnownValues(violations: readonly Violation[]): Violation[] {
  if (violations.length === 0) return [];
  let values: string[];
  try {
    values = loadKnownValues().map((known) => known.value);
  } catch (error) {
    const text = `Details withheld: they may hold a secret, and ${KNOWN_VALUES_FILE.join("/")} could not be read (${errorName(error)}).`;
    return violations.map((violation) => ({ ...violation, text }));
  }
  const longestFirst = values.sort((left, right) => right.length - left.length);
  return violations.map((violation) => ({
    ...violation, text: longestFirst.reduce((shown, value) => shown.replaceAll(value, "<value>"), violation.text),
  }));
}

function knownValueHits(readLines: () => Iterable<knownvalues.Line>): knownvalues.Hit[] {
  const values = loadKnownValues();
  return values.length > 0 ? knownvalues.find(readLines(), values) : [];
}

function loadKnownValues(): knownvalues.KnownValue[] {
  return knownvalues.load(overlayPath(...KNOWN_VALUES_FILE));
}

function secretsViolation(sources: readonly string[], repoKey: string | null): Violation {
  return { ruleId: F_SECRETS, repo: repoKey, text: `Known secret values written out: ${protocol.listed(sources)}. Redact them.` };
}

function repoRuleViolations(repoKey: string | null, paths: readonly string[], actions: readonly string[]): Violation[] {
  if (repoKey === null) return [];
  const violations: Violation[] = [];
  for (const rule of readTsv(overlayPath("git-guard", "repo-rules.tsv"), REPO_RULES_HEADER)) {
    const action = rule["action"] ?? "";
    if (!actions.includes(action) || !globMatches(repoKey, rule["origin_glob"] ?? "")) continue;
    const matched = paths.filter((path) => globMatches(path, rule["pattern"] ?? ""));
    if (action === ACTION_DENY_COMMIT) {
      violations.push({ ruleId: rule["rule_id"] ?? "", text: rule["message"] ?? "", repo: repoKey });
    } else if (matched.length > 0) {
      violations.push({ ruleId: rule["rule_id"] ?? "", text: `${rule["message"]} (${protocol.listed(matched)})`, repo: repoKey });
    }
  }
  return violations;
}

function protectedBranches(repoKey: string | null): string[] {
  const base = registry.lookup(repoKey)?.integrationBase;
  return [...(base && base !== registry.NO_VALUE ? [base] : []), ...ALWAYS_PROTECTED_BRANCHES];
}

interface PushRequest {
  remote: string | null;
  sources: string[];
  targets: PushTarget[];
  force: boolean;
  forceWithLease: boolean;
  wholeRepo: boolean;
}

export function readPush(args: readonly string[]): PushRequest {
  const { remote, refspecs, deletes, wholeRepo, force, forceWithLease } = interpretPush(args);
  const targets = deletes ? [] : pushTargets(remote, refspecs).filter((target) => target.spec.source !== "");
  return {
    remote,
    sources: targets.map((target) => target.spec.source),
    targets,
    force: force || refspecs.some((spec) => spec.forced),
    forceWithLease,
    wholeRepo,
  };
}

class ProtectedStore {
  private readonly trees: Array<[tree: string, rule: string]>;
  private readonly files: Array<[file: string, rule: string]>;

  constructor() {
    const roots = spellings(dataDir());
    this.trees = roots.map((root) => [joinPath(root, "state", "keel"), K1]);
    this.files = roots.map((root) => [joinPath(root, FIRES_LOG), F_HOOKSKIP]);
  }

  ruleFor(path: string): string | null {
    for (const candidate of spellings(path)) {
      for (const [tree, rule] of this.trees) if (candidate === tree || candidate.startsWith(tree + "/")) return rule;
      for (const [file, rule] of this.files) if (candidate === file) return rule;
    }
    return null;
  }
}

class LiveCheckouts {
  readonly roots: string[];

  constructor() {
    this.roots = [keelHome(), overlayDir()].filter(isDirectory).map((root) => realpathSync(root));
  }

  rootOf(path: string): string | null {
    for (const candidate of spellings(path)) {
      const root = this.roots.find((root) => candidate === root || candidate.startsWith(root + "/"));
      if (root && !isInsideLinkedWorktreeOf(root, candidate)) return root;
    }
    return null;
  }
}

function isInsideLinkedWorktreeOf(root: string, path: string): boolean {
  const adminDirs = joinPath(root, ".git", "worktrees") + "/";
  for (let directory = path; directory.startsWith(root + "/"); directory = dirname(directory)) {
    const dotGit = joinPath(directory, ".git");
    if (isDirectory(dotGit)) return false;
    if (isFile(dotGit)) return isRegisteredWorktree(dotGit, adminDirs);
  }
  return false;
}

function isRegisteredWorktree(dotGitFile: string, adminDirs: string): boolean {
  if (isSymlink(dotGitFile)) return false;
  const adminDir = adminDirOf(dotGitFile);
  if (adminDir === null || !adminDir.startsWith(adminDirs)) return false;
  return dotGitFileOf(adminDir) === resolveSymlinksKeepingMissingTail(dotGitFile);
}

function adminDirOf(dotGitFile: string): string | null {
  const [key, separator, value] = partition(trimSpace(tryReadText(dotGitFile) ?? ""), ":");
  if (key !== "gitdir" || separator === "" || trimSpace(value) === "") return null;
  return resolveSymlinksKeepingMissingTail(joinPath(dirname(dotGitFile), trimSpace(value)));
}

function dotGitFileOf(adminDir: string): string | null {
  const recorded = trimSpace(tryReadText(joinPath(adminDir, "gitdir")) ?? "");
  return recorded === "" ? null : resolveSymlinksKeepingMissingTail(joinPath(adminDir, recorded));
}

function isClaudeSettingsFile(path: string): boolean {
  const name = basename(path);
  return basename(dirname(path)) === ".claude" && name.startsWith("settings") && name.endsWith(".json");
}

function failClosedIfGuarded(raw: string, error: unknown): number {
  const { session, command } = salvage(raw);
  new FireLog(HOOK, session).append(F_ATTRIBUTION, "error", { detail: describeError(error) });
  const looksGuarded = [raw, (command ?? "").replaceAll("\\\n", "")].some((text) => testCaseFolded(LOOKS_GUARDED_RE, text));
  if (!(error instanceof RecursionError) && !looksGuarded) return protocol.EXIT_PASS;
  const bullet: protocol.Bullet = [
    F_ATTRIBUTION, `The guard could not check this commit, push, PR text or protected write (${errorName(error)}).`,
  ];
  const nextStep = command && !mayHoldKnownValue(command) ? protocol.runYourself(command) : protocol.ASK_USER;
  return protocol.deny(protocol.formatMessage(HOOK, "internal error on a guarded command; refusing it", [bullet], nextStep));
}

function mayHoldKnownValue(command: string): boolean {
  try {
    if (loadKnownValues().length === 0) return false;
    if (!PLAIN_CALL_TEXT_RE.test(command) || namesMessageFile(command)) return true;
    return knownValueHits(() => knownvalues.numberedLines(COMMAND_SHOWN, commandSpellings(command))).length > 0;
  } catch {
    return true;
  }
}

function namesMessageFile(command: string): boolean {
  return parseCommands(command).some((parsed) => parsed.argv.some((_, start) => {
    const source = messageSourceOf(parsed.argv.slice(start));
    return source !== null && (source.files.length > 0 || !source.plain);
  }));
}

function messageSourceOf(argv: readonly string[]): MessageSource | null {
  if (basename(argv[0] ?? "") === "gh") {
    const args = prTextArgs(ghSubcommandArgv(argv));
    return args === null ? null : prMessageSource(args, false);
  }
  const position = gitSubcommandIndex(argv);
  if (position === null || argv[position] !== "commit") return null;
  return commitMessageSource(argv.slice(position + 1), false);
}

function commandSpellings(command: string): string {
  const parsedWords = parseCommands(command).flatMap((parsed) => [...parsed.argv, ...parsed.assignments.map(([, value]) => value)]);
  return [command, ...parsedWords].join("\n");
}

function salvage(raw: string): { session: string | null; command: string | null } {
  const unknown = { session: null, command: null };
  let payload: unknown;
  try {
    payload = parseJson(raw);
  } catch (error) {
    if (error instanceof ValueError || error instanceof RecursionError) return unknown;
    throw error;
  }
  if (!isRecord(payload)) return unknown;
  const command = getField(protocol.toolInput(payload), "command");
  return { session: getField(payload, "session_id") as string | null, command: isNonEmptyString(command) ? command : null };
}

function unreadMessageViolations(message: ReadMessage): Violation[] {
  if (message.plain || loadKnownValues().length === 0) return [];
  return [{ ruleId: F_SECRETS, kind: PROCEDURAL_KIND, text: UNREAD_MESSAGE_TEXT }];
}

function readMessage(source: MessageSource, step: Step, fileDirectory: string): ReadMessage {
  const fileTexts = source.files.map((path) => messageFileText(path, step, fileDirectory));
  const readTexts = fileTexts.filter((text): text is string => text !== null);
  return { texts: [...source.words, ...readTexts], plain: source.plain && readTexts.length === fileTexts.length };
}

function messageFileText(path: string, step: Step, fileDirectory: string): string | null {
  if (path === STDIN_PATH) return null;
  const resolved = resolveDirectory(fileDirectory, path, step.expansion);
  return isFile(resolved) ? withLfLineEnds(readFileSync(resolved, "utf8")) : null;
}

function withLfLineEnds(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

function shownHeredocSubstitutionsAreParsedOnes(step: Step, call: readonly Step[]): boolean {
  const command = step.command;
  return command.argv.every((word, index) => {
    const shownBodies = splitInertHeredocSubstitutions(word).bodies;
    if (shownBodies.length === 0) return true;
    const substituted = call.filter((other) => other.command.parent === command && other.command.parentArgvIndex === index);
    const parsedBodies = substituted.map((cat) => cat.heredocs[0] ?? "");
    return substituted.every(isPlainCatOfOneHeredoc) && arraysEqual([...shownBodies].sort(), parsedBodies.sort());
  });
}

function isPlainCatOfOneHeredoc(step: Step): boolean {
  const command = step.command;
  return command.argv.length === 1 && command.argv[0] === "cat" && command.heredocs.length === 1 && hereStrings(command).length === 0
    && command.redirects.length === 0 && command.assignments.length === 0 && !command.pipesToNext && !command.andsToNext;
}

function splitInertHeredocSubstitutions(text: string): { remainder: string; bodies: string[] } {
  let remainder = "";
  const bodies: string[] = [];
  let cursor = 0;
  for (const match of text.matchAll(INERT_HEREDOC_SUBSTITUTION_START_RE)) {
    if (match.index < cursor) continue;
    const delimiter = match[1] ?? "";
    const bodyStart = match.index + match[0].length;
    const delimiterLineStart = inertHeredocDelimiterLineStart(text, bodyStart, delimiter);
    if (delimiterLineStart === null) continue;
    bodies.push(text.slice(bodyStart, Math.max(bodyStart, delimiterLineStart - 1)));
    remainder += text.slice(cursor, match.index) + INERT_HEREDOC_SUBSTITUTION_SHOWN;
    cursor = delimiterLineStart + delimiter.length + "\n)".length;
  }
  return { remainder: remainder + text.slice(cursor), bodies };
}

function inertHeredocDelimiterLineStart(text: string, bodyStart: number, delimiter: string): number | null {
  let lineStart = bodyStart;
  for (let lineEnd = text.indexOf("\n", lineStart); lineEnd >= 0; lineEnd = text.indexOf("\n", lineStart)) {
    const line = text.slice(lineStart, lineEnd);
    if (line === delimiter) return text[lineEnd + 1] === ")" ? lineStart : null;
    if (line.includes(")") || SHELL_QUOTING_CHAR_RE.test(line) || line.startsWith(delimiter)) return null;
    lineStart = lineEnd + 1;
  }
  return null;
}

function isReadWord(word: string, heredocSubstitutionsInert: boolean): boolean {
  return !UNREAD_WORD_RE.test(heredocSubstitutionsInert ? splitInertHeredocSubstitutions(word).remainder : word);
}

function commitMessageSource(args: readonly string[], heredocSubstitutionsInert: boolean): MessageSource {
  const source: MessageSource = { words: [], files: [], plain: true };
  let index = 0;
  while (index < args.length && args[index] !== "--") {
    const arg = args[index] ?? "";
    const option = arg.startsWith("-") && arg !== STDIN_PATH ? readCommitOption(arg) : noCommitOption();
    const value = valueFollows(option) ? args[index + 1] : option.attachedValue;
    if (abbreviatesMessageOption(arg)) source.plain = false;
    if (value !== undefined && value !== null) addCommitMessageValue(source, arg, option.valueName, value, heredocSubstitutionsInert);
    index += valueFollows(option) ? 2 : 1;
  }
  return source;
}

function addCommitMessageValue(
  source: MessageSource, arg: string, optionName: string | null, value: string, heredocSubstitutionsInert: boolean,
): void {
  if (optionName === null) return;
  if (COMMIT_MESSAGE_OPTIONS.has(optionName)) source.words.push(value);
  else if (COMMIT_FILE_OPTIONS.has(optionName)) source.files.push(value);
  else return;
  const spelledPlainly = arg === optionName || arg.startsWith("--");
  if (!spelledPlainly || !isReadWord(value, heredocSubstitutionsInert)) source.plain = false;
}

function abbreviatesMessageOption(arg: string): boolean {
  const name = partition(arg, "=")[0];
  return name.startsWith("--") && !COMMIT_LONG_VALUE_OPTIONS.has(name) && abbreviatedMessageSourceOption(name) !== null;
}

function abbreviatedMessageSourceOption(name: string): string | null {
  return COMMIT_MESSAGE_SOURCE_LONG_OPTIONS.find((option) => option.startsWith(name)) ?? null;
}

function prTextArgs(ghArgv: readonly string[]): string[] | null {
  if (ghArgv[1] !== "pr" || ghArgv.length < 3 || !PR_TEXT_SUBCOMMANDS.has(ghArgv[2] ?? "")) return null;
  return ghArgv.slice(3);
}

function prMessageSource(args: readonly string[], heredocSubstitutionsInert: boolean): MessageSource {
  const source: MessageSource = { words: [...args], files: [], plain: args.every((arg) => isReadWord(arg, heredocSubstitutionsInert)) };
  for (const [index, arg] of args.entries()) {
    if (PR_BODY_FILE_OPTIONS.has(arg) && index + 1 < args.length) source.files.push(args[index + 1] ?? "");
    else if (arg.startsWith(PR_BODY_FILE_LONG_OPTION + "=")) source.files.push(partition(arg, "=")[2]);
    else if (SHORT_FLAG_CLUSTER_RE.test(arg) && arg.includes(PR_BODY_FILE_SHORT_FLAG)) source.plain = false;
  }
  return source;
}

function readCommitOption(arg: string): CommitOption {
  if (arg.startsWith("--")) {
    const [name, hasInlineValue, inlineValue] = partition(arg, "=");
    const valueName = COMMIT_LONG_VALUE_OPTIONS.has(name) ? name : abbreviatedMessageSourceOption(name);
    return {
      stages: COMMIT_STAGING_LONG_OPTIONS.has(name), interactive: COMMIT_INTERACTIVE_LONG_OPTIONS.has(name), skipsHooks: false, valueName,
      attachedValue: valueName && hasInlineValue ? inlineValue : null,
    };
  }
  const option = noCommitOption();
  const flags = Array.from(arg.slice(1));
  for (const [position, flag] of flags.entries()) {
    if (COMMIT_STAGING_SHORT_FLAGS.has(flag)) {
      option.stages = true;
    } else if (COMMIT_INTERACTIVE_SHORT_FLAGS.has(flag)) {
      option.interactive = true;
    } else if (flag === COMMIT_NO_VERIFY_SHORT_FLAG) {
      option.skipsHooks = true;
    } else if (COMMIT_SHORT_VALUE_FLAGS.has(flag)) {
      option.valueName = "-" + flag;
      option.attachedValue = flags.slice(position + 1).join("") || null;
      return option;
    } else if (COMMIT_SHORT_ATTACHED_VALUE_FLAGS.has(flag)) {
      return option;
    }
  }
  return option;
}

function gitTextOrRaise(args: readonly string[], toplevel: string, env?: NodeJS.ProcessEnv): string {
  const result = runProcess(["git", "-C", toplevel, ...args], {
    env: { ...process.env, ...env }, timeoutSeconds: HOOK_GIT_TIMEOUT_SECONDS, stdin: "ignore",
  });
  if (result.returncode !== 0) throw new GuardError(`git failed: ${truncate(trimSpace(result.stderr), 120)} (git ${args.join(" ")})`);
  return result.stdout;
}

function liveRootOfWrite(live: LiveCheckouts, step: Step, path: string, callDirectory: string): [root: string | null, judgedWhereCallStarts: boolean] {
  if (isUnresolved(resolveDirectory("/", path, step.expansion))) return [null, false];
  const resolved = resolveDirectory(step.directory, path, step.expansion);
  if (isUnresolved(resolved)) return [live.rootOf(callDirectory), true];
  return [live.rootOf(resolved), false];
}

function isUnresolved(resolvedPath: string): boolean {
  return resolvedPath.includes("`") || resolvedPath.includes("$");
}

function spellings(path: string): string[] {
  const normalized = normalizePath(path);
  const real = resolveSymlinksKeepingMissingTail(path);
  return real === normalized ? [normalized] : [normalized, real];
}

function unique(violations: readonly Violation[]): Violation[] {
  const first = new Map<string, Violation>();
  for (const violation of violations) {
    const key = JSON.stringify([violation.ruleId, violation.text]);
    if (!first.has(key)) first.set(key, violation);
  }
  return Array.from(first.values());
}

if (import.meta.main) process.exitCode = main();
