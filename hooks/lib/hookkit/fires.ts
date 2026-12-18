import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { dataDir } from "./env.ts";
import { isSystemError } from "./files.ts";
import { joinPath } from "./paths.ts";
import { isRecord, textOrEmpty } from "./fields.ts";
import { truncate } from "./text.ts";
import { firesLogName } from "../../../measure/lib/measurekit/fireslog.ts";
import { stringifySorted } from "../../../measure/lib/measurekit/json.ts";

export const DETAIL_LIMIT = 200;

export function utcNow(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

export class FireLog {
  readonly hook: string;
  readonly session: string;

  constructor(hook: string, session: string | null | undefined) {
    this.hook = hook;
    this.session = typeof session === "string" && session !== "" ? session : "-";
  }

  append(ruleId: string, outcome: string, optional: Record<string, unknown> = {}): void {
    const record: Record<string, unknown> = {
      ts: utcNow(), rule_id: ruleId, hook: this.hook, outcome, session: this.session,
    };
    for (const [key, value] of Object.entries(optional)) {
      if (value === null || value === undefined) continue;
      record[key] = key === "detail" ? truncate(textOrEmpty(value, "detail"), DETAIL_LIMIT) : value;
    }
    const path = firesLogPath(this.session);
    try {
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, stringifySorted(record) + "\n", "utf8");
    } catch (error) {
      if (!isSystemError(error)) throw error;
      process.stderr.write(`${this.hook}: could not append keel-fires.jsonl (${describeError(error)})\n`);
    }
  }
}

function describeError(error: unknown): string {
  return `${(error as Error).name}(${(error as Error).message})`;
}

export function firesLogPath(session: string): string {
  return joinPath(dataDir(), "logs", firesLogName(session, dataDir()));
}

export function parseFireLine(line: string): Record<string, unknown> | null {
  if (line.trim() === "") return null;
  try {
    const value: unknown = JSON.parse(line);
    return isRecord(value) ? value : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}
