#!/usr/bin/env node
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { KEEL_PLUGIN_ID } from "../../lib/link/settings_json.ts"
import {
  choiceOption, EXIT_NEGATIVE, EXIT_OK, EXIT_USAGE, flagOption, noPositionals, parseCommandLine, positiveIntOption, printJson, runMain,
  stringOption, usageError,
} from "../lib/measurekit/cli.ts"
import type { CommandSpec } from "../lib/measurekit/cli.ts"
import { appendJsonl, readJsonl } from "../lib/measurekit/datafiles.ts"
import { compactUtcSeconds, utcSeconds } from "../lib/measurekit/dates.ts"
import * as env from "../lib/measurekit/env.ts"
import { expandHome, readUtf8 } from "../lib/measurekit/files.ts"
import { displayText, isJsonObject, JSON_INDENT, parseJson, stringifySorted } from "../lib/measurekit/json.ts"
import type { JsonObject, JsonValue } from "../lib/measurekit/json.ts"
import { pluginListCli, PluginListUnavailable } from "../lib/measurekit/plugin_list.ts"
import { CaseError, SPLITS } from "./lib/evalkit/cases.ts"
import { cliConfigDir, declaredVaultRoot, servedFilesRoot, sha256 } from "./lib/evalkit/liveconfig.ts"
import { loadReviewCases, selectReviewCases } from "./lib/evalkit/reviewcases.ts"
import type { ReviewCase } from "./lib/evalkit/reviewcases.ts"
import { gradeResult, suiteNumbers } from "./lib/evalkit/reviewgrade.ts"
import type { MeasuredRecall, RunGrade, SplitNumbers, StageNumbers, StageRecall, SuiteNumbers } from "./lib/evalkit/reviewgrade.ts"
import { BuildError, buildCaseRepo, lensPromptHash, reviewCommand, runFault, runReview } from "./lib/evalkit/reviewrun.ts"
import type { ReviewRun } from "./lib/evalkit/reviewrun.ts"
import { pathsPastSeal } from "./lib/evalkit/reviewseal.ts"
import type { ReadSeal } from "./lib/evalkit/reviewseal.ts"
import { CLAUDE_BINARY, findOnPath } from "./lib/evalkit/runner.ts"

const DEFAULT_REPEAT = 3
const DEFAULT_MODEL = "sonnet"
const DEFAULT_TIMEOUT_SECONDS = 1800
const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"]
const RAW_DIR_PREFIX = "keel-review-eval-"
const SUMMARY_LOG = "keel-review-eval.jsonl"
const OWNER_CHECKOUTS = "git"
const SERVED_SKILLS = "skills"
const SESSION_MEMORY_DIRS = path.join("projects", "*", "memory")
const REVIEWER_FILES = ["agents/auditor.md", "agents/reporter.md", "workflows/adversarial-audit.js", "workflows/lens-review.js", "workflows/review-lenses.json"]
const COMMAND: CommandSpec = {
  prog: "measure/evals/review-eval",
  usage: "measure/evals/review-eval [-h] [--split {train,holdout}] [--case CASE] [--repeat N] [--model MODEL] [--timeout-seconds S] [--effort LEVEL] [--dry-run] [--regrade RAW_DIR]",
  description: "Score the lens-review reviewer on known incidents and clean diffs.",
  argumentHelp: [
    ["--split {train,holdout}", "run one split only"],
    ["--case CASE", "run one case only"],
    ["--repeat N", `reviews per case (default ${DEFAULT_REPEAT})`],
    ["--model MODEL", `model of the session that starts the workflow (default ${DEFAULT_MODEL}); the reviewer agents use lens-review's own`],
    ["--timeout-seconds S", `per-review limit (default ${DEFAULT_TIMEOUT_SECONDS})`],
    ["--effort LEVEL", `lens-review's audit effort for every review, one of ${EFFORT_LEVELS.join(", ")} (default: lens-review picks it from the risk tier)`],
    ["--dry-run", "build every case repo and print the plan; run nothing"],
    ["--regrade RAW_DIR", "grade an earlier run's saved workflow records again; calls no claude"],
  ],
  options: {
    split: { type: "string" }, case: { type: "string" }, repeat: { type: "string" }, model: { type: "string" },
    "timeout-seconds": { type: "string" }, effort: { type: "string" }, "dry-run": { type: "boolean" }, regrade: { type: "string" },
  },
}

