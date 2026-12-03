import { join } from 'node:path';
import { InvalidUtf8Error, expandHome, isFile, isSystemError, readUtf8, resolveLinks, splitLines } from '../../measure/lib/measurekit/files.ts';
import { compareCodePoints, isJsonObject, parseJsonKeepingIntegers } from '../../measure/lib/measurekit/json.ts';
import * as approver from './approver.ts';
import { buildChains } from './chain.ts';
import type { Chain } from './chain.ts';
import * as codexReview from './codex_review.ts';
import * as env from './env.ts';
import { carriesFindings, logBlockingFindings } from './findings.ts';
import * as gitcmd from './gitcmd.ts';
import { isBlankEitherWay, isWhitespaceBothWays } from './text.ts';
import * as registry from './registry.ts';
import { logReviewScore } from './scores.ts';
import * as store from './store.ts';
import type { ReviewEvidence } from './store.ts';

export type JsonObject = Record<string, any>;

const REVIEW_CLAIM_KEYS = ['v', 'repo_root', 'review_base', 'head', 'snapshot_tree', 'since', 'run_id', 'root_run_id', 'review_kind'];
export const NO_TEST_REASON = 'no_test_reason';
export const FIX_DELTA = 'fix_delta';
const LENS_REVIEW = 'lens-review';
const NEEDS_FIXES = 'NEEDS_FIXES';
const SOURCE_KEYS = ['session_id', 'agent_id', 'agent_type', 'transcript_path', 'agent_transcript_path', 'via'];
const REVIEW_KINDS = [LENS_REVIEW, 'single-lens'];
const VERDICTS = ['PASS', NEEDS_FIXES];
const VIAS = ['SubagentHandback', 'SubagentStop'];
export const FORK_AGENT_TYPE = 'fork';
const APPROVAL_SOURCE = 'cli';
export const APPROVAL_KIND = 'approval';
const REPO_KEY_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

export function isJsonRecord(value: unknown): value is JsonObject {
  return isJsonObject(value);
}

export class Refused extends Error {
  override name = 'Refused';
}

export class Usage extends Error {
  override name = 'Usage';
}

export function isInputFailure(error: unknown): boolean {
  return error instanceof TypeError || error instanceof RangeError || error instanceof SyntaxError || error instanceof InvalidUtf8Error
    || isSystemError(error);
}

export function writeReview(request: JsonObject): JsonObject {
  const claim = validatedClaim(request['keel_evidence']);
  const verdict = request['verdict'];
  if (!VERDICTS.includes(verdict)) throw new Usage(`verdict must be one of ${VERDICTS.join(', ')}`);
  const source = validatedSource(request['source']);
  const report = validatedReport(request['report']);
  checkProvenance(source);
  const [repoRoot, repoKey] = repoOf(claim['repo_root']);
  checkObjects(repoRoot, claim);
  const reviewedTree = claim['head'] ? gitcmd.treeOfCommit(repoRoot, claim['head']) : claim['snapshot_tree'];
  const sinceReview = resolveSince(repoKey, claim);
  checkDeltaBar(claim, sinceReview);
  const sinceId = sinceReview?.evidence_id ?? null;
  const sinceTree = sinceReview ? claim['since'] : null;
  const duplicate = sameReview(repoKey, claim['run_id'], reviewedTree);
  if (duplicate) return { evidence_id: duplicate.evidence_id, repo: repoKey, paths: duplicate.paths.length };
  const diffFrom = sinceTree || claim['review_base'];
  const paths = gitcmd.diffEntries(repoRoot, diffFrom, reviewedTree)
    .map((entry) => ({ path: entry.path, blob: entry.blob, mode: entry.mode }));
  const body = {
    repo: repoKey, repo_root: repoRoot, run_id: claim['run_id'], root_run_id: claim['root_run_id'],
    since: sinceId, since_tree: sinceTree, review_base: claim['review_base'], head: claim['head'],
    snapshot_tree: claim['snapshot_tree'], reviewed_tree: reviewedTree,
    review_kind: claim['review_kind'], verdict, paths, source,
    [NO_TEST_REASON]: claim[NO_TEST_REASON] ?? null,
  };
  const evidence = store.write('review', body, repoKey);
  const written = { evidence_id: evidence.evidence_id, repo: repoKey, paths: paths.length };
  if (report === null) return written;
  const scored = { ...written, ...scoreLogged(report, {
    evidenceId: evidence.evidence_id, repo: repoKey, rootRunId: claim['root_run_id'], runId: claim['run_id'], verdict, paths: paths.length,
  }) };
  if (!carriesFindings(verdict)) return scored;
  return { ...scored, ...findingsLogged(report, {
    evidenceId: evidence.evidence_id, repo: repoKey, repoRoot, claimedRepoRoot: claim['repo_root'],
    rootRunId: claim['root_run_id'], runId: claim['run_id'],
  }) };
}

