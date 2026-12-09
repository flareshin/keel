import fs from "node:fs"
import path from "node:path"

import { NEEDS_FIXES } from "../../lib/evidence/chain.ts"
import { GITLINK_MODE, iso, stateDir } from "../../lib/evidence/env.ts"
import { writeTextAtomic } from "../../lib/link/atomic.ts"
import { GitError as EvidenceGitError, treeEntry } from "../../lib/evidence/gitcmd.ts"
import * as store from "../../lib/evidence/store.ts"
import { EvidenceError, EvidenceTooDeepError } from "../../lib/evidence/store.ts"
import * as env from "../lib/measurekit/env.ts"
import { addDays } from "../lib/measurekit/dates.ts"
import { dateOption, parseCommandLine, printJson, runMain, stringOption, EXIT_OK } from "../lib/measurekit/cli.ts"
import type { CommandSpec } from "../lib/measurekit/cli.ts"
import { readJsonl } from "../lib/measurekit/datafiles.ts"
import { FIRES_LOG } from "../lib/measurekit/fireslog.ts"
import { GitError, gitSucceeds, runGitOrThrow } from "../lib/measurekit/gitutil.ts"
import { compareCodePoints, isJsonObject, parseJson, stringifySorted } from "../lib/measurekit/json.ts"
import type { JsonObject, JsonValue } from "../lib/measurekit/json.ts"
import { collectMetricItems, defectRunnerNames, isCountedFire, isWithinWindow, MetricError, runNamedRunnersConcurrently } from "../lib/measurekit/metrics.ts"

const COMMAND: CommandSpec = {
  prog: "measure/metrics/risk",
  usage: "measure/metrics/risk --since YYYY-MM-DD",
  description: "Report the DESIGN 6.1 risk pilot inputs per class: ships, escaped defects from the overlay defects-* runners and their rate per 1000 ships, rework, review-to-approval time, root reviews that returned NEEDS_FIXES; name each input it cannot compute and list each defect it cannot trace to a ship.",
  argumentHelp: [["--since YYYY-MM-DD", "window start"]],
  options: { since: { type: "string" } },
}
const RULE_ID = "risk"
const PASS_OUTCOME = "pass"
const CLASS_ORDER = ["light", "standard", "heavy", "smoke-only"]
const UNCLASSIFIED = "unclassified"
const REWORK_DAYS = 14
const REFACTOR_ONLY_SUBJECT = /^(?:refactor|rename|move)\b/i
const DEFAULT_BRANCH_REF = "refs/remotes/origin/HEAD"
const ORIGIN_BRANCH_PREFIX = "refs/remotes/origin/"
const MS_PER_MINUTE = 60_000
const PERCENT = 100
const PER_THOUSAND = 1000
const ESCAPED_DEFECTS_NO_SOURCE = "no source"
const FULL_SHA = /^[0-9a-f]{40}$/
const BASELINE_DEFERRED = "deferred"
const REWORK_CACHE_FILE = path.join("metrics", "risk-rework.json")
const REWORK_CACHE_VERSION = 2
const PRIVATE_FILE_MODE = 0o600
const UNREADABLE_CACHE_CODES = new Set(["EACCES", "EISDIR"])
const OBJECT_NAME = /^[0-9a-f]+$/

interface DiffStat {
  files: number
  lines: number
}

interface Ship {
  repo: string
  head: string | null
  rootRunId: string | null
  riskClass: string
  shippedAt: string
  diffStat: DiffStat | null
}

type Rework =
  | { state: "decided"; shipped: number; reworked: number }
  | { state: "pending" }
  | { state: "not computable"; reason: string }

type DecidedRework = Extract<Rework, { state: "decided" }>

interface Defect {
  repo: string
  commit: string
  ts: string
  kind: string
  offending: string[]
  tracedBy: string
}

interface DefectSources {
  statuses: Record<string, JsonObject>
  defects: Defect[]
  hasUsableSource: boolean
}

type DefectTrace = { defect: Defect; ship: Ship } | { defect: Defect; reason: string }

interface ReviewRecord {
  evidenceId: string
  rootRunId: string | null
  repo: string
  createdAt: string
  repoRoot: string | null
  isRoot: boolean
  isLive: boolean
  verdict: string | null
}

