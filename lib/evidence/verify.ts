import { compareCodePoints, isJsonObject, stringifySorted } from '../../measure/lib/measurekit/json.ts';
import { buildChains, chainDigests } from './chain.ts';
import type { Chain } from './chain.ts';
import * as codexReview from './codex_review.ts';
import * as commentCleanup from './comment_cleanup.ts';
import * as gitcmd from './gitcmd.ts';
import type { PathEntry } from './gitcmd.ts';
import { securityWarningOn } from './hand_back.ts';
import * as registry from './registry.ts';
import type { GatedRepo } from './registry.ts';
import { SMOKE_ONLY, classify, hasTestPath, logicPaths } from './risk.ts';
import type { Risk } from './risk.ts';
import * as store from './store.ts';
import { isBlankEitherWay } from './text.ts';
import type { Evidence } from './store.ts';
import * as writers from './writers.ts';
import { NO_TEST_REASON } from './writers.ts';

export const K1 = 'K1';
export const K3 = 'K3';
export const RISK = 'risk';
export const F_IRREVERSIBLE = 'F-irreversible';
const MIN_TREES_WORTH_ONE_QUERY = 2;
const MAX_PROBED_PATHS = 32;
export const PASS = 'PASS';
const LENS_REVIEW = 'lens-review';
const GATE_SMOKE = 'smoke';
const PATHS_SHOWN = 8;
const COMMIT_ABBREVIATION = 10;
const NEVER_DELETED_BY_A_PUSH = 'is never deleted by a push; review and test evidence cannot lift this. '
  + 'Delete it on the hosting service yourself if that is really meant';

export interface Reason {
  ruleId: string;
  text: string;
}

export interface Outgoing {
  repoRoot: string;
  repoKey: string;
  row: GatedRepo;
  head: string;
  mergeBase: string;
  needsApproval: boolean;
  promote: boolean;
}

export interface Decision {
  ok: boolean;
  reasons: Reason[];
  riskClass: string | null;
  rootRunId: string | null;
  files: number;
  lines: number;
  k3Waiver: string | null;
  rootRunIds: string[];
  testsEvidenceId: string | null;
}

type Predecessor = [base: string, rootRunId: string];

export interface PromoteStep {
  commit: string;
  parent: string;
  root_run_id: string | null;
}

export interface UncoveredRun {
  base: string;
  head: string;
  commits: number;
}

interface Reach {
  uncovered: number;
  from: string;
  rootRunId: string | null;
}

export function judge(outgoing: Outgoing): Decision {
  const entries = gitcmd.diffEntries(outgoing.repoRoot, outgoing.mergeBase, outgoing.head);
  if (entries.length === 0) {
    return { ok: true, reasons: [], riskClass: null, rootRunId: null, files: 0, lines: 0, k3Waiver: null, rootRunIds: [], testsEvidenceId: null };
  }
  const stats = gitcmd.diffStats(outgoing.repoRoot, outgoing.mergeBase, outgoing.head);
  const risk = classify(entries, stats, registry.riskRules(outgoing.row.riskRules));
  if (outgoing.row.gate === GATE_SMOKE || risk.riskClass === SMOKE_ONLY) {
    const reasons = smokeReasons(outgoing, entries);
    return { ok: reasons.length === 0, reasons, riskClass: risk.riskClass, rootRunId: null, files: risk.files, lines: risk.lines, k3Waiver: null, rootRunIds: [], testsEvidenceId: null };
  }
  const [chain, roots, resolved] = resolveReviews(outgoing, entries);
  const tests = coveringEvidence('tests', outgoing, entries);
  const reasons = [...resolved, ...testReasons(outgoing, entries, risk, tests)];
  if (outgoing.promote) reasons.push(...promoteReasons(outgoing, resolved.length > 0));
  const waiver = noTestReason(chain);
  const unchangedLogic = new Set(entries
    .filter((entry) => !gitcmd.isDeleted(entry)
      && commentCleanup.matchesContent(outgoing.repoRoot, entry.path, gitcmd.treeEntry(outgoing.repoRoot, outgoing.mergeBase, entry.path),
        [entry.mode, entry.blob]))
    .map((entry) => entry.path));
  reasons.push(...sameRangeTestReasons(risk, waiver, unchangedLogic));
  const usedWaiver = logicPaths(risk).length > 0 && !hasTestPath(risk) ? waiver : null;
  return {
    ok: reasons.length === 0, reasons, riskClass: risk.riskClass, rootRunId: chain ? chain.rootRunId : null,
    files: risk.files, lines: risk.lines, k3Waiver: usedWaiver, rootRunIds: roots, testsEvidenceId: tests ? tests.evidence_id : null,
  };
}

