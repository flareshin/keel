import fs from "node:fs"
import path from "node:path"

import { isTestPath } from "../../../lib/evidence/risk.ts"
import { fileSize, InvalidUtf8Error, isFile, readUtf8 } from "./files.ts"
import { runGitOrThrow } from "./gitutil.ts"
import { isJsonObject, parseJson } from "./json.ts"

export interface CoreSize {
  non_test_loc: number
  design_md_bytes: number
}

export interface CoreBaseline extends CoreSize {
  since: string
  why: string
}

export class BaselineError extends Error {}

export const BASELINE_FILE = path.join("measure", "core-size-baseline.json")
const EXECUTABLE_MODE = "100755"
const CODE_EXTENSIONS = new Set([".py", ".js", ".mjs", ".sh", ".ts"])
const NEWLINE_BYTE = 0x0a

export function measureCoreSize(keelHome: string): CoreSize {
  const index = runGitOrThrow(keelHome, ["ls-files", "-s", "-z"])
  let lines = 0
  for (const entry of index.split("\0").filter((candidate) => candidate !== "")) {
    const tab = entry.indexOf("\t")
    const meta = entry.slice(0, tab)
    const trackedPath = entry.slice(tab + 1)
    const isCode = meta.split(/\s+/)[0] === EXECUTABLE_MODE || CODE_EXTENSIONS.has(path.extname(trackedPath))
    if (!isTestPath(trackedPath) && isCode) lines += countLines(path.join(keelHome, trackedPath))
  }
  return { non_test_loc: lines, design_md_bytes: fileSize(path.join(keelHome, "docs", "DESIGN.md")) }
}

export function newestBaseline(keelHome: string): CoreBaseline {
  const file = path.join(keelHome, BASELINE_FILE)
  if (!isFile(file)) throw new BaselineError(`${BASELINE_FILE} is missing`)
  const newest = entriesOf(file).at(-1)
  if (!isBaseline(newest)) throw new BaselineError(`${BASELINE_FILE}: the newest entry needs since, why and positive design_md_bytes and non_test_loc`)
  return newest
}

function entriesOf(file: string): unknown[] {
  try {
    const parsed = parseJson(readUtf8(file))
    if (isJsonObject(parsed) && Array.isArray(parsed["entries"])) return parsed["entries"]
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof InvalidUtf8Error)) throw error
  }
  throw new BaselineError(`${BASELINE_FILE}: expected {"entries": [...]} as JSON`)
}

function isBaseline(entry: unknown): entry is CoreBaseline {
  return isJsonObject(entry)
    && typeof entry["since"] === "string"
    && typeof entry["why"] === "string"
    && isPositiveNumber(entry["design_md_bytes"])
    && isPositiveNumber(entry["non_test_loc"])
}

function isPositiveNumber(value: unknown): boolean {
  return typeof value === "number" && value > 0
}

function countLines(file: string): number {
  if (!isFile(file)) return 0
  return fs.readFileSync(file).reduce((count, byte) => (byte === NEWLINE_BYTE ? count + 1 : count), 0)
}
