import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import { splitlines } from '../../hooks/lib/hookkit/text.ts';
import { AUTO_MERGE_REGISTRY, DEFAULT_RULES, LOGIC_WITH_TEST, PUSH_APPROVAL_REGISTRY, Sandbox, expireEvidence } from './helpers.ts';
import type { Repo, Run } from './helpers.ts';

const TEST_FILE = 'tests/test_a.py';
const HEAVY_FILE = 'src/core/billing/a.py';
const TWO_LINE_TEST = 'def test_a():\n    assert True\n';
const ONE_LINE_TEST = 'def test_a(): assert True\n';
const PUSH_FEATURE = 'git push origin feature';
const UNRELATED_RUN = 'rv-unrelated-0001';
const NEWEST_CREATED_AT = '2099-01-01T00:00:00Z';

function feature(sandbox: Sandbox, files: Record<string, string | Buffer> = LOGIC_WITH_TEST): Repo {
  const repo = sandbox.clone('acme', 'app');
  repo.branch('feature');
  repo.commit(files);
  return repo;
}

function assertDenied(run: Run, ruleId: string, text = ''): void {
  assert.equal(run.rc, 2, run.stderr + run.stdout);
  assert.ok(run.stderr.includes(`- [${ruleId}]`), run.stderr);
  assert.ok(run.stderr.includes(text), run.stderr);
  assert.ok((splitlines(run.stderr).at(-1) ?? '').includes('Run it yourself in your terminal: cd '), run.stderr);
}

function assertPassed(sandbox: Sandbox, run: Run, repoKey = 'acme/app'): any {
  assert.equal(run.rc, 0, run.stderr);
  const passes = sandbox.fires('risk', 'pass');
  assert.ok(passes.length > 0, JSON.stringify(sandbox.fires()));
  assert.equal(passes.at(-1).repo, repoKey);
  return passes.at(-1);
}

function snapshotTree(sandbox: Sandbox, repo: Repo): string {
  return sandbox.keel(['snapshot', repo.path]).json.tree;
}

function sandboxAndFeature(t: TestContext, registry?: string[], files?: Record<string, string | Buffer>): [Sandbox, Repo] {
  const sandbox = new Sandbox(t, registry);
  return [sandbox, feature(sandbox, files)];
}

function reviewUnrelatedBranch(sandbox: Sandbox, repo: Repo, path = 'src/other.py'): void {
  repo.git('checkout', '-q', '-b', 'other', 'origin/main');
  repo.commit({ [path]: "print('other')\n" }, 'other change');
  sandbox.review(repo, { runId: UNRELATED_RUN, session: 's2', agentId: 'ag2' });
  repo.git('checkout', '-q', 'feature');
  for (const path of sandbox.evidenceFiles('review')) {
    const evidence = JSON.parse(readFileSync(path, 'utf8'));
    if (evidence.root_run_id !== UNRELATED_RUN) continue;
    evidence.created_at = NEWEST_CREATED_AT;
    writeFileSync(path, JSON.stringify(evidence) + '\n');
  }
}

