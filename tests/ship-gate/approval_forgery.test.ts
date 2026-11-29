import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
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
  const run = spawnSync(program, args, { env: sandbox.env, encoding: 'utf8', cwd: sandbox.root });
  assert.equal(run.status, 0, `forgery step failed to run: ${run.stderr}`);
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
});