interface EvidenceRead {
  readable: JsonObject[]
  unreadable: number
}

interface DefaultBranchFetches {
  tipMs: number
  originFetchLine: string | null
  fetchHeads: { mtimeMs: number; lines: string[] }[]
}

type ShipBase = { base: string } | { reason: string }

interface CommitGraph {
  parents: Map<string, string[]>
  generation: Map<string, number>
}

async function main(argv: string[]): Promise<number> {
  const since = dateOption(COMMAND, "--since", stringOption(parseCommandLine(COMMAND, argv), "since")) ?? "0000-00-00"
  const allShips = shipsSince("0000-00-00")
  const ships = allShips.filter((ship) => isWithinWindow({ ts: ship.shippedAt }, since))
  const reviewEvidence = readEvidence("review")
  const approvalEvidence = readEvidence("approval")
  const now = new Date()
  const reviews = reviewRecords(reviewEvidence.readable, iso(now))
  const firstApprovals = firstApprovalByRootRun(approvalEvidence.readable)
  const cache = readReworkCache()
  const defectSources = await readDefectSources(since)
  locateShipHeads(allShips, defectSources.defects, reviews)
  const traces = defectSources.defects.map((defect) => traceDefect(defect, allShips))
  const items = classesPresent(ships).map((riskClass) => {
    const classShips = ships.filter((ship) => ship.riskClass === riskClass)
    const escaped = defectSources.hasUsableSource ? escapedDefectsOf(classShips, traces) : null
    return {
      class: riskClass,
      ships: classShips.length,
      escaped_defects: escaped ?? ESCAPED_DEFECTS_NO_SOURCE,
      escaped_per_1000_ships: escaped === null ? ESCAPED_DEFECTS_NO_SOURCE : roundToTenth((escaped.count * PER_THOUSAND) / classShips.length),
      rework: summarizeRework(classShips.map((ship) => cachedRework(ship, cache, () => reworkOf(ship, allShips, now)))),
      review_to_approval: summarizeApprovalWait(classShips, reviews, firstApprovals),
      root_review: summarizeRootReviews(classShips, reviews),
      baseline: BASELINE_DEFERRED,
    }
  })
  printJson({
    count: ships.filter((ship) => ship.riskClass !== UNCLASSIFIED).length,
    items,
    defect_sources: defectSources.statuses,
    untraced_defects: untracedDefectsOf(traces),
    unreadable_evidence: reviewEvidence.unreadable + approvalEvidence.unreadable,
  })
  return EXIT_OK
}

function shipsSince(since: string): Ship[] {
  const { records } = readJsonl(path.join(env.logsDir(), FIRES_LOG))
  const ships = new Map<string, Ship>()
  for (const record of records) {
    if (record["rule_id"] !== RULE_ID || record["outcome"] !== PASS_OUTCOME || !isCountedFire(record, since)) continue
    const repo = record["repo"]
    const head = record["head"]
    if (typeof repo !== "string") continue
    const key = shipKey(repo, typeof head === "string" ? head : record["ts"] as string)
    if (ships.has(key)) continue
    ships.set(key, {
      repo,
      head: typeof head === "string" ? head : null,
      rootRunId: typeof record["root_run_id"] === "string" ? record["root_run_id"] : null,
      riskClass: typeof record["risk"] === "string" ? record["risk"] : UNCLASSIFIED,
      shippedAt: record["ts"] as string,
      diffStat: Number.isInteger(record["files"]) && Number.isInteger(record["lines"]) ? { files: record["files"] as number, lines: record["lines"] as number } : null,
    })
  }
  return [...ships.values()]
}

async function readDefectSources(since: string): Promise<DefectSources> {
  const statuses: Record<string, JsonObject> = {}
  const defects = new Map<string, Defect>()
  const names = defectRunnerNames(env.overlayDir())
  const finished = await runNamedRunnersConcurrently(names, since)
  for (const name of names) {
    try {
      const [, rawItems] = collectMetricItems("run:" + name, since, finished)
      const parsed = rawItems.map((item) => parseDefect(name, item))
      for (const defect of parsed) {
        const key = shipKey(defect.repo, defect.commit)
        if (!defects.has(key)) defects.set(key, defect)
      }
      statuses[name] = { count: parsed.length }
    } catch (error) {
      if (!(error instanceof MetricError)) throw error
      statuses[name] = { error: error.message }
    }
  }
  const hasUsableSource = Object.values(statuses).some((status) => !("error" in status))
  return { statuses, defects: [...defects.values()], hasUsableSource }
}