export function promotePlan(outgoing: Outgoing): { steps: PromoteStep[]; uncovered: UncoveredRun[] } {
  const chains = buildChains(store.loadReviews(outgoing.repoKey));
  const stackable = stackableChains(outgoing, chains);
  const changes = new Map<string, PathEntry[]>();
  const line = firstParentLine(outgoing);
  const reach = new Map<string, Reach>([[outgoing.mergeBase, { uncovered: 0, from: outgoing.mergeBase, rootRunId: null }]]);
  for (let index = 1; index < line.length; index++) {
    const commit = line[index]!;
    const parent = line[index - 1]!;
    let best: Reach = { uncovered: reach.get(parent)!.uncovered + 1, from: parent, rootRunId: null };
    for (const [base, rootRunId] of approvedPredecessors(outgoing, commit, chains, stackable, changes)) {
      const reached = reach.get(base);
      if (reached && reached.uncovered < best.uncovered) best = { uncovered: reached.uncovered, from: base, rootRunId };
    }
    reach.set(commit, best);
  }
  const credit = new Map<string, string | null>();
  for (let commit = outgoing.head; commit !== outgoing.mergeBase;) {
    const { from, rootRunId } = reach.get(commit)!;
    for (const covered of line.slice(line.indexOf(from) + 1, line.indexOf(commit) + 1)) credit.set(covered, rootRunId);
    commit = from;
  }
  const steps = line.slice(1).map((commit, index) => ({ commit, parent: line[index]!, root_run_id: credit.get(commit)! })).reverse();
  return { steps, uncovered: uncoveredRuns(steps) };
}

function firstParentLine(outgoing: Outgoing): string[] {
  if (outgoing.head === outgoing.mergeBase) return [outgoing.mergeBase];
  const ancestors = gitcmd.firstParentAncestors(outgoing.repoRoot, outgoing.head, outgoing.mergeBase);
  if (ancestors.length === 0) return [outgoing.mergeBase, outgoing.head];
  return [...ancestors.reverse(), outgoing.head];
}

function uncoveredRuns(steps: PromoteStep[]): UncoveredRun[] {
  const runs: UncoveredRun[] = [];
  let open: UncoveredRun | null = null;
  for (const step of steps) {
    if (step.root_run_id !== null) {
      open = null;
    } else if (open) {
      open.base = step.parent;
      open.commits++;
    } else {
      open = { base: step.parent, head: step.commit, commits: 1 };
      runs.push(open);
    }
  }
  return runs;
}

export function covers(repoRoot: string, tree: string, entries: PathEntry[]): boolean {
  try {
    return entries.every((entry) => commentCleanup.matchesContent(repoRoot, entry.path, gitcmd.treeEntry(repoRoot, tree, entry.path),
      gitcmd.isDeleted(entry) ? null : [entry.mode, entry.blob]));
  } catch (error) {
    if (error instanceof gitcmd.GitError) return false;
    throw error;
  }
}

export function boundEvidence(kind: string, rootRunId: string, repoKey: string, headId: string): Evidence | null {
  return store.load(kind).reverse()
    .find((evidence) => evidence['root_run_id'] === rootRunId && evidence['heads'][repoKey] === headId) ?? null;
}

export function boundApproval(chain: Chain, repoKey: string): Evidence | null {
  const digests = stringifySorted(chainDigests(chain));
  return store.load(writers.APPROVAL_KIND).reverse().find((evidence) =>
    evidence['root_run_id'] === chain.rootRunId && isJsonObject(evidence['chains']) && stringifySorted(evidence['chains'][repoKey]) === digests) ?? null;
}

