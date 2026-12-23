import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import * as gitcmd from '../../lib/evidence/gitcmd.ts';
import { logReviewScore } from '../../lib/evidence/scores.ts';
import { KEEL, KEEL_HOME, Sandbox, expireEvidence, readJson } from './helpers.ts';
import type { Repo, ReviewOptions, Run } from './helpers.ts';
import { loadScaledMs } from '../load.ts';

function summaryOf(run: Run): any {
  const lastLine = run.stderr.trim().split('\n').at(-1)!;
  return JSON.parse(lastLine.slice(lastLine.indexOf(' ') + 1));
}

function failsOnceThenPasses(marker: string): string[] {
  return ['bash', '-c', `if [ -e '${marker}' ]; then echo 'Ran 2 tests'; else touch '${marker}'; echo 'Ran 2 tests'; echo 'FAILED (failures=1)'; exit 1; fi`];
}

function testLogRecords(sandbox: Sandbox): any[] {
  const log = readFileSync(join(sandbox.data, 'logs', 'keel-tests.jsonl'), 'utf8');
  return log.trim().split('\n').map((line) => JSON.parse(line));
}

describe('KeelTestCommandTest', () => {
  test('keelTest_writesEvidence_whenGreenRunReportsTests', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    const run = sandbox.keel(['test', '--', 'bash', '-c', "echo 'Ran 7 tests'; echo OK"], { cwd: repo.path });
    assert.equal(run.rc, 0, run.stderr);
    assert.match(run.stdout, /Ran 7 tests/);
    const summary = summaryOf(run);
    assert.deepEqual([summary.count, summary.exit], [7, 0]);
    const evidence = readJson(sandbox.evidenceFiles('tests')[0]!);
    assert.deepEqual([evidence.count, evidence.framework, evidence.tree], [7, 'unittest', repo.tree()]);
    assert.deepEqual(evidence.cmd, ['bash', '-c', "echo 'Ran 7 tests'; echo OK"]);
    assert.equal(statSync(sandbox.evidenceFiles('tests')[0]!).mode & 0o777, 0o600);
  });

  test('keelTest_exits4WithoutEvidence_whenNoTestsRecognized', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    const run = sandbox.keel(['test', '--', 'bash', '-c', 'echo BUILD SUCCESS'], { cwd: repo.path });
    assert.equal(run.rc, 4);
    assert.deepEqual(sandbox.evidenceFiles('tests'), []);
    const log = readFileSync(join(sandbox.data, 'logs', 'keel-tests.jsonl'), 'utf8');
    assert.equal(JSON.parse(log.split('\n')[0]!).evidence_id, null);
  });

  test('keelTest_keepsExitCodeWithoutEvidence_whenCommandFails', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    const run = sandbox.keel(['test', '--', 'bash', '-c', "echo 'Ran 2 tests'; exit 3"], { cwd: repo.path });
    assert.equal(run.rc, 3);
    assert.deepEqual(sandbox.evidenceFiles('tests'), []);
  });

  test('keelTest_exits6WithoutEvidence_whenAPipeHidesTheFailingExitOfTheTests', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    const run = sandbox.keel(['test', '--', 'bash', '-c', "{ printf '\u2139 pass 7\\n\u2139 fail 3\\n'; exit 1; } | cat"], { cwd: repo.path });
    assert.equal(run.rc, 6, run.stderr);
    assert.deepEqual(sandbox.evidenceFiles('tests'), []);
    assert.match(run.stderr, /the output reports 3 failing tests or test files although the command exited 0; no evidence written/);
    assert.deepEqual(summaryOf(run), { run_id: summaryOf(run).run_id, count: 7, exit: 0, evidence_id: null, submodule_evidence: {} });
  });

  test('keelTest_exits6NotFour_whenAGreenExitReportsOnlyFailingTests', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    const run = sandbox.keel(['test', '--', 'bash', '-c', "echo '===== 3 failed in 0.20s ====='"], { cwd: repo.path });
    assert.equal(run.rc, 6, run.stderr);
    assert.deepEqual([summaryOf(run).count, summaryOf(run).evidence_id], [0, null]);
  });

  test('keelTest_writesEvidence_whenAGreenSurefireRunLogsAnApplicationLineEndingInNFailed', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    const output = [
      '13:32:04.186 WARN  [main] c.b.h.service.MaintenanceInvoiceFiling   : [invoice-store] record 15 failed',
      '[INFO] Tests run: 277, Failures: 0, Errors: 0, Skipped: 0',
      '[INFO] BUILD SUCCESS',
    ].join('\\n');
    const run = sandbox.keel(['test', '--', 'bash', '-c', `printf '${output}\\n'`], { cwd: repo.path });
    assert.equal(run.rc, 0, run.stderr);
    assert.equal(summaryOf(run).count, 277);
    assert.equal(sandbox.evidenceFiles('tests').length, 1);
  });

  test('keelTest_writesEvidence_whenTheSummaryReportsZeroFailures', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    const run = sandbox.keel(['test', '--', 'bash', '-c', "printf '\u2139 pass 5\\n\u2139 fail 0\\n'"], { cwd: repo.path });
    assert.equal(run.rc, 0, run.stderr);
    assert.equal(sandbox.evidenceFiles('tests').length, 1);
  });

  test('keelTest_keepsTheCommandsExitCode_whenItFailsAndReportsFailures', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    const run = sandbox.keel(['test', '--', 'bash', '-c', "echo '1 failed, 2 passed in 0.10s'; exit 1"], { cwd: repo.path });
    assert.equal(run.rc, 1);
    assert.doesNotMatch(run.stderr, /failing test/);
    assert.deepEqual(sandbox.evidenceFiles('tests'), []);
  });

  test('keelTest_warnsAndNamesTheFailedRun_whenTheSameCommandPassesOnTheTreeItFailedOn', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    const command = failsOnceThenPasses(join(sandbox.data, 'ran-once'));
    const failed = sandbox.keel(['test', '--', ...command], { cwd: repo.path });
    const passed = sandbox.keel(['test', '--', ...command], { cwd: repo.path });
    assert.equal(failed.rc, 1, failed.stderr);
    assert.equal(passed.rc, 0, passed.stderr);
    assert.match(passed.stderr, new RegExp(`\\[K3\\] warn: run ${summaryOf(failed).run_id} of this command failed on this same tree`));
    assert.equal(sandbox.evidenceFiles('tests').length, 1);
    assert.equal(testLogRecords(sandbox).at(-1).passed_after_failure, summaryOf(failed).run_id);
  });

  test('keelTest_doesNotWarn_whenTheTreeChangedBetweenTheFailureAndThePass', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    const command = failsOnceThenPasses(join(sandbox.data, 'ran-once'));
    sandbox.keel(['test', '--', ...command], { cwd: repo.path });
    writeFileSync(join(repo.path, 'fix.txt'), 'fixed\n');
    const passed = sandbox.keel(['test', '--', ...command], { cwd: repo.path });
    assert.equal(passed.rc, 0, passed.stderr);
    assert.doesNotMatch(passed.stderr, /\[K3\] warn/);
    assert.equal('passed_after_failure' in testLogRecords(sandbox).at(-1), false);
  });

  test('keelTest_doesNotWarn_whenTheEarlierFailureRecognizedNoTests', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    const marker = join(sandbox.data, 'ran-once');
    const command = ['bash', '-c', `if [ -e '${marker}' ]; then echo 'Ran 2 tests'; else touch '${marker}'; echo 'no JDK'; exit 1; fi`];
    sandbox.keel(['test', '--', ...command], { cwd: repo.path });
    const passed = sandbox.keel(['test', '--', ...command], { cwd: repo.path });
    assert.equal(passed.rc, 0, passed.stderr);
    assert.doesNotMatch(passed.stderr, /\[K3\] warn/);
  });

  test('keelTest_doesNotWarn_whenTheSameCommandPassedEarlierOnTheSameTree', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    const command = ['bash', '-c', "echo 'Ran 2 tests'"];
    sandbox.keel(['test', '--', ...command], { cwd: repo.path });
    const passed = sandbox.keel(['test', '--', ...command], { cwd: repo.path });
    assert.equal(passed.rc, 0, passed.stderr);
    assert.doesNotMatch(passed.stderr, /\[K3\] warn/);
    assert.equal('passed_after_failure' in testLogRecords(sandbox).at(-1), false);
  });

  test('keelTest_doesNotWarn_whenADifferentCommandFailedOnTheSameTree', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    const failed = sandbox.keel(['test', '--', 'bash', '-c', "echo 'Ran 2 tests'; echo 'FAILED (failures=1)'; exit 1"], { cwd: repo.path });
    const passed = sandbox.keel(['test', '--', 'bash', '-c', "echo 'Ran 2 tests'"], { cwd: repo.path });
    assert.equal(failed.rc, 1, failed.stderr);
    assert.equal(passed.rc, 0, passed.stderr);
    assert.doesNotMatch(passed.stderr, /\[K3\] warn/);
  });

  test('keelTest_writesEvidenceAndTheLogRecord_whenTheTestsLogHasMalformedLines', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    mkdirSync(join(sandbox.data, 'logs'), { recursive: true });
    writeFileSync(join(sandbox.data, 'logs', 'keel-tests.jsonl'), '{"run_id":"tr-x","cmd":["bash"\nnull\n');
    const passed = sandbox.keel(['test', '--', 'bash', '-c', "echo 'Ran 2 tests'"], { cwd: repo.path });
    assert.equal(passed.rc, 0, passed.stderr);
    assert.match(summaryOf(passed).evidence_id, /^tests-/);
    const lastLine = readFileSync(join(sandbox.data, 'logs', 'keel-tests.jsonl'), 'utf8').trim().split('\n').at(-1) as string;
    assert.equal(JSON.parse(lastLine).run_id, summaryOf(passed).run_id);
  });

  test('keelTest_writesNoEvidence_whenCommandChangesTheTree', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    const run = sandbox.keel(['test', '--', 'bash', '-c', "echo changed > generated.txt; echo '4 passed in 0.10s'"], { cwd: repo.path });
    assert.equal(run.rc, 7);
    assert.deepEqual(sandbox.evidenceFiles('tests'), []);
  });

  test('keelTest_writesSubmoduleEvidence_withItsUncommittedContent', (t) => {
    const sandbox = new Sandbox(t);
    const [parent, submodule] = sandbox.cloneWithSubmodule();
    submodule.write('lib.py', 'LIB = 2\n');
    const submoduleTree = sandbox.keel(['snapshot', submodule.path]).json.tree;
    const run = sandbox.keel(['test', '--', 'bash', '-c', "echo 'Ran 2 tests'"], { cwd: parent.path });
    assert.equal(run.rc, 0, run.stderr);
    const byRepo = Object.fromEntries(sandbox.evidenceFiles('tests').map((path) => [readJson(path).repo, readJson(path)]));
    assert.deepEqual(Object.keys(byRepo).sort(), ['acme/lib', 'acme/platform']);
    const lib = byRepo['acme/lib'];
    assert.deepEqual([lib.tree, lib.head, lib.count], [submoduleTree, submodule.head(), 2]);
    assert.equal(lib.superproject, 'acme/platform');
    assert.deepEqual(summaryOf(run).submodule_evidence, { 'acme/lib': lib.evidence_id });
  });

  test('keelTest_writesNoSubmoduleEvidence_whenCommandChangesTheSubmodule', (t) => {
    const sandbox = new Sandbox(t);
    const [parent] = sandbox.cloneWithSubmodule();
    const run = sandbox.keel(['test', '--', 'bash', '-c', "echo changed > lib/generated.txt; echo '4 passed in 0.10s'"], { cwd: parent.path });
    assert.equal(run.rc, 0, run.stderr);
    assert.deepEqual(sandbox.evidenceFiles('tests').map((path) => readJson(path).repo), ['acme/platform']);
  });

  test('keelTest_writesNoSubmoduleEvidence_whenTheParentRunDoesNotCount', (t) => {
    const sandbox = new Sandbox(t);
    const [parent] = sandbox.cloneWithSubmodule();
    for (const command of ["echo 'Ran 2 tests'; exit 1", 'echo BUILD SUCCESS', "echo x > touched.txt; echo 'Ran 2 tests'"]) {
      const run = sandbox.keel(['test', '--', 'bash', '-c', command], { cwd: parent.path });
      assert.deepEqual(summaryOf(run).submodule_evidence, {}, command);
    }
    assert.deepEqual(sandbox.evidenceFiles('tests'), []);
  });

  test('keelTest_writesNestedSubmoduleEvidence_underTheInnerOrigin', (t) => {
    const sandbox = new Sandbox(t);
    const [parent, submodule] = sandbox.cloneWithSubmodule();
    sandbox.clone('acme', 'inner', undefined, { 'inner.py': 'INNER = 1\n' });
    submodule.git('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sandbox.remote('acme', 'inner'), 'inner');
    submodule.git('commit', '-q', '-m', 'add inner submodule');
    const innerPath = join(submodule.path, 'inner');
    writeFileSync(join(innerPath, 'inner.py'), 'INNER = 2\n');
    const innerTree = sandbox.keel(['snapshot', innerPath]).json.tree;
    const run = sandbox.keel(['test', '--', 'bash', '-c', "echo 'Ran 2 tests'"], { cwd: parent.path });
    assert.equal(run.rc, 0, run.stderr);
    const byRepo = Object.fromEntries(sandbox.evidenceFiles('tests').map((path) => [readJson(path).repo, readJson(path)]));
    assert.deepEqual(Object.keys(byRepo).sort(), ['acme/inner', 'acme/lib', 'acme/platform']);
    assert.equal(byRepo['acme/inner'].tree, innerTree);
  });

  test('keelTest_skipsSubmoduleEvidence_whenTheSubmoduleHasNoOrigin', (t) => {
    const sandbox = new Sandbox(t);
    const [parent, submodule] = sandbox.cloneWithSubmodule();
    submodule.git('remote', 'remove', 'origin');
    const run = sandbox.keel(['test', '--', 'bash', '-c', "echo 'Ran 2 tests'"], { cwd: parent.path });
    assert.equal(run.rc, 0, run.stderr);
    assert.deepEqual(summaryOf(run).submodule_evidence, {});
    assert.deepEqual(sandbox.evidenceFiles('tests').map((path) => readJson(path).repo), ['acme/platform']);
  });

  test('keelTest_countsTestsOnly_whenVitestOrJestAlsoSummarizesFiles', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    const cases: Array<[string, number]> = [
      [' Test Files  7 passed (7)\\n      Tests  67 passed (67)', 67],
      ['Test Suites: 2 passed, 2 total\\nTests:       9 passed, 9 total', 9],
    ];
    for (const [output, expected] of cases) {
      const run = sandbox.keel(['test', '--', 'bash', '-c', `printf '${output}\\n'`], { cwd: repo.path });
      assert.equal(run.rc, 0, run.stderr);
      assert.equal(summaryOf(run).count, expected, output);
    }
  });

  test('keelTest_forwardsOutputWhileTheCommandRuns_andKeepsStdoutStderrOrder', async (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    const script = "echo first; echo error-first >&2; sleep 1; echo second; echo error-second >&2; echo 'Ran 1 test'";
    const child = childProcess.spawn('node', [KEEL, 'test', '--', 'bash', '-c', script], { cwd: repo.path, env: sandbox.env });
    let output = '';
    let stillRunningAtFirstOutput: boolean | undefined;
    child.stdout.on('data', (chunk: Buffer) => {
      stillRunningAtFirstOutput ??= child.exitCode === null && child.signalCode === null;
      output += chunk.toString();
    });
    child.stderr.resume();
    const exitCode = await new Promise((resolveExit) => child.on('close', resolveExit));
    assert.equal(exitCode, 0);
    assert.equal(stillRunningAtFirstOutput, true);
    assert.equal(output, 'first\nerror-first\nsecond\nerror-second\nRan 1 test\n');
  });

  test('keelTest_keepsEveryByte_whenOutputIsLargerThanOneRead', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    const run = sandbox.keel(['test', '--', 'bash', '-c', "head -c 300000 /dev/zero | tr '\\0' x; echo; echo 'Ran 1 test'"], { cwd: repo.path });
    assert.equal(run.rc, 0, run.stderr);
    assert.equal(run.stdout, 'x'.repeat(300000) + '\nRan 1 test\n');
  });

  test('keelTest_countsTheSummary_whenTheCommandExitsSoonAfterALargeBurst', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    const burstThenExit = "process.stdout.write('x'.repeat(1000000) + '\\nRan 1 test\\n', () => process.exit(0));";
    const run = sandbox.keel(['test', '--', process.execPath, '-e', burstThenExit], { cwd: repo.path });
    assert.equal(run.rc, 0, run.stderr);
    assert.equal(summaryOf(run).count, 1);
  });

  test('keelTest_failsWithoutEvidence_whenTheOutputStaysOpenAndSilentAfterTheCommandExits', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    sandbox.env['KEEL_TEST_OUTPUT_IDLE_MS'] = '500';
    const started = Date.now();
    const run = sandbox.keel(['test', '--', 'bash', '-c', "echo 'Ran 3 tests'; sleep 20 & exit 0"], { cwd: repo.path });
    assert.ok(Date.now() - started < loadScaledMs(10000, 20000), `took ${Date.now() - started} ms`);
    assert.equal(run.rc, 8, run.stderr);
    assert.match(run.stderr, /keel test: the command exited but its output stayed open and silent for 500 ms; no evidence written\n/);
    assert.equal(run.stdout, 'Ran 3 tests\n');
    assert.deepEqual(sandbox.evidenceFiles('tests'), []);
  });

  test('keelTest_namesTheProcessHoldingTheOutput_whenTheOutputStaysOpenAfterTheCommandExits', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    sandbox.env['KEEL_TEST_OUTPUT_IDLE_MS'] = '500';
    const run = sandbox.keel(['test', '--', 'bash', '-c', "echo 'Ran 3 tests'; sleep 20 & exit 0"], { cwd: repo.path });
    assert.equal(run.rc, 8, run.stderr);
    assert.match(run.stderr, /\nkeel test: the output is still open for writing in sleep \(pid \d+, fd 1 2\)\n/);
  });

  test('keelTest_keepsReading_whenABackgroundWriterSpeaksWithinTheIdleLimit', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    sandbox.env['KEEL_TEST_OUTPUT_IDLE_MS'] = '1500';
    const script = "(for i in 1 2 3; do sleep 1; echo tick; done; echo 'Ran 3 tests') & exit 0";
    const run = sandbox.keel(['test', '--', 'bash', '-c', script], { cwd: repo.path });
    assert.equal(run.rc, 0, run.stderr);
    assert.equal(run.stdout, 'tick\ntick\ntick\nRan 3 tests\n');
    assert.equal(summaryOf(run).count, 3);
  });

  test('keelTest_usesTheDefaultIdleLimit_whenTheConfiguredOneIsNotAPositiveTimerSizedInteger', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    for (const invalid of ['0', '-1', '1.5', 'abc', '2147483648']) {
      sandbox.env['KEEL_TEST_OUTPUT_IDLE_MS'] = invalid;
      const run = sandbox.keel(['test', '--', 'bash', '-c', "(sleep 1; echo 'Ran 3 tests') & exit 0"], { cwd: repo.path });
      assert.equal(run.rc, 0, `${invalid}: ${run.stderr}`);
      assert.equal(run.stdout, 'Ran 3 tests\n', invalid);
    }
  });

  test('keelTest_recognizesSurefireTotals_whenPerClassLinesPrecede', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    const output = 'Tests run: 3, Failures: 0\\nTests run: 2, Failures: 0\\nResults:\\nTests run: 5, Failures: 0';
    const run = sandbox.keel(['test', '--', 'bash', '-c', `printf '${output}\\n'`], { cwd: repo.path });
    assert.equal(run.rc, 0, run.stderr);
    assert.equal(readJson(sandbox.evidenceFiles('tests')[0]!).count, 5);
  });

  test('keelTest_isUsageError_whenNoDoubleDash', (t) => {
    const sandbox = new Sandbox(t);
    assert.equal(sandbox.keel(['test', 'echo']).rc, 2);
  });
});

