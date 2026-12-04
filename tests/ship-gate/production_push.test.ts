import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import { pushReadiness } from '../../lib/evidence/readiness.ts';
import { gatedRepos, RegistryError } from '../../lib/evidence/registry.ts';
import { AUTO_MERGE_REGISTRY, LOGIC_WITH_TEST, PRODUCTION_REGISTRY, Sandbox } from './helpers.ts';
import type { Repo, Run } from './helpers.ts';

const DENIED = 2;
const PASSED = 0;

function feature(t: TestContext, registry: string[]): [Sandbox, Repo] {
  const sandbox = new Sandbox(t, registry);
  const repo = sandbox.clone('acme', 'app');
  repo.branch('feature');
  repo.commit(LOGIC_WITH_TEST);
  sandbox.fullBundle(repo);
  return [sandbox, repo];
}

function assertDeniedAsAProductionPush(run: Run, command: string): void {
  assert.equal(run.rc, DENIED, command + '\n' + run.stderr);
  assert.ok(run.stderr.includes('[F-irreversible]'), command + '\n' + run.stderr);
  assert.ok(run.stderr.includes('production is reached only by merging a pull request'), command + '\n' + run.stderr);
}

function assertDeniedAsAProductionDelete(run: Run, command: string): void {
  assert.equal(run.rc, DENIED, command + '\n' + run.stderr);
  assert.ok(run.stderr.includes('[F-irreversible]'), command + '\n' + run.stderr);
  assert.ok(run.stderr.includes('this push deletes production, and production is never deleted by a push; review and test evidence cannot lift this. '
    + 'Delete it on the hosting service yourself if that is really meant'), command + '\n' + run.stderr);
}