function resolveReviews(outgoing: Outgoing, entries: PathEntry[]): [Chain | null, string[], Reason[]] {
  const chains = buildChains(store.loadReviews(outgoing.repoKey));
  const [chain, reasons] = bestChain(outgoing, entries, chains);
  if (reasons.length === 0) return [chain, [chain!.rootRunId], reasons];
  const stackable = stackableChains(outgoing, chains);
  const series = approvedSeries(outgoing, chains, stackable);
  if (series.length > 0) return [null, series, []];
  return [chain, [], [...reasons, ...stackedOverlapReasons(outgoing, entries, stackable, chains)]];
}

function stackedOverlapReasons(outgoing: Outgoing, entries: PathEntry[], stackable: Chain[], chains: Chain[]): Reason[] {
  const reasons: Reason[] = [];
  for (const entry of entries) {
    const reviewing = stackable.filter((chain) => chain.reviewed.has(entry.path));
    const reviewers = reviewing.map((chain) => chain.rootRunId).sort(compareCodePoints);
    if (gitcmd.isGitlink(entry) || reviewers.length < 2 || coveredByAny(outgoing, entry, chains)) continue;
    const commit = gitcmd.lastCommitTouching(outgoing.repoRoot, outgoing.mergeBase, outgoing.head, entry.path);
    const parent = gitcmd.commitSha(outgoing.repoRoot, commit + '^');
    if (isOneReviewedChange(outgoing.repoRoot, reviewing, entry.path, parent!, commit)) continue;
    reasons.push({
      ruleId: K1,
      text: `${entry.path}: chains ${reviewers.join(', ')} each reviewed it, but no review saw the stacked content; review commit `
        + `${commit.slice(0, COMMIT_ABBREVIATION)} from its parent ${parent!.slice(0, COMMIT_ABBREVIATION)}, then approve that review`,
    });
  }
  return reasons;
}

function isOneReviewedChange(repo: string, reviewing: Chain[], path: string, parent: string, commit: string): boolean {
  const change = gitcmd.diffEntries(repo, parent, commit).find((entry) => entry.path === path);
  return change !== undefined && reviewing.some((chain) => coversStacked(repo, chain, change, change.oldBlob));
}

function coveredByAny(outgoing: Outgoing, entry: PathEntry, chains: Chain[]): boolean {
  const approved = { ...outgoing, needsApproval: true };
  return chains.some((chain) => coverageReasons(chain, [entry], outgoing.repoRoot).length === 0
    && gitcmd.isAncestor(outgoing.repoRoot, chain.root.review_base, outgoing.head)
    && chainLevelReasons(approved, chain).length === 0);
}

function approvedSeries(outgoing: Outgoing, chains: Chain[], stackable: Chain[]): string[] {
  const changes = new Map<string, PathEntry[]>();
  const pending: Array<[string, string[]]> = [[outgoing.head, []]];
  const visited = new Set<string>();
  while (pending.length > 0) {
    const [boundary, suffix] = pending.shift()!;
    if (boundary === outgoing.mergeBase) return suffix;
    if (visited.has(boundary)) continue;
    visited.add(boundary);
    for (const [base, root] of approvedPredecessors(outgoing, boundary, chains, stackable, changes)) {
      pending.push([base, [root, ...suffix]]);
    }
  }
  return [];
}

function* approvedPredecessors(outgoing: Outgoing, boundary: string, chains: Chain[], stackable: Chain[],
  changes: Map<string, PathEntry[]>): Generator<Predecessor> {
  yield* consecutivePredecessors(outgoing, boundary, chains);
  if (stackable.length > 0) yield* stackedPredecessors(outgoing, boundary, stackable, changes);
}

function stackableChains(outgoing: Outgoing, chains: Chain[]): Chain[] {
  const approved = { ...outgoing, needsApproval: true };
  gitcmd.preloadAncestorsOf(outgoing.repoRoot, outgoing.head, reviewBases(chains));
  return chains.filter((chain) => gitcmd.isAncestor(outgoing.repoRoot, chain.root.review_base, outgoing.head)
    && chainLevelReasons(approved, chain).length === 0);
}