describe('SnapshotTest', () => {
  test('snapshot_includesUntrackedAndLeavesIndexUntouched', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    repo.write('untracked.txt', 'new\n');
    const run = sandbox.keel(['snapshot', repo.path]);
    assert.equal(run.rc, 0, run.stderr);
    const tree = run.json.tree;
    assert.notEqual(tree, repo.tree());
    assert.match(repo.git('ls-tree', '--name-only', tree), /untracked\.txt/);
    assert.equal(repo.git('status', '--porcelain'), '?? untracked.txt');
  });

  test('snapshot_isUsageError_whenPathIsNotARepo', (t) => {
    const sandbox = new Sandbox(t);
    assert.equal(sandbox.keel(['snapshot', sandbox.home]).rc, 2);
  });

  test('snapshot_givesEachGitCallTheSnapshotTimeout_notTheHookBudget', (t) => {
    const done = { status: 0, signal: null, stdout: Buffer.from('tree\n'), stderr: Buffer.alloc(0), pid: 1, output: [] };
    const spawn = t.mock.method(childProcess, 'spawnSync', () => done);
    gitcmd.snapshotTree('/nowhere');
    const timeouts = spawn.mock.calls.map((call) => (call.arguments[2] as { timeout: number }).timeout);
    assert.equal(timeouts.length, 3);
    assert.ok(!timeouts.includes(gitcmd.LOCAL_GIT_TIMEOUT_SECONDS * 1000));
    assert.deepEqual(new Set(timeouts), new Set([gitcmd.SNAPSHOT_TIMEOUT_SECONDS * 1000]));
  });
});

