import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import { AUTO_MERGE_REGISTRY, LOGIC_WITH_TEST, PRODUCTION_REGISTRY, Sandbox } from './helpers.ts';
import type { Repo, Run } from './helpers.ts';

const DENIED = 2;
const PASSED = 0;
const DEVELOP_BASE_REGISTRY = ['acme/app\tcode\tdevelop\tacme\trequired\ttrue\ttrue'];
const GATE_OFF_REGISTRY = ['acme/app\toff\tmain\t-\tnone\tfalse\tfalse'];

function feature(t: TestContext, registry: string[]): [Sandbox, Repo] {
  const sandbox = new Sandbox(t, registry);
  const repo = sandbox.clone('acme', 'app');
  repo.branch('feature');
  repo.commit(LOGIC_WITH_TEST);
  sandbox.fullBundle(repo);
  return [sandbox, repo];
}

function assertDeniedAsABaseDelete(run: Run, command: string, base: string): void {
  assert.equal(run.rc, DENIED, command + '\n' + run.stderr);
  assert.ok(run.stderr.includes('[F-irreversible]'), command + '\n' + run.stderr);
  assert.ok(run.stderr.includes(`this push deletes ${base}, the integration base, which is never deleted by a push; review and test evidence cannot lift this. `
    + 'Delete it on the hosting service yourself if that is really meant'), command + '\n' + run.stderr);
}

function assertPassed(run: Run, command: string): void {
  assert.equal(run.rc, PASSED, command + '\n' + run.stderr);
}

describe('BaseDeleteTest', () => {
  test('push_isDenied_whenItDeletesTheIntegrationBase_inEverySpelling', (t) => {
    const [sandbox, repo] = feature(t, AUTO_MERGE_REGISTRY);
    for (const command of [
      'git push origin :main',
      'git push origin :refs/heads/main',
      'git push origin --delete main',
      'git push --delete origin main',
      'git push -d origin refs/heads/main',
      'git push --delet origin main',
      'git push -ud origin main',
      'git push origin feature :main',
      'git push origin :$TARGET',
    ]) {
      assertDeniedAsABaseDelete(sandbox.push(repo, command), command, 'main');
    }
  });

  test('push_isDenied_whenItDeletesTheIntegrationBase_andTheRegistryAlsoNamesAProductionBranch', (t) => {
    const [sandbox, repo] = feature(t, PRODUCTION_REGISTRY);
    assertDeniedAsABaseDelete(sandbox.push(repo, 'git push origin :main'), 'git push origin :main', 'main');
  });

  test('push_deletingAnotherRef_passesAsBefore', (t) => {
    const [sandbox, repo] = feature(t, AUTO_MERGE_REGISTRY);
    for (const command of ['git push origin :old-feature', 'git push origin --delete refs/tags/main', 'git push origin :refs/tags/$TAG', 'git push -n origin :main']) {
      assertPassed(sandbox.push(repo, command), command);
    }
  });

  test('push_readsTheIntegrationBaseFromTheRow', (t) => {
    const [sandbox, repo] = feature(t, DEVELOP_BASE_REGISTRY);
    assertDeniedAsABaseDelete(sandbox.push(repo, 'git push origin :develop'), 'git push origin :develop', 'develop');
    assertPassed(sandbox.push(repo, 'git push origin :main'), 'git push origin :main');
  });

  test('push_deletingTheIntegrationBase_passes_whenTheGateIsOffForTheRepo', (t) => {
    const [sandbox, repo] = feature(t, GATE_OFF_REGISTRY);
    assertPassed(sandbox.push(repo, 'git push origin :main'), 'git push origin :main');
  });
});
