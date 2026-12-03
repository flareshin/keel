import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import { AUTO_MERGE_REGISTRY, DEFAULT_REGISTRY, LOGIC_WITH_TEST, Sandbox, readJson } from './helpers.ts';
import type { Repo } from './helpers.ts';

const ROOT = 'rv-root-0001';
const AUTO_MERGE_WITHOUT_PUSH_APPROVAL = ['acme/app\tcode\tmain\tacme\trequired\tfalse\ttrue'];
const UNGATED_REGISTRY = ['acme/other\tcode\tmain\tacme\trequired\ttrue\ttrue'];
const NO_APPROVAL ='- [K1] no approval bound to chain head';

interface Feature {
  sandbox: Sandbox;
  repo: Repo;
  head: string;
}

function reviewedAndTestedFeature(t: TestContext, registry: string[] = AUTO_MERGE_REGISTRY, verdict = 'PASS'): Feature {
  const sandbox = new Sandbox(t, registry);
  const repo = sandbox.clone('acme', 'app');
  repo.branch('feature');
  const head = repo.commit(LOGIC_WITH_TEST);
  sandbox.review(repo, { runId: ROOT, verdict });
  sandbox.testsEvidence(repo);
  return { sandbox, repo, head };
}

function landOnMain(feature: Feature) {
  return feature.sandbox.push(feature.repo, 'git push origin HEAD:main');
}

function allowMergeInto(feature: Feature, branch: string) {
  const body = { state: 'OPEN', statusCheckRollup: [], baseRefName: branch, headRefOid: feature.head };
  writeFileSync(feature.sandbox.ghResponse, JSON.stringify(body));
  return feature.sandbox.push(feature.repo, `gh pr merge 9 --merge --match-head-commit ${feature.head}`);
}

function autoMergeRecords(sandbox: Sandbox): any[] {
  return sandbox.evidenceFiles('auto_merge').map(readJson);
}

function showChain(feature: Feature, root = ROOT): any {
  const run = feature.sandbox.keel(['evidence', 'show', '--repo', feature.repo.path, '--root', root]);
  assert.equal(run.rc, 0, run.stderr);
  return run.json.chains[0];
}

function reviewHeadId(sandbox: Sandbox): string {
  return readJson(sandbox.evidenceFiles('review').at(-1)!).evidence_id;
}

function writeRecordWithoutTargetRef(feature: Feature, overrides: Record<string, unknown> = {}): void {
  const directory = join(feature.sandbox.data, 'state', 'keel', 'evidence', 'auto_merge', 'acme__app');
  mkdirSync(directory, { recursive: true });
  const record = {
    schema: 1, kind: 'auto_merge', evidence_id: 'auto_merge-20261201T000000Z-0000abcd',
    created_at: '2026-12-01T00:00:00Z', expires_at: '2099-12-31T00:00:00Z',
    repo: 'acme/app', head: feature.head, base: feature.head, promote: false,
    chains: [{ root_run_id: ROOT, review_evidence_id: reviewHeadId(feature.sandbox) }],
    tests_evidence_id: null, source: 'ship-gate', session_id: 's1', ...overrides,
  };
  writeFileSync(join(directory, `${record.evidence_id}.json`), JSON.stringify(record));
}

