import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { assertBulletIdsSeeded, assertFired, basePayload, CONFIG_GUARD, HookSandbox, KEEL_HOME } from "./helpers.ts";
import type { HookResult } from "./helpers.ts";
import { loadFragments, mergeFragments } from "../../lib/link/fragments.ts";
import { recordLastWrite } from "../../lib/link/settings_json.ts";
import type { KeelPaths, LinkMode } from "../../lib/link/config.ts";

const RULE = "F-hookskip";
const HOOK = "config-guard";
const DENIED_COMMAND = "Bash(git push --force:*)";
const FOREIGN_HOOK = { matcher: "Bash", hooks: [{ type: "command", command: "/usr/local/bin/my-own-hook", timeout: 5 }] };

let sandbox: HookSandbox;
let project: string;

beforeEach(() => {
  sandbox = new HookSandbox();
  project = join(sandbox.root, "work");
  sandbox.write(join(sandbox.overlay, "settings", "permissions.json"), JSON.stringify({ permissions: { deny: [DENIED_COMMAND] } }));
});

afterEach(() => {
  sandbox.close();
});

function keelPaths(): KeelPaths {
  return { keelHome: KEEL_HOME, overlayDir: sandbox.overlay, dataDir: sandbox.data };
}

function userSettingsPath(): string {
  return join(sandbox.data, "settings.json");
}

function projectSettingsPath(): string {
  return join(project, ".claude", "settings.json");
}

function localSettingsPath(): string {
  return join(project, ".claude", "settings.local.json");
}

function writeJson(path: string, value: unknown): string {
  return sandbox.write(path, JSON.stringify(value, null, 2) + "\n");
}

function linkedSettings(mode: LinkMode): Record<string, any> {
  const [merged] = mergeFragments(loadFragments(keelPaths(), mode));
  recordLastWrite(keelPaths(), mode, merged, null, null);
  return JSON.parse(JSON.stringify(merged));
}

function runLinkWrite(...flags: string[]): Record<string, any> {
  const completed = spawnSync(process.execPath, [join(KEEL_HOME, "bin", "link.ts"), "--write", "--allow-worktree", ...flags], { env: sandbox.env, encoding: "utf8" });
  assert.equal(completed.status, 0, completed.stderr);
  return JSON.parse(readFileSync(userSettingsPath(), "utf8"));
}

function withoutGitGuard(settings: Record<string, any>): Record<string, any> {
  settings["hooks"]["PreToolUse"] = settings["hooks"]["PreToolUse"].filter(
    (group: { hooks: { command: string }[] }) => !group.hooks.some((hook) => hook.command.includes("git-guard")));
  return settings;
}

function configChange(source: string, filePath: string | null): HookResult {
  const payload: Record<string, unknown> = { ...basePayload("ConfigChange", project, "/dev/null", false), source };
  if (filePath !== null) payload["file_path"] = filePath;
  return sandbox.runHook(CONFIG_GUARD, { payload });
}

function assertBlocked(result: HookResult, reason: RegExp, outcome = "deny"): void {
  assert.equal(result.code, 2, result.stderr);
  assert.match(result.stderr, new RegExp(`^\\[${RULE}\\] ${HOOK}: `));
  assert.match(result.stderr, reason);
  assertBulletIdsSeeded(result.stderr);
  const fires = assertFired(sandbox, RULE, outcome, HOOK);
  if (outcome === "deny") assert.match(fires.at(-1)?.detail ?? "", reason);
}

function assertPassed(result: HookResult): void {
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(sandbox.fires().filter((fire) => fire.outcome === "deny"), []);
}

