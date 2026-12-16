import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, it } from "node:test"

import { addDays } from "../../measure/lib/measurekit/dates.ts"
import { workingModel } from "../../measure/lib/measurekit/session_models.ts"
import { FUTURE, NOW_TS, PAST, TODAY, MeasureSandbox, ledgerRow } from "./helpers.ts"

const OPUS = "claude-opus-5-5"
const FABLE = "claude-fable-5-2"
const OLD_TS = addDays(TODAY, -30) + "T09:00:00Z"
const CHUNK_BYTES = 65536

describe("propose model change", () => {
  let box: MeasureSandbox
  let sessions = 0

  beforeEach(() => {
    box = new MeasureSandbox()
    sessions = 0
    box.writeLedger("keel/ledger.tsv", [ledgerRow("C-demo", { metric: "evals:demo" })])
  })
  afterEach(() => box.cleanup())

  function proposeWith(...args: string[]): { proposals: any[]; notes: string[] } {
    const [completed, result] = box.runJson("propose", args)
    assert.equal(completed.status, 0, completed.stderr)
    return result
  }

  function givenSession(model: string, options: { project?: string; ts?: string; before?: string[]; after?: string[]; nested?: boolean } = {}): void {
    const { project = "-Users-me-app", ts = NOW_TS, before = [], after = [], nested = false } = options
    const assistant = (name: string) => JSON.stringify({ type: "assistant", timestamp: ts, message: { role: "assistant", model: name, content: [] } })
    const lines = [JSON.stringify({ type: "user", timestamp: ts }), ...before, assistant(model), ...after.map(assistant)]
    sessions += 1
    const file = nested ? `${project}/session-${sessions}/subagents/agent-${sessions}.jsonl` : `${project}/session-${sessions}.jsonl`
    box.write(`data/projects/${file}`, lines.join("\n") + "\n")
  }

  function givenRawSession(lines: (object | string)[], options: { endsWithNewline?: boolean } = {}): void {
    const text = lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n")
    sessions += 1
    box.write(`data/projects/-Users-me-app/raw-${sessions}.jsonl`, options.endsWithNewline === false ? text : text + "\n")
  }

  function assistantLine(fields: { model?: string; timestamp?: string }): object {
    return { type: "assistant", message: { role: "assistant", model: fields.model }, timestamp: fields.timestamp }
  }

  function givenEvalLine(fields: { model: string; pass: boolean; ts?: string }): void {
    box.appendLog("keel-evals.jsonl", { ts: fields.ts ?? NOW_TS, eval_id: "demo", rule_id: "C-demo", case: "suite", pass: fields.pass, model: fields.model })
  }

  function givenOpusIsTheWorkingModel(): void {
    givenSession(OPUS)
    givenSession(OPUS)
    givenSession(FABLE)
  }

  it("proposeWithoutFlags_emitsNoRereviewAndNotesIt_whenNoSessionIsObserved", () => {
    givenEvalLine({ model: FABLE, pass: true })
    const { proposals, notes } = proposeWith()
    assert.deepEqual(proposals, [])
    assert.deepEqual(notes, ["no working model observed in the last 14 days of sessions; no model-change rereview proposed"])
  })

  it("proposeWithoutFlags_proposesARereviewWithTheEvalCommand_whenNoPassRanOnTheWorkingModel", () => {
    givenOpusIsTheWorkingModel()
    givenEvalLine({ model: FABLE, pass: true })
    const { proposals, notes } = proposeWith()
    assert.deepEqual(notes, [])
    assert.deepEqual(proposals.map((p) => [p.id, p.action, p.from, p.to]), [["C-demo", "rereview", "hook", "hook"]])
    assert.ok(proposals[0].reason.includes(`measure/evals/eval --model ${OPUS} demo`), proposals[0].reason)
  })

  it("proposeWithoutFlags_proposesNothing_whenTheNewestRunOnTheWorkingModelPasses", () => {
    givenOpusIsTheWorkingModel()
    givenEvalLine({ model: OPUS, pass: false, ts: addDays(TODAY, -2) + "T09:00:00Z" })
    givenEvalLine({ model: OPUS, pass: true })
    givenEvalLine({ model: FABLE, pass: false })
    assert.deepEqual(proposeWith().proposals, [])
  })

  it("proposeWithoutFlags_proposesARereview_whenTheNewestRunOnTheWorkingModelFails", () => {
    givenOpusIsTheWorkingModel()
    givenEvalLine({ model: OPUS, pass: true, ts: addDays(TODAY, -2) + "T09:00:00Z" })
    givenEvalLine({ model: OPUS, pass: false })
    assert.deepEqual(proposeWith().proposals.map((p) => p.action), ["rereview"])
  })

  it("proposeWithoutFlags_proposesARereview_whenTheOnlyPassIsOutsideTheWindow", () => {
    givenOpusIsTheWorkingModel()
    givenEvalLine({ model: OPUS, pass: true, ts: "2000-01-01T00:00:00Z" })
    assert.deepEqual(proposeWith().proposals.map((p) => p.action), ["rereview"])
  })

  it("proposeWithoutFlags_leavesAProposedDemoteRowAlone_evenPastItsReview", () => {
    givenOpusIsTheWorkingModel()
    box.writeLedger("keel/ledger.tsv", [ledgerRow("C-demo", { metric: "evals:demo", status: "proposed-demote", review_by: PAST })])
    assert.deepEqual(proposeWith().proposals, [])
  })

  it("proposeWithoutFlags_proposesARereview_whenTwoRunsOnTheWorkingModelShareATimestampAndTheLaterFails", () => {
    givenOpusIsTheWorkingModel()
    givenEvalLine({ model: OPUS, pass: true })
    givenEvalLine({ model: OPUS, pass: false })
    assert.deepEqual(proposeWith().proposals.map((p) => p.action), ["rereview"])
  })

  it("proposeWithoutFlags_skipsRowsWithoutAnEvalsMetricAndRowsOutOfForce", () => {
    givenOpusIsTheWorkingModel()
    box.writeLedger("keel/ledger.tsv", [
      ledgerRow("C-fires"),
      ledgerRow("C-retired", { metric: "evals:demo", status: "retired" }),
      ledgerRow("C-observed", { metric: "evals:demo", enforced_at: "hook:git-guard", status: "observe" }),
    ])
    assert.deepEqual(proposeWith().proposals.map((p) => p.id), ["C-observed"])
  })

  it("proposeWithoutFlags_keepsTheExpiryProposalsBesideTheRereview", () => {
    box.writeLedger("keel/ledger.tsv", [ledgerRow("C-demo", { metric: "evals:demo", review_by: PAST })])
    givenOpusIsTheWorkingModel()
    assert.deepEqual(proposeWith().proposals.map((p) => [p.id, p.action]), [["C-demo", "demote"], ["C-demo", "rereview"]])
  })

  it("workingModel_isTheOneThatStartedTheMostMainSessions_notTheNewestOne", () => {
    givenSession(FABLE, { ts: addDays(TODAY, -1) + "T09:00:00Z" })
    givenSession(OPUS, { ts: addDays(TODAY, -9) + "T09:00:00Z" })
    givenSession(OPUS, { ts: addDays(TODAY, -8) + "T09:00:00Z" })
    assert.ok(proposeWith().proposals[0].reason.includes(`--model ${OPUS} demo`))
  })

  it("workingModel_breaksATieByModelName", () => {
    givenSession(OPUS)
    givenSession(FABLE)
    assert.ok(proposeWith().proposals[0].reason.includes(`--model ${FABLE} demo`))
  })

  it("workingModel_countsOnlyTheFirstAssistantLineOfAFile", () => {
    givenSession(OPUS, { after: [FABLE, FABLE, FABLE] })
    givenSession(FABLE)
    givenSession(OPUS)
    assert.ok(proposeWith().proposals[0].reason.includes(`--model ${OPUS} demo`))
  })

  it("workingModel_readsAFirstAssistantLinePastTheFirstChunkOfTheFile", () => {
    const bulk = JSON.stringify({ type: "attachment", timestamp: NOW_TS, text: "x".repeat(CHUNK_BYTES * 2 + 10) })
    givenSession(OPUS, { before: [bulk] })
    assert.ok(proposeWith().proposals[0].reason.includes(`--model ${OPUS} demo`))
  })

  it("workingModel_ignoresSyntheticSessionsSubagentFilesTempDirProjectsAndOldSessions", () => {
    givenSession(OPUS)
    givenSession("<synthetic>")
    givenSession("<synthetic>")
    givenSession(FABLE, { nested: true })
    givenSession(FABLE, { nested: true })
    givenSession(FABLE, { project: "-private-tmp-claude-501--Users-me-app-scratchpad" })
    givenSession(FABLE, { project: "-private-var-folders-ab-T-probe" })
    givenSession(FABLE, { project: "-private-tmp" })
    givenSession(FABLE, { project: "-tmp-probe" })
    givenSession(FABLE, { project: "-var-folders-ab-T-probe" })
    givenSession(FABLE, { ts: OLD_TS })
    assert.ok(proposeWith().proposals[0].reason.includes(`--model ${OPUS} demo`))
  })

  it("workingModel_countsASessionWhoseAssistantLineEndsTheFileWithoutANewline", () => {
    givenRawSession([{ type: "user", timestamp: NOW_TS }, assistantLine({ model: OPUS, timestamp: NOW_TS })], { endsWithNewline: false })
    assert.ok(proposeWith().proposals[0].reason.includes(`--model ${OPUS} demo`))
  })

  it("workingModel_readsPastABlankLineAndAMalformedLine", () => {
    givenRawSession(["", "{not json", assistantLine({ model: OPUS, timestamp: NOW_TS })])
    assert.ok(proposeWith().proposals[0].reason.includes(`--model ${OPUS} demo`))
  })

  it("workingModel_readsPastJsonLinesThatAreNotObjects", () => {
    givenRawSession(["[1]", "7", "null", '"assistant"', assistantLine({ model: OPUS, timestamp: NOW_TS })])
    assert.ok(proposeWith().proposals[0].reason.includes(`--model ${OPUS} demo`))
  })

  it("workingModel_skipsAFileWithoutAnAssistantLine", () => {
    givenRawSession([{ type: "user", timestamp: NOW_TS }])
    givenSession(OPUS)
    assert.ok(proposeWith().proposals[0].reason.includes(`--model ${OPUS} demo`))
  })

  it("workingModel_ignoresAStrayFileDirectlyInTheProjectsDirectory", () => {
    box.write("data/projects/.DS_Store", "not a project")
    givenSession(OPUS)
    assert.ok(proposeWith().proposals[0].reason.includes(`--model ${OPUS} demo`))
  })

  it("workingModel_readsOnlyJsonlFiles_notOtherFilesOrDirectoriesNamedLikeThem", () => {
    const assistant = JSON.stringify(assistantLine({ model: FABLE, timestamp: NOW_TS }))
    box.write("data/projects/-Users-me-app/notes-1.txt", assistant + "\n")
    box.write("data/projects/-Users-me-app/notes-2.txt", assistant + "\n")
    fs.mkdirSync(path.join(box.data, "projects/-Users-me-app/folder.jsonl"))
    givenSession(OPUS)
    assert.ok(proposeWith().proposals[0].reason.includes(`--model ${OPUS} demo`))
  })

  it("workingModel_usesTheNextAssistantLine_whenTheFirstHasNoTimestamp", () => {
    for (let count = 0; count < 2; count += 1) givenRawSession([assistantLine({ model: FABLE }), assistantLine({ model: OPUS, timestamp: NOW_TS })])
    givenSession(FABLE)
    assert.ok(proposeWith().proposals[0].reason.includes(`--model ${OPUS} demo`))
  })

  it("workingModel_usesTheNextAssistantLine_whenTheFirstHasNoModel", () => {
    for (let count = 0; count < 2; count += 1) givenRawSession([assistantLine({ timestamp: NOW_TS }), assistantLine({ model: OPUS, timestamp: NOW_TS })])
    givenSession(FABLE)
    assert.ok(proposeWith().proposals[0].reason.includes(`--model ${OPUS} demo`))
  })

  it("workingModel_leavesNoSessionFileOpen", () => {
    givenOpusIsTheWorkingModel()
    const openBefore = fs.readdirSync("/dev/fd").length
    const saved = process.env["KEEL_DATA_DIR"]
    process.env["KEEL_DATA_DIR"] = box.data
    try {
      assert.equal(workingModel(addDays(TODAY, -14)), OPUS)
    } finally {
      if (saved === undefined) delete process.env["KEEL_DATA_DIR"]
      else process.env["KEEL_DATA_DIR"] = saved
    }
    assert.equal(fs.readdirSync("/dev/fd").length, openBefore)
  })

  it("workingModel_isAbsent_whenEverySessionIsSyntheticOrOutOfWindow", () => {
    givenSession("<synthetic>")
    givenSession(OPUS, { ts: OLD_TS })
    const { proposals, notes } = proposeWith()
    assert.deepEqual([proposals, notes.length], [[], 1])
  })

  it("modelUpgradeFlag_stillEmitsOneRereviewPerInForceRow_withoutReadingSessions", () => {
    givenOpusIsTheWorkingModel()
    box.writeLedger("keel/ledger.tsv", [ledgerRow("C-demo", { review_by: FUTURE }), ledgerRow("C-other")])
    const { proposals, notes } = proposeWith("--model-upgrade", "model-next")
    assert.deepEqual(proposals.map((p) => [p.id, p.action]), [["C-demo", "rereview"], ["C-other", "rereview"]])
    assert.deepEqual(notes, [])
  })
})