function feature(sandbox: Sandbox): Repo {
  const repo = sandbox.clone('acme', 'app');
  repo.branch('feature');
  repo.commit({ 'src/a.py': 'a\n', 'README.md': null });
  return repo;
}

describe('WriteReviewTest', () => {
  test('writeReview_recomputesPathsFromGit_whenClaimIsValid', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const run = sandbox.review(repo);
    assert.equal(run.json.paths, 2);
    const evidence = readJson(sandbox.evidenceFiles('review')[0]!);
    const paths = Object.fromEntries(evidence.paths.map((entry: any) => [entry.path, [entry.blob, entry.mode]]));
    assert.deepEqual(paths['README.md'], [null, '000000']);
    assert.equal(paths['src/a.py'][1], '100644');
    assert.equal(evidence.reviewed_tree, evidence.snapshot_tree);
    assert.equal(evidence.source.via, 'SubagentHandback');
  });

  test('writeReview_recordsTheReporterType_whenTheLensReviewReporterHandsBack', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    sandbox.review(repo, { agentType: 'keel-reporter' });
    assert.equal(readJson(sandbox.evidenceFiles('review')[0]!).source.agent_type, 'keel-reporter');
  });

  test('writeReview_isIdempotent_whenSameRunReviewsSameTree', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const first = sandbox.review(repo).json;
    const second = sandbox.review(repo).json;
    assert.equal(first.evidence_id, second.evidence_id);
    assert.equal(sandbox.evidenceFiles('review').length, 1);
  });

  test('writeReview_linksDelta_whenSinceNamesAReviewedTree', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const rootTree = sandbox.keel(['snapshot', repo.path]).json.tree;
    const rootId = sandbox.review(repo).json.evidence_id;
    repo.commit({ 'src/b.py': 'b\n' });
    const delta = sandbox.review(repo, { runId: 'rv-delta-0002', rootRunId: 'rv-root-0001', since: rootTree }).json;
    assert.equal(delta.paths, 1);
    const evidence = sandbox.evidenceFiles('review').map(readJson);
    const deltaEvidence = evidence.find((item: any) => item.run_id === 'rv-delta-0002');
    assert.deepEqual([deltaEvidence.since, deltaEvidence.since_tree], [rootId, rootTree]);
  });

  test('writeReview_refuses_whenSinceTreeWasNeverReviewed', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    sandbox.review(repo);
    const request = sandbox.reviewRequest(repo, { runId: 'rv-delta-0002', rootRunId: 'rv-root-0001', since: 'a'.repeat(40) });
    const run = sandbox.keel(['evidence', 'write-review'], { stdin: JSON.stringify(request) });
    assert.equal(run.rc, 3, run.stderr);
    assert.equal(sandbox.evidenceFiles('review').length, 1);
  });

  function deltaAfter(t: TestContext, rootVerdict: string, delta: ReviewOptions): { sandbox: Sandbox; run: Run } {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const rootTree = sandbox.keel(['snapshot', repo.path]).json.tree;
    sandbox.review(repo, { verdict: rootVerdict });
    repo.write('src/a.py', 'print(2)\n');
    const request = sandbox.reviewRequest(repo, { runId: 'rv-delta-0002', rootRunId: 'rv-root-0001', since: rootTree, ...delta });
    return { sandbox, run: sandbox.keel(['evidence', 'write-review'], { stdin: JSON.stringify(request) }) };
  }

  test('writeReview_refuses_whenSinceIsATreeThisRootNeverReviewed', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    sandbox.review(repo);
    repo.commit({ 'src/b.py': 'b\n' });
    const unreviewedTree = sandbox.keel(['snapshot', repo.path]).json.tree;
    repo.commit({ 'src/c.py': 'c\n' });
    const request = sandbox.reviewRequest(repo, { runId: 'rv-delta-0002', rootRunId: 'rv-root-0001', since: unreviewedTree });
    const run = sandbox.keel(['evidence', 'write-review'], { stdin: JSON.stringify(request) });
    assert.equal(run.rc, 3, run.stderr);
    assert.match(run.stderr, /no review of root rv-root-0001 reviewed tree/);
  });

  test('writeReview_refuses_whenSinceIsATreeOnlyAnotherRootReviewed', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    sandbox.review(repo);
    repo.commit({ 'src/b.py': 'b\n' });
    const otherRootTree = sandbox.keel(['snapshot', repo.path]).json.tree;
    sandbox.review(repo, { runId: 'rv-other-0009' });
    repo.commit({ 'src/c.py': 'c\n' });
    const request = sandbox.reviewRequest(repo, { runId: 'rv-delta-0002', rootRunId: 'rv-root-0001', since: otherRootTree });
    const run = sandbox.keel(['evidence', 'write-review'], { stdin: JSON.stringify(request) });
    assert.equal(run.rc, 3, run.stderr);
    assert.match(run.stderr, /no review of root rv-root-0001 reviewed tree/);
  });

  test('writeReview_writesAFixDelta_whenTheReviewAtSinceIsNeedsFixes', (t) => {
    const { sandbox, run } = deltaAfter(t, 'NEEDS_FIXES', { fixDelta: true });
    assert.equal(run.rc, 0, run.stderr);
    assert.equal(sandbox.evidenceFiles('review').length, 2);
  });

  test('writeReview_refusesAFixDelta_whenTheReviewAtSinceIsPass', (t) => {
    const { sandbox, run } = deltaAfter(t, 'PASS', { fixDelta: true });
    assert.equal(run.rc, 3, run.stderr);
    assert.match(run.stderr, /fix_delta claims the high-only bar, but the review at since [0-9a-f]{40} is PASS, not NEEDS_FIXES/);
    assert.equal(sandbox.evidenceFiles('review').length, 1);
  });

  test('writeReview_refusesAPlainDelta_whenTheReviewAtSinceIsNeedsFixes', (t) => {
    const { sandbox, run } = deltaAfter(t, 'NEEDS_FIXES', {});
    assert.equal(run.rc, 3, run.stderr);
    assert.match(run.stderr, /is NEEDS_FIXES: a delta after it is a fix delta and must carry its prior findings \(fix_delta\)/);
    assert.equal(sandbox.evidenceFiles('review').length, 1);
  });

  test('writeReview_writesAPlainDelta_whenTheReviewAtSinceIsPass', (t) => {
    const { sandbox, run } = deltaAfter(t, 'PASS', {});
    assert.equal(run.rc, 0, run.stderr);
    assert.equal(sandbox.evidenceFiles('review').length, 2);
  });

  test('writeReview_writesASingleLensDeltaWithoutTheFlag_afterNeedsFixes', (t) => {
    const { sandbox, run } = deltaAfter(t, 'NEEDS_FIXES', { kind: 'single-lens' });
    assert.equal(run.rc, 0, run.stderr);
    assert.equal(sandbox.evidenceFiles('review').length, 2);
  });

  test('writeReview_refusesFixDeltaOnARootReview', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const run = sandbox.keel(['evidence', 'write-review'], { stdin: JSON.stringify(sandbox.reviewRequest(repo, { fixDelta: true })) });
    assert.equal(run.rc, 3, run.stderr);
    assert.match(run.stderr, /fix_delta needs a since tree/);
    assert.deepEqual(sandbox.evidenceFiles('review'), []);
  });

  test('writeReview_isUsageError_whenFixDeltaIsNotTrue', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    for (const value of [false, 'true', 1, null]) {
      const request = sandbox.reviewRequest(repo);
      request.keel_evidence.fix_delta = value;
      const run = sandbox.keel(['evidence', 'write-review'], { stdin: JSON.stringify(request) });
      assert.equal(run.rc, 2, `${JSON.stringify(value)}: ${run.stderr}`);
      assert.match(run.stderr, /fix_delta must be true when present/);
    }
    assert.deepEqual(sandbox.evidenceFiles('review'), []);
  });

  test('writeReview_refuses_whenRootRunIdDiffersForRootReview', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const request = sandbox.reviewRequest(repo, { runId: 'rv-root-0001', rootRunId: 'rv-root-0000' });
    assert.equal(sandbox.keel(['evidence', 'write-review'], { stdin: JSON.stringify(request) }).rc, 3);
  });

  test('writeReview_isUsageError_whenKeysAreWrong', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    let request = sandbox.reviewRequest(repo);
    request.keel_evidence.paths = ['src/a.py'];
    assert.equal(sandbox.keel(['evidence', 'write-review'], { stdin: JSON.stringify(request) }).rc, 2);
    request = sandbox.reviewRequest(repo);
    request.keel_evidence.head = repo.head();
    assert.equal(sandbox.keel(['evidence', 'write-review'], { stdin: JSON.stringify(request) }).rc, 2);
    assert.deepEqual(sandbox.evidenceFiles('review'), []);
  });

  test('writeReview_checksNoTestReason_onlyForBeingNonBlank', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const blank = sandbox.reviewRequest(repo, { noTestReason: '  ' });
    assert.equal(sandbox.keel(['evidence', 'write-review'], { stdin: JSON.stringify(blank) }).rc, 2);
    const longReason = sandbox.reviewRequest(repo, { noTestReason: 'wording only '.repeat(30) });
    assert.equal(sandbox.keel(['evidence', 'write-review'], { stdin: JSON.stringify(longReason) }).rc, 0);
  });

  test('reviewPrepare_readsDeeplyNestedStdin_andRefusesItWhenItIsNotAnObject', (t) => {
    const sandbox = new Sandbox(t);
    const run = sandbox.keel(['review', 'prepare'], { stdin: '['.repeat(200_000) + ']'.repeat(200_000) });
    assert.equal(run.rc, 2, run.stderr.slice(0, 300));
    assert.ok(run.stderr.startsWith('keel: stdin must be a JSON object\n'), run.stderr.slice(0, 300));
  });

  test('reviewPrepare_reportsAnInternalError_whenDeepStdinAlsoHoldsAnIntegerPastDoublePrecision', (t) => {
    const sandbox = new Sandbox(t);
    const run = sandbox.keel(['review', 'prepare'], { stdin: '['.repeat(200_000) + '9007199254740993' + ']'.repeat(200_000) });
    assert.equal(run.rc, 70, run.stderr.slice(0, 300));
    assert.ok(run.stderr.includes('keel: internal error: RangeError'), run.stderr.slice(0, 300));
    assert.ok(!run.stderr.includes('stdin is not JSON'), run.stderr.slice(0, 300));
  });

  test('writeReview_refuses_whenObjectsAreMissing', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const request = sandbox.reviewRequest(repo);
    request.keel_evidence.snapshot_tree = 'b'.repeat(40);
    assert.equal(sandbox.keel(['evidence', 'write-review'], { stdin: JSON.stringify(request) }).rc, 3);
  });

  test('writeReview_refuses_whenAgentIdIsMissing', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const request = sandbox.reviewRequest(repo);
    request.source.agent_id = null;
    const run = sandbox.keel(['evidence', 'write-review'], { stdin: JSON.stringify(request) });
    assert.equal(run.rc, 3);
    assert.match(run.stderr, /no agent_id/);
    assert.deepEqual(sandbox.evidenceFiles('review'), []);
  });

  test('writeReview_refuses_whenReviewerIsAForkOfTheAuthor', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const request = sandbox.reviewRequest(repo);
    request.source.agent_type = 'fork';
    const run = sandbox.keel(['evidence', 'write-review'], { stdin: JSON.stringify(request) });
    assert.equal(run.rc, 3);
    assert.match(run.stderr, /fork/);
    assert.deepEqual(sandbox.evidenceFiles('review'), []);
  });

  test('writeReview_refuses_whenAgentTranscriptIsMissing', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const request = sandbox.reviewRequest(repo);
    request.source.agent_transcript_path = join(sandbox.data, 'projects', 'proj', 's1', 'subagents', 'agent-gone.jsonl');
    const run = sandbox.keel(['evidence', 'write-review'], { stdin: JSON.stringify(request) });
    assert.equal(run.rc, 3);
    assert.match(run.stderr, /agent transcript does not exist/);
    assert.deepEqual(sandbox.evidenceFiles('review'), []);
  });

  test('writeReview_accepts_whenAgentTranscriptSitsInAWorkflowSubdirectory', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const request = sandbox.reviewRequest(repo);
    request.source.agent_transcript_path = sandbox.agentTranscript('s1', 'ag1', 'wf-1');
    assert.equal(sandbox.keel(['evidence', 'write-review'], { stdin: JSON.stringify(request) }).rc, 0);
  });
});