function validatedReport(report: unknown): string | null {
  if (report === undefined) return null;
  if (typeof report !== 'string') throw new Usage('report must be a string when present');
  return report;
}

function scoreLogged(report: string, review: Parameters<typeof logReviewScore>[1]): JsonObject {
  return logged('score', () => logReviewScore(report, review)?.value ?? null);
}

function findingsLogged(report: string, review: Parameters<typeof logBlockingFindings>[1]): JsonObject {
  return logged('findings', () => logBlockingFindings(report, review));
}

function logged(key: string, log: () => unknown): JsonObject {
  try {
    return { [key]: log() };
  } catch (error) {
    if (!isSystemError(error)) throw error;
    return { [`${key}_error`]: `${error.name}: ${error.message}` };
  }
}

export function checkProvenance(source: JsonObject): void {
  if (!source['agent_id']) throw new Refused('no agent_id: review evidence comes from a subagent, never the main thread');
  if (source['agent_type'] === FORK_AGENT_TYPE) {
    throw new Refused('reviewer is a fork: it inherits the author\'s conversation, so its verdict is self-review (K1)');
  }
  const agent = resolveLinks(expandHome(source['agent_transcript_path']));
  if (!isFile(agent)) throw new Refused('agent transcript does not exist: ' + agent);
}

export function writeSmoke(repoPath: string, runId: string | null): JsonObject {
  const [repoRoot, repoKey] = repoOf(repoPath);
  const run = smokeRun(runId);
  if (run === null) throw new Refused(`no smoke run ${runId || '(latest)'} in keel-smoke.jsonl`);
  if (run['ok'] !== true) throw new Refused(`smoke run ${run['run_id']} failed`);
  const tree = (run['trees'] || {})[repoKey];
  if (typeof tree !== 'string' || tree === '') throw new Refused(`smoke run ${run['run_id']} did not cover ${repoKey}`);
  const evidence = store.write('smoke', { repo: repoKey, repo_root: repoRoot, run_id: run['run_id'], tree }, repoKey);
  return { evidence_id: evidence.evidence_id, repo: repoKey, tree };
}

export function writeApproval(rootRunId: string, kind: string): JsonObject {
  if (!env.isRunId(rootRunId)) throw new Usage(`root_run_id must match ${env.RUN_ID_PATTERN}`);
  const chains = newestChains(rootRunId);
  const heads = new Map([...chains].map(([key, chain]) => [key, chain.head]));
  if (heads.size === 0) throw new Refused('no review chain with root ' + rootRunId);
  const failing = [...heads].filter(([, head]) => head.verdict !== 'PASS').map(([key]) => key).sort(compareCodePoints);
  if (failing.length > 0) throw new Refused('chain head is not PASS for ' + failing.join(', '));
  for (const head of heads.values()) {
    if (head['review_kind'] === codexReview.KIND || (head.source || {})['via'] === codexReview.VIA) {
      codexReview.validateEvidence(head);
    }
  }
  const pinned = Object.fromEntries([...heads].map(([key, head]) => [key, head.evidence_id]));
  const commits: Record<string, string> = {};
  for (const [key, head] of heads) {
    const commit = gitcmd.commitSha(head.repo_root, 'HEAD');
    if (commit && gitcmd.treeOfCommit(head.repo_root, commit) === head.reviewed_tree) commits[key] = commit;
  }
  const body = { root_run_id: rootRunId, heads: pinned, source: APPROVAL_SOURCE, session_id: null, commits };
  const evidence = kind === APPROVAL_KIND
    ? store.persist(sealed(store.compose(kind, { ...body, chains: chainDigestsByRepo(chains) })))
    : store.write(kind, body);
  return { evidence_id: evidence.evidence_id, kind, root_run_id: rootRunId, heads: pinned };
}

