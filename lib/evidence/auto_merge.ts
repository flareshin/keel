import { stringifySorted } from '../../measure/lib/measurekit/json.ts';
import { buildChains } from './chain.ts';
import type { Chain } from './chain.ts';
import * as gitcmd from './gitcmd.ts';
import * as registry from './registry.ts';
import type { GatedRepo } from './registry.ts';
import * as store from './store.ts';
import * as verify from './verify.ts';
import type { Decision, Outgoing } from './verify.ts';

export const KIND = 'auto_merge';
const WRITER = 'ship-gate';

export interface ChainHead {
  root_run_id: string;
  review_evidence_id: string;
}

export interface OutgoingToTarget extends Outgoing {
  targetRef: string;
}

export interface Landing {
  [key: string]: unknown;
  repo: string;
  head: string;
  base: string;
  promote: boolean;
  target_ref: string;
  chains: ChainHead[];
  tests_evidence_id: string | null;
  source: string;
  session_id: string;
}

export function landingWithoutApproval(outgoing: OutgoingToTarget, decision: Decision, sessionId: string): Landing | null {
  if (!decision.ok || decision.rootRunIds.length === 0 || !registry.mergesWithoutApproval(outgoing.row)) return null;
  if (!outgoing.promote && !outgoing.needsApproval) return null;
  const landed = buildChains(store.loadReviews(outgoing.repoKey)).filter((chain) => decision.rootRunIds.includes(chain.rootRunId));
  const unapproved = outgoing.promote
    ? (verify.hasSealedPromote(outgoing) ? [] : landed)
    : landed.filter((chain) => verify.boundApproval(chain, outgoing.repoKey) === null);
  if (unapproved.length === 0) return null;
  return {
    repo: outgoing.repoKey, head: outgoing.head, base: outgoing.mergeBase, promote: outgoing.promote,
    target_ref: outgoing.targetRef, chains: unapproved.map(chainHead), tests_evidence_id: decision.testsEvidenceId, source: WRITER, session_id: sessionId,
  };
}

export function record(landing: Landing): store.Evidence | null {
  const chains = stringifySorted(landing.chains);
  const recorded = store.load(KIND, landing.repo).some((evidence) =>
    evidence['head'] === landing.head && evidence['target_ref'] === landing.target_ref && stringifySorted(evidence['chains']) === chains);
  return recorded ? null : store.write(KIND, landing, landing.repo);
}

export function autoMerged(chain: Chain, repoKey: string, row: GatedRepo | null, repoRoot: string): boolean {
  if (row === null || !registry.mergesWithoutApproval(row) || chain.head.verdict !== verify.PASS) return false;
  const head = stringifySorted(chainHead(chain));
  return store.load(KIND, repoKey).some((evidence) =>
    Array.isArray(evidence['chains']) && evidence['chains'].some((named: unknown) => stringifySorted(named) === head)
    && reachedTarget(evidence, row, repoRoot));
}

function reachedTarget(evidence: store.Evidence, row: GatedRepo, repoRoot: string): boolean {
  const landed = evidence['head'];
  const target = evidence['target_ref'] ?? `origin/${row.integrationBase}`;
  if (typeof landed !== 'string' || typeof target !== 'string') return false;
  try {
    return gitcmd.isAncestor(repoRoot, landed, `refs/remotes/${target}`);
  } catch (error) {
    if (error instanceof gitcmd.MissingCommit) return false;
    throw error;
  }
}

function chainHead(chain: Chain): ChainHead {
  return { root_run_id: chain.rootRunId, review_evidence_id: chain.head.evidence_id };
}