interface ReviewEvalArgs {
  split: string | undefined
  caseId: string | undefined
  repeat: number
  model: string
  timeoutSeconds: number
  effort: string | null
  dryRun: boolean
  regrade: string | undefined
}

interface RunConfig {
  full_run: boolean
  repeat: number
  model: string
  timeout_seconds: number
  effort: string | null
  config_dir: string
  command: string[]
  reviewer_root: string | null
  reviewer: ReviewerFingerprint
  seal: ReadSeal
  cases: { id: string; split: string; clean: boolean }[]
}

type ReviewerFingerprint = { [file: string]: string | null }

type LensPrompts = { [caseRun: string]: string | null }

type ReviewerChanges = { [caseRun: string]: ReviewerFingerprint }

type PastSeal = { [caseRun: string]: string[] }

interface Fault {
  case: string
  run: number
  reason: string
}

function main(argv: string[]): number {
  const args = parseReviewEvalArgs(argv)
  let cases: ReviewCase[]
  try {
    cases = selectReviewCases(loadReviewCases([env.keelHome(), env.overlayDir()]), args.split, args.caseId)
  } catch (error) {
    if (!(error instanceof CaseError)) throw error
    process.stderr.write(`review-eval: ${error.message}\n`)
    return EXIT_USAGE
  }
  if (args.regrade) return regrade(args.regrade, cases)
  const problem = planProblem(cases)
  if (problem) {
    process.stderr.write(`review-eval: ${problem}\n`)
    return EXIT_USAGE
  }
  const config = runConfig(args, cases)
  const perSplit = SPLITS.map((split) => `${split} ${cases.filter((candidate) => candidate.split === split).length}`).join(", ")
  process.stderr.write(
    `review-eval: ${cases.length} cases (${perSplit}) x ${config.repeat} = ${cases.length * config.repeat} reviews, driver model ${config.model}\n`,
  )
  if (args.dryRun) {
    printJson(config)
    return EXIT_OK
  }
  const rawDir = createRawDir(config)
  const runs = runAll(cases, config, rawDir)
  const report = buildReport(config, runs, rawDir)
  if (config.full_run) appendJsonl(path.join(env.logsDir(), SUMMARY_LOG), summaryLine(report))
  printJson(report)
  printSummary(report)
  return report.faults.length > 0 ? EXIT_NEGATIVE : EXIT_OK
}

function parseReviewEvalArgs(argv: string[]): ReviewEvalArgs {
  const parsed = parseCommandLine(COMMAND, argv)
  noPositionals(COMMAND, parsed)
  const args: ReviewEvalArgs = {
    split: choiceOption(COMMAND, "--split", stringOption(parsed, "split"), SPLITS),
    caseId: stringOption(parsed, "case"),
    repeat: positiveIntOption(COMMAND, "--repeat", stringOption(parsed, "repeat"), DEFAULT_REPEAT),
    model: stringOption(parsed, "model") ?? DEFAULT_MODEL,
    timeoutSeconds: positiveIntOption(COMMAND, "--timeout-seconds", stringOption(parsed, "timeout-seconds"), DEFAULT_TIMEOUT_SECONDS),
    effort: choiceOption(COMMAND, "--effort", stringOption(parsed, "effort"), EFFORT_LEVELS) ?? null,
    dryRun: flagOption(parsed, "dry-run"),
    regrade: stringOption(parsed, "regrade"),
  }
  if (args.regrade && (args.split || args.caseId || args.dryRun)) {
    usageError(COMMAND, "--regrade takes its cases from the raw dir; drop --split, --case and --dry-run")
  }
  return args
}

function planProblem(cases: ReviewCase[]): string | null {
  if (cases.length === 0) return "no case selected"
  if (findOnPath(CLAUDE_BINARY) === null) return `no \`${CLAUDE_BINARY}\` on PATH`
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "tmp"))
  try {
    for (const planned of cases) buildCaseRepo(planned, path.join(parent, planned.id))
  } catch (error) {
    if (error instanceof BuildError) return error.message
    throw error
  } finally {
    fs.rmSync(parent, { recursive: true, force: true })
  }
  return null
}

