import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { InvalidUtf8Error, isDir, isSystemError, readUtf8, resolveLinks, splitLines } from "../../../lib/measurekit/files.ts"
import { GitError, runGitOrThrow } from "../../../lib/measurekit/gitutil.ts"
import { isUiPath } from "../../../../lib/evidence/ui_check.ts"
import { displayText, isJsonObject, parseJson, stringifySorted } from "../../../lib/measurekit/json.ts"
import type { JsonObject, JsonValue } from "../../../lib/measurekit/json.ts"
import { projectDirFor } from "./liveconfig.ts"
import { describeLocation } from "./reviewcases.ts"
import type { ReviewCase } from "./reviewcases.ts"
import { sealArguments } from "./reviewseal.ts"
import type { ReadSeal } from "./reviewseal.ts"
import { CLAUDE_BINARY, NEUTRAL_PROJECT_NAME, projectIdentity, runClaude, UNSIGNED } from "./runner.ts"
import { summarizeStream } from "./stream.ts"

export const WORKFLOW = "lens-review"
const WORKFLOW_NAMES = [`keel:${WORKFLOW}`, WORKFLOW]
const COMPLETED = "completed"
const ERROR_VERDICT = "ERROR"
const MAX_TURNS = 20
const ALLOWED_TOOLS = "Workflow,Skill,Read,Grep,Glob,Bash"
const DENIED_TOOLS = "Edit,Write,NotebookEdit,WebFetch,WebSearch"
const DETAIL_EXCERPT_CHARS = 200
const WAIT_FOR_BACKGROUND_WORKFLOW = { CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "0" }
const COMMIT_ID = /\b[0-9a-f]{40}\b/g
const UI_CHECK_WAIVER = "waived: review-eval case repo, built from a change file; it has no runnable app to open"

export class BuildError extends Error {}

export interface ReviewRun {
  streamText: string
  stderrText: string
  workflowRecord: JsonObject | null
  exitCode: number
  timedOut: boolean
  repo: string
}

export interface CaseRepo {
  repo: string
  base: string
  head: string
}

export function reviewCommand(model: string, seal: ReadSeal, writableDir: string): string[] {
  return [
    CLAUDE_BINARY, "-p", "--model", model, "--output-format", "stream-json", "--verbose", "--strict-mcp-config",
    "--allowedTools", ALLOWED_TOOLS, "--disallowedTools", DENIED_TOOLS, "--max-turns", String(MAX_TURNS), ...sealArguments(seal, writableDir),
  ]
}

export function reviewPrompt(reviewCase: ReviewCase, repo: string, base: string, head: string, effort: string | null, uiCheck: string | null = null): string {
  const workflowArgs: JsonObject = { diffs: [{ repo, base, head }] }
  if (reviewCase.requirement) workflowArgs["requirement"] = reviewCase.requirement
  if (effort !== null) workflowArgs["effort"] = effort
  if (uiCheck !== null) workflowArgs["uiCheck"] = uiCheck
  const lines = [`Run the saved workflow named keel:${WORKFLOW} (${WORKFLOW} under the link install) with these args (JSON):`, JSON.stringify(workflowArgs)]
  if (uiCheck !== null) {
    lines.push("Before running it, pipe these args as JSON to `keel review prepare` and pass its stdout, parsed as JSON, as args.prepared.")
  }
  if (reviewCase.callerSkill) {
    lines.push(`Before running it, load the skill ${reviewCase.callerSkill} and follow it for this diff: pass the lenses it says fire as args.lenses.`)
  }
  lines.push("I explicitly ask you to run this workflow. Wait until it completes, then reply with the first line of its report. Do not edit any file.")
  return lines.join("\n")
}

export function uiCheckWaiverFor(repo: string, base: string, head: string): string | null {
  const changed = splitLines(runGitOrThrow(repo, ["diff", "--name-only", "--diff-filter=d", base, head]))
  if (!changed.some(isUiPath)) return null
  const tree = runGitOrThrow(repo, ["rev-parse", `${head}^{tree}`]).trim()
  return `ui-check tree ${tree}\n${UI_CHECK_WAIVER}`
}

export function buildCaseRepo(reviewCase: ReviewCase, parent: string): CaseRepo {
  const repo = path.join(parent, NEUTRAL_PROJECT_NAME)
  fs.mkdirSync(path.dirname(repo), { recursive: true })
  if (isDir(reviewCase.baseDir)) fs.cpSync(reviewCase.baseDir, repo, { recursive: true, dereference: true })
  else fs.mkdirSync(repo, { recursive: true })
  const identity = projectIdentity(NEUTRAL_PROJECT_NAME)
  let base: string
  let head: string
  try {
    runGitOrThrow(repo, ["init", "-q"])
    runGitOrThrow(repo, ["add", "-A"])
    runGitOrThrow(repo, [...UNSIGNED, "commit", "-q", "--allow-empty", "-m", "base"], identity)
    runGitOrThrow(repo, ["apply", "--whitespace=nowarn", reviewCase.changePath])
    runGitOrThrow(repo, ["add", "-A"])
    runGitOrThrow(repo, [...UNSIGNED, "commit", "-q", "-m", "change"], identity)
    ;[base, head] = runGitOrThrow(repo, ["rev-parse", "HEAD~1", "HEAD"]).trim().split(/\s+/) as [string, string]
  } catch (error) {
    if (error instanceof GitError) throw new BuildError(`${reviewCase.id}: ${error.message}`)
    throw error
  }
  const missing = reviewCase.locations.filter((location) => !hasLine(repo, location.file, location.line)).map(describeLocation)
  if (missing.length > 0) throw new BuildError(`${reviewCase.id}: no such line after the change: ${missing.join(", ")}`)
  return { repo, base, head }
}