function chainDigestsByRepo(chains: Map<string, Chain>): Record<string, approver.LinkDigest[]> {
  return Object.fromEntries([...chains].map(([key, chain]) => [key, approver.chainDigests(chain)]));
}

function sealed(evidence: store.Evidence): store.Evidence {
  try {
    return approver.seal(evidence);
  } catch (error) {
    if (error instanceof approver.SigningFailed) throw new Refused(error.message);
    throw error;
  }
}

export function writePromoteApproval(repoKey: string, head: string): JsonObject {
  const key = REPO_KEY_RE.test(repoKey) ? registry.normalizeRepoKey(repoKey) : null;
  if (!key) throw new Usage('repo must be <owner>/<repo>');
  if (!env.isSha(head)) throw new Usage('the promoted sha must be 40 lowercase hex characters');
  const evidence = store.persist(sealed(store.compose('promote', { repo: key, head, source: APPROVAL_SOURCE, session_id: null })), key);
  return { evidence_id: evidence.evidence_id, kind: 'promote', repo: key, head };
}

export function chainHeads(rootRunId: string): Map<string, ReviewEvidence> {
  return new Map([...newestChains(rootRunId)].map(([key, chain]) => [key, chain.head]));
}

export function newestChains(rootRunId: string): Map<string, Chain> {
  const chains = new Map<string, Chain>();
  for (const repoKey of store.repoKeys('review')) {
    const match = buildChains(store.loadReviews(repoKey)).find((chain) => chain.rootRunId === rootRunId);
    if (match) chains.set(repoKey, match);
  }
  return chains;
}

function validatedClaim(claim: any): JsonObject {
  const isObject = isJsonRecord(claim);
  const claimKeys = isObject ? Object.keys(claim).filter((key) => key !== NO_TEST_REASON && key !== FIX_DELTA) : [];
  if (!isObject || claimKeys.length !== REVIEW_CLAIM_KEYS.length || !REVIEW_CLAIM_KEYS.every((key) => claimKeys.includes(key))) {
    throw new Usage(`keel_evidence must have exactly the keys ${REVIEW_CLAIM_KEYS.join(', ')} (plus optional ${NO_TEST_REASON})`);
  }
  const reason = claim[NO_TEST_REASON];
  if (reason !== undefined && reason !== null && !(typeof reason === 'string' && !isBlankEitherWay(reason))) {
    throw new Usage(`${NO_TEST_REASON} must be a non-empty string`);
  }
  if (claim[FIX_DELTA] !== undefined && claim[FIX_DELTA] !== true) throw new Usage(`${FIX_DELTA} must be true when present`);
  if (claim['v'] !== 1) throw new Usage('keel_evidence.v must be 1');
  if ((claim['head'] === null) === (claim['snapshot_tree'] === null)) {
    throw new Usage('exactly one of head and snapshot_tree must be set');
  }
  for (const key of ['review_base', 'head', 'snapshot_tree', 'since']) {
    if (claim[key] !== null && !env.isSha(claim[key])) throw new Usage(`${key} must be a 40-hex id`);
  }
  for (const key of ['run_id', 'root_run_id']) {
    if (!env.isRunId(claim[key])) throw new Usage(`${key} must match ${env.RUN_ID_PATTERN}`);
  }
  if (!REVIEW_KINDS.includes(claim['review_kind'])) throw new Usage('review_kind must be one of ' + REVIEW_KINDS.join(', '));
  if (claim['since'] === null && claim['run_id'] !== claim['root_run_id']) {
    throw new Refused('a root review needs root_run_id == run_id');
  }
  if (claim['since'] === null && claim[FIX_DELTA] === true) throw new Refused(`${FIX_DELTA} needs a since tree: a root review has no prior findings`);
  return claim;
}