function blockingItem(impact: string, lensAndId: string, summary: string, at: string | null): string {
  const location = at === null ? [] : [`  At: ${at} - x.py:1 quoted line`];
  return [`- [${impact}] ${lensAndId}: ${summary}`, ...location, '  Repro: ran it', '  Fix: change it'].join('\n');
}

function blockingReport(items: string[], evidenceRoots: string[]): string {
  const evidence = evidenceRoots.map((root) => `KEEL-EVIDENCE: ${JSON.stringify({ v: 1, repo_root: root })}`);
  return ['VERDICT: NEEDS_FIXES', '', `Merge-blocking (${items.length}):`, ...items, 'Non-blocking: none', ...evidence].join('\n');
}

function findingsLog(sandbox: Sandbox): any[] {
  const path = join(sandbox.data, 'logs', 'keel-findings.jsonl');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
}

function writeWithReport(sandbox: Sandbox, repo: Repo, verdict: string, report: unknown): Run {
  const request = { ...sandbox.reviewRequest(repo, { verdict }), report };
  return sandbox.keel(['evidence', 'write-review'], { stdin: JSON.stringify(request) });
}

describe('FindingsLogTest', () => {
  test('writeReview_logsEachBlockingFinding_withARepoRelativePath_whenVerdictIsNeedsFixes', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const report = blockingReport([
      blockingItem('medium', 'contract/C1', 'caller breaks', `${repo.path}/src/a.py`),
      blockingItem('high, ADJUSTED', 'tests/T1', 'no test pins it', `${repo.path}/tests/test_a.py`),
    ], [repo.path]);
    const run = writeWithReport(sandbox, repo, 'NEEDS_FIXES', report);
    assert.equal(run.rc, 0, run.stderr);
    assert.equal(run.json.findings, 2);
    const logged = findingsLog(sandbox).map((r) => [r.repo, r.root_run_id, r.run_id, r.lens, r.finding_id, r.impact, r.path, r.summary]);
    assert.deepEqual(logged, [
      ['acme/app', 'rv-root-0001', 'rv-root-0001', 'contract', 'C1', 'medium', 'src/a.py', 'caller breaks'],
      ['acme/app', 'rv-root-0001', 'rv-root-0001', 'tests', 'T1', 'high', 'tests/test_a.py', 'no test pins it'],
    ]);
    assert.equal(findingsLog(sandbox)[0].evidence_id, run.json.evidence_id);
  });

  test('writeReview_logsNothing_whenVerdictIsPass', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const run = writeWithReport(sandbox, repo, 'PASS', 'VERDICT: PASS\n\nMerge-blocking: none');
    assert.equal(run.rc, 0, run.stderr);
    assert.equal('findings' in run.json, false);
    assert.deepEqual(findingsLog(sandbox), []);
  });

  test('writeReview_logsOnce_whenTheSameReviewIsWrittenTwice', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const report = blockingReport([blockingItem('medium', 'contract/C1', 'caller breaks', `${repo.path}/src/a.py`)], [repo.path]);
    assert.equal(writeWithReport(sandbox, repo, 'NEEDS_FIXES', report).rc, 0);
    const again = writeWithReport(sandbox, repo, 'NEEDS_FIXES', report);
    assert.equal(again.rc, 0, again.stderr);
    assert.equal(findingsLog(sandbox).length, 1);
  });

  test('writeReview_logsAnUnparsedMarker_whenANeedsFixesReportListsNoBlockingFinding', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const run = writeWithReport(sandbox, repo, 'NEEDS_FIXES', 'VERDICT: NEEDS_FIXES\n\nsomething went wrong');
    assert.equal(run.rc, 0, run.stderr);
    assert.equal(run.json.findings, 0);
    const logged = findingsLog(sandbox);
    assert.deepEqual(logged.map((r) => [r.unparsed, r.evidence_id, r.lens]), [[true, run.json.evidence_id, undefined]]);
  });

  test('writeReview_logsAnUnparsedMarker_whenTheMergeBlockingBlockHoldsNoItemOfTheFindingShape', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const run = writeWithReport(sandbox, repo, 'NEEDS_FIXES', blockingReport(['- caller breaks, see contract notes'], [repo.path]));
    assert.equal(run.rc, 0, run.stderr);
    assert.equal(run.json.findings, 0);
    assert.deepEqual(findingsLog(sandbox).map((r) => [r.unparsed, r.finding_id]), [[true, undefined]]);
  });

  test('writeReview_keepsARelativeAtPathAsWritten_whenTheReportCoversOneRepo', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const report = blockingReport([blockingItem('medium', 'contract/C1', 'caller breaks', 'src/a.py')], [repo.path]);
    assert.equal(writeWithReport(sandbox, repo, 'NEEDS_FIXES', report).rc, 0);
    assert.deepEqual(findingsLog(sandbox).map((r) => [r.finding_id, r.path]), [['C1', 'src/a.py']]);
  });

  test('writeReview_logsOnlyThisRepoFindings_whenTheReportCoversANestedRepo', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const nested = `${repo.path}/vendor/lib`;
    const report = blockingReport([
      blockingItem('medium', 'contract/C1', 'outer finding', `${repo.path}/src/a.py`),
      blockingItem('medium', 'contract/C2', 'nested finding', `${nested}/b.py`),
      blockingItem('medium', 'contract/C3', 'finding with no location', null),
    ], [repo.path, nested]);
    const run = writeWithReport(sandbox, repo, 'NEEDS_FIXES', report);
    assert.equal(run.rc, 0, run.stderr);
    assert.deepEqual(findingsLog(sandbox).map((r) => [r.finding_id, r.path]), [['C1', 'src/a.py']]);
  });

  test('writeReview_keepsAPathlessFinding_whenTheReportCoversOneRepo', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const report = blockingReport([blockingItem('high', 'tests/T1', 'nothing pins it', null)], [repo.path]);
    assert.equal(writeWithReport(sandbox, repo, 'NEEDS_FIXES', report).rc, 0);
    assert.deepEqual(findingsLog(sandbox).map((r) => [r.finding_id, r.path]), [['T1', null]]);
  });

  test('writeReview_logsANullPath_whenTheFindingIsAtNA', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const report = blockingReport([blockingItem('high', 'tests/T1', 'nothing pins it', 'N/A')], [repo.path]);
    assert.equal(writeWithReport(sandbox, repo, 'NEEDS_FIXES', report).rc, 0);
    assert.deepEqual(findingsLog(sandbox).map((r) => [r.finding_id, r.path]), [['T1', null]]);
  });

  test('writeReview_keepsAnAbsoluteAtPathOutsideEveryRootAsWritten_whenTheReportCoversOneRepo', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const outside = join(sandbox.data, 'outside', 'b.py');
    const report = blockingReport([blockingItem('medium', 'contract/C1', 'caller breaks', outside)], [repo.path]);
    const run = writeWithReport(sandbox, repo, 'NEEDS_FIXES', report);
    assert.equal(run.rc, 0, run.stderr);
    assert.equal(run.json.findings, 1);
    assert.deepEqual(findingsLog(sandbox).map((r) => [r.finding_id, r.path]), [['C1', outside]]);
  });

  test('writeReview_ignoresAMalformedEvidenceLine_whenCountingTheReportedRepos', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const report = [
      blockingReport([blockingItem('medium', 'contract/C1', 'caller breaks', 'src/a.py')], [repo.path]),
      'KEEL-EVIDENCE: {not json}',
      'KEEL-EVIDENCE: {"v": 1}',
    ].join('\n');
    assert.equal(writeWithReport(sandbox, repo, 'NEEDS_FIXES', report).rc, 0);
    assert.deepEqual(findingsLog(sandbox).map((r) => [r.finding_id, r.path]), [['C1', 'src/a.py']]);
  });

  test('writeReview_countsOnlyTheEvidenceLinesReportGateReads_whenCountingTheReportedRepos', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const report = [
      blockingReport([blockingItem('medium', 'contract/C1', 'caller breaks', 'src/a.py')], [repo.path]),
      `\ufeffKEEL-EVIDENCE: ${JSON.stringify({ v: 1, repo_root: `${repo.path}/vendor/lib` })}`,
    ].join('\n');
    assert.equal(writeWithReport(sandbox, repo, 'NEEDS_FIXES', report).rc, 0);
    assert.deepEqual(findingsLog(sandbox).map((r) => [r.finding_id, r.path]), [['C1', 'src/a.py']]);
  });

  test('writeReview_stillWritesEvidence_whenTheFindingsLogCannotBeWritten', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    writeFileSync(join(sandbox.data, 'logs'), 'not a directory');
    const report = blockingReport([blockingItem('medium', 'contract/C1', 'caller breaks', `${repo.path}/src/a.py`)], [repo.path]);
    const run = writeWithReport(sandbox, repo, 'NEEDS_FIXES', report);
    assert.equal(run.rc, 0, run.stderr);
    assert.match(run.json.findings_error, /EEXIST|ENOTDIR/);
    assert.equal(sandbox.evidenceFiles('review').length, 1);
  });

  test('writeReview_isUsageError_whenReportIsNotAString', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const run = writeWithReport(sandbox, repo, 'NEEDS_FIXES', ['VERDICT: NEEDS_FIXES']);
    assert.equal(run.rc, 2);
    assert.match(run.stderr, /report must be a string when present/);
    assert.equal(sandbox.evidenceFiles('review').length, 0);
  });
});

