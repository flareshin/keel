import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import { CALL_ADVISOR } from '../../hooks/ship-gate/stop-advisor.ts';
import { DEFAULT_REGISTRY, LOGIC_WITH_TEST, Sandbox } from './helpers.ts';
import type { Run } from './helpers.ts';

const PASS = 0;
const SESSION = 's1';
const PROMPT_TS = '2026-12-01T10:00:00.000Z';
const REFUSAL = 'write-review exit 3: keel: refused: fix_delta claims the high-only bar, but the review at since abc is PASS, not NEEDS_FIXES';

type Line = Record<string, unknown>;

const ownerPrompt = (timestamp = PROMPT_TS): Line => ({
  type: 'user', timestamp, origin: { kind: 'human' }, message: { role: 'user', content: 'ship it' },
});

const fire = (ts: string, detail: string, overrides: Line = {}): Line => ({
  ts, rule_id: 'K1', hook: 'report-gate', outcome: 'warn', session: SESSION, detail, ...overrides,
});

function writeFires(sandbox: Sandbox, fires: Line[]): void {
  mkdirSync(join(sandbox.data, 'logs'), { recursive: true });
  writeFileSync(join(sandbox.data, 'logs', 'keel-fires.jsonl'), fires.map((line) => JSON.stringify(line) + '\n').join(''));
}

function stop(sandbox: Sandbox, lines: Line[], continuing = false): Run {
  const transcript = sandbox.mainTranscript();
  writeFileSync(transcript, lines.map((line) => JSON.stringify(line) + '\n').join(''));
  return sandbox.hook({
    session_id: SESSION, transcript_path: transcript, cwd: sandbox.home, permission_mode: 'default',
    hook_event_name: 'Stop', stop_hook_active: continuing, last_assistant_message: 'done',
  });
}

function blockReason(run: Run): string {
  assert.equal(run.rc, PASS, run.stderr);
  assert.equal(run.json.decision, 'block', run.stdout);
  return run.json.reason;
}

function assertSilent(run: Run): void {
  assert.equal(run.rc, PASS, run.stderr);
  assert.equal(run.stdout, '');
}

function sandboxFor(t: TestContext): Sandbox {
  return new Sandbox(t, DEFAULT_REGISTRY);
}

