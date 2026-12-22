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

  function submit(prompt: string, transcript: string | null = null): HookResult {
    const transcriptPath = join(sandbox.root, "session.jsonl");
    if (transcript !== null) sandbox.write(transcriptPath, transcript);
    const payload = { ...basePayload("UserPromptSubmit", sandbox.root, transcript === null ? "" : transcriptPath, false), prompt };
    return sandbox.runHook(PRINCIPLES, { payload });
  }

  it("userPromptSubmit_cuesDeepeningPrompts_whenAShortPromptArrivesBeforeAnyBriefSkillLoaded", () => {
    const result = submit("analyze the log", "");
    assert.equal(result.code, 0);
    assert.deepEqual(injected(result), { hookEventName: "UserPromptSubmit", additionalContext: DELEGATION_CUE });
    assert.match(DELEGATION_CUE, /^\[K4\] .*\/deepening-prompts/);
    assertFired(sandbox, "K4", "warn", "principles");
  });

  it("userPromptSubmit_cues_whenNoTranscriptPathIsGiven", () => {
    assert.equal(injected(submit("investigate this"))["additionalContext"], DELEGATION_CUE);
  });

  it("userPromptSubmit_cues_atExactlyFiveHundredCharacters", () => {
    assert.equal(injected(submit("x".repeat(500), ""))["additionalContext"], DELEGATION_CUE);
  });

  it("userPromptSubmit_staysSilent_overFiveHundredCharacters", () => {
    const result = submit("x".repeat(501), "");
    assert.deepEqual([result.code, result.stdout], [0, ""]);
    assert.equal(sandbox.fires().length, 0);
  });

  for (const prompt of ["/lens-review", "  /ship1 now", "", "   "]) {
    it(`userPromptSubmit_staysSilent_forPrompt_${JSON.stringify(prompt)}`, () => {
      const result = submit(prompt, "");
      assert.deepEqual([result.code, result.stdout], [0, ""]);
    });
  }

  for (const skill of ["deepening-prompts", "authoring-agents"]) {
    it(`userPromptSubmit_staysSilent_onceTheTranscriptShows_${skill}_loaded`, () => {
      const result = submit("analyze the log", LOADED_LINE("writing-readable-code") + LOADED_LINE(skill));
      assert.deepEqual([result.code, result.stdout], [0, ""]);
    });
  }

  it("userPromptSubmit_stillCues_whenTheTranscriptOnlyMentionsTheSkillOrLoadsASimilarName", () => {
    const mention = JSON.stringify({ type: "user", message: { content: "what does /deepening-prompts do?" } }) + "\n";
    const result = submit("analyze the log", mention + LOADED_LINE("deepening-prompts-old"));
    assert.equal(injected(result)["additionalContext"], DELEGATION_CUE);
  });

  it("userPromptSubmit_staysSilent_onceTheSessionWasCued", () => {
    const earlierCue = JSON.stringify({ parentUuid: "p", type: "attachment", attachment: { type: "hook_additional_context", content: [DELEGATION_CUE] } }) + "\n";
    const result = submit("analyze the log", earlierCue + JSON.stringify({ type: "user", message: { content: "next" } }) + "\n");
    assert.deepEqual([result.code, result.stdout], [0, ""]);
    assert.deepEqual(sandbox.fires(), []);
  });

  it("userPromptSubmit_stillCues_whenEarlierAttachmentsHoldNoCue", () => {
    const attachment = JSON.stringify({ parentUuid: "p", type: "attachment", attachment: { type: "hook_additional_context", content: ["# keel principles"] } }) + "\n";
    assert.equal(injected(submit("analyze the log", attachment))["additionalContext"], DELEGATION_CUE);
  });

  it("userPromptSubmit_stillCues_whenAToolResultOnlyPrintsTheCueText", () => {
    const printed = JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", content: DELEGATION_CUE }] } }) + "\n";
    assert.equal(injected(submit("analyze the log", printed))["additionalContext"], DELEGATION_CUE);
  });

  it("userPromptSubmit_cues_whenTheTranscriptCannotBeRead", () => {
    mkdirSync(join(sandbox.root, "a-directory"));
    const payload = { ...basePayload("UserPromptSubmit", sandbox.root, join(sandbox.root, "a-directory"), false), prompt: "check it" };
    assert.equal(injected(sandbox.runHook(PRINCIPLES, { payload }))["additionalContext"], DELEGATION_CUE);
  });

  it("userPromptSubmit_passesSilently_whenThePromptFieldIsNotText", () => {
    const payload = { ...basePayload("UserPromptSubmit", sandbox.root, "", false), prompt: ["x"] };
    const result = sandbox.runHook(PRINCIPLES, { payload });
    assert.deepEqual([result.code, result.stdout], [0, ""]);
    assertFired(sandbox, "K4", "error", "principles");
  });
});
