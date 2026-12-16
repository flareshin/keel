import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import { pushedCommit } from '../../lib/evidence/push_destination.ts';
import { pushReadiness } from '../../lib/evidence/readiness.ts';
import { DEFAULT_REGISTRY, LOGIC_WITH_TEST, PRODUCTION_REGISTRY, PUSH_APPROVAL_REGISTRY, Sandbox } from './helpers.ts';
import type { Repo } from './helpers.ts';

const BASE_REF = 'refs/heads/main';
const OTHER_REF = 'refs/heads/topic';
const PRODUCTION_REF = 'refs/heads/production';

function feature(t: TestContext, registry: string[] = DEFAULT_REGISTRY): [Sandbox, Repo] {
  const sandbox = new Sandbox(t, registry);
  const repo = sandbox.clone('acme', 'app');
  repo.branch('feature');
  repo.commit(LOGIC_WITH_TEST);
  sandbox.patchProcessEnv(t);
  return [sandbox, repo];
}

function readinessOf(repo: Repo, approval: 'as-the-push' | 'skipped', remoteRef: string) {
  return pushReadiness(repo.path, approval, pushedCommit(repo.head(), remoteRef));
}

describe('PushedCommitReadinessTest', () => {
  test('pushReadiness_asksForApproval_whenThePushLandsOnTheBase', (t) => {
    const [sandbox, repo] = feature(t);
    sandbox.pushBundle(repo);
    const readiness = readinessOf(repo, 'as-the-push', BASE_REF);
    assert.equal(readiness.ok, false);
    assert.ok(readiness.reasons.some((reason) => reason.rule_id === 'K1' && reason.text.includes('no approval bound')), JSON.stringify(readiness.reasons));
  });

  test('pushReadiness_asksForNoApproval_whenThePushLandsOnAnotherBranch', (t) => {
    const [sandbox, repo] = feature(t);
    sandbox.pushBundle(repo);
    assert.equal(readinessOf(repo, 'as-the-push', OTHER_REF).ok, true);
  });

  test('pushReadiness_asksForApproval_whenTheRegistryRequiresItForEveryPush', (t) => {
    const [sandbox, repo] = feature(t, PUSH_APPROVAL_REGISTRY);
    sandbox.pushBundle(repo);
    assert.equal(readinessOf(repo, 'as-the-push', OTHER_REF).ok, false);
  });

  test('pushReadiness_leavesOutTheApprovalCheck_whenApprovalIsSkipped', (t) => {
    const [sandbox, repo] = feature(t);
    sandbox.pushBundle(repo);
    assert.equal(readinessOf(repo, 'skipped', BASE_REF).ok, true);
  });

  test('pushReadiness_refusesAPushOntoProduction_butNotOntoTheBase', (t) => {
    const [sandbox, repo] = feature(t, PRODUCTION_REGISTRY);
    sandbox.fullBundle(repo);
    const onProduction = readinessOf(repo, 'as-the-push', PRODUCTION_REF);
    assert.equal(onProduction.ok, false);
    assert.ok(onProduction.reasons.some((reason) => reason.rule_id === 'F-irreversible'), JSON.stringify(onProduction.reasons));
    assert.equal(readinessOf(repo, 'as-the-push', BASE_REF).ok, true);
  });

  test('pushReadiness_judgesNoProduction_whenTheRegistryNamesNoneAndAPushMappingHidesTheDestination', (t) => {
    const [sandbox, repo] = feature(t);
    sandbox.fullBundle(repo);
    repo.git('config', 'remote.origin.push', 'refs/heads/feature:refs/heads/feature');
    assert.equal(pushReadiness(repo.path).ok, true);
  });

  test('pushReadiness_leavesOutTheProductionCheck_whenApprovalIsSkipped', (t) => {
    const [sandbox, repo] = feature(t, PRODUCTION_REGISTRY);
    sandbox.pushBundle(repo);
    assert.equal(readinessOf(repo, 'skipped', PRODUCTION_REF).ok, true);
  });
});
