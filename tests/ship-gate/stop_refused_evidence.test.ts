import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import { DEFAULT_REGISTRY, Sandbox } from './helpers.ts';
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
