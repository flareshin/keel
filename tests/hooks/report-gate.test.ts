import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import { join } from "node:path";
import {
  AGENT_ID, assertBulletIdsSeeded, assertFired, HookSandbox, KEEL_EVIDENCE_LINE, KEEL_HOME, preToolUse, REPORT_GATE, SESSION_ID, subagentStop,
} from "./helpers.ts";
import type { Fire, HookResult } from "./helpers.ts";
import { MAX_JSON_DEPTH } from "../../measure/lib/measurekit/json.ts";
import { loadScaledMs } from "../load.ts";
import { loggedSleeps, sleepLogEnv } from "../sleep-log.ts";
import {
  cliTimeoutSeconds, EVIDENCE_DEADLINE_SECONDS, evidenceMessage, hasEvidenceToken, REPORT_END, REPORT_START, withoutReportMarkers,
} from "../../hooks/report-gate/report-gate.ts";

const PASS_REPORT = "VERDICT: PASS\nNo findings. 3 files changed, 40 insertions(+).\n" + KEEL_EVIDENCE_LINE;
const FRAMED_PASS_REPORT = `<<<KEEL-REPORT\n${PASS_REPORT}\nKEEL-REPORT>>>`;
const UNPROVEN_REPORT = "Done. All good, VERDICT: PASS";
const PROVEN_REPORT = "Done.\nRan 12 tests in 0.4s\nOK";
const LATE_REPORT_MS = 400;
const REREAD_WINDOW_MS = 1500;
const CLI_RESPONSE = '{"evidence_id":"review-20261011T090000Z-1a2b3c4d","repo":"acme/app","paths":3}';

type ToolUse = readonly [string, unknown];

let sandbox: HookSandbox;
let scope: string;

beforeEach(() => {
  sandbox = new HookSandbox();
  sandbox.env["KEEL_CLI"] = sandbox.stub("keel", { stdout: CLI_RESPONSE });
  sandbox.putStubClaudeOnPath();
  scope = join(sandbox.root, "work", "app");
});

afterEach(() => {
  sandbox.close();
});

function handback(report: string, options: { toolUses?: ToolUse[]; brief?: string; inSubagent?: boolean; withTranscript?: boolean } = {}): HookResult {
  if (options.withTranscript ?? true) sandbox.agentTranscript(options.brief ?? `[SCOPE] ${scope}\nDo the task.`, options.toolUses ?? []);
  const payload = preToolUse("SubagentHandback", { message: report }, sandbox.root, sandbox.mainTranscript(), options.inSubagent ?? true);
  return sandbox.runHook(REPORT_GATE, { payload });
}

function stop(message: string | null, options: { toolUses?: ToolUse[]; stopHookActive?: boolean; agentTranscript?: string; agentType?: string | null } = {}): HookResult {
  const path = options.agentTranscript ?? sandbox.agentTranscript(`[SCOPE] ${scope}\nDo the task.`, options.toolUses ?? []);
  const payload = subagentStop(sandbox.root, sandbox.mainTranscript(), path, message, options.stopHookActive ?? false);
  if (options.agentType === null) delete payload["agent_type"];
  else if (options.agentType !== undefined) payload["agent_type"] = options.agentType;
  return sandbox.runHook(REPORT_GATE, { payload });
}

function logSleeps(): () => number[] {
  const path = join(sandbox.root, "sleeps.log");
  Object.assign(sandbox.env, sleepLogEnv(path));
  return () => loggedSleeps(path);
}

function contractMisses(): Fire[] {
  return sandbox.fires().filter((fire) => fire.outcome === "contract-miss");
}

function editIn(directory: string, name: string): ToolUse {
  return ["Edit", { file_path: join(directory, name) }];
}

function withFinalText(path: string, text: string): string {
  sandbox.write(path, readFileSync(path, "utf8") + JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } }) + "\n");
  return path;
}