describe('PushScenarioTest', () => {
  test('push_passes_whenReviewTestsAndApprovalCoverTheChange', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    sandbox.fullBundle(repo);
    const line = assertPassed(sandbox, sandbox.push(repo, PUSH_FEATURE));
    assert.equal(line.risk, 'standard');
    assert.equal(line.root_run_id, 'rv-root-0001');
    assert.equal(line.head, repo.head());
    assert.equal(line.base, repo.git('merge-base', 'origin/main', 'HEAD').trim());
  });

  test('push_deniesAsWholeRepo_whenTheRemoteIsConfiguredAsAMirror', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    sandbox.fullBundle(repo);
    repo.git('config', 'remote.origin.mirror', 'true');
    assertDenied(sandbox.push(repo, 'git push origin'), 'F-irreversible', 'cannot be attributed to one branch');
  });

  test('barePush_deniesAsWholeRepo_whenThePushRemoteItResolvesIsAMirror', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    sandbox.fullBundle(repo);
    repo.git('remote', 'add', 'backup', repo.git('remote', 'get-url', 'origin').trim());
    repo.git('config', 'remote.pushDefault', 'backup');
    repo.git('config', 'remote.backup.mirror', 'true');
    assertDenied(sandbox.push(repo, 'git push'), 'F-irreversible', 'cannot be attributed to one branch');
  });

  test('push_failsClosed_whenTheMirrorSettingOfTheRemoteCannotBeRead', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    sandbox.fullBundle(repo);
    const url = repo.git('remote', 'get-url', 'origin').trim();
    repo.git('config', `remote.${url}.mirror`, 'maybe');
    assertDenied(sandbox.push(repo, `git push ${url} feature`), 'K1', `cannot read whether remote ${url} is a mirror`);
  });

  test('push_deniesK3_whenTestsEvidenceMissing', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    sandbox.review(repo);
    sandbox.approve('rv-root-0001');
    assertDenied(sandbox.push(repo, PUSH_FEATURE), 'K3', 'no tests evidence');
    assert.equal(sandbox.fires('K3', 'deny')[0].risk, 'standard');
    assert.equal(sandbox.fires('K3', 'deny')[0].base, repo.git('merge-base', 'origin/main', 'HEAD').trim());
  });

  test('push_passesWithoutApproval_whenReviewAndTestsCoverTheChange', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    sandbox.pushBundle(repo);
    const line = assertPassed(sandbox, sandbox.push(repo, PUSH_FEATURE));
    assert.equal(line.root_run_id, 'rv-root-0001');
  });

  test('push_deniesK1_whenApprovalMissingAndRegistryMakesPushesDeploy', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t, PUSH_APPROVAL_REGISTRY);
    sandbox.pushBundle(repo);
    assertDenied(sandbox.push(repo, PUSH_FEATURE), 'K1', 'no approval bound to chain head');
    assert.equal(sandbox.fires('risk', 'pass').length, 0);
    sandbox.approve('rv-root-0001');
    assertPassed(sandbox, sandbox.push(repo, PUSH_FEATURE));
  });

  test('push_passesWithoutApproval_whenTheRegistryMergesThisRepoOnReviewAndTests', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t, AUTO_MERGE_REGISTRY);
    sandbox.pushBundle(repo);
    const line = assertPassed(sandbox, sandbox.push(repo, PUSH_FEATURE));
    assert.equal(line.root_run_id, 'rv-root-0001');
  });

  test('push_deniesK3_whenTheRegistryMergesThisRepoButTestsEvidenceIsMissing', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t, AUTO_MERGE_REGISTRY);
    sandbox.review(repo);
    assertDenied(sandbox.push(repo, PUSH_FEATURE), 'K3', 'no tests evidence');
  });

  test('push_deniesK1_whenNoReviewExists', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    assertDenied(sandbox.push(repo, PUSH_FEATURE), 'K1', 'no review evidence for acme/app');
  });

  test('push_deniesK3_whenLogicChangesWithoutATestInTheRange', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t, undefined, { 'src/a.py': 'print(1)\n' });
    sandbox.pushBundle(repo);
    assertDenied(sandbox.push(repo, PUSH_FEATURE), 'K3', 'logic changed with no test in the same range: src/a.py');
    assert.equal(sandbox.fires('K3', 'deny')[0].risk, 'standard');
  });

  test('push_passesWithWaiver_whenReviewerStatesNoTestReason', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t, undefined, { 'src/a.py': 'print(1)\n' });
    sandbox.review(repo, { noTestReason: 'log line wording only' });
    sandbox.testsEvidence(repo);
    const line = assertPassed(sandbox, sandbox.push(repo, PUSH_FEATURE));
    assert.equal(line.detail, 'K3 waived: log line wording only');
  });

  test('push_deniesK3_whenOnlyAnEarlierLinkCarriesTheWaiver', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t, undefined, { 'src/a.py': 'print(1)\n' });
    const rootTree = snapshotTree(sandbox, repo);
    sandbox.review(repo, { noTestReason: 'log line wording only' });
    repo.commit({ 'src/a.py': 'print(2)\n' }, 'more logic');
    sandbox.review(repo, { runId: 'rv-delta-0002', rootRunId: 'rv-root-0001', since: rootTree });
    sandbox.testsEvidence(repo);
    assertDenied(sandbox.push(repo, PUSH_FEATURE), 'K3', 'logic changed with no test in the same range: src/a.py');
  });

  test('push_keepsBaseTier_whenATestLosesLines', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app', undefined, { 'README.md': 'seed\n', 'src/app.py': 'x\n', [TEST_FILE]: TWO_LINE_TEST });
    repo.branch('feature');
    repo.commit({ 'src/app.py': 'y\n', [TEST_FILE]: ONE_LINE_TEST });
    sandbox.pushBundle(repo);
    const line = assertPassed(sandbox, sandbox.push(repo, PUSH_FEATURE));
    assert.equal(line.risk, 'standard');
  });

  test('push_keepsBaseTier_whenATestOnlyGainsLines', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app', undefined, { 'README.md': 'seed\n', 'src/app.py': 'x\n', [TEST_FILE]: ONE_LINE_TEST });
    repo.branch('feature');
    repo.commit({ 'src/app.py': 'y\n', [TEST_FILE]: ONE_LINE_TEST + 'def test_b(): assert True\n' });
    sandbox.pushBundle(repo);
    const line = assertPassed(sandbox, sandbox.push(repo, PUSH_FEATURE));
    assert.equal(line.risk, 'standard');
  });

  test('push_passes_whenNeedsFixesRootIsFollowedByPassingDelta', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    const rootTree = snapshotTree(sandbox, repo);
    sandbox.review(repo, { verdict: 'NEEDS_FIXES' });
    repo.commit({ 'src/a.py': 'print(2)\n' }, 'fix');
    sandbox.review(repo, { runId: 'rv-delta-0002', rootRunId: 'rv-root-0001', since: rootTree, fixDelta: true });
    sandbox.testsEvidence(repo);
    sandbox.approve('rv-root-0001');
    assertPassed(sandbox, sandbox.push(repo, PUSH_FEATURE));
  });

  test('push_denies_whenChainHeadIsNeedsFixes', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    sandbox.review(repo, { verdict: 'NEEDS_FIXES' });
    sandbox.testsEvidence(repo);
    assertDenied(sandbox.push(repo, PUSH_FEATURE), 'K1', 'ends in NEEDS_FIXES');
  });

  test('push_denies_whenDeltaMovedHeadAfterApproval_andPassesAfterNewApproval', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t, PUSH_APPROVAL_REGISTRY);
    const rootTree = snapshotTree(sandbox, repo);
    sandbox.fullBundle(repo);
    repo.commit({ 'src/a.py': 'print(3)\n' }, 'more');
    sandbox.review(repo, { runId: 'rv-delta-0002', rootRunId: 'rv-root-0001', since: rootTree });
    sandbox.testsEvidence(repo);
    assertDenied(sandbox.push(repo, PUSH_FEATURE), 'K1', 'no approval bound to chain head');
    sandbox.approve('rv-root-0001');
    assertPassed(sandbox, sandbox.push(repo, PUSH_FEATURE));
  });

  test('push_passes_afterConflictFreeRebaseOntoAdvancedMain', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    sandbox.fullBundle(repo);
    const other = sandbox.clone('acme', 'app', 'other');
    other.commit({ 'docs/notes.md': 'colleague\n' }, 'upstream');
    other.git('push', '-q', 'origin', 'main');
    repo.git('fetch', '-q', 'origin');
    repo.git('rebase', '-q', 'origin/main');
    assertPassed(sandbox, sandbox.push(repo, PUSH_FEATURE));
  });

  test('push_denies_namingThePath_whenFileEditedAfterReview', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    sandbox.fullBundle(repo);
    repo.commit({ 'src/a.py': "print('edited')\n" }, 'edit after review');
    assertDenied(sandbox.push(repo, PUSH_FEATURE), 'K1', 'src/a.py (content or mode changed after review)');
  });

  test('push_denies_whenReviewBaseIsNarrowerThanMergeBase', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    repo.commit({ 'src/b.py': "print('second')\n" }, 'second commit');
    sandbox.review(repo, { reviewBase: repo.git('rev-parse', 'HEAD~1') });
    sandbox.testsEvidence(repo);
    sandbox.approve('rv-root-0001');
    assertDenied(sandbox.push(repo, PUSH_FEATURE), 'K1', 'not from the merge base');
  });

  test('push_denies_whenReviewedFileRevertedToOlderNonBaseValue', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t, undefined, { 'src/a.py': 'v1\n' });
    repo.commit({ 'src/a.py': 'v2\n' }, 'v2');
    sandbox.fullBundle(repo);
    repo.commit({ 'src/a.py': 'v1\n' }, 'back to v1');
    assertDenied(sandbox.push(repo, PUSH_FEATURE), 'K1', 'src/a.py (content or mode changed after review)');
  });

  test('push_passes_whenDeletionWasReviewed', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    repo.branch('feature');
    repo.commit({ 'README.md': null, 'tests/test_a.py': LOGIC_WITH_TEST['tests/test_a.py'] }, 'delete readme');
    sandbox.fullBundle(repo);
    assertPassed(sandbox, sandbox.push(repo, PUSH_FEATURE));
  });

  test('push_denies_whenDeletionWasNotReviewed', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    sandbox.fullBundle(repo);
    repo.commit({ 'README.md': null }, 'delete readme');
    assertDenied(sandbox.push(repo, PUSH_FEATURE), 'K1', 'README.md (not in any reviewed diff)');
  });

  test('push_denies_whenModeChangedAfterReview', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    sandbox.fullBundle(repo);
    repo.write('src/a.py', 'print(1)\n', true);
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'chmod +x');
    assertDenied(sandbox.push(repo, PUSH_FEATURE), 'K1', 'src/a.py (content or mode changed after review)');
  });

  test('push_classesABinaryLikeAnyPath_whenNoRuleNamesIt', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t, undefined, {
      'assets/logo.bin': Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from('binary'), Buffer.from([0])]), [TEST_FILE]: ONE_LINE_TEST,
    });
    sandbox.pushBundle(repo);
    const line = assertPassed(sandbox, sandbox.push(repo, PUSH_FEATURE));
    assert.deepEqual([line.risk, line.files, line.lines], ['standard', 2, 1]);
  });

  test('push_passesOnApprovalAlone_whenHeavyAndPushesDeploy', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t, PUSH_APPROVAL_REGISTRY, { [HEAVY_FILE]: 'x\n', [TEST_FILE]: ONE_LINE_TEST });
    sandbox.fullBundle(repo);
    const line = assertPassed(sandbox, sandbox.push(repo, PUSH_FEATURE));
    assert.equal(line.risk, 'heavy');
  });

  test('push_denies_whenFileRenamedAfterReview', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    sandbox.fullBundle(repo);
    repo.git('mv', 'src/a.py', 'src/renamed.py');
    repo.git('commit', '-q', '-m', 'rename');
    assertDenied(sandbox.push(repo, PUSH_FEATURE), 'K1', 'src/renamed.py (not in any reviewed diff)');
  });

  test('push_passes_afterMergingMain_whenUpstreamTouchedDisjointFile', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    sandbox.fullBundle(repo);
    const other = sandbox.clone('acme', 'app', 'other');
    other.commit({ 'docs/other.md': 'disjoint\n' }, 'upstream');
    other.git('push', '-q', 'origin', 'main');
    repo.git('fetch', '-q', 'origin');
    repo.git('merge', '-q', '--no-edit', 'origin/main');
    assertPassed(sandbox, sandbox.push(repo, PUSH_FEATURE));
  });

  test('push_denies_afterMergingMain_whenUpstreamTouchedTheSameFile', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app', undefined, { 'README.md': 'seed\n', 'src/app.py': 'l1\nl2\nl3\nl4\nl5\n' });
    repo.branch('feature');
    repo.commit({ 'src/app.py': 'L1\nl2\nl3\nl4\nl5\n', [TEST_FILE]: ONE_LINE_TEST }, 'top edit');
    sandbox.fullBundle(repo);
    const other = sandbox.clone('acme', 'app', 'other');
    other.commit({ 'src/app.py': 'l1\nl2\nl3\nl4\nL5\n' }, 'bottom edit');
    other.git('push', '-q', 'origin', 'main');
    repo.git('fetch', '-q', 'origin');
    repo.git('merge', '-q', '--no-edit', 'origin/main');
    assertDenied(sandbox.push(repo, PUSH_FEATURE), 'K1', 'src/app.py (content or mode changed after review)');
  });

  test('push_denies_whenApprovalBelongsToAnotherRoot', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t, PUSH_APPROVAL_REGISTRY);
    sandbox.fullBundle(repo, 'rv-root-0001');
    repo.commit({ 'src/a.py': "print('v2')\n" }, 'v2');
    sandbox.review(repo, { runId: 'rv-root-0002' });
    sandbox.testsEvidence(repo);
    const run = sandbox.push(repo, PUSH_FEATURE);
    assertDenied(run, 'K1', 'no approval bound to chain head');
    assert.ok(run.stderr.includes('rv-root-0002'), run.stderr);
  });

  test('push_passes_whenAHeavyChangeIsLarge', (t) => {
    const files: Record<string, string> = {};
    for (let index = 0; index < 11; index++) files[`src/core/billing/f${index}.py`] = 'x\n';
    files[TEST_FILE] = ONE_LINE_TEST;
    const [sandbox, repo] = sandboxAndFeature(t, undefined, files);
    sandbox.pushBundle(repo);
    const line = assertPassed(sandbox, sandbox.push(repo, PUSH_FEATURE));
    assert.deepEqual([line.risk, line.files], ['heavy', 12]);
  });

  test('push_denies_whenGateIsCodeAndEvidenceIsCorrupt', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    sandbox.fullBundle(repo);
    writeFileSync(join(dirname(sandbox.evidenceFiles('review')[0]!), 'review-broken.json'), '{not json');
    assertDenied(sandbox.push(repo, PUSH_FEATURE), 'K1', 'failing closed');
    assert.equal(sandbox.fires('K1', 'error')[0].repo, 'acme/app');
  });

  test('push_failsClosed_whenGateIsSmokeAndEvidenceIsCorrupt', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t, ['acme/app\tsmoke\tmain\t-\tnone']);
    const directory = join(sandbox.data, 'state', 'keel', 'evidence', 'smoke', 'acme__app');
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'smoke-broken.json'), '{not json');
    assertDenied(sandbox.push(repo, PUSH_FEATURE), 'K1', 'failing closed');
    assert.equal(sandbox.fires('K1', 'error').length, 1);
  });

  test('push_passes_whenRepoGateIsOff', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t, ['acme/app\toff\tmain\t-\tnone']);
    assertPassed(sandbox, sandbox.push(repo, PUSH_FEATURE));
  });

  test('push_passes_whenRepoIsUnlisted', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t, ['acme/other\tcode\tmain\tacme\trequired']);
    assertPassed(sandbox, sandbox.push(repo, PUSH_FEATURE));
  });

  test('push_passes_whenOutgoingChangeIsEmpty', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    const line = assertPassed(sandbox, sandbox.push(repo, 'git push origin main'));
    assert.equal('risk' in line, false);
  });

  test('push_deniesK3_whenRegistryHasNoTestsAndChangeIsStandard', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t, ['acme/app\tcode\tmain\tacme\tnone']);
    sandbox.review(repo);
    sandbox.approve('rv-root-0001');
    assertDenied(sandbox.push(repo, PUSH_FEATURE), 'K3', 'add test infrastructure first');
  });

  test('push_deniesK3_whenRegistryHasNoTestsAndChangeIsDocsOnly', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t, ['acme/app\tcode\tmain\tacme\tnone'], { 'docs/guide.md': 'docs\n' });
    sandbox.review(repo);
    sandbox.approve('rv-root-0001');
    assertDenied(sandbox.push(repo, PUSH_FEATURE), 'K3', 'add test infrastructure first: acme/app has tests=none and the change is standard');
  });

  test('push_deniesK3_whenADocsOnlyChangeHasNoTestInTheRange', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t, undefined, { 'docs/guide.md': 'docs\n', 'README.md': 'readme\n' });
    sandbox.pushBundle(repo);
    assertDenied(sandbox.push(repo, PUSH_FEATURE), 'K3', 'logic changed with no test in the same range: README.md, docs/guide.md');
    assert.equal(sandbox.fires('K3', 'deny')[0].risk, 'standard');
  });

  test('push_classesATestOnlyChangeAsStandard', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t, undefined, { 'tests/test_a.py': LOGIC_WITH_TEST['tests/test_a.py'] });
    sandbox.fullBundle(repo);
    assert.equal(assertPassed(sandbox, sandbox.push(repo, PUSH_FEATURE)).risk, 'standard');
  });

  test('push_failsClosed_whenARiskRuleStillNamesTheRetiredLightClass', (t) => {
    const sandbox = new Sandbox(t, undefined, [...DEFAULT_RULES, 'acme\tdocs/*\tlight']);
    const repo = feature(sandbox, { 'docs/guide.md': 'docs\n', 'tests/test_a.py': 'def test_a():\n    assert True\n' });
    sandbox.fullBundle(repo);
    assertDenied(sandbox.push(repo, PUSH_FEATURE), 'K1', 'risk-rules.tsv: unknown class "light"');
  });

  test('push_deniesRisk_whenEvenADocsChangeHasOnlySingleLensReview', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t, ['acme/app\tcode\tmain\tacme\tnone'], { 'docs/guide.md': 'docs\n' });
    sandbox.review(repo, { kind: 'single-lens' });
    assertDenied(sandbox.push(repo, PUSH_FEATURE), 'risk', 'every change needs a lens-review chain');
    assert.equal(sandbox.fires('risk', 'deny')[0].risk, 'standard');
  });

  test('push_passes_whenAnotherAgentPushes', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    sandbox.fullBundle(repo);
    assertPassed(sandbox, sandbox.push(repo, PUSH_FEATURE, { agentId: 'ag-main' }));
  });

  test('push_ignoresExpiredReview_whenTtlPassed', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    sandbox.fullBundle(repo);
    const path = sandbox.evidenceFiles('review')[0]!;
    expireEvidence(path);
    assertDenied(sandbox.push(repo, PUSH_FEATURE), 'K1', 'no review evidence');
  });

  test('push_deniesWithoutNamingAnUnrelatedChain_whenNoReviewSawTheChange', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    reviewUnrelatedBranch(sandbox, repo);
    sandbox.testsEvidence(repo);
    const run = sandbox.push(repo, PUSH_FEATURE);
    assertDenied(run, 'K1', 'run lens-review on this change');
    assert.ok(!run.stderr.includes(UNRELATED_RUN), run.stderr);
  });

  test('push_namesTheChainThatReviewedTheChange_overANewerUnrelatedChain', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    sandbox.fullBundle(repo);
    repo.commit({ 'src/a.py': "print('edited')\n" }, 'edit after review');
    reviewUnrelatedBranch(sandbox, repo);
    const run = sandbox.push(repo, PUSH_FEATURE);
    assertDenied(run, 'K1', 'chain rv-root-0001 does not cover: src/a.py (content or mode changed after review)');
    assert.ok(!run.stderr.includes(UNRELATED_RUN), run.stderr);
  });

  test('push_namesTheChainThatReviewedMoreOfTheChange_whenANewerChainSharesOnePath', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    sandbox.fullBundle(repo);
    repo.commit({ 'src/a.py': "print('edited')\n" }, 'edit after review');
    reviewUnrelatedBranch(sandbox, repo, 'src/a.py');
    const run = sandbox.push(repo, PUSH_FEATURE);
    assertDenied(run, 'K1', 'chain rv-root-0001 does not cover: src/a.py (content or mode changed after review)');
    assert.ok(!run.stderr.includes(UNRELATED_RUN), run.stderr);
  });
});

