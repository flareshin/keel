import { FireLog } from "../lib/hookkit/fires.ts";
import { getField, textField } from "../lib/hookkit/fields.ts";
import { describeError } from "../lib/hookkit/errors.ts";
import { tryReadText } from "../lib/hookkit/files.ts";
import * as protocol from "../lib/hookkit/protocol.ts";
import type { Payload } from "../lib/hookkit/protocol.ts";

export const CUE_EVENT = "UserPromptSubmit";
const HOOK = "principles";
const RULE = "K4";
const CUE_MAX_PROMPT_CHARS = 500;
const SLASH_COMMAND = "/";
export const BRIEF_SKILL_LOADED = /Base directory for this skill: [^"\n]*\/skills\/(?:deepening-prompts|authoring-agents)(?![\w-])/u;
const ATTACHMENT_TYPE_TEXT = '"type":"attachment"';
export const DELEGATION_CUE =
  "[K4] keel: if you hand this request to an agent, load /deepening-prompts before you write the brief " +
  "(/authoring-agents for a new agent or brief form); a fully specified or mechanical task goes through as written.";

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
  const prompt = textField(payload, "prompt").trim();
  if (prompt === "" || prompt.length > CUE_MAX_PROMPT_CHARS || prompt.startsWith(SLASH_COMMAND)) return false;
  const transcriptPath = textField(payload, "transcript_path");
  const transcript = transcriptPath === "" ? null : tryReadText(transcriptPath);
  return transcript === null || !(BRIEF_SKILL_LOADED.test(transcript) || alreadyCued(transcript));
}

function alreadyCued(transcript: string): boolean {
  return transcript.split("\n").some((line) => line.includes(DELEGATION_CUE) && line.includes(ATTACHMENT_TYPE_TEXT));
}
