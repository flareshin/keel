import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { InvalidUtf8Error, readUtf8 } from '../../measure/lib/measurekit/files.ts';
import { parseJsonKeepingIntegers } from '../../measure/lib/measurekit/json.ts';
import { countNeedsFixesLinks } from './chain.ts';
import { bindPrecheck, DISPOSITION_START, precheckRequirement, precheckTreeOf, undisposedSurvivors } from '../precheck/binding.ts';
import * as env from './env.ts';
import * as gitcmd from './gitcmd.ts';
import * as registry from './registry.ts';
import * as risk from './risk.ts';
import { bindUiCheck, RECORD_FORMAT, recordTreeOf, uiCheckRequirement } from './ui_check.ts';
import type { UiCheck, UiCheckRequirement } from './ui_check.ts';
import * as writers from './writers.ts';
import { isJsonRecord } from './writers.ts';
import type { JsonObject } from './writers.ts';

const TARGET_KEYS = new Set(['repo', 'base', 'head', 'since']);
const DIGEST_LINE = /^(?:blobs\s|rerun: survivors\b)/;
const UNREADABLE_FILE_CODES = new Set<unknown>(['ENOENT', 'EACCES', 'EISDIR', 'ENOTDIR']);
export const AUTHOR_CLAIMS = [
  /\btests? (?:all |now )?(?:pass|passes|passed|passing)\b/i,
  /\b(?:all|is|are|now) green\b/i,
  /\bLGTM\b/i,
  /\b(?:I|we) (?:fixed|changed|verified|tested|checked|confirmed)\b/i,
  /\bworks (?:correctly|as expected|fine)\b/i,
  /\bconfirm(?:s|ed)?\b[^.\n]{0,40}\bcorrect\b/i,
  /\bno (?:bugs|issues|regressions)\b/i,
];

type PrecheckInput = { text: string; file: JsonObject | null };

export function review(request: JsonObject): JsonObject {
  const diffs = request['diffs'];
  if (!Array.isArray(diffs) || diffs.length === 0) throw new writers.Usage('review prepare needs a nonempty diffs list');
  const input = readPrecheckInput(request);
  const precheck = input?.text ?? null;
  const precheckTree = precheck === null ? null : precheckTreeOf(precheck);
  const reviewTargets = diffs.map(prepareTarget);
  if (request['priorFindings'] !== undefined) refuseFixDeltaAfterPass(request['rootRunId'], diffs, reviewTargets);
  const bound = reviewTargets.map((target) => precheckTree ? withPrecheckBinding(target, precheckTree) : target);
  const prepared = input?.file ? bound.map((target) => ({ ...target, precheck_file: input.file })) : bound;
  const isOneRepoRoot = prepared.length === 1 && !diffs[0]['since'];
  const requirable = input === null && isOneRepoRoot;
  const decidable = precheck !== null && isOneRepoRoot;
  const prechecked = requirable ? prepared.map(withPrecheckRequirement) : decidable ? prepared.map((target) => withUndisposedSurvivors(target, precheck, input?.file === null)) : prepared;
  const targets = withUiChecks(prechecked, diffs, readUiCheckRecords(request));
  const lensesPath = join(env.dataDir(), 'workflows/review-lenses.json');
  const lenses: JsonObject = 'lenses' in request ? {} : parseJsonKeepingIntegers(readUtf8(lensesPath)) as JsonObject;
  return {
    diff_outputs: targets.map((target) => JSON.stringify(target)),
    run_id_output: env.newId('rv', env.utcNow(), env.RUN_ID_RANDOM_BYTES),
    lenses_output: { lenses: lenses['lenses'] ?? [], guardrails: lenses['guardrails'] ?? '' },
    needs_fixes_rounds: countNeedsFixesRounds(request['rootRunId']),
    risk_class: reviewRiskClass(targets),
    auto_merge: reviewAutoMerge(targets),
  };
}