describe('ApproveTest', () => {
  test('approve_refuses_whenNoChainHasThatRoot', (t) => {
    const sandbox = new Sandbox(t);
    const run = sandbox.keel(['approve', 'rv-none-0001']);
    assert.equal(run.rc, 3);
    assert.deepEqual(sandbox.evidenceFiles('approval'), []);
  });

  test('approve_refuses_whenAHeadIsNeedsFixes', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    repo.branch('feature');
    repo.commit({ 'src/a.py': 'a\n' });
    sandbox.review(repo, { verdict: 'NEEDS_FIXES' });
    const run = sandbox.keel(['approve', 'rv-root-0001']);
    assert.equal(run.rc, 3);
    assert.match(run.stderr, /not PASS for acme\/app/);
  });

  test('approve_pinsHeads_andReadWritesAck', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    repo.branch('feature');
    repo.commit({ 'src/a.py': 'a\n' });
    const headId = sandbox.review(repo).json.evidence_id;
    const approval = sandbox.keel(['approve', 'rv-root-0001']).json;
    const ack = sandbox.keel(['approve', 'rv-root-0001', '--read']).json;
    assert.deepEqual([approval.kind, approval.heads], ['approval', { 'acme/app': headId }]);
    assert.equal(ack.kind, 'ack');
    assert.equal(readJson(sandbox.evidenceFiles('approval')[0]!).source, 'cli');
  });

  test('approve_isUsageError_whenRootIsMalformed', (t) => {
    const sandbox = new Sandbox(t);
    assert.equal(sandbox.keel(['approve', 'x']).rc, 2);
  });
});

