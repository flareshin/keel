import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import { AUTO_MERGE_TOOL, GIT_HOSTING_WRITE_MATCHER, MCP_WRITE_MATCHER } from '../../hooks/ship-gate/mcp-writes.ts';
import { TERMINAL_TOOL } from '../../hooks/lib/hookkit/protocol.ts';
import { buildFiles } from '../../codex/lib/install.ts';
import { KEEL_HOME, Sandbox } from './helpers.ts';

const GATED_AND_LIB = ['acme/app\tcode\tmain\tacme\trequired', 'acme/lib\toff\tmain\t-\tnone'];
const ONLY_LIB = ['acme/lib\toff\tmain\t-\tnone'];
const PLUGIN_ROOT = '${CLAUDE_PLUGIN_ROOT}';
const CODEX_HOOK = join(KEEL_HOME, 'codex', 'hooks', 'pre-tool-use.ts');
const CODEX_SHELL_AND_EDIT_MATCHER = 'Bash|apply_patch|Edit|Write';

function toolNames(expect: string): string[] {
  const rows = readFileSync(join(KEEL_HOME, 'tests', 'fixtures', 'mcp-tool-names.tsv'), 'utf8').trimEnd().split('\n').slice(1);
  return rows.map((row) => row.split('\t')).filter((cells) => cells[1] === expect).map((cells) => cells[0]!);
}

function matchesLikeClaudeCode(matcher: string, toolName: string): boolean {
  return new RegExp(matcher).test(toolName);
}

function mcpPayload(sandbox: Sandbox, toolName: string, toolInput: Record<string, unknown>, cwd = '/'): any {
  return {
    session_id: 's1', transcript_path: sandbox.mainTranscript('s1'), cwd, permission_mode: 'default',
    hook_event_name: 'PreToolUse', tool_name: toolName, tool_input: toolInput, tool_use_id: 'tu1',
  };
}

function shipGateRegistrations(file: string): Array<{ matcher: string; hook: Record<string, unknown> }> {
  const hooks = JSON.parse(readFileSync(join(KEEL_HOME, file), 'utf8')).hooks.PreToolUse as Array<{ matcher: string; hooks: Array<Record<string, unknown>> }>;
  return hooks.flatMap((entry) => entry.hooks.filter((hook) => String(hook['command']).endsWith('/hooks/ship-gate/ship-gate.ts'))
    .map((hook) => ({ matcher: entry.matcher, hook })));
}

function gatedSandbox(t: TestContext, registry = GATED_AND_LIB): Sandbox {
  return new Sandbox(t, registry);
}

describe('McpWriteMatcherTest', () => {
  test('everyGitHostingWriteInTheFixture_matchesTheRegisteredMatcher', () => {
    assert.deepEqual(toolNames('gate').filter((name) => !matchesLikeClaudeCode(MCP_WRITE_MATCHER, name)), []);
  });

  test('theOwnersOtherMcpToolsAndBuiltIns_doNotMatch', () => {
    assert.deepEqual(toolNames('pass').filter((name) => matchesLikeClaudeCode(MCP_WRITE_MATCHER, name)), []);
  });

  test('aWriteNameInsideALongerToolName_doesNotMatch', () => {
    for (const name of ['mcp__github__merge_pull_request_status', 'mcp__x__create_branch_protection', 'xmcp__github__push_files', 'mcp__github__unmerge_pull_request']) {
      assert.equal(matchesLikeClaudeCode(MCP_WRITE_MATCHER, name), false, name);
    }
  });

  for (const file of ['settings/core.json', 'hooks/hooks.json']) {
    test(`${file}_registersShipGateOnTheMcpWriteMatcher_failClosed`, () => {
      const mcp = shipGateRegistrations(file).filter((registration) => registration.matcher !== 'Bash');
      assert.deepEqual(mcp.map((registration) => registration.matcher), [MCP_WRITE_MATCHER]);
      assert.equal(mcp[0]!.hook['onFailure'], 'block');
      const bash = shipGateRegistrations(file).filter((registration) => registration.matcher === 'Bash');
      assert.equal(mcp[0]!.hook['timeout'], bash[0]!.hook['timeout']);
    });
  }

  test('pluginAndLinkRegistrations_runTheSameCommand', () => {
    const link = shipGateRegistrations('settings/core.json').map((registration) => String(registration.hook['command']).replaceAll('{{KEEL}}', PLUGIN_ROOT));
    const plugin = shipGateRegistrations('hooks/hooks.json').map((registration) => String(registration.hook['command']));
    assert.deepEqual(plugin, link);
  });
});

