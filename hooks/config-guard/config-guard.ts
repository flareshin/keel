import { join } from "node:path";
import { FireLog } from "../lib/hookkit/fires.ts";
import { HOOK_ENVIRONMENT_EFFECT, isHookEnvironmentName } from "../lib/hookkit/hook-environment.ts";
import { describeError, RecursionError, ValueError } from "../lib/hookkit/errors.ts";
import { getField, isNonEmptyString } from "../lib/hookkit/fields.ts";
import { parsePayload } from "../lib/hookkit/json.ts";
import { readStdin } from "../lib/hookkit/stdio.ts";
import * as protocol from "../lib/hookkit/protocol.ts";
import type { Payload } from "../lib/hookkit/protocol.ts";
import { resolveLinks } from "../../measure/lib/measurekit/files.ts";
import type { JsonObject } from "../../measure/lib/measurekit/json.ts";
import { resolvePaths } from "../../lib/link/config.ts";
import type { KeelPaths } from "../../lib/link/config.ts";
import { loadFragments, mergeFragments } from "../../lib/link/fragments.ts";
import { member, objectMember } from "../../lib/link/members.ts";
import * as settingsJson from "../../lib/link/settings_json.ts";

const HOOK = "config-guard";
const RULE = "F-hookskip";
const BYPASS_MODE = "bypassPermissions";
const USER_SETTINGS = "user_settings";
const PROJECT_FILES: Readonly<Record<string, string>> = {
  project_settings: "settings.json",
  local_settings: "settings.local.json",
};

class UncheckableChange extends Error {
  override name = "UncheckableChange";
}

function main(): number {
  const raw = readStdin();
  let payload: Payload;
  try {
    payload = parsePayload(raw);
  } catch (error) {
    if (!(error instanceof ValueError || error instanceof RecursionError)) throw error;
    return refuseUnchecked(new FireLog(HOOK, null), "the payload", error);
  }
  const fires = new FireLog(HOOK, getField(payload, "session_id") as string | null);
  const source = getField(payload, "source");
  if (!isNonEmptyString(source)) return refuseUnchecked(fires, "the payload", new UncheckableChange("the payload names no source"));
  if (source !== USER_SETTINGS && !Object.hasOwn(PROJECT_FILES, source)) return protocol.EXIT_PASS;
  let file = source;
  let loosenings: string[];
  try {
    const paths = resolvePaths();
    file = changedFile(payload, source, paths);
    loosenings = findLoosenings(file, source, paths);
  } catch (error) {
    return refuseUnchecked(fires, file, error);
  }
  if (loosenings.length === 0) return protocol.EXIT_PASS;
  fires.append(RULE, "deny", { detail: `${loosenings.join("; ")} (${file})` });
  const bullets = loosenings.map((text): protocol.Bullet => [RULE, text]);
  return protocol.deny(protocol.formatMessage(HOOK, `blocked a settings change that loosens keel in ${file}`, bullets));
}

function changedFile(payload: Payload, source: string, paths: KeelPaths): string {
  const named = getField(payload, "file_path");
  if (isNonEmptyString(named)) return named;
  if (source === USER_SETTINGS) return settingsJson.settingsPath(paths);
  return join(protocol.cwdOrProcessDirectory(payload), ".claude", PROJECT_FILES[source] as string);
}

function findLoosenings(file: string, source: string, paths: KeelPaths): string[] {
  const settings = settingsJson.readLiveSettings(file);
  const mode = settingsJson.readRecordedMode(paths);
  const [merged] = mergeFragments(loadFragments(paths, mode));
  const isUserFile = source === USER_SETTINGS;
  const linked = isUserFile && resolveLinks(file) === resolveLinks(settingsJson.settingsPath(paths));
  return [
    ...hookSwitchOffs(settings.values),
    ...hookEnvironment(settings.values),
    ...allowedDenies(settings.values, merged),
    ...(mode === "plugin" ? pluginSwitchOff(settings.values, isUserFile) : []),
    ...(linked ? droppedKeelEntries(paths, settings, merged) : []),
  ];
}

function hookSwitchOffs(values: JsonObject): string[] {
  const found: string[] = [];
  if (member(values, "disableAllHooks") === true) found.push("disableAllHooks is true, which switches keel's hooks off.");
  if (member(objectMember(values, "permissions"), "defaultMode") === BYPASS_MODE) {
    found.push(`permissions.defaultMode is ${BYPASS_MODE}, which skips the permission checks keel's rules rely on.`);
  }
  return found;
}

function hookEnvironment(values: JsonObject): string[] {
  const names = Object.keys(objectMember(values, "env")).filter(isHookEnvironmentName);
  return names.length === 0 ? [] : [`env sets ${protocol.listed(names)}, ${HOOK_ENVIRONMENT_EFFECT}.`];
}

function allowedDenies(values: JsonObject, merged: JsonObject): string[] {
  const denied = new Set(listOf(member(objectMember(merged, "permissions"), "deny")));
  const allowed = listOf(member(objectMember(values, "permissions"), "allow")).filter((rule) => denied.has(rule));
  return allowed.length === 0 ? [] : [`permissions.allow holds rules keel's settings deny: ${protocol.listed(allowed)}.`];
}

function pluginSwitchOff(values: JsonObject, isUserFile: boolean): string[] {
  const enabled = settingsJson.keelPluginSetting(values);
  const switchedOff = isUserFile ? enabled !== true : enabled === false;
  return switchedOff ? [`enabledPlugins no longer holds "${settingsJson.KEEL_PLUGIN_ID}": true, so keel's plugin hooks would stop running.`] : [];
}

function droppedKeelEntries(paths: KeelPaths, settings: settingsJson.LiveSettings, merged: JsonObject): string[] {
  const current = new Set(settingsJson.keysStillAsLastWritten(paths, merged));
  const changed = settingsJson.changedSinceLastWrite(paths, settings).filter((key) => current.has(key));
  const found: string[] = [];
  if (changed.includes("hooks")) {
    const missing = settingsJson.hooksMissingFrom(settings.values, merged).map((entry) => `${entry.event}[${entry.matcher}] ${entry.hookName}`);
    if (missing.length > 0) found.push(`keel's hook entries are removed or changed: ${protocol.listed(missing)}.`);
  }
  if (changed.includes("permissions")) {
    const kept = new Set(listOf(member(objectMember(settings.values, "permissions"), "deny")));
    const missing = listOf(member(objectMember(merged, "permissions"), "deny")).filter((rule) => !kept.has(rule));
    if (missing.length > 0) found.push(`keel's permissions.deny rules are removed: ${protocol.listed(missing)}.`);
  }
  return found;
}

function listOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function refuseUnchecked(fires: FireLog, what: string, error: unknown): number {
  fires.append(RULE, "error", { detail: describeError(error) });
  const bullet: protocol.Bullet = [RULE, `The settings change in ${what} could not be checked (${describeError(error)}), so it is not applied.`];
  return protocol.deny(protocol.formatMessage(HOOK, "internal error on a settings change; refusing it", [bullet]));
}

if (import.meta.main) process.exitCode = main();
