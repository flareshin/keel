import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import * as gitcmd from '../../lib/evidence/gitcmd.ts';
import { RECORD_FORMAT } from '../../lib/evidence/ui_check.ts';
import { bindUiCheck } from '../../lib/evidence/ui_check.ts';
import { Refused } from '../../lib/evidence/writers.ts';
import { Sandbox } from './helpers.ts';
import type { Repo } from './helpers.ts';

const PNG_BYTES = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest of a png')]);
const FLOW = 'flow: open Orders, type 1042 in search, press Enter · the table narrowed to one row and focus stayed in the search box';

function setUp(t: TestContext): { box: Sandbox; repo: Repo; base: string; captures: string } {
  const box = new Sandbox(t);
  box.patchProcessEnv(t);
  const repo = box.clone('acme', 'app');
  const captures = join(dirname(repo.path), 'captures');
  mkdirSync(captures, { recursive: true });
  return { box, repo, base: repo.head(), captures };
}

function capture(directory: string, name: string, bytes: Buffer = PNG_BYTES): string {
  const path = join(directory, name);
  writeFileSync(path, bytes);
  return path;
}

function prepareRun(box: Sandbox, repo: Repo, base: string, request: Record<string, unknown> = {}, diff: Record<string, unknown> = {}) {
  return box.keel(['review', 'prepare'], { stdin: JSON.stringify({ diffs: [{ repo: repo.path, base, ...diff }], lenses: [], ...request }) });
}

function preparedTarget(box: Sandbox, repo: Repo, base: string, request: Record<string, unknown> = {}, diff: Record<string, unknown> = {}): any {
  const run = prepareRun(box, repo, base, request, diff);
  assert.equal(run.rc, 0, run.stderr);
  return JSON.parse(run.json.diff_outputs[0]);
}

function record(repo: Repo, lines: string[]): string {
  return [`ui-check tree ${gitcmd.snapshotTree(repo.path)}`, ...lines].join('\n');
}