function parseDefect(runner: string, item: JsonValue): Defect {
  const offending = isJsonObject(item) ? item["offending"] : undefined
  if (
    !isJsonObject(item) || typeof item["repo"] !== "string" || typeof item["commit"] !== "string" || !FULL_SHA.test(item["commit"])
    || typeof item["ts"] !== "string" || typeof item["kind"] !== "string" || typeof item["traced_by"] !== "string"
    || !Array.isArray(offending) || !offending.every((sha) => typeof sha === "string" && FULL_SHA.test(sha))
  ) {
    throw new MetricError(`runner ${runner} printed an item that is not {repo, commit, ts, kind, offending, traced_by} with full shas`)
  }
  return { repo: item["repo"], commit: item["commit"], ts: item["ts"], kind: item["kind"], offending: offending as string[], tracedBy: item["traced_by"] }
}

function traceDefect(defect: Defect, allShips: Ship[]): DefectTrace {
  if (defect.offending.length === 0) return { defect, reason: "no offending commit" }
  const repoShips = allShips
    .filter((ship) => sameRepo(ship.repo, defect.repo) && ship.head !== null)
    .sort((left, right) => compareCodePoints(left.shippedAt, right.shippedAt))
  if (repoShips.length === 0) return { defect, reason: "no shipped head for the repo" }
  const checkouts = new Set<string>()
  for (const ship of repoShips) {
    const checkout = checkoutHolding(ship.repo, ship.head as string)
    if (checkout === null) continue
    checkouts.add(checkout)
    if (defect.offending.some((sha) => isAncestor(checkout, sha, ship.head as string))) return { defect, ship }
  }
  if (checkouts.size === 0) return { defect, reason: "no local checkout holds a shipped head" }
  const known = [...checkouts].some((checkout) => defect.offending.some((sha) => commitsInCheckout.get(checkout)?.has(sha) === true))
  return { defect, reason: known ? "no shipped head contains the offending commit" : "offending commit not found in the checkout" }
}

function escapedDefectsOf(classShips: Ship[], traces: DefectTrace[]) {
  const items = traces
    .filter((trace): trace is { defect: Defect; ship: Ship } => "ship" in trace && classShips.includes(trace.ship))
    .map(({ defect, ship }) => ({ repo: defect.repo, commit: defect.commit, kind: defect.kind, traced_by: defect.tracedBy, ship_head: ship.head }))
  return { count: items.length, items }
}

function untracedDefectsOf(traces: DefectTrace[]) {
  const items = traces
    .filter((trace): trace is { defect: Defect; reason: string } => "reason" in trace)
    .map(({ defect, reason }) => ({
      repo: defect.repo, commit: defect.commit, ts: defect.ts, kind: defect.kind, offending: defect.offending, traced_by: defect.tracedBy, reason,
    }))
  return { count: items.length, items }
}

function shipKey(repo: string, headOrTimestamp: string): string {
  return `${repo.toLowerCase()} ${headOrTimestamp}`
}

function classesPresent(ships: Ship[]): string[] {
  const present = new Set(ships.map((ship) => ship.riskClass))
  const known = CLASS_ORDER.filter((riskClass) => present.has(riskClass))
  const other = [...present].filter((riskClass) => !CLASS_ORDER.includes(riskClass) && riskClass !== UNCLASSIFIED).sort(compareCodePoints)
  return [...known, ...other, ...(present.has(UNCLASSIFIED) ? [UNCLASSIFIED] : [])]
}

function readEvidence(kind: string): EvidenceRead {
  const files = kind === "review" ? store.repoKeys(kind).flatMap((repoKey) => store.listFiles(kind, repoKey)) : store.listFiles(kind)
  const readable: JsonObject[] = []
  for (const file of files) {
    try {
      readable.push(store.readFile(file) as JsonObject)
    } catch (error) {
      if (!(error instanceof EvidenceError || error instanceof EvidenceTooDeepError)) throw error
    }
  }
  return { readable, unreadable: files.length - readable.length }
}

