import fs from "node:fs"
import path from "node:path"

import * as evidenceEnv from "../../lib/evidence/env.ts"
import { SCORES_LOG } from "../../lib/evidence/scores.ts"
import * as env from "../lib/measurekit/env.ts"
import {
  dateOption, flagOption, noPositionals, parseCommandLine, positiveIntOption, printJson, runMain, stringOption, usageError, EXIT_OK,
} from "../lib/measurekit/cli.ts"
import type { CommandSpec } from "../lib/measurekit/cli.ts"
import { readJsonl } from "../lib/measurekit/datafiles.ts"
import { compareCodePoints, isJsonObject } from "../lib/measurekit/json.ts"
import { loadFormulas, parseReport, rescore } from "../lib/measurekit/review_scores.ts"
import type { ParsedReport, Rescored, ScoreFormula } from "../lib/measurekit/review_scores.ts"

const COMMAND: CommandSpec = {
  prog: "measure/metrics/review-scores",
  usage: "measure/metrics/review-scores [--versions 1,2] [--since YYYY-MM-DD] [--all-rounds] [--lowest N] [--projects-dir DIR] [--backfill]",
  description: "Rescore past lens-review reports from workflow journals under each score formula version in workflows/review-score.json.",
  argumentHelp: [
    ["--versions 1,2", "formula versions to score with (default: all)"],
    ["--since YYYY-MM-DD", "only runs started on or after this date"],
    ["--all-rounds", "also score delta rounds (default: root rounds only)"],
    ["--lowest N", "how many lowest-scoring runs to list per version (default 10)"],
    ["--projects-dir DIR", "where the session journals live (default <data dir>/projects)"],
    ["--backfill", "append the scores of one version to keel-review-scores.jsonl, skipping runs already logged under it"],
  ],
  options: {
    versions: { type: "string" }, since: { type: "string" }, "all-rounds": { type: "boolean" }, lowest: { type: "string" },
    "projects-dir": { type: "string" }, backfill: { type: "boolean" },
  },
}
const FORMULA_FILE = "workflows/review-score.json"
const PASSING_SCORE = 90
const REPORT_LABEL = "report"
const RUN_DATE = /^rv-(\d{4})(\d{2})(\d{2})T/
const EVIDENCE_LINE = /^KEEL-EVIDENCE:? (\{.*\})\s*$/gm
const SANDBOX_ROOTS: readonly string[] = ["/tmp/", "/private/tmp/", "/private/var/", "/var/folders/"]
const BACKFILL_SOURCE = "backfill"

interface Run {
  runId: string
  rootRunId: string
  repoRoots: string[]
  journal: string
  report: ParsedReport
}

interface Skips {
  [reason: string]: number
}

function main(argv: string[]): number {
  const parsed = parseCommandLine(COMMAND, argv)
  noPositionals(COMMAND, parsed)
  const formulas = selectedFormulas(stringOption(parsed, "versions"))
  const backfill = flagOption(parsed, "backfill")
  if (backfill && formulas.length !== 1) usageError(COMMAND, "--backfill takes exactly one formula version; pass --versions N")
  const since = dateOption(COMMAND, "--since", stringOption(parsed, "since")) ?? "0000-00-00"
  const lowest = positiveIntOption(COMMAND, "--lowest", stringOption(parsed, "lowest"), 10)
  const projectsDir = stringOption(parsed, "projects-dir") ?? path.join(env.dataDir(), "projects")
  const skipped: Skips = {}
  const runs = reportRuns(projectsDir, skipped)
    .filter((run) => keepRun(run, since, flagOption(parsed, "all-rounds"), skipped))
    .sort((left, right) => compareCodePoints(left.runId, right.runId))
  const scored = formulas.map((formula) => ({ formula, scores: runs.map((run) => ({ run, score: rescore(run.report, formula) })) }))
  printJson({
    formulas: formulas.map((formula) => ({ version: formula.version, max: formula.max, penalty: formula.penalty })),
    runs: runs.length,
    skipped,
    versions: scored.map(({ formula, scores }) => summarize(formula, scores, lowest)),
    ...(scored.length > 1 ? { moved: moved(scored[0]!.scores, scored[scored.length - 1]!.scores, lowest) } : {}),
    ...(backfill ? { backfilled: backfillLog(scored[0]!.scores) } : {}),
  })
  return EXIT_OK
}