function* stackedPredecessors(outgoing: Outgoing, boundary: string, stackable: Chain[],
  changes: Map<string, PathEntry[]>): Generator<Predecessor> {
  const parents = gitcmd.firstParentAncestors(outgoing.repoRoot, boundary, outgoing.mergeBase);
  const atBoundary = new Map<string, PathEntry>();
  const atStart = new Map<string, [string | null, string]>();
  const commits = [boundary, ...parents.slice(0, -1)];
  for (let index = 0; index < Math.min(commits.length, parents.length); index++) {
    const commit = commits[index]!;
    const parent = parents[index]!;
    if (!changes.has(commit)) changes.set(commit, gitcmd.diffEntries(outgoing.repoRoot, parent, commit));
    for (const entry of changes.get(commit)!) {
      if (!atBoundary.has(entry.path)) atBoundary.set(entry.path, entry);
      atStart.set(entry.path, [entry.oldBlob, entry.oldMode]);
    }
    const net = [...atBoundary].filter(([path, entry]) => {
      const start = atStart.get(path)!;
      return entry.blob !== start[0] || entry.mode !== start[1];
    }).map(([, entry]) => entry);
    for (const chain of stackable) {
      if (reviewsEveryPath(chain, net) && gitcmd.isAncestor(outgoing.repoRoot, chain.root.review_base, parent) && net.every((entry) => coversStacked(outgoing.repoRoot, chain, entry, atStart.get(entry.path)![0]))) {
        yield [parent, chain.rootRunId];
      }
    }
  }
}

function coversStacked(repo: string, chain: Chain, entry: PathEntry, start: string | null): boolean {
  if (coverageReasons(chain, [entry], repo).length === 0) return true;
  if (gitcmd.isDeleted(entry)) return false;
  const stacked = reviewedChangeOnto(repo, chain, entry, start);
  return stacked !== null && commentCleanup.matchesContent(repo, entry.path, [entry.mode, stacked], [entry.mode, entry.blob]);
}

function reviewedChangeOnto(repo: string, chain: Chain, entry: PathEntry, start: string | null): string | null {
  const reviewed = chain.reviewed.get(entry.path);
  const base = gitcmd.treeEntry(repo, chain.root.review_base, entry.path);
  if (!reviewed || reviewed[0] === null || reviewed[1] !== entry.mode || !base || start === null) return null;
  if (!gitcmd.REGULAR_FILE_MODES.includes(entry.mode)) return null;
  return gitcmd.mergedBlob(repo, start, base[1], reviewed[0]);
}

function reviewsEveryPath(chain: Chain, entries: PathEntry[]): boolean {
  return entries.every((entry) => gitcmd.isGitlink(entry) || chain.reviewed.has(entry.path));
}

function* consecutivePredecessors(outgoing: Outgoing, boundary: string, chains: Chain[]): Generator<Predecessor> {
  const tree = gitcmd.treeOfCommit(outgoing.repoRoot, boundary);
  gitcmd.preloadDescendantsOf(outgoing.repoRoot, outgoing.mergeBase, reviewBases(chains));
  gitcmd.preloadAncestorsOf(outgoing.repoRoot, boundary, reviewBases(chains));
  for (const [base, basedChains] of byReviewBase(chains)) {
    if (base === boundary) continue;
    if (!gitcmd.isAncestor(outgoing.repoRoot, outgoing.mergeBase, base)) continue;
    if (!gitcmd.isAncestor(outgoing.repoRoot, base, boundary)) continue;
    const interval = { ...outgoing, head: boundary, mergeBase: base, needsApproval: true };
    const entries = gitcmd.diffEntries(outgoing.repoRoot, base, boundary);
    for (const chain of basedChains) {
      if (!reviewsEveryPath(chain, entries)) continue;
      const reviewedTree = chain.head.reviewed_tree;
      if (reviewedTree !== tree && !covers(outgoing.repoRoot, reviewedTree, gitcmd.diffEntries(outgoing.repoRoot, reviewedTree, tree))) continue;
      if (chainReasons(interval, chain, entries).length === 0) yield [base, chain.rootRunId];
    }
  }
}

function reviewBases(chains: Chain[]): string[] {
  return chains.map((chain) => chain.root.review_base);
}

function byReviewBase(chains: Chain[]): Map<string, Chain[]> {
  const grouped = new Map<string, Chain[]>();
  for (const chain of chains) {
    const base = chain.root.review_base;
    grouped.set(base, [...(grouped.get(base) ?? []), chain]);
  }
  return grouped;
}