function reviewRecords(evidence: JsonObject[], nowIso: string): ReviewRecord[] {
  return evidence
    .filter((review) => typeof review["evidence_id"] === "string" && typeof review["repo"] === "string")
    .map((review) => ({
      evidenceId: review["evidence_id"] as string,
      rootRunId: typeof review["root_run_id"] === "string" ? review["root_run_id"] : null,
      repo: review["repo"] as string,
      createdAt: review["created_at"] as string,
      repoRoot: typeof review["repo_root"] === "string" ? review["repo_root"] : null,
      isRoot: review["since"] === null || review["since"] === undefined,
      isLive: typeof review["expires_at"] === "string" && compareCodePoints(review["expires_at"], nowIso) >= 0,
      verdict: typeof review["verdict"] === "string" ? review["verdict"] : null,
    }))
}

function firstApprovalByRootRun(evidence: JsonObject[]): Map<string, JsonObject> {
  const approvals = evidence
    .filter((approval) => typeof approval["root_run_id"] === "string" && typeof approval["created_at"] === "string")
    .sort((left, right) => compareCodePoints(left["created_at"] as string, right["created_at"] as string))
  const first = new Map<string, JsonObject>()
  for (const approval of approvals) {
    const rootRunId = approval["root_run_id"] as string
    if (!first.has(rootRunId)) first.set(rootRunId, approval)
  }
  return first
}

function summarizeApprovalWait(ships: Ship[], reviews: ReviewRecord[], firstApprovals: Map<string, JsonObject>) {
  const waits = ships.map((ship) => approvalWaitMs(ship, reviews, firstApprovals)).filter((wait): wait is number => wait !== null)
  const medianMs = median(waits)
  return { approved_ships: waits.length, no_approval_evidence: ships.length - waits.length, median_minutes: medianMs === null ? null : roundToTenth(medianMs / MS_PER_MINUTE) }
}

function approvalWaitMs(ship: Ship, reviews: ReviewRecord[], firstApprovals: Map<string, JsonObject>): number | null {
  const approval = ship.rootRunId === null ? undefined : firstApprovals.get(ship.rootRunId)
  const heads = approval?.["heads"]
  if (approval === undefined || !isJsonObject(heads)) return null
  const headEvidenceId = Object.entries(heads).find(([repo]) => sameRepo(repo, ship.repo))?.[1]
  const headReview = reviews.find((review) => review.evidenceId === headEvidenceId)
  if (headReview === undefined) return null
  return Date.parse(approval["created_at"] as string) - Date.parse(headReview.createdAt)
}

function summarizeRootReviews(ships: Ship[], reviews: ReviewRecord[]) {
  const rootVerdicts = ships.map((ship) => rootReviewOf(ship, reviews)?.verdict ?? null).filter((verdict): verdict is string => verdict !== null)
  return {
    reviewed_ships: rootVerdicts.length,
    needs_fixes_at_root: rootVerdicts.filter((verdict) => verdict === NEEDS_FIXES).length,
    no_review_evidence: ships.length - rootVerdicts.length,
  }
}

function rootReviewOf(ship: Ship, reviews: ReviewRecord[]): ReviewRecord | undefined {
  if (ship.rootRunId === null) return undefined
  return reviews.find((review) => review.isRoot && review.isLive && review.rootRunId === ship.rootRunId && sameRepo(review.repo, ship.repo))
}

function roundToTenth(value: number): number {
  return Math.round(value * 10) / 10
}

function median(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] as number : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2
}

function summarizeRework(results: Rework[]) {
  const decided = results.filter((result): result is Extract<Rework, { state: "decided" }> => result.state === "decided")
  const shippedLines = decided.reduce((sum, result) => sum + result.shipped, 0)
  const reworkedLines = decided.reduce((sum, result) => sum + result.reworked, 0)
  const notComputable = results.filter((result): result is Extract<Rework, { state: "not computable" }> => result.state === "not computable")
  return {
    decided_ships: decided.length,
    pending_ships: results.filter((result) => result.state === "pending").length,
    not_computable: countReasons(notComputable.map((result) => result.reason)),
    shipped_lines: shippedLines,
    reworked_lines: reworkedLines,
    rate_percent: shippedLines === 0 ? null : roundToTenth((reworkedLines / shippedLines) * PERCENT),
  }
}