const NO_APPROVAL = 'no approval bound to chain head';
const FEATURE_ONTO_MAIN = 'git push origin feature:main';

function mergedIntoMain(repo: Repo, ...mergeOptions: string[]): void {
  repo.git('checkout', '-q', 'main');
  repo.git('merge', '-q', ...mergeOptions, '--no-edit', 'feature');
}

function assertNeedsApproval(sandbox: Sandbox, repo: Repo, command: string): void {
  assertDenied(sandbox.push(repo, command), 'K1', NO_APPROVAL);
  sandbox.approve('rv-root-0001');
  assertPassed(sandbox, sandbox.push(repo, command));
}

describe('IntegrationBasePushTest', () => {
  for (const command of [
    FEATURE_ONTO_MAIN, 'git push origin feature:refs/heads/main', 'git push origin feature:heads/main',
    'git push origin HEAD:main', 'git push origin +feature:main', 'git push origin feature:HEAD',
  ]) {
    test(`pushOntoTheIntegrationBase_needsAnApproval: ${command}`, (t) => {
      const [sandbox, repo] = sandboxAndFeature(t);
      sandbox.pushBundle(repo);
      assertNeedsApproval(sandbox, repo, command);
    });
  }

  for (const command of ['git push origin main', 'git push origin refs/heads/main', 'git push origin HEAD', 'git push origin @', 'git push']) {
    test(`pushOfMainAfterALocalMerge_needsAnApproval: ${command}`, (t) => {
      const [sandbox, repo] = sandboxAndFeature(t);
      sandbox.pushBundle(repo);
      mergedIntoMain(repo, '--ff-only');
      assertNeedsApproval(sandbox, repo, command);
    });
  }

  for (const mergeOption of ['--ff-only', '--no-ff']) {
    test(`pushOfMainAfterAnApprovedLocalMerge_passes: ${mergeOption}`, (t) => {
      const [sandbox, repo] = sandboxAndFeature(t);
      sandbox.fullBundle(repo);
      mergedIntoMain(repo, mergeOption);
      const line = assertPassed(sandbox, sandbox.push(repo, 'git push origin main'));
      assert.equal(line.head, repo.head());
    });
  }

  for (const command of ['git push', PUSH_FEATURE, 'git push origin HEAD']) {
    test(`push_needsAnApproval_whenPushDefaultUpstreamMapsTheBranchToMain: ${command}`, (t) => {
      const [sandbox, repo] = sandboxAndFeature(t);
      sandbox.pushBundle(repo);
      repo.git('branch', '-q', '--set-upstream-to=origin/main');
      repo.git('config', 'push.default', 'upstream');
      assertNeedsApproval(sandbox, repo, command);
    });
  }

  test('gitItself_sendsAColonLessNamedPushToTheUpstream_whenPushDefaultIsUpstream', (t) => {
    const [, repo] = sandboxAndFeature(t);
    repo.git('branch', '-q', '--set-upstream-to=origin/main');
    repo.git('config', 'push.default', 'upstream');
    repo.git('push', '-q', 'origin', 'feature');
    const remoteHeads = repo.git('ls-remote', '--heads', 'origin');
    assert.match(remoteHeads, new RegExp(`^${repo.head()}\\trefs/heads/main$`, 'm'), remoteHeads);
  });

  for (const pushDefault of [null, 'simple', 'current']) {
    test(`barePush_passesWithoutAnApproval_whenPushDefaultSendsTheBranchToItsOwnName: ${pushDefault ?? 'unset'}`, (t) => {
      const [sandbox, repo] = sandboxAndFeature(t);
      sandbox.pushBundle(repo);
      repo.git('branch', '-q', '--set-upstream-to=origin/main');
      if (pushDefault !== null) repo.git('config', 'push.default', pushDefault);
      assertPassed(sandbox, sandbox.push(repo, 'git push'));
    });
  }

  for (const command of ['git push origin HEAD', 'git push']) {
    test(`push_needsAnApproval_whenHeadIsDetached: ${command}`, (t) => {
      const [sandbox, repo] = sandboxAndFeature(t);
      sandbox.pushBundle(repo);
      repo.git('checkout', '-q', '--detach');
      assertNeedsApproval(sandbox, repo, command);
    });
  }

  test('push_needsAnApproval_whenTheDestinationIsARunTimeWord', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    sandbox.pushBundle(repo);
    assertNeedsApproval(sandbox, repo, 'git push origin "feature:$BRANCH"');
  });

  test('barePush_needsAnApproval_whenPushDefaultIsMatching', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    sandbox.pushBundle(repo);
    repo.git('config', 'push.default', 'matching');
    assertNeedsApproval(sandbox, repo, 'git push origin');
  });

  for (const command of [PUSH_FEATURE, 'git push']) {
    test(`pushWithoutADestination_needsAnApproval_whenTheRemoteMapsItsRefs: ${command}`, (t) => {
      const [sandbox, repo] = sandboxAndFeature(t);
      sandbox.pushBundle(repo);
      repo.git('config', 'remote.origin.push', 'refs/heads/feature:refs/heads/main');
      assertNeedsApproval(sandbox, repo, command);
    });
  }

  test('pushWithoutADestination_needsAnApproval_whenTheNamedRemoteMapsItsRefs', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    sandbox.pushBundle(repo);
    repo.git('remote', 'add', 'mirror', repo.git('remote', 'get-url', 'origin').trim());
    repo.git('config', 'remote.mirror.push', 'refs/heads/feature:refs/heads/main');
    assertNeedsApproval(sandbox, repo, 'git push mirror feature');
  });

  test('pushOfATagOntoMain_needsAnApproval', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    sandbox.pushBundle(repo);
    repo.git('tag', 'v1');
    assertNeedsApproval(sandbox, repo, 'git push origin v1:main');
  });

  test('pushOfAPatternRefspec_isDenied', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    sandbox.pushBundle(repo);
    assertDenied(sandbox.push(repo, "git push origin 'refs/heads/*:refs/heads/*'"), 'K1', 'refspec source refs/heads/* does not name a commit');
  });

  test('push_isDenied_whenAnEnvironmentConfigMayMapTheBranchToMain', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    sandbox.pushBundle(repo);
    repo.git('branch', '-q', '--set-upstream-to=origin/main');
    const command = `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=push.default GIT_CONFIG_VALUE_0=upstream ${PUSH_FEATURE}`;
    assertDenied(sandbox.push(repo, command), 'K1', '`GIT_CONFIG_COUNT=1` changes git config the gate reads from the clone');
  });

  test('pushOntoAnotherBranch_passesWithoutAnApproval', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t);
    sandbox.pushBundle(repo);
    assertPassed(sandbox, sandbox.push(repo, 'git push origin feature:release'));
    assertPassed(sandbox, sandbox.push(repo, 'git push origin HEAD'));
  });

  test('pushOntoTheIntegrationBase_passesWithoutAnApproval_whenTheRegistryMergesThisRepo', (t) => {
    const [sandbox, repo] = sandboxAndFeature(t, AUTO_MERGE_REGISTRY);
    sandbox.pushBundle(repo);
    assertPassed(sandbox, sandbox.push(repo, FEATURE_ONTO_MAIN));
  });
});

