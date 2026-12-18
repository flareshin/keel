import { dirname, join } from 'node:path';
import { expandHome, isFile, readUtf8, resolveLinks } from '../../measure/lib/measurekit/files.ts';
import { isJsonObject, parseJsonKeepingIntegers } from '../../measure/lib/measurekit/json.ts';
import type { ReviewEvidence } from './store.ts';

const WORKFLOW_JOURNAL = 'journal.jsonl';
const WARNING_START = 'SECURITY WARNING: ';
const HARNESS_NOTICE = /^\[harness: [^\n]*\]\n\s*\n/;

export function securityWarningOn(review: ReviewEvidence): string | null {
  const { agent_id: reporter, agent_transcript_path: transcript } = review.source ?? {};
  if (typeof transcript !== 'string') return null;
  const journal = join(dirname(resolveLinks(expandHome(transcript))), WORKFLOW_JOURNAL);
  if (!isFile(journal)) return null;
  for (const line of readUtf8(journal).split('\n')) {
    if (!line.includes(WARNING_START)) continue;
    const row = parseJsonKeepingIntegers(line);
    if (!isJsonObject(row) || row['type'] !== 'result' || typeof row['result'] !== 'string') continue;
    const received = row['result'].replace(HARNESS_NOTICE, '').trimStart();
    const carriesThisReview = row['agentId'] === reporter || received.includes(`"run_id":"${review.run_id}"`);
    if (carriesThisReview && received.startsWith(WARNING_START)) return received.split('\n', 1)[0]!;
  }
  return null;
}
