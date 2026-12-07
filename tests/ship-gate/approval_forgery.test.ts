import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import { KEEL_HOME, LOGIC_WITH_TEST, Sandbox, expireEvidence, readJson } from './helpers.ts';
import type { Repo } from './helpers.ts';

const ROOT = 'rv-root-0001';
const WRITERS = join(KEEL_HOME, 'lib', 'evidence', 'writers.ts');
const NO_APPROVAL = '- [K1] no approval bound to chain head';

interface Feature {
  sandbox: Sandbox;
  repo: Repo;
  head: string;
}

function unapprovedFeature(t: TestContext): Feature {
  const sandbox = new Sandbox(t);
  const repo = sandbox.clone('acme', 'app');
  repo.branch('feature');
  const head = repo.commit(LOGIC_WITH_TEST);
  repo.git('push', '-q', 'origin', 'feature');
  sandbox.review(repo, { head });
  sandbox.testsEvidence(repo);
  const pullRequest = { state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', statusCheckRollup: [],
    baseRefName: 'main', headRefOid: head };
  writeFileSync(sandbox.ghResponse, JSON.stringify(pullRequest));
  return { sandbox, repo, head };
}

function merge(feature: Feature) {
  return feature.sandbox.push(feature.repo, `gh pr merge 7 --squash --match-head-commit ${feature.head}`);
}

function headEvidenceId(sandbox: Sandbox): string {
  return readJson(sandbox.evidenceFiles('review').at(-1)!).evidence_id;
}

function assertAccepted(feature: Feature): void {
  const run = merge(feature);
  assert.equal(run.rc, 0, `${run.stdout}${run.stderr}`);
}

function assertRefused(feature: Feature): void {
  const run = merge(feature);
  assert.equal(run.rc, 2, `ship-gate accepted a forged approval:\n${run.stdout}${run.stderr}`);
  assert.ok(run.stderr.includes(NO_APPROVAL), run.stderr);
}

