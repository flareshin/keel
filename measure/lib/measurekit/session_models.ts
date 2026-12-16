import fs from "node:fs"
import path from "node:path"

import * as env from "./env.ts"
import { isDir, isUnderTempRoot } from "./files.ts"
import { compareCodePoints, isJsonObject, parseJson } from "./json.ts"
import type { JsonObject } from "./json.ts"
import { isOnOrAfter } from "./metrics.ts"

const CHUNK_BYTES = 65536
const NEWLINE = 0x0a
const SYNTHETIC_MODEL = "<synthetic>"

interface SessionStart {
  model: string
  ts: string
}

export function workingModel(since: string): string | null {
  const starts = new Map<string, number>()
  for (const file of mainSessionFiles(since)) {
    const start = firstAssistantStart(file)
    if (start === null || start.model === SYNTHETIC_MODEL || !isOnOrAfter(start.ts, since)) continue
    starts.set(start.model, (starts.get(start.model) ?? 0) + 1)
  }
  const ranked = [...starts].sort(([modelA, countA], [modelB, countB]) => countB - countA || compareCodePoints(modelA, modelB))
  return ranked[0]?.[0] ?? null
}

function mainSessionFiles(since: string): string[] {
  const projectsDir = path.join(env.dataDir(), "projects")
  if (!isDir(projectsDir)) return []
  const projects = fs.readdirSync(projectsDir).filter((name) => !isUnderTempRoot(name.replaceAll("-", "/") + "/"))
  const files = projects.flatMap((name) => jsonlFilesIn(path.join(projectsDir, name)))
  return files.filter((file) => isOnOrAfter(fs.statSync(file).mtime.toISOString(), since))
}

function jsonlFilesIn(dir: string): string[] {
  if (!isDir(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
    .map((entry) => path.join(dir, entry.name))
}

function firstAssistantStart(file: string): SessionStart | null {
  for (const line of linesOf(file)) {
    const start = assistantStart(parseLine(line))
    if (start !== null) return start
  }
  return null
}

function assistantStart(record: JsonObject | null): SessionStart | null {
  if (record?.["type"] !== "assistant") return null
  const message = record["message"]
  const model = isJsonObject(message) ? message["model"] : undefined
  const ts = record["timestamp"]
  return typeof model === "string" && typeof ts === "string" ? { model, ts } : null
}

function parseLine(line: string): JsonObject | null {
  try {
    const record = parseJson(line)
    return isJsonObject(record) ? record : null
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}

function* linesOf(file: string): Generator<string> {
  const descriptor = fs.openSync(file, "r")
  try {
    const chunk = Buffer.alloc(CHUNK_BYTES)
    let pending = Buffer.alloc(0)
    for (let read = fs.readSync(descriptor, chunk, 0, CHUNK_BYTES, null); read > 0; read = fs.readSync(descriptor, chunk, 0, CHUNK_BYTES, null)) {
      pending = Buffer.concat([pending, chunk.subarray(0, read)])
      for (let end = pending.indexOf(NEWLINE); end >= 0; end = pending.indexOf(NEWLINE)) {
        yield pending.subarray(0, end).toString("utf8")
        pending = pending.subarray(end + 1)
      }
    }
    if (pending.length > 0) yield pending.toString("utf8")
  } finally {
    fs.closeSync(descriptor)
  }
}
