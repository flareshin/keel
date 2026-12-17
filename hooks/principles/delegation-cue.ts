import { FireLog } from "../lib/hookkit/fires.ts";
import { getField, textField } from "../lib/hookkit/fields.ts";
import { describeError } from "../lib/hookkit/errors.ts";
import { tryReadText } from "../lib/hookkit/files.ts";
import * as protocol from "../lib/hookkit/protocol.ts";
import type { Payload } from "../lib/hookkit/protocol.ts";

export const CUE_EVENT = "PreToolUse";
const HOOK = "principles";
const RULE = "K4";
const DISPATCH_TOOLS: ReadonlySet<string> = new Set(["agent", "task", "workflow"]);
const BRIEF_SKILL_LOADED = /Base directory for this skill: [^"\n]*\/skills\/(?:deepening-prompts|authoring-agents)(?![\w-])/u;
export const DELEGATION_CUE =
  "[K4] keel: this call hands work to an agent before /deepening-prompts is loaded; if its brief carries the owner's loose words, " +
  "load /deepening-prompts and write the next brief from it (/authoring-agents for a new agent or brief form); " +
  "a fully specified or mechanical task goes through as written.";

export function cueDelegation(payload: Payload): number {
  const fires = new FireLog(HOOK, getField(payload, "session_id") as string | null);
  try {
    if (!needsCue(payload)) return protocol.EXIT_PASS;
    fires.append(RULE, "warn", { detail: "delegation cue" });
    return protocol.warn(CUE_EVENT, DELEGATION_CUE);
  } catch (error) {
    fires.append(RULE, "error", { detail: describeError(error) });
    return protocol.EXIT_PASS;
  }
}

function needsCue(payload: Payload): boolean {
  if (!DISPATCH_TOOLS.has(protocol.toolName(payload)) || protocol.isSubagent(payload)) return false;
  return !briefSkillLoaded(textField(payload, "transcript_path"));
}

function briefSkillLoaded(transcriptPath: string): boolean {
  if (transcriptPath === "") return false;
  const transcript = tryReadText(transcriptPath);
  return transcript !== null && BRIEF_SKILL_LOADED.test(transcript);
}