function appendToolUse(path: string, [name, input]: ToolUse): void {
  sandbox.write(path, readFileSync(path, "utf8") + JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_2", name, input }] } }) + "\n");
}

describe("HandbackEvidenceTest", () => {
  it("handback_deniesWithK2_whenVerdictReportHasNoEvidenceToken", () => {
    const result = handback(UNPROVEN_REPORT);
    assert.equal(result.code, 2);
    assert.ok(result.stderr.includes("[K2]"), result.stderr);
    assert.ok(result.stderr.startsWith("[K2] report-gate: "), result.stderr);
    assertBulletIdsSeeded(result.stderr);
    assertFired(sandbox, "K2", "deny", "report-gate");
  });

  it("handback_logsTheVerdictThatRequiredEvidence_onTheK2Deny", () => {
    handback(UNPROVEN_REPORT);
    const [deny] = assertFired(sandbox, "K2", "deny", "report-gate");
    assert.equal(deny?.detail, 'no evidence token in a 29-char report; required by its verdict "VERDICT:"');
  });

  it("handback_logsTheWritesOrBriefThatRequiredEvidence_onTheK2Deny_whenTheReportHasNoVerdict", () => {
    handback("Looked into it, looks fine.", { brief: "[EVIDENCE] check the thing" });
    const [deny] = assertFired(sandbox, "K2", "deny", "report-gate");
    assert.equal(deny?.detail, "no evidence token in a 27-char report; required by its file writes or [EVIDENCE] brief");
  });

  it("handback_passesWithK2Pass_whenEvidenceTokenSpellsIWithDottedOrDotlessI", () => {
    for (const report of ["Done. VERDICT: PASS, 3 tests pass\u0131ng", "Done. VERDICT: PASS. NOT VER\u0130F\u0130ED", "Done. VERDICT: PASS, 4 f\u0131les changed"]) {
      assert.equal(handback(report).code, 0, report);
    }
    assert.deepEqual(sandbox.fires().filter((fire) => fire.outcome === "deny"), []);
  });

  it("handback_passes_whenSecondCallInSameTurnStillLacksEvidence", () => {
    handback(UNPROVEN_REPORT);
    assert.equal(handback(UNPROVEN_REPORT).code, 0);
  });

  it("handback_passesWithK2Pass_whenReportCitesTestRunnerSummary", () => {
    const result = handback(PROVEN_REPORT, { toolUses: [editIn(scope, "a.py")] });
    assert.equal(result.code, 0);
    assertFired(sandbox, "K2", "pass", "report-gate");
  });

  it("handback_passesWithK2Pass_whenTheCommentReviewerReturnsOnlyItsSummaryLine", () => {
    const summary = "files=59 comments=0 delete=0 must_kill=0 encode=0 keep=0";
    assert.equal(handback(summary, { brief: "[EVIDENCE] review the comments" }).code, 0);
    assertFired(sandbox, "K2", "pass", "report-gate");
  });

  it("hasEvidenceToken_acceptsTheSummaryFormatTheCommentReviewerIsGiven", () => {
    const template = /`(files=<n>[^`]*)`/.exec(readFileSync(join(KEEL_HOME, "agents", "comment-reviewer.md"), "utf8"))?.[1] ?? "";
    assert.equal(hasEvidenceToken(template.replaceAll("<n>", "3")), true, template);
  });

  for (const [label, report] of [
    ["coversNoFile", "files=0 comments=0 delete=0 must_kill=0 encode=0 keep=0"],
    ["isPartial", "files=59 comments=0"],
    ["isRelayedInAnotherReport", "Implemented the change, all tests pass.\nfiles=7 comments=0 delete=0 must_kill=0 encode=0 keep=0"],
  ] as const) {
    it(`handback_deniesWithK2_whenTheCommentSummary_${label}`, () => {
      assert.equal(handback(report, { brief: "[EVIDENCE] review the comments" }).code, 2);
    });
  }

  it("handback_passesSilently_whenNoContractApplies", () => {
    const result = handback("Here is the list of files you asked about.");
    assert.equal(result.code, 0);
    assert.deepEqual(sandbox.fires(), []);
  });

  it("handback_requiresEvidence_whenBriefCarriesEvidenceMarker", () => {
    assert.equal(handback("Looked into it, looks fine.", { brief: "[EVIDENCE] check the thing" }).code, 2);
  });

  it("handback_requiresEvidence_whenAgentRanWritingBash", () => {
    const result = handback("Updated the config.", { toolUses: [["Bash", { command: `echo x > ${scope}/c.txt` }]] });
    assert.equal(result.code, 2);
  });

  it("handback_logsContractMiss_whenNotInsideSubagent", () => {
    const result = handback(UNPROVEN_REPORT, { inSubagent: false });
    assert.equal(result.code, 0);
    const [miss, ...others] = contractMisses();
    assert.equal(others.length, 0);
    assert.equal(miss?.rule_id, "K2");
    assert.ok(miss?.detail?.includes("missing agent_id;"), miss?.detail);
    assert.ok(miss?.detail?.includes("cc_version=9.9.9"), miss?.detail);
  });

  it("handback_logsContractMiss_whenAgentTranscriptMissing", () => {
    const result = handback(PROVEN_REPORT, { withTranscript: false });
    assert.equal(result.code, 0);
    const misses = contractMisses();
    assert.equal(misses.length, 1);
    assert.ok(misses[0]?.detail?.includes("agent_transcript_path (derived)"), misses[0]?.detail);
  });

  it("handback_logsNoContractMiss_whenPayloadIsComplete", () => {
    handback(PROVEN_REPORT, { toolUses: [editIn(scope, "a.py")] });
    assert.deepEqual(contractMisses(), []);
  });

  it("evidenceMessage_containsNoEvidenceTokenButUnverified_soParrotingCannotPass", () => {
    assert.equal(hasEvidenceToken(evidenceMessage().replaceAll("UNVERIFIED:", "")), false);
  });
});

describe("TurnStateFileTest", () => {
  it("stop_passesAndWarns_whenStateFileIsCutShort", () => {
    const state = join(sandbox.data, "state", "keel", "report-gate", `${SESSION_ID}-${AGENT_ID}.json`);
    sandbox.write(state, '{"paths": [], "ev": fal');
    const result = stop("Changed it.", { toolUses: [editIn(scope, "a.py")] });
    assert.equal(result.code, 0);
    assert.equal(result.stdout, "");
    const [fire] = assertFired(sandbox, "K2", "warn", "report-gate");
    assert.equal(fire?.detail, "turn state unreadable; judged as handed back");
  });

  it("stop_logsNoWarning_whenStateFileSaysTheReportWasHandedBack", () => {
    const state = join(sandbox.data, "state", "keel", "report-gate", `${SESSION_ID}-${AGENT_ID}.json`);
    sandbox.write(state, '{"paths": [], "ev": false, "hb": true}');
    assert.equal(stop("Changed it.", { toolUses: [editIn(scope, "a.py")] }).code, 0);
    assert.deepEqual(sandbox.fires().filter((fire) => fire.outcome === "warn"), []);
  });

  it("handback_logsNoError_whenStateFileHoldsADictForPaths", () => {
    const state = join(sandbox.data, "state", "keel", "report-gate", `${SESSION_ID}-${AGENT_ID}.json`);
    sandbox.write(state, '{"paths": {"/old/a.py": 1, "/old/b.py": 2}, "ev": false, "hb": false}');
    assert.equal(handback(PROVEN_REPORT, { toolUses: [editIn(scope, "a.py")] }).code, 0);
    assert.deepEqual(sandbox.fires().filter((fire) => fire.outcome === "error"), []);
  });

  it("handback_flagsAnOutsideEditOnce_whenStateFilePathsIsADictKeyedByThePath", () => {
    const state = join(sandbox.data, "state", "keel", "report-gate", `${SESSION_ID}-${AGENT_ID}.json`);
    const outside = join(sandbox.root, "elsewhere", "b.py");
    sandbox.write(state, `{"paths": ${JSON.stringify({ [outside]: 1 })}, "ev": false, "hb": false}`);
    assert.equal(handback(PROVEN_REPORT, { toolUses: [["Write", { file_path: outside, content: "x" }]] }).code, 0);
  });

  it("handback_flagsAnOutsideEditAgain_whenStateFilePathsIsNeitherAListNorADict", () => {
    const state = join(sandbox.data, "state", "keel", "report-gate", `${SESSION_ID}-${AGENT_ID}.json`);
    const outside = join(sandbox.root, "elsewhere", "b.py");
    for (const paths of [JSON.stringify(outside), "5", "true"]) {
      sandbox.write(state, `{"paths": ${paths}, "ev": false, "hb": false}`);
      const result = handback(PROVEN_REPORT, { toolUses: [["Write", { file_path: outside, content: "x" }]] });
      assert.equal(result.code, 2, paths);
      assert.ok(result.stderr.includes("[K5]"), result.stderr);
    }
  });
});

describe("HandbackScopeTest", () => {
  it("handback_deniesWithK5_whenEditOutsideScope", () => {
    const outside = join(sandbox.root, "elsewhere", "b.py");
    const result = handback(PROVEN_REPORT, { toolUses: [["Write", { file_path: outside, content: "x" }]] });
    assert.equal(result.code, 2);
    assert.ok(result.stderr.includes("[K5]"), result.stderr);
    assert.ok(result.stderr.includes(outside), result.stderr);
    assertFired(sandbox, "K5", "deny", "report-gate");
  });

  it("handback_passes_whenEditInsideScope", () => {
    assert.equal(handback(PROVEN_REPORT, { toolUses: [editIn(join(scope, "sub"), "a.py")] }).code, 0);
  });

  it("handback_passes_whenEditInScratchDir", () => {
    assert.equal(handback(PROVEN_REPORT, { toolUses: [["Write", { file_path: "/tmp/scratch.txt" }]] }).code, 0);
  });

  it("handback_flagsPathOnce_whenSameViolationSeenAgain", () => {
    const uses: ToolUse[] = [["Write", { file_path: join(sandbox.root, "elsewhere", "b.py") }]];
    handback(PROVEN_REPORT, { toolUses: uses });
    assert.equal(handback(PROVEN_REPORT, { toolUses: uses }).code, 0);
  });

  it("handback_truncatesPathList_whenManyEditsAreOutsideScope", () => {
    const uses: ToolUse[] = Array.from({ length: 500 }, (_, index): ToolUse => [
      "Write", { file_path: join(sandbox.root, "elsewhere", `f${String(index).padStart(3, "0")}.py`) },
    ]);
    const result = handback(PROVEN_REPORT, { toolUses: uses });
    assert.equal(result.code, 2);
    assert.ok(Array.from(result.stderr).length <= 2000 + 1, String(Array.from(result.stderr).length));
    assert.ok(result.stderr.includes("…and 490 more"), result.stderr);
  });
});

function keelRequests(): any[] {
  return sandbox.stubCalls("keel").map((call) => JSON.parse(call.stdin));
}

describe("HandbackReviewEvidenceTest", () => {
  it("handback_pipesEvidenceToCli_whenFirstLineIsVerdictPass", () => {
    const result = handback(PASS_REPORT);
    assert.equal(result.code, 0);
    const calls = sandbox.stubCalls("keel");
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]?.argv, ["evidence", "write-review"]);
    const request = JSON.parse(calls[0]?.stdin ?? "");
    assert.equal(request.verdict, "PASS");
    assert.equal(request.keel_evidence.review_base, "a".repeat(40));
    const source = request.source;
    assert.deepEqual([source.session_id, source.agent_id, source.via], [SESSION_ID, AGENT_ID, "SubagentHandback"]);
    assert.ok(source.agent_transcript_path.endsWith(`/subagents/workflows/wf-1/agent-${AGENT_ID}.jsonl`), source.agent_transcript_path);
    assert.equal(source.transcript_path, sandbox.mainTranscript());
    assertFired(sandbox, "K1", "record", "report-gate");
  });

  it("handback_warnsK1AndSendsNothing_whenEvidenceLineHoldsANonFiniteNumber", () => {
    for (const literal of ["NaN", "Infinity", "-Infinity"]) {
      sandbox.close();
      sandbox = new HookSandbox();
      sandbox.env["KEEL_CLI"] = sandbox.stub("keel", { stdout: CLI_RESPONSE });
      sandbox.putStubClaudeOnPath();
      assert.equal(handback(PASS_REPORT.replace('"v":1,', `"v":1,"x":${literal},`)).code, 0);
      assert.deepEqual(sandbox.stubCalls("keel"), [], literal);
      assertFired(sandbox, "K1", "warn", "report-gate");
    }
  });

  it("handback_warnsK1AndSendsNothing_whenEvidenceLineHoldsANumberPastTheDoubleRange", () => {
    for (const number of ["1e400", "-1e400", "1".repeat(4301)]) {
      sandbox.close();
      sandbox = new HookSandbox();
      sandbox.env["KEEL_CLI"] = sandbox.stub("keel", { stdout: CLI_RESPONSE });
      sandbox.putStubClaudeOnPath();
      assert.equal(handback(PASS_REPORT.replace('"v":1,', `"v":1,"x":[${number}],`)).code, 0);
      assert.deepEqual(sandbox.stubCalls("keel"), [], number.slice(0, 8));
      assert.ok(sandbox.fires().some((fire) => fire.rule_id === "K1" && fire.outcome === "warn" && fire.detail === "KEEL-EVIDENCE line is not JSON"), number.slice(0, 8));
    }
  });

  it("handback_recordsTheEvidenceIdOfTheWriteReviewAnswer_whenItIsText", () => {
    sandbox.env["KEEL_CLI"] = sandbox.stub("keel-answer", { stdout: CLI_RESPONSE });
    assert.equal(handback(PASS_REPORT).code, 0);
    assert.equal(sandbox.fires().find((fire) => fire.outcome === "record")?.detail, "review evidence review-20261011T090000Z-1a2b3c4d");
  });

  for (const [label, answer] of [
    ["has no evidence_id", '{"repo": "acme/app"}'], ["has a numeric evidence_id", '{"evidence_id": 5}'], ["has a null evidence_id", '{"evidence_id": null}'],
    ["has a list evidence_id", '{"evidence_id": ["x"]}'], ["is a list", "[1]"], ["is not JSON", "ok"],
  ] as const) {
    it(`handback_recordsUnparsedStdout_whenTheWriteReviewAnswer_${label.replaceAll(" ", "_")}`, () => {
      sandbox.env["KEEL_CLI"] = sandbox.stub("keel-answer", { stdout: answer });
      assert.equal(handback(PASS_REPORT).code, 0);
      assert.equal(sandbox.fires().find((fire) => fire.outcome === "record")?.detail, "review evidence (unparsed stdout)");
    });
  }

  it("handback_warnsK1_whenTheWriteReviewAnswerNamesAFindingsError", () => {
    const answer = '{"evidence_id":"review-20261011T090000Z-1a2b3c4d","repo":"acme/app","paths":3,"findings_error":"Error: EACCES"}';
    sandbox.env["KEEL_CLI"] = sandbox.stub("keel-answer", { stdout: answer });
    assert.equal(handback(PASS_REPORT.replace("VERDICT: PASS", "VERDICT: NEEDS_FIXES")).code, 0);
    const fires = sandbox.fires().map((fire) => [fire.outcome, fire.detail]);
    assert.deepEqual(fires.filter(([outcome]) => outcome === "warn"), [["warn", "findings log not written: Error: EACCES"]]);
    assert.ok(fires.some(([outcome, detail]) => outcome === "record" && detail === "review evidence review-20261011T090000Z-1a2b3c4d"));
  });

  it("handback_warnsK1_whenTheWriteReviewAnswerNamesAScoreError", () => {
    const answer = '{"evidence_id":"review-20261011T090000Z-1a2b3c4d","repo":"acme/app","paths":3,"score_error":"Error: ENOTDIR"}';
    sandbox.env["KEEL_CLI"] = sandbox.stub("keel-answer", { stdout: answer });
    assert.equal(handback(PASS_REPORT).code, 0);
    const fires = sandbox.fires().map((fire) => [fire.outcome, fire.detail]);
    assert.deepEqual(fires.filter(([outcome]) => outcome === "warn"), [["warn", "score log not written: Error: ENOTDIR"]]);
    assert.ok(fires.some(([outcome, detail]) => outcome === "record" && detail === "review evidence review-20261011T090000Z-1a2b3c4d"));
  });

  it("handback_firesNoWarn_whenTheWriteReviewAnswerLogsFindings", () => {
    const answer = '{"evidence_id":"review-20261011T090000Z-1a2b3c4d","repo":"acme/app","paths":3,"findings":2}';
    sandbox.env["KEEL_CLI"] = sandbox.stub("keel-answer", { stdout: answer });
    assert.equal(handback(PASS_REPORT.replace("VERDICT: PASS", "VERDICT: NEEDS_FIXES")).code, 0);
    assert.deepEqual(sandbox.fires().filter((fire) => fire.outcome === "warn"), []);
  });

  it("handback_sendsNeedsFixes_whenFirstLineIsVerdictNeedsFixes", () => {
    handback(PASS_REPORT.replace("VERDICT: PASS", "VERDICT: NEEDS_FIXES"));
    assert.equal(keelRequests()[0].verdict, "NEEDS_FIXES");
  });

  it("handback_sendsOneRequestPerRepo_whenSeveralEvidenceLines", () => {
    handback(PASS_REPORT + "\n" + KEEL_EVIDENCE_LINE.replace("/work/app", "/work/lib"));
    assert.equal(sandbox.stubCalls("keel").length, 2);
  });

  it("handback_sendsTheReportWithEachRequest_withoutTheMarkerLines", () => {
    const report = PASS_REPORT.replace("VERDICT: PASS", "VERDICT: NEEDS_FIXES") + "\n" + KEEL_EVIDENCE_LINE.replace("/work/app", "/work/lib");
    handback(`<<<KEEL-REPORT\n${report}\nKEEL-REPORT>>>`);
    assert.deepEqual(keelRequests().map((request) => request.report), [report, report]);
  });

  it("handback_writesNothing_whenVerdictIsNotFirstLine", () => {
    handback("Summary first.\n" + PASS_REPORT);
    assert.deepEqual(sandbox.stubCalls("keel"), []);
  });

  it("handback_pipesEvidenceToCli_whenReporterEchoesTheMarkerLines", () => {
    const result = handback(FRAMED_PASS_REPORT);
    assert.equal(result.code, 0);
    const calls = sandbox.stubCalls("keel");
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]?.argv, ["evidence", "write-review"]);
    const request = JSON.parse(calls[0]?.stdin ?? "");
    assert.equal(request.verdict, "PASS");
    assert.equal(request.keel_evidence.review_base, "a".repeat(40));
    assertFired(sandbox, "K1", "record", "report-gate");
  });

  it("handback_pipesEvidenceToCli_whenReporterEchoesOnlyTheOpeningMarker", () => {
    handback("<<<KEEL-REPORT\n" + PASS_REPORT);
    assert.equal(keelRequests().length, 1);
    assert.equal(keelRequests()[0].verdict, "PASS");
  });

  it("handback_pipesEvidenceToCli_whenReporterStartsWithABlankLine", () => {
    handback("\n" + FRAMED_PASS_REPORT);
    assert.equal(keelRequests().length, 1);
    assert.equal(keelRequests()[0].verdict, "PASS");
  });

  it("handback_pipesEvidenceToCli_whenReporterIndentsTheOpeningMarker", () => {
    handback("  " + FRAMED_PASS_REPORT);
    assert.equal(keelRequests().length, 1);
    assert.equal(keelRequests()[0].verdict, "PASS");
  });

  it("handback_writesNothing_whenPreambleComesBeforeTheMarkerLines", () => {
    handback("Here is the report:\n" + FRAMED_PASS_REPORT);
    assert.deepEqual(sandbox.stubCalls("keel"), []);
  });

  it("handback_warnsK1_whenCliRefuses", () => {
    sandbox.env["KEEL_CLI"] = sandbox.stub("keel-refusing", { exitCode: 3 });
    const result = handback(PASS_REPORT);
    assert.equal(result.code, 0);
    assertFired(sandbox, "K1", "warn", "report-gate");
  });

  it("handback_warnsK1_whenEvidenceLineIsNotJson", () => {
    handback("VERDICT: PASS\n3 files changed\nKEEL-EVIDENCE: {not json}");
    assert.deepEqual(sandbox.stubCalls("keel"), []);
    assertFired(sandbox, "K1", "warn", "report-gate");
  });

  it("handback_warnsK1_whenAgentTranscriptMissing", () => {
    handback(PASS_REPORT, { withTranscript: false });
    assert.deepEqual(sandbox.stubCalls("keel"), []);
    assertFired(sandbox, "K1", "warn", "report-gate");
  });

  it("handback_refusesEvidence_whenReviewerUsedAnEditTool", () => {
    const result = handback(PASS_REPORT, { toolUses: [editIn(scope, "a.py")] });
    assert.equal(result.code, 0);
    assert.deepEqual(sandbox.stubCalls("keel"), []);
    const warns = assertFired(sandbox, "K1", "warn", "report-gate");
    assert.ok(warns[0]?.detail?.startsWith("reviewer-mutated"), JSON.stringify(warns));
  });

  it("handback_refusesEvidence_whenReviewerRanSedInPlaceOutsideScratch", () => {
    handback(PASS_REPORT, { toolUses: [["Bash", { command: `sed -i '' s/a/b/ ${scope}/a.py` }]] });
    assert.deepEqual(sandbox.stubCalls("keel"), []);
    assertFired(sandbox, "K1", "warn", "report-gate");
  });

  it("handback_writesEvidence_whenReviewerOnlyReadAndWroteUnderTmp", () => {
    const uses: ToolUse[] = [
      ["Bash", { command: "git diff --stat > /tmp/review-notes.txt" }],
      ["Bash", { command: `keel snapshot ${scope}` }],
      ["Read", { file_path: join(scope, "a.py") }],
    ];
    handback(PASS_REPORT, { toolUses: uses });
    assert.equal(sandbox.stubCalls("keel").length, 1);
  });

  it("handback_writesEvidence_whenReviewerReadKeelFilesThroughKeelHome", () => {
    const uses: ToolUse[] = [
      ["Bash", { command: `node "$(keel home)"/skills/writing-readable-code/scripts/rule-checks.ts --repo ${scope} --base main --head HEAD` }],
      ["Bash", { command: `jq -c '{lenses, guardrails}' "$(keel home)"/workflows/review-lenses.json` }],
    ];
    handback(PASS_REPORT, { toolUses: uses });
    assert.equal(sandbox.stubCalls("keel").length, 1);
  });
});

describe("ReportMarkersTest", () => {
  it("reportMarkers_matchLensReviewWorkflow_soBothSidesStripTheSameLines", () => {
    const source = readFileSync(join(KEEL_HOME, "workflows", "lens-review.js"), "utf8");
    assert.ok(source.includes(`const REPORT_START = '${REPORT_START}'`));
    assert.ok(source.includes(`const REPORT_END = '${REPORT_END}'`));
  });

  it("withoutReportMarkers_dropsTheClosingMarker_whenReporterEchoesOnlyThatLine", () => {
    assert.equal(withoutReportMarkers(PASS_REPORT + "\nKEEL-REPORT>>>"), PASS_REPORT);
  });

  it("withoutReportMarkers_dropsTheClosingMarker_whenReporterIndentsIt", () => {
    assert.equal(withoutReportMarkers(PASS_REPORT + "\n  KEEL-REPORT>>>"), PASS_REPORT);
  });

  it("withoutReportMarkers_dropsBothMarkers_whenReporterUsesCrlfAndIndentsTheClosingMarker", () => {
    const report = withoutReportMarkers("<<<KEEL-REPORT\r\n" + PASS_REPORT.replaceAll("\n", "\r\n") + "\r\n  KEEL-REPORT>>>");
    assert.equal(report, PASS_REPORT);
  });
});

describe("SubagentStopTest", () => {
  it("stop_blocksWithK2_whenMutatingAgentReportsWithoutEvidence", () => {
    const result = stop("Changed it.", { toolUses: [editIn(scope, "a.py")] });
    assert.equal(result.code, 0);
    assert.equal(result.json().decision, "block");
    assert.ok(result.json().reason.includes("[K2]"));
    assert.ok(result.json().reason.startsWith("[K2] report-gate: "));
  });

  it("stop_passes_whenStopHookActive", () => {
    const result = stop("Changed it.", { toolUses: [editIn(scope, "a.py")], stopHookActive: true });
    assert.equal(result.stdout, "");
  });

  it("stop_blocksWithK5_whenEditOutsideScope", () => {
    const result = stop(PROVEN_REPORT, { toolUses: [["Edit", { file_path: "/elsewhere/x.py" }]] });
    assert.ok(result.json().reason.includes("[K5]"));
  });

  it("stop_writesEvidenceViaStop_whenNoHandbackThisTurn", () => {
    stop(PASS_REPORT);
    assert.equal(keelRequests()[0].source.via, "SubagentStop");
  });

  it("stop_sendsTheReportWithTheRequest_withoutTheMarkerLines", () => {
    stop(FRAMED_PASS_REPORT);
    assert.equal(keelRequests()[0].report, PASS_REPORT);
  });

  it("stop_writesEvidence_whenReporterEchoesTheMarkerLines", () => {
    stop(FRAMED_PASS_REPORT);
    const request = keelRequests()[0];
    assert.deepEqual([request.verdict, request.source.via], ["PASS", "SubagentStop"]);
    assertFired(sandbox, "K1", "record", "report-gate");
  });

  it("stop_writesEvidenceWithTheReporterType_whenTheLensReviewReporterStops", () => {
    const result = stop(FRAMED_PASS_REPORT, { agentType: "keel-reporter" });
    assert.equal(result.code, 0);
    const requests = keelRequests();
    assert.equal(requests.length, 1);
    assert.deepEqual([requests[0].source.agent_type, requests[0].source.via], ["keel-reporter", "SubagentStop"]);
    assertFired(sandbox, "K1", "record", "report-gate");
  });

  it("stop_refusesEvidence_whenReviewerEdited", () => {
    stop(PASS_REPORT, { toolUses: [["Write", { file_path: join(scope, "a.py"), content: "x" }]] });
    assert.deepEqual(sandbox.stubCalls("keel"), []);
    assertFired(sandbox, "K1", "warn", "report-gate");
  });

  it("stop_skipsJudgingAndWriting_whenReportWasHandedBackThisTurn", () => {
    handback(PASS_REPORT);
    const result = stop("Wrap-up: report delivered.", { toolUses: [editIn(scope, "a.py")] });
    assert.equal(result.stdout, "");
    assert.equal(sandbox.stubCalls("keel").length, 1);
  });

  it("stop_judgesAgain_whenNextTurnHasNoHandback", () => {
    handback(PASS_REPORT);
    stop("wrap-up");
    const result = stop("Changed it.", { toolUses: [editIn(scope, "a.py")] });
    assert.equal(result.json().decision, "block");
  });

  it("stop_passes_whenAgentEndedWithStructuredOutput", () => {
    const result = stop("ok", { toolUses: [editIn(scope, "a.py"), ["StructuredOutput", { x: 1 }]] });
    assert.equal(result.stdout, "");
  });

  it("stop_warnsK2AndLogsContractMiss_whenMutatingAgentLeftNoFinalText", () => {
    const result = stop(null, { toolUses: [editIn(scope, "a.py")] });
    assert.equal(result.stdout, "");
    assertFired(sandbox, "K2", "warn", "report-gate");
    const misses = contractMisses();
    assert.equal(misses.length, 1);
    assert.ok(misses[0]?.detail?.includes("missing last_assistant_message;"), misses[0]?.detail);
  });

  it("stop_logsNoContractMiss_whenPayloadIsComplete", () => {
    stop(PROVEN_REPORT);
    assert.deepEqual(contractMisses(), []);
  });

  it("stop_blocksWithK2_whenPayloadLacksLastAssistantMessageAndTranscriptEndsWithAnUnprovenReport", () => {
    const path = withFinalText(sandbox.agentTranscript(`[SCOPE] ${scope}\nDo the task.`, [editIn(scope, "a.py")]), "Changed it.");
    const result = stop(null, { agentTranscript: path });
    assert.equal(result.json().decision, "block");
    assert.ok(result.json().reason.startsWith("[K2] report-gate: "), result.json().reason);
    assert.deepEqual(contractMisses(), []);
  });

  it("stop_blocksWithK2_whenPayloadLastAssistantMessageIsEmptyAndTranscriptEndsWithAnUnprovenReport", () => {
    const path = withFinalText(sandbox.agentTranscript(`[SCOPE] ${scope}\nDo the task.`, [editIn(scope, "a.py")]), "Changed it.");
    const result = stop("", { agentTranscript: path });
    assert.equal(result.json().decision, "block");
    assert.ok(result.json().reason.startsWith("[K2] report-gate: "), result.json().reason);
    assert.deepEqual(contractMisses(), []);
  });

  it("stop_logsTheContractMiss_whenTheOnlyTextAfterTheLastToolUseIsWhitespace", () => {
    const path = withFinalText(sandbox.agentTranscript(`[SCOPE] ${scope}\nDo the task.`, [editIn(scope, "a.py")]), " \n\t");
    assert.equal(stop(null, { agentTranscript: path }).stdout, "");
    assert.deepEqual(sandbox.stubCalls("keel"), []);
    assert.equal(contractMisses().length, 1);
  });

  it("stop_keepsTheFinalText_whenALaterAssistantEntryHasNoReadableContent", () => {
    const path = withFinalText(sandbox.agentTranscript(`[SCOPE] ${scope}\nDo the task.`, [editIn(scope, "a.py")]), "Changed it.");
    sandbox.write(path, readFileSync(path, "utf8") + JSON.stringify({ type: "assistant", message: { role: "assistant" } }) + "\n");
    const result = stop(null, { agentTranscript: path });
    assert.equal(result.json().decision, "block");
    assert.deepEqual(contractMisses(), []);
  });

  it("stop_writesEvidenceFromTheTranscriptsFinalText_whenPayloadLacksLastAssistantMessage", () => {
    const path = withFinalText(sandbox.agentTranscript(`[SCOPE] ${scope}\nDo the task.`), FRAMED_PASS_REPORT);
    assert.equal(stop(null, { agentTranscript: path }).code, 0);
    const requests = keelRequests();
    assert.equal(requests.length, 1);
    assert.deepEqual([requests[0].verdict, requests[0].source.via], ["PASS", "SubagentStop"]);
    assert.deepEqual(contractMisses(), []);
  });

  it("stop_joinsEveryTextEntryAfterTheLastToolUse_whenPayloadLacksLastAssistantMessage", () => {
    const split = FRAMED_PASS_REPORT.indexOf("No findings");
    const path = withFinalText(withFinalText(sandbox.agentTranscript(`[SCOPE] ${scope}\nDo the task.`), FRAMED_PASS_REPORT.slice(0, split - 1)), FRAMED_PASS_REPORT.slice(split));
    assert.equal(stop(null, { agentTranscript: path }).code, 0);
    const requests = keelRequests();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].verdict, "PASS");
  });

  it("stop_ignoresTextBeforeTheLastToolUse_whenPayloadLacksLastAssistantMessage", () => {
    const path = withFinalText(sandbox.agentTranscript(`[SCOPE] ${scope}\nDo the task.`), PASS_REPORT);
    appendToolUse(path, editIn(scope, "a.py"));
    const result = stop(null, { agentTranscript: path });
    assert.equal(result.stdout, "");
    assert.deepEqual(sandbox.stubCalls("keel"), []);
    assertFired(sandbox, "K2", "warn", "report-gate");
    assert.equal(contractMisses().length, 1);
  });

  it("stop_logsNoContractMiss_whenPayloadLacksLastAssistantMessageAfterAHandback", () => {
    handback(PASS_REPORT);
    assert.equal(stop(null).stdout, "");
    assert.deepEqual(contractMisses(), []);
  });

  it("stop_logsNoWarnOrContractMiss_whenPayloadLacksLastAssistantMessageAndAgentUsedStructuredOutput", () => {
    const result = stop(null, { toolUses: [editIn(scope, "a.py"), ["StructuredOutput", { x: 1 }]] });
    assert.equal(result.stdout, "");
    assert.deepEqual(sandbox.fires().filter((fire) => fire.outcome === "warn"), []);
    assert.deepEqual(contractMisses(), []);
  });

  it("stop_logsNoContractMiss_whenTheStructuredOutputReachesTheTranscriptAfterTheHookStarts", async () => {
    const path = sandbox.agentTranscript(`[SCOPE] ${scope}\nDo the task.`, [editIn(scope, "a.py")]);
    const payload = subagentStop(sandbox.root, sandbox.mainTranscript(), path, null, false);
    payload["agent_type"] = "keel:auditor";
    const started = Date.now();
    const hook = spawn(process.execPath, [join(KEEL_HOME, REPORT_GATE)], { env: sandbox.env, cwd: sandbox.root });
    const exited = new Promise<number | null>((resolve) => hook.on("close", resolve));
    hook.stdin.end(JSON.stringify(payload));
    await new Promise((resolve) => setTimeout(resolve, LATE_REPORT_MS));
    appendToolUse(path, ["StructuredOutput", { x: 1 }]);
    assert.equal(await exited, 0);
    assert.ok(Date.now() - started < loadScaledMs(REREAD_WINDOW_MS), `took ${Date.now() - started} ms`);
    assert.deepEqual(contractMisses(), []);
  });

  it("stop_waitsForALateReport_whenNeitherThePayloadNorTheTurnStateCarriesOne", () => {
    const sleeps = logSleeps();
    stop(null, { toolUses: [editIn(scope, "a.py")] });
    assert.ok(sleeps().length > 0, "the hook never slept, so the sleep log cannot show a wait");
  });

  it("stop_returnsWithoutWaitingForALateReport_whenThePayloadCarriesTheMessage", () => {
    const sleeps = logSleeps();
    const result = stop("Changed it.", { toolUses: [editIn(scope, "a.py")] });
    assert.equal(result.json().decision, "block");
    assert.deepEqual(sleeps(), []);
  });

  it("stop_returnsWithoutWaitingForALateReport_whenTheTurnStateRecordsAHandback", () => {
    handback(PASS_REPORT);
    const sleeps = logSleeps();
    const result = stop(null, { toolUses: [editIn(scope, "a.py")] });
    assert.equal(result.code, 0);
    assert.deepEqual(sleeps(), []);
    assert.deepEqual(contractMisses(), []);
  });

  it("stop_logsNoWarnOrContractMiss_whenTheTranscriptEndsWithAHandbackTheTurnStateDoesNotRecord", () => {
    const result = stop(null, { toolUses: [editIn(scope, "a.py"), ["SubagentHandback", { message: PROVEN_REPORT }]] });
    assert.equal(result.stdout, "");
    assert.deepEqual(sandbox.fires().filter((fire) => fire.outcome === "warn"), []);
    assert.deepEqual(contractMisses(), []);
  });

  it("stop_judgesThePayloadMessage_whenTheTranscriptEndsWithAHandbackTheTurnStateDoesNotRecord", () => {
    const result = stop("Changed it.", { toolUses: [editIn(scope, "a.py"), ["SubagentHandback", { message: PROVEN_REPORT }]] });
    assert.equal(result.json().decision, "block");
  });

  it("stop_judgesTheFinalText_whenTheAgentWroteItAfterAHandback", () => {
    const path = sandbox.agentTranscript(`[SCOPE] ${scope}\nDo the task.`, [editIn(scope, "a.py"), ["SubagentHandback", { message: PROVEN_REPORT }]]);
    const result = stop(null, { agentTranscript: withFinalText(path, "Changed it.") });
    assert.equal(result.json().decision, "block");
  });

  it("stop_namesTheAgentAndItsLastToolInTheContractMiss_whenNoReportIsFound", () => {
    stop(null, { toolUses: [editIn(scope, "a.py")] });
    const detail = contractMisses()[0]?.detail ?? "";
    assert.ok(detail.includes(`agent_id=${AGENT_ID}`), detail);
    assert.ok(detail.includes("last_tool=Edit"), detail);
  });

  it("stop_namesTheAgentTypeAheadOfTheKeysInTheContractMiss_whenTheTranscriptWasNeverWritten", () => {
    stop(null, { agentTranscript: join(sandbox.root, "missing.jsonl"), agentType: "session-recap" });
    const detail = contractMisses()[0]?.detail ?? "";
    assert.match(detail, /; agent_type=session-recap; last_tool=no transcript; keys=/);
  });

  it("stop_marksTheAgentTypeAbsentInTheContractMiss_whenThePayloadCarriesNone", () => {
    stop(null, { toolUses: [editIn(scope, "a.py")], agentType: null });
    const detail = contractMisses()[0]?.detail ?? "";
    assert.match(detail, /; agent_type=-; last_tool=Edit; keys=/);
  });

  it("stop_warnsInsteadOfAContractMiss_whenAnUnnamedAgentStopsWithNoTranscriptAndNoMessage", () => {
    for (const agentType of [null, ""]) {
      sandbox.close();
      sandbox = new HookSandbox();
      const result = stop(null, { agentTranscript: join(sandbox.root, "missing.jsonl"), agentType });
      assert.equal(result.stdout, "", String(agentType));
      assert.deepEqual(contractMisses(), [], String(agentType));
      const warns = assertFired(sandbox, "K2", "warn", "report-gate");
      assert.deepEqual(warns.map((fire) => fire.detail), [`unnamed agent stopped with no transcript and no message; agent_id=${AGENT_ID}`], String(agentType));
    }
  });

  it("stop_logsAContractMiss_whenAnUnnamedAgentWithNoTranscriptAlsoLacksItsAgentId", () => {
    const path = join(sandbox.root, "missing.jsonl");
    const payload = subagentStop(sandbox.root, sandbox.mainTranscript(), path, null, false);
    delete payload["agent_type"];
    delete payload["agent_id"];
    sandbox.runHook(REPORT_GATE, { payload });
    assert.match(contractMisses()[0]?.detail ?? "", /^contract-miss: cc_version=9\.9\.9; missing agent_id,last_assistant_message; /);
  });

  it("stop_prefersThePayloadMessage_whenBothThePayloadAndTheTranscriptCarryFinalText", () => {
    const path = withFinalText(sandbox.agentTranscript(`[SCOPE] ${scope}\nDo the task.`, [editIn(scope, "a.py")]), PROVEN_REPORT);
    const result = stop("Changed it.", { agentTranscript: path });
    assert.equal(result.json().decision, "block");
  });

  it("stop_passes_whenAgentTranscriptNeverWritten", () => {
    const result = stop("Changed it.", { agentTranscript: join(sandbox.root, "missing.jsonl") });
    assert.equal(result.stdout, "");
    assert.deepEqual(sandbox.fires(), []);
  });

  it("stop_warnsK1_whenTranscriptNeverWrittenAndReportIsAReview", () => {
    const result = stop(PASS_REPORT, { agentTranscript: join(sandbox.root, "missing.jsonl") });
    assert.equal(result.stdout, "");
    assert.deepEqual(sandbox.stubCalls("keel"), []);
    assertFired(sandbox, "K1", "warn", "report-gate");
  });

  it("stop_refusesWithK2_whenATranscriptLineHoldsANonFiniteNumber", () => {
    for (const literal of ["NaN", "Infinity", "-Infinity"]) {
      sandbox.close();
      sandbox = new HookSandbox();
      const path = sandbox.agentTranscript(`[SCOPE] ${scope}\nDo the task.`);
      const edit = { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "Edit", input: { file_path: "/elsewhere/b.py" } }] }, x: 0 };
      sandbox.write(path, readFileSync(path, "utf8") + JSON.stringify(edit).replace(/"x":0/, `"x":${literal}`) + "\n");
      const result = stop("Changed it.", { agentTranscript: path });
      assert.match(result.stdout, /"decision": "block"/, literal);
      assert.match(result.stdout, /could not check this report; refusing it/, literal);
      assert.ok(sandbox.fires().some((fire) => fire.rule_id === "K2" && fire.outcome === "error" && String(fire.detail).startsWith("NonFiniteJsonNumber:")), literal);
    }
  });

  it("stop_passesAndLogsError_whenTranscriptUnreadable", () => {
    const unreadable = join(sandbox.root, "a-directory");
    mkdirSync(unreadable);
    const result = stop("Changed it.", { agentTranscript: unreadable });
    assert.equal(result.code, 0);
    const [fire] = assertFired(sandbox, "K2", "error", "report-gate");
    assert.match(fire?.detail ?? "", /^Error: EISDIR: illegal operation on a directory, read$/);
  });

  it("reportGate_passesAndLogsError_whenPayloadIsNotJson", () => {
    assert.equal(sandbox.runHook(REPORT_GATE, { raw: "not json" }).code, 0);
    assertFired(sandbox, "K2", "error", "report-gate");
  });

  it("reportGate_passesAndLogsError_whenPayloadIsEmpty", () => {
    assert.equal(sandbox.runHook(REPORT_GATE, { raw: "" }).code, 0);
    assertFired(sandbox, "K2", "error", "report-gate");
  });

  it("handback_denied_whenPayloadNestsPastTheJsonDepthLimit", () => {
    const result = sandbox.runHook(REPORT_GATE, { raw: tooDeep('"hook_event_name": "PreToolUse", "tool_name": "SubagentHandback"') });
    assert.equal(result.code, 2);
    assert.match(result.stderr, /could not check this report; refusing it/);
    assertFired(sandbox, "K2", "error", "report-gate");
  });

  it("stop_blocked_whenPayloadNestsPastTheJsonDepthLimit", () => {
    const result = sandbox.runHook(REPORT_GATE, { raw: tooDeep('"hook_event_name": "SubagentStop"') });
    assert.equal(result.code, 0);
    assert.match(result.stdout, /"decision": "block"/);
    assertFired(sandbox, "K2", "error", "report-gate");
  });

  it("stop_passes_whenPayloadNestsPastTheJsonDepthLimitOnARetry", () => {
    const result = sandbox.runHook(REPORT_GATE, { raw: tooDeep('"hook_event_name": "SubagentStop", "stop_hook_active": true') });
    assert.deepEqual([result.code, result.stdout], [0, ""]);
    assertFired(sandbox, "K2", "error", "report-gate");
  });

  it("reportGate_passesAndLogsError_whenAnOverDeepPayloadSpellsNeitherAHandbackNorAStop", () => {
    const result = sandbox.runHook(REPORT_GATE, { raw: tooDeep('"hook_event_name": "PreToolUse", "tool_name": "Bash"') });
    assert.deepEqual([result.code, result.stdout], [0, ""]);
    assertFired(sandbox, "K2", "error", "report-gate");
  });
});

function tooDeep(fields: string): string {
  const nesting = "[".repeat(MAX_JSON_DEPTH + 1) + "]".repeat(MAX_JSON_DEPTH + 1);
  return `{${fields}, "deep": ${nesting}}`;
}

describe("StructuredReportEvidenceTest", () => {
  const UNPROVEN_JSON_REPORTS = [["an object", '{"status": "done", "verdict": "PASS"}'], ["an array", '["done", "PASS"]']] as const;

  for (const [shape, report] of UNPROVEN_JSON_REPORTS) {
    it(`handback_deniesWithK2_whenTheReportIsJsonAs${shape === "an object" ? "AnObject" : "AnArray"}WithNoEvidenceToken`, () => {
      const result = handback(report, { toolUses: [editIn(scope, "a.py")] });
      assert.equal(result.code, 2);
      assert.ok(result.stderr.startsWith("[K2] report-gate: "), result.stderr);
    });

    it(`stop_blocksWithK2_whenTheReportIsJsonAs${shape === "an object" ? "AnObject" : "AnArray"}WithNoEvidenceToken`, () => {
      const result = stop(report, { toolUses: [editIn(scope, "a.py")] });
      assert.equal(result.json().decision, "block");
      assert.ok(result.json().reason.startsWith("[K2] report-gate: "), result.json().reason);
    });
  }

  it("handback_deniesWithK2_whenAJsonFindingNamesAFileButNoLine", () => {
    const result = handback('[{"file": "src/a.py", "summary": "dead branch"}]', { toolUses: [editIn(scope, "a.py")] });
    assert.equal(result.code, 2);
  });

  it("handback_deniesWithK2_whenTheJsonReportIsAnEmptyArray", () => {
    assert.equal(handback("[]", { toolUses: [editIn(scope, "a.py")] }).code, 2);
  });

  const UNUSABLE_FINDINGS = [
    ["ALineOfZero", '[{"file": "src/a.py", "line": 0}]'],
    ["ANegativeLine", '[{"file": "src/a.py", "line": -4}]'],
    ["ALineWrittenAsText", '[{"file": "src/a.py", "line": "12"}]'],
    ["AFractionalLine", '[{"file": "src/a.py", "line": 1.5}]'],
    ["ABlankFile", '[{"file": "  ", "line": 12}]'],
    ["AFileOfOnlyAByteOrderMark", '[{"file": "\\ufeff", "line": 12}]'],
  ] as const;

  for (const [flaw, report] of UNUSABLE_FINDINGS) {
    it(`handback_deniesWithK2_whenTheOnlyJsonFindingHas${flaw}`, () => {
      assert.equal(handback(report, { toolUses: [editIn(scope, "a.py")] }).code, 2);
    });
  }

  it("handback_deniesWithK2_whenAJsonReportCarriesAVerdictAndTheAgentWroteNothing", () => {
    const result = handback('{"verdict": "PASS"}');
    assert.equal(result.code, 2);
    assert.ok(result.stderr.startsWith("[K2] report-gate: "), result.stderr);
  });

  it("handback_passes_whenAJsonFindingHasABlankFileButAPathAndALine", () => {
    assert.equal(handback('[{"file": "", "path": "src/a.py", "line": 3}]', { toolUses: [editIn(scope, "a.py")] }).code, 0);
  });

  it("handback_passesWithK2Pass_whenAJsonFindingCarriesAFileAndALineNumber", () => {
    const result = handback('[{"file": "src/a.py", "line": 12, "summary": "dead branch"}]', { toolUses: [editIn(scope, "a.py")] });
    assert.equal(result.code, 0);
    assert.ok(sandbox.fires().some((fire) => fire.rule_id === "K2" && fire.outcome === "pass"));
  });

  it("stop_passes_whenANestedJsonFindingCarriesAPathAndALineNumber", () => {
    const result = stop('{"findings": [{"path": "src/a.py", "line": 3}]}', { toolUses: [editIn(scope, "a.py")] });
    assert.equal(result.stdout, "");
  });

  it("handback_passesWithK2Pass_whenAJsonReportCitesAFileAndLine", () => {
    const result = handback('{"status": "done", "changed": "src/a.py:12"}', { toolUses: [editIn(scope, "a.py")] });
    assert.equal(result.code, 0);
    assert.ok(sandbox.fires().some((fire) => fire.rule_id === "K2" && fire.outcome === "pass"));
  });
});

describe("EvidenceDeadlineTest", () => {
  it("cliTimeoutSeconds_givesTheFullPerCallTimeout_whenTheHookHasJustStarted", () => {
    assert.equal(cliTimeoutSeconds(0), 20);
  });

  it("cliTimeoutSeconds_givesOnlyWhatIsLeftOfTheSharedDeadline_whenEarlierCallsUsedPartOfIt", () => {
    assert.equal(cliTimeoutSeconds(EVIDENCE_DEADLINE_SECONDS - 7), 7);
  });

  it("cliTimeoutSeconds_roundsDownToWholeSeconds_whenWhatIsLeftIsFractional", () => {
    assert.equal(cliTimeoutSeconds(EVIDENCE_DEADLINE_SECONDS - 7.4), 7);
  });

  it("cliTimeoutSeconds_stillMakesTheCall_whenExactlyOneSecondOfTheDeadlineIsLeft", () => {
    assert.equal(cliTimeoutSeconds(EVIDENCE_DEADLINE_SECONDS - 1), 1);
  });

  it("cliTimeoutSeconds_skipsTheCall_whenLessThanASecondOfTheDeadlineIsLeft", () => {
    assert.equal(cliTimeoutSeconds(EVIDENCE_DEADLINE_SECONDS - 0.5), null);
  });

  it("cliTimeoutSeconds_skipsTheCall_whenTheDeadlineHasPassed", () => {
    assert.equal(cliTimeoutSeconds(EVIDENCE_DEADLINE_SECONDS + 3), null);
  });

  it("handback_stopsCallingTheCli_whenHangingWriteReviewCallsUseUpTheSharedDeadline", () => {
    sandbox.env["KEEL_CLI"] = sandbox.stub("keel", { stdout: CLI_RESPONSE, hangSeconds: 120 });
    const lines = ["/work/app", "/work/lib", "/work/docs"].map((repo) => KEEL_EVIDENCE_LINE.replace("/work/app", repo));
    const report = "VERDICT: PASS\nNo findings. 3 files changed, 40 insertions(+).\n" + lines.join("\n");

    const result = handback(report);

    assert.equal(result.code, 0);
    assert.equal(sandbox.stubCalls("keel").length, 2);
    assert.ok(sandbox.fires().some((fire) => fire.rule_id === "K1" && fire.outcome === "warn" && fire.detail?.includes("write-review skipped")));
  });
});

describe("ScratchWriteReviewEvidenceTest", () => {
  it("handback_writesEvidence_whenTheReviewerWroteItsNotesWithTheWriteToolUnderTmp", () => {
    handback(PASS_REPORT, { toolUses: [["Write", { file_path: "/tmp/review-notes.md", content: "notes" }]] });
    assert.equal(sandbox.stubCalls("keel").length, 1);
  });

  it("handback_refusesEvidence_whenTheWriteToolPathClimbsOutOfTmp", () => {
    handback(PASS_REPORT, { toolUses: [["Write", { file_path: `/tmp/../${scope}/a.py`, content: "x" }]] });
    assert.deepEqual(sandbox.stubCalls("keel"), []);
  });

  it("handback_refusesEvidence_whenABashRedirectClimbsOutOfTmp", () => {
    handback(PASS_REPORT, { toolUses: [["Bash", { command: `echo x > /tmp/../${scope}/a.py` }]] });
    assert.deepEqual(sandbox.stubCalls("keel"), []);
  });

  it("handback_refusesEvidence_whenTheWriteToolTargetIsEmptyAndTmpdirIsTheWorkingDirectory", () => {
    sandbox.env["TMPDIR"] = ".";
    handback(PASS_REPORT, { toolUses: [["Write", { file_path: "", content: "x" }]] });
    assert.deepEqual(sandbox.stubCalls("keel"), []);
  });

  it("handback_refusesEvidence_whenTheReviewerEditedARepoFileBesidesItsScratchNotes", () => {
    handback(PASS_REPORT, { toolUses: [["Write", { file_path: "/tmp/review-notes.md", content: "notes" }], editIn(scope, "a.py")] });
    assert.deepEqual(sandbox.stubCalls("keel"), []);
  });
});