function refuseFixDeltaAfterPass(rootRunId: unknown, diffs: JsonObject[], targets: JsonObject[]): void {
  if (typeof rootRunId !== 'string') return;
  for (const [i, target] of targets.entries()) {
    const since = diffs[i]!['since'];
    const repoKey = registry.originKey(target['repo_root']);
    const sinceReview = since && repoKey ? writers.findSinceReview(repoKey, rootRunId, since) : null;
    if (sinceReview) writers.checkFollowsNeedsFixes(sinceReview);
  }
}

function withPrecheckBinding(target: JsonObject, precheckTree: string): JsonObject {
  const end = target['head'] || target['snapshot_tree'];
  return { ...target, precheck_binding: bindPrecheck(target['repo_root'], target['review_base'], end, precheckTree) };
}

function withUndisposedSurvivors(target: JsonObject, precheck: string, isInline: boolean): JsonObject {
  const binding = target['precheck_binding'];
  if (!binding) return target;
  const decided = { ...target, precheck_survivors: { ...undisposedSurvivors(precheck, binding.end_tree) } };
  return isInline ? { ...decided, survivors_precheck: precheck } : decided;
}

function readPrecheckInput(request: JsonObject): PrecheckInput | null {
  const inline = request['precheck'];
  const path = request['precheckFile'];
  if (inline !== undefined && path !== undefined) throw new writers.Usage('give precheck or precheckFile, not both');
  if (path === undefined) return typeof inline === 'string' ? { text: inline, file: null } : null;
  if (typeof path !== 'string' || !isAbsolute(path)) throw new writers.Usage('precheckFile must be an absolute path');
  const text = readPrecheckFile(path);
  return { text, file: { source: path, ...pinPrecheck(text), digest: digestOf(text), claim: findAuthorClaim(text) } };
}

function readPrecheckFile(path: string): string {
  try {
    return readUtf8(path);
  } catch (error) {
    if (error instanceof InvalidUtf8Error || UNREADABLE_FILE_CODES.has((error as { code?: unknown }).code)) throw new writers.Usage(`precheckFile cannot be read: ${path}`);
    throw error;
  }
}

function pinPrecheck(text: string): { path: string; sha256: string } {
  const sha256 = createHash('sha256').update(text).digest('hex');
  const directory = env.precheckPinDir();
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `${sha256}.txt`);
  writeFileSync(path, text, 'utf8');
  return { path, sha256 };
}

function digestOf(text: string): string {
  const lines = text.split('\n');
  const firstDisposition = lines.findIndex((line) => line.startsWith(DISPOSITION_START));
  return lines.filter((line, index) => index === 0 || index === firstDisposition || DIGEST_LINE.test(line)).join('\n');
}

function findAuthorClaim(text: string): string | null {
  return AUTHOR_CLAIMS.map((pattern) => text.match(pattern)?.[0]).find((claim) => claim !== undefined) ?? null;
}

function withPrecheckRequirement(target: JsonObject): JsonObject {
  const end = target['head'] || target['snapshot_tree'];
  try {
    return { ...target, precheck_required: { ...precheckRequirement(target['repo_root'], target['review_base'], end) } };
  } catch (error) {
    if (error instanceof gitcmd.GitError || error instanceof InvalidUtf8Error) return { ...target, precheck_required: null };
    throw error;
  }
}

function readUiCheckRecords(request: JsonObject): string[] {
  const given = request['uiCheck'];
  if (given === undefined) return [];
  const records = Array.isArray(given) ? given : [given];
  if (records.length === 0 || !records.every((record) => typeof record === 'string' && record.trim() !== '')) {
    throw new writers.Usage('uiCheck is a ui check record, or a nonempty list of them, as text');
  }
  return records as string[];
}