describe('StopRefusedEvidenceTest', () => {
  test('stop_blocks_withTheRefusal_whenAReviewWriteWasRefusedAfterTheOwnersPrompt', (t) => {
    const sandbox = sandboxFor(t);
    writeFires(sandbox, [fire('2026-12-01T10:05:00Z', REFUSAL)]);
    const reason = blockReason(stop(sandbox, [ownerPrompt()]));
    assert.ok(reason.startsWith('[K1] ship-gate:'), reason);
    assert.ok(reason.includes('fix_delta claims the high-only bar'), reason);
  });

  test('stop_logsOneShipGateBlock_whenItBlocksForRefusedWrites', (t) => {
    const sandbox = sandboxFor(t);
    writeFires(sandbox, [fire('2026-12-01T10:05:00Z', REFUSAL)]);
    blockReason(stop(sandbox, [ownerPrompt()]));
    const blocks = sandbox.fires('K1', 'block').filter((line) => line.hook === 'ship-gate');
    assert.equal(blocks.length, 1, JSON.stringify(blocks));
    assert.equal(blocks[0].session, SESSION);
    assert.equal(blocks[0].detail, '1 unsaved review evidence write(s) this turn');
  });

  test('stop_stillBlocks_whenOnlyNonOwnerEntriesFollowTheRefusal', (t) => {
    const sandbox = sandboxFor(t);
    writeFires(sandbox, [fire('2026-12-01T10:05:00Z', REFUSAL)]);
    const later = '2026-12-01T10:10:00.000Z';
    const reason = blockReason(stop(sandbox, [
      ownerPrompt(),
      { ...ownerPrompt(later), isSidechain: true },
      { ...ownerPrompt(later), origin: { kind: 'task-notification' } },
      { type: 'user', timestamp: later, message: { role: 'user', content: 'tool result' } },
      { type: 'user', timestamp: later, origin: 'human', message: { role: 'user', content: 'tool result' } },
      { type: 'assistant', timestamp: later, origin: { kind: 'human' }, message: { role: 'assistant', content: 'done' } },
    ]));
    assert.ok(reason.includes('fix_delta claims the high-only bar'), reason);
  });

  test('stop_isSilentAndSaysSo_whenTheFiresLogCannotBeRead', (t) => {
    const sandbox = sandboxFor(t);
    mkdirSync(join(sandbox.data, 'logs', 'keel-fires.jsonl'), { recursive: true });
    const run = stop(sandbox, [ownerPrompt()]);
    assertSilent(run);
    assert.ok(run.stderr.includes('refused review evidence at Stop not judged'), run.stderr);
  });

  test('stop_isSilentAndSaysSo_whenATranscriptLineCannotBeParsed', (t) => {
    const sandbox = sandboxFor(t);
    writeFires(sandbox, [fire('2026-12-01T10:05:00Z', REFUSAL)]);
    const transcript = sandbox.mainTranscript();
    writeFileSync(transcript, JSON.stringify(ownerPrompt()) + '\n' + '['.repeat(10050) + ']'.repeat(10050) + '\n');
    const run = sandbox.hook({
      session_id: SESSION, transcript_path: transcript, cwd: sandbox.home, permission_mode: 'default',
      hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'done',
    });
    assertSilent(run);
    assert.ok(run.stderr.includes('refused review evidence at Stop not judged'), run.stderr);
  });

  test('stop_blocksWithTheRefusalAndTheAdvisorReminderInOneMessage_whenBothFire', (t) => {
    const sandbox = sandboxFor(t);
    writeFires(sandbox, [fire('2026-12-01T10:05:00Z', REFUSAL)]);
    const reason = blockReason(stop(sandbox, [
      { type: 'attachment', attachment: { type: 'advisor_tool', available: true, model: 'claude-fable-5-2', toolChange: 'add' } },
      ownerPrompt(),
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Edit', input: {} }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }] } },
    ]));
    assert.ok(reason.includes('fix_delta claims the high-only bar'), reason);
    assert.ok(reason.includes(CALL_ADVISOR), reason);
  });

  test('stop_blocksWithTheRefusalAndTheUnreadyPushReminderInOneMessage_whenBothApply', (t) => {
    const sandbox = sandboxFor(t);
    const repo = sandbox.clone('acme', 'app');
    repo.branch('feature');
    repo.commit(LOGIC_WITH_TEST);
    sandbox.review(repo);
    writeFires(sandbox, [fire('2026-12-01T10:05:00Z', REFUSAL)]);
    const transcript = sandbox.mainTranscript();
    writeFileSync(transcript, JSON.stringify(ownerPrompt()) + '\n');
    const reason = blockReason(sandbox.hook({
      session_id: SESSION, transcript_path: transcript, cwd: repo.path, permission_mode: 'default',
      hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'done',
    }));
    assert.ok(reason.includes('fix_delta claims the high-only bar'), reason);
    assert.ok(reason.includes('no tests evidence'), reason);
  });

  test('stop_stillBlocks_whenAMalformedFiresLineComesBeforeTheRefusal', (t) => {
    const sandbox = sandboxFor(t);
    mkdirSync(join(sandbox.data, 'logs'), { recursive: true });
    writeFileSync(join(sandbox.data, 'logs', 'keel-fires.jsonl'), '{not json\n' + JSON.stringify(fire('2026-12-01T10:05:00Z', REFUSAL)) + '\n');
    const reason = blockReason(stop(sandbox, [ownerPrompt()]));
    assert.ok(reason.includes('fix_delta claims the high-only bar'), reason);
  });

  test('stop_stillBlocks_whenAFiresLineWithInvalidUtf8ComesBeforeTheRefusal', (t) => {
    const sandbox = sandboxFor(t);
    mkdirSync(join(sandbox.data, 'logs'), { recursive: true });
    const refusalLine = Buffer.from(JSON.stringify(fire('2026-12-01T10:05:00Z', REFUSAL)) + '\n');
    writeFileSync(join(sandbox.data, 'logs', 'keel-fires.jsonl'), Buffer.concat([Buffer.from([0xff, 0x0a]), refusalLine]));
    const reason = blockReason(stop(sandbox, [ownerPrompt()]));
    assert.ok(reason.includes('fix_delta claims the high-only bar'), reason);
  });

  test('stop_blocks_whenTheRefusalHasTheOwnersPromptTimestamp', (t) => {
    const sandbox = sandboxFor(t);
    writeFires(sandbox, [fire(PROMPT_TS, REFUSAL)]);
    blockReason(stop(sandbox, [ownerPrompt()]));
  });

  test('stop_isSilent_whenTheOwnersPromptTimestampIsNotAString', (t) => {
    const sandbox = sandboxFor(t);
    writeFires(sandbox, [fire('2026-12-01T10:05:00Z', REFUSAL)]);
    assertSilent(stop(sandbox, [ownerPrompt(2026 as unknown as string)]));
  });

  test('stop_doesNotReadTheFiresLog_whenTheOwnersPromptTimestampIsNotADate', (t) => {
    const sandbox = sandboxFor(t);
    mkdirSync(join(sandbox.data, 'logs', 'keel-fires.jsonl'), { recursive: true });
    const run = stop(sandbox, [ownerPrompt('not-a-date')]);
    assertSilent(run);
    assert.equal(run.stderr, '');
  });

  test('stop_isSilent_whenTheRefusalTextIsNotAReportGateWarn', (t) => {
    const sandbox = sandboxFor(t);
    writeFires(sandbox, [
      fire('2026-12-01T10:05:00Z', REFUSAL, { outcome: 'record' }),
      fire('2026-12-01T10:05:00Z', REFUSAL, { hook: 'ship-gate' }),
      fire('2026-12-01T10:05:00Z', REFUSAL, { detail: 3 }),
    ]);
    const run = stop(sandbox, [ownerPrompt()]);
    assertSilent(run);
    assert.equal(run.stderr, '');
  });

  for (const detail of [
    'keel evidence write-review did not run: TimeoutExpired',
    "keel evidence write-review skipped: the hook's 25 s evidence deadline passed",
    'KEEL-EVIDENCE line is not JSON',
  ]) {
    test(`stop_blocksWithTheCause_whenReportGateWarned: ${detail}`, (t) => {
      const sandbox = sandboxFor(t);
      writeFires(sandbox, [fire('2026-12-01T10:05:00Z', detail)]);
      const reason = blockReason(stop(sandbox, [ownerPrompt()]));
      assert.ok(reason.includes(detail), reason);
    });
  }

  test('stop_isSilent_whenTheRefusalCameBeforeTheOwnersLatestPrompt', (t) => {
    const sandbox = sandboxFor(t);
    writeFires(sandbox, [fire('2026-12-01T09:59:59Z', REFUSAL)]);
    assertSilent(stop(sandbox, [ownerPrompt()]));
  });

  test('stop_isSilent_whenTheRefusalBelongsToAnotherSession', (t) => {
    const sandbox = sandboxFor(t);
    writeFires(sandbox, [fire('2026-12-01T10:05:00Z', REFUSAL, { session: 's2' })]);
    assertSilent(stop(sandbox, [ownerPrompt()]));
  });

  test('stop_isSilent_whenTheReviewWasRecordedOrTheWarnIsNotARefusedWrite', (t) => {
    const sandbox = sandboxFor(t);
    writeFires(sandbox, [
      fire('2026-12-01T10:05:00Z', 'review evidence review-1', { outcome: 'record' }),
      fire('2026-12-01T10:06:00Z', 'findings log not written: disk full'),
    ]);
    assertSilent(stop(sandbox, [ownerPrompt()]));
  });

  test('stop_isSilent_whenTheHookAlreadyBlockedThisStop', (t) => {
    const sandbox = sandboxFor(t);
    writeFires(sandbox, [fire('2026-12-01T10:05:00Z', REFUSAL)]);
    assertSilent(stop(sandbox, [ownerPrompt()], true));
  });

  test('stop_isSilent_whenTheSessionHasNoFiresLog', (t) => {
    assertSilent(stop(sandboxFor(t), [ownerPrompt()]));
  });
});