describe('SmokeShowGcTest', () => {
  test('writeSmoke_refuses_whenRunFailedOrDidNotCoverRepo', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    assert.equal(sandbox.smokeEvidence(repo, false).rc, 3);
    const other = sandbox.clone('acme', 'other');
    sandbox.smokeLine(other, true, undefined, 'sm-0002');
    assert.equal(sandbox.keel(['evidence', 'write-smoke', '--repo', repo.path]).rc, 3);
    assert.deepEqual(sandbox.evidenceFiles('smoke'), []);
  });

  test('writeSmoke_picksNamedRun_whenRunGiven', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    sandbox.smokeLine(repo, true, undefined, 'sm-0001');
    sandbox.smokeLine(repo, false, undefined, 'sm-0002');
    const run = sandbox.keel(['evidence', 'write-smoke', '--repo', repo.path, '--run', 'sm-0001']);
    assert.equal(run.rc, 0, run.stderr);
    assert.equal(run.json.tree, repo.tree());
  });

  test('show_listsChainsTestsAndSmoke_whenEvidenceExists', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    repo.branch('feature');
    repo.commit({ 'src/a.py': 'a\n' });
    sandbox.fullBundle(repo);
    sandbox.smokeEvidence(repo);
    const shown = sandbox.keel(['evidence', 'show', '--repo', repo.path]).json;
    assert.equal(shown.repo, 'acme/app');
    const chain = shown.chains[0];
    assert.deepEqual([chain.root_run_id, chain.verdict, chain.paths, chain.approved, chain.acked],
      ['rv-root-0001', 'PASS', 1, true, false]);
    assert.deepEqual([shown.tests.length, shown.smoke.length], [1, 1]);
    assert.deepEqual(sandbox.keel(['evidence', 'show', '--repo', repo.path, '--root', 'rv-x']).json.chains, []);
  });

  test('gc_deletesExpired_keepsLiveEvidenceEvenWhenMerged', (t) => {
    const sandbox = new Sandbox(t);
    const repo = sandbox.clone('acme', 'app');
    repo.branch('feature');
    const mergedHead = repo.commit({ 'src/a.py': 'a\n' });
    sandbox.review(repo, { head: mergedHead });
    sandbox.testsEvidence(repo);
    sandbox.approve('rv-root-0001');
    const expired = sandbox.evidenceFiles('approval')[0]!;
    expireEvidence(expired);
    repo.commit({ 'src/live.py': 'live\n' });
    sandbox.review(repo, { runId: 'rv-root-0002' });
    repo.git('push', '-q', 'origin', 'feature:main');
    repo.git('fetch', '-q', 'origin');
    const run = sandbox.keel(['evidence', 'gc']);
    assert.equal(run.rc, 0, run.stderr);
    assert.equal(run.json.deleted, 1);
    assert.equal(sandbox.evidenceFiles('review').length, 2);
    assert.equal(sandbox.evidenceFiles('tests').length, 1);
    assert.deepEqual(sandbox.evidenceFiles('approval'), []);
  });
});