function bestChain(outgoing: Outgoing, entries: PathEntry[], chains: Chain[]): [Chain | null, Reason[]] {
  const relevant = chains.filter((chain) => reviewsAnyOutgoingPath(chain, entries));
  if (relevant.length === 0) {
    return [null, [{ ruleId: K1, text: `no review evidence for ${outgoing.repoKey}: run lens-review on this change` }]];
  }
  gitcmd.preloadAncestorsOf(outgoing.repoRoot, outgoing.mergeBase, reviewBases(relevant));
  const judged = relevant.map((chain): [Chain, Reason[]] => [chain, chainReasons(outgoing, chain, entries)]);
  const clean = judged.find(([, reasons]) => reasons.length === 0);
  if (clean) return [clean[0], []];
  const covering = judged.find(([chain]) => coverageReasons(chain, entries, outgoing.repoRoot).length === 0);
  return covering ?? mostReviewed(judged, entries);
}

function reviewsAnyOutgoingPath(chain: Chain, entries: PathEntry[]): boolean {
  const reviewable = entries.filter((entry) => !gitcmd.isGitlink(entry));
  return reviewable.length === 0 || reviewable.some((entry) => chain.reviewed.has(entry.path));
}

function reviewedPathCount(chain: Chain, entries: PathEntry[]): number {
  return entries.filter((entry) => chain.reviewed.has(entry.path)).length;
}

function mostReviewed(judged: Array<[Chain, Reason[]]>, entries: PathEntry[]): [Chain, Reason[]] {
  return judged.reduce((best, candidate) =>
    reviewedPathCount(candidate[0], entries) > reviewedPathCount(best[0], entries) ? candidate : best);
}

function chainReasons(outgoing: Outgoing, chain: Chain, entries: PathEntry[]): Reason[] {
  const reasons = verdictReasons(chain);
  if (!gitcmd.isAncestor(outgoing.repoRoot, chain.root.review_base, outgoing.mergeBase)) {
    reasons.push({
      ruleId: K1,
      text: `chain ${chain.rootRunId} reviewed from ${chain.root.review_base.slice(0, COMMIT_ABBREVIATION)}, `
        + `not from the merge base ${outgoing.mergeBase.slice(0, COMMIT_ABBREVIATION)} or an ancestor of it`,
    });
  }
  reasons.push(...coverageReasons(chain, entries, outgoing.repoRoot));
  return [...reasons, ...kindReasons(chain), ...provenanceReasons(chain), ...flaggedHandBackReasons(chain, outgoing.repoKey), ...approvalReasons(outgoing, chain)];
}

function chainLevelReasons(outgoing: Outgoing, chain: Chain): Reason[] {
  return [...verdictReasons(chain), ...kindReasons(chain), ...provenanceReasons(chain), ...flaggedHandBackReasons(chain, outgoing.repoKey), ...approvalReasons(outgoing, chain)];
}

function verdictReasons(chain: Chain): Reason[] {
  if (chain.head.verdict === PASS) return [];
  return [{ ruleId: K1, text: `chain ${chain.rootRunId} ends in ${chain.head.verdict}: a delta review must pass first` }];
}

function kindReasons(chain: Chain): Reason[] {
  if (chain.links.every((link) => link.review_kind === LENS_REVIEW || link.review_kind === codexReview.KIND)) return [];
  return [{ ruleId: RISK, text: `every change needs a lens-review chain; chain ${chain.rootRunId} has a single-lens link` }];
}

function coverageReasons(chain: Chain, entries: PathEntry[], repo: string): Reason[] {
  const missing: string[] = [];
  for (const entry of entries) {
    if (gitcmd.isGitlink(entry)) continue;
    const reviewed = chain.reviewed.get(entry.path);
    if (reviewed === undefined) {
      missing.push(`${entry.path} (not in any reviewed diff)`);
    } else if (gitcmd.isDeleted(entry) && reviewed[0] !== null) {
      missing.push(`${entry.path} (deletion not reviewed)`);
    } else if (!gitcmd.isDeleted(entry)
      && !commentCleanup.matchesContent(repo, entry.path, [reviewed[1], reviewed[0]], [entry.mode, entry.blob])) {
      missing.push(`${entry.path} (content or mode changed after review)`);
    }
  }
  if (missing.length === 0) return [];
  return [{ ruleId: K1, text: `chain ${chain.rootRunId} does not cover: ${shown(missing)}` }];
}