function withUiChecks(targets: JsonObject[], diffs: JsonObject[], records: string[]): JsonObject[] {
  const required: JsonObject[] = targets.map((target, index) => ({ ...target, ui_check_required: uiRequirementOf(target, diffs[index]!['since']) }));
  for (const record of records) {
    const tree = recordTreeOf(record);
    if (tree === null) throw new writers.Refused(`the ui check record does not start with "ui-check tree <40-hex tree>"; the format is ${RECORD_FORMAT}`);
    const index = required.findIndex((target) => gitcmd.objectType(target['repo_root'], tree) === 'tree');
    if (index < 0) throw new writers.Refused(`ui check tree ${tree} is in none of the reviewed repositories`);
    const target = required[index]!;
    if (target['ui_check'] !== undefined) throw new writers.Refused(`two ui check records bind to ${target['repo_root']}; give one record per repository`);
    const paths = (target['ui_check_required'] as UiCheckRequirement | null)?.paths ?? [];
    required[index] = { ...target, ui_check: toJson(bindUiCheck(target['repo_root'], target['head'] || target['snapshot_tree'], paths, record, AUTHOR_CLAIMS)) };
  }
  return required;
}

function uiRequirementOf(target: JsonObject, since: unknown): JsonObject | null {
  const end = target['head'] || target['snapshot_tree'];
  try {
    return { ...uiCheckRequirement(target['repo_root'], typeof since === 'string' ? since : target['review_base'], end) };
  } catch (error) {
    if (error instanceof InvalidUtf8Error) return null;
    throw error;
  }
}

function toJson(check: UiCheck): JsonObject {
  return { ...check, captures: check.captures.map((capture) => ({ ...capture })), flows: check.flows.map((flow) => ({ ...flow })) };
}

export function countNeedsFixesRounds(rootRunId: unknown): number {
  if (typeof rootRunId !== 'string') return 0;
  const rounds = [...writers.newestChains(rootRunId).values()]
    .map(countNeedsFixesLinks);
  return Math.max(0, ...rounds);
}

export function prepareTarget(target: JsonObject): JsonObject {
  if (!isJsonRecord(target) || Object.keys(target).some((key) => !TARGET_KEYS.has(key))) {
    throw new writers.Usage('invalid review target');
  }
  if (typeof target['repo'] !== 'string') throw new writers.Usage('target repository must be a path');
  const repo = gitcmd.toplevel(target['repo']);
  const base = target['base'];
  if (repo === null || typeof base !== 'string' || base.startsWith('-')) throw new writers.Usage('target needs a repository and base ref');
  const head = target['head'] ?? null;
  if (head !== null && (typeof head !== 'string' || head.startsWith('-'))) throw new writers.Usage('invalid head ref');
  const end = head ? gitcmd.commitSha(repo, head) : gitcmd.snapshotTree(repo);
  if (!end) throw new writers.Refused('review head does not exist');
  const start = gitcmd.mergeBase(repo, base, head ? end : 'HEAD');
  if (!end || !start) throw new writers.Refused('review target objects do not exist');
  const since = target['since'] ?? null;
  if (since !== null && (!env.isSha(since) || gitcmd.objectType(repo, since) !== 'tree')) {
    throw new writers.Refused('since must be a recorded snapshot tree');
  }
  const stat = gitcmd.textOrThrow(repo, ['diff', '--shortstat', since || start, end]).trim();
  return { repo_root: repo, review_base: start, head: head ? end : null, snapshot_tree: head ? null : end, diff_stat: stat };
}

export function reviewRiskClass(targets: JsonObject[]): string | null {
  const classes = targets.map(repoRiskClass);
  if (classes.includes(null)) return null;
  return (classes as string[]).reduce((best, item) => risk.CLASS_ORDER.indexOf(item) > risk.CLASS_ORDER.indexOf(best) ? item : best);
}

export function reviewAutoMerge(targets: JsonObject[]): boolean | null {
  const rows = targets.map((target) => registry.lookup(registry.originKey(target['repo_root'])));
  if (rows.some((row) => !row || !registry.isGated(row))) return null;
  return rows.every((row) => registry.mergesWithoutApproval(row!));
}

export function repoRiskClass(target: JsonObject): string | null {
  const repo = target['repo_root'];
  const row = registry.lookup(registry.originKey(repo));
  if (!row || !registry.isGated(row)) return null;
  const end = target['head'] || target['snapshot_tree'];
  const entries = gitcmd.diffEntries(repo, target['review_base'], end);
  const stats = gitcmd.diffStats(repo, target['review_base'], end);
  return risk.classify(entries, stats, registry.riskRules(row.riskRules)).riskClass;
}