test('gc_deletesPrecheckPinsUntouchedForTheEvidenceLifetime_andKeepsNewerOnes', (t) => {
  const sandbox = new Sandbox(t);
  const pins = join(sandbox.data, 'state', 'keel', 'precheck');
  mkdirSync(pins, { recursive: true });
  const stale = join(pins, `${'a'.repeat(64)}.txt`);
  const fresh = join(pins, `${'b'.repeat(64)}.txt`);
  writeFileSync(stale, 'precheck tree x\n');
  writeFileSync(fresh, 'precheck tree y\n');
  const fifteenDaysAgo = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
  const thirteenDaysAgo = new Date(Date.now() - 13 * 24 * 60 * 60 * 1000);
  utimesSync(stale, fifteenDaysAgo, fifteenDaysAgo);
  utimesSync(fresh, thirteenDaysAgo, thirteenDaysAgo);

  const run = sandbox.keel(['evidence', 'gc']);

  assert.equal(run.rc, 0, run.stderr);
  assert.equal(run.json.deleted, 1);
  assert.deepEqual(readdirSync(pins), [`${'b'.repeat(64)}.txt`]);
});

test('gc_deletesUiCheckCapturePinsUntouchedForTheEvidenceLifetime_andKeepsNewerOnes', (t) => {
  const sandbox = new Sandbox(t);
  const pins = join(sandbox.data, 'state', 'keel', 'ui-check');
  mkdirSync(pins, { recursive: true });
  const stale = join(pins, `${'a'.repeat(64)}.png`);
  const fresh = join(pins, `${'b'.repeat(64)}.png`);
  writeFileSync(stale, 'png');
  writeFileSync(fresh, 'png');
  const fifteenDaysAgo = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
  utimesSync(stale, fifteenDaysAgo, fifteenDaysAgo);

  const run = sandbox.keel(['evidence', 'gc']);

  assert.equal(run.rc, 0, run.stderr);
  assert.equal(run.json.deleted, 1);
  assert.deepEqual(readdirSync(pins), [`${'b'.repeat(64)}.png`]);
});