describe('McpWriteGateTest', () => {
  test('mergeOfAGatedRepo_isDenied_withTheGhCommandForTheOwner', (t) => {
    const sandbox = gatedSandbox(t);
    const run = sandbox.hook(mcpPayload(sandbox, 'mcp__github__merge_pull_request', { owner: 'Acme', repo: 'App', pullNumber: 7, merge_method: 'squash' }));
    assert.equal(run.rc, 2, run.stderr);
    assert.ok(run.stderr.startsWith('[F-irreversible] ship-gate: '), run.stderr);
    assert.ok(run.stderr.includes('acme/app'), run.stderr);
    assert.ok(run.stderr.trimEnd().endsWith('Run it yourself in your terminal: gh pr merge 7 --repo acme/app --squash'), run.stderr);
    assert.deepEqual(sandbox.fires('F-irreversible', 'deny').map((fire) => fire.repo), ['acme/app']);
  });

  test('mergeWithNoMethod_namesGhsDefaultMergeCommit', (t) => {
    const sandbox = gatedSandbox(t);
    const run = sandbox.hook(mcpPayload(sandbox, 'mcp__github__merge_pull_request', { owner: 'acme', repo: 'app', pullNumber: 7 }));
    assert.ok(run.stderr.trimEnd().endsWith('Run it yourself in your terminal: gh pr merge 7 --repo acme/app --merge'), run.stderr);
  });

  test('updateBranchOfAGatedRepo_namesGhPrUpdateBranch', (t) => {
    const sandbox = gatedSandbox(t);
    const run = sandbox.hook(mcpPayload(sandbox, 'mcp__github__update_pull_request_branch', { owner: 'acme', repo: 'app', pullNumber: 7 }));
    assert.equal(run.rc, 2, run.stderr);
    assert.ok(run.stderr.trimEnd().endsWith('Run it yourself in your terminal: gh pr update-branch 7 --repo acme/app'), run.stderr);
  });

  test('pushAndRefWritesToAGatedRepo_areDenied_andAskTheUser', (t) => {
    const sandbox = gatedSandbox(t);
    for (const [tool, input] of [
      ['mcp__github__push_files', { owner: 'acme', repo: 'app', branch: 'main', files: [], message: 'x' }],
      ['mcp__github__create_or_update_file', { owner: 'acme', repo: 'app', branch: 'main', path: 'a.py', content: 'x', message: 'x' }],
      ['mcp__github__create_branch', { owner: 'acme', repo: 'app', branch: 'b' }],
      ['mcp__gitlab__merge_merge_request', { project_id: 'acme/app', merge_request_iid: 3 }],
      ['mcp__github__merge_pull_request', { owner: 'acme', repo: 'app', pullNumber: '7; rm -rf /' }],
    ] as const) {
      const run = sandbox.hook(mcpPayload(sandbox, tool, input));
      assert.equal(run.rc, 2, `${tool}: ${run.stderr}`);
      assert.ok(run.stderr.trimEnd().endsWith('Stop and ask the user.'), `${tool}: ${run.stderr}`);
    }
  });

  test('writesToAnUngatedRepo_pass', (t) => {
    const sandbox = gatedSandbox(t);
    for (const tool of ['mcp__github__merge_pull_request', 'mcp__github__push_files', 'mcp__github__delete_file']) {
      const run = sandbox.hook(mcpPayload(sandbox, tool, { owner: 'acme', repo: 'lib', pullNumber: 7, branch: 'main' }));
      assert.equal(run.rc, 0, `${tool}: ${run.stderr}`);
    }
    assert.deepEqual(sandbox.fires('F-irreversible', 'deny'), []);
  });

  test('aWriteThatNamesNoRepo_isDeniedWhileAnyRepoIsGated_andPassesWhenNoneIs', (t) => {
    const unnamed = [{}, { owner: 'acme' }, { owner: 'acme', repo: 7 }, { project_id: 42 }, { owner: '', repo: 'app' }];
    const gated = gatedSandbox(t);
    for (const input of unnamed) {
      const run = gated.hook(mcpPayload(gated, 'mcp__github__push_files', input));
      assert.equal(run.rc, 2, `${JSON.stringify(input)}: ${run.stderr}`);
      assert.ok(run.stderr.includes('cannot name'), run.stderr);
    }
    const ungated = gatedSandbox(t, ONLY_LIB);
    for (const input of unnamed) assert.equal(ungated.hook(mcpPayload(ungated, 'mcp__github__push_files', input)).rc, 0, JSON.stringify(input));
  });

  test('aBrokenRegistry_failsClosed', (t) => {
    const sandbox = gatedSandbox(t);
    sandbox.writeRegistry(['acme/app\tmaybe\tmain\tacme\trequired']);
    const run = sandbox.hook(mcpPayload(sandbox, 'mcp__github__merge_pull_request', { owner: 'acme', repo: 'lib', pullNumber: 7 }));
    assert.equal(run.rc, 2, run.stderr);
    assert.ok(run.stderr.includes('failing closed'), run.stderr);
  });

  test('aTruncatedMcpPayload_failsClosed', (t) => {
    const sandbox = gatedSandbox(t);
    const run = sandbox.hookRaw('{"hook_event_name": "PreToolUse", "tool_name": "mcp__github__create_branch", "tool_input": {"owner": "acme"');
    assert.equal(run.rc, 2, run.stderr);
  });

  test('anMcpToolOutsideTheMatcher_passesEvenIfRouted', (t) => {
    const sandbox = gatedSandbox(t);
    const run = sandbox.hook(mcpPayload(sandbox, 'mcp__notion__notion-update-page', { owner: 'acme', repo: 'app' }));
    assert.equal(run.rc, 0, run.stderr);
  });
});

