import * as env from './env.ts';

export const SCORES_LOG = 'keel-review-scores.jsonl';
const SCORE_LINE = /^Score: (?:(\d+)\/100 for the new code \(high (\d+), medium (\d+), low (\d+);|n\/a \(the review is incomplete;) score v(\d+), (root|delta) review\)$/m;

export interface ReviewScore {
  value: number | null;
  high: number | null;
  medium: number | null;
  low: number | null;
  version: number;
  round: string;
}

export interface ScoredReview {
  evidenceId: string;
  repo: string;
  rootRunId: string;
  runId: string;
  verdict: string;
  paths: number;
}

export function reviewScore(report: string): ReviewScore | null {
  const match = SCORE_LINE.exec(report);
  if (match === null) return null;
  const [, value, high, medium, low, version, round] = match;
  return {
    value: countOrNull(value), high: countOrNull(high), medium: countOrNull(medium), low: countOrNull(low),
    version: Number(version), round: round as string,
  };
}

function countOrNull(text: string | undefined): number | null {
  return text === undefined ? null : Number(text);
}

export function logReviewScore(report: string, review: ScoredReview): ReviewScore | null {
  const score = reviewScore(report);
  if (score === null) return null;
  env.appendRecord(SCORES_LOG, {
    ts: env.iso(env.utcNow()), evidence_id: review.evidenceId, repo: review.repo,
    root_run_id: review.rootRunId, run_id: review.runId, verdict: review.verdict, paths: review.paths,
    score: score.value, high: score.high, medium: score.medium, low: score.low,
    score_version: score.version, round: score.round,
  });
  return score;
}