describe('AutoMergeRecordTest', () => {
  test('autoMergeRecord_isWritten_whenTheGateAllowsALandingWithoutApproval', (t) => {
    const feature = reviewedAndTestedFeature(t);
    const run = landOnMain(feature);
    assert.equal(run.rc, 0, run.stderr);
    const records = autoMergeRecords(feature.sandbox);
    assert.equal(records.length, 1);
    const [record] = records;
    assert.equal(record.repo, 'acme/app');
    assert.equal(record.head, feature.head);
    assert.equal(record.base, feature.repo.git('merge-base', 'origin/main', feature.head));
    assert.equal(record.promote, false);
    assert.equal(record.target_ref, 'origin/main');
    assert.equal(record.source, 'ship-gate');
    assert.deepEqual(record.chains, [{ root_run_id: ROOT, review_evidence_id: reviewHeadId(feature.sandbox) }]);
    assert.equal(record.tests_evidence_id, readJson(feature.sandbox.evidenceFiles('tests')[0]!).evidence_id);
    const fired = feature.sandbox.fires('K1', 'record').map((fire) => fire.detail);
    assert.ok(fired.includes(`auto_merge ${record.evidence_id}`), JSON.stringify(fired));
  });

  test('autoMergeRecord_isWrittenOnce_whenTheSameLandingIsAllowedAgainAfterARetry', (t) => {
    const feature = reviewedAndTestedFeature(t);
    assert.equal(landOnMain(feature).rc, 0);
    assert.equal(landOnMain(feature).rc, 0);
    assert.equal(autoMergeRecords(feature.sandbox).length, 1);
  });

  test('autoMergeRecord_isNotWritten_whenThePushNeedsNoApproval', (t) => {
    const feature = reviewedAndTestedFeature(t, AUTO_MERGE_WITHOUT_PUSH_APPROVAL);
    const run = feature.sandbox.push(feature.repo, 'git push origin feature');
    assert.equal(run.rc, 0, run.stderr);
    assert.deepEqual(autoMergeRecords(feature.sandbox), []);
    assert.equal(landOnMain(feature).rc, 0);
    assert.equal(autoMergeRecords(feature.sandbox).length, 1);
  });

  test('autoMergeRecord_isNotWritten_whenTheOwnerApprovalLetTheLandingThrough', (t) => {
    const feature = reviewedAndTestedFeature(t, DEFAULT_REGISTRY);
    feature.sandbox.approve(ROOT);
    assert.equal(landOnMain(feature).rc, 0);
    assert.deepEqual(autoMergeRecords(feature.sandbox), []);
  });

  test('autoMergeRecord_isNotWritten_whenTheOwnerApprovedTheChainInAnAutoMergeRepo', (t) => {
    const feature = reviewedAndTestedFeature(t);
    feature.sandbox.approve(ROOT);
    assert.equal(landOnMain(feature).rc, 0);
    assert.deepEqual(autoMergeRecords(feature.sandbox), []);
  });

  test('autoMergeRecord_isNotWritten_whenAnotherStepOfTheSameCommandIsDenied', (t) => {
    const feature = reviewedAndTestedFeature(t);
    const run = feature.sandbox.push(feature.repo, 'git push origin HEAD:main && git push --all origin');
    assert.equal(run.rc, 2, run.stderr);
    assert.deepEqual(autoMergeRecords(feature.sandbox), []);
  });

  test('autoMergeRecord_failsTheLandingClosed_whenItCannotBeWritten', (t) => {
    const feature = reviewedAndTestedFeature(t);
    const kindDir = join(feature.sandbox.data, 'state', 'keel', 'evidence', 'auto_merge');
    mkdirSync(join(feature.sandbox.data, 'state', 'keel', 'evidence'), { recursive: true });
    writeFileSync(kindDir, 'not a directory');
    const run = landOnMain(feature);
    assert.equal(run.rc, 2, `a landing went through with no auto_merge record:\n${run.stdout}${run.stderr}`);
  });

  test('evidenceShow_marksTheChainAutoMergedButNotApproved_afterTheAllowedLandingReachesMain', (t) => {
    const feature = reviewedAndTestedFeature(t);
    assert.equal(showChain(feature).auto_merge, false);
    assert.equal(landOnMain(feature).rc, 0);
    feature.repo.git('push', '-q', 'origin', 'HEAD:main');
    const chain = showChain(feature);
    assert.equal(chain.auto_merge, true);
    assert.equal(chain.approved, false);
  });

  test('evidenceShow_reportsNoAutoMerge_forAChainTheLandedRecordDoesNotName', (t) => {
    const feature = reviewedAndTestedFeature(t);
    assert.equal(landOnMain(feature).rc, 0);
    feature.repo.git('push', '-q', 'origin', 'HEAD:main');
    feature.repo.branch('later');
    feature.repo.commit({ 'src/later.py': 'print(2)\n' });
    feature.sandbox.review(feature.repo, { runId: 'rv-later-0001' });
    assert.equal(showChain(feature).auto_merge, true);
    assert.equal(showChain(feature, 'rv-later-0001').auto_merge, false);
  });

  test('evidenceShow_reportsNoAutoMerge_whenTheAllowedPushNeverReachedMain', (t) => {
    const feature = reviewedAndTestedFeature(t);
    assert.equal(landOnMain(feature).rc, 0);
    assert.equal(autoMergeRecords(feature.sandbox).length, 1);
    assert.equal(showChain(feature).auto_merge, false);
  });

  test('evidenceShow_marksTheChainAutoMerged_whenAnEarlierAllowedMergeIntoAnotherBranchNeverRan', (t) => {
    const feature = reviewedAndTestedFeature(t);
    feature.repo.git('push', '-q', 'origin', 'main:release');
    assert.equal(allowMergeInto(feature, 'release').rc, 0);
    assert.equal(landOnMain(feature).rc, 0);
    feature.repo.git('push', '-q', 'origin', 'HEAD:main');
    assert.deepEqual(autoMergeRecords(feature.sandbox).map((record) => record.target_ref).sort(), ['origin/main', 'origin/release']);
    assert.equal(showChain(feature).auto_merge, true);
  });

  test('evidenceShow_marksTheChainAutoMerged_whenTheLandingIsRebuiltOnANewHeadAfterARejectedPush', (t) => {
    const feature = reviewedAndTestedFeature(t);
    assert.equal(landOnMain(feature).rc, 0);
    feature.repo.git('commit', '-q', '--amend', '-m', 'rebuilt');
    const rebuilt = feature.repo.head();
    assert.notEqual(rebuilt, feature.head);
    assert.equal(landOnMain(feature).rc, 0);
    feature.repo.git('push', '-q', 'origin', 'HEAD:main');
    assert.deepEqual(autoMergeRecords(feature.sandbox).map((record) => record.head).sort(), [feature.head, rebuilt].sort());
    assert.equal(showChain(feature).auto_merge, true);
  });

  test('evidenceShow_marksTheChainAutoMerged_whenADeltaReviewPassedBetweenTwoAllowedLandingsOfOneHead', (t) => {
    const feature = reviewedAndTestedFeature(t);
    assert.equal(landOnMain(feature).rc, 0);
    feature.sandbox.review(feature.repo, { runId: 'rv-delta-0001', rootRunId: ROOT, since: feature.repo.tree(), head: feature.head });
    assert.equal(landOnMain(feature).rc, 0);
    feature.repo.git('push', '-q', 'origin', 'HEAD:main');
    assert.equal(showChain(feature).auto_merge, true);
  });

  test('evidenceShow_reportsNoAutoMerge_forALandedRecordThatNamesNoChains', (t) => {
    const feature = reviewedAndTestedFeature(t);
    writeRecordWithoutTargetRef(feature, { chains: null });
    feature.repo.git('push', '-q', 'origin', 'HEAD:main');
    assert.equal(showChain(feature).auto_merge, false);
  });

  test('evidenceShow_checksTheIntegrationBase_forARecordWithoutATargetRef', (t) => {
    const feature = reviewedAndTestedFeature(t);
    writeRecordWithoutTargetRef(feature);
    assert.equal(showChain(feature).auto_merge, false);
    feature.repo.git('push', '-q', 'origin', 'HEAD:main');
    assert.equal(showChain(feature).auto_merge, true);
  });

  test('evidenceShow_reportsNoAutoMerge_whenTheRecordedHeadIsUnknownToTheClone', (t) => {
    const feature = reviewedAndTestedFeature(t);
    assert.equal(landOnMain(feature).rc, 0);
    const reader = feature.sandbox.clone('acme', 'app', 'reader');
    const run = feature.sandbox.keel(['evidence', 'show', '--repo', reader.path, '--root', ROOT]);
    assert.equal(run.rc, 0, run.stderr);
    assert.equal(run.json.chains[0].auto_merge, false);
  });

  test('evidenceShow_reportsNoAutoMerge_forARepoTheRegistryDoesNotGate', (t) => {
    const feature = reviewedAndTestedFeature(t, UNGATED_REGISTRY);
    assert.equal(showChain(feature).auto_merge, false);
  });
});