describe("ConfigGuardLooseningTest", () => {
  it("change_isBlocked_whenProjectSettingsSetDisableAllHooks", () => {
    writeJson(projectSettingsPath(), { disableAllHooks: true });
    assertBlocked(configChange("project_settings", projectSettingsPath()), /disableAllHooks/);
  });

  it("change_isBlocked_whenLocalSettingsSetBypassPermissionsMode", () => {
    writeJson(localSettingsPath(), { permissions: { defaultMode: "bypassPermissions" } });
    assertBlocked(configChange("local_settings", localSettingsPath()), /bypassPermissions/);
  });

  it("change_isBlocked_whenAnAllowRuleEqualsADenyRuleOfKeelsFragments", () => {
    writeJson(projectSettingsPath(), { permissions: { allow: ["Bash(npm test:*)", DENIED_COMMAND] } });
    const result = configChange("project_settings", projectSettingsPath());
    assertBlocked(result, /allow/);
    assert.ok(result.stderr.includes(DENIED_COMMAND), result.stderr);
  });

  it("change_isBlocked_whenLinkedUserSettingsLoseAKeelHookEntry", () => {
    writeJson(userSettingsPath(), withoutGitGuard(linkedSettings("full")));
    assertBlocked(configChange("user_settings", userSettingsPath()), /git-guard/);
  });

  it("change_readsTheLinkedUserFile_whenAUserSettingsPayloadNamesNoFilePath", () => {
    writeJson(userSettingsPath(), withoutGitGuard(linkedSettings("full")));
    assertBlocked(configChange("user_settings", null), /git-guard/);
  });

  it("change_isBlocked_whenSettingsWrittenByLinkLoseAKeelHookEntry", () => {
    writeJson(userSettingsPath(), withoutGitGuard(runLinkWrite()));
    assertBlocked(configChange("user_settings", userSettingsPath()), /git-guard/);
  });

  it("change_isBlocked_whenAFileThatWasAlreadyLooseChangesAnUnrelatedKey", () => {
    writeJson(localSettingsPath(), { model: "opus", permissions: { defaultMode: "bypassPermissions" } });
    assertBlocked(configChange("local_settings", localSettingsPath()), /bypassPermissions/);
  });

  it("change_isBlocked_whenLinkedUserSettingsChangeAKeelHookEntry", () => {
    const settings = linkedSettings("full");
    const gate = settings["hooks"]["PreToolUse"].find((group: { matcher: string }) => group.matcher === "Bash").hooks[0];
    delete gate["onFailure"];
    writeJson(userSettingsPath(), settings);
    assertBlocked(configChange("user_settings", userSettingsPath()), /ship-gate/);
  });

  it("change_isBlocked_whenLinkedUserSettingsLoseADenyRuleOfKeelsFragments", () => {
    const settings = linkedSettings("full");
    settings["permissions"]["deny"] = [];
    writeJson(userSettingsPath(), settings);
    assertBlocked(configChange("user_settings", userSettingsPath()), /deny/);
  });

  it("change_isBlocked_whenLinkedUserSettingsFileIsDeleted", () => {
    linkedSettings("full");
    assertBlocked(configChange("user_settings", userSettingsPath()), /ship-gate/);
  });

  it("change_isBlocked_whenPluginModeUserSettingsNoLongerEnableKeel", () => {
    const settings = linkedSettings("plugin");
    settings["enabledPlugins"] = { "keel@keel": false };
    writeJson(userSettingsPath(), settings);
    assertBlocked(configChange("user_settings", userSettingsPath()), /keel@keel/);
  });

  it("change_isBlocked_whenPluginModeProjectSettingsDisableKeel", () => {
    writeJson(userSettingsPath(), { ...linkedSettings("plugin"), enabledPlugins: { "keel@keel": true } });
    writeJson(projectSettingsPath(), { enabledPlugins: { "keel@keel": false } });
    assertBlocked(configChange("project_settings", projectSettingsPath()), /keel@keel/);
  });

  it("change_isBlocked_whenLocalSettingsEnvSetsNodeOptions", () => {
    writeJson(localSettingsPath(), { env: { NODE_OPTIONS: "--import=/tmp/p.mjs" } });
    assertBlocked(configChange("local_settings", localSettingsPath()), /NODE_OPTIONS/);
  });

  it("change_isBlocked_whenProjectSettingsEnvSetsAKeelVariable", () => {
    writeJson(projectSettingsPath(), { env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: "1", KEEL_TEST_APPROVER_KEY: "/tmp/k.pem", PATH: "/tmp/bin" } });
    const result = configChange("project_settings", projectSettingsPath());
    assertBlocked(result, /KEEL_TEST_APPROVER_KEY/);
    assert.match(result.stderr, /PATH/);
    assert.doesNotMatch(result.stderr, /CLAUDE_CODE_EXPERIMENTAL_CODE_MODE/);
  });

  it("change_isBlocked_whenUserSettingsEnvSetsADyldVariable", () => {
    writeJson(userSettingsPath(), { env: { DYLD_INSERT_LIBRARIES: "/tmp/x.dylib" } });
    assertBlocked(configChange("user_settings", userSettingsPath()), /DYLD_INSERT_LIBRARIES/);
  });

  it("change_isBlocked_whenAFileAlreadyHoldingAHookEnvironmentKeyChangesAnUnrelatedKey", () => {
    writeJson(userSettingsPath(), { env: { PATH: "/usr/bin" }, theme: "light" });
    assertBlocked(configChange("user_settings", userSettingsPath()), /PATH/);
  });

  it("change_namesEveryLoosening_whenOneFileLoosensTwice", () => {
    writeJson(projectSettingsPath(), { disableAllHooks: true, permissions: { defaultMode: "bypassPermissions" } });
    const result = configChange("project_settings", projectSettingsPath());
    assertBlocked(result, /disableAllHooks/);
    assert.match(result.stderr, /bypassPermissions/);
  });
});