function selectedFormulas(versions: string | undefined): ScoreFormula[] {
  const all = loadFormulas(path.join(env.keelHome(), FORMULA_FILE))
  if (versions === undefined) return all
  return versions.split(",").map((text) => {
    const formula = all.find((candidate) => String(candidate.version) === text.trim())
    if (formula === undefined) usageError(COMMAND, `--versions: no formula version ${text.trim()} in ${FORMULA_FILE}`)
    return formula
  })
}

function reportRuns(projectsDir: string, skipped: Skips): Run[] {
  const byRunId = new Map<string, Run>()
  for (const journal of journalFiles(projectsDir)) {
    for (const report of reportResults(journal)) {
      const run = runOf(report, journal, skipped)
      if (run !== null) byRunId.set(run.runId, run)
    }
  }
  return [...byRunId.values()]
}

function journalFiles(projectsDir: string): string[] {
  const journals: string[] = []
  for (const project of subdirs(projectsDir)) {
    for (const session of subdirs(project)) {
      for (const workflow of subdirs(path.join(session, "subagents", "workflows"))) {
        const journal = path.join(workflow, "journal.jsonl")
        if (fs.existsSync(journal)) journals.push(journal)
      }
    }
  }
  return journals.sort(compareCodePoints)
}

function subdirs(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => path.join(dir, entry.name))
}

function reportResults(journal: string): string[] {
  const labels = new Map<unknown, unknown>()
  const reports: string[] = []
  for (const record of readJsonl(journal).records) {
    if (record["type"] === "started") labels.set(record["key"], record["label"])
    if (record["type"] === "result" && labels.get(record["key"]) === REPORT_LABEL && typeof record["result"] === "string") reports.push(record["result"])
  }
  return reports
}

function runOf(text: string, journal: string, skipped: Skips): Run | null {
  const report = parseReport(text)
  if (report === null) return skip(skipped, "no verdict or lenses-fired line")
  const claims = [...text.matchAll(EVIDENCE_LINE)].map((match) => claimOf(match[1] as string)).filter((claim) => claim !== null)
  const first = claims[0]
  if (first === undefined) return skip(skipped, "no KEEL-EVIDENCE line")
  if (typeof first["run_id"] !== "string" || typeof first["root_run_id"] !== "string") return skip(skipped, "no run_id")
  const repoRoots = claims.map((claim) => claim["repo_root"]).filter((root): root is string => typeof root === "string")
  return { runId: first["run_id"], rootRunId: first["root_run_id"], repoRoots, journal, report }
}

function claimOf(text: string): Record<string, unknown> | null {
  try {
    const claim: unknown = JSON.parse(text)
    return isJsonObject(claim) ? claim : null
  } catch {
    return null
  }
}

function keepRun(run: Run, since: string, allRounds: boolean, skipped: Skips): boolean {
  const reason = skipReason(run, since, allRounds)
  if (reason !== null) skip(skipped, reason)
  return reason === null
}

function skipReason(run: Run, since: string, allRounds: boolean): string | null {
  if (run.repoRoots.length > 0 && run.repoRoots.every((root) => SANDBOX_ROOTS.some((prefix) => root.startsWith(prefix)))) return "eval sandbox repo"
  if (!allRounds && run.runId !== run.rootRunId) return "delta round"
  if (runDate(run.runId) < since) return "before --since"
  return null
}

function runDate(runId: string): string {
  const match = RUN_DATE.exec(runId)
  return match === null ? "0000-00-00" : `${match[1]}-${match[2]}-${match[3]}`
}

