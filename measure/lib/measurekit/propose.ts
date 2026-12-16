import { addDays } from "./dates.ts"
import { DENY, WOULD_DENY } from "./fireslog.ts"
import { isJsonObject } from "./json.ts"
import type { JsonValue } from "./json.ts"
import { IN_FORCE_STATUSES, parseDate } from "./ledger.ts"
import type { LedgerRow } from "./ledger.ts"
import { evaluateMetric, newestEvalRunOn, splitMetric } from "./metrics.ts"
import type { MetricResult } from "./metrics.ts"

const NEXT_LOWER_LAYER: Record<string, string> = { hook: "skill", skill: "prose", prose: "retired" }
const REVIEW_EXTENSION_DAYS = 60
const REPO_LAYER = "repo"
const NEED_OUTCOMES = new Set<JsonValue | undefined>([DENY, "block", WOULD_DENY])

export interface Proposal {
  id: string
  action: string
  from: string
  to: string
  reason: string
}

export function buildExpiryProposals(rows: LedgerRow[], since: string, today: string): Proposal[] {
  return rows.filter((row) => isInForce(row) && isPastReview(row, today)).map((row) => proposeFromMetric(row, since, today))
}

function proposeFromMetric(row: LedgerRow, since: string, today: string): Proposal {
  const result = evaluateMetric(row, since, today)
  if (result.error !== undefined) return recheck(row, `metric errored, nothing counted: ${result.error}`)
  const [kind] = splitMetric(row.metric)
  const need = needCount(kind, row, result)
  if (need === undefined) return recheck(row, kind === "run" ? "the runner declares no need count" : "an exists: metric gives no need count outside a repo row")
  return proposeForExpiredRow(row, need, result.count, today)
}

function needCount(kind: string, row: LedgerRow, result: MetricResult): number | undefined {
  if (row.layer === REPO_LAYER || kind === "evals") return result.count
  if (kind === "fires") return result.items.filter((fire) => isJsonObject(fire) && NEED_OUTCOMES.has(fire["outcome"])).length
  return Number.isInteger(result.need) ? (result.need as number) : undefined
}

function isInForce(row: LedgerRow): boolean {
  return IN_FORCE_STATUSES.includes(row.status)
}

export function isPastReview(row: LedgerRow, today: string): boolean {
  const reviewBy = parseDate(row.reviewBy)
  return reviewBy !== null && today > reviewBy
}

export function proposeForExpiredRow(row: LedgerRow, need: number, activity: number, today: string): Proposal {
  const counts = `need ${need}, activity ${activity} in the window`
  if (row.layer === REPO_LAYER && need === 0) return recheck(row, "repo rule's existence check failed; re-check where it lives")
  if (need > 0) return proposal(row, "extend", row.reviewBy, addDays(today, REVIEW_EXTENSION_DAYS), counts)
  const lower = NEXT_LOWER_LAYER[row.layer] ?? row.layer
  const action = lower === "retired" ? "retire" : "demote"
  return proposal(row, action, row.layer, lower, `${counts} past review_by`)
}

export function buildRereviewProposals(rows: LedgerRow[], model: string): Proposal[] {
  const reason = `model upgrade to ${model}: re-run this row's evals before keeping it`
  return rows.filter(isInForce).map((row) => proposal(row, "rereview", row.layer, row.layer, reason))
}

export function buildModelChangeProposals(rows: LedgerRow[], model: string, since: string): Proposal[] {
  return rows.filter(isInForce).flatMap((row) => {
    const [kind, evalId] = splitMetric(row.metric)
    if (kind !== "evals" || newestEvalRunOn(model, evalId, since)?.["pass"] === true) return []
    return [proposal(row, "rereview", row.layer, row.layer, `no passing run of eval ${evalId} on ${model} in the window; run measure/evals/eval --model ${model} ${evalId}`)]
  })
}

function recheck(row: LedgerRow, reason: string): Proposal {
  return proposal(row, "recheck", row.layer, row.layer, reason)
}

function proposal(row: LedgerRow, action: string, from: string, to: string, reason: string): Proposal {
  return { id: row.id, action, from, to, reason }
}