function runConfig(args: ReviewEvalArgs, cases: ReviewCase[]): RunConfig {
  const configDir = cliConfigDir()
  const model = args.model
  const reviewerRoot = servedReviewerRoot(configDir)
  const seal = readSeal(reviewerRoot, configDir)
  return {
    full_run: args.split === undefined && args.caseId === undefined,
    repeat: args.repeat, model, timeout_seconds: args.timeoutSeconds, effort: args.effort, config_dir: configDir,
    command: reviewCommand(model, seal, env.dataDir()), reviewer_root: reviewerRoot, reviewer: reviewerFingerprint(reviewerRoot), seal,
    cases: cases.map((planned) => ({ id: planned.id, split: planned.split, clean: planned.isClean })),
  }
}

function readSeal(reviewerRoot: string | null, configDir: string): ReadSeal {
  const roots = [env.keelHome(), env.overlayDir(), reviewerRoot, path.join(configDir, SERVED_SKILLS)]
  const readable = roots.filter((root): root is string => root !== null).map((root) => path.resolve(root))
  const vaultRoot = declaredVaultRoot(env.overlayDir())
  const sealed = [path.join(os.homedir(), OWNER_CHECKOUTS), vaultRoot === null ? null : path.resolve(expandHome(vaultRoot)), path.join(configDir, SESSION_MEMORY_DIRS)]
  return { sealed_dirs: sealed.filter((dir): dir is string => dir !== null), readable_roots: [...new Set(readable)] }
}

function servedReviewerRoot(configDir: string): string | null {
  try {
    const root = servedFilesRoot(configDir, pluginListCli())
    if (root === null) warnUnfingerprinted(`the plugin list names no ${KEEL_PLUGIN_ID}`)
    return root
  } catch (error) {
    if (!(error instanceof PluginListUnavailable)) throw error
    warnUnfingerprinted(error.message)
    return null
  }
}

function warnUnfingerprinted(reason: string): void {
  process.stderr.write(`review-eval: reviewer files not fingerprinted: ${reason}\n`)
}

function reviewerFingerprint(servedRoot: string | null): ReviewerFingerprint {
  const fingerprint: ReviewerFingerprint = {}
  for (const name of REVIEWER_FILES) fingerprint[name] = servedRoot === null ? null : sha256(path.join(servedRoot, name))
  return fingerprint
}

function createRawDir(config: RunConfig): string {
  const rawDir = path.join(env.logsDir(), `${RAW_DIR_PREFIX}${compactUtcSeconds(new Date())}-${randomBytes(2).toString("hex")}`)
  fs.mkdirSync(rawDir, { recursive: true })
  writeJson(path.join(rawDir, "config.json"), config)
  return rawDir
}

interface RunAllResult {
  grades: RunGrade[]
  faults: Fault[]
  lensPrompts: LensPrompts
  reviewerChanges: ReviewerChanges
  pastSeal: PastSeal
}

function runAll(cases: ReviewCase[], config: RunConfig, rawDir: string): RunAllResult {
  const grades: RunGrade[] = []
  const faults: Fault[] = []
  const lensPrompts: LensPrompts = {}
  const reviewerChanges: ReviewerChanges = {}
  const pastSeal: PastSeal = {}
  let lastReviewer = config.reviewer
  for (const planned of cases) {
    for (let index = 1; index <= config.repeat; index++) {
      const run = runReview(planned, config.command, config.config_dir, config.timeout_seconds, config.effort)
      const fault = runFault(run, config.timeout_seconds)
      const record = run.workflowRecord
      const grade = fault === null && record !== null ? gradeResult(planned, index, record["result"]) : null
      lensPrompts[`${planned.id}-${index}`] = record === null ? null : lensPromptHash(record, run.repo)
      const escaped = record === null ? [] : pathsPastSeal(record, config.seal, os.homedir())
      if (escaped.length > 0) pastSeal[`${planned.id}-${index}`] = escaped
      saveRun(rawDir, planned, index, run, fault, grade)
      if (fault !== null) faults.push({ case: planned.id, run: index, reason: fault })
      else if (grade !== null) grades.push(grade)
      const outcome = fault !== null ? "FAULT " + fault : describe(grade as RunGrade)
      process.stderr.write(`  ${planned.id} ${index}/${config.repeat}: ${outcome}\n`)
      const reviewer = reviewerFingerprint(config.reviewer_root)
      if (stringifySorted(reviewer) !== stringifySorted(lastReviewer)) {
        reviewerChanges[`${planned.id}-${index}`] = reviewer
        process.stderr.write(`review-eval: reviewer files changed during ${planned.id}-${index}; compare this run's numbers with care\n`)
        lastReviewer = reviewer
      }
    }
  }
  return { grades, faults, lensPrompts, reviewerChanges, pastSeal }
}

