import { firesLogName } from "../../measure/lib/measurekit/fireslog.ts";
import { dataDir } from "../lib/hookkit/env.ts";
import { describeError, RecursionError, ValueError } from "../lib/hookkit/errors.ts";
import { getField, isNonEmptyString, isRecord } from "../lib/hookkit/fields.ts";
import { isSystemError, linesFromEnd } from "../lib/hookkit/files.ts";
import { FireLog } from "../lib/hookkit/fires.ts";
import { parsePayload } from "../lib/hookkit/json.ts";
import { joinPath } from "../lib/hookkit/paths.ts";
import * as protocol from "../lib/hookkit/protocol.ts";
import type { Payload } from "../lib/hookkit/protocol.ts";
import { readStdin } from "../lib/hookkit/stdio.ts";
import { isOwnerPrompt } from "../lib/hookkit/transcript.ts";
import type { Entry } from "../lib/hookkit/transcript.ts";
import { editsFile, latestTurnEntries, scanAdvisorTurn, writesThroughBash } from "./stop-advisor.ts";

const HOOK = "ship-gate";
const RULE = "K1";
const EVENT = "PreToolUse";
const CUE_OUTCOME = "warn";
const CUE_DETAIL = "advisor cue before the turn's first write";
const MS_PER_SECOND = 1000;
export const ADVISOR_CUE = `[${RULE}] ${HOOK}: advisor not called yet this turn; call advisor() before writing the deliverable.`;

function main(): number {
  let payload: Payload;
  try {
    payload = parsePayload(readStdin());
  } catch (error) {
    if (error instanceof ValueError || error instanceof RecursionError) return protocol.EXIT_PASS;
    throw error;
  }
  return cueAdvisor(payload);
}

export function cueAdvisor(payload: Payload): number {
  const fires = new FireLog(HOOK, getField(payload, "session_id") as string | null);
  try {
    if (!isFirstUnadvisedWrite(payload, fires.session)) return protocol.EXIT_PASS;
  } catch (error) {
    if (!isSystemError(error)) fires.append(RULE, "error", { detail: describeError(error) });
    return protocol.EXIT_PASS;
  }
  fires.append(RULE, CUE_OUTCOME, { detail: CUE_DETAIL });
  return protocol.warn(EVENT, ADVISOR_CUE);
}

function isFirstUnadvisedWrite(payload: Payload, session: string): boolean {
  if (getField(payload, "hook_event_name") !== EVENT || protocol.isSubagent(payload)) return false;
  const tool = protocol.toolName(payload);
  const toolArgs = protocol.toolInput(payload);
  if (!editsFile(tool, toolArgs) && !writesThroughBash(tool, toolArgs)) return false;
  const transcript = getField(payload, "transcript_path");
  if (!isNonEmptyString(transcript)) return false;
  const pendingCall = getField(payload, "tool_use_id");
  const entries = latestTurnEntries(transcript);
  const { advisorAvailable, work } = scanAdvisorTurn(entries, isNonEmptyString(pendingCall) ? pendingCall : null);
  if (!advisorAvailable || work === null || work.advisorCalled || work.fileEdits + work.bashWrites > 0) return false;
  return !cuedSincePrompt(session, entries.find(isOwnerPrompt));
}

function cuedSincePrompt(session: string, prompt: Entry | undefined): boolean {
  const promptMs = prompt === undefined ? Number.NaN : Date.parse(String(getField(prompt, "timestamp")));
  if (Number.isNaN(promptMs)) return false;
  const promptSecondMs = promptMs - (promptMs % MS_PER_SECOND);
  for (const fire of firesNewestFirst(session)) {
    const firedMs = Date.parse(String(getField(fire, "ts")));
    if (firedMs < promptSecondMs) return false;
    if (isThisCue(fire, session)) return true;
  }
  return false;
}

function* firesNewestFirst(session: string): Generator<Record<string, unknown>> {
  const path = joinPath(dataDir(), "logs", firesLogName(session, dataDir()));
  try {
    for (const line of linesFromEnd(path)) {
      const fire = parsedFire(line);
      if (fire !== null) yield fire;
    }
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOENT") return;
    throw error;
  }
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

function isThisCue(fire: Record<string, unknown>, session: string): boolean {
  return getField(fire, "session") === session && getField(fire, "hook") === HOOK && getField(fire, "rule_id") === RULE
    && getField(fire, "outcome") === CUE_OUTCOME && getField(fire, "detail") === CUE_DETAIL;
}

if (import.meta.main) process.exitCode = main();
