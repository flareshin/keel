import assert from "node:assert/strict";
import { appendFileSync, chmodSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { assertBulletIdsSeeded, assertFired, HookSandbox, KEEL_HOME, MODEL_ASSIGN, preToolUse, SESSION_ID } from "./helpers.ts";
import { LOAD_BRIEF_SKILL, SET_AGENT_OPTS } from "../../hooks/model-assign/model-assign.ts";
import type { HookResult } from "./helpers.ts";
import { MAX_JSON_DEPTH } from "../../measure/lib/measurekit/json.ts";

let sandbox: HookSandbox;

beforeEach(() => {
  sandbox = new HookSandbox();
});

afterEach(() => {
  sandbox.close();
});

function dispatch(toolInput: Record<string, unknown> = {}): HookResult {
  const input = { description: "Find callers", prompt: "Find every caller of parse().", ...toolInput };
  return sandbox.runHook(MODEL_ASSIGN, { payload: preToolUse("Agent", input, sandbox.root) });
}

function workflow(toolInput: Record<string, unknown>): HookResult {
  return sandbox.runHook(MODEL_ASSIGN, { payload: preToolUse("Workflow", toolInput, sandbox.root) });
}

function updated(result: HookResult): Record<string, unknown> {
  return result.json().hookSpecificOutput.updatedInput;
}

describe("AgentDispatchTest", () => {
  it("dispatch_getsSonnetAndMedium_whenModelAndEffortOmitted", () => {
    const result = dispatch();
    assert.deepEqual([updated(result)["model"], updated(result)["effort"]], ["sonnet", "medium"]);
    assert.equal(updated(result)["prompt"], "Find every caller of parse().");
    assertFired(sandbox, "C-dispatch", "record", "model-assign");
  });

  it("dispatch_getsOpusAndHigh_whenBriefAsksForVerdict", () => {
    const result = dispatch({ prompt: "Review the diff and return a VERDICT line." });
    assert.deepEqual([updated(result)["model"], updated(result)["effort"]], ["opus", "high"]);
  });

  it("dispatch_getsHaiku_whenReadOnlyExploreType", () => {
    assert.equal(updated(dispatch({ subagent_type: "Explore" }))["model"], "haiku");
  });

  it("dispatch_keepsHaiku_whenExploreNamesIt", () => {
    assert.equal(updated(dispatch({ subagent_type: "Explore", model: "haiku" }))["model"], "haiku");
  });

  it("dispatch_raisesHaikuToSonnet_whenTypeCanEdit", () => {
    assert.equal(updated(dispatch({ model: "haiku", effort: "low" }))["model"], "sonnet");
  });

  it("dispatch_passesUntouched_whenAgentDispatchNamesFable", () => {
    const result = dispatch({ model: "fable", effort: "high" });
    assert.equal(result.stdout, "");
    assertFired(sandbox, "C-dispatch", "pass", "model-assign");
  });

  it("dispatch_passesUntouched_whenFableIsNamedAndBriefAsksForVerdict", () => {
    assert.equal(dispatch({ model: "fable", effort: "high", prompt: "Return a VERDICT line." }).stdout, "");
  });

  for (const model of ["mythos", "claude-fable-5-2", "Fable"]) {
    it(`dispatch_passesUntouched_whenTheNamedModelIs_${model}`, () => {
      assert.equal(dispatch({ model, effort: "high" }).stdout, "");
    });
  }

  it("dispatch_addsOnlyTheEffort_whenFableIsNamedWithoutOne", () => {
    const result = updated(dispatch({ model: "fable" }));
    assert.deepEqual([result["model"], result["effort"]], ["fable", "medium"]);
  });

  it("dispatch_passesUntouched_whenModelAndEffortInBand", () => {
    const result = dispatch({ model: "sonnet", effort: "low" });
    assert.equal(result.stdout, "");
    assertFired(sandbox, "C-dispatch", "pass", "model-assign");
  });

  it("dispatch_passesUntouched_whenFork", () => {
    assert.equal(dispatch({ subagent_type: "fork" }).stdout, "");
  });

  it("dispatch_keepsEffortUnset_whenAgentFilePinsEffort", () => {
    sandbox.write(join(sandbox.data, "agents", "worker-pinned.md"), "---\nname: worker-pinned\neffort: low\n---\nBody\n");
    const result = dispatch({ subagent_type: "worker-pinned", model: "sonnet" });
    assert.equal(result.stdout, "");
  });

  it("dispatch_keepsEffortUnset_whenKeelPluginAgentFilePinsEffort", () => {
    const pluginRoot = join(sandbox.root, "plugin");
    sandbox.env["KEEL_HOME"] = pluginRoot;
    sandbox.write(join(pluginRoot, "agents", "worker-pinned.md"), "---\nname: worker-pinned\neffort: low\n---\nBody\n");
    const result = dispatch({ subagent_type: "keel:worker-pinned", model: "sonnet" });
    assert.equal(result.stdout, "");
  });

  it("dispatch_assignsEffort_whenAnotherPluginNamesAnAgentFileOnlyKeelShips", () => {
    const pluginRoot = join(sandbox.root, "plugin");
    sandbox.env["KEEL_HOME"] = pluginRoot;
    sandbox.write(join(pluginRoot, "agents", "worker-pinned.md"), "---\nname: worker-pinned\neffort: low\n---\nBody\n");
    const result = dispatch({ subagent_type: "acme:worker-pinned", model: "sonnet" });
    assert.equal(updated(result)["effort"], "medium");
  });

  it("dispatch_keepsEffortUnset_whenAgentFileWithCrlfLineEndsPinsEffort", () => {
    sandbox.write(join(sandbox.data, "agents", "worker-pinned.md"), "---\r\nname: worker-pinned\r\neffort: low\r\n---\r\nBody\r\n");
    const result = dispatch({ subagent_type: "worker-pinned", model: "sonnet" });
    assert.equal(result.stdout, "");
  });

  it("dispatch_setsEffort_whenAgentFileHasNoPin", () => {
    sandbox.write(join(sandbox.data, "agents", "worker-plain.md"), "---\nname: worker-plain\n---\neffort: in body only\n");
    assert.equal(updated(dispatch({ subagent_type: "worker-plain", model: "sonnet" }))["effort"], "medium");
  });

  it("dispatch_keepsModelUnset_whenReadOnlyAgentFilePinsHaiku", () => {
    sandbox.write(join(sandbox.data, "agents", "log-reader.md"), "---\nname: log-reader\ntools: Read, Grep, Glob, Bash\nmodel: haiku\n---\nBody\n");
    const result = updated(dispatch({ subagent_type: "log-reader" }));
    assert.deepEqual([result["model"], result["effort"]], [undefined, "medium"]);
  });

  it("dispatch_keepsModelUnset_whenAgentFilePinsSonnet", () => {
    sandbox.write(join(sandbox.data, "agents", "worker-sonnet.md"), "---\nname: worker-sonnet\nmodel: sonnet\neffort: low\n---\nBody\n");
    assert.equal(dispatch({ subagent_type: "worker-sonnet" }).stdout, "");
  });

  for (const tools of ["Read, Edit, Bash", "Read, MultiEdit", "Write", "Bash, NotebookEdit", "Read, Edit(*)", "Read Edit", "\"Read, Edit\"", "[Read, Edit]", ""]) {
    it(`dispatch_raisesPinnedHaikuToSonnet_whenAgentFileToolsAre_${tools || "empty"}`, () => {
      sandbox.write(join(sandbox.data, "agents", "fixer.md"), `---\nname: fixer\ntools: ${tools}\nmodel: haiku\n---\nBody\n`);
      assert.equal(updated(dispatch({ subagent_type: "fixer" }))["model"], "sonnet");
    });
  }

  it("dispatch_keepsModelUnset_whenAgentFilePinsHaikuAndScopesBashOnly", () => {
    sandbox.write(join(sandbox.data, "agents", "git-reader.md"), "---\nname: git-reader\ntools: Read, Bash(git log:*)\nmodel: haiku\n---\nBody\n");
    assert.equal(updated(dispatch({ subagent_type: "git-reader" }))["model"], undefined);
  });

  it("dispatch_getsOpus_whenAgentFilePinsSonnetButBriefAsksForVerdict", () => {
    sandbox.write(join(sandbox.data, "agents", "reader.md"), "---\nname: reader\ntools: Read, Grep\nmodel: sonnet\n---\nBody\n");
    assert.equal(updated(dispatch({ subagent_type: "reader", prompt: "Return a VERDICT line." }))["model"], "opus");
  });

  it("dispatch_keepsModelUnset_whenAgentFilePinsOpusAndBriefAsksForVerdict", () => {
    sandbox.write(join(sandbox.data, "agents", "judge.md"), "---\nname: judge\nmodel: opus\n---\nBody\n");
    assert.equal(updated(dispatch({ subagent_type: "judge", prompt: "Return a VERDICT line." }))["model"], undefined);
  });

  it("dispatch_keepsModelUnset_whenAgentFilePinsAModelWithNoTier", () => {
    sandbox.write(join(sandbox.data, "agents", "inheritor.md"), "---\nname: inheritor\ntools: Read, Grep\nmodel: inherit\n---\nBody\n");
    assert.equal(updated(dispatch({ subagent_type: "inheritor" }))["model"], undefined);
  });

  it("dispatch_getsSonnet_whenUnpinnedAgentFileListsOnlyReadTools", () => {
    sandbox.write(join(sandbox.data, "agents", "auditor.md"), "---\nname: auditor\ntools: Bash, Read, Skill\n---\nBody\n");
    assert.equal(updated(dispatch({ subagent_type: "auditor" }))["model"], "sonnet");
  });

  it("dispatch_raisesNamedHaikuToSonnet_whenReadOnlyAgentFilePinsAModel", () => {
    sandbox.write(join(sandbox.data, "agents", "reader.md"), "---\nname: reader\ntools: Read, Grep\nmodel: sonnet\n---\nBody\n");
    assert.equal(updated(dispatch({ subagent_type: "reader", model: "haiku", effort: "low" }))["model"], "sonnet");
  });

  it("dispatch_raisesPinnedHaikuToSonnet_whenAgentFileListsNoTools", () => {
    sandbox.write(join(sandbox.data, "agents", "fixer.md"), "---\nname: fixer\nmodel: haiku\n---\nBody\n");
    assert.equal(updated(dispatch({ subagent_type: "fixer" }))["model"], "sonnet");
  });

  it("dispatch_getsOpus_whenReadOnlyAgentFilePinsHaikuButBriefAsksForVerdict", () => {
    sandbox.write(join(sandbox.data, "agents", "log-reader.md"), "---\nname: log-reader\ntools: Read, Bash\nmodel: haiku\n---\nBody\n");
    assert.equal(updated(dispatch({ subagent_type: "log-reader", prompt: "Return a VERDICT line." }))["model"], "opus");
  });

  for (const pinned of ["fable", "mythos"]) {
    it(`dispatch_keepsModelUnset_whenAgentFilePins_${pinned}`, () => {
      sandbox.write(join(sandbox.data, "agents", "lead.md"), `---\nname: lead\nmodel: ${pinned}\n---\nBody\n`);
      assert.equal(updated(dispatch({ subagent_type: "lead" }))["model"], undefined);
    });

    it(`dispatch_keepsModelUnset_whenAgentFilePins_${pinned}_andBriefAsksForVerdict`, () => {
      sandbox.write(join(sandbox.data, "agents", "lead.md"), `---\nname: lead\nmodel: ${pinned}\n---\nBody\n`);
      assert.equal(updated(dispatch({ subagent_type: "lead", prompt: "Return a VERDICT line." }))["model"], undefined);
    });
  }

  it("dispatch_getsOpus_whenAgentFilePinsInheritAndBriefAsksForVerdict", () => {
    sandbox.write(join(sandbox.data, "agents", "inheritor.md"), "---\nname: inheritor\ntools: Read, Grep\nmodel: inherit\n---\nBody\n");
    assert.equal(updated(dispatch({ subagent_type: "inheritor", prompt: "Return a VERDICT line." }))["model"], "opus");
  });
});

const OPUS_PIN = "---\nname: developer\nmodel: opus\n---\nBody\n";

function dispatchFrom(cwd: string, toolInput: Record<string, unknown>, permissionMode = "default"): HookResult {
  const input = { description: "Build it", prompt: "Add the flag to parse().", ...toolInput };
  return sandbox.runHook(MODEL_ASSIGN, { payload: { ...preToolUse("Agent", input, cwd), permission_mode: permissionMode }, cwd });
}

function installPlugin(key: string, installPath: string): void {
  const record = { version: 2, plugins: { [key]: [{ scope: "user", installPath, version: "1.0.0" }] } };
  sandbox.write(join(sandbox.data, "plugins", "installed_plugins.json"), JSON.stringify(record));
}

describe("AgentFileLocationTest", () => {
  it("dispatch_keepsTheProjectAgentPin_whenCwdIsInsideTheRepository", () => {
    const repo = sandbox.makeRepo("acme", "app");
    sandbox.write(join(repo, ".claude", "agents", "developer.md"), OPUS_PIN);
    sandbox.write(join(repo, "src", "keep.txt"), "");
    const result = dispatchFrom(join(repo, "src"), { subagent_type: "developer" });
    assert.equal(updated(result)["model"], undefined);
    assert.equal(updated(result)["effort"], "medium");
  });

  it("dispatch_leavesTheProjectAgentPinOutOfTheDeny_whenAutoMode", () => {
    const repo = sandbox.makeRepo("acme", "app");
    sandbox.write(join(repo, ".claude", "agents", "developer.md"), OPUS_PIN);
    const result = dispatchFrom(repo, { subagent_type: "developer" }, "auto");
    assert.equal(result.code, 2);
    assert.match(result.stderr, /with effort: "medium" set/);
    assert.doesNotMatch(result.stderr, /sonnet/);
  });

  it("dispatch_prefersTheProjectAgentFile_whenTheUserDirectoryHasTheSameName", () => {
    const repo = sandbox.makeRepo("acme", "app");
    sandbox.write(join(repo, ".claude", "agents", "developer.md"), OPUS_PIN);
    sandbox.write(join(sandbox.data, "agents", "developer.md"), "---\nname: developer\nmodel: haiku\n---\nBody\n");
    assert.equal(dispatchFrom(repo, { subagent_type: "developer", effort: "high" }).stdout, "");
  });

  it("dispatch_keepsANestedProjectAgentPin_whenCwdIsBelowItsDirectory", () => {
    const repo = sandbox.makeRepo("acme", "app");
    sandbox.write(join(repo, "packages", "web", ".claude", "agents", "developer.md"), OPUS_PIN);
    sandbox.write(join(repo, "packages", "web", "src", "keep.txt"), "");
    assert.equal(dispatchFrom(join(repo, "packages", "web", "src"), { subagent_type: "developer", effort: "high" }).stdout, "");
  });

  it("dispatch_prefersTheClosestProjectAgentFile_whenTheRepositoryRootHasTheSameName", () => {
    const repo = sandbox.makeRepo("acme", "app");
    sandbox.write(join(repo, ".claude", "agents", "developer.md"), "---\nname: developer\nmodel: haiku\n---\nBody\n");
    sandbox.write(join(repo, "packages", "web", ".claude", "agents", "developer.md"), OPUS_PIN);
    assert.equal(dispatchFrom(join(repo, "packages", "web"), { subagent_type: "developer", effort: "high" }).stdout, "");
  });

  it("dispatch_ignoresAProjectAgentFileBesideTheCwd_whenItIsNotOnThePathToTheRoot", () => {
    const repo = sandbox.makeRepo("acme", "app");
    sandbox.write(join(repo, "packages", "api", ".claude", "agents", "developer.md"), OPUS_PIN);
    sandbox.write(join(repo, "packages", "web", "keep.txt"), "");
    assert.equal(updated(dispatchFrom(join(repo, "packages", "web"), { subagent_type: "developer", effort: "high" }))["model"], "sonnet");
  });

  it("dispatch_keepsAnotherPluginsAgentPin_whenItIsInstalled", () => {
    const installPath = join(sandbox.root, "cache", "acme", "1.0.0");
    installPlugin("acme@market", installPath);
    sandbox.write(join(installPath, "agents", "developer.md"), OPUS_PIN);
    assert.equal(dispatchFrom(sandbox.root, { subagent_type: "acme:developer", effort: "high" }).stdout, "");
  });

  it("dispatch_assignsSonnet_whenThePluginIsNotInstalled", () => {
    const installPath = join(sandbox.root, "cache", "acme", "1.0.0");
    installPlugin("other@market", installPath);
    sandbox.write(join(installPath, "agents", "developer.md"), OPUS_PIN);
    assert.equal(updated(dispatchFrom(sandbox.root, { subagent_type: "acme:developer", effort: "high" }))["model"], "sonnet");
  });

  const unreadableRecords: Array<[string, string]> = [["WrongShape", "{\"plugins\": [1]}"], ["NotJson", "{plugins"]];
  for (const [label, text] of unreadableRecords) {
    it(`dispatch_assignsSonnet_whenThePluginRecordIs_${label}`, () => {
      sandbox.write(join(sandbox.data, "plugins", "installed_plugins.json"), text);
      assert.equal(updated(dispatchFrom(sandbox.root, { subagent_type: "acme:developer", effort: "high" }))["model"], "sonnet");
    });
  }
});

const LONG_BRIEF = "Update the parser so every caller passes the new flag. ".repeat(10);
const SHORT_BRIEF = "Find every caller of parse(), then list each file with its line number. ".repeat(8).slice(0, 499);

function dispatchInAutoMode(toolInput: Record<string, unknown> = {}): HookResult {
  const input = { description: "Find callers", prompt: "Find every caller of parse().", ...toolInput };
  return sandbox.runHook(MODEL_ASSIGN, { payload: { ...preToolUse("Agent", input, sandbox.root), permission_mode: "auto" } });
}

describe("AutoModeDispatchTest", () => {
  it("dispatch_deniesWithTheValuesToAdd_whenAutoModeAndModelAndEffortOmitted", () => {
    const result = dispatchInAutoMode();
    assert.equal(result.code, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /model: "sonnet", effort: "medium"/);
    assert.ok(result.stderr.includes("name a stronger model or another effort when the task's difficulty calls for it"), result.stderr);
    assertFired(sandbox, "C-dispatch", "deny", "model-assign");
  });

  it("dispatch_offersOnlyAnotherEffort_whenAutoModeAndTheCallNamesItsModel", () => {
    const result = dispatchInAutoMode({ model: "opus" });
    assert.ok(result.stderr.includes("name another effort when the task's difficulty calls for it"), result.stderr);
  });

  it("dispatch_offersNoOtherValue_whenAutoModeAndOnlyTheModelFloorIsMissed", () => {
    const result = dispatchInAutoMode({ model: "haiku", effort: "high" });
    assert.equal(result.code, 2);
    assert.doesNotMatch(result.stderr, /difficulty/);
  });

  it("dispatch_namesBothValues_whenAutoModeAndOnlyTheModelIsBelowTheFloor", () => {
    const result = dispatchInAutoMode({ model: "haiku", effort: "high" });
    assert.equal(result.code, 2);
    assert.match(result.stderr, /model: "sonnet", effort: "high"/);
  });

  it("dispatch_passes_whenAutoModeAndAgentDispatchNamesFable", () => {
    const result = dispatchInAutoMode({ model: "fable", effort: "high" });
    assert.deepEqual([result.code, result.stdout, result.stderr], [0, "", ""]);
  });

  it("dispatch_keepsFableInTheValuesToSet_whenAutoModeAndEffortOmitted", () => {
    const result = dispatchInAutoMode({ model: "fable" });
    assert.equal(result.code, 2);
    assert.match(result.stderr, /model: "fable", effort: "medium"/);
  });

  it("dispatch_namesOnlyTheModel_whenAutoModeAndAgentFilePinsEffort", () => {
    sandbox.write(join(sandbox.data, "agents", "worker-pinned.md"), "---\nname: worker-pinned\neffort: low\n---\nBody\n");
    const result = dispatchInAutoMode({ subagent_type: "worker-pinned", model: "haiku", effort: ["x"] });
    assert.equal(result.code, 2);
    assert.match(result.stderr, /model: "sonnet"/);
    assert.doesNotMatch(result.stderr, /effort:/);
  });

  it("dispatch_leavesThePinnedModelOut_whenAutoModeAndAgentFilePinsAnInBandModel", () => {
    sandbox.write(join(sandbox.data, "agents", "lead.md"), "---\nname: lead\nmodel: opus\n---\nBody\n");
    const result = dispatchInAutoMode({ subagent_type: "lead" });
    assert.equal(result.code, 2);
    assert.match(result.stderr, /with effort: "medium" set/);
    assert.doesNotMatch(result.stderr, /model: ""/);
  });

  it("dispatch_carriesTheBriefHintInTheDeny_whenAutoModeAndPromptIsLong", () => {
    const result = dispatchInAutoMode({ prompt: LONG_BRIEF });
    assert.equal(result.code, 2);
    assert.match(result.stderr, /deepening-prompts/);
  });

  it("dispatch_passes_whenAutoModeAndModelAndEffortInBand", () => {
    const result = dispatchInAutoMode({ model: "sonnet", effort: "medium" });
    assert.equal(result.code, 0);
    assert.equal(result.stdout, "");
  });
});

function contextOf(result: HookResult): string | undefined {
  return result.json().hookSpecificOutput.additionalContext;
}

describe("BriefSkillHintTest", () => {
  it("dispatch_hintsBriefSkills_whenPromptIsLong", () => {
    const result = dispatch({ prompt: LONG_BRIEF });
    assert.match(contextOf(result) ?? "", /^keel: a long agent brief .*\/deepening-prompts.*\/authoring-agents/);
    assert.deepEqual([updated(result)["model"], updated(result)["effort"], updated(result)["prompt"]], ["sonnet", "medium", LONG_BRIEF]);
    assertFired(sandbox, "C-dispatch", "warn", "model-assign");
  });

  it("dispatch_hintsWithoutRewrite_whenPromptIsLongAndModelAndEffortInBand", () => {
    const result = dispatch({ prompt: LONG_BRIEF, model: "sonnet", effort: "low" });
    assert.equal(result.json().hookSpecificOutput.updatedInput, undefined);
    assert.match(contextOf(result) ?? "", /deepening-prompts/);
    assertFired(sandbox, "C-dispatch", "warn", "model-assign");
  });

  it("dispatch_givesNoHint_whenPromptIsBelowTheThreshold", () => {
    assert.equal(SHORT_BRIEF.length, 499);
    assert.equal(contextOf(dispatch({ prompt: SHORT_BRIEF })), undefined);
    assert.equal(sandbox.fires().filter((fire) => fire.outcome === "warn").length, 0);
  });

  it("dispatch_hintsBriefSkills_whenPromptIsExactlyAtTheThreshold", () => {
    assert.match(contextOf(dispatch({ prompt: SHORT_BRIEF + "x" })) ?? "", /deepening-prompts/);
  });

  for (const subagentType of ["keel:auditor", "keel:reporter", "keel:comment-reviewer", "Keel:Auditor"]) {
    it(`dispatch_givesNoHint_whenSubagentTypeIs_${subagentType}`, () => {
      const result = dispatch({ prompt: LONG_BRIEF, subagent_type: subagentType });
      assert.equal(contextOf(result), undefined);
      assert.equal(updated(result)["model"], "sonnet");
    });
  }

  it("dispatch_givesNoHint_whenIssuedFromInsideASubagent", () => {
    const payload = preToolUse("Agent", { description: "Find callers", prompt: LONG_BRIEF }, sandbox.root, "/dev/null", true);
    assert.equal(contextOf(sandbox.runHook(MODEL_ASSIGN, { payload })), undefined);
    assert.match(contextOf(dispatch({ prompt: LONG_BRIEF })) ?? "", /deepening-prompts/);
  });

  it("dispatch_hintsOncePerSession_whenSeveralLongBriefsFollow", () => {
    assert.match(contextOf(dispatch({ prompt: LONG_BRIEF })) ?? "", /deepening-prompts/);
    const second = dispatch({ prompt: LONG_BRIEF });
    assert.equal(contextOf(second), undefined);
    assert.equal(updated(second)["model"], "sonnet");
    assert.equal(sandbox.fires().filter((fire) => fire.outcome === "warn").length, 1);
  });

  it("dispatch_hintsAgain_whenALongBriefComesFromAnotherSession", () => {
    dispatch({ prompt: LONG_BRIEF });
    const input = { description: "Find callers", prompt: LONG_BRIEF };
    const payload = { ...preToolUse("Agent", input, sandbox.root), session_id: "99999999-2222-3333-4444-555555555555" };
    assert.match(contextOf(sandbox.runHook(MODEL_ASSIGN, { payload })) ?? "", /deepening-prompts/);
  });

  it("dispatch_hintsLaterBrief_whenOnlyAReviewDispatchCameBefore", () => {
    dispatch({ prompt: LONG_BRIEF, subagent_type: "keel:auditor" });
    assert.match(contextOf(dispatch({ prompt: LONG_BRIEF })) ?? "", /deepening-prompts/);
  });

  it("dispatch_stillRewrites_whenTheStateDirectoryCannotBeWritten", () => {
    sandbox.write(join(sandbox.data, "state"), "not a directory");
    const result = dispatch({ prompt: LONG_BRIEF });
    assert.equal(contextOf(result), undefined);
    assert.deepEqual([updated(result)["model"], updated(result)["effort"]], ["sonnet", "medium"]);
  });
});

describe("WorkflowScriptTest", () => {
  it("workflow_deniedWithCDispatch_whenAgentCallsNameNoModel", () => {
    const result = workflow({ script: "await agent('probe', {effort: 'medium'})" });
    assert.equal(result.code, 2);
    assert.match(result.stderr, /opts\.model/);
    assert.ok(result.stderr.includes("each from how hard that agent's task is") && !/effort '(?:medium|high)'/.test(result.stderr), result.stderr);
    assert.equal(result.stderr.trimEnd().split("\n").at(-1), SET_AGENT_OPTS);
    assertBulletIdsSeeded(result.stderr);
    assertFired(sandbox, "C-dispatch", "deny", "model-assign");
  });

  it("workflow_passes_whenModelAndEffortPresent", () => {
    const result = workflow({ script: "await agent('probe', {\"model\": 'haiku', effort: 'medium'})" });
    assert.equal(result.code, 0);
    assertFired(sandbox, "C-dispatch", "pass", "model-assign");
  });

  it("workflow_readsScriptPath_whenGiven", () => {
    const path = sandbox.write(join(sandbox.root, "wf.js"), "await agent('x', {model: 'opus'})\n");
    const result = workflow({ scriptPath: path });
    assert.equal(result.code, 2);
    assert.ok(result.stderr.includes(path), result.stderr);
  });

  it("workflow_deniedNamingTheCount_whenOneAgentCallOfTwoNamesNoOpts", () => {
    const result = workflow({ script: "await agent('a', {model: 'opus', effort: 'high'})\nawait agent('b', {label: 'b'})" });
    assert.equal(result.code, 2);
    assert.match(result.stderr, /1 of 2 agent\(\) calls name no opts\.model \/ opts\.effort/);
  });

  it("workflow_denied_whenModelAppearsOnlyInsideThePromptText", () => {
    const result = workflow({ script: "await agent('reply with model: opus', {effort: 'low', label: 'model: x'})" });
    assert.equal(result.code, 2);
    assert.match(result.stderr, /opts\.model/);
  });

  it("workflow_denied_whenTheCallLackingOptsFollowsARegexWithAQuote", () => {
    const result = workflow({ script: "const q = text.replace(/'/g, '')\nawait agent('a', {model: 'opus', effort: 'low'})\nawait agent('b', {label: q})" });
    assert.equal(result.code, 2);
    assert.match(result.stderr, /1 of 2 agent\(\) calls/);
  });

  for (const [name, script] of [
    ["onlyANestedValueHoldsASpread", "await agent('a', {label: 'a', schema: {...BASE}})"],
    ["optsComeFromAVariableAndTheScriptNamesNoKey", "const o = {label: 'x'}\nawait agent('a', o)"],
    ["theCallFollowsAThrownRegexWithAQuote", "if (x) throw /'/\nawait agent('b', {label: 'b'})\nf('x', {model: 'opus', effort: 'low'})"],
  ] as const) {
    it(`workflow_denied_when_${name}`, () => {
      const result = workflow({ script });
      assert.equal(result.code, 2, script);
      assert.match(result.stderr, /opts\.model \/ opts\.effort/);
    });
  }

  it("workflow_denied_whenAnAgentCallPassesNoOpts", () => {
    const result = workflow({ script: "await agent('a', {model: 'opus', effort: 'high'})\nawait agent(`b ${x}`)" });
    assert.equal(result.code, 2);
  });

  for (const [name, script] of [
    ["quotedAndShorthandKeys", "const model = 'opus'\nawait agent('a', {\"model\": model, 'effort': 'low'})\nawait agent('b', {model, effort: 'low'})"],
    ["optsFromAVariable", "const opts = {model: 'opus', effort: 'low'}\nawait agent('a', opts)"],
    ["optsWithASpread", "const base = {model: 'opus', effort: 'low'}\nawait agent('a', {...base, label: 'a'})"],
    ["argumentsFromASpread", "const a = ['p', {model: 'opus', effort: 'low'}]\nawait agent(...a)"],
    ["templatePromptWithBracketsAndCalls", "await agent(`x ${f('(', {a: 1})} } ) // not a comment`, {model: 'opus', effort: 'low'})"],
    ["agentCallTextInsideStringsAndComments", "await agent('a', {model: 'opus', effort: 'low'})\nlog('then agent(b) runs')\n// agent(c)\n/* agent(d) */"],
    ["regexLiteralsHoldingQuotesAndBrackets", "const clean = (s) => s.replace(/['\"`]/g, '').split(/[/(]/)\nawait agent('a', {model: 'opus', effort: 'low'})\nconst half = total / 2 / count"],
    ["emojiBeforeQuotedKeys", "await agent('🚀🚀🚀🚀🚀🚀', {\"model\": 'opus', \"effort\": 'low'})"],
    ["commentsBesideTheKeys", "await agent('a', { // pick\n  model: 'opus', /* cheap */ effort: 'low' })\nawait agent('b', {model /* m */, effort})"],
    ["methodNamedAgent", "await agent('a', {model: 'opus', effort: 'low'})\nawait client.agent('b')"],
    ["unbalancedScriptFallsBackToTheWholeScript", "await agent('a', {model: 'opus', effort: 'low'"],
  ] as const) {
    it(`workflow_passes_for_${name}`, () => {
      assert.equal(workflow({ script }).code, 0, script);
    });
  }

  it("workflow_passes_whenResuming", () => {
    assert.equal(workflow({ script: "agent('x')", resumeFromRunId: "run-1" }).code, 0);
  });

  it("workflow_passes_whenNamedWorkflowHasNoScript", () => {
    assert.equal(workflow({ name: "lens-review" }).code, 0);
  });
});

describe("FailureTest", () => {
  it("modelAssign_passes_whenPayloadIsNotJson", () => {
    assert.equal(sandbox.runHook(MODEL_ASSIGN, { raw: "{" }).code, 0);
  });

  it("modelAssign_passesWithoutFire_whenPayloadIsEmpty", () => {
    assert.equal(sandbox.runHook(MODEL_ASSIGN, { raw: "" }).code, 0);
    assert.deepEqual(sandbox.fires(), []);
  });

  it("modelAssign_passesAndLogsError_whenPayloadNestsPastTheJsonDepthLimit", () => {
    const deep = "[".repeat(MAX_JSON_DEPTH + 1) + "]".repeat(MAX_JSON_DEPTH + 1);
    const result = sandbox.runHook(MODEL_ASSIGN, { raw: `{"tool_name": "Agent", "deep": ${deep}}` });
    assert.deepEqual([result.code, result.stdout], [0, ""]);
    const [fire] = assertFired(sandbox, "C-dispatch", "error", "model-assign");
    assert.equal(fire?.detail, `RecursionError: JSON nesting is deeper than ${MAX_JSON_DEPTH} levels`);
  });

  it("modelAssign_passesAndLogsError_whenScriptPathUnreadable", () => {
    const path = join(sandbox.root, "unreadable.js");
    sandbox.write(path, "agent(");
    chmodSync(path, 0);
    const result = workflow({ scriptPath: path });
    assert.equal(result.code, 0);
    const [fire] = assertFired(sandbox, "C-dispatch", "error", "model-assign");
    assert.match(fire?.detail ?? "", /^Error: EACCES: permission denied, open '.*unreadable\.js'$/);
  });

  it("modelAssign_ignoresOtherTools", () => {
    const result = sandbox.runHook(MODEL_ASSIGN, { payload: preToolUse("Bash", { command: "ls" }, sandbox.root) });
    assert.deepEqual([result.stdout, sandbox.fires()], ["", []]);
  });
});

describe("BriefSkillDenyOnceTest", () => {
  const OWNER_PROMPT = JSON.stringify({ type: "user", origin: { kind: "human" }, message: { role: "user", content: "analyze the log" } }) + "\n";
  const LOADED = (skill: string) =>
    JSON.stringify({ type: "user", message: { content: [{ type: "text", text: `Base directory for this skill: /home/u/keel/skills/${skill}\n\n# Skill` }] } }) + "\n";
  const SIDECHAIN_PROMPT = JSON.stringify({ type: "user", isSidechain: true, origin: { kind: "human" }, message: { role: "user", content: "x" } }) + "\n";
  const RESPONSE = (requestId: string, extra: Record<string, unknown> = {}) => JSON.stringify({
    type: "assistant", requestId, message: { id: `msg_${requestId}`, role: "assistant", content: [{ type: "tool_use", id: `toolu_${requestId}`, name: "Agent", input: {} }] },
    ...extra,
  }) + "\n";

  function runHookInParallel(payload: Record<string, unknown>): Promise<number | null> {
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [join(KEEL_HOME, MODEL_ASSIGN)], { env: sandbox.env, cwd: sandbox.root, stdio: ["pipe", "ignore", "ignore"] });
      child.on("close", (code) => resolve(code));
      child.stdin.end(JSON.stringify(payload));
    });
  }

  function appendTo(transcript: string, text: string): void {
    appendFileSync(transcript, text);
  }

  function ownerSession(extra = ""): string {
    return sandbox.write(join(sandbox.root, "session.jsonl"), OWNER_PROMPT + extra);
  }

  function dispatchIn(transcript: string, tool = "Agent", toolInput: Record<string, unknown> = {}, inSubagent = false): HookResult {
    const input = tool === "Agent"
      ? { description: "Find callers", prompt: "Find every caller of parse().", model: "sonnet", effort: "medium", ...toolInput }
      : toolInput;
    return sandbox.runHook(MODEL_ASSIGN, { payload: preToolUse(tool, input, sandbox.root, transcript, inSubagent) });
  }

  function assertBriefSkillDeny(result: HookResult): void {
    assert.equal(result.code, 2, result.stdout);
    assert.ok(result.stderr.startsWith("[K4] model-assign: "), result.stderr);
    assert.equal(result.stderr.trimEnd().split("\n").pop(), LOAD_BRIEF_SKILL);
  }

  it("firstOwnerDispatch_isDenied_whenNoBriefSkillIsLoaded", () => {
    assertBriefSkillDeny(dispatchIn(ownerSession()));
    assertFired(sandbox, "K4", "deny", "model-assign");
  });

  it("workflowDispatch_isDenied_whenNoBriefSkillIsLoaded", () => {
    assertBriefSkillDeny(dispatchIn(ownerSession(), "Workflow", { script: "await agent('probe', {model: 'sonnet', effort: 'medium'})" }));
  });

  for (const skill of ["deepening-prompts", "authoring-agents"]) {
    it(`dispatch_passes_whenTheTranscriptShows_${skill}_loaded`, () => {
      const result = dispatchIn(ownerSession(LOADED(skill)));
      assert.deepEqual([result.code, result.stdout], [0, ""]);
      assert.deepEqual(sandbox.fires().filter((fire) => fire.rule_id === "K4"), []);
    });
  }

  it("dispatch_isDenied_whenOnlyASimilarSkillNameIsLoaded", () => {
    assertBriefSkillDeny(dispatchIn(ownerSession(LOADED("deepening-prompts-old"))));
  });

  it("threeParallelDispatchesOfOneResponse_areAllDenied_andALaterResponsesUnloadedDispatchPasses", () => {
    const transcript = ownerSession(RESPONSE("req_batch"));
    for (let call = 0; call < 3; call += 1) assertBriefSkillDeny(dispatchIn(transcript));
    appendTo(transcript, RESPONSE("req_batch", { message: { id: "msg_req_batch", role: "assistant", content: [{ type: "text", text: "streamed later" }] } }));
    appendTo(transcript, JSON.stringify({ type: "assistant", ranByToolUseId: "toolu_repl", message: { id: "msg_nested", content: [] } }) + "\n");
    assertBriefSkillDeny(dispatchIn(transcript));
    appendTo(transcript, RESPONSE("req_after_the_deny"));
    const later = dispatchIn(transcript);
    assert.deepEqual([later.code, later.stdout], [0, ""]);
    const third = dispatchIn(transcript, "Workflow", { script: "await agent('probe', {model: 'sonnet', effort: 'medium'})" });
    assert.equal(third.code, 0, third.stderr);
    const k4 = sandbox.fires().filter((fire) => fire.rule_id === "K4").map((fire) => fire.outcome);
    assert.deepEqual(k4, ["deny", "deny", "deny", "deny", "pass", "pass"]);
  });

  it("threeTrulyParallelDispatches_areAllDenied", async () => {
    const transcript = ownerSession(RESPONSE("req_batch"));
    const payload = preToolUse("Agent", { description: "d", prompt: "analyze the log", model: "sonnet", effort: "medium" }, sandbox.root, transcript);
    const codes = await Promise.all([0, 1, 2].map(() => runHookInParallel(payload)));
    assert.deepEqual(codes, [2, 2, 2]);
  });

  it("dispatch_isDeniedInTheSameResponse_whileTheDenyMarkerIsBeingWritten", () => {
    const transcript = ownerSession(RESPONSE("req_batch"));
    sandbox.write(join(sandbox.data, "state", "keel", "sessions", `${SESSION_ID}.brief-skill-deny`), "");
    assertBriefSkillDeny(dispatchIn(transcript));
  });

  it("autoModeDispatch_getsOneDenyCarryingBothTheBriefSkillAndTheModelAndEffortSteps", () => {
    const transcript = ownerSession();
    const payload = { ...preToolUse("Agent", { description: "d", prompt: "analyze the log" }, sandbox.root, transcript), permission_mode: "auto" };
    const result = sandbox.runHook(MODEL_ASSIGN, { payload });
    assert.equal(result.code, 2, result.stdout);
    const lines = result.stderr.trimEnd().split("\n");
    assert.equal(lines[0], "[K4] model-assign: load a brief skill before the first dispatch; name the model and effort in the call");
    assert.deepEqual(lines.slice(1, -1).map((line) => line.slice(0, 16)), ["- [K4] This call", "- [C-dispatch] I"]);
    assert.ok(lines[2]?.includes('model: "sonnet", effort: "medium"'), lines[2]);
    assert.equal(lines.at(-1), `${LOAD_BRIEF_SKILL} Then go on; this needs no user input.`);
    assert.deepEqual(sandbox.fires().map((fire) => [fire.rule_id, fire.outcome]), [["K4", "deny"], ["C-dispatch", "deny"]]);
  });

  it("workflowDispatch_getsOneDenyCarryingBothTheBriefSkillAndTheMissingOpts", () => {
    const result = dispatchIn(ownerSession(), "Workflow", { script: "await agent('probe', {effort: 'medium'})" });
    assert.equal(result.code, 2);
    assert.ok(result.stderr.includes("- [K4] ") && result.stderr.includes("- [C-dispatch] 1 of 1 agent() calls name no opts.model"), result.stderr);
    assert.equal(result.stderr.trimEnd().split("\n").at(-1), `${LOAD_BRIEF_SKILL} ${SET_AGENT_OPTS}`);
  });

  for (const [label, start] of [
    ["triggerOrigin", { type: "user", origin: { kind: "human", subkind: "scheduled-trigger" }, message: { role: "user", content: "weekly audit" } }],
    ["taskTag", { type: "user", origin: { kind: "human" }, message: { role: "user", content: "<scheduled-task name=\"weekly-audit\">run it</scheduled-task>" } }],
  ] as const) {
    it(`scheduledRun_passes_whenItsOnlyPromptIsTheScheduledStart_${label}`, () => {
      const transcript = sandbox.write(join(sandbox.root, "scheduled.jsonl"), JSON.stringify(start) + "\n");
      const result = dispatchIn(transcript);
      assert.deepEqual([result.code, result.stdout], [0, ""]);
      appendTo(transcript, OWNER_PROMPT);
      assertBriefSkillDeny(dispatchIn(transcript));
    });
  }

  for (const subagentType of [
    "keel:auditor", "keel:reporter", "keel:comment-reviewer", "keel-comment-reviewer", "Explore", "web-fetch", "claude-code-guide", "statusline-setup",
  ]) {
    it(`dispatch_passes_forTheNonOwnerBriefType_${subagentType}`, () => {
      const result = dispatchIn(ownerSession(), "Agent", { subagent_type: subagentType });
      assert.equal(result.code, 0, result.stderr);
      assert.deepEqual(sandbox.fires().filter((fire) => fire.rule_id === "K4"), []);
    });
  }

  for (const name of ["keel:lens-review", "keel:adversarial-audit"]) {
    it(`workflow_passes_forTheReviewWorkflow_${name}`, () => {
      const result = dispatchIn(ownerSession(), "Workflow", { name, args: { prepared: {} } });
      assert.deepEqual([result.code, result.stdout], [0, ""]);
      assert.deepEqual(sandbox.fires().filter((fire) => fire.rule_id === "K4"), []);
    });
  }

  for (const subagentType of ["comment-reviewer", "auditor", "reporter"]) {
    it(`dispatch_passes_forTheLinkInstallReviewAgent_${subagentType}`, () => {
      const result = dispatchIn(ownerSession(), "Agent", { subagent_type: subagentType });

      assert.equal(result.code, 0, result.stderr);
      assert.deepEqual(sandbox.fires().filter((fire) => fire.rule_id === "K4"), []);
    });
  }

  for (const name of ["lens-review", "adversarial-audit"]) {
    it(`workflow_passes_forTheLinkInstallReviewWorkflow_${name}`, () => {
      const result = dispatchIn(ownerSession(), "Workflow", { name, args: { prepared: {} } });

      assert.deepEqual([result.code, result.stdout], [0, ""]);
      assert.deepEqual(sandbox.fires().filter((fire) => fire.rule_id === "K4"), []);
    });
  }

  it("taskDispatch_isDenied_whenNoBriefSkillIsLoaded", () => {
    assertBriefSkillDeny(dispatchIn(ownerSession(), "Task", { description: "d", prompt: "analyze the log", model: "sonnet", effort: "medium" }));
  });

  it("otherTool_passesWithoutAFire_inAnUnloadedOwnerSession", () => {
    const result = dispatchIn(ownerSession(), "Bash", { command: "ls" });

    assert.deepEqual([result.code, result.stdout, sandbox.fires()], [0, "", []]);
  });

  it("dispatch_isDenied_whenANewerTranscriptLineNestsPastTheJsonDepthLimit", () => {
    const deep = "[".repeat(MAX_JSON_DEPTH + 1) + "]".repeat(MAX_JSON_DEPTH + 1);

    assertBriefSkillDeny(dispatchIn(ownerSession(`{"type":"user","deep":${deep}}\n`)));
  });

  it("workflowResume_passes", () => {
    const result = dispatchIn(ownerSession(), "Workflow", { resumeFromRunId: "wf-1" });
    assert.deepEqual([result.code, result.stdout], [0, ""]);
  });

  it("subagentDispatch_passes_againstAnUnloadedOwnerSession", () => {
    const result = dispatchIn(ownerSession(), "Agent", {}, true);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(sandbox.fires().filter((fire) => fire.rule_id === "K4"), []);
  });

  it("dispatch_passes_whenTheTranscriptHoldsNoMainSessionOwnerPrompt", () => {
    for (const transcript of ["/dev/null", sandbox.write(join(sandbox.root, "side.jsonl"), SIDECHAIN_PROMPT)]) {
      const result = dispatchIn(transcript);
      assert.deepEqual([result.code, result.stdout], [0, ""]);
    }
    assert.deepEqual(sandbox.fires().filter((fire) => fire.rule_id === "K4"), []);
  });

  it("missingTranscript_passesWithoutAFire", () => {
    const result = dispatchIn(join(sandbox.root, "missing.jsonl"));
    assert.deepEqual([result.code, result.stdout], [0, ""]);
    assert.deepEqual(sandbox.fires().filter((fire) => fire.rule_id === "K4"), []);
  });

  it("unreadableTranscript_failsOpen_withAK4ErrorFire", () => {
    const directory = join(sandbox.root, "a-directory");
    sandbox.write(join(directory, "x"), "");
    const result = dispatchIn(directory);
    assert.deepEqual([result.code, result.stdout], [0, ""]);
    assertFired(sandbox, "K4", "error", "model-assign");
  });

  it("unwritableSessionState_failsOpen_withAK4ErrorFire", () => {
    sandbox.write(join(sandbox.data, "state", "keel", "sessions"), "a file where the directory belongs");
    const result = dispatchIn(ownerSession());
    assert.deepEqual([result.code, result.stdout], [0, ""]);
    assert.deepEqual(sandbox.fires().filter((fire) => fire.rule_id === "K4").map((fire) => fire.outcome), ["error"]);
  });

  it("autoModeDispatch_getsOnlyTheBriefSkillDeny_whenTheCallNamesTheModelAndEffort", () => {
    const input = { description: "d", prompt: "analyze the log", model: "sonnet", effort: "medium" };
    const payload = { ...preToolUse("Agent", input, sandbox.root, ownerSession()), permission_mode: "auto" };

    const result = sandbox.runHook(MODEL_ASSIGN, { payload });

    assertBriefSkillDeny(result);
    assert.ok(!result.stderr.includes("[C-dispatch]"), result.stderr);
    assert.deepEqual(sandbox.fires().map((fire) => [fire.rule_id, fire.outcome]), [["K4", "deny"]]);
  });

  it("defaultModeDispatch_getsOnlyTheBriefSkillDeny_whenTheCallOmitsTheModelAndEffort", () => {
    const payload = preToolUse("Agent", { description: "d", prompt: "analyze the log" }, sandbox.root, ownerSession());

    const result = sandbox.runHook(MODEL_ASSIGN, { payload });

    assertBriefSkillDeny(result);
    assert.ok(!result.stderr.includes("[C-dispatch]"), result.stderr);
    assert.deepEqual(sandbox.fires().map((fire) => [fire.rule_id, fire.outcome]), [["K4", "deny"]]);
  });

  it("dispatch_passesWithoutAK4Fire_whenThePayloadNamesNoSession", () => {
    const input = { description: "d", prompt: "analyze the log", model: "sonnet", effort: "medium" };
    const payload = { ...preToolUse("Agent", input, sandbox.root, ownerSession()), session_id: "" };

    const result = sandbox.runHook(MODEL_ASSIGN, { payload });

    assert.deepEqual([result.code, result.stdout], [0, ""]);
    assert.deepEqual(sandbox.fires().filter((fire) => fire.rule_id === "K4"), []);
  });

  for (const transcriptPath of [null, 42]) {
    it(`dispatch_passesWithoutAK4Fire_whenTheTranscriptPathIs_${transcriptPath}`, () => {
      const input = { description: "d", prompt: "analyze the log", model: "sonnet", effort: "medium" };
      ownerSession();
      const payload = { ...preToolUse("Agent", input, sandbox.root), transcript_path: transcriptPath };

      const result = sandbox.runHook(MODEL_ASSIGN, { payload });

      assert.deepEqual([result.code, result.stdout], [0, ""]);
      assert.deepEqual(sandbox.fires().filter((fire) => fire.rule_id === "K4"), []);
    });
  }
});