function describe(grade: RunGrade): string {
  if (grade.case.isClean) return `clean, ${grade.blocking} blocking`
  return `${grade.hit ? "hit" : "miss"}, ${grade.blocking} blocking`
}

function saveRun(rawDir: string, reviewed: ReviewCase, index: number, run: ReviewRun, fault: string | null, grade: RunGrade | null): void {
  const stem = path.join(rawDir, `${reviewed.id}-${index}`)
  fs.writeFileSync(stem + ".stream.jsonl", run.streamText, "utf8")
  fs.writeFileSync(stem + ".stderr.txt", run.stderrText, "utf8")
  if (run.workflowRecord !== null) writeJson(stem + ".workflow.json", run.workflowRecord)
  appendJsonl(path.join(rawDir, "runs.jsonl"), {
    case: reviewed.id, run: index, exit: run.exitCode, timed_out: run.timedOut, fault,
    blocking: grade ? grade.blocking : null, hit: grade ? grade.hit : null, pass: grade ? grade.passed : null,
  })
}

interface Report {
  full_run: boolean
  repeat: number
  effort: string | null
  reviewer_root: string | null
  reviewer: ReviewerFingerprint
  reviewer_changes: ReviewerChanges
  seal: ReadSeal
  past_seal: PastSeal
  raw_dir: string
  numbers: SuiteNumbers
  faults: Fault[]
  lens_prompts: LensPrompts
  cases: { id: string; split: string; clean: boolean; runs: { run: number; pass: boolean; blocking: number }[] }[]
}

function buildReport(config: RunConfig, runs: RunAllResult, rawDir: string): Report {
  const { grades, faults, lensPrompts, reviewerChanges, pastSeal } = runs
  return {
    full_run: config.full_run, repeat: config.repeat, effort: config.effort,
    reviewer_root: config.reviewer_root, reviewer: config.reviewer, reviewer_changes: reviewerChanges,
    seal: config.seal, past_seal: pastSeal, raw_dir: rawDir,
    numbers: suiteNumbers(grades), faults, lens_prompts: lensPrompts,
    cases: config.cases.map((planned) => ({
      id: planned.id, split: planned.split, clean: planned.clean,
      runs: grades.filter((grade) => grade.case.id === planned.id).map((grade) => ({ run: grade.run, pass: grade.passed, blocking: grade.blocking })),
    })),
  }
}

function summaryLine(report: Report): object {
  return {
    ts: utcSeconds(new Date()), reviewer_root: report.reviewer_root, reviewer: report.reviewer, reviewer_changes: report.reviewer_changes,
    repeat: report.repeat, effort: report.effort, numbers: report.numbers, faults: report.faults.length, lens_prompts: report.lens_prompts,
    raw_dir: path.basename(report.raw_dir),
  }
}

function floatText(value: number | null): string {
  return value === null ? "none" : String(value)
}

function printSummary(report: Report): void {
  const numbers = report.numbers
  for (const split of SPLITS) {
    const part: SplitNumbers = numbers[split as "train" | "holdout"]
    process.stderr.write(
      `review-eval ${split}: recall ${floatText(part.recall)} (${part.hits}/${part.defect_runs}), noise ${floatText(part.noise_rate)} ` +
      `(${part.noisy_runs}/${part.clean_runs} clean runs), recall stdev ${floatText(part.recall_stdev)}\n`,
    )
    process.stderr.write(`review-eval ${split} stages: ${describeStages(part.stages)}\n`)
    process.stderr.write(`review-eval ${split} described: ${describeMeasured(part.described)}\n`)
  }
    process.stderr.write(
    `review-eval: case agreement ${floatText(numbers.case_agreement)}, headroom ${numbers.headroom ? "yes" : "none (train recall 1.0, noise 0)"}, ` +
    `faults ${report.faults.length}; raw: ${report.raw_dir}\n`,
  )
}