function countReasons(reasons: string[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const reason of [...reasons].sort(compareCodePoints)) counts[reason] = (counts[reason] ?? 0) + 1
  return counts
}

function cachedRework(ship: Ship, cache: Map<string, DecidedRework>, compute: () => Rework): Rework {
  const key = ship.head === null ? null : shipKey(ship.repo, ship.head)
  const cached = key === null ? undefined : cache.get(key)
  if (cached !== undefined) return cached
  const rework = compute()
  if (key !== null && rework.state === "decided") {
    cache.set(key, rework)
    writeReworkCache(cache)
  }
  return rework
}

function readReworkCache(): Map<string, DecidedRework> {
  const file = path.join(stateDir(), REWORK_CACHE_FILE)
  if (!fs.existsSync(file)) return new Map()
  let parsed: unknown
  try {
    parsed = parseJson(fs.readFileSync(file, "utf8"))
  } catch (error) {
    if (error instanceof SyntaxError || UNREADABLE_CACHE_CODES.has((error as NodeJS.ErrnoException).code ?? "")) return new Map()
    throw error
  }
  const ships = isJsonObject(parsed) && parsed["version"] === REWORK_CACHE_VERSION ? parsed["ships"] : undefined
  if (!isJsonObject(ships)) return new Map()
  const cache = new Map<string, DecidedRework>()
  for (const [key, entry] of Object.entries(ships)) {
    if (isJsonObject(entry) && Number.isInteger(entry["shipped"]) && Number.isInteger(entry["reworked"])) {
      cache.set(key, { state: "decided", shipped: entry["shipped"] as number, reworked: entry["reworked"] as number })
    }
  }
  return cache
}

function writeReworkCache(cache: Map<string, DecidedRework>): void {
  const ships = Object.fromEntries([...cache].map(([key, rework]) => [key, { shipped: rework.shipped, reworked: rework.reworked }]))
  writeTextAtomic(path.join(stateDir(), REWORK_CACHE_FILE), stringifySorted({ version: REWORK_CACHE_VERSION, ships }) + "\n", PRIVATE_FILE_MODE)
}

function reworkOf(ship: Ship, allShips: Ship[], now: Date): Rework {
  const horizonDate = addDays(ship.shippedAt.slice(0, 10), REWORK_DAYS) + ship.shippedAt.slice(10)
  if (Date.parse(horizonDate) > now.getTime()) return { state: "pending" }
  if (ship.head === null) return { state: "not computable", reason: "no head" }
  const checkout = checkoutHolding(ship.repo, ship.head)
  if (checkout === null) return { state: "not computable", reason: "no local checkout holds the head" }
  const earlierHeads = allShips
    .filter((other) => sameRepo(other.repo, ship.repo) && other.head !== null && other.head !== ship.head && other.shippedAt < ship.shippedAt)
    .sort((left, right) => compareCodePoints(right.shippedAt, left.shippedAt))
    .map((other) => other.head as string)
  try {
    return reworkInCheckout(checkout, ship, earlierHeads, horizonDate)
  } catch (error) {
    if (error instanceof GitError || error instanceof EvidenceGitError) return { state: "not computable", reason: "git could not read the ship" }
    throw error
  }
}

function sameRepo(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase()
}

const checkoutByShipHead = new Map<string, string>()
const headsByCheckout = new Map<string, string[]>()
const commitsInCheckout = new Map<string, Set<string>>()

function checkoutHolding(repo: string, head: string): string | null {
  return checkoutByShipHead.get(shipKey(repo, head)) ?? null
}

function locateShipHeads(ships: Ship[], defects: Defect[], reviews: ReviewRecord[]): void {
  for (const repo of new Set(ships.map((ship) => ship.repo.toLowerCase()))) {
    let unlocated = [...new Set(ships.filter((ship) => sameRepo(ship.repo, repo) && ship.head !== null).map((ship) => ship.head as string))]
    const offending = defects.filter((defect) => sameRepo(defect.repo, repo)).flatMap((defect) => defect.offending)
    const roots = new Set(reviews.filter((review) => sameRepo(review.repo, repo) && review.repoRoot !== null).map((review) => review.repoRoot as string))
    for (const root of roots) {
      if (unlocated.length === 0) break
      if (!fs.existsSync(root)) continue
      const commits = commitsAmong(root, [...new Set([...unlocated, ...offending])])
      const held = unlocated.filter((head) => commits.has(head))
      for (const head of held) checkoutByShipHead.set(shipKey(repo, head), root)
      headsByCheckout.set(root, [...(headsByCheckout.get(root) ?? []), ...held])
      commitsInCheckout.set(root, new Set([...(commitsInCheckout.get(root) ?? []), ...commits]))
      unlocated = unlocated.filter((head) => !commits.has(head))
    }
  }
}

