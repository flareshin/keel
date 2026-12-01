import fs from "node:fs"
import path from "node:path"

import { FINDING_LENS_AND_ID } from "../../../lib/evidence/findings.ts"
import { isJsonObject } from "./json.ts"

export const IMPACTS = ["high", "medium", "low"] as const
export type Impact = (typeof IMPACTS)[number]
export type ImpactCounts = Record<Impact, number>

export interface ScoreFormula {
  version: number
  max: number
  penalty: ImpactCounts
}

export interface ParsedReport {
  verdict: string
  complete: boolean
  lensesFired: string[]
  findings: Array<{ lens: string, impact: Impact }>
}

export interface Rescored {
  version: number
  value: number | null
  counts: ImpactCounts | null
  lenses: Array<{ lens: string, value: number } & ImpactCounts> | null
}

const VERDICT_LINE = /^VERDICT: (PASS|NEEDS_FIXES)\b/m
const SECTION_HEADER = /^(\S[^:(]*?)(?: \([^)]*\))*:/
const SCORED_SECTIONS = new Set(["Merge-blocking", "Non-blocking"])
const FINDING_LINE = new RegExp(String.raw`^- \[(high|medium|low)\b[^\]]*\] ${FINDING_LENS_AND_ID}`)
const LENSES_FIRED = /^Lenses fired: (.*)$/m
const LENSES_NOT_RUN = /^Lenses that did not run \(re-run the review\): (.*)$/m
const UNVERIFIED = /^Unverified \(the verifier failed; re-verify before any PASS\):? (.*)$/m

export function loadFormulas(file: string): ScoreFormula[] {
  const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"))
  if (!isJsonObject(parsed) || typeof parsed["max"] !== "number" || !Array.isArray(parsed["versions"])) {
    throw new Error(`${path.basename(file)}: expected {"max": number, "versions": [...]}`)
  }
  const max = parsed["max"]
  return parsed["versions"].map((entry: unknown, index: number) => formulaOf(entry, max, `${path.basename(file)} versions[${index}]`))
}

function formulaOf(entry: unknown, max: number, where: string): ScoreFormula {
  if (!isJsonObject(entry) || !Number.isInteger(entry["version"]) || !isJsonObject(entry["penalty"])) {
    throw new Error(`${where}: expected {"version": integer, "penalty": {...}}`)
  }
  const penalty = entry["penalty"]
  for (const impact of IMPACTS) {
    if (typeof penalty[impact] !== "number" || penalty[impact] < 0) throw new Error(`${where}: penalty.${impact} must be a number >= 0`)
  }
  return { version: entry["version"] as number, max, penalty: { high: penalty["high"] as number, medium: penalty["medium"] as number, low: penalty["low"] as number } }
}

export function parseReport(text: string): ParsedReport | null {
  const verdict = VERDICT_LINE.exec(text)
  if (verdict === null) return null
  const report = text.slice(verdict.index)
  const fired = LENSES_FIRED.exec(report)
  if (fired === null) return null
  return {
    verdict: verdict[1] as string,
    complete: saysNone(LENSES_NOT_RUN.exec(report)) && saysNone(UNVERIFIED.exec(report)),
    lensesFired: (fired[1] as string).split(", ").map((lens) => lens.trim()).filter((lens) => lens !== "" && lens !== "none"),
    findings: scoredFindings(report),
  }
}

function saysNone(match: RegExpExecArray | null): boolean {
  return match === null || (match[1] as string).trim() === "none"
}

function scoredFindings(report: string): ParsedReport["findings"] {
  const findings: ParsedReport["findings"] = []
  let section = ""
  for (const line of report.split("\n")) {
    const header = SECTION_HEADER.exec(line)
    if (header !== null && !line.startsWith("- ")) section = header[1] as string
    const finding = FINDING_LINE.exec(line)
    if (finding !== null && SCORED_SECTIONS.has(section)) findings.push({ impact: finding[1] as Impact, lens: finding[2] as string })
  }
  return findings
}

export function rescore(report: ParsedReport, formula: ScoreFormula): Rescored {
  if (!report.complete) return { version: formula.version, value: null, counts: null, lenses: null }
  const all = scoreOf(report.findings, formula)
  const lenses = report.lensesFired.map((lens) => {
    const own = scoreOf(report.findings.filter((finding) => finding.lens === lens), formula)
    return { lens, value: own.value, ...own.counts }
  })
  return { version: formula.version, value: all.value, counts: all.counts, lenses }
}

function scoreOf(findings: ParsedReport["findings"], formula: ScoreFormula): { value: number, counts: ImpactCounts } {
  const counts: ImpactCounts = { high: 0, medium: 0, low: 0 }
  for (const finding of findings) counts[finding.impact] += 1
  const penalty = IMPACTS.reduce((sum, impact) => sum + formula.penalty[impact] * counts[impact], 0)
  return { value: Math.max(0, formula.max - penalty), counts }
}