function describeStages(stages: StageNumbers): string {
  const stage = (name: string, part: StageRecall) => `${name} ${describeRecall(part)}`
  return `raw ${describeMeasured(stages.raw)}, ${stage("verified", stages.verified)}, ${stage("blocking", stages.blocking)}; ` +
    `lost at verification ${stages.lost_at_verification}, at report ${stages.lost_at_report}`
}

function describeRecall(part: StageRecall, extra: string = ""): string {
  return `${floatText(part.recall)} (${part.hits}/${part.defect_runs}${extra})`
}

function describeMeasured(part: MeasuredRecall): string {
  return describeRecall(part, `, ${part.unmeasured_runs} unmeasured`)
}

function regrade(rawDir: string, cases: ReviewCase[]): number {
  const byId = new Map(cases.map((planned) => [planned.id, planned]))
  const { records, malformed } = readJsonl(path.join(rawDir, "runs.jsonl"))
  if (malformed > 0 || records.length === 0) {
    process.stderr.write(`review-eval: ${rawDir}/runs.jsonl is missing, empty or malformed\n`)
    return EXIT_USAGE
  }
  const unknown = [...new Set(records.map((record) => record["case"] as string).filter((caseId) => !byId.has(caseId)))].sort()
  if (unknown.length > 0) {
    process.stderr.write(`review-eval: case(s) ${unknown.join(", ")} are no longer in the case files\n`)
    return EXIT_USAGE
  }
  const seal = recordedSeal(rawDir)
  const pastSeal: PastSeal = {}
  const graded = records.filter((record) => !record["fault"]).map((record) => {
    const reviewed = byId.get(record["case"] as string) as ReviewCase
    const workflow = savedWorkflow(rawDir, reviewed, record)
    const escaped = pathsPastSeal(workflow, seal, os.homedir())
    if (escaped.length > 0) pastSeal[`${reviewed.id}-${record["run"]}`] = escaped
    return { record, grade: gradeResult(reviewed, record["run"] as number, workflow["result"]) }
  })
  const same = graded.filter(({ record, grade }) => record["hit"] === grade.hit && record["blocking"] === grade.blocking).length
  printJson({
    regraded_from: path.basename(path.normalize(rawDir)), runs: graded.length, same_grade: same, past_seal: pastSeal,
    numbers: suiteNumbers(graded.map(({ grade }) => grade)),
  })
  process.stderr.write(`review-eval: regrade ${same}/${graded.length} runs graded the same\n`)
  return same === graded.length ? EXIT_OK : EXIT_NEGATIVE
}

function recordedSeal(rawDir: string): ReadSeal {
  const config = parseJson(readUtf8(path.join(rawDir, "config.json")))
  if (!isJsonObject(config)) throw new TypeError(`config.json of ${rawDir} is not an object: ${displayText(config)}`)
  const seal = config["seal"]
  if (seal !== undefined) {
    const sealedDirs = isJsonObject(seal) ? recordedSealedDirs(seal) : undefined
    if (!isJsonObject(seal) || !isStringList(sealedDirs) || !isStringList(seal["readable_roots"])) {
      throw new TypeError(`config.json of ${rawDir} holds a malformed seal: ${displayText(seal)}`)
    }
    return { sealed_dirs: sealedDirs, readable_roots: seal["readable_roots"] }
  }
  const reviewerRoot = config["reviewer_root"]
  return readSeal(typeof reviewerRoot === "string" ? reviewerRoot : null, cliConfigDir())
}

function recordedSealedDirs(seal: JsonObject): JsonValue | undefined {
  const singleDir = seal["sealed_dir"]
  return typeof singleDir === "string" ? [singleDir] : seal["sealed_dirs"]
}

function isStringList(value: JsonValue | undefined): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
}

function savedWorkflow(rawDir: string, reviewed: ReviewCase, record: JsonObject): JsonObject {
  const workflow = parseJson(readUtf8(path.join(rawDir, `${reviewed.id}-${record["run"]}.workflow.json`)))
  if (!isJsonObject(workflow)) throw new TypeError(`workflow record of ${reviewed.id} is not an object: ${displayText(workflow)}`)
  return workflow
}

function writeJson(file: string, value: object): void {
  fs.writeFileSync(file, stringifySorted(value, JSON_INDENT) + "\n", "utf8")
}

runMain(main)
