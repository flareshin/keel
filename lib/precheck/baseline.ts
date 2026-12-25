import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { availableParallelism, loadavg, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { checkoutSnapshot, runOrThrow, SNAPSHOT_TIMEOUT_SECONDS } from '../evidence/gitcmd.ts';
import { readCoverage } from './coverage.ts';
import type { Coverage } from './coverage.ts';
import { afterAllEnd, parallelTestFiles } from './parallel.ts';
import { readTracedPaths, readTraceEnv } from './readtrace.ts';
import { runTestFile } from './testfile.ts';

export interface BaselineFile {
  test: string;
  passed: number;
  durationMs: number;
  loadFactor: number;
  coverage: Coverage;
  reads: Set<string>;
}

export type Baseline =
  | { outcome: 'green'; files: BaselineFile[]; withoutPasses: string[]; notRun: string[]; timeoutSeconds: number }
  | { outcome: 'red'; test: string; output: string }
  | { outcome: 'timeout'; test: string; output: string; timeoutSeconds: number }
  | { outcome: 'budget'; notRun: string[] }
  | { outcome: 'empty' };

type FileRun = { outcome: 'ran'; file: BaselineFile } | Extract<Baseline, { outcome: 'red' | 'timeout' }>;

export const DEFAULT_BASELINE_BUDGET_MS = 15 * 60 * 1000;
const IDLE_TIMEOUT_SECONDS = 900;
const MAX_LOAD_FACTOR = 8;
const DEPENDENCY_DIRECTORY = 'node_modules';
const GIT_DIRECTORY = '.git';
const LOCAL_EXCLUDE = join(GIT_DIRECTORY, 'info', 'exclude');
const READ_LOG_FILE = 'reads.log';

export function baselineTimeoutSeconds(load: number, cpus: number): number {
  return Math.round(IDLE_TIMEOUT_SECONDS * loadFactor(load, cpus));
}

export function loadFactor(load: number, cpus: number): number {
  return Math.min(Math.max(load / cpus, 1), MAX_LOAD_FACTOR);
}

export function currentLoadFactor(): number {
  return loadFactor(loadavg()[0]!, availableParallelism());
}

export function busierBy(current: number, reference: number): number {
  return Math.max(current / reference, 1);
}

export function materializeTree(repo: string, tree: string): string {
  const directory = mkdtempSync(join(tmpdir(), 'keel-precheck-'));
  try {
    checkoutSnapshot(repo, tree, directory);
    linkDependencies(repo, directory);
    return directory;
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

function linkDependencies(repo: string, directory: string): void {
  const dependencies = join(repo, DEPENDENCY_DIRECTORY);
  if (!existsSync(dependencies)) return;
  symlinkSync(dependencies, join(directory, DEPENDENCY_DIRECTORY));
  mkdirSync(dirname(join(directory, LOCAL_EXCLUDE)), { recursive: true });
  appendFileSync(join(directory, LOCAL_EXCLUDE), `/${DEPENDENCY_DIRECTORY}\n`);
}

export async function runBaseline(directory: string, tests: string[], timeoutSeconds: number, sampleLoadFactor: () => number = currentLoadFactor, budgetMs = DEFAULT_BASELINE_BUDGET_MS, parallelFiles = parallelTestFiles()): Promise<Baseline> {
  const runTests = (count: number): Promise<Baseline> => runTestFiles(directory, tests, timeoutSeconds, sampleLoadFactor, budgetMs, count);
  const filesAtOnce = Math.min(parallelFiles, tests.length);
  if (filesAtOnce <= 1) return runTests(1);
  const saved = mkdtempSync(join(tmpdir(), 'keel-precheck-saved-'));
  try {
    saveCheckoutState(directory, saved);
    const together = await runTests(filesAtOnce);
    if (together.outcome !== 'red' && together.outcome !== 'timeout') return together;
    restoreCheckout(directory, saved);
    return await runTests(1);
  } finally {
    rmSync(saved, { recursive: true, force: true });
  }
}

function saveCheckoutState(directory: string, saved: string): void {
  for (const entry of [GIT_DIRECTORY, DEPENDENCY_DIRECTORY].filter((name) => existsSync(join(directory, name)))) {
    cpSync(join(directory, entry), join(saved, entry), { recursive: true, verbatimSymlinks: true });
  }
}

function restoreCheckout(directory: string, saved: string): void {
  for (const entry of readdirSync(directory)) rmSync(join(directory, entry), { recursive: true, force: true });
  cpSync(saved, directory, { recursive: true, verbatimSymlinks: true });
  runOrThrow(directory, ['reset', '-q', '--hard'], { timeoutSeconds: SNAPSHOT_TIMEOUT_SECONDS });
}

async function runTestFiles(directory: string, tests: string[], timeoutSeconds: number, sampleLoadFactor: () => number, budgetMs: number, filesAtOnce: number): Promise<Baseline> {
  const started = performance.now();
  const runs: FileRun[] = [];
  let startedFiles = 0;
  let stopped = false;
  let firstLoadFactor: number | undefined;
  const withinBudget = (): boolean => startedFiles === 0 || performance.now() - started < budgetMs;
  const runFilesInTurn = async (): Promise<void> => {
    while (!stopped && startedFiles < tests.length && withinBudget()) {
      const index = startedFiles++;
      const loadFactor = sampleLoadFactor();
      firstLoadFactor ??= loadFactor;
      const run = await runBaselineFile(directory, tests[index]!, timeoutSeconds * busierBy(loadFactor, firstLoadFactor), loadFactor);
      runs[index] = run;
      stopped ||= run.outcome !== 'ran';
    }
  };
  const stopAll = (error: unknown): never => {
    stopped = true;
    throw error;
  };
  await afterAllEnd(Array.from({ length: filesAtOnce }, () => runFilesInTurn().catch(stopAll)));
  const failure = runs.find((run) => run.outcome !== 'ran');
  if (failure !== undefined) return failure;
  const files = runs.flatMap((run) => (run.outcome === 'ran' ? [run.file] : []));
  return finishedBaseline(files, tests.slice(startedFiles), timeoutSeconds);
}

function finishedBaseline(files: BaselineFile[], notRun: string[], timeoutSeconds: number): Baseline {
  const withPasses = files.filter((file) => file.passed > 0);
  if (withPasses.length === 0) return notRun.length > 0 ? { outcome: 'budget', notRun } : { outcome: 'empty' };
  return { outcome: 'green', files: withPasses, withoutPasses: files.filter((file) => file.passed === 0).map((file) => file.test), notRun, timeoutSeconds };
}

async function runBaselineFile(directory: string, test: string, timeoutSeconds: number, loadFactor: number): Promise<FileRun> {
  const coverageDirectory = mkdtempSync(join(tmpdir(), 'keel-precheck-coverage-'));
  try {
    const readLog = join(coverageDirectory, READ_LOG_FILE);
    const run = await runTestFile(directory, test, timeoutSeconds, { NODE_V8_COVERAGE: coverageDirectory, ...readTraceEnv(readLog) });
    if (run.outcome === 'timeout') return { outcome: 'timeout', test, output: run.output, timeoutSeconds };
    if (run.returncode !== 0) return { outcome: 'red', test, output: run.output };
    return { outcome: 'ran', file: { test, passed: run.passed, durationMs: run.durationMs, loadFactor, coverage: readCoverage(coverageDirectory, directory), reads: readTracedPaths(readLog, directory) } };
  } finally {
    rmSync(coverageDirectory, { recursive: true, force: true });
  }
}
