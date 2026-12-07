import { readdirSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { buildChains, chainDigests } from '../lib/evidence/chain.ts';
import { EvidenceError, EvidenceTooDeepError, readFile } from '../lib/evidence/store.ts';
import type { Evidence, ReviewEvidence } from '../lib/evidence/store.ts';
import { stringifySorted } from '../measure/lib/measurekit/json.ts';

const EVIDENCE_DIRECTORY = join('state', 'keel', 'evidence');
const UNLISTABLE = new Set(['ENOENT', 'ENOTDIR', 'EACCES']);

export function bindRecordedApprovals(root: string): void {
  for (const evidenceDirectory of evidenceDirectoriesUnder(root)) {
    const chains = buildChains(readable(join(evidenceDirectory, 'review')).map(([, review]) => review)
      .filter((review) => review.kind === 'review' && Array.isArray(review['paths'])) as ReviewEvidence[]);
    for (const [path, approval] of readable(join(evidenceDirectory, 'approval'))) {
      const heads = approval['heads'];
      if (approval.kind !== 'approval' || 'chains' in approval || !isPlainObject(heads)) continue;
      const bound = Object.entries(heads).flatMap(([repoKey, headId]) => {
        const chain = chains.find((candidate) => candidate.rootRunId === approval['root_run_id'] && candidate.head?.evidence_id === headId);
        return chain ? [[repoKey, chainDigests(chain)] as const] : [];
      });
      rewrite(path, { ...approval, chains: Object.fromEntries(bound) });
    }
  }
}

function readable(directory: string): Array<[string, Evidence]> {
  return jsonFilesUnder(directory).flatMap((path): Array<[string, Evidence]> => {
    try {
      return [[path, readFile(path)]];
    } catch (error) {
      if (error instanceof EvidenceError || error instanceof EvidenceTooDeepError) return [];
      throw error;
    }
  });
}

function isPlainObject(value: unknown): value is Record<string, string> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function rewrite(path: string, evidence: Evidence): void {
  writeFileSync(path, stringifySorted(evidence) + '\n');
}

function evidenceDirectoriesUnder(root: string): string[] {
  return (readdirSync(root, { recursive: true }) as string[])
    .filter((entry) => entry === EVIDENCE_DIRECTORY || entry.endsWith(sep + EVIDENCE_DIRECTORY))
    .map((entry) => join(root, entry));
}

function jsonFilesUnder(directory: string): string[] {
  try {
    return (readdirSync(directory, { recursive: true }) as string[])
      .filter((entry) => entry.endsWith('.json') && !entry.split(sep).at(-1)!.startsWith('.'))
      .map((entry) => join(directory, entry));
  } catch (error) {
    if (UNLISTABLE.has((error as NodeJS.ErrnoException).code ?? '')) return [];
    throw error;
  }
}