describe('McpMethodSelectedWriteTest', () => {
  test('aGiteaPullRequestWriteThatMergesOrUpdatesTheBranch_isDenied', (t) => {
    const sandbox = gatedSandbox(t);
    for (const input of [{ method: 'merge' }, { method: 'update_branch' }, {}, { method: 'squash_everything' }]) {
      const run = sandbox.hook(mcpPayload(sandbox, 'mcp__gitea__pull_request_write', { owner: 'acme', repo: 'app', pull_number: 7, ...input }));
      assert.equal(run.rc, 2, JSON.stringify(input) + run.stderr);
      assert.ok(run.stderr.trimEnd().endsWith('Stop and ask the user.'), run.stderr);
    }
  });

  test('aGiteaPullRequestWriteThatWritesNoRef_passes', (t) => {
    const sandbox = gatedSandbox(t);
    for (const method of ['create', 'update', 'close', 'reopen', 'add_reviewers', 'remove_reviewers']) {
      const run = sandbox.hook(mcpPayload(sandbox, 'mcp__gitea__pull_request_write', { owner: 'acme', repo: 'app', method, head: 'f', base: 'main' }));
      assert.equal(run.rc, 0, method + run.stderr);
    }
  });

  test('aGiteaBranchOrTagWrite_isDenied_whateverTheMethod', (t) => {
    const sandbox = gatedSandbox(t);
    for (const [tool, method] of [['mcp__gitea__branch_write', 'create'], ['mcp__gitea__branch_write', 'rename'], ['mcp__gitea__tag_write', 'delete']]) {
      const run = sandbox.hook(mcpPayload(sandbox, tool!, { owner: 'acme', repo: 'app', method, branch: 'b', tag_name: 'v1' }));
      assert.equal(run.rc, 2, `${tool} ${method} ${run.stderr}`);
    }
  });
});

