import { readFileSync } from "node:fs";
import { keelHome, overlayDir } from "../lib/hookkit/env.ts";
import { getField } from "../lib/hookkit/fields.ts";
import { parsePayload } from "../lib/hookkit/json.ts";
import { joinPath } from "../lib/hookkit/paths.ts";
import { readStdin } from "../lib/hookkit/stdio.ts";
import { describeError, RecursionError, ValueError } from "../lib/hookkit/errors.ts";
import * as protocol from "../lib/hookkit/protocol.ts";
import { CUE_EVENT, cueDelegation } from "./delegation-cue.ts";
import type { Payload } from "../lib/hookkit/protocol.ts";

const INJECTED_EVENTS: ReadonlySet<string> = new Set(["SessionStart", "SubagentStart"]);
const SUBAGENT_EVENT = "SubagentStart";
const MAIN_SESSION_ONLY_FILE = "main-session-only.txt";
const RULE_ID_ENTRY = /^\[[^\]]+\]$/;

function main(): number {
  let payload: Payload;
  try {
    payload = parsePayload(readStdin());
  } catch (error) {
    if (error instanceof ValueError || error instanceof RecursionError) return protocol.EXIT_PASS;
    throw error;
  }
  const event = getField(payload, "hook_event_name");
  if (event === CUE_EVENT) return cueDelegation(payload);
  if (typeof event !== "string" || !INJECTED_EVENTS.has(event)) return protocol.EXIT_PASS;
  try {
    const context = event === SUBAGENT_EVENT ? subagentContext(keelHome(), overlayDir()) : principlesContext(keelHome(), overlayDir());
    return protocol.warn(event, context);
  } catch (error) {
    return protocol.warn(event, notLoaded(describeError(error)));
  }
}

export function principlesContext(keelRoot: string, overlayRoot: string): string {
  return contextWithPersonal(keelRoot, overlayRoot, (personal) => personal);
}

export function subagentContext(keelRoot: string, overlayRoot: string): string {
  const mainSessionOnly = readUnlessAbsent(joinPath(overlayRoot, MAIN_SESSION_ONLY_FILE));
  if (mainSessionOnly === null) return principlesContext(keelRoot, overlayRoot);
  return contextWithPersonal(keelRoot, overlayRoot, (personal) => withoutMainSessionLines(personal, mainSessionOnly));
}

function contextWithPersonal(keelRoot: string, overlayRoot: string, selectPersonal: (personal: string) => string): string {
  const principlesPath = joinPath(keelRoot, "PRINCIPLES.md");
  const principles = readUnlessAbsent(principlesPath);
  if (principles === null) return notLoaded(`${principlesPath} is missing`);
  const personal = readUnlessAbsent(joinPath(overlayRoot, "PERSONAL.md"));
  const sections = personal === null ? [principles] : [principles, selectPersonal(personal)];
  return sections.map(withFinalNewline).join("\n");
}

export function withoutMainSessionLines(personal: string, mainSessionOnly: string): string {
  const entries = mainSessionOnly.split("\n").filter((entry) => entry.trim() !== "");
  const ruleIds = entries.filter((entry) => RULE_ID_ENTRY.test(entry)).map((id) => `- ${id} `);
  const exactLines = new Set(entries.filter((entry) => !RULE_ID_ENTRY.test(entry)));
  const kept: string[] = [];
  let removedSinceLastKept = false;
  for (const line of personal.split("\n")) {
    if (exactLines.has(line) || ruleIds.some((prefix) => line.startsWith(prefix))) {
      removedSinceLastKept = true;
    } else if (!(line === "" && removedSinceLastKept && kept.at(-1) === "")) {
      kept.push(line);
      removedSinceLastKept = false;
    }
  }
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