function validatedSource(source: any): JsonObject {
  const keys = isJsonRecord(source) ? Object.keys(source) : [];
  if (keys.length !== SOURCE_KEYS.length || !SOURCE_KEYS.every((key) => keys.includes(key))) {
    throw new Usage('source must have exactly the keys ' + SOURCE_KEYS.join(', '));
  }
  for (const key of ['session_id', 'transcript_path', 'agent_transcript_path']) {
    if (!source[key] || typeof source[key] !== 'string') throw new Usage(`source.${key} must be a non-empty string`);
  }
  if (!VIAS.includes(source['via'])) throw new Usage('source.via must be one of ' + VIAS.join(', '));
  if (source['agent_id'] !== null && typeof source['agent_id'] !== 'string') throw new Usage('source.agent_id must be a string');
  return source;
}

export function repoOf(path: string): [repoRoot: string, repoKey: string] {
  const repoRoot = gitcmd.toplevel(path);
  if (repoRoot === null || repoRoot !== resolveLinks(path)) throw new Refused(`${path} is not the root of a git repository`);
  const repoKey = registry.originKey(repoRoot);
  if (repoKey === null) throw new Refused(`${repoRoot} has no origin remote to name the repo by`);
  return [repoRoot, repoKey];
}

function checkObjects(repoRoot: string, claim: JsonObject): void {
  const expected: Array<[string, string]> = [['review_base', 'commit'], ['head', 'commit'], ['snapshot_tree', 'tree'], ['since', 'tree']];
  for (const [key, kind] of expected) {
    if (claim[key] !== null && gitcmd.objectType(repoRoot, claim[key]) !== kind) {
      throw new Refused(`${key} ${claim[key]} is not a ${kind} in ${repoRoot}`);
    }
  }
}

function resolveSince(repoKey: string, claim: JsonObject): ReviewEvidence | null {
  if (claim['since'] === null) return null;
  const review = findSinceReview(repoKey, claim['root_run_id'], claim['since']);
  if (review === null) throw new Refused(`no review of root ${claim['root_run_id']} reviewed tree ${claim['since']}`);
  return review;
}

export function findSinceReview(repoKey: string, rootRunId: string, since: string): ReviewEvidence | null {
  return store.loadReviews(repoKey).reverse().find((review) => review.root_run_id === rootRunId && review.reviewed_tree === since) ?? null;
}

function checkDeltaBar(claim: JsonObject, sinceReview: ReviewEvidence | null): void {
  if (sinceReview === null) return;
  if (claim[FIX_DELTA] === true) checkFollowsNeedsFixes(sinceReview);
  if (claim[FIX_DELTA] !== true && sinceReview.verdict === NEEDS_FIXES && claim['review_kind'] === LENS_REVIEW) {
    throw new Refused(`the review at since ${claim['since']} is ${NEEDS_FIXES}: a delta after it is a fix delta and must carry its prior findings (${FIX_DELTA})`);
  }
}

export function checkFollowsNeedsFixes(sinceReview: ReviewEvidence): void {
  if (sinceReview.verdict === NEEDS_FIXES) return;
  throw new Refused(`${FIX_DELTA} claims the high-only bar, but the review at since ${sinceReview.reviewed_tree} is ${sinceReview.verdict}, not ${NEEDS_FIXES}: run a plain delta without priorFindings`);
}

export function sameReview(repoKey: string, runId: string, reviewedTree: string): ReviewEvidence | null {
  return store.loadReviews(repoKey).find((review) => review.run_id === runId && review.reviewed_tree === reviewedTree) ?? null;
}

function smokeRun(runId: string | null): JsonObject | null {
  const path = join(env.logsDir(), 'keel-smoke.jsonl');
  if (!isFile(path)) return null;
  const runs = splitLines(readUtf8(path))
    .filter((line) => !isWhitespaceBothWays(line)).map((line) => parseJsonKeepingIntegers(line) as JsonObject);
  const matching = runs.filter((run) => runId === null || run['run_id'] === runId);
  return matching.at(-1) ?? null;
}