describe('McpAutoMergeTest', () => {
  test('enablingAutoMergeOnAGatedRepo_isDenied_withTheGhCommand', (t) => {
    const sandbox = gatedSandbox(t);
    const run = sandbox.hook(mcpPayload(sandbox, 'mcp__ccd_pr__set_auto_merge', { enabled: true, url: 'https://github.com/Acme/App/pull/7' }));
    assert.equal(run.rc, 2, run.stderr);
    assert.ok(run.stderr.trimEnd().endsWith('Run it yourself in your terminal: gh pr merge 7 --repo acme/app --auto --squash'), run.stderr);
  });

  test('aMergeMethodIsCarriedIntoTheCommand', (t) => {
    const sandbox = gatedSandbox(t);
    const run = sandbox.hook(mcpPayload(sandbox, 'mcp__ccd_pr__set_auto_merge', { enabled: true, merge_method: 'rebase', url: 'https://github.com/acme/app/pull/7' }));
    assert.ok(run.stderr.trimEnd().endsWith('gh pr merge 7 --repo acme/app --auto --rebase'), run.stderr);
  });

  test('disablingAutoMerge_orAnUngatedRepo_passes', (t) => {
    const sandbox = gatedSandbox(t);
    assert.equal(sandbox.hook(mcpPayload(sandbox, 'mcp__ccd_pr__set_auto_merge', { enabled: false, url: 'https://github.com/acme/app/pull/7' })).rc, 0);
    assert.equal(sandbox.hook(mcpPayload(sandbox, 'mcp__ccd_pr__set_auto_merge', { enabled: true, url: 'https://github.com/acme/lib/pull/7' })).rc, 0);
  });

  test('anEnabledValueThatIsNotFalse_orAUrlThatNamesNoPr_isDenied', (t) => {
    const sandbox = gatedSandbox(t);
    for (const input of [{ url: 'https://github.com/acme/app/pull/7' }, { enabled: 'false', url: 'https://github.com/acme/app/pull/7' },
      { enabled: true, url: 'https://github.com/acme/app' }, { enabled: true }]) {
      assert.equal(sandbox.hook(mcpPayload(sandbox, 'mcp__ccd_pr__set_auto_merge', input)).rc, 2, JSON.stringify(input));
    }
  });
  test('aUrlSpelledOtherThanTheCanonicalPullUrl_isJudgedAsNamingNoRepo', (t) => {
    const sandbox = gatedSandbox(t);
    for (const url of ['HTTPS://github.com/acme/lib/pull/7', 'https://github.com/acme/%6Cib/pull/7', 'https://github.com/acme/lib/pull/7/files',
      'https://github.com/acme/lib/pull/07', 'https://github.com/acme/lib/pull/7?x=1', 'http://github.com/acme/lib/pull/7',
      'https://github.com/acme/l!b/pull/7', 'https://github.com/acme/lib', 'https://github.com\\acme\\lib\\pull\\7/x/y/pull/1',
      'https://user@github.com/acme/lib/pull/7']) {
      const run = sandbox.hook(mcpPayload(sandbox, 'mcp__ccd_pr__set_auto_merge', { enabled: true, url }));
      assert.equal(run.rc, 2, url);
      assert.ok(run.stderr.includes('a repo the gate cannot name'), `${url}: ${run.stderr}`);
    }
    assert.equal(sandbox.hook(mcpPayload(sandbox, 'mcp__ccd_pr__set_auto_merge', { enabled: true, url: 'https://github.com/acme/lib/pull/7/' })).rc, 0);
  });
});

describe('McpTerminalTest', () => {
  test('aPushTypedIntoTheTerminal_isJudgedLikeBash', (t) => {
    const sandbox = gatedSandbox(t);
    const repo = sandbox.clone('acme', 'app');
    repo.branch('feature');
    repo.commit({ 'src/a.py': 'print(1)\n' });
    const viaBash = sandbox.push(repo, 'git push origin feature');
    const viaTerminal = sandbox.hook(mcpPayload(sandbox, 'mcp__terminal__run_in_terminal', { command: 'git push origin feature', cwd: repo.path }));
    assert.equal(viaBash.rc, 2, viaBash.stderr);
    assert.equal(viaTerminal.rc, 2, viaTerminal.stderr);
    assert.equal(viaTerminal.stderr.split('\n')[0], viaBash.stderr.split('\n')[0]);
  });

  test('theTerminalCwdDecidesTheRepo_notTheSessionCwd', (t) => {
    const sandbox = gatedSandbox(t);
    const gated = sandbox.clone('acme', 'app');
    const lib = sandbox.clone('acme', 'lib');
    gated.branch('feature');
    gated.commit({ 'src/a.py': 'print(1)\n' });
    const run = sandbox.hook(mcpPayload(sandbox, 'mcp__terminal__run_in_terminal', { command: 'git push origin feature', cwd: gated.path }, lib.path));
    assert.equal(run.rc, 2, run.stderr);
  });

  test('aPushTypedIntoTheTerminal_failsClosed_onAnInternalError', (t) => {
    const sandbox = gatedSandbox(t);
    const lib = sandbox.clone('acme', 'lib');
    sandbox.makeLogsUnwritable();
    const push = sandbox.hook(mcpPayload(sandbox, 'mcp__terminal__run_in_terminal', { command: 'git push origin main', cwd: lib.path }));
    assert.equal(push.rc, 2, push.stderr + push.stdout);
    assert.ok(push.stderr.includes('failing closed'), push.stderr);
    const dev = sandbox.hook(mcpPayload(sandbox, 'mcp__terminal__run_in_terminal', { command: 'npm run dev', cwd: lib.path }));
    assert.equal(dev.rc, 0, dev.stderr + dev.stdout);
  });

  test('aCommandThatNeitherPushesNorMerges_passes', (t) => {
    const sandbox = gatedSandbox(t);
    const repo = sandbox.clone('acme', 'app');
    assert.equal(sandbox.hook(mcpPayload(sandbox, 'mcp__terminal__run_in_terminal', { command: 'npm run dev', cwd: repo.path })).rc, 0);
  });
});