describe('KeelEntryPointTest', () => {
  function stubbedHome(t: TestContext): string {
    const home = mkdtempSync(join(tmpdir(), 'keel-entry-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    mkdirSync(join(home, 'lib', 'evidence'), { recursive: true });
    writeFileSync(join(home, 'lib', 'evidence', 'cli.ts'),
      "export async function main(argv: string[]): Promise<number> {\n  process.stdout.write('stub:' + argv.join(',') + '\\n');\n  return 5;\n}\n");
    return home;
  }

  function entry(keelHome: string | undefined, args: string[]) {
    const env: Record<string, string> = { ...process.env as Record<string, string> };
    delete env['KEEL_HOME'];
    if (keelHome !== undefined) env['KEEL_HOME'] = keelHome;
    return childProcess.spawnSync('node', [KEEL, ...args], { encoding: 'utf8', env });
  }

  test('entry_loadsCliFromKeelHome_whenSet', (t) => {
    const run = entry(stubbedHome(t), ['a', 'b']);
    assert.deepEqual([run.status, run.stdout], [5, 'stub:a,b\n']);
  });

  test('entry_loadsCliBesideItself_whenKeelHomeIsEmpty', () => {
    const run = entry('', ['bogus']);
    assert.equal(run.status, 2);
    assert.match(run.stderr, /^keel: /);
  });
});

describe('EchoedNumberTest', () => {
  const NUMBER_TOKENS: Array<[token: string, persisted: string]> = [
    ['1.0', '1'], ['-0.0', '0'], ['1e16', '10000000000000000'], ['9007199254740993', '9007199254740993'], ['1E2', '100'],
  ];

  for (const [token, persisted] of NUMBER_TOKENS) {
    test(`writeReview_persistsTheNumberTheTokenDenotes_whenAgentTypeIsTheNumberToken ${token}`, (t) => {
      const sandbox = new Sandbox(t);
      const repo = sandbox.clone('acme', 'app');
      repo.branch('feature');
      repo.commit({ 'src/a.py': 'a\n' });
      const stdin = JSON.stringify(sandbox.reviewRequest(repo)).replace('"agent_type":"general-purpose"', `"agent_type":${token}`);
      assert.ok(stdin.includes(`"agent_type":${token},`), stdin);
      const written = sandbox.keel(['evidence', 'write-review'], { stdin });
      assert.equal(written.rc, 0, written.stderr);
      const file = sandbox.evidenceFiles('review').at(-1)!;
      assert.equal(/"agent_type":([^,]*),/.exec(readFileSync(file, 'utf8'))![1], persisted);
      rmSync(file);
    });
  }
});

describe('KeelHomeCommandTest', () => {
  test('keelHome_printsTheCheckoutTheLinkedShimResolvesTo_whenKeelHomeIsUnset', (t) => {
    const sandbox = new Sandbox(t);
    const linked = join(sandbox.root, 'bin', 'keel');
    mkdirSync(join(sandbox.root, 'bin'));
    symlinkSync(join(KEEL_HOME, 'bin', 'keel'), linked);
    const { KEEL_HOME: _unset, ...env } = sandbox.env;
    const run = childProcess.spawnSync(linked, ['home'], { env, encoding: 'utf8' });
    assert.deepEqual([run.status, run.stdout], [0, realpathSync(KEEL_HOME) + '\n'], run.stderr);
  });

  test('keelHome_printsKeelHome_whenSet', (t) => {
    const sandbox = new Sandbox(t);
    const aliased = join(sandbox.root, 'keel-alias');
    symlinkSync(KEEL_HOME, aliased);
    sandbox.env['KEEL_HOME'] = aliased;
    const run = sandbox.keel(['home']);
    assert.deepEqual([run.rc, run.stdout], [0, aliased + '\n'], run.stderr);
  });

  test('keelHome_exits2_whenGivenArguments', (t) => {
    const run = new Sandbox(t).keel(['home', 'extra']);
    assert.equal(run.rc, 2);
  });
});

function scoresLog(sandbox: Sandbox): any[] {
  const path = join(sandbox.data, 'logs', 'keel-review-scores.jsonl');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
}

describe('ScoreLogTest', () => {
  test('writeReview_logsTheScoreAndItsCounts_whenTheReportCarriesAScoreLine', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const report = 'VERDICT: PASS\n\nScore: 87/100 for the new code (high 0, medium 1, low 1; score v1, root review)\n\nMerge-blocking: none';
    const run = writeWithReport(sandbox, repo, 'PASS', report);
    assert.equal(run.rc, 0, run.stderr);
    assert.equal(run.json.score, 87);
    const logged = scoresLog(sandbox).map((r) => [r.evidence_id, r.repo, r.run_id, r.verdict, r.paths, r.score, r.high, r.medium, r.low, r.score_version, r.round]);
    assert.deepEqual(logged, [[run.json.evidence_id, 'acme/app', 'rv-root-0001', 'PASS', 2, 87, 0, 1, 1, 1, 'root']]);
    assert.equal(scoresLog(sandbox)[0].lenses, null);
  });

  test('writeReview_logsEachLensScore_whenTheReportCarriesALensScoresLine', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const report = [
      'VERDICT: PASS', '',
      'Score: 87/100 for the new code (high 0, medium 1, low 1; score v1, root review)',
      'Lens scores (high/medium/low): contract 90 (0/1/0), writing-readable-code 97 (0/0/1), rule-checks 100 (0/0/0)',
    ].join('\n');
    assert.equal(writeWithReport(sandbox, repo, 'PASS', report).rc, 0);
    assert.deepEqual(scoresLog(sandbox)[0].lenses, [
      { lens: 'contract', score: 90, high: 0, medium: 1, low: 0 },
      { lens: 'writing-readable-code', score: 97, high: 0, medium: 0, low: 1 },
      { lens: 'rule-checks', score: 100, high: 0, medium: 0, low: 0 },
    ]);
  });

  test('writeReview_logsANullScore_whenTheReviewWasIncomplete', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const report = 'VERDICT: NEEDS_FIXES\n\nScore: n/a (the review is incomplete; score v1, delta review)\n\nMerge-blocking: none';
    const run = writeWithReport(sandbox, repo, 'NEEDS_FIXES', report);
    assert.equal(run.rc, 0, run.stderr);
    assert.deepEqual(scoresLog(sandbox).map((r) => [r.score, r.high, r.round]), [[null, null, 'delta']]);
  });

  test('writeReview_logsNoScore_whenTheReportHasNoScoreLine', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const run = writeWithReport(sandbox, repo, 'PASS', 'VERDICT: PASS\n\nMerge-blocking: none');
    assert.equal(run.rc, 0, run.stderr);
    assert.equal(run.json.score, null);
    assert.deepEqual(scoresLog(sandbox), []);
  });

  test('writeReview_stillWritesEvidence_whenTheScoreLogCannotBeWritten', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    writeFileSync(join(sandbox.data, 'logs'), 'not a directory');
    const report = 'VERDICT: PASS\n\nScore: 97/100 for the new code (high 0, medium 0, low 1; score v1, root review)\n\nMerge-blocking: none';
    const run = writeWithReport(sandbox, repo, 'PASS', report);
    assert.equal(run.rc, 0, run.stderr);
    assert.match(run.json.score_error, /EEXIST|ENOTDIR/);
    assert.equal(run.json.score, undefined);
    assert.equal(sandbox.evidenceFiles('review').length, 1);
  });

  test('logReviewScore_returnsNullAndLogsNothing_whenTheReportHasNoScoreLine', () => {
    const review = { evidenceId: 'review-x', repo: 'acme/app', rootRunId: 'rv-root-0001', runId: 'rv-root-0001', verdict: 'PASS', paths: 1 };
    assert.strictEqual(logReviewScore('VERDICT: PASS\n\nMerge-blocking: none', review), null);
  });

  test('writeReview_logsTheScoreOnce_whenTheSameReviewIsWrittenTwice', (t) => {
    const sandbox = new Sandbox(t);
    const repo = feature(sandbox);
    const report = 'VERDICT: PASS\n\nScore: 100/100 for the new code (high 0, medium 0, low 0; score v1, root review)';
    assert.equal(writeWithReport(sandbox, repo, 'PASS', report).rc, 0);
    assert.equal(writeWithReport(sandbox, repo, 'PASS', report).rc, 0);
    assert.equal(scoresLog(sandbox).length, 1);
  });
});
