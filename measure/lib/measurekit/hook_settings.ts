import path from "node:path"

import { isJsonObject } from "./json.ts"
import type { JsonObject, JsonValue } from "./json.ts"
import { shlexSplit, ShlexError } from "./shlex.ts"

const SCRIPT_INTERPRETERS = new Set(["python3", "python", "bash", "sh", "node"])
const MATCH_ALL = new Set(["", "*"])
const EXACT_LIST_MATCHER = /^[A-Za-z0-9_\-|, ]*$/
const EXACT_LIST_SEPARATOR = /\s*[|,]\s*/
const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/

export class Registration {
  readonly event: string
  readonly matcher: string
  readonly hook: JsonObject

  constructor(event: string, matcher: string, hook: JsonObject) {
    this.event = event
    this.matcher = matcher
    this.hook = hook
  }

  get command(): string {
    return this.hook["command"] as string
  }

  get script(): string {
    let words: string[]
    try {
      words = shlexSplit(this.command)
    } catch (error) {
      if (error instanceof ShlexError) return this.command
      throw error
    }
    const firstCommandWord = words.findIndex((word) => !ENV_ASSIGNMENT_RE.test(word))
    if (firstCommandWord === -1) return this.command
    return words.slice(firstCommandWord).find((word) => !word.startsWith("-") && !SCRIPT_INTERPRETERS.has(path.basename(word))) ?? this.command
  }

  get hookName(): string {
    return path.basename(this.script, path.extname(this.script))
  }

  coversTool(toolName: string): boolean {
    if (MATCH_ALL.has(this.matcher)) return true
    if (this.readsAsRegex()) return matchesAsRegex(this.matcher, toolName)
    return this.listedTools().includes(toolName)
  }

  listedTools(): string[] {
    if (MATCH_ALL.has(this.matcher) || this.readsAsRegex()) return []
    return this.matcher.trim().split(EXACT_LIST_SEPARATOR)
  }

  readsAsRegex(): boolean {
    return !MATCH_ALL.has(this.matcher) && !EXACT_LIST_MATCHER.test(this.matcher)
  }
}

function matchesAsRegex(matcher: string, toolName: string): boolean {
  let pattern: RegExp
  try {
    pattern = new RegExp(matcher)
  } catch (error) {
    if (error instanceof SyntaxError) return false
    throw error
  }
  return pattern.test(toolName)
}

export function iterRegistrations(hooks: JsonValue | undefined): Registration[] {
  return iterHookEntries(hooks).filter((entry) => isCommandHook(entry.hook))
}

export function iterHookEntries(hooks: JsonValue | undefined): Registration[] {
  const entries: Registration[] = []
  if (!isJsonObject(hooks)) return entries
  for (const [event, groups] of Object.entries(hooks)) {
    for (const group of Array.isArray(groups) ? groups : []) {
      if (!isJsonObject(group)) continue
      const matcher = group["matcher"]
      const matcherText = typeof matcher === "string" ? matcher : ""
      const groupHooks = group["hooks"]
      for (const hook of Array.isArray(groupHooks) ? groupHooks : []) {
        if (isJsonObject(hook)) entries.push(new Registration(event, matcherText, hook))
      }
    }
  }
  return entries
}

export function isCommandHook(hook: JsonObject): boolean {
  return typeof hook["command"] === "string"
}
