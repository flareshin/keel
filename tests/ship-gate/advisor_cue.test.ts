import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import { ADVISOR_CUE } from '../../hooks/ship-gate/advisor-cue.ts';
import { MAX_JSON_DEPTH } from '../../measure/lib/measurekit/json.ts';
import { iterRegistrations } from '../../measure/lib/measurekit/hook_settings.ts';
import { KEEL_HOME, Run, Sandbox } from './helpers.ts';

const ADVISOR_CUE_SCRIPT = join(KEEL_HOME, 'hooks', 'ship-gate', 'advisor-cue.ts');
const PENDING = 'toolu_pending';
const RULE = 'K1';
const WRITE_TOOLS_MATCHER = 'Bash|Edit|Write|NotebookEdit';

type Line = Record<string, unknown>;
type Call = { name: string; input?: Line; id?: string; sidechain?: boolean };

const advisorAvailable = (available = true): Line => ({
  type: 'attachment', attachment: { type: 'advisor_tool', available, model: 'claude-fable-5-2', toolChange: 'add' },
});
const ownerPrompt = (text = 'fix it', timestamp = '2026-12-17T10:00:00.000Z'): Line => ({
  type: 'user', origin: { kind: 'human' }, timestamp, message: { role: 'user', content: text },
});
const codeModeScript = (id: string): Line => assistant([{ name: 'REPL', input: { code: 'await edit(...)' }, id }]);
const unrelated = (count: number): Line[] => Array.from({ length: count }, (_unused, index) => ({
  type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_r${index}`, content: 'x'.repeat(5000) }] },
}));
const assistant = (calls: Call[]): Line => ({
  type: 'assistant', isSidechain: calls.some((call) => call.sidechain === true),
  message: {
    role: 'assistant',
    content: calls.map((call, index) => ({ type: 'tool_use', id: call.id ?? `toolu_${index}`, name: call.name, input: call.input ?? {} })),
  },
});
const advisorCall = (): Line => ({
  type: 'assistant',
  message: { role: 'assistant', content: [{ type: 'server_tool_use', id: 'srvtoolu_1', name: 'advisor', input: {} }] },
});
const edit = (path = 'src/app.ts', id?: string): Call => ({ name: 'Edit', input: { file_path: path, old_string: 'a', new_string: 'b' }, id });
const bash = (command: string, id?: string): Call => ({ name: 'Bash', input: { command }, id });

function preToolUse(sandbox: Sandbox, lines: Line[], call: Call, extra: Line = {}): Run {
  const transcript = sandbox.mainTranscript();
  writeFileSync(transcript, lines.map((line) => JSON.stringify(line) + '\n').join(''));
  return runCue(sandbox, {
    session_id: 's1', transcript_path: transcript, cwd: sandbox.home, permission_mode: 'default', hook_event_name: 'PreToolUse',
    tool_name: call.name, tool_input: call.input ?? {}, tool_use_id: call.id ?? PENDING, ...extra,
  });
}

function runCue(sandbox: Sandbox, payload: Line): Run {
  const completed = spawnSync(process.execPath, [ADVISOR_CUE_SCRIPT], { input: JSON.stringify(payload), encoding: 'utf8', env: sandbox.env });
  return new Run(completed.status ?? -1, completed.stdout, completed.stderr);
}

function assertCued(sandbox: Sandbox, run: Run, firesSoFar = 1): void {
  assert.equal(run.rc, 0, run.stderr);
  assert.deepEqual(run.json, { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: ADVISOR_CUE } });
  assert.equal(sandbox.fires(RULE, 'warn').length, firesSoFar, JSON.stringify(sandbox.fires()));
}

function assertSilent(sandbox: Sandbox, run: Run, firesSoFar = 0): void {
  assert.deepEqual([run.rc, run.stdout, run.stderr], [0, '', '']);
  assert.equal(sandbox.fires().length, firesSoFar, JSON.stringify(sandbox.fires()));
}

function sandboxFor(t: TestContext): Sandbox {
  return new Sandbox(t);
}

const UNADVISED_TURN = [advisorAvailable(), ownerPrompt()];

describe('AdvisorCueTest', () => {
  test('preToolUse_cuesOnce_onTheTurnsFirstNonScratchEdit_beforeTheAdvisorIsCalled', (t) => {
    const sandbox = sandboxFor(t);
    assertCued(sandbox, preToolUse(sandbox, [...UNADVISED_TURN, assistant([{ name: 'Read' }])], edit()));
    assert.equal(ADVISOR_CUE, '[K1] ship-gate: advisor not called yet this turn; call advisor() before writing the deliverable.');
    assert.equal(sandbox.fires(RULE, 'warn')[0].hook, 'ship-gate');
  });

  test('preToolUse_cues_whenThePendingCallIsAlreadyInTheTranscript', (t) => {
    const sandbox = sandboxFor(t);
    assertCued(sandbox, preToolUse(sandbox, [...UNADVISED_TURN, assistant([edit('src/app.ts', PENDING)])], edit()));
  });

  test('preToolUse_cuesOnlyTheFirstOfTwoParallelWrites', (t) => {
    const parallel = [...UNADVISED_TURN, assistant([edit('src/a.ts', 'toolu_a'), { name: 'Write', input: { file_path: 'src/b.ts' }, id: 'toolu_b' }])];
    const first = sandboxFor(t);
    assertCued(first, preToolUse(first, parallel, edit('src/a.ts', 'toolu_a')));
    const second = sandboxFor(t);
    assertSilent(second, preToolUse(second, parallel, { name: 'Write', input: { file_path: 'src/b.ts' }, id: 'toolu_b' }));
  });

  test('preToolUse_staysSilent_onALaterWriteInTheSameTurn', (t) => {
    const sandbox = sandboxFor(t);
    assertSilent(sandbox, preToolUse(sandbox, [...UNADVISED_TURN, assistant([edit('src/a.ts', 'toolu_a')])], edit('src/b.ts')));
    assertSilent(sandbox, preToolUse(sandbox, [...UNADVISED_TURN, assistant([bash("sed -i '' s/a/b/ src/a.ts", 'toolu_a')])], edit()));
  });

  test('preToolUse_cuesAgain_inTheNextOwnerTurn', (t) => {
    const sandbox = sandboxFor(t);
    const lines = [...UNADVISED_TURN, assistant([edit('src/a.ts', 'toolu_a')]), ownerPrompt('and now the docs')];
    assertCued(sandbox, preToolUse(sandbox, lines, edit('docs/a.md')));
  });

  test('preToolUse_cuesOnce_whenTheTurnsWritesRunInsideOneCodeModeScript_thatTheTranscriptDoesNotShowYet', (t) => {
    const sandbox = sandboxFor(t);
    const lines = [...UNADVISED_TURN, codeModeScript('toolu_repl')];
    assertCued(sandbox, preToolUse(sandbox, lines, edit('src/a.ts', 'toolu_nested_1')));
    assertSilent(sandbox, preToolUse(sandbox, lines, { name: 'Write', input: { file_path: 'src/b.ts' }, id: 'toolu_nested_2' }), 1);
    const nextPrompt = ownerPrompt('next', new Date(Date.now() + 2000).toISOString());
    assertCued(sandbox, preToolUse(sandbox, [...lines, nextPrompt, codeModeScript('toolu_repl_2')], edit('src/c.ts', 'toolu_nested_3')), 2);
  });

  test('preToolUse_findsTheAdvisorAttachment_farBeforeTheOwnersPrompt_orInsideTheTurn', (t) => {
    const sandbox = sandboxFor(t);
    assertCued(sandbox, preToolUse(sandbox, [advisorAvailable(), ...unrelated(400), ownerPrompt()], edit()));
    const later = sandboxFor(t);
    assertCued(later, preToolUse(later, [ownerPrompt(), advisorAvailable()], edit()));
    const withdrawn = sandboxFor(t);
    assertSilent(withdrawn, preToolUse(withdrawn, [advisorAvailable(), ...unrelated(400), advisorAvailable(false), ownerPrompt()], edit()));
  });

  test('preToolUse_cuesOnABashCommandThatWritesAFile', (t) => {
    const sandbox = sandboxFor(t);
    assertCued(sandbox, preToolUse(sandbox, UNADVISED_TURN, bash('cat > src/app.ts <<EOF\nx\nEOF')));
  });

  test('preToolUse_staysSilent_forABashCommandThatOnlyReads', (t) => {
    const sandbox = sandboxFor(t);
    assertSilent(sandbox, preToolUse(sandbox, UNADVISED_TURN, bash('git log --oneline -5 | head')));
  });

  test('preToolUse_staysSilent_forScratchWrites_andDoesNotCountThemAsTheFirstWrite', (t) => {
    const sandbox = sandboxFor(t);
    assertSilent(sandbox, preToolUse(sandbox, UNADVISED_TURN, { name: 'Write', input: { file_path: '/private/tmp/session/notes.md' } }));
    assertSilent(sandbox, preToolUse(sandbox, UNADVISED_TURN, bash('echo x > /tmp/notes.md')));
    const afterScratch = [...UNADVISED_TURN, assistant([{ name: 'Write', input: { file_path: '/tmp/notes.md' }, id: 'toolu_a' }])];
    assertCued(sandbox, preToolUse(sandbox, afterScratch, edit()));
  });

  test('preToolUse_staysSilent_onceTheAdvisorWasCalledThisTurn', (t) => {
    const sandbox = sandboxFor(t);
    assertSilent(sandbox, preToolUse(sandbox, [...UNADVISED_TURN, advisorCall()], edit()));
  });

  test('preToolUse_cues_whenTheOnlyAdvisorCallCameBeforeTheOwnersLatestPrompt', (t) => {
    const sandbox = sandboxFor(t);
    assertCued(sandbox, preToolUse(sandbox, [advisorAvailable(), ownerPrompt('first'), advisorCall(), ownerPrompt('second')], edit()));
  });

  test('preToolUse_staysSilent_whenTheAdvisorIsNotAvailable', (t) => {
    const sandbox = sandboxFor(t);
    assertSilent(sandbox, preToolUse(sandbox, [ownerPrompt()], edit()));
    assertSilent(sandbox, preToolUse(sandbox, [advisorAvailable(), advisorAvailable(false), ownerPrompt()], edit()));
  });

  test('preToolUse_staysSilent_whenNoOwnerPromptIsRecorded', (t) => {
    const sandbox = sandboxFor(t);
    assertSilent(sandbox, preToolUse(sandbox, [advisorAvailable()], edit()));
  });

  test('preToolUse_staysSilent_forASubagentsWrite_againstAnUnadvisedMainTranscript', (t) => {
    const sandbox = sandboxFor(t);
    assertSilent(sandbox, preToolUse(sandbox, UNADVISED_TURN, edit(), { agent_id: 'ag1', agent_type: 'worker' }));
  });

  test('preToolUse_ignoresSubagentWritesInTheMainTranscript', (t) => {
    const sandbox = sandboxFor(t);
    const lines = [...UNADVISED_TURN, assistant([{ ...edit('src/a.ts', 'toolu_a'), sidechain: true }])];
    assertCued(sandbox, preToolUse(sandbox, lines, edit()));
  });

  test('skillShellCommand_staysSilent', (t) => {
    const sandbox = sandboxFor(t);
    assertSilent(sandbox, preToolUse(sandbox, UNADVISED_TURN, bash('echo x > src/app.ts'), { hook_event_name: 'PreSkillShellCommand' }));
  });

  test('preToolUse_staysSilentWithoutStderr_whenTheTranscriptCannotBeRead', (t) => {
    const sandbox = sandboxFor(t);
    assertSilent(sandbox, preToolUse(sandbox, UNADVISED_TURN, edit(), { transcript_path: join(sandbox.root, 'missing.jsonl') }));
  });

  test('preToolUse_passesAndRecordsAK1Error_whenATurnLineNestsPastTheJsonDepthLimit', (t) => {
    const sandbox = sandboxFor(t);
    const transcript = sandbox.mainTranscript();
    const deep = '['.repeat(MAX_JSON_DEPTH + 1) + ']'.repeat(MAX_JSON_DEPTH + 1);
    writeFileSync(transcript, UNADVISED_TURN.map((line) => JSON.stringify(line) + '\n').join('') + `{"type":"user","deep":${deep}}\n`);

    const run = runCue(sandbox, {
      session_id: 's1', transcript_path: transcript, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: edit().input, tool_use_id: PENDING,
    });

    assert.deepEqual([run.rc, run.stdout], [0, '']);
    assert.deepEqual(
      sandbox.fires().map((fire) => [fire.rule_id, fire.outcome, fire.detail]),
      [[RULE, 'error', `RecursionError: JSON nesting is deeper than ${MAX_JSON_DEPTH} levels`]],
    );
  });

  test('malformedPayload_passesWithoutOutput', (t) => {
    const sandbox = sandboxFor(t);
    const completed = spawnSync(process.execPath, [ADVISOR_CUE_SCRIPT], { input: 'not json', encoding: 'utf8', env: sandbox.env });
    assert.deepEqual([completed.status, completed.stdout], [0, '']);
  });

  for (const file of ['hooks/hooks.json', 'settings/core.json']) {
    test(`registration_in_${file}_runsTheCueOnWritingTools_andFailsOpen`, () => {
      const registrations = iterRegistrations(JSON.parse(readFileSync(join(KEEL_HOME, file), 'utf8')).hooks)
        .filter((registration) => registration.hookName === 'advisor-cue');
      assert.deepEqual(registrations.map((registration) => [registration.event, registration.matcher]), [['PreToolUse', WRITE_TOOLS_MATCHER]]);
      assert.equal(registrations[0]!.hook['onFailure'], undefined);
    });
  }
});