export function provenanceReasons(chain: Chain): Reason[] {
  for (const link of chain.links) {
    if (link.review_kind === codexReview.KIND || (link.source || {})['via'] === codexReview.VIA) {
      try {
        codexReview.validateEvidence(link);
      } catch (error) {
        if (isValidationFailure(error)) return [{ ruleId: K1, text: `invalid Codex provenance: ${failureText(error)}` }];
        throw error;
      }
    }
    const agentId = (link.source || {})['agent_id'];
    if (typeof agentId !== 'string' || agentId === '') {
      return [{ ruleId: K1, text: `review ${link.evidence_id} has no agent provenance` }];
    }
    if ((link.source || {})['agent_type'] === writers.FORK_AGENT_TYPE) {
      return [{ ruleId: K1, text: `review ${link.evidence_id} was written by a fork reviewer` }];
    }
  }
  return [];
}

export function flaggedHandBackReasons(chain: Chain, repoKey: string): Reason[] {
  for (const link of chain.links) {
    const warning = securityWarningOn(link);
    if (warning === null) continue;
    if (boundApproval(chain, repoKey)) return [];
    return [{
      ruleId: K1,
      text: `Claude Code flagged the report of review ${link.run_id}, so it counts only once the owner accepts it with \`keel approve ${chain.rootRunId}\`: ${warning}`,
    }];
  }
  return [];
}

export function isValidationFailure(error: unknown): boolean {
  return error instanceof writers.Refused || writers.isInputFailure(error);
}

function failureText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function approvalReasons(outgoing: Outgoing, chain: Chain): Reason[] {
  const headId = chain.head.evidence_id;
  if (outgoing.promote || !outgoing.needsApproval || registry.mergesWithoutApproval(outgoing.row)) return [];
  if (boundApproval(chain, outgoing.repoKey)) return [];
  return [{ ruleId: K1, text: `no approval bound to chain head ${headId}: run \`keel approve ${chain.rootRunId}\`` }];
}

function promoteReasons(outgoing: Outgoing, uncovered: boolean): Reason[] {
  const reasons: Reason[] = [];
  if (uncovered) {
    reasons.push({
      ruleId: K1,
      text: 'review only the steps no PASS chain covers: `keel evidence promote-plan '
        + `--repo ${outgoing.repoRoot} --base ${outgoing.mergeBase} --head ${outgoing.head}\` lists them`,
    });
  }
  if (!hasPromoteApproval(outgoing) && !registry.mergesWithoutApproval(outgoing.row)) {
    reasons.push({ ruleId: K1, text: `no promote approval for ${outgoing.head}: run \`keel approve --promote ${outgoing.repoKey} ${outgoing.head}\`` });
  }
  return reasons;
}

export function hasPromoteApproval(outgoing: Outgoing): boolean {
  return store.load('promote', outgoing.repoKey)
    .some((evidence) => evidence['repo'] === outgoing.repoKey && evidence['head'] === outgoing.head);
}

function testReasons(outgoing: Outgoing, entries: PathEntry[], risk: Risk, tests: Evidence | null): Reason[] {
  if (!registry.testsRequired(outgoing.row)) {
    return [{ ruleId: K3, text: `add test infrastructure first: ${outgoing.repoKey} has tests=none and the change is ${risk.riskClass}` }];
  }
  if (tests !== null || pointersTestedInTheirSubmodules(outgoing, entries)) return [];
  return [{ ruleId: K3, text: 'no tests evidence covers this exact content: run `keel test -- <test command>`' }];
}

function pointersTestedInTheirSubmodules(outgoing: Outgoing, entries: PathEntry[]): boolean {
  return entries.every((entry) => gitcmd.isGitlink(entry) && !gitcmd.isDeleted(entry) && submoduleTestedAt(outgoing, entry));
}

function submoduleTestedAt(outgoing: Outgoing, entry: PathEntry): boolean {
  const submoduleKey = registry.normalizeRepoKey(gitcmd.submoduleUrl(outgoing.repoRoot, outgoing.head, entry.path));
  if (submoduleKey === null) return false;
  return store.load('tests', submoduleKey).some((evidence) => evidence['head'] === entry.blob
    && cleanCommitTree(evidence['repo_root'], entry.blob!) === evidence['tree']);
}

