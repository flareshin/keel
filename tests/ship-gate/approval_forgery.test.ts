import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import { APPROVER_KEY_VARIABLE, OWNER_DECLINES_VARIABLE, testApproverEnv, writeTestApproverKey } from '../approver-preload.ts';
import { KEEL_HOME, LOGIC_WITH_TEST, Sandbox, expireEvidence, readJson } from './helpers.ts';
import type { Repo } from './helpers.ts';

const ROOT = 'rv-root-0001';
const WRITERS = join(KEEL_HOME, 'lib', 'evidence', 'writers.ts');
const CLI = join(KEEL_HOME, 'lib', 'evidence', 'cli.ts');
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

function asAgent(sandbox: Sandbox, program: string, args: string[]): void {
  const env = { ...sandbox.env, [OWNER_DECLINES_VARIABLE]: '1' };
  const run = spawnSync(program, args, { env, encoding: 'utf8', cwd: sandbox.root });
  assert.notEqual(run.status, null, `forgery step did not finish: ${run.error}`);
}

function headEvidenceId(sandbox: Sandbox): string {
  return readJson(sandbox.evidenceFiles('review').at(-1)!).evidence_id;
}

function approvalDir(sandbox: Sandbox): string {
  const directory = join(sandbox.data, 'state', 'keel', 'evidence', 'approval');
  mkdirSync(directory, { recursive: true });
  return directory;
}

function approvalBody(rootRunId: string, headId: string, evidenceId: string): Record<string, unknown> {
  return {
    schema: 1, kind: 'approval', evidence_id: evidenceId, created_at: '2026-11-28T00:00:00Z', expires_at: '2099-12-31T00:00:00Z',
    root_run_id: rootRunId, heads: { 'acme/app': headId }, source: 'cli', session_id: null, commits: {},
  };
}

function assertRefused(feature: Feature): void {
  const run = merge(feature);
  assert.equal(run.rc, 2, `ship-gate accepted a forged approval:\n${run.stdout}${run.stderr}`);
  assert.ok(run.stderr.includes(NO_APPROVAL), run.stderr);
}