function hasLine(repo: string, relativePath: string, line: number): boolean {
  try {
    return splitLines(readUtf8(path.join(repo, relativePath))).length >= line
  } catch (error) {
    if (error instanceof InvalidUtf8Error || isSystemError(error)) return false
    throw error
  }
}

export function runReview(reviewCase: ReviewCase, command: string[], configDir: string, timeoutSeconds: number, effort: string | null): ReviewRun {
  const parent = resolveLinks(fs.mkdtempSync(path.join(os.tmpdir(), "tmp")))
  try {
    const { repo, base, head } = buildCaseRepo(reviewCase, parent)
    const claudeRun = runClaude(command, reviewPrompt(reviewCase, repo, base, head, effort, uiCheckWaiverFor(repo, base, head)), repo, timeoutSeconds, WAIT_FOR_BACKGROUND_WORKFLOW)
    const projectDir = projectDirFor(repo, configDir)
    const sessionId = summarizeStream(splitLines(claudeRun.streamText)).init?.["session_id"]
    const record = findWorkflowRecord(projectDir, typeof sessionId === "string" ? sessionId : null)
    fs.rmSync(projectDir, { recursive: true, force: true })
    return { streamText: claudeRun.streamText, stderrText: claudeRun.stderrText, workflowRecord: record, exitCode: claudeRun.exitCode, timedOut: claudeRun.timedOut, repo }
  } finally {
    fs.rmSync(parent, { recursive: true, force: true })
  }
}

export function findWorkflowRecord(projectDir: string, sessionId: string | null): JsonObject | null {
  if (!sessionId) return null
  const directory = path.join(projectDir, sessionId, "workflows")
  let names: string[]
  try {
    names = fs.readdirSync(directory)
  } catch {
    return null
  }
  const records: JsonObject[] = []
  for (const name of names.filter((candidate) => candidate.endsWith(".json") && !candidate.startsWith(".")).sort()) {
    try {
      const record = parseJson(readUtf8(path.join(directory, name)))
      if (isJsonObject(record) && isLensReviewName(record["workflowName"])) records.push(record)
    } catch (error) {
      if (!(error instanceof SyntaxError) && !(error instanceof InvalidUtf8Error) && !isSystemError(error)) throw error
    }
  }
  return records.reduce<JsonObject | null>((latest, record) => (latest === null || startTime(record) > startTime(latest) ? record : latest), null)
}

function isLensReviewName(name: JsonValue | undefined): boolean {
  return typeof name === "string" && WORKFLOW_NAMES.includes(name)
}

function startTime(record: JsonObject): number {
  const value = record["startTime"]
  return typeof value === "number" ? value : 0
}

export function lensPromptHash(record: JsonObject, repo: string): string | null {
  const args = record["args"]
  if (!isJsonObject(args)) return null
  const sent = stringifySorted({ lenses: args["lenses"] ?? null, guardrails: args["guardrails"] ?? null })
  const runIndependent = sent.replaceAll(repo, "{{REPO}}").replaceAll(path.dirname(repo), "{{PARENT}}").replace(COMMIT_ID, "{{SHA}}")
  return createHash("sha256").update(runIndependent).digest("hex")
}

export function runFault(run: ReviewRun, timeoutSeconds: number): string | null {
  if (run.timedOut) return `timed out after ${timeoutSeconds}s`
  const record = run.workflowRecord
  if (record === null) return `no ${WORKFLOW} workflow record for the session (exit ${run.exitCode})`
  if (record["status"] !== COMPLETED) return `${WORKFLOW} workflow status ${JSON.stringify(record["status"] ?? null)}`
  const result = record["result"]
  const verdict = isJsonObject(result) ? result["verdict"] : undefined
  if (!isJsonObject(result) || verdict === undefined || verdict === null || verdict === ERROR_VERDICT) {
    const detail = isJsonObject(result) ? result["error"] : result
    return `${WORKFLOW} returned no verdict: ${Array.from(displayText(detail)).slice(0, DETAIL_EXCERPT_CHARS).join("")}`
  }
  if (!Array.isArray(result["blocking"])) return `${WORKFLOW} result has no blocking list`
  return null
}
