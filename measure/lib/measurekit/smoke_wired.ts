import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { Refused } from "../../../lib/link/config.ts"
import { loadPluginHooks, pluginHooksPath } from "../../../lib/link/fragments.ts"
import { LinkStateError, readRecordedMode } from "../../../lib/link/settings_json.ts"
import { readJsonl } from "./datafiles.ts"
import { InvalidUtf8Error, isFile, isSystemError, readUtf8, resolveLinks } from "./files.ts"
import { NO_SESSION, WOULD_DENY } from "./fireslog.ts"
import { iterRegistrations } from "./hook_settings.ts"
import type { Registration } from "./hook_settings.ts"
import { displayText, isJsonObject, parseJson } from "./json.ts"
import type { JsonObject, JsonValue } from "./json.ts"
import { activeStackNames, hookRowsInForce, KEEL_SOURCE, OBSERVE, StackNameError } from "./ledger.ts"
import type { LedgerRow } from "./ledger.ts"
import { FAIL, PASS } from "./metrics.ts"
import { isUnder, mainWorktreeOverlay } from "./overlay_checkout.ts"
import { runProcess } from "./subprocess.ts"
import { TimeoutExpired } from "./timeout.ts"
import { assertion, firstItems } from "./smoke_context.ts"
import type { Assertion, SmokeContext } from "./smoke_context.ts"

const FIXTURES_DIR = path.join("tests", "hooks", "fixtures")
const TMP_PLACEHOLDER = "{{TMP}}"
const DEFAULT_TIMEOUT_SECONDS = 60
const DENY = "deny"
const PLUGIN_ROOT_PLACEHOLDER = "${CLAUDE_PLUGIN_ROOT}"

class Unproven extends Error {}

interface LiveHooks {
  registrations: Registration[]
  registeredIn: string
}

interface FiresLogMark {
  file: string
  size: bigint | null
}

interface FixtureRun {
  fixture: JsonObject
  exitCode: number
  fires: JsonObject[]
}

export function checkWiredFires(ctx: SmokeContext): Assertion[] {
  let rows: LedgerRow[]
  let live: LiveHooks
  try {
    rows = hookRowsInForce(ctx.ledgers, activeStackNames(ctx.overlayDir))
    live = liveHooks(ctx)
  } catch (error) {
    if (isUnreadableSetup(error)) return [assertion("wired-fires", "all", FAIL, (error as Error).message)]
    throw error
  }
  if (rows.length === 0) return [assertion("wired-fires", "all", FAIL, "0 hook-layer rows recognized")]
  const realFires = markFiresLog(path.join(ctx.dataDir, "logs", "keel-fires.jsonl"))
  const fixtureSessions = new Set<string>()
  const problems = rows.map((row) => badFixtureProblem(row, ctx, live, fixtureSessions)).filter(isProblem)
  const hookNames = [...new Set(rows.map((row) => row.hookName as string))].sort()
  problems.push(...hookNames.map((hook) => goodFixtureProblem(hook, ctx, live, fixtureSessions)).filter(isProblem))
  if (fixtureFiresLeaked(realFires, fixtureSessions)) problems.push("the real keel-fires.jsonl changed during the run (a hook ignores KEEL_DATA_DIR)")
  if (problems.length > 0) return [assertion("wired-fires", "all", FAIL, firstItems(problems))]
  return [assertion("wired-fires", "all", PASS, `${rows.length} rows fired on bad fixtures, ${hookNames.length} hooks quiet on good ones`)]
}

function isUnreadableSetup(error: unknown): boolean {
  return error instanceof StackNameError || error instanceof Refused || error instanceof LinkStateError || error instanceof SyntaxError || error instanceof InvalidUtf8Error || isSystemError(error)
}

function isProblem(problem: string | null): problem is string {
  return problem !== null
}

