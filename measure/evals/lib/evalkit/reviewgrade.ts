import { isJsonObject } from "../../../lib/measurekit/json.ts"
import type { JsonObject, JsonValue } from "../../../lib/measurekit/json.ts"
import { SPLITS } from "./cases.ts"
import type { KeywordGroups, Location, ReviewCase } from "./reviewcases.ts"

const LINE_TOLERANCE = 3
const PATH_LINE_REF = /([^\s:`'"(),[\]]+):(\d+)(?:-(\d+))?/g
const BARE_LINE_REF = /:(\d+)(?:-(\d+))?/g
const ROUNDING_TIE_SCALE = 32
const VERIFIER_FAILED_VERDICT = "UNVERIFIED"
const DESCRIPTION_FIELDS = ["summary", "evidence", "proposal", "repro"]
const NOT_ONE_FILE = "N/A"

export class RunGrade {
  readonly case: ReviewCase
  readonly run: number
  readonly blocking: number
  readonly hit: boolean
  readonly verifiedHit: boolean
  readonly rawHit: boolean | null
  readonly describedHit: boolean | null

  constructor(
    gradedCase: ReviewCase, run: number, blocking: number, hit: boolean, verifiedHit: boolean, rawHit: boolean | null, describedHit: boolean | null,
  ) {
    this.case = gradedCase
    this.run = run
    this.blocking = blocking
    this.hit = hit
    this.verifiedHit = verifiedHit
    this.rawHit = rawHit
    this.describedHit = describedHit
  }

  get passed(): boolean {
    return this.case.isClean ? this.blocking === 0 : this.hit
  }
}

export interface SplitNumbers {
  defect_runs: number
  hits: number
  recall: number | null
  clean_runs: number
  noisy_runs: number
  noise_rate: number | null
  blocking_per_clean_run: number | null
  recall_stdev: number | null
  described: MeasuredRecall
  stages: StageNumbers
}

export interface StageRecall {
  defect_runs: number
  hits: number
  recall: number | null
}

export type MeasuredRecall = StageRecall & { unmeasured_runs: number }

export interface StageNumbers {
  raw: MeasuredRecall
  verified: StageRecall
  blocking: StageRecall
  lost_at_verification: number
  lost_at_report: number
}

export interface SuiteNumbers {
  train: SplitNumbers
  holdout: SplitNumbers
  headroom: boolean
  case_agreement: number | null
}

type LineRange = [number, number]

export function gradeResult(gradedCase: ReviewCase, run: number, result: JsonValue | undefined): RunGrade {
  const record = isJsonObject(result) ? result : {}
  const blocking = listOf(record, "blocking")
  const nonBlocking = listOf(record, "nonBlocking")
  const verified = [...blocking, ...listOf(record, "preExisting"), ...nonBlocking.filter((finding) => !isLeftUnverified(finding))]
  const raw = [...verified, ...nonBlocking.filter(isLeftUnverified), ...listOf(record, "unverified"), ...listOf(record, "refuted")]
  const atAnyLocation = (finding: JsonValue) => gradedCase.locations.some((location) => atLocation(finding, location))
  const names = (findings: JsonValue[]) => findings.some(atAnyLocation)
  const isRawComplete = Array.isArray(record["refuted"]) || record["refutedCount"] === 0
  const rawHit = names(raw) ? true : isRawComplete ? false : null
  const keywords = gradedCase.mustMention
  const describedHit = keywords === null ? null : blocking.some((finding) => atAnyLocation(finding) && mentionsEveryGroup(finding, keywords))
  return new RunGrade(gradedCase, run, blocking.length, names(blocking), names(verified), rawHit, describedHit)
}

function listOf(record: JsonObject, key: string): JsonValue[] {
  const value = record[key]
  return Array.isArray(value) ? value : []
}

function isLeftUnverified(finding: JsonValue): boolean {
  const verdict = isJsonObject(finding) ? finding["verdict"] : undefined
  return isJsonObject(verdict) && verdict["verdict"] === VERIFIER_FAILED_VERDICT
}

function mentionsEveryGroup(finding: JsonValue, keywords: KeywordGroups): boolean {
  if (!isJsonObject(finding)) return false
  const description = DESCRIPTION_FIELDS.map((field) => textOf(finding[field])).join("\n").toLowerCase()
  return keywords.every((group) => group.some((keyword) => description.includes(keyword.toLowerCase())))
}

function atLocation(finding: JsonValue, location: Location): boolean {
  if (!isJsonObject(finding)) return false
  const low = location.line - LINE_TOLERANCE
  const high = location.line + LINE_TOLERANCE
  return claimedLines(finding, location.file).some(([start, end]) => start <= high && end >= low)
}

function claimedLines(finding: JsonObject, expectedFile: string): LineRange[] {
  const file = textOf(finding["file"])
  const quote = textOf(finding["quote"])
  const ranges = pathLineRanges(quote, expectedFile)
  if (file.startsWith(NOT_ONE_FILE)) ranges.push(...pathLineRanges(textOf(finding["repro"]), expectedFile))
  if (sameFile(file, expectedFile)) {
    for (const match of quote.matchAll(BARE_LINE_REF)) ranges.push(toRange(match[1] as string, match[2]))
  }
  return ranges
}

function pathLineRanges(text: string, expectedFile: string): LineRange[] {
  return [...text.matchAll(PATH_LINE_REF)]
    .filter((match) => sameFile(match[1] as string, expectedFile))
    .map((match) => toRange(match[2] as string, match[3]))
}

function textOf(value: JsonValue | undefined): string {
  return typeof value === "string" ? value : ""
}

function sameFile(path: string, expectedFile: string): boolean {
  const normalized = path.trim().replaceAll("\\", "/")
  return normalized !== "" && (normalized === expectedFile || normalized.endsWith("/" + expectedFile) || expectedFile.endsWith("/" + normalized))
}

function toRange(start: string, end: string | undefined): LineRange {
  return [Number(start), Number(end || start)]
}

export function suiteNumbers(grades: RunGrade[]): SuiteNumbers {
  const [trainSplit, holdoutSplit] = SPLITS as [string, string]
  const train = splitNumbers(grades.filter((grade) => grade.case.split === trainSplit))
  const holdout = splitNumbers(grades.filter((grade) => grade.case.split === holdoutSplit))
  const headroom = !(train.recall === 1 && train.noise_rate === 0)
  return { train, holdout, headroom, case_agreement: caseAgreement(grades) }
}

function splitNumbers(grades: RunGrade[]): SplitNumbers {
  const defect = grades.filter((grade) => !grade.case.isClean)
  const clean = grades.filter((grade) => grade.case.isClean)
  const noisy = clean.filter((grade) => grade.blocking > 0).length
  const blockingTotal = clean.reduce((total, grade) => total + grade.blocking, 0)
  const stages = stageNumbers(defect)
  return {
    ...stages.blocking,
    clean_runs: clean.length, noisy_runs: noisy, noise_rate: ratio(noisy, clean.length),
    blocking_per_clean_run: ratio(blockingTotal, clean.length),
    recall_stdev: recallStdev(defect),
    described: measuredRecall(defect, (grade) => grade.describedHit),
    stages,
  }
}

function stageNumbers(defect: RunGrade[]): StageNumbers {
  return {
    raw: measuredRecall(defect, (grade) => grade.rawHit),
    verified: stageRecall(defect, (grade) => grade.verifiedHit),
    blocking: stageRecall(defect, (grade) => grade.hit),
    lost_at_verification: defect.filter((grade) => grade.rawHit === true && !grade.verifiedHit).length,
    lost_at_report: defect.filter((grade) => grade.verifiedHit && !grade.hit).length,
  }
}

function measuredRecall(defect: RunGrade[], hitOf: (grade: RunGrade) => boolean | null): MeasuredRecall {
  const measured = defect.filter((grade) => hitOf(grade) !== null)
  return { ...stageRecall(measured, (grade) => hitOf(grade) === true), unmeasured_runs: defect.length - measured.length }
}

function stageRecall(grades: RunGrade[], isHit: (grade: RunGrade) => boolean): StageRecall {
  const hits = grades.filter(isHit).length
  return { defect_runs: grades.length, hits, recall: ratio(hits, grades.length) }
}

function recallStdev(defect: RunGrade[]): number | null {
  const byRun = new Map<number, boolean[]>()
  for (const grade of defect) byRun.set(grade.run, [...(byRun.get(grade.run) ?? []), grade.hit])
  const recalls = [...byRun.values()].map((hits) => hits.filter(Boolean).length / hits.length)
  if (recalls.length <= 1) return null
  const mean = recalls.reduce((total, recall) => total + recall, 0) / recalls.length
  const variance = recalls.reduce((total, recall) => total + (recall - mean) ** 2, 0) / recalls.length
  return roundToFourDecimals(Math.sqrt(variance))
}

function caseAgreement(grades: RunGrade[]): number | null {
  const outcomes = new Map<string, Set<boolean>>()
  const counts = new Map<string, number>()
  for (const grade of grades) {
    outcomes.set(grade.case.id, (outcomes.get(grade.case.id) ?? new Set()).add(grade.passed))
    counts.set(grade.case.id, (counts.get(grade.case.id) ?? 0) + 1)
  }
  const repeated = [...counts].filter(([, count]) => count > 1).map(([caseId]) => caseId)
  return ratio(repeated.filter((caseId) => outcomes.get(caseId)?.size === 1).length, repeated.length)
}

function ratio(part: number, whole: number): number | null {
  return whole > 0 ? roundToFourDecimals(part / whole) : null
}

export function roundToFourDecimals(value: number): number {
  const scaled = value * ROUNDING_TIE_SCALE
  const isExactTie = Number.isInteger(scaled) && Math.abs(scaled) % 2 === 1
  if (!isExactTie) return Number(value.toFixed(4))
  const lower = Math.floor(value * 10000)
  return (lower % 2 === 0 ? lower : lower + 1) / 10000
}
