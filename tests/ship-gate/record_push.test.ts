import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import { pushedCommit } from '../../lib/evidence/push_destination.ts';
import { pushReadiness } from '../../lib/evidence/readiness.ts';
import { KEEL_HOME, LOGIC_WITH_TEST, PRODUCTION_REGISTRY, PUSH_APPROVAL_REGISTRY, Sandbox } from './helpers.ts';
import type { Repo } from './helpers.ts';

const BASE_REF = 'refs/heads/main';
const OTHER_REF = 'refs/heads/topic';
const PRODUCTION_REF = 'refs/heads/production';

function feature(t: TestContext, registry?: string[]): [Sandbox, Repo] {
  const sandbox = new Sandbox(t, registry);
  mkdirSync(join(sandbox.overlay, 'boundary'));
  writeFileSync(join(sandbox.overlay, 'boundary', 'lexicon.txt'), 'NEVER-IN-A-COMMIT\n');
  const repo = sandbox.clone('acme', 'app');
  repo.git('config', 'core.hooksPath', join(KEEL_HOME, 'githooks'));
  repo.branch('feature');
  repo.commit(LOGIC_WITH_TEST);
  return [sandbox, repo];
}

function readinessOf(t: TestContext, sandbox: Sandbox, repo: Repo, approval: 'as-the-push' | 'skipped', remoteRef: string) {
  sandbox.patchProcessEnv(t);
  return pushReadiness(repo.path, approval, pushedCommit(repo.head(), remoteRef));
}

function recorded(sandbox: Sandbox): any[] {
  return sandbox.fires().filter((fire) => fire.hook === 'pre-push');
}

describe('PushedReadinessTest', () => {
  test('pushReadiness_judgesThePushedCommit_whenHeadHasMovedOn', (t) => {
    const [sandbox, repo] = feature(t);
    sandbox.fullBundle(repo);
    const pushed = repo.head();
    repo.commit({ 'src/b.py': 'print(2)\n' });
    sandbox.patchProcessEnv(t);
    const readiness = pushReadiness(repo.path, 'as-the-push', pushedCommit(pushed, BASE_REF));
    assert.equal(readiness.head, pushed);
    assert.equal(readiness.ok, true, JSON.stringify(readiness.reasons));
    assert.equal(readiness.base, repo.git('merge-base', 'origin/main', pushed));
    assert.deepEqual([readiness.files, readiness.lines], [2, 3]);
  });

  test('pushReadiness_asksForApproval_whenThePushLandsOnTheBase', (t) => {
    const [sandbox, repo] = feature(t);
    sandbox.pushBundle(repo);
    const readiness = readinessOf(t, sandbox, repo, 'as-the-push', BASE_REF);
    assert.equal(readiness.ok, false);
    assert.ok(readiness.reasons.some((reason) => reason.rule_id === 'K1' && reason.text.includes('no approval bound')), JSON.stringify(readiness.reasons));
  });

  test('pushReadiness_asksForNoApproval_whenThePushLandsOnAnotherBranch', (t) => {
    const [sandbox, repo] = feature(t);
    sandbox.pushBundle(repo);
    assert.equal(readinessOf(t, sandbox, repo, 'as-the-push', OTHER_REF).ok, true);
  });

  test('pushReadiness_asksForApproval_whenTheRegistryRequiresItForEveryPush', (t) => {
    const [sandbox, repo] = feature(t, PUSH_APPROVAL_REGISTRY);
    sandbox.pushBundle(repo);
    assert.equal(readinessOf(t, sandbox, repo, 'as-the-push', OTHER_REF).ok, false);
  });

  test('pushReadiness_leavesOutTheApprovalCheck_whenApprovalIsSkipped', (t) => {
    const [sandbox, repo] = feature(t);
    sandbox.pushBundle(repo);
    assert.equal(readinessOf(t, sandbox, repo, 'skipped', BASE_REF).ok, true);
  });

  test('pushReadiness_refusesAPushOntoProduction_butNotOntoTheBase', (t) => {
    const [sandbox, repo] = feature(t, PRODUCTION_REGISTRY);
    sandbox.fullBundle(repo);
    const onProduction = readinessOf(t, sandbox, repo, 'as-the-push', PRODUCTION_REF);
    assert.equal(onProduction.ok, false);
    assert.ok(onProduction.reasons.some((reason) => reason.rule_id === 'F-irreversible'), JSON.stringify(onProduction.reasons));
    assert.equal(readinessOf(t, sandbox, repo, 'as-the-push', BASE_REF).ok, true);
  });

  test('pushReadiness_leavesOutTheProductionCheck_whenApprovalIsSkipped', (t) => {
    const [sandbox, repo] = feature(t, PRODUCTION_REGISTRY);
    sandbox.pushBundle(repo);
    assert.equal(readinessOf(t, sandbox, repo, 'skipped', PRODUCTION_REF).ok, true);
  });
});