describe('ProductionPushTest', () => {
  test('push_isDenied_whenItNamesTheProductionBranch_evenWithReviewTestsApprovalAndAutoMerge', (t) => {
    const [sandbox, repo] = feature(t, PRODUCTION_REGISTRY);
    for (const command of [
      'git push origin feature:production',
      'git push origin HEAD:refs/heads/production',
      'git push origin feature:heads/production',
      'git push -u origin HEAD:production',
    ]) {
      assertDeniedAsAProductionPush(sandbox.push(repo, command), command);
    }
  });

  test('push_isDenied_whenItDeletesTheProductionBranch_inEverySpelling', (t) => {
    const [sandbox, repo] = feature(t, PRODUCTION_REGISTRY);
    for (const command of [
      'git push origin :production',
      'git push origin :refs/heads/production',
      'git push origin --delete production',
      'git push --delete origin production',
      'git push -d origin refs/heads/production',
      'git push origin feature :production',
      'git push --delet origin production',
      'git push -ud origin production',
      'git push origin :$TARGET',
    ]) {
      assertDeniedAsAProductionDelete(sandbox.push(repo, command), command);
    }
  });

  test('push_deletingAnotherBranch_passesAsBefore_whenTheRegistryNamesAProductionBranch', (t) => {
    const [sandbox, repo] = feature(t, PRODUCTION_REGISTRY);
    for (const command of ['git push origin :old-feature', 'git push origin --delete old-feature', 'git push origin --delete refs/tags/production', 'git push -n origin :production']) {
      const run = sandbox.push(repo, command);
      assert.equal(run.rc, PASSED, command + '\n' + run.stderr);
    }
  });

  test('push_deletingABranchNamedProduction_passesAsBefore_whenTheRegistryNamesNoProductionBranch', (t) => {
    const [sandbox, repo] = feature(t, AUTO_MERGE_REGISTRY);
    const run = sandbox.push(repo, 'git push origin --delete production');
    assert.equal(run.rc, PASSED, run.stderr);
  });

  test('push_deletingProduction_passes_whenTheGateIsOffForTheRepo', (t) => {
    const [sandbox, repo] = feature(t, ['acme/app\toff\tmain\t-\tnone\tfalse\tfalse\tproduction']);
    const run = sandbox.push(repo, 'git push origin :production');
    assert.equal(run.rc, PASSED, run.stderr);
  });

  test('push_isDenied_whenThePushMappingSendsTheBranchToProduction', (t) => {
    const [sandbox, repo] = feature(t, PRODUCTION_REGISTRY);
    repo.git('config', 'remote.origin.push', 'refs/heads/feature:refs/heads/production');
    assertDeniedAsAProductionPush(sandbox.push(repo, 'git push origin feature'), 'git push origin feature');
  });

  test('push_isDenied_whenTheUpstreamOfAColonlessPushIsProduction', (t) => {
    const [sandbox, repo] = feature(t, PRODUCTION_REGISTRY);
    repo.git('config', 'push.default', 'upstream');
    repo.git('config', 'branch.feature.remote', 'origin');
    repo.git('config', 'branch.feature.merge', 'refs/heads/production');
    assertDeniedAsAProductionPush(sandbox.push(repo, 'git push origin feature'), 'git push origin feature');
  });

  test('push_passes_forTheOrdinarySpellingsOfAFeaturePush', (t) => {
    const [sandbox, repo] = feature(t, PRODUCTION_REGISTRY);
    for (const command of ['git push origin feature', 'git push -u origin feature', 'git push origin HEAD', 'git push origin feature:feature']) {
      const run = sandbox.push(repo, command);
      assert.equal(run.rc, PASSED, command + '\n' + run.stderr);
    }
    repo.git('config', 'branch.feature.remote', 'origin');
    repo.git('config', 'branch.feature.merge', 'refs/heads/feature');
    const bare = sandbox.push(repo, 'git push');
    assert.equal(bare.rc, PASSED, bare.stderr);
  });

  test('push_ontoABranchNamedProduction_passesAsBefore_whenTheRegistryNamesNoProductionBranch', (t) => {
    const [sandbox, repo] = feature(t, AUTO_MERGE_REGISTRY);
    const run = sandbox.push(repo, 'git push origin feature:production');
    assert.equal(run.rc, PASSED, run.stderr);
  });

  test('push_withAPushMapping_isJudgedAsBefore_whenTheRegistryNamesNoProductionBranch', (t) => {
    const [sandbox, repo] = feature(t, AUTO_MERGE_REGISTRY);
    repo.git('config', 'remote.origin.push', 'refs/heads/feature:refs/heads/feature');
    const push = sandbox.push(repo, 'git push origin feature');
    assert.equal(push.rc, PASSED, push.stderr);
    const check = sandbox.keel(['evidence', 'check', '--repo', repo.path]);
    assert.equal(check.rc, PASSED, check.stdout);
  });

  test('stopReadiness_doesNotJudgeTheDestination_soAProductionMappingRaisesNoReminder', (t) => {
    const [sandbox, repo] = feature(t, PRODUCTION_REGISTRY);
    repo.git('config', 'remote.origin.push', 'refs/heads/feature:refs/heads/production');
    sandbox.patchProcessEnv(t);
    const readiness = pushReadiness(repo.path, 'skipped');
    assert.equal(readiness.ok, true, JSON.stringify(readiness.reasons));
    assert.equal(pushReadiness(repo.path).ok, false);
  });

  test('push_ontoProduction_passes_whenTheGateIsOffForTheRepo', (t) => {
    const [sandbox, repo] = feature(t, ['acme/app\toff\tmain\t-\tnone\tfalse\tfalse\tproduction']);
    const run = sandbox.push(repo, 'git push origin feature:production');
    assert.equal(run.rc, PASSED, run.stderr);
  });

  test('registry_readsTheProductionBranch_andAbsentOrDashMeansNone', (t) => {
    const sandbox = new Sandbox(t, [...PRODUCTION_REGISTRY, 'acme/other\tcode\tmain\t-\tnone', 'acme/third\tcode\tmain\t-\tnone\tfalse\tfalse\t-']);
    sandbox.patchProcessEnv(t);
    const repos = gatedRepos();
    assert.equal(repos.get('acme/app')?.production, 'production');
    assert.equal(repos.get('acme/other')?.production, '-');
    assert.equal(repos.get('acme/third')?.production, '-');
  });

  test('registry_refusesAProductionBranchThatIsTheIntegrationBase', (t) => {
    const sandbox = new Sandbox(t, ['acme/app\tcode\tmain\tacme\trequired\tfalse\tfalse\tmain']);
    sandbox.patchProcessEnv(t);
    assert.throws(() => gatedRepos(), (error: Error) => error instanceof RegistryError && error.message.includes('production must differ from integration_base'));
  });

  for (const [label, cell] of [
    ['a refs/heads/ ref', 'refs/heads/production'],
    ['a heads/ ref', 'heads/production'],
    ['a tag ref', 'refs/tags/production'],
    ['an empty cell', ''],
    ['a padded name', ' production'],
    ['a refspec', 'main:production'],
    ['a glob', 'prod*'],
    ['a one-character glob', 'prod?'],
    ['a character set', 'prod[12]'],
    ['an ancestor', 'production~1'],
    ['a parent', 'production^'],
    ['a backslash', 'prod\\uction'],
  ]) {
    test(`registry_refusesAProductionCellThatIsNotAPlainBranchName_${label}`, (t) => {
      const sandbox = new Sandbox(t, [`acme/app\tcode\tmain\tacme\trequired\tfalse\tfalse\t${cell}`]);
      sandbox.patchProcessEnv(t);
      assert.throws(() => gatedRepos(), (error: Error) => error instanceof RegistryError && error.message.includes('production must be - or a plain branch name'));
    });
  }
});
