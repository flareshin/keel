import { readFileSync } from "node:fs";
import { keelHome, overlayDir } from "../lib/hookkit/env.ts";
import { getField } from "../lib/hookkit/fields.ts";
import { parsePayload } from "../lib/hookkit/json.ts";
import { joinPath } from "../lib/hookkit/paths.ts";
import { readStdin } from "../lib/hookkit/stdio.ts";
import { describeError, RecursionError, ValueError } from "../lib/hookkit/errors.ts";
import * as protocol from "../lib/hookkit/protocol.ts";
import type { Payload } from "../lib/hookkit/protocol.ts";

const INJECTED_EVENTS: ReadonlySet<string> = new Set(["SessionStart", "SubagentStart"]);
const SUBAGENT_EVENT = "SubagentStart";
const MAIN_SESSION_HEADING = /^## .*\(main session\)\s*$/;
const SECTION_HEADING = /^## /;

function main(): number {
  let payload: Payload;
  try {
    payload = parsePayload(readStdin());
  } catch (error) {
    if (error instanceof ValueError || error instanceof RecursionError) return protocol.EXIT_PASS;
    throw error;
  }
  const event = getField(payload, "hook_event_name");
  if (typeof event !== "string" || !INJECTED_EVENTS.has(event)) return protocol.EXIT_PASS;
  try {
    const context = principlesContext(keelHome(), overlayDir());
    return protocol.warn(event, event === SUBAGENT_EVENT ? withoutMainSessionSections(context) : context);
  } catch (error) {
    return protocol.warn(event, notLoaded(describeError(error)));
  }
}

export function principlesContext(keelRoot: string, overlayRoot: string): string {
  const principlesPath = joinPath(keelRoot, "PRINCIPLES.md");
  const principles = readUnlessAbsent(principlesPath);
  if (principles === null) return notLoaded(`${principlesPath} is missing`);
  const personal = readUnlessAbsent(joinPath(overlayRoot, "PERSONAL.md"));
  const sections = personal === null ? [principles] : [principles, personal];
  return sections.map(withFinalNewline).join("\n");
}

export function withoutMainSessionSections(context: string): string {
  let inMainSessionSection = false;
  const kept = context.split("\n").filter((line) => {
    if (SECTION_HEADING.test(line)) inMainSessionSection = MAIN_SESSION_HEADING.test(line);
    return !inMainSessionSection;
  });
  return kept.join("\n");
}

function readUnlessAbsent(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function notLoaded(reason: string): string {
  return `keel principles did not load: ${reason}. Tell the owner before doing any work.`;
}

function withFinalNewline(text: string): string {
  return text.endsWith("\n") ? text : text + "\n";
}

if (import.meta.main) process.exitCode = main();
