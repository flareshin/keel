import { stringifySorted } from '../../measure/lib/measurekit/json.ts';
import { buildChains } from './chain.ts';
import type { Chain } from './chain.ts';
import * as registry from './registry.ts';
import type { GatedRepo } from './registry.ts';
import * as store from './store.ts';
import * as verify from './verify.ts';
import type { Decision, Outgoing } from './verify.ts';

export const KIND = 'auto_merge';
const WRITER = 'ship-gate';
const PASS = 'PASS';

export interface ChainHead {
  root_run_id: string;
  review_evidence_id: string;
}

export interface Landing {
  [key: string]: unknown;
  repo: string;
  head: string;
  base: string;
  promote: boolean;
  chains: ChainHead[];
  tests_evidence_id: string | null;
  source: string;
  session_id: string;
}

export function landingWithoutApproval(outgoing: Outgoing, decision: Decision, sessionId: string): Landing | null {
  if (!decision.ok || decision.rootRunIds.length === 0 || !registry.mergesWithoutApproval(outgoing.row)) return null;
  if (!outgoing.promote && !outgoing.needsApproval) return null;
  const landed = buildChains(store.loadReviews(outgoing.repoKey)).filter((chain) => decision.rootRunIds.includes(chain.rootRunId));
  const unapproved = outgoing.promote
    ? (verify.hasSealedPromote(outgoing) ? [] : landed)
    : landed.filter((chain) => verify.boundApproval(chain, outgoing.repoKey) === null);
  if (unapproved.length === 0) return null;
  return {
    repo: outgoing.repoKey, head: outgoing.head, base: outgoing.mergeBase, promote: outgoing.promote,
    chains: unapproved.map(chainHead), tests_evidence_id: decision.testsEvidenceId, source: WRITER, session_id: sessionId,
  };
}

export function record(landing: Landing): store.Evidence | null {
  const chains = stringifySorted(landing.chains);
  const recorded = store.load(KIND, landing.repo)
    .some((evidence) => evidence['head'] === landing.head && stringifySorted(evidence['chains']) === chains);
  return recorded ? null : store.write(KIND, landing, landing.repo);
}

export function autoMerged(chain: Chain, repoKey: string, row: GatedRepo | null): boolean {
  if (row === null || !registry.mergesWithoutApproval(row) || chain.head.verdict !== PASS) return false;
  const head = stringifySorted(chainHead(chain));
  return store.load(KIND, repoKey).some((evidence) =>
    Array.isArray(evidence['chains']) && evidence['chains'].some((named: unknown) => stringifySorted(named) === head));
}

function chainHead(chain: Chain): ChainHead {
  return { root_run_id: chain.rootRunId, review_evidence_id: chain.head.evidence_id };
}