describe('ApprovalForgeryTest', () => {
  test('approval_isAccepted_withoutATerminalOrSignature_whenWrittenThroughTheWritersModule', (t) => {
    const feature = unapprovedFeature(t);
    const run = spawnSync(process.execPath, ['-e', `import(${JSON.stringify(WRITERS)}).then((w) => w.writeApproval(${JSON.stringify(ROOT)}, 'approval'))`],
      { env: feature.sandbox.env, encoding: 'utf8', cwd: feature.sandbox.root });
    assert.equal(run.status, 0, run.stderr);
    const approval = readJson(feature.sandbox.evidenceFiles('approval').at(-1)!);
    assert.equal('signature' in approval, false);
    assertAccepted(feature);
  });

  test('approval_isAccepted_whenAnApprovalFromTheSigningEraStillCarriesASignature', (t) => {
    const feature = unapprovedFeature(t);
    feature.sandbox.approve(ROOT);
    const path = feature.sandbox.evidenceFiles('approval').at(-1)!;
    writeFileSync(path, JSON.stringify({ ...readJson(path), signature: 'MEUCIQDsigningEra' }) + '\n');
    assertAccepted(feature);
  });

  test('approval_isRefused_whenItCarriesNoChainDigests', (t) => {
    const feature = unapprovedFeature(t);
    feature.sandbox.approve(ROOT);
    const path = feature.sandbox.evidenceFiles('approval').at(-1)!;
    const { chains, ...unbound } = readJson(path);
    assert.equal(typeof chains, 'object');
    writeFileSync(path, JSON.stringify(unbound) + '\n');
    assertRefused(feature);
  });

  test('approval_isRefused_whenItHasExpired', (t) => {
    const feature = unapprovedFeature(t);
    feature.sandbox.approve(ROOT);
    assertAccepted(feature);
    expireEvidence(feature.sandbox.evidenceFiles('approval').at(-1)!);
    assertRefused(feature);
  });

  test('forgery_isRefused_whenAGenuineApprovalIsRepointedAtALaterChainHead', (t) => {
    const feature = unapprovedFeature(t);
    const approvedTree = feature.repo.tree(feature.head);
    feature.sandbox.approve(ROOT);
    const later = feature.repo.commit({ 'src/a.py': 'print(2)\n' }, 'after approval');
    feature.repo.git('push', '-q', 'origin', 'feature');
    feature.sandbox.review(feature.repo, { runId: 'rv-delta-0001', rootRunId: ROOT, since: approvedTree, head: later });
    feature.sandbox.testsEvidence(feature.repo);
    feature.head = later;
    writeFileSync(feature.sandbox.ghResponse, JSON.stringify({ ...readJson(feature.sandbox.ghResponse), headRefOid: later }));
    assertRefused(feature);
    const path = feature.sandbox.evidenceFiles('approval').at(-1)!;
    const repointed = readJson(path);
    repointed.heads = { 'acme/app': headEvidenceId(feature.sandbox) };
    writeFileSync(path, JSON.stringify(repointed) + '\n');
    assertRefused(feature);
  });

  test('forgery_isRefused_whenTheReviewUnderAGenuineApprovalIsRewrittenToCoverNewCode', (t) => {
    const feature = unapprovedFeature(t);
    feature.sandbox.approve(ROOT);
    const later = feature.repo.commit({ 'src/a.py': 'print("unreviewed")\n' }, 'after approval');
    feature.repo.git('push', '-q', 'origin', 'feature');
    feature.sandbox.testsEvidence(feature.repo);
    feature.head = later;
    writeFileSync(feature.sandbox.ghResponse, JSON.stringify({ ...readJson(feature.sandbox.ghResponse), headRefOid: later }));
    const reviewPath = feature.sandbox.evidenceFiles('review').at(-1)!;
    const review = readJson(reviewPath);
    const blob = feature.repo.git('rev-parse', `${later}:src/a.py`);
    review.paths = review.paths.map((entry: { path: string }) => entry.path === 'src/a.py' ? { ...entry, blob } : entry);
    review.head = later;
    review.reviewed_tree = feature.repo.tree(later);
    writeFileSync(reviewPath, JSON.stringify(review) + '\n');
    const run = merge(feature);
    assert.equal(run.rc, 2, `ship-gate accepted a review rewritten under a genuine approval:\n${run.stdout}${run.stderr}`);
    assert.ok(run.stderr.includes(NO_APPROVAL), run.stderr);
  });

  test('promote_isAccepted_withoutATerminalOrSignature_whenWrittenThroughTheWritersModule', (t) => {
    const promotion = unapprovedPromotion(t);
    const run = spawnSync(process.execPath, ['-e',
      `import(${JSON.stringify(WRITERS)}).then((w) => w.writePromoteApproval('acme/app', ${JSON.stringify(promotion.head)}))`],
      { env: promotion.sandbox.env, encoding: 'utf8', cwd: promotion.sandbox.root });
    assert.equal(run.status, 0, run.stderr);
    const merged = promotion.sandbox.push(promotion.repo, `gh pr merge 9 --merge --match-head-commit ${promotion.head}`);
    assert.equal(merged.rc, 0, `${merged.stdout}${merged.stderr}`);
  });

  test('forgery_isRefused_whenAGenuinePromoteForAnotherRepoIsCopiedIn', (t) => {
    const promotion = unapprovedPromotion(t);
    const approved = promotion.sandbox.keel(['approve', '--promote', 'acme/other', promotion.head]);
    assert.equal(approved.rc, 0, approved.stderr);
    const genuine = promotion.sandbox.evidenceFiles('promote').at(-1)!;
    const directory = join(promotion.sandbox.data, 'state', 'keel', 'evidence', 'promote', 'acme__app');
    mkdirSync(directory, { recursive: true });
    copyFileSync(genuine, join(directory, 'promote-20991231T000000Z-00000001.json'));
    assertPromoteRefused(promotion);
  });

  test('forgery_isRefused_whenAGenuinePromoteForAnEarlierHeadOfTheSameRepoIsReused', (t) => {
    const promotion = unapprovedPromotion(t);
    const earlier = promotion.repo.git('rev-parse', promotion.head + '^1').trim();
    const approved = promotion.sandbox.keel(['approve', '--promote', 'acme/app', earlier]);
    assert.equal(approved.rc, 0, approved.stderr);
    assertPromoteRefused(promotion);
  });

});

interface Promotion {
  sandbox: Sandbox;
  repo: Repo;
  head: string;
}

function unapprovedPromotion(t: TestContext): Promotion {
  const sandbox = new Sandbox(t);
  const repo = sandbox.clone('acme', 'app');
  repo.git('push', '-q', 'origin', 'main:production');
  repo.git('checkout', '-q', '-b', 'first', 'main');
  const start = repo.head();
  repo.commit(LOGIC_WITH_TEST, 'first');
  sandbox.review(repo, { runId: 'rv-first-0001', reviewBase: start, head: repo.head() });
  sandbox.approve('rv-first-0001');
  repo.git('checkout', '-q', 'main');
  repo.git('merge', '-q', '--no-ff', '-m', 'Merge first', 'first');
  repo.git('push', '-q', 'origin', 'main');
  repo.git('fetch', '-q', 'origin');
  sandbox.testsEvidence(repo);
  const head = repo.head();
  writeFileSync(sandbox.ghResponse, JSON.stringify({ state: 'OPEN', statusCheckRollup: [], baseRefName: 'production', headRefOid: head }));
  return { sandbox, repo, head };
}

function assertPromoteRefused(promotion: Promotion): void {
  const run = promotion.sandbox.push(promotion.repo, `gh pr merge 9 --merge --match-head-commit ${promotion.head}`);
  assert.equal(run.rc, 2, `ship-gate accepted a forged promote approval:\n${run.stdout}${run.stderr}`);
  assert.ok(run.stderr.includes('no promote approval for'), run.stderr);
}
