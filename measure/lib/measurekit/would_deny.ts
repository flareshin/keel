import path from "node:path"

import { readJsonl } from "./datafiles.ts"
import * as env from "./env.ts"
import { InvalidUtf8Error, isSystemError } from "./files.ts"
import { FIRES_LOG, isSyntheticSession, WOULD_DENY } from "./fireslog.ts"
import type { JsonObject, JsonValue } from "./json.ts"
import { OBSERVE, validateRow } from "./ledger.ts"
import type { LedgerRow } from "./ledger.ts"
import { isWithinWindow } from "./metrics.ts"

const EXAMPLES = 5
const EXAMPLE_KEYS = ["ts", "hook", "session", "repo", "detail"]

interface RuleWouldDeny {
  count: number
  sessions: number
  examples: JsonObject[]
}

export function summarizeWouldDeny(rows: LedgerRow[], since: string): { observing: string[]; rules: Record<string, RuleWouldDeny> } | { error: string } {
  let fires: JsonObject[]
  try {
    fires = readJsonl(path.join(env.logsDir(), FIRES_LOG)).records
  } catch (error) {
    if (!(error instanceof InvalidUtf8Error || isSystemError(error))) throw error
    return { error: `unreadable ${FIRES_LOG}: ${error.message}` }
  }
  const observing = rows.filter((row) => row.status === OBSERVE && validateRow(row).length === 0).map((row) => row.id)
  const wouldDeny = fires.filter((fire) => fire["outcome"] === WOULD_DENY && !isSyntheticSession(fire["session"]) && isWithinWindow(fire, since))
  const rules: Record<string, RuleWouldDeny> = {}
  for (const ruleId of [...new Set(wouldDeny.map((fire) => String(fire["rule_id"])))].sort()) {
    const ruleFires = wouldDeny.filter((fire) => fire["rule_id"] === ruleId)
    const newestFirst = [...ruleFires].sort((left, right) => String(right["ts"]).localeCompare(String(left["ts"])))
    rules[ruleId] = {
      count: ruleFires.length,
      sessions: new Set(ruleFires.map((fire) => fire["session"])).size,
      examples: newestFirst.slice(0, EXAMPLES).map(exampleOf),
    }
  }
  return { observing, rules }
}

function exampleOf(fire: JsonObject): JsonObject {
  const present = EXAMPLE_KEYS.filter((key) => fire[key] !== undefined).map((key): [string, JsonValue] => [key, fire[key] as JsonValue])
  return Object.fromEntries(present)
}
