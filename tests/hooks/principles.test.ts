import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { assertFired, basePayload, HookSandbox, KEEL_HOME, PRINCIPLES } from "./helpers.ts";
import type { HookResult } from "./helpers.ts";
import { buildClaudeMd, HEADER } from "../../lib/link/claude_md.ts";
import { withoutMainSessionLines } from "../../hooks/principles/principles.ts";
import { DELEGATION_CUE } from "../../hooks/principles/delegation-cue.ts";

let sandbox: HookSandbox;
let pluginRoot: string;

beforeEach(() => {
  sandbox = new HookSandbox();
  pluginRoot = join(sandbox.root, "plugin");
  sandbox.env["KEEL_HOME"] = pluginRoot;
});

afterEach(() => {
  sandbox.close();
});

function start(event: string, extra: Record<string, unknown> = {}): HookResult {
  return sandbox.runHook(PRINCIPLES, { payload: { ...basePayload(event, sandbox.root, "/dev/null", false), ...extra } });
}

function injected(result: HookResult): Record<string, unknown> {
  return result.json().hookSpecificOutput;
}

describe("PrinciplesInjectionTest", () => {
  it("sessionStart_injectsPrinciplesThenPersonal_afterCompaction", () => {
    sandbox.write(join(pluginRoot, "PRINCIPLES.md"), "# keel principles\n");
    sandbox.write(join(sandbox.overlay, "PERSONAL.md"), "## Owner\n");
    const result = start("SessionStart", { source: "compact" });
    assert.deepEqual(injected(result), { hookEventName: "SessionStart", additionalContext: "# keel principles\n\n## Owner\n" });
  });

  it("subagentStart_injectsPrinciplesAlone_whenOverlayHasNoPersonal", () => {
    sandbox.write(join(pluginRoot, "PRINCIPLES.md"), "# keel principles");
    const result = start("SubagentStart", { agent_type: "keel:auditor" });
    assert.deepEqual(injected(result), { hookEventName: "SubagentStart", additionalContext: "# keel principles\n" });
  });

  it("subagentStart_leavesOutTheListedLines_whileSessionStartKeepsPersonalUnchanged", () => {
    sandbox.write(join(pluginRoot, "PRINCIPLES.md"), "# keel principles\n");
    const personal = "## Owner\nTalk to the owner in Korean.\n\n- [O-lang] lang\n- [O-html] html\n- [O-token] tokens\n\n## Vault: `~/v/`\n- [O-vault-read] read\n- [O-vault-write] write\n";
    sandbox.write(join(sandbox.overlay, "PERSONAL.md"), personal);
    sandbox.write(join(sandbox.overlay, "main-session-only.txt"), "Talk to the owner in Korean.\n[O-html]\n\n## Vault: `~/v/`\n[O-vault-read]\n[O-vault-write]\n");
    const session = injected(start("SessionStart"))["additionalContext"];
    const subagent = injected(start("SubagentStart", { agent_type: "worker" }))["additionalContext"];
    assert.equal(session, "# keel principles\n\n" + personal);
    assert.equal(subagent, "# keel principles\n\n## Owner\n\n- [O-lang] lang\n- [O-token] tokens\n");
  });

  it("subagentStart_keepsPersonalWhole_whenTheOverlayListsNoMainSessionLines", () => {
    sandbox.write(join(pluginRoot, "PRINCIPLES.md"), "# keel principles\n");
    sandbox.write(join(sandbox.overlay, "PERSONAL.md"), "## Owner\nTalk to the owner in Korean.\n");
    const subagent = injected(start("SubagentStart", { agent_type: "worker" }))["additionalContext"];
    assert.equal(subagent, "# keel principles\n\n## Owner\nTalk to the owner in Korean.\n");
  });

  it("withoutMainSessionLines_leavesOneBlankLine_whereARemovedLineSatBetweenTwo", () => {
    assert.equal(withoutMainSessionLines("## A\n- [O-a] a\n\nTalk.\n\n## B\n", "Talk.\n"), "## A\n- [O-a] a\n\n## B\n");
  });

  it("withoutMainSessionLines_keepsBlankRunsUntouched_whenNoListedLineIsRemoved", () => {
    assert.equal(withoutMainSessionLines("a\n\n\nb\n", "[X]\n"), "a\n\n\nb\n");
  });

  it("injection_tellsTheSessionWhichFileIsMissing_whenPrinciplesAreAbsent", () => {
    const context = String(injected(start("SessionStart"))["additionalContext"]);
    assert.ok(context.includes(join(pluginRoot, "PRINCIPLES.md")), context);
  });

  it("injection_writesNoFires_becauseNoLedgerRowOwnsIt", () => {
    sandbox.write(join(pluginRoot, "PRINCIPLES.md"), "# keel principles\n");
    start("SessionStart");
    start("SubagentStart");
    assert.deepEqual(sandbox.fires(), []);
  });

  it("injection_namesTheReadError_whenPersonalIsUnreadable", () => {
    sandbox.write(join(pluginRoot, "PRINCIPLES.md"), "# keel principles\n");
    chmodSync(sandbox.write(join(sandbox.overlay, "PERSONAL.md"), "## Owner\n"), 0o000);
    const context = String(injected(start("SessionStart"))["additionalContext"]);
    assert.ok(context.startsWith("keel principles did not load: ") && context.includes("EACCES") && context.includes("PERSONAL.md"), context);
  });

  it("injection_namesTheReadError_whenPrinciplesIsADirectory", () => {
    mkdirSync(join(pluginRoot, "PRINCIPLES.md"), { recursive: true });
    const context = String(injected(start("SubagentStart"))["additionalContext"]);
    assert.ok(context.includes("EISDIR") && !context.includes("is missing"), context);
  });

  it("malformedPayload_passesWithoutOutput", () => {
    const result = sandbox.runHook(PRINCIPLES, { raw: "not json" });
    assert.deepEqual([result.code, result.stdout], [0, ""]);
  });

  it("otherEvents_passWithoutOutput", () => {
    sandbox.write(join(pluginRoot, "PRINCIPLES.md"), "# keel principles\n");
    assert.equal(start("Stop").stdout, "");
  });

  it("injection_matchesTheLinkedClaudeMdBody", () => {
    sandbox.env["KEEL_HOME"] = KEEL_HOME;
    sandbox.write(join(sandbox.overlay, "PERSONAL.md"), "## Owner\nTalk to the owner in Korean.");
    const claudeMd = buildClaudeMd({ keelHome: KEEL_HOME, overlayDir: sandbox.overlay, dataDir: sandbox.data });
    assert.equal(injected(start("SessionStart"))["additionalContext"], claudeMd.slice(HEADER.length + 1));
  });
});

