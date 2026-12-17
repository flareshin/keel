import { describeError } from "../lib/hookkit/errors.ts";
import { editTarget, getField, isRecord } from "../lib/hookkit/fields.ts";
import { FireLog } from "../lib/hookkit/fires.ts";
import * as protocol from "../lib/hookkit/protocol.ts";
import type { Payload } from "../lib/hookkit/protocol.ts";
import { writeStderr } from "../lib/hookkit/stdio.ts";
import { linesFromEnd } from "../lib/hookkit/files.ts";
import { contentOf, isOwnerPrompt, iterEntries, parseEntry } from "../lib/hookkit/transcript.ts";
import type { Entry } from "../lib/hookkit/transcript.ts";
import { commandWritesFiles, isScratchPath, SCRATCH_PREFIXES } from "../lib/hookkit/writes.ts";

const HOOK = "ship-gate";
const RULE = "K1";
const ADVISOR_TOOL = "advisor";
const ADVISOR_ATTACHMENT = "advisor_tool";
const ADVISOR_ATTACHMENT_TEXT = `"${ADVISOR_ATTACHMENT}"`;
const SUBSTANTIVE_TOOL_CALLS = 6;
export const CALL_ADVISOR = "Call advisor() now, weigh its advice, then finish the turn.";

interface TurnWork {
  toolCalls: number;
  fileEdits: number;
  bashWrites: number;
  advisorCalled: boolean;
}

export interface AdvisorTurn {
  advisorAvailable: boolean;
  work: TurnWork | null;
}

export function advisorReminder(payload: Payload, session: string): string | null {
  const transcript = getField(payload, "transcript_path");
  if (typeof transcript !== "string") return null;
  let work: TurnWork | null;
  try {
    work = unadvisedTurn(transcript);
  } catch (error) {
    writeStderr(`${HOOK}: advisor call at Stop not judged: ${describeError(error)}\n`);
    return null;
  }
  if (work === null) return null;
  const detail = `${work.fileEdits} file edits, ${work.bashWrites} Bash commands that can write files`;
  new FireLog(HOOK, session).append(RULE, "block", { detail });
  const summary = `no advisor call in this turn (${detail})`;
  const bullets: protocol.Bullet[] = [[RULE, "The advisor is available in this session and was not called since the owner's latest prompt."]];
  return protocol.formatMessage(HOOK, summary, bullets, CALL_ADVISOR);
}

function unadvisedTurn(transcript: string): TurnWork | null {
  const { advisorAvailable, work } = scanAdvisorTurn(iterEntries(transcript));
  if (!advisorAvailable || work === null || work.advisorCalled) return null;
  return mayHaveChangedFiles(work) ? work : null;
}

export function scanAdvisorTurn(entries: Iterable<Entry>, pendingCallId: string | null = null): AdvisorTurn {
  const turn: AdvisorTurn = { advisorAvailable: false, work: null };
  for (const entry of entries) {
    if (getField(entry, "isSidechain") === true) continue;
    const availability = advisorAvailability(entry);
    if (availability !== null) turn.advisorAvailable = availability;
    if (isOwnerPrompt(entry)) {
      turn.work = { toolCalls: 0, fileEdits: 0, bashWrites: 0, advisorCalled: false };
    } else if (turn.work !== null && getField(entry, "type") === "assistant") {
      const reachedPendingCall = countWorkBefore(turn.work, entry, pendingCallId);
      if (reachedPendingCall) break;
    }
  }
  return turn;
}

export function latestTurnEntries(transcript: string): Entry[] {
  const newestFirst: Entry[] = [];
  let promptFound = false;
  let availabilityFound = false;
  for (const line of linesFromEnd(transcript)) {
    if (promptFound && availabilityFound) break;
    if (promptFound && !line.includes(ADVISOR_ATTACHMENT_TEXT)) continue;
    const entry = parseEntry(line);
    if (entry === null || getField(entry, "isSidechain") === true) continue;
    const isAvailability = advisorAvailability(entry) !== null;
    if (promptFound && !isAvailability) continue;
    newestFirst.push(entry);
    promptFound ||= isOwnerPrompt(entry);
    availabilityFound ||= isAvailability;
  }
  return newestFirst.reverse();
}

function mayHaveChangedFiles(turn: TurnWork): boolean {
  return turn.fileEdits > 0 || (turn.bashWrites > 0 && turn.toolCalls >= SUBSTANTIVE_TOOL_CALLS);
}

function advisorAvailability(entry: Entry): boolean | null {
  const attachment = getField(entry, "attachment");
  if (!isRecord(attachment) || getField(attachment, "type") !== ADVISOR_ATTACHMENT) return null;
  return getField(attachment, "available") === true;
}

function countWorkBefore(turn: TurnWork, entry: Entry, pendingCallId: string | null): boolean {
  const content = contentOf(entry);
  if (!Array.isArray(content)) return false;
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (pendingCallId !== null && getField(block, "id") === pendingCallId) return true;
    const name = getField(block, "name");
    if (typeof name !== "string") continue;
    const kind = getField(block, "type");
    if (kind === "server_tool_use" && name === ADVISOR_TOOL) turn.advisorCalled = true;
    if (kind !== "tool_use") continue;
    turn.toolCalls += 1;
    const input = getField(block, "input");
    const toolArgs = isRecord(input) ? input : {};
    if (editsFile(name.toLowerCase(), toolArgs)) turn.fileEdits += 1;
    if (writesThroughBash(name.toLowerCase(), toolArgs)) turn.bashWrites += 1;
  }
  return false;
}

export function editsFile(tool: string, toolArgs: Record<string, unknown>): boolean {
  return protocol.FILE_EDIT_TOOLS.has(tool) && !isScratchPath(editTarget(toolArgs).path);
}

export function writesThroughBash(tool: string, toolArgs: Record<string, unknown>): boolean {
  const command = getField(toolArgs, "command");
  return tool === "bash" && typeof command === "string" && commandWritesFiles(command, SCRATCH_PREFIXES);
}