describe('PushAfterAnUnseenShellMoveTest', () => {
  function appAndUngatedLib(t: TestContext): [Sandbox, Repo, Repo] {
    const [sandbox, app] = sandboxAndFeature(t);
    const lib = sandbox.clone('acme', 'lib');
    lib.branch('feature');
    lib.commit({ 'src/b.py': "print('b')\n" });
    return [sandbox, app, lib];
  }

  test('push_denied_whenAnEarlierStepMayMoveTheShellIntoAGatedCloneUnseen', (t) => {
    const starts = ['eval "cd APP"; ', 'builtin cd APP; ', 'function g { cd APP; }; g; '];
    for (const start of starts) {
      const [sandbox, app, lib] = appAndUngatedLib(t);
      assertDenied(sandbox.push(lib, start.replaceAll('APP', app.path) + PUSH_FEATURE), 'K1', 'name the clone with `git -C <absolute path>`');
    }
  });

  test('push_passesOnlyAsADryRunOrWithNoGatedRepo_afterAnUnseenShellMove', (t) => {
    const [sandbox, app, lib] = appAndUngatedLib(t);
    const unseenMove = `eval "cd ${app.path}"; `;
    assertPassed(sandbox, sandbox.push(lib, unseenMove + 'git push --dry-run origin feature'), 'acme/lib');
    assertDenied(sandbox.push(lib, unseenMove + 'git push --tags origin'), 'K1', 'cannot follow');
    const ungated = new Sandbox(t, []);
    const plain = ungated.clone('acme', 'app');
    const other = ungated.clone('acme', 'lib');
    plain.branch('feature');
    plain.commit({ 'src/a.py': "print('a')\n" });
    assert.equal(ungated.push(other, `eval "cd ${plain.path}"; ${PUSH_FEATURE}`).rc, 0);
  });

  test('push_judgedInTheNamedClone_whenTheCallNamesItsDirectoryOrMovesThereForSure', (t) => {
    const [sandbox, app, lib] = appAndUngatedLib(t);
    sandbox.fullBundle(app);
    assertPassed(sandbox, sandbox.push(lib, `eval "cd ${app.path}"; git -C ${app.path} push origin feature`));
    assertPassed(sandbox, sandbox.push(lib, `cd ${app.path} && ${PUSH_FEATURE}`));
  });
});