describe("DelegationCueTest", () => {
  const LOADED_LINE = (skill: string) =>
    JSON.stringify({ type: "user", message: { content: [{ type: "text", text: `Base directory for this skill: /home/u/keel/skills/${skill}\n\n# Skill` }] } }) + "\n";

  function dispatch(tool: string, transcript: string | null = null, extra: Record<string, unknown> = {}): HookResult {
    const transcriptPath = join(sandbox.root, "session.jsonl");
    if (transcript !== null) sandbox.write(transcriptPath, transcript);
    const payload = {
      ...basePayload("PreToolUse", sandbox.root, transcript === null ? "" : transcriptPath, false),
      tool_name: tool, tool_input: { prompt: "analyze the log", description: "log" }, tool_use_id: "toolu_dispatch", ...extra,
    };
    return sandbox.runHook(PRINCIPLES, { payload });
  }

  for (const tool of ["Agent", "Workflow"]) {
    it(`preToolUse_${tool}_cuesDeepeningPrompts_beforeAnyBriefSkillLoaded`, () => {
      const result = dispatch(tool, "");
      assert.equal(result.code, 0);
      assert.deepEqual(injected(result), { hookEventName: "PreToolUse", additionalContext: DELEGATION_CUE });
      assert.match(DELEGATION_CUE, /^\[K4\] .*\/deepening-prompts/);
      assertFired(sandbox, "K4", "warn", "principles");
    });
  }

  it("preToolUse_cuesAsAWarningNeverADecision", () => {
    const output = dispatch("Agent", "").json();
    assert.deepEqual(Object.keys(output), ["hookSpecificOutput"]);
    assert.deepEqual(Object.keys(output.hookSpecificOutput).sort(), ["additionalContext", "hookEventName"]);
  });

  it("preToolUse_cues_whenNoTranscriptPathIsGiven", () => {
    assert.equal(injected(dispatch("Agent"))["additionalContext"], DELEGATION_CUE);
  });

  for (const skill of ["deepening-prompts", "authoring-agents"]) {
    it(`preToolUse_staysSilent_onceTheTranscriptShows_${skill}_loaded`, () => {
      const result = dispatch("Agent", LOADED_LINE("writing-readable-code") + LOADED_LINE(skill));
      assert.deepEqual([result.code, result.stdout], [0, ""]);
      assert.equal(sandbox.fires().length, 0);
    });
  }

  it("preToolUse_stillCues_whenTheTranscriptOnlyMentionsTheSkillOrLoadsASimilarName", () => {
    const earlierCue = JSON.stringify({ type: "attachment", content: DELEGATION_CUE }) + "\n";
    const result = dispatch("Agent", earlierCue + LOADED_LINE("deepening-prompts-old"));
    assert.equal(injected(result)["additionalContext"], DELEGATION_CUE);
  });

  it("preToolUse_cues_whenTheTranscriptCannotBeRead", () => {
    mkdirSync(join(sandbox.root, "a-directory"));
    const result = dispatch("Agent", null, { transcript_path: join(sandbox.root, "a-directory") });
    assert.equal(injected(result)["additionalContext"], DELEGATION_CUE);
  });

  it("preToolUse_staysSilent_whenASubagentDispatches", () => {
    const result = dispatch("Agent", "", { agent_id: "a1b2c3d4e5f6", agent_type: "worker" });
    assert.deepEqual([result.code, result.stdout], [0, ""]);
    assert.equal(sandbox.fires().length, 0);
  });

  for (const tool of ["Bash", "Edit", "Read"]) {
    it(`preToolUse_staysSilent_forTheNonDispatchTool_${tool}`, () => {
      const result = dispatch(tool, "");
      assert.deepEqual([result.code, result.stdout], [0, ""]);
    });
  }

  it("userPromptSubmit_noLongerCues_evenForAShortPromptBeforeAnyBriefSkillLoaded", () => {
    const transcriptPath = sandbox.write(join(sandbox.root, "session.jsonl"), "");
    const payload = { ...basePayload("UserPromptSubmit", sandbox.root, transcriptPath, false), prompt: "analyze the log" };
    const result = sandbox.runHook(PRINCIPLES, { payload });
    assert.deepEqual([result.code, result.stdout], [0, ""]);
    assert.equal(sandbox.fires().length, 0);
  });

  it("preToolUse_passesSilently_whenTheTranscriptPathIsNotText", () => {
    const result = dispatch("Agent", null, { transcript_path: ["x"] });
    assert.deepEqual([result.code, result.stdout], [0, ""]);
    assertFired(sandbox, "K4", "error", "principles");
  });
});