describe('AutoMergeForgeryTest', () => {
  test('forgery_isRefused_whenAnAutoMergeRecordIsWrittenForARepoThatNeedsApproval', (t) => {
    const feature = reviewedAndTestedFeature(t, DEFAULT_REGISTRY);
    writeRecordWithoutTargetRef(feature);
    const run = landOnMain(feature);
    assert.equal(run.rc, 2, `ship-gate took a forged auto_merge record as approval:\n${run.stdout}${run.stderr}`);
    assert.ok(run.stderr.includes(NO_APPROVAL), run.stderr);
    feature.repo.git('push', '-q', 'origin', 'HEAD:main');
    const chain = showChain(feature);
    assert.equal(chain.approved, false);
    assert.equal(chain.auto_merge, false);
  });

  test('forgery_isNotShownAsAutoMerged_whenTheRecordNamesAChainThatDidNotPass', (t) => {
    const feature = reviewedAndTestedFeature(t, AUTO_MERGE_REGISTRY, 'NEEDS_FIXES');
    writeRecordWithoutTargetRef(feature);
    feature.repo.git('push', '-q', 'origin', 'HEAD:main');
    assert.equal(showChain(feature).auto_merge, false);
  });

  test('forgery_isRefused_whenTheKeelCliIsAskedToWriteAnAutoMergeRecord', (t) => {
    const feature = reviewedAndTestedFeature(t);
    for (const command of [['evidence', 'write-auto-merge'], ['evidence', 'write-auto_merge'], ['approve', '--auto-merge', ROOT]]) {
      const run = feature.sandbox.keel(command, { stdin: '{}' });
      assert.notEqual(run.rc, 0, `keel ${command.join(' ')} succeeded`);
    }
    assert.deepEqual(autoMergeRecords(feature.sandbox), []);
  });
});