function skip(skipped: Skips, reason: string): null {
  skipped[reason] = (skipped[reason] ?? 0) + 1
  return null
}

interface RunScore {
  run: Run
  score: Rescored
}

function summarize(formula: ScoreFormula, scores: RunScore[], lowest: number): object {
  const values = scores.map(({ score }) => score.value).filter((value): value is number => value !== null)
  const lenses = new Map<string, number[]>()
  for (const { score } of scores) {
    for (const lens of score.lenses ?? []) lenses.set(lens.lens, [...(lenses.get(lens.lens) ?? []), lens.value])
  }
  return {
    version: formula.version,
    scored: values.length,
    na: scores.length - values.length,
    ...distribution(values),
    by_lens: [...lenses].map(([lens, lensValues]) => ({ lens, runs: lensValues.length, ...distribution(lensValues) }))
      .sort((left, right) => (left.mean ?? 0) - (right.mean ?? 0) || compareCodePoints(left.lens, right.lens)),
    lowest: scores.filter(({ score }) => score.value !== null)
      .sort((left, right) => (left.score.value as number) - (right.score.value as number) || compareCodePoints(left.run.runId, right.run.runId))
      .slice(0, lowest).map(describeRun),
  }
}

function distribution(values: number[]): { mean: number | null, median: number | null, p10: number | null, below_90: number | null } {
  if (values.length === 0) return { mean: null, median: null, p10: null, below_90: null }
  const sorted = [...values].sort((left, right) => left - right)
  return {
    mean: round(values.reduce((sum, value) => sum + value, 0) / values.length),
    median: percentile(sorted, 0.5),
    p10: percentile(sorted, 0.1),
    below_90: round(values.filter((value) => value < PASSING_SCORE).length / values.length),
  }
}

function percentile(sorted: number[], fraction: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))] as number
}

function round(value: number): number {
  return Math.round(value * 100) / 100
}

function describeRun({ run, score }: RunScore): object {
  return { run_id: run.runId, repo_roots: run.repoRoots, verdict: run.report.verdict, score: score.value, ...score.counts }
}

function moved(before: RunScore[], after: RunScore[], lowest: number): object[] {
  return after.map((entry, index) => ({ entry, delta: (entry.score.value ?? 0) - (before[index]!.score.value ?? 0), from: before[index]!.score.value }))
    .filter(({ entry, delta }) => entry.score.value !== null && delta !== 0)
    .sort((left, right) => Math.abs(right.delta) - Math.abs(left.delta) || compareCodePoints(left.entry.run.runId, right.entry.run.runId))
    .slice(0, lowest)
    .map(({ entry, delta, from }) => ({ run_id: entry.run.runId, from, to: entry.score.value, delta }))
}

function backfillLog(scores: RunScore[]): { appended: number, already_logged: number } {
  const logged = new Set(readJsonl(path.join(evidenceEnv.logsDir(), SCORES_LOG)).records
    .map((record) => `${record["run_id"]}\t${record["score_version"]}`))
  const fresh = scores.filter(({ run, score }) => !logged.has(`${run.runId}\t${score.version}`))
  const ts = evidenceEnv.iso(evidenceEnv.utcNow())
  evidenceEnv.appendRecords(SCORES_LOG, fresh.map(({ run, score }) => ({
    ts, source: BACKFILL_SOURCE, run_id: run.runId, root_run_id: run.rootRunId, repo_roots: run.repoRoots, verdict: run.report.verdict,
    score: score.value, high: score.counts?.high ?? null, medium: score.counts?.medium ?? null, low: score.counts?.low ?? null,
    score_version: score.version, round: run.runId === run.rootRunId ? "root" : "delta",
    lenses: score.lenses?.map(({ lens, value, high, medium, low }) => ({ lens, score: value, high, medium, low })) ?? null,
  })))
  return { appended: fresh.length, already_logged: scores.length - fresh.length }
}

runMain(main)