describe('CodexMcpWriteTest', () => {
  function codexPreToolUse(): Array<{ matcher: string; hooks: Array<Record<string, unknown>> }> {
    const files = buildFiles('/codex', '/overlay', '/data', '/agents');
    const hooks = JSON.parse(String(files.get('/codex/hooks.json')!.content));
    return hooks.hooks.PreToolUse;
  }

  function runCodexHook(sandbox: Sandbox, payload: unknown): { rc: number; stdout: string; stderr: string } {
    const completed = spawnSync(process.execPath, [CODEX_HOOK], { input: JSON.stringify(payload), encoding: 'utf8', env: sandbox.env });
    return { rc: completed.status ?? -1, stdout: completed.stdout, stderr: completed.stderr };
  }

  function codexDecision(run: { stdout: string }): Record<string, string> | null {
    return run.stdout.trim() === '' ? null : JSON.parse(run.stdout).hookSpecificOutput;
  }

  test('theCodexHooksFile_registersTheAdapterOnTheGitHostingWriteMatcher_beside_theShellAndEditGroup', () => {
    const groups = codexPreToolUse();
    assert.deepEqual(groups.map((group) => group.matcher), [CODEX_SHELL_AND_EDIT_MATCHER, GIT_HOSTING_WRITE_MATCHER]);
    assert.deepEqual(groups[1]!.hooks, groups[0]!.hooks);
  });

  test('everyGitHostingWriteInTheFixture_matchesTheCodexMatcher_andNoOtherToolDoes', () => {
    const claudeOnly = [AUTO_MERGE_TOOL, TERMINAL_TOOL];
    assert.deepEqual(toolNames('gate').filter((name) => !matchesLikeClaudeCode(GIT_HOSTING_WRITE_MATCHER, name)), claudeOnly);
    assert.deepEqual(toolNames('pass').filter((name) => matchesLikeClaudeCode(GIT_HOSTING_WRITE_MATCHER, name)), []);
  });

  test('theCodexMatchers_stayInsideWhatRustRegexAndTheExactListAccept', () => {
    assert.doesNotMatch(GIT_HOSTING_WRITE_MATCHER, /\(\?[=!<]|\\[1-9]|\\k</);
    assert.match(CODEX_SHELL_AND_EDIT_MATCHER, /^[A-Za-z0-9_|]+$/);
  });

  test('aMergeOfAGatedRepoThroughCodex_isDenied_byShipGate', (t) => {
    const sandbox = gatedSandbox(t);
    const run = runCodexHook(sandbox, mcpPayload(sandbox, 'mcp__github__merge_pull_request', { owner: 'acme', repo: 'app', pullNumber: 7 }));
    assert.equal(run.rc, 0, run.stderr);
    const decision = codexDecision(run);
    assert.equal(decision?.['permissionDecision'], 'deny', run.stdout);
    assert.ok(decision!['permissionDecisionReason']!.startsWith('keel Codex guard: [F-irreversible] ship-gate: '), run.stdout);
    assert.ok(decision!['permissionDecisionReason']!.includes('gh pr merge 7 --repo acme/app --merge'), run.stdout);
  });

  test('aWriteToAnUngatedRepoThroughCodex_passes_evenWhenCwdIsTheHomeHoldingTheSessionRecords', (t) => {
    const sandbox = gatedSandbox(t, ONLY_LIB);
    const run = runCodexHook(sandbox, mcpPayload(sandbox, 'mcp__github__push_files', { owner: 'acme', repo: 'lib' }, sandbox.home));
    assert.equal(run.rc, 0, run.stderr);
    assert.equal(codexDecision(run), null, run.stdout);
  });

  test('anMcpWriteThroughCodexWhoseArgumentsAreNotAnObject_isDenied', (t) => {
    const sandbox = gatedSandbox(t, ONLY_LIB);
    const run = runCodexHook(sandbox, { ...mcpPayload(sandbox, 'mcp__github__push_files', {}), tool_input: 'not json' });
    assert.equal(codexDecision(run)?.['permissionDecision'], 'deny', run.stdout);
  });
});