describe('UiCheckPrepareTest', () => {
  test('prepare_requiresAUiCheck_forChangedNonTestUiFilesOnly', (t) => {
    const { box, repo } = setUp(t);
    repo.commit({ 'src/Gone.tsx': 'export {}\n' });
    const committedBase = repo.head();
    repo.write('src/Orders.tsx', 'export const Orders = () => null\n');
    repo.write('src/orders.module.css', '.row { color: red }\n');
    repo.write('src/Orders.test.tsx', 'export {}\n');
    repo.write('lib/a.ts', 'export const a = 1\n');
    repo.git('rm', '-q', 'src/Gone.tsx');

    const target = preparedTarget(box, repo, committedBase);

    assert.deepEqual(target.ui_check_required, { required: true, paths: ['src/Orders.tsx', 'src/orders.module.css'] });
  });

  test('prepare_doesNotRequireAUiCheck_whenNoUiFileChanged', (t) => {
    const { box, repo, base } = setUp(t);
    repo.write('lib/a.ts', 'export const a = 1\n');

    assert.deepEqual(preparedTarget(box, repo, base).ui_check_required, { required: false, paths: [] });
  });

  test('prepare_judgesADeltaOnlyByTheUiFilesChangedSinceItsTree', (t) => {
    const { box, repo, base } = setUp(t);
    repo.write('src/Orders.tsx', 'export const Orders = () => null\n');
    const since = gitcmd.snapshotTree(repo.path)!;
    repo.write('lib/a.ts', 'export const a = 2\n');

    assert.deepEqual(preparedTarget(box, repo, base, {}, { since }).ui_check_required, { required: false, paths: [] });
  });

  test('prepare_bindsARecord_pinningEachCaptureAndKeepingItsFlows', (t) => {
    const { box, repo, base, captures } = setUp(t);
    repo.write('src/Orders.tsx', 'export const Orders = () => null\n');
    const source = capture(captures, 'orders empty.png');
    const text = record(repo, [`capture: ${source} · viewport 1440x900 · state empty list`, FLOW]);

    const check = preparedTarget(box, repo, base, { uiCheck: text }).ui_check;

    const sha256 = createHash('sha256').update(PNG_BYTES).digest('hex');
    assert.deepEqual(check.captures, [{ source, path: join(process.env['KEEL_DATA_DIR']!, 'state', 'keel', 'ui-check', `${sha256}.png`), sha256, viewport: '1440x900', state: 'empty list' }]);
    assert.deepEqual(readFileSync(check.captures[0].path), PNG_BYTES);
    assert.deepEqual(check.flows, [{ task: 'open Orders, type 1042 in search, press Enter', observed: 'the table narrowed to one row and focus stayed in the search box' }]);
    assert.equal(check.waiver, null);
    assert.equal(check.record, text);
  });

  test('prepare_acceptsAWaiverInPlaceOfCapturesAndFlows', (t) => {
    const { box, repo, base } = setUp(t);
    repo.write('src/Orders.tsx', 'export const Orders = () => null\n');

    const check = preparedTarget(box, repo, base, { uiCheck: record(repo, ['waived: the screen needs a production sign-in the agent may not use']) }).ui_check;

    assert.equal(check.waiver, 'the screen needs a production sign-in the agent may not use');
    assert.deepEqual([check.captures, check.flows], [[], []]);
  });

  test('prepare_refusesARecord_capturedBeforeAUiFileLastChanged', (t) => {
    const { box, repo, base, captures } = setUp(t);
    repo.write('src/Orders.tsx', 'export const Orders = () => null\n');
    const text = record(repo, [`capture: ${capture(captures, 'a.png')} · viewport 390x844 · state default`, FLOW]);
    repo.write('src/Orders.tsx', 'export const Orders = () => 1\n');

    const run = prepareRun(box, repo, base, { uiCheck: text });

    assert.equal(run.rc, 3, run.stdout);
    assert.match(run.stderr, /captured before these UI files last changed; capture again: src\/Orders\.tsx/);
  });

  test('prepare_keepsARecord_whenOnlyNonUiFilesChangedAfterIt', (t) => {
    const { box, repo, base, captures } = setUp(t);
    repo.write('src/Orders.tsx', 'export const Orders = () => null\n');
    const text = record(repo, [`capture: ${capture(captures, 'a.png')} · viewport 390x844 · state default`, FLOW]);
    repo.write('lib/a.ts', 'export const a = 1\n');

    assert.equal(preparedTarget(box, repo, base, { uiCheck: text }).ui_check.tree, text.split('\n')[0]!.slice('ui-check tree '.length));
  });

  test('prepare_refusesRecordsThatDoNotShowTheScreenWasUsed', (t) => {
    const { box, repo, base, captures } = setUp(t);
    repo.write('src/Orders.tsx', 'export const Orders = () => null\n');
    const png = capture(captures, 'a.png');
    const text = capture(captures, 'notes.png', Buffer.from('not an image'));
    const cases: Array<[string[], RegExp]> = [
      [[`capture: ${png} · viewport 390x844 · state default`], /needs at least one capture and one flow, or a waiver/],
      [[FLOW], /needs at least one capture and one flow, or a waiver/],
      [[`capture: ${text} · viewport 390x844 · state default`, FLOW], /is not a PNG, JPEG or WebP image/],
      [[`capture: ${join(captures, 'missing.png')} · viewport 390x844 · state default`, FLOW], /cannot be read \(ENOENT\)/],
      [[`capture: relative.png · viewport 390x844 · state default`, FLOW], /a capture line is not/],
      [[`capture: ${png} · viewport 390x844 · state default`, 'flow: open Orders · works as expected'], /a flow line claims "works as expected"/],
      [['waived: LGTM'], /the waiver claims "LGTM"/],
      [[`capture: ${png} · viewport 390x844 · state default`, FLOW, 'looked fine'], /not a capture, flow or waiver: looked fine/],
    ];

    for (const [lines, expected] of cases) {
      const run = prepareRun(box, repo, base, { uiCheck: record(repo, lines) });
      assert.equal(run.rc, 3, lines.join(' / '));
      assert.match(run.stderr, expected, lines.join(' / '));
    }
  });

  test('prepare_acceptsWebpAndJpegCaptures_underTheirOwnExtension', (t) => {
    const { box, repo, base, captures } = setUp(t);
    repo.write('src/Orders.tsx', 'export const Orders = () => null\n');
    const webp = capture(captures, 'a.webp', Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WEBPVP8 ')]));
    const jpeg = capture(captures, 'b.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]));
    const riffNotWebp = capture(captures, 'c.wav', Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WAVEfmt ')]));
    const webpWithoutRiff = capture(captures, 'd.webp', Buffer.concat([Buffer.from('JUNK'), Buffer.from([1, 2, 3, 4]), Buffer.from('WEBPVP8 ')]));

    const check = preparedTarget(box, repo, base, { uiCheck: record(repo, [`capture: ${webp} · viewport 390x844 · state default`, `capture: ${jpeg} · viewport 390x844 · state error`, FLOW]) }).ui_check;
    const wave = prepareRun(box, repo, base, { uiCheck: record(repo, [`capture: ${riffNotWebp} · viewport 390x844 · state default`, FLOW]) });
    const junk = prepareRun(box, repo, base, { uiCheck: record(repo, [`capture: ${webpWithoutRiff} · viewport 390x844 · state default`, FLOW]) });

    assert.deepEqual(check.captures.map((item: { path: string }) => item.path.split('.').at(-1)), ['webp', 'jpg']);
    assert.equal(wave.rc, 3);
    assert.match(wave.stderr, /is not a PNG, JPEG or WebP image/);
    assert.equal(junk.rc, 3);
    assert.match(junk.stderr, /is not a PNG, JPEG or WebP image/);
  });

  test('prepare_refusesACaptureLine_missingAViewportOrStateOrCarryingAnExtraField', (t) => {
    const { box, repo, base, captures } = setUp(t);
    repo.write('src/Orders.tsx', 'export const Orders = () => null\n');
    const png = capture(captures, 'a.png');

    for (const line of [`capture: ${png} · viewport wide · state default`, `capture: ${png} · viewport 390x844 · default`, `capture: ${png} · viewport 390x844 · state default · dark`]) {
      const run = prepareRun(box, repo, base, { uiCheck: record(repo, [line, FLOW]) });
      assert.equal(run.rc, 3, line);
      assert.match(run.stderr, /a capture line is not/, line);
    }
  });

  test('prepare_refusesAFlowLine_missingItsTaskOrWhatTheScreenDidOrCarryingAnExtraField', (t) => {
    const { box, repo, base, captures } = setUp(t);
    repo.write('src/Orders.tsx', 'export const Orders = () => null\n');
    const png = capture(captures, 'a.png');

    for (const flow of ['flow:  · the table narrowed', 'flow: open Orders · ', 'flow: open Orders · it narrowed · twice']) {
      const run = prepareRun(box, repo, base, { uiCheck: record(repo, [`capture: ${png} · viewport 390x844 · state default`, flow]) });
      assert.equal(run.rc, 3, flow);
      assert.match(run.stderr, /a flow line is not "flow: <task, step by step> · <what the screen did>"/, flow);
    }
  });

  test('prepare_refusesAUiCheckThatIsNotNonemptyText', (t) => {
    const { box, repo, base } = setUp(t);
    repo.write('src/Orders.tsx', 'export const Orders = () => null\n');

    for (const uiCheck of [[], '  ', [7], ['ui-check tree x', '']]) {
      const run = prepareRun(box, repo, base, { uiCheck });
      assert.equal(run.rc, 2, JSON.stringify(uiCheck));
      assert.match(run.stderr, /uiCheck is a ui check record, or a nonempty list of them, as text/, JSON.stringify(uiCheck));
    }
  });

  test('prepare_bindsARecord_toACommittedHead', (t) => {
    const { box, repo, base, captures } = setUp(t);
    repo.commit({ 'src/Orders.tsx': 'export const Orders = () => null\n' });
    repo.write('src/Orders.tsx', 'export const Orders = () => 1\n');
    const headTree = repo.git('rev-parse', 'HEAD^{tree}').trim();
    const text = [`ui-check tree ${headTree}`, `capture: ${capture(captures, 'a.png')} · viewport 390x844 · state default`, FLOW].join('\n');

    const target = preparedTarget(box, repo, base, { uiCheck: text }, { head: 'HEAD' });

    assert.deepEqual(target.ui_check_required, { required: true, paths: ['src/Orders.tsx'] });
    assert.equal(target.ui_check.tree, headTree);
  });

  test('prepare_refusesARecordWhoseTreeIsInNoReviewedRepository', (t) => {
    const { box, repo, base } = setUp(t);
    repo.write('src/Orders.tsx', 'export const Orders = () => null\n');

    const run = prepareRun(box, repo, base, { uiCheck: `ui-check tree ${'a'.repeat(40)}\nwaived: no browser` });

    assert.equal(run.rc, 3);
    assert.match(run.stderr, /ui check tree a{40} is in none of the reviewed repositories/);
  });
});

describe('UiCheckRecordShapeTest', () => {
  test('prepare_refusesTwoRecordsForOneRepository_twoWaivers_andAMissingTreeHeader', (t) => {
    const { box, repo, base } = setUp(t);
    repo.write('src/Orders.tsx', 'export const Orders = () => null\n');
    const waived = record(repo, ['waived: no browser on this machine']);
    const cases: Array<[unknown, RegExp]> = [
      [[waived, waived], /two ui check records bind to /],
      [record(repo, ['waived: no browser on this machine', 'waived: no sign-in either']), /more than one waived line/],
      ['hello\nwaived: no browser on this machine', /does not start with "ui-check tree <40-hex tree>"/],
    ];

    for (const [uiCheck, expected] of cases) {
      const run = prepareRun(box, repo, base, { uiCheck });
      assert.equal(run.rc, 3, JSON.stringify(uiCheck));
      assert.match(run.stderr, expected, JSON.stringify(uiCheck));
    }
  });

  test('recordFormat_matchesTheLensReviewWorkflowsCopy', () => {
    const source = readFileSync(new URL('../../workflows/lens-review.js', import.meta.url), 'utf8');
    const literal = /const UI_CHECK_FORMAT = '([^\n]*)'\n/.exec(source)![1];

    assert.equal(literal, RECORD_FORMAT);
  });
});

describe('BindUiCheckTest', () => {
  test('bindUiCheck_refusesARecordWithoutATreeHeader_andATreeTheRepositoryDoesNotHold', (t) => {
    const { repo } = setUp(t);
    repo.write('src/Orders.tsx', 'export const Orders = () => null\n');
    const end = gitcmd.snapshotTree(repo.path)!;

    assert.throws(() => bindUiCheck(repo.path, end, ['src/Orders.tsx'], 'hello\nwaived: no browser', []), (error) => error instanceof Refused && /does not start with "ui-check tree/.test(error.message));
    assert.throws(() => bindUiCheck(repo.path, end, ['src/Orders.tsx'], `ui-check tree ${'b'.repeat(40)}\nwaived: no browser`, []), (error) => error instanceof Refused && /is not a tree in /.test(error.message));
  });
});