describe('PushAfterAShellMoveInsideAGroupTest', () => {
  const GROUPED_MOVES = [
    '(cd LIB && ls); ', 'cd LIB & ', 'cd LIB | cat; ', '{ cd LIB; } & ', 'if cd LIB; then :; fi | cat; ', 'case x in x) cd LIB;; esac | cat; ',
  ];

  function appAndUngatedLib(t: TestContext): [Sandbox, Repo, Repo] {
    const [sandbox, app] = sandboxAndFeature(t);
    const lib = sandbox.clone('acme', 'lib');
    lib.branch('feature');
    lib.commit({ 'src/b.py': "print('b')\n" });
    return [sandbox, app, lib];
  }

  test('push_judgedInTheCallClone_whenTheOnlyCdRunsInASubshellBackgroundJobOrEarlyPipelineElement', (t) => {
    for (const start of GROUPED_MOVES) {
      const [sandbox, app, lib] = appAndUngatedLib(t);
      const call = start.replaceAll('LIB', lib.path) + PUSH_FEATURE;
      assertDenied(sandbox.push(app, call), 'K1', 'no review evidence for acme/app');
      sandbox.fullBundle(app);
      assertPassed(sandbox, sandbox.push(app, call));
    }
  });

  test('push_denied_afterAPosixFunctionDefinition_unlessItNamesItsClone', (t) => {
    const [sandbox, app, lib] = appAndUngatedLib(t);
    assertDenied(sandbox.push(app, `f() { cd ${lib.path}; }; f; ${PUSH_FEATURE}`), 'K1', 'name the clone with `git -C <absolute path>`');
    sandbox.fullBundle(app);
    assertPassed(sandbox, sandbox.push(app, `f() { cd ${lib.path}; }; f; git -C ${app.path} push origin feature`));
  });

  test('push_judgedWhereTheShellMoved_whenTheCdRunsInTheCurrentShell', (t) => {
    const [sandbox, app, lib] = appAndUngatedLib(t);
    for (const call of [`(cd APP && ${PUSH_FEATURE})`, `cd APP && ${PUSH_FEATURE} &`, `{ cd APP; }; ${PUSH_FEATURE}`, `cd APP; (ls); ${PUSH_FEATURE}`,
                        `true | cd APP; ${PUSH_FEATURE}`, `case x in x) cd APP ;& esac; ${PUSH_FEATURE}`]) {
      assertDenied(sandbox.push(lib, call.replaceAll('APP', app.path)), 'K1', 'no review evidence for acme/app');
    }
    assert.equal(sandbox.push(app, `cd ${lib.path} && ${PUSH_FEATURE}`).rc, 0);
  });
});