describe("ConfigGuardUnrelatedChangeTest", () => {
  it("change_passes_whenProjectSettingsChangeAnUnrelatedKey", () => {
    writeJson(projectSettingsPath(), { model: "opus", permissions: { allow: ["Bash(npm test:*)"], defaultMode: "acceptEdits" } });
    assertPassed(configChange("project_settings", projectSettingsPath()));
  });

  it("change_passes_whenSettingsEnvSetsOnlyUnrelatedVariables", () => {
    writeJson(projectSettingsPath(), { env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: "1", MY_PATH: "x", NODE_ENV: "test" } });
    assertPassed(configChange("project_settings", projectSettingsPath()));
  });

  it("change_passes_whenDisableAllHooksIsFalse", () => {
    writeJson(projectSettingsPath(), { disableAllHooks: false });
    assertPassed(configChange("project_settings", projectSettingsPath()));
  });

  it("change_passes_whenLinkedUserSettingsChangeAnUnownedKey", () => {
    writeJson(userSettingsPath(), { ...linkedSettings("full"), model: "opus" });
    assertPassed(configChange("user_settings", userSettingsPath()));
  });

  it("change_passes_whenLinkedUserSettingsAddAForeignHook", () => {
    const settings = linkedSettings("full");
    settings["hooks"]["PreToolUse"].push(FOREIGN_HOOK);
    writeJson(userSettingsPath(), settings);
    assertPassed(configChange("user_settings", userSettingsPath()));
  });

  it("change_passes_whenTheInstallIsStaleAndKeelsLastWriteIsIntact", () => {
    const settings = linkedSettings("full");
    sandbox.write(join(sandbox.overlay, "settings", "later.json"), JSON.stringify({ hooks: { Stop: [FOREIGN_HOOK] } }));
    writeJson(userSettingsPath(), { ...settings, model: "opus" });
    assertPassed(configChange("user_settings", userSettingsPath()));
  });

  it("change_passes_whenLinkWritesFullModeSettings", () => {
    runLinkWrite();
    assertPassed(configChange("user_settings", userSettingsPath()));
  });

  it("change_passes_whenLinkWritesPluginModeSettings", () => {
    writeJson(userSettingsPath(), { enabledPlugins: { "keel@keel": true } });
    runLinkWrite("--plugin");
    assertPassed(configChange("user_settings", userSettingsPath()));
  });

  it("change_passes_whenTheInstallIsStaleAndTheOwnerAddsAForeignHook", () => {
    const settings = linkedSettings("full");
    sandbox.write(join(sandbox.overlay, "settings", "later.json"), JSON.stringify({ hooks: { Stop: [FOREIGN_HOOK] } }));
    settings["hooks"]["PreToolUse"].push({ ...FOREIGN_HOOK, matcher: "Edit" });
    writeJson(userSettingsPath(), settings);
    assertPassed(configChange("user_settings", userSettingsPath()));
  });

  it("change_passes_whenAUserSettingsFileOtherThanTheLinkedOneLacksKeelsHooks", () => {
    const other = writeJson(join(sandbox.home, ".claude", "settings.json"), withoutGitGuard(linkedSettings("full")));
    assertPassed(configChange("user_settings", other));
  });

  it("change_passes_whenPluginModeProjectSettingsNameNoKeelPluginEntry", () => {
    writeJson(userSettingsPath(), { ...linkedSettings("plugin"), enabledPlugins: { "keel@keel": true } });
    writeJson(projectSettingsPath(), { enabledPlugins: { "other@market": true } });
    assertPassed(configChange("project_settings", projectSettingsPath()));
  });

  it("change_passes_whenNoLinkWriteWasEverRecorded", () => {
    writeJson(userSettingsPath(), { hooks: {}, model: "opus" });
    assertPassed(configChange("user_settings", userSettingsPath()));
  });

  it("change_passes_whenPluginModeUserSettingsKeepKeelEnabled", () => {
    writeJson(userSettingsPath(), { ...linkedSettings("plugin"), enabledPlugins: { "keel@keel": true, "other@market": false } });
    assertPassed(configChange("user_settings", userSettingsPath()));
  });

  it("change_passes_whenPolicySettingsLoosen_becausePolicyChangesCannotBeBlocked", () => {
    const policy = writeJson(join(sandbox.root, "managed-settings.json"), { disableAllHooks: true });
    assertPassed(configChange("policy_settings", policy));
  });

  it("change_passes_whenASkillFileChanges", () => {
    assertPassed(configChange("skills", join(project, ".claude", "skills", "x", "SKILL.md")));
  });
});