function commitsAmong(checkout: string, names: string[]): Set<string> {
  if (names.length === 0) return new Set()
  let answers: string[]
  try {
    answers = lines(runGitOrThrow(checkout, ["cat-file", "--batch-check=%(objectname)"], {}, names.map((name) => `${name}^{commit}\n`).join("")))
  } catch (error) {
    if (error instanceof GitError) return new Set()
    throw error
  }
  if (answers.length !== names.length) return new Set()
  return new Set(names.filter((_, index) => OBJECT_NAME.test(answers[index] as string)))
}

function reworkInCheckout(checkout: string, ship: Ship, earlierHeads: string[], horizonDate: string): Rework {
  const head = ship.head as string
  const originHead = originHeadOf(checkout)
  if (originHead === null) return { state: "not computable", reason: "no origin/HEAD" }
  if (!isAncestor(checkout, head, originHead)) return { state: "not computable", reason: "head not on the default branch" }
  if (!defaultBranchSeenPast(checkout, horizonDate)) return { state: "not computable", reason: "default branch not fetched past the horizon" }
  const horizon = runGitOrThrow(checkout, ["rev-list", "-1", "--first-parent", `--before=${horizonDate}`, DEFAULT_BRANCH_REF]).trim()
  if (horizon === "" || !isAncestor(checkout, head, horizon)) return { state: "not computable", reason: "head reached the default branch after the horizon" }
  const shipBaseResult = shipBase(checkout, ship, earlierHeads)
  if ("reason" in shipBaseResult) return { state: "not computable", reason: shipBaseResult.reason }
  const base = shipBaseResult.base
  const shipCommits = new Set(lines(runGitOrThrow(checkout, ["rev-list", "--first-parent", `${base}..${head}`])))
  const refactorCommits = refactorOnlyCommits(checkout, head, horizon)
  const renames = renamesBetween(checkout, head, horizon)
  let shipped = 0
  let survived = 0
  for (const file of lines(runGitOrThrow(checkout, ["diff", "--name-only", "--diff-filter=AMR", base, head]))) {
    shipped += blamedToShip(checkout, head, file, shipCommits, [])
    const later = renames.get(file) ?? file
    survived += isFileAt(checkout, horizon, later) ? blamedToShip(checkout, horizon, later, shipCommits, refactorCommits) : 0
  }
  return { state: "decided", shipped, reworked: Math.max(shipped - survived, 0) }
}

const originHeadByCheckout = new Map<string, string | null>()

function originHeadOf(checkout: string): string | null {
  if (!originHeadByCheckout.has(checkout)) originHeadByCheckout.set(checkout, readOriginHead(checkout))
  return originHeadByCheckout.get(checkout) as string | null
}

function readOriginHead(checkout: string): string | null {
  try {
    return runGitOrThrow(checkout, ["rev-parse", "--verify", "--quiet", DEFAULT_BRANCH_REF]).trim()
  } catch (error) {
    if (error instanceof GitError) return null
    throw error
  }
}

function defaultBranchSeenPast(checkout: string, horizonDate: string): boolean {
  const horizon = Date.parse(horizonDate)
  const fetches = defaultBranchFetches(checkout)
  if (fetches.tipMs >= horizon) return true
  const originFetch = fetches.originFetchLine
  if (originFetch === null) return false
  return fetches.fetchHeads.some((fetchHead) => fetchHead.mtimeMs >= horizon && fetchHead.lines.some((line) => line.endsWith(originFetch)))
}

const fetchesByCheckout = new Map<string, DefaultBranchFetches>()