function badFixtureProblem(row: LedgerRow, ctx: SmokeContext, live: LiveHooks, fixtureSessions: Set<string>): string | null {
  const checkout = row.source === KEEL_SOURCE ? ctx.keelHome : ctx.overlayDir
  const fixturePath = path.join(checkout, FIXTURES_DIR, `${row.id}.bad.json`)
  let run: FixtureRun
  try {
    run = runFixture(fixturePath, row.hookName as string, live, fixtureSessions)
  } catch (error) {
    if (error instanceof Unproven) return `${row.id}: ${error.message}`
    throw error
  }
  const expected = run.fixture["expect"]
  const accepted = acceptedOutcomes(row, expected)
  if (run.fires.some((fire) => fire["rule_id"] === row.id && accepted.includes(fire["outcome"]))) return null
  return `${row.id}: bad fixture logged no ${displayText(expected)} fires line for ${row.id} (exit ${run.exitCode})`
}

export function acceptedOutcomes(row: LedgerRow, expected: JsonValue | undefined): (JsonValue | undefined)[] {
  return row.status === OBSERVE && expected === DENY ? [expected, WOULD_DENY] : [expected]
}

function goodFixtureProblem(hook: string, ctx: SmokeContext, live: LiveHooks, fixtureSessions: Set<string>): string | null {
  const fixturePath = path.join(hookCheckout(hook, ctx, live.registrations), FIXTURES_DIR, `${hook}.good.json`)
  let run: FixtureRun
  try {
    run = runFixture(fixturePath, hook, live, fixtureSessions)
  } catch (error) {
    if (error instanceof Unproven) return `${hook}: ${error.message}`
    throw error
  }
  if (run.fires.length > 0) return `${hook}: good fixture fired ${[...new Set(run.fires.map((fire) => displayText(fire["rule_id"])))].sort().join(", ")}`
  if (run.exitCode !== 0) return `${hook}: good fixture exited ${run.exitCode}`
  return null
}

function hookCheckout(hook: string, ctx: SmokeContext, registrations: Registration[]): string {
  const mainOverlay = mainWorktreeOverlay(ctx.overlayDir)
  const overlays = new Set([resolveLinks(ctx.overlayDir), ...(mainOverlay === null ? [] : [mainOverlay])])
  const fromOverlay = registrations.some((registration) => registration.hookName === hook && isUnder(registration.script, overlays))
  return fromOverlay ? ctx.overlayDir : ctx.keelHome
}

function runFixture(fixturePath: string, hook: string, live: LiveHooks, fixtureSessions: Set<string>): FixtureRun {
  const fixture = readFixture(fixturePath)
  const payload = fixture["payload"] as JsonObject
  if (typeof payload["session_id"] === "string") fixtureSessions.add(payload["session_id"])
  const registration = findRegistration(live, hook, payload)
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "keel-wired-"))
  try {
    const env = { ...process.env, KEEL_DATA_DIR: path.join(tempDir, "data"), KEEL_OVERLAY_DIR: path.join(tempDir, "overlay") }
    const setup = fixture["setup"]
    for (const command of Array.isArray(setup) ? setup : []) {
      if (runProcess(String(command), { shell: true, cwd: tempDir, env }).returncode !== 0) {
        throw new Unproven(`setup command failed in ${path.basename(fixturePath)}: ${displayText(command)}`)
      }
    }
    const stdin = jsonTextWith(payload, TMP_PLACEHOLDER, tempDir)
    let completed
    try {
      completed = runProcess(registration.command, { shell: true, input: stdin, cwd: tempDir, env, timeoutSeconds: hookTimeout(registration) })
    } catch (error) {
      if (error instanceof TimeoutExpired) throw new Unproven(`hook timed out on ${path.basename(fixturePath)}`)
      throw error
    }
    const { records: fires } = readJsonl(path.join(tempDir, "data", "logs", "keel-fires.jsonl"))
    return { fixture, exitCode: completed.returncode, fires }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
}

