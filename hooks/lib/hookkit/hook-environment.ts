import { SPACE_CHARS } from "./text.ts";

const HOOK_ENVIRONMENT_NAME = "NODE_OPTIONS|PATH|KEEL_[A-Z0-9_]*|DYLD_[A-Z0-9_]*";
const NAME_RE = new RegExp(`^(?:${HOOK_ENVIRONMENT_NAME})$`, "u");
const SETTING_RE = new RegExp(`(?:"|(?<![\\w$])env\\.)(${HOOK_ENVIRONMENT_NAME})"?[${SPACE_CHARS}]*[:=]`, "gu");

export const HOOK_ENVIRONMENT_EFFECT = "which every hook process of a later session inherits, so it can swap keel's checks or the approval key they verify with";

export function isHookEnvironmentName(name: string): boolean {
  return NAME_RE.test(name);
}

export function hookEnvironmentNamesSetIn(text: string): string[] {
  return [...new Set(Array.from(text.matchAll(SETTING_RE), (match) => match[1] as string))];
}