function defaultBranchFetches(checkout: string): DefaultBranchFetches {
  const known = fetchesByCheckout.get(checkout)
  if (known !== undefined) return known
  const tipDate = runGitOrThrow(checkout, ["log", "-1", "--format=%cI", DEFAULT_BRANCH_REF]).trim()
  const fetches: DefaultBranchFetches = {
    tipMs: Date.parse(tipDate),
    originFetchLine: originFetchLine(checkout),
    fetchHeads: fetchHeadsOfRepo(checkout).map((fetchHead) => ({ mtimeMs: fs.statSync(fetchHead).mtimeMs, lines: fs.readFileSync(fetchHead, "utf8").split("\n") })),
  }
  fetchesByCheckout.set(checkout, fetches)
  return fetches
}

function originFetchLine(checkout: string): string | null {
  if (!gitSucceeds(checkout, ["symbolic-ref", "-q", DEFAULT_BRANCH_REF])) return null
  if (!gitSucceeds(checkout, ["remote", "get-url", "origin"])) return null
  const branch = runGitOrThrow(checkout, ["symbolic-ref", DEFAULT_BRANCH_REF]).trim().slice(ORIGIN_BRANCH_PREFIX.length)
  return `\tbranch '${branch}' of ${asFetchHeadUrl(runGitOrThrow(checkout, ["remote", "get-url", "origin"]).trim())}`
}

function fetchHeadsOfRepo(checkout: string): string[] {
  const commonDir = path.resolve(checkout, runGitOrThrow(checkout, ["rev-parse", "--git-common-dir"]).trim())
  const worktreesDir = path.join(commonDir, "worktrees")
  const worktreeDirs = fs.existsSync(worktreesDir) ? fs.readdirSync(worktreesDir).map((name) => path.join(worktreesDir, name)) : []
  return [commonDir, ...worktreeDirs].map((gitDir) => path.join(gitDir, "FETCH_HEAD")).filter((fetchHead) => fs.existsSync(fetchHead))
}

function asFetchHeadUrl(url: string): string {
  const withoutUser = url.includes("://") ? url.replace(/^([^:/]+:\/\/)[^/@]*@/, "$1") : url.replace(/^[^/:@]*@(?=[^/:]*:)/, "")
  return withoutUser.replace(/\/+$/, "").replace(/\.git$/, "")
}

function isAncestor(checkout: string, ancestor: string, descendant: string): boolean {
  const graph = commitGraphOf(checkout)
  if (graph !== null && graph.parents.has(descendant)) return reaches(graph, descendant, ancestor)
  return gitSucceeds(checkout, ["merge-base", "--is-ancestor", ancestor, descendant])
}

const graphByCheckout = new Map<string, CommitGraph | null>()

function commitGraphOf(checkout: string): CommitGraph | null {
  if (!graphByCheckout.has(checkout)) graphByCheckout.set(checkout, readCommitGraph(checkout))
  return graphByCheckout.get(checkout) as CommitGraph | null
}

function readCommitGraph(checkout: string): CommitGraph | null {
  const originHead = originHeadOf(checkout)
  const tips = [...(originHead === null ? [] : [originHead]), ...(headsByCheckout.get(checkout) ?? [])]
  let childrenFirst: string[]
  try {
    childrenFirst = lines(runGitOrThrow(checkout, ["rev-list", "--parents", "--topo-order", "--stdin"], {}, tips.map((tip) => tip + "\n").join("")))
  } catch (error) {
    if (error instanceof GitError) return null
    throw error
  }
  const parents = new Map<string, string[]>()
  const generation = new Map<string, number>()
  for (const line of childrenFirst.reverse()) {
    const [commit, ...commitParents] = line.split(" ") as [string, ...string[]]
    parents.set(commit, commitParents)
    generation.set(commit, 1 + Math.max(0, ...commitParents.map((parent) => generation.get(parent) ?? 0)))
  }
  return { parents, generation }
}

function reaches(graph: CommitGraph, descendant: string, ancestor: string): boolean {
  const floor = graph.generation.get(ancestor)
  if (floor === undefined) return false
  const seen = new Set([descendant])
  const pending = [descendant]
  for (let commit = pending.pop(); commit !== undefined; commit = pending.pop()) {
    if (commit === ancestor) return true
    for (const parent of graph.parents.get(commit) ?? []) {
      if (seen.has(parent) || (graph.generation.get(parent) ?? 0) < floor) continue
      seen.add(parent)
      pending.push(parent)
    }
  }
  return false
}