function cleanCommitTree(repoRoot: string, commit: string): string | null {
  try {
    return gitcmd.treeOfCommit(repoRoot, commit);
  } catch (error) {
    if (error instanceof gitcmd.GitError) return null;
    throw error;
  }
}

function sameRangeTestReasons(risk: Risk, waiver: string | null, unchangedLogic: Set<string>): Reason[] {
  const logic = logicPaths(risk).filter((path) => !unchangedLogic.has(path));
  if (logic.length === 0 || hasTestPath(risk) || waiver) return [];
  return [{
    ruleId: K3,
    text: `logic changed with no test in the same range: ${shown(logic)}; add a test, or have the reviewer state ${NO_TEST_REASON} in KEEL-EVIDENCE`,
  }];
}

function noTestReason(chain: Chain | null): string | null {
  const reason = chain ? chain.head[NO_TEST_REASON] : null;
  return typeof reason === 'string' && !isBlankEitherWay(reason) ? reason : null;
}

function coveringEvidence(kind: string, outgoing: Outgoing, entries: PathEntry[]): Evidence | null {
  const newestFirst = store.load(kind, outgoing.repoKey).reverse();
  const candidates = new Set(treesThatMayCover(outgoing.repoRoot, newestFirst.map((evidence) => evidence['tree']), entries));
  return newestFirst.find((evidence) => candidates.has(evidence['tree']) && covers(outgoing.repoRoot, evidence['tree'], entries)) ?? null;
}

function treesThatMayCover(repoRoot: string, trees: string[], entries: PathEntry[]): string[] {
  const probed = entries.filter((entry) => !gitcmd.isGitlink(entry) && gitcmd.isPlainPath(entry.path)).slice(0, MAX_PROBED_PATHS);
  const probedTrees = [...new Set(trees)].filter(gitcmd.isObjectId);
  if (probedTrees.length < MIN_TREES_WORTH_ONE_QUERY || probed.length === 0) return trees;
  const current = currentObjects(repoRoot, probed);
  const held = gitcmd.sizedObjectsAt(repoRoot, probedTrees.flatMap((tree) => probed.map((entry): [string, string] => [tree, entry.path])));
  if (current === null || held === null) return trees;
  const cannotCover = new Set(probedTrees.filter((_, treeIndex) => !probed.every((entry, entryIndex) =>
    commentCleanup.couldMatchContent(entry.path, held[treeIndex * probed.length + entryIndex]!, current[entryIndex]!))));
  return trees.filter((tree) => !cannotCover.has(tree));
}

function currentObjects(repoRoot: string, entries: PathEntry[]): Array<gitcmd.SizedObject | null> | null {
  const kept = entries.filter((entry) => !gitcmd.isDeleted(entry));
  const sized = gitcmd.sizedObjectsNamed(repoRoot, kept.map((entry) => entry.blob!));
  if (sized === null || sized.includes(null)) return null;
  return entries.map((entry) => (gitcmd.isDeleted(entry) ? null : sized[kept.indexOf(entry)]!));
}

function smokeReasons(outgoing: Outgoing, entries: PathEntry[]): Reason[] {
  if (coveringEvidence('smoke', outgoing, entries) !== null) return [];
  return [{ ruleId: RISK, text: 'no smoke evidence covers this exact content: run measure/smoke, then `keel evidence write-smoke`' }];
}

function shown(items: string[]): string {
  let text = items.slice(0, PATHS_SHOWN).join(', ');
  if (items.length > PATHS_SHOWN) text += `, +${items.length - PATHS_SHOWN} more`;
  return text;
}

export function productionDeleteReason(production: string): Reason {
  return { ruleId: F_IRREVERSIBLE, text: `this push deletes ${production}, and production ${NEVER_DELETED_BY_A_PUSH}` };
}

export function baseDeleteReason(base: string): Reason {
  return { ruleId: F_IRREVERSIBLE, text: `this push deletes ${base}, the integration base, which ${NEVER_DELETED_BY_A_PUSH}` };
}

export function productionPushReason(production: string): Reason {
  return {
    ruleId: F_IRREVERSIBLE,
    text: `this push may land on ${production}, and production is reached only by merging a pull request (\`gh pr merge\`), never by a push; `
      + `review and test evidence cannot lift this. Push a feature branch with its destination named (\`git push origin <branch>:<branch>\`) and open a PR into ${production}`,
  };
}
