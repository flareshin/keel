import { diffEntries, diffStats, objectType, textOrThrow } from '../evidence/gitcmd.ts';
import type { PathEntry, PathStat } from '../evidence/gitcmd.ts';
import { isTestPath } from '../evidence/risk.ts';
import { SCRIPT_FILE } from './consumers.ts';
import { COLUMN_GAP, OPEN_SECTIONS, RERUN_LINE_START } from './render.ts';
import { isRunnableTest, TEST_GLOBS } from './select.ts';

export const DELETED_BLOB = '0'.repeat(40);
const PRECHECK_HEADER = /^precheck tree ([0-9a-f]{40})(?: ·|$)/u;
export const REQUIRED_SCRIPT_SOURCES = 3;
const INDENTED = /^\s/u;
const RERUN_TREE = / · tree ([0-9a-f]{40})(?: ·|$)/u;
const RERUN_MUTANT_SECTIONS = ['still survived', 'still no test reaches', 'invalid', 'timeout', 'not run'];
const CENSUS_MUTANT_SECTIONS = [...OPEN_SECTIONS, 'timeout', 'not run'];
const MUTANT_KEY_COLUMNS = 3;
export const DISPOSITION_START = 'disposed: ';
const DISPOSITION_SEPARATOR = ' · ';
export const DISPOSITION_KINDS = ['equivalent', 'unreachable', 'accepted'];
const UNSUPPORTED_RUNNER_REASON = `no test file matches ${TEST_GLOBS.join(', ')} (the node:test paths keel precheck runs); vitest, jest and JUnit (Maven/Gradle) tests are not supported, so this repo gets no mutation census`;

export interface TestChange {
  lines_removed: boolean;
  lines_added: boolean;
}

export interface PrecheckBinding {
  end_tree: string;
  blobs: Record<string, string>;
  test_change: TestChange | null;
}

export interface UndisposedSurvivors {
  open: string[];
  refused_dispositions: string[];
}

export interface PrecheckRequirement {
  required: boolean;
  sources: number;
  unsupported?: string;
}

export function precheckTreeOf(precheck: string): string | null {
  return PRECHECK_HEADER.exec(precheck.split('\n')[0]!)?.[1] ?? null;
}

export function bindPrecheck(repo: string, base: string, end: string, precheckTree: string): PrecheckBinding {
  return {
    blobs: nonTestBlobs(repo, base, end),
    end_tree: textOrThrow(repo, ['rev-parse', `${end}^{tree}`]).trim(),
    test_change: objectType(repo, precheckTree) === 'tree' ? describeTestChange(repo, precheckTree, end) : null,
  };
}

export function precheckRequirement(repo: string, base: string, end: string): PrecheckRequirement {
  const sources = Object.entries(nonTestBlobs(repo, base, end)).filter(([path, blob]) => isPrecheckSource(path, blob)).length;
  if (sources < REQUIRED_SCRIPT_SOURCES) return { required: false, sources };
  const unsupported = missingRunnableTestReason(repo, end);
  return unsupported === null ? { required: true, sources } : { required: false, sources, unsupported };
}

export function missingRunnableTestReason(repo: string, end: string): string | null {
  const hasRunnableTest = textOrThrow(repo, ['ls-tree', '-r', '--name-only', end]).split('\n').some(isRunnableTest);
  return hasRunnableTest ? null : UNSUPPORTED_RUNNER_REASON;
}

export function isPrecheckSource(path: string, blob: string): boolean {
  return blob !== DELETED_BLOB && SCRIPT_FILE.test(path) && !isTestPath(path);
}

function nonTestBlobs(repo: string, base: string, end: string): Record<string, string> {
  const changed = diffEntries(repo, base, end).filter((entry) => !isTestPath(entry.path));
  return Object.fromEntries(changed.map((entry) => [entry.path, entry.blob ?? DELETED_BLOB]));
}

export function describeTestChange(repo: string, from: string, end: string): TestChange {
  const stats = diffStats(repo, from, end);
  const changedTests = diffEntries(repo, from, end).filter((entry) => isTestPath(entry.path));
  return {
    lines_removed: changedTests.some((entry) => rewritesExistingTest(entry, stats.get(entry.path))),
    lines_added: changedTests.some((entry) => entry.oldBlob === null || (stats.get(entry.path)?.added ?? 0) > 0),
  };
}

function rewritesExistingTest(entry: PathEntry, stat: PathStat | undefined): boolean {
  const isNewOrModeOnly = entry.oldBlob === null || entry.oldBlob === entry.blob;
  if (isNewOrModeOnly) return false;
  const isBinary = stat === undefined || (stat.added === 0 && stat.deleted === 0);
  return isBinary || stat.deleted > 0;
}

export function undisposedSurvivors(precheck: string, reviewedTree: string): UndisposedSurvivors {
  const census = censusBeforeRerun(precheck);
  const listed = sectionLines(census, CENSUS_MUTANT_SECTIONS).map(mutantKey);
  const dispositions = precheck.split('\n').filter((line) => line.startsWith(DISPOSITION_START));
  const disposed = dispositions.map((line) => disposedMutant(line, listed));
  const keptByRerun = mutantsTheRerunKept(precheck, reviewedTree);
  const isOpen = (key: string): boolean => (keptByRerun === null || keptByRerun.includes(key)) && !disposed.includes(key);
  return {
    open: openMutantLines(census).filter((line) => isOpen(mutantKey(line))).map((line) => line.trim()),
    refused_dispositions: dispositions.filter((_, index) => disposed[index] === null),
  };
}

export function censusBeforeRerun(output: string): string {
  const start = rerunStart(output);
  return (start < 0 ? output : output.slice(0, start)).trimEnd();
}

export function openMutantLines(census: string): string[] {
  return sectionLines(census, OPEN_SECTIONS);
}

function rerunStart(output: string): number {
  return output.search(new RegExp(`^${RERUN_LINE_START}`, 'mu'));
}

function sectionLines(text: string, titles: string[]): string[] {
  const lines = text.split('\n');
  return lines.flatMap((line, index) => (titles.includes(line) ? linesOfSection(lines, index + 1) : []));
}

function linesOfSection(lines: string[], start: number): string[] {
  const end = lines.findIndex((line, index) => index >= start && !INDENTED.test(line));
  return lines.slice(start, end < 0 ? lines.length : end);
}

function mutantKey(line: string): string {
  return line.trim().split(COLUMN_GAP).slice(0, MUTANT_KEY_COLUMNS).join(COLUMN_GAP);
}

function mutantsTheRerunKept(precheck: string, reviewedTree: string): string[] | null {
  const start = rerunStart(precheck);
  if (start < 0) return null;
  const rerun = precheck.slice(start);
  if (RERUN_TREE.exec(rerun.split('\n')[0]!)?.[1] !== reviewedTree) return null;
  return sectionLines(rerun, RERUN_MUTANT_SECTIONS).map(mutantKey);
}

function disposedMutant(disposition: string, listed: string[]): string | null {
  const named = disposition.slice(DISPOSITION_START.length);
  const key = listed.find((each) => named.startsWith(each + DISPOSITION_SEPARATOR));
  if (key === undefined) return null;
  const [kind, ...reason] = named.slice(key.length + DISPOSITION_SEPARATOR.length).split(DISPOSITION_SEPARATOR);
  return DISPOSITION_KINDS.includes(kind!) && reason.join(DISPOSITION_SEPARATOR).trim() !== '' ? key : null;
}