function shipBase(checkout: string, ship: Ship, earlierHeads: string[]): ShipBase {
  const head = ship.head as string
  const landing = lines(runGitOrThrow(checkout, ["rev-list", "--first-parent", "--ancestry-path", `${head}..${DEFAULT_BRANCH_REF}`])).at(-1)
  const landedByMerge = landing !== undefined && runGitOrThrow(checkout, ["rev-parse", `${landing}^1`]).trim() !== head
  if (landedByMerge) return { base: runGitOrThrow(checkout, ["merge-base", head, `${landing}^1`]).trim() }
  const firstParentChain = lines(runGitOrThrow(checkout, ["rev-list", "--first-parent", head]))
  const onChain = new Set(firstParentChain)
  const earlierShip = earlierHeads.find((earlier) => onChain.has(earlier))
  if (earlierShip === undefined) return { reason: "no earlier ship bounds a fast-forwarded head" }
  const shipStat = ship.diffStat
  if (shipStat === null) return { base: earlierShip }
  const candidates = firstParentChain.slice(1, firstParentChain.indexOf(earlierShip) + 1)
  const stats = diffStatsToHead(checkout, head, candidates)
  const base = candidates.find((_, index) => sameDiffStat(stats[index] as DiffStat, shipStat))
  return base === undefined ? { reason: "no base on the first-parent chain matches the pass line's diff stat" } : { base }
}

function diffStatsToHead(checkout: string, head: string, bases: string[]): DiffStat[] {
  const args = ["diff-tree", "--stdin", "--always", "-r", "--numstat", "-z", "--no-renames", "--ignore-submodules=none"]
  const records = runGitOrThrow(checkout, args, {}, bases.map((base) => `${head} ${base}\n`).join("")).split("\0")
  const stats: DiffStat[] = []
  for (const record of records) {
    if (record === head) stats.push({ files: 0, lines: 0 })
    else if (record !== "") addNumstat(stats.at(-1), record)
  }
  if (stats.length !== bases.length) throw new GitError(`git diff-tree --stdin printed ${stats.length} diffs for ${bases.length} bases in ${checkout}`)
  return stats
}

function addNumstat(stat: DiffStat | undefined, record: string): void {
  if (stat === undefined) throw new GitError(`git diff-tree --stdin printed a file before its commit in: ${record}`)
  const [added, deleted] = record.split("\t")
  const binary = added === "-"
  stat.files += 1
  stat.lines += binary ? 0 : Number(added) + Number(deleted)
}

function sameDiffStat(left: DiffStat, right: DiffStat): boolean {
  return left.files === right.files && left.lines === right.lines
}

function isFileAt(checkout: string, revision: string, file: string): boolean {
  const entry = treeEntry(checkout, revision, file)
  return entry !== null && entry[0] !== GITLINK_MODE
}

function refactorOnlyCommits(checkout: string, head: string, horizon: string): string[] {
  return lines(runGitOrThrow(checkout, ["log", "--format=%H %s", `${head}..${horizon}`]))
    .map((line) => [line.slice(0, line.indexOf(" ")), line.slice(line.indexOf(" ") + 1)] as const)
    .filter(([, subject]) => REFACTOR_ONLY_SUBJECT.test(subject))
    .map(([commit]) => commit)
}

function renamesBetween(checkout: string, from: string, to: string): Map<string, string> {
  const renames = new Map<string, string>()
  for (const line of lines(runGitOrThrow(checkout, ["diff", "--name-status", "-M", "--diff-filter=R", from, to]))) {
    const [, oldPath, newPath] = line.split("\t")
    if (oldPath !== undefined && newPath !== undefined) renames.set(oldPath, newPath)
  }
  return renames
}

function blamedToShip(checkout: string, revision: string, file: string, shipCommits: Set<string>, ignored: string[]): number {
  const ignoreArgs = ignored.flatMap((commit) => ["--ignore-rev", commit])
  const porcelain = runGitOrThrow(checkout, ["blame", "--line-porcelain", "-w", ...ignoreArgs, revision, "--", file])
  return porcelain.split("\n").filter((line) => /^[0-9a-f]{40} /.test(line) && shipCommits.has(line.slice(0, 40))).length
}

function lines(text: string): string[] {
  return text.split("\n").filter((line) => line !== "")
}

runMain(main)
