import { readFileSync } from "node:fs";
import { firesLogName } from "../../measure/lib/measurekit/fireslog.ts";
import { dataDir } from "../lib/hookkit/env.ts";
import { describeError } from "../lib/hookkit/errors.ts";
import { getField, isRecord } from "../lib/hookkit/fields.ts";
import { isSystemError } from "../lib/hookkit/files.ts";
import { FireLog } from "../lib/hookkit/fires.ts";
import { joinPath } from "../lib/hookkit/paths.ts";
import * as protocol from "../lib/hookkit/protocol.ts";
import type { Payload } from "../lib/hookkit/protocol.ts";
import { writeStderr } from "../lib/hookkit/stdio.ts";
import { iterEntries } from "../lib/hookkit/transcript.ts";
import type { Entry } from "../lib/hookkit/transcript.ts";

const HOOK = "ship-gate";
const RULE = "K1";
const REVIEW_HOOK = "report-gate";
const REFUSED_WRITE = "write-review exit ";
const OWNER_ORIGIN = "human";
export const RERUN_REFUSED_REVIEWS = "Report each of those reviews as not recorded, fix the cause the refusal names, rerun the review, and confirm its report-gate record line before calling it PASS.";

export function refusedEvidenceReminder(payload: Payload, session: string): string | null {
  const transcript = getField(payload, "transcript_path");
  if (typeof transcript !== "string") return null;
  try {
    const promptMs = latestOwnerPromptMs(transcript);
    if (promptMs === null) return null;
    const refusals = refusedReviewWritesSince(session, promptMs);
    if (refusals.length === 0) return null;
    new FireLog(HOOK, session).append(RULE, "block", { detail: `${refusals.length} refused review evidence write(s) this turn` });
    const bullets: protocol.Bullet[] = refusals.map((detail) => [RULE, detail]);
    const summary = `report-gate refused ${refusals.length} review evidence write(s) since the owner's latest prompt, so those verdicts are not evidence`;
    return protocol.formatMessage(HOOK, summary, bullets, RERUN_REFUSED_REVIEWS);
  } catch (error) {
    if (!isSystemError(error)) throw error;
    writeStderr(`${HOOK}: refused review evidence at Stop not judged: ${describeError(error)}\n`);
    return null;
  }
}

function latestOwnerPromptMs(transcript: string): number | null {
  let latest: number | null = null;
  for (const entry of iterEntries(transcript)) {
    if (getField(entry, "isSidechain") === true || !isOwnerPrompt(entry)) continue;
    const timestamp = getField(entry, "timestamp");
    latest = typeof timestamp === "string" && !Number.isNaN(Date.parse(timestamp)) ? Date.parse(timestamp) : null;
  }
  return latest;
}

function isOwnerPrompt(entry: Entry): boolean {
  const origin = getField(entry, "origin");
  return getField(entry, "type") === "user" && isRecord(origin) && getField(origin, "kind") === OWNER_ORIGIN;
}

function refusedReviewWritesSince(session: string, sinceMs: number): string[] {
  const path = joinPath(dataDir(), "logs", firesLogName(session, dataDir()));
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOENT") return [];
    throw error;
  }
  return text.split("\n").flatMap((line) => {
    const fire = parsedFire(line);
    if (fire === null || !isRefusedReviewWrite(fire, session)) return [];
    const firedMs = Date.parse(String(getField(fire, "ts")));
    return firedMs >= sinceMs ? [String(getField(fire, "detail"))] : [];
  });
}

function parsedFire(line: string): Record<string, unknown> | null {
  if (line.trim() === "") return null;
  try {
    const value: unknown = JSON.parse(line);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function isRefusedReviewWrite(fire: Record<string, unknown>, session: string): boolean {
  const detail = getField(fire, "detail");
  return getField(fire, "session") === session && getField(fire, "hook") === REVIEW_HOOK && getField(fire, "outcome") === "warn"
    && typeof detail === "string" && detail.startsWith(REFUSED_WRITE);
}
