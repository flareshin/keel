import { describeError, RecursionError, ValueError } from "../lib/hookkit/errors.ts";
import { getField, isNonEmptyString } from "../lib/hookkit/fields.ts";
import { isSystemError } from "../lib/hookkit/files.ts";
import { FireLog } from "../lib/hookkit/fires.ts";
import { parsePayload } from "../lib/hookkit/json.ts";
import * as protocol from "../lib/hookkit/protocol.ts";
import type { Payload } from "../lib/hookkit/protocol.ts";
import { readStdin } from "../lib/hookkit/stdio.ts";
import { editsFile, scanAdvisorTurn, writesThroughBash } from "./stop-advisor.ts";

const HOOK = "ship-gate";
const RULE = "K1";
const EVENT = "PreToolUse";
const CUE_DETAIL = "advisor cue before the turn's first write";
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
    if (!isFirstUnadvisedWrite(payload)) return protocol.EXIT_PASS;
  } catch (error) {
    if (!isSystemError(error)) fires.append(RULE, "error", { detail: describeError(error) });
    return protocol.EXIT_PASS;
  }
  fires.append(RULE, "warn", { detail: CUE_DETAIL });
  return protocol.warn(EVENT, ADVISOR_CUE);
}

function isFirstUnadvisedWrite(payload: Payload): boolean {
  if (getField(payload, "hook_event_name") !== EVENT || protocol.isSubagent(payload)) return false;
  const tool = protocol.toolName(payload);
  const toolArgs = protocol.toolInput(payload);
  if (!editsFile(tool, toolArgs) && !writesThroughBash(tool, toolArgs)) return false;
  const transcript = getField(payload, "transcript_path");
  if (!isNonEmptyString(transcript)) return false;
  const pendingCall = getField(payload, "tool_use_id");
  const { advisorAvailable, work } = scanAdvisorTurn(transcript, isNonEmptyString(pendingCall) ? pendingCall : null);
  return advisorAvailable && work !== null && !work.advisorCalled && work.fileEdits + work.bashWrites === 0;
}

if (import.meta.main) process.exitCode = main();