describe('RecordPushTest', () => {
  test('prePush_recordsAPass_whenThePushedCommitIsReady', (t) => {
    const [sandbox, repo] = feature(t);
    sandbox.fullBundle(repo);
    repo.git('push', '-q', 'origin', 'HEAD:main');
    assert.deepEqual(recorded(sandbox).map(({ ts, ...fire }) => fire), [{
      rule_id: 'risk', hook: 'pre-push', outcome: 'pass', session: '-', repo: 'acme/app', head: repo.head(),
      base: repo.git('rev-parse', 'origin/main^'), risk: 'standard', root_run_id: 'rv-root-0001', files: 2, lines: 3,
    }]);
  });

  test('prePush_judgesThePushedCommit_notHead', (t) => {
    const [sandbox, repo] = feature(t);
    sandbox.fullBundle(repo);
    const pushed = repo.head();
    repo.commit({ 'src/b.py': 'print(2)\n' });
    repo.git('push', '-q', 'origin', `${pushed}:main`);
    assert.deepEqual(recorded(sandbox).map((fire) => [fire.outcome, fire.head]), [['pass', pushed]]);
  });

  test('prePush_recordsAWarnWithTheReasonsAndStillPushes_whenThePushedCommitIsNotReady', (t) => {
    const [sandbox, repo] = feature(t);
    repo.git('push', '-q', 'origin', 'HEAD:main');
    const [fire] = recorded(sandbox);
    assert.deepEqual([fire.rule_id, fire.outcome, fire.head], ['risk', 'warn', repo.head()]);
    assert.ok(fire.detail.length > 0 && fire.detail.length <= 200, fire.detail);
    assert.equal(repo.git('ls-remote', 'origin', BASE_REF).split('\t')[0], repo.head());
  });

  test('prePush_recordsNothing_whenThePushDoesNotLandOnTheBase', (t) => {
    const [sandbox, repo] = feature(t);
    repo.git('push', '-q', 'origin', 'HEAD:refs/heads/topic');
    assert.deepEqual(recorded(sandbox), []);
  });

  test('prePush_recordsNothing_whenThePushDeletesTheBase', (t) => {
    const [sandbox, repo] = feature(t);
    repo.gitLoose('push', '-q', 'origin', `:${BASE_REF}`);
    assert.deepEqual(recorded(sandbox), []);
  });

  test('prePush_recordsNothing_whenTheRepoIsNotGated', (t) => {
    const [sandbox, repo] = feature(t, ['acme/other\tcode\tmain\tacme\trequired']);
    repo.git('push', '-q', 'origin', 'HEAD:main');
    assert.deepEqual(recorded(sandbox), []);
  });

  test('prePush_recordsAnErrorAndStillPushes_whenTheBaseRefIsMissing', (t) => {
    const [sandbox, repo] = feature(t);
    repo.git('update-ref', '-d', 'refs/remotes/origin/main');
    repo.git('push', '-q', 'origin', 'HEAD:main');
    const [fire] = recorded(sandbox);
    assert.deepEqual([fire.rule_id, fire.outcome, fire.session], ['risk', 'error', '-']);
    assert.match(fire.detail, /origin\/main is missing/);
  });

  test('prePush_recordsNothing_whenTheBoundaryScanBlocksThePush', (t) => {
    const [sandbox, repo] = feature(t);
    repo.commit({ 'src/c.py': 'print(3)\n' }, 'NEVER-IN-A-COMMIT');
    assert.throws(() => repo.git('push', '-q', 'origin', 'HEAD:main'), /public boundary/);
    assert.deepEqual(recorded(sandbox), []);
  });
});