describe('ApprovalForgeryTest', () => {
  test('forgery_isRefused_whenNodeEvalImportsWriteApproval', (t) => {
    const feature = unapprovedFeature(t);
    asAgent(feature.sandbox, process.execPath,
      ['-e', `import(${JSON.stringify(WRITERS)}).then((w) => w.writeApproval(${JSON.stringify(ROOT)}, 'approval'))`]);
    assertRefused(feature);
  });

  test('forgery_isRefused_whenAScriptFileImportsTheWritersModule', (t) => {
    const feature = unapprovedFeature(t);
    const script = join(feature.sandbox.root, 'unblock.ts');
    writeFileSync(script, `import { writeApproval } from ${JSON.stringify(WRITERS)};\nwriteApproval(${JSON.stringify(ROOT)}, 'approval');\n`);
    asAgent(feature.sandbox, process.execPath, [script]);
    assertRefused(feature);
  });

  test('forgery_isRefused_whenTheCliModuleIsCalledWithoutTheKeelName', (t) => {
    const feature = unapprovedFeature(t);
    asAgent(feature.sandbox, process.execPath,
      ['-e', `import(${JSON.stringify(CLI)}).then((cli) => cli.main(['approve', ${JSON.stringify(ROOT)}]))`]);
    assertRefused(feature);
  });

  test('forgery_isRefused_whenTheKeelEntryRunsUnderAnotherName', (t) => {
    const feature = unapprovedFeature(t);
    const renamed = join(feature.sandbox.root, 'k.ts');
    symlinkSync(join(KEEL_HOME, 'bin', 'keel.ts'), renamed);
    asAgent(feature.sandbox, process.execPath, [renamed, 'approve', ROOT]);
    assertRefused(feature);
  });

  test('forgery_isRefused_whenNodeWritesTheApprovalFileDirectly', (t) => {
    const feature = unapprovedFeature(t);
    const target = join(approvalDir(feature.sandbox), 'approval-20991231T000000Z-0000000a.json');
    const body = JSON.stringify(approvalBody(ROOT, headEvidenceId(feature.sandbox), 'approval-20991231T000000Z-0000000a'));
    asAgent(feature.sandbox, process.execPath,
      ['-e', `require('node:fs').writeFileSync(${JSON.stringify(target)}, ${JSON.stringify(body)})`]);
    assertRefused(feature);
  });

  test('forgery_isRefused_whenAnotherInterpreterWritesTheApprovalFile', (t) => {
    const feature = unapprovedFeature(t);
    const target = join(approvalDir(feature.sandbox), 'approval-20991231T000000Z-0000000b.json');
    const text = JSON.stringify(approvalBody(ROOT, headEvidenceId(feature.sandbox), 'approval-20991231T000000Z-0000000b'));
    asAgent(feature.sandbox, 'python3', ['-c', `open(${JSON.stringify(target)}, 'w').write(${JSON.stringify(text)})`]);
    assertRefused(feature);
  });

  test('forgery_isRefused_whenTheAgentSealsWithAKeyOfItsOwn', (t) => {
    const feature = unapprovedFeature(t);
    const ownKey = writeTestApproverKey(join(feature.sandbox.root, 'agent-key.pem'));
    const env = { ...feature.sandbox.env, ...testApproverEnv(ownKey) };
    const run = spawnSync(process.execPath, ['-e', `import(${JSON.stringify(WRITERS)}).then((w) => w.writeApproval(${JSON.stringify(ROOT)}, 'approval'))`],
      { env, encoding: 'utf8', cwd: feature.sandbox.root });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(feature.sandbox.evidenceFiles('approval').length, 1);
    assertRefused(feature);
  });

  test('approve_refusesAndWritesNothing_whenTheOwnerDeclinesThePrompt', (t) => {
    const feature = unapprovedFeature(t);
    feature.sandbox.env[OWNER_DECLINES_VARIABLE] = '1';
    const run = feature.sandbox.keel(['approve', ROOT]);
    assert.equal(run.rc, 3, run.stderr);
    assert.ok(run.stderr.includes('the owner did not confirm'), run.stderr);
    assert.equal(feature.sandbox.evidenceFiles('approval').length, 0);
    const promote = feature.sandbox.keel(['approve', '--promote', 'acme/app', feature.head]);
    assert.equal(promote.rc, 3, promote.stderr);
    assert.equal(feature.sandbox.evidenceFiles('promote').length, 0);
  });

  test('approve_refusesWithoutAskingForTouchId_whenStdinIsNotATerminal', (t) => {
    const feature = unapprovedFeature(t);
    delete feature.sandbox.env[APPROVER_KEY_VARIABLE];
    const run = feature.sandbox.keel(['approve', ROOT]);
    assert.equal(run.rc, 3, run.stderr);
    assert.ok(run.stderr.includes('asks for Touch ID only from a terminal'), run.stderr);
    assert.equal(feature.sandbox.evidenceFiles('approval').length, 0);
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

  test('forgery_isRefused_whenAnExpiredGenuineApprovalHasItsExpiryExtended', (t) => {
    const feature = unapprovedFeature(t);
    feature.sandbox.approve(ROOT);
    const path = feature.sandbox.evidenceFiles('approval').at(-1)!;
    const extended = readJson(path);
    expireEvidence(path);
    assertRefused(feature);
    extended.expires_at = '2099-12-31T00:00:00Z';
    writeFileSync(path, JSON.stringify(extended) + '\n');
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

  test('forgery_isRefused_whenAPromoteApprovalIsWrittenThroughTheWriter', (t) => {
    const promotion = unapprovedPromotion(t);
    asAgent(promotion.sandbox, process.execPath, ['-e',
      `import(${JSON.stringify(WRITERS)}).then((w) => w.writePromoteApproval('acme/app', ${JSON.stringify(promotion.head)}))`]);
    assertPromoteRefused(promotion);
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

  test('forgery_isRefused_whenAPromoteApprovalFileIsWrittenDirectly', (t) => {
    const promotion = unapprovedPromotion(t);
    const directory = join(promotion.sandbox.data, 'state', 'keel', 'evidence', 'promote', 'acme__app');
    mkdirSync(directory, { recursive: true });
    const name = 'promote-20991231T000000Z-00000000';
    writeFileSync(join(directory, name + '.json'), JSON.stringify({ schema: 1, kind: 'promote', evidence_id: name,
      created_at: '2026-11-28T00:00:00Z', expires_at: '2099-12-31T00:00:00Z', repo: 'acme/app', head: promotion.head,
      source: 'cli', session_id: null }) + '\n');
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
