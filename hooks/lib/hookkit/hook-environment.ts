import { RecursionError, ValueError } from "./errors.ts";
import { isRecord } from "./fields.ts";
import { parseJson } from "./json.ts";

const HOOK_ENVIRONMENT_NAME = "NODE_OPTIONS|PATH|KEEL_[A-Z0-9_]*|DYLD_[A-Z0-9_]*";
const NAME_RE = new RegExp(`^(?:${HOOK_ENVIRONMENT_NAME})$`, "u");
const NAME_IN_TEXT_RE = new RegExp(`(?<![A-Za-z0-9_$])(?<!\\$\\{)(${HOOK_ENVIRONMENT_NAME})(?![A-Za-z0-9_])`, "gu");

export const HOOK_ENVIRONMENT_EFFECT = "which every hook process of a later session inherits, so it can swap keel's checks or the approval key they verify with";

export function isHookEnvironmentName(name: string): boolean {
  return NAME_RE.test(name);
}

export function hookEnvironmentNamesIn(text: string): string[] {
  return [...new Set(Array.from(text.matchAll(NAME_IN_TEXT_RE), (match) => match[1] as string))];
}

export function hookEnvironmentSetBy(before: string, after: string): string[] {
  const afterEnv = environmentOf(after);
  if (afterEnv === null) return hookEnvironmentNamesIn(after);
  const beforeEnv = environmentOf(before) ?? {};
  return Object.keys(afterEnv).filter((name) => isHookEnvironmentName(name) &&
    JSON.stringify(afterEnv[name]) !== JSON.stringify(beforeEnv[name]));
}

function environmentOf(text: string): Record<string, unknown> | null {
  let settings: unknown;
  try {
    settings = parseJson(text);
  } catch (error) {
    if (!(error instanceof ValueError || error instanceof RecursionError)) throw error;
    return null;
  }
  if (!isRecord(settings)) return null;
  const env = settings["env"];
  return isRecord(env) ? env : {};
}
