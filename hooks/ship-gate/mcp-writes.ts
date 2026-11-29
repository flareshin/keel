import { getField, isNonEmptyString } from "../lib/hookkit/fields.ts";
import { TERMINAL_TOOL } from "../lib/hookkit/protocol.ts";
import type { Payload } from "../lib/hookkit/protocol.ts";
import * as registry from "../../lib/evidence/registry.ts";

export const AUTO_MERGE_TOOL = "mcp__ccd_pr__set_auto_merge";

const PULL_REQUEST_WRITE = "pull_request_write";
const PULL_REQUEST_WRITE_METHODS_WITHOUT_A_REF_WRITE: ReadonlySet<string> = new Set(["create", "update", "close", "reopen", "add_reviewers", "remove_reviewers"]);

const GIT_HOSTING_WRITES = [
  "merge_pull_request", "merge_merge_request", "update_pull_request_branch",
  "push_files", "git_push", "create_or_update_file", "delete_file",
  "create_branch", "delete_branch", "create_tag", "delete_tag", "create_ref", "update_ref", "delete_ref",
  "branch_write", "tag_write", PULL_REQUEST_WRITE,
];
export const GIT_HOSTING_WRITE_SAMPLES: readonly string[] = GIT_HOSTING_WRITES.map((write) => `mcp__github__${write}`);
const GIT_HOSTING_WRITE = new RegExp(`^mcp__.+__(?:.+_)?(?:${GIT_HOSTING_WRITES.join("|")})$`);

const SPELLED_HOSTING_WRITE = new RegExp(`mcp__\\S*?__(?:\\S*_)?(?:${GIT_HOSTING_WRITES.join("|")})(?![A-Za-z0-9_])`);

export const MCP_WRITE_MATCHER = `${GIT_HOSTING_WRITE.source}|^${AUTO_MERGE_TOOL}$|^${TERMINAL_TOOL}$`;

const GH_MERGE_METHODS: ReadonlySet<string> = new Set(["merge", "squash", "rebase"]);
const GITHUB_MCP_DEFAULT_METHOD = "merge";
const AUTO_MERGE_DEFAULT_METHOD = "squash";
const PULL_REQUEST_URL = /^https:\/\/[^/]+\/([^/]+)\/([^/]+)\/pull\/([1-9][0-9]*)\/?$/;
const PULL_NUMBER = /^[1-9][0-9]*$/;

export interface McpWrite {
  tool: string;
  repoKey: string | null;
  ownerCommand: string | null;
}

export function isGitHostingWrite(toolName: string): boolean {
  return GIT_HOSTING_WRITE.test(toolName);
}

export function writesARef(toolName: string, input: Payload): boolean {
  if (!toolName.endsWith(`_${PULL_REQUEST_WRITE}`)) return true;
  const method = getField(input, "method");
  return !(typeof method === "string" && PULL_REQUEST_WRITE_METHODS_WITHOUT_A_REF_WRITE.has(method));
}

export function spellsMcpWrite(text: string): boolean {
  return SPELLED_HOSTING_WRITE.test(text) || text.includes(AUTO_MERGE_TOOL);
}

export function gitHostingWrite(toolName: string, input: Payload): McpWrite {
  const repoKey = namedRepo(input);
  const pull = pullNumber(getField(input, "pullNumber"));
  let ownerCommand: string | null = null;
  if (repoKey !== null && pull !== null && toolName.endsWith("__merge_pull_request")) {
    ownerCommand = `gh pr merge ${pull} --repo ${repoKey} --${mergeMethod(getField(input, "merge_method"), GITHUB_MCP_DEFAULT_METHOD)}`;
  } else if (repoKey !== null && pull !== null && toolName.endsWith("__update_pull_request_branch")) {
    ownerCommand = `gh pr update-branch ${pull} --repo ${repoKey}`;
  }
  return { tool: toolName, repoKey, ownerCommand };
}

export function enablesAutoMerge(input: Payload): boolean {
  return getField(input, "enabled") !== false;
}

export function autoMergeWrite(input: Payload): McpWrite {
  const url = getField(input, "url");
  const parts = typeof url === "string" ? PULL_REQUEST_URL.exec(url) : null;
  if (parts === null) return { tool: AUTO_MERGE_TOOL, repoKey: null, ownerCommand: null };
  const repoKey = registry.normalizeRepoKey(`${parts[1]}/${parts[2]}`);
  const method = mergeMethod(getField(input, "merge_method"), AUTO_MERGE_DEFAULT_METHOD);
  return { tool: AUTO_MERGE_TOOL, repoKey, ownerCommand: `gh pr merge ${parts[3]} --repo ${repoKey} --auto --${method}` };
}

function namedRepo(input: Payload): string | null {
  const owner = getField(input, "owner");
  const repo = getField(input, "repo");
  if (isNonEmptyString(owner) && isNonEmptyString(repo)) return slugKey(`${owner}/${repo}`);
  const project = getField(input, "project_id");
  return isNonEmptyString(project) ? slugKey(project) : null;
}

function slugKey(path: string): string | null {
  return /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/.test(path) ? registry.normalizeRepoKey(path) : null;
}

function pullNumber(value: unknown): string | null {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  return typeof value === "string" && PULL_NUMBER.test(value) ? value : null;
}

function mergeMethod(value: unknown, fallback: string): string {
  return typeof value === "string" && GH_MERGE_METHODS.has(value) ? value : fallback;
}
