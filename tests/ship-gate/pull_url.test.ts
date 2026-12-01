import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { parsePullRequestUrl } from '../../hooks/ship-gate/pull-url.ts';

function repoAndNumber(text: string): [string, string] | null {
  const pull = parsePullRequestUrl(text);
  return pull === null ? null : [pull.repo, pull.number];
}

describe('PullRequestUrlTest', () => {
  test('readsEverySpellingThatGhResolvesToThePullRequest', () => {
    for (const text of ['https://github.com/cli/cli/pull/1', 'HTTPS://github.com/cli/cli/pull/1', 'http://github.com/cli/cli/pull/1',
      'https://github.com/cli/%63li/pull/1', 'https://github.com/cli%2Fcli/pull/1', 'https://github.com/cli/cli%2Fpull/1',
      'https://github.com/cli/cli/pull/1/../../../../other/repo', 'https://github.com/cli/cli/pull/1files',
      'https://github.com/cli/cli/pull/1?x=1#y', 'https:/cli/cli/pull/1', 'https://user@github.com:443/cli/cli/pull/1',
      'https://github.com/cli/cli/pull/1%3F']) {
      assert.deepEqual(repoAndNumber(text), ['cli/cli', '1'], text);
    }
  });

  test('keepsTheDigitsAsWritten_andTheTailAfterThem', () => {
    assert.deepEqual(parsePullRequestUrl('https://github.com/acme/app/pull/007/files?w=1'),
      { authority: 'github.com', repo: 'acme/app', number: '007', tail: '/files' });
  });

  test('readsNoPullRequest_whereGhFallsBackToTheSelectorAsABranch', () => {
    for (const text of ['https://github.com/cli%2Fcli/x/pull/1', 'https://github.com/cli/cli/pull/١', 'https:github.com/cli/cli/pull/1',
      'ftp://github.com/cli/cli/pull/1', 'https://github.com/cli/cli/pull/1%0A', 'https://github.com/cli/cli/pull/1%zz',
      'https://github.com/cli/cli/pull/1\t', 'https://github.com/cli/cli/pull/1\u007f', 'https://github.com/cli/cli/issues/1', 'github.com/cli/cli/pull/1', '7', '']) {
      assert.equal(parsePullRequestUrl(text), null, JSON.stringify(text));
    }
  });
});
