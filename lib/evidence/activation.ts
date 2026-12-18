import { buildChains } from './chain.ts';
import type { Chain } from './chain.ts';
import * as env from './env.ts';
import * as gitcmd from './gitcmd.ts';
import * as registry from './registry.ts';
import * as store from './store.ts';
import { TimeoutExpired } from '../../measure/lib/measurekit/timeout.ts';
import * as verify from './verify.ts';

export function approvedFastForward(repo: string, target: unknown): boolean {
  if (!env.isSha(target)) return false;
  try {
    const key = registry.originKey(repo);
    const row = registry.lookup(key);
    if (!row || row.gate !== 'code' || gitcmd.objectType(repo, target) !== 'commit') return false;
    if (gitcmd.textOrThrow(repo, ['status', '--porcelain', '--untracked-files=all'])) return false;
    const head = gitcmd.commitSha(repo, 'HEAD');
    if (!head || gitcmd.mergeBase(repo, head, target) !== head) return false;
    const tree = gitcmd.treeOfCommit(repo, target);
    const approved = new Set<string>();
    for (const chain of buildChains(store.loadReviews(key!))) {
      if (chain.head.reviewed_tree !== tree || chain.head.verdict !== 'PASS') continue;
      if (registry.mergesWithoutApproval(row) || approvalNamesTarget(chain, key!, target)) approved.add(chain.rootRunId);
    }
    if (approved.size === 0) return false;
    const chains = buildChains(store.loadReviews(key!));
    if (head === target) {
      return chains.some((chain) => approved.has(chain.rootRunId) && verify.provenanceReasons(chain).length === 0
        && verify.flaggedHandBackReasons(chain, key!).length === 0);
    }
    const decision = verify.judge({ repoRoot: repo, repoKey: key!, row, head: target, mergeBase: head, needsApproval: true, promote: false });
    return decision.ok && decision.rootRunIds.some((root) => approved.has(root));
  } catch (error) {
    if (isExpectedFailure(error)) return false;
    throw error;
  }
}

function approvalNamesTarget(chain: Chain, key: string, target: string): boolean {
  const proof = verify.boundApproval(chain, key);
  return proof !== null && (proof['commits'] ?? {})[key] === target;
}

function isExpectedFailure(error: unknown): boolean {
  return error instanceof gitcmd.GitError || error instanceof registry.RegistryError || error instanceof store.EvidenceError
    || error instanceof TimeoutExpired || verify.isValidationFailure(error);
}
