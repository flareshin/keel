import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { globMatches } from './glob.ts';
import * as env from './env.ts';
import * as gitcmd from './gitcmd.ts';
import { isTestPath } from './risk.ts';
import * as writers from './writers.ts';

export const UI_FILE_GLOBS = ['*.tsx', '*.jsx', '*.vue', '*.svelte', '*.css', '*.scss', '*.sass', '*.less', '*.html', '*.htm'];
const HEADER = /^ui-check tree ([0-9a-f]{40})$/u;
const CAPTURE_START = 'capture: ';
const WAIVER_START = 'waived: ';
const FLOW_START = 'flow: ';
const FIELD_SEPARATOR = ' · ';
const VIEWPORT = /^viewport (\d{2,5}x\d{2,5})$/u;
const STATE = /^state (\S.*)$/u;
const IMAGE_SIGNATURES: Array<{ extension: string; matches: (bytes: Buffer) => boolean }> = [
  { extension: 'png', matches: (bytes) => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { extension: 'jpg', matches: (bytes) => bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) },
  { extension: 'webp', matches: (bytes) => bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP' },
];
export const RECORD_FORMAT = 'a first line "ui-check tree <40-hex tree>", then one line per capture "capture: <absolute image path> · viewport <W>x<H> · state <state>" and one line per user task walked on the running screen "flow: <task, step by step> · <what the screen did>", or instead one line "waived: <reason no screen could be opened>"';

export interface UiCheckRequirement {
  required: boolean;
  paths: string[];
}

export interface UiCapture {
  source: string;
  path: string;
  sha256: string;
  viewport: string;
  state: string;
}

export interface UiFlow {
  task: string;
  observed: string;
}

export interface UiCheck {
  tree: string;
  record: string;
  captures: UiCapture[];
  flows: UiFlow[];
  waiver: string | null;
}

export function uiCheckRequirement(repo: string, from: string, end: string): UiCheckRequirement {
  const paths = gitcmd.diffEntries(repo, from, end)
    .filter((entry) => entry.blob !== null && isUiPath(entry.path))
    .map((entry) => entry.path);
  return { required: paths.length > 0, paths };
}

export function isUiPath(path: string): boolean {
  if (isTestPath(path)) return false;
  const basename = path.split('/').at(-1)!;
  return UI_FILE_GLOBS.some((glob) => globMatches(basename, glob));
}

export function recordTreeOf(record: string): string | null {
  return HEADER.exec(record.split('\n')[0]!.trim())?.[1] ?? null;
}

export function bindUiCheck(repo: string, end: string, paths: string[], record: string, authorClaims: RegExp[]): UiCheck {
  const tree = recordTreeOf(record);
  if (tree === null) throw new writers.Refused(`the ui check record does not start with "ui-check tree <40-hex tree>"; the format is ${RECORD_FORMAT}`);
  refuseChangedAfterCapture(repo, tree, end, paths);
  const lines = record.split('\n').slice(1).map((line) => line.trim()).filter((line) => line !== '');
  const captures = lines.filter((line) => line.startsWith(CAPTURE_START)).map(readCapture);
  const flows = lines.filter((line) => line.startsWith(FLOW_START)).map((line) => readFlow(line, authorClaims));
  const waivers = lines.filter((line) => line.startsWith(WAIVER_START)).map((line) => readWaiver(line, authorClaims));
  const unknown = lines.find((line) => ![CAPTURE_START, FLOW_START, WAIVER_START].some((start) => line.startsWith(start)));
  if (unknown !== undefined) throw new writers.Refused(`the ui check record has a line that is not a capture, flow or waiver: ${unknown}`);
  if (waivers.length > 1) throw new writers.Refused('the ui check record has more than one waived line');
  const isWaived = waivers.length === 1;
  if (!isWaived && (captures.length === 0 || flows.length === 0)) throw new writers.Refused(`the ui check record needs at least one capture and one flow, or a waiver; the format is ${RECORD_FORMAT}`);
  return { tree, record, captures, flows, waiver: waivers[0] ?? null };
}

function refuseChangedAfterCapture(repo: string, tree: string, end: string, paths: string[]): void {
  if (gitcmd.objectType(repo, tree) !== 'tree') throw new writers.Refused(`ui check tree ${tree} is not a tree in ${repo}`);
  const changed = paths.filter((path) => gitcmd.treeEntry(repo, tree, path)?.[1] !== gitcmd.treeEntry(repo, end, path)?.[1]);
  if (changed.length > 0) throw new writers.Refused(`the screen was captured before these UI files last changed; capture again: ${changed.join(', ')}`);
}

function readCapture(line: string): UiCapture {
  const [source = '', viewportField = '', stateField = '', ...extra] = line.slice(CAPTURE_START.length).split(FIELD_SEPARATOR);
  const viewport = VIEWPORT.exec(viewportField)?.[1];
  const state = STATE.exec(stateField)?.[1]?.trim();
  if (!isAbsolute(source) || viewport === undefined || state === undefined || extra.length > 0) {
    throw new writers.Refused(`a capture line is not "capture: <absolute image path> · viewport <W>x<H> · state <state>": ${line}`);
  }
  return { source, ...pinCapture(source), viewport, state };
}

function pinCapture(source: string): { path: string; sha256: string } {
  const bytes = readCaptureBytes(source);
  const signature = IMAGE_SIGNATURES.find((candidate) => candidate.matches(bytes));
  if (signature === undefined) throw new writers.Refused(`capture ${source} is not a PNG, JPEG or WebP image`);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const directory = env.uiCheckPinDir();
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `${sha256}.${signature.extension}`);
  writeFileSync(path, bytes);
  return { path, sha256 };
}

function readCaptureBytes(source: string): Buffer {
  try {
    return readFileSync(source);
  } catch (error) {
    if (error instanceof Error && 'code' in error) throw new writers.Refused(`capture ${source} cannot be read (${String(error.code)})`);
    throw error;
  }
}

function readFlow(line: string, authorClaims: RegExp[]): UiFlow {
  const [task = '', observed = '', ...extra] = line.slice(FLOW_START.length).split(FIELD_SEPARATOR).map((field) => field.trim());
  if (task === '' || observed === '' || extra.length > 0) throw new writers.Refused(`a flow line is not "flow: <task, step by step> · <what the screen did>": ${line}`);
  refuseAuthorClaim(observed, authorClaims, 'a flow line');
  return { task, observed };
}

function refuseAuthorClaim(text: string, authorClaims: RegExp[], where: string): void {
  const claim = authorClaims.map((pattern) => text.match(pattern)?.[0]).find((match) => match !== undefined);
  if (claim !== undefined) throw new writers.Refused(`${where} claims "${claim}"; say what the screen did, never that the work is correct`);
}

function readWaiver(line: string, authorClaims: RegExp[]): string {
  const reason = line.slice(WAIVER_START.length).trim();
  if (reason === '') throw new writers.Refused('a waived line needs the reason no screen could be captured');
  refuseAuthorClaim(reason, authorClaims, 'the waiver');
  return reason;
}