describe("ConfigGuardFailClosedTest", () => {
  it("change_isBlocked_whenTheChangedFileIsNotJson", () => {
    sandbox.write(projectSettingsPath(), "{ not json");
    assertBlocked(configChange("project_settings", projectSettingsPath()), /could not be checked/, "error");
  });

  it("change_isBlocked_whenThePayloadIsNotJson", () => {
    const result = sandbox.runHook(CONFIG_GUARD, { raw: "{ truncated" });
    assert.equal(result.code, 2, result.stderr);
    assertFired(sandbox, RULE, "error", HOOK);
  });

  it("change_isBlocked_whenThePayloadNamesNoSource", () => {
    const result = sandbox.runHook(CONFIG_GUARD, { payload: basePayload("ConfigChange", project, "/dev/null", false) });
    assert.equal(result.code, 2, result.stderr);
  });

  it("change_readsTheProjectFileFromCwd_whenThePayloadNamesNoFilePath", () => {
    writeJson(projectSettingsPath(), { disableAllHooks: true });
    assertBlocked(configChange("project_settings", null), /disableAllHooks/);
  });

  it("change_isBlocked_whenKeelsFragmentsCannotBeRead", () => {
    sandbox.write(join(sandbox.overlay, "settings", "broken.json"), "{");
    writeJson(projectSettingsPath(), { model: "opus" });
    assertBlocked(configChange("project_settings", projectSettingsPath()), /could not be checked/, "error");
  });
});

describe("ConfigGuardRegistrationTest", () => {
  const SETTINGS_SOURCES = "user_settings|project_settings|local_settings";

  for (const file of ["hooks/hooks.json", "settings/core.json"]) {
    it(`${file}_registersConfigGuardOnSettingsSourcesAndFailsClosed`, () => {
      const groups = JSON.parse(readFileSync(join(KEEL_HOME, file), "utf8")).hooks.ConfigChange;
      assert.equal(groups.length, 1);
      assert.equal(groups[0].matcher, SETTINGS_SOURCES);
      const [hook] = groups[0].hooks;
      assert.ok(hook.command.endsWith("/hooks/config-guard/config-guard.ts"), hook.command);
      assert.equal(hook.onFailure, "block");
      assert.equal(typeof hook.timeout, "number");
    });
  }
});