function hookTimeout(registration: Registration): number {
  const timeout = registration.hook["timeout"]
  if (timeout === undefined) return DEFAULT_TIMEOUT_SECONDS
  if (typeof timeout === "number") return timeout
  throw new TypeError(`timeout must be a number, got ${displayText(timeout)}`)
}

function readFixture(fixturePath: string): JsonObject {
  if (!isFile(fixturePath)) throw new Unproven(`missing fixture ${fixturePath}`)
  let fixture: JsonValue
  try {
    fixture = parseJson(readUtf8(fixturePath))
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof InvalidUtf8Error) throw new Unproven(`unreadable fixture ${fixturePath}: ${error.message}`)
    throw error
  }
  if (!isJsonObject(fixture) || !isJsonObject(fixture["payload"])) throw new Unproven(`fixture ${fixturePath} has no payload object`)
  return fixture
}

function findRegistration(live: LiveHooks, hook: string, payload: JsonObject): Registration {
  const event = payload["hook_event_name"]
  const tool = payload["tool_name"]
  for (const registration of live.registrations) {
    if (registration.hookName === hook && registration.event === event && (tool === undefined || tool === null || registration.coversTool(tool as string))) {
      if (!isFile(registration.script)) throw new Unproven(`script missing: ${registration.script}`)
      return registration
    }
  }
  throw new Unproven(`no ${displayText(event)}[${tool === undefined || tool === null || tool === "" ? "*" : displayText(tool)}] registration of hook ${hook} in ${live.registeredIn}`)
}

function liveHooks(ctx: SmokeContext): LiveHooks {
  const fromSettings = iterRegistrations(settingsHooks(ctx.dataDir))
  if (readRecordedMode(ctx) !== "plugin") return { registrations: fromSettings, registeredIn: "settings.json" }
  const fromPlugin = iterRegistrations(withPluginRoot(loadPluginHooks(ctx), ctx.keelHome))
  return { registrations: [...fromSettings, ...fromPlugin], registeredIn: `settings.json or ${pluginHooksPath(ctx)}` }
}

export function withPluginRoot(hooks: JsonObject, pluginRoot: string): JsonValue {
  return parseJson(jsonTextWith(hooks, PLUGIN_ROOT_PLACEHOLDER, pluginRoot))
}

function jsonTextWith(value: JsonValue, placeholder: string, text: string): string {
  const escaped = JSON.stringify(text).slice(1, -1)
  return JSON.stringify(value).replaceAll(placeholder, () => escaped)
}

function settingsHooks(dataDir: string): JsonValue | undefined {
  const settingsPath = path.join(dataDir, "settings.json")
  if (!isFile(settingsPath)) return {}
  const settings = parseJson(readUtf8(settingsPath))
  return isJsonObject(settings) ? (settings["hooks"] ?? {}) : {}
}

function markFiresLog(file: string): FiresLogMark {
  return { file, size: sizeOf(file) }
}

function fixtureFiresLeaked(mark: FiresLogMark, fixtureSessions: Set<string>): boolean {
  const size = sizeOf(mark.file)
  if (size === mark.size) return false
  if (size === null || (mark.size !== null && size < mark.size)) return true
  return linesAppendedSince(mark).some((line) => !isOtherSessionsLine(line, fixtureSessions))
}

function isOtherSessionsLine(line: string, fixtureSessions: Set<string>): boolean {
  let record: JsonValue
  try {
    record = parseJson(line)
  } catch (error) {
    if (error instanceof SyntaxError) return false
    throw error
  }
  const session = isJsonObject(record) ? record["session"] : undefined
  return typeof session === "string" && session !== "" && session !== NO_SESSION && !fixtureSessions.has(session)
}

function linesAppendedSince(mark: FiresLogMark): string[] {
  const appended = fs.readFileSync(mark.file).subarray(Number(mark.size ?? 0n)).toString("utf8")
  return appended.split("\n").filter((line) => line.trim() !== "")
}

function sizeOf(file: string): bigint | null {
  try {
    return fs.statSync(file, { bigint: true }).size
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
}
