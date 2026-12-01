import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, it } from "node:test"

import { loadFormulas, parseReport, rescore } from "../../measure/lib/measurekit/review_scores.ts"
import { isExecutable } from "../../measure/lib/measurekit/files.ts"
import { CHECKOUT, MeasureSandbox } from "./helpers.ts"

const TOOL = "metrics/review-scores"
const V1 = { version: 1, max: 100, penalty: { high: 25, medium: 10, low: 3 } }
const V2 = { version: 2, max: 100, penalty: { high: 30, medium: 5, low: 1 } }

function report(lines: { runId: string, rootRunId?: string, repoRoot?: string, merge?: string[], non?: string[], pre?: string[], unverified?: string[], notRun?: string, fired?: string, claim?: Record<string, unknown> }): string {
  const section = (title: string, items: string[] | undefined) => items?.length ? `${title} (${items.length}):\n${items.join("\n")}` : `${title}: none`
  const claim = lines.claim ?? { v: 1, repo_root: lines.repoRoot ?? "/work/app", run_id: lines.runId, root_run_id: lines.rootRunId ?? lines.runId }
  return [
    `VERDICT: ${lines.merge?.length ? "NEEDS_FIXES" : "PASS"}`,
    "Score: 100/100 for the new code (high 0, medium 0, low 0; score v1, root review)",
    `Lenses fired: ${lines.fired ?? "contract, tests"}`,
    section("Merge-blocking", lines.merge),
    section("Non-blocking", lines.non),
    section("Pre-existing (present at the review base; not merge-blocking)", lines.pre),
    section("Unverified (the verifier failed; re-verify before any PASS)", lines.unverified),
    `Lenses that did not run (re-run the review): ${lines.notRun ?? "none"}`,
    "Refuted: 1",
    "Score breakdown (100 minus 25 per high, 10 per medium, 3 per low finding in the new code):\n- contract 90: 1 deduction(s)\n  -10 contract/C9 [medium]: breakdown lines are not findings",
    "Lens notes:\n- tests: - [high] tests/T9: a quoted finding in a note is not a finding",
    `KEEL-EVIDENCE: ${JSON.stringify(claim)}`,
  ].join("\n\n")
}

function finding(impact: string, lensAndId: string, qualifiers: string = ""): string {
  return `- [${impact}${qualifiers}] ${lensAndId}: summary of ${lensAndId}\n  At: /work/app/a.ts - a.ts:1 x\n  Repro: none\n  Fix: fix it`
}

describe("review score parsing", () => {
  it("parseReport_countsOnlyMergeBlockingAndNonBlockingFindings_byTheirFirstImpactWord", () => {
    const parsed = parseReport(report({
      runId: "rv-20261101T000000Z-aaaaaa",
      merge: [finding("high", "tests/T1"), finding("medium", "contract/C1", ", ADJUSTED")],
      non: [finding("low", "contract/C2", ", not verified")],
      pre: [finding("high", "contract/P1")],
    }))

    assert.deepEqual(parsed?.findings, [{ impact: "high", lens: "tests" }, { impact: "medium", lens: "contract" }, { impact: "low", lens: "contract" }])
    assert.deepEqual(parsed?.lensesFired, ["contract", "tests"])
    assert.equal(parsed?.complete, true)
  })

  it("parseReport_takesTheLensFromTheFindingId_whenTheSummaryHoldsAnotherLensSlashIdColon", () => {
    const parsed = parseReport(report({
      runId: "rv-20261101T000000Z-aaaaaa",
      fired: "tests, writing-readable-code",
      merge: [
        "- [high] tests/T1: Residual of prior finding contract/caller-delta-2: no test fails\n  At: /work/app/a.ts - a.ts:1 x",
        "- [medium] writing-readable-code/W1: breaks K5.5/K5.10: one name, two meanings\n  At: /work/app/a.ts - a.ts:1 x",
      ],
    }))!

    assert.deepEqual(parsed.findings, [{ impact: "high", lens: "tests" }, { impact: "medium", lens: "writing-readable-code" }])
    assert.deepEqual(rescore(parsed, V1).lenses, [
      { lens: "tests", value: 75, high: 1, medium: 0, low: 0 },
      { lens: "writing-readable-code", value: 90, high: 0, medium: 1, low: 0 },
    ])
  })

  it("parseReport_readsTheReport_afterALeadingHandBackMarker", () => {
    const parsed = parseReport(`<<<KEEL-REPORT\n${report({ runId: "rv-20261101T000000Z-aaaaaa", merge: [finding("high", "tests/T1")] })}`)

    assert.equal(parsed?.verdict, "NEEDS_FIXES")
    assert.equal(parsed?.findings.length, 1)
  })

  it("parseReport_returnsNull_whenThereIsNoVerdictOrNoLensesFiredLine", () => {
    assert.equal(parseReport("The reporter failed."), null)
    assert.equal(parseReport("VERDICT: PASS\n\nMerge-blocking: none"), null)
  })

  it("parseReport_readsNoLensFromAnEmptyOrNoneLensesFiredLine", () => {
    assert.deepEqual(parseReport(report({ runId: "rv-1", fired: "none" }))?.lensesFired, [])
    assert.deepEqual(parseReport(report({ runId: "rv-1", fired: "" }))?.lensesFired, [])
  })

  it("parseReport_countsAReportWithoutNotRunOrUnverifiedLinesAsComplete", () => {
    assert.equal(parseReport("VERDICT: PASS\n\nLenses fired: tests\n\nMerge-blocking: none")?.complete, true)
  })

  it("rescore_appliesEachFormulaPerImpact_andScoresEveryFiredLensByItsOwnFindings", () => {
    const parsed = parseReport(report({ runId: "rv-20261101T000000Z-aaaaaa", merge: [finding("high", "tests/T1"), finding("medium", "contract/C1")], non: [finding("low", "contract/C2")] }))!

    assert.deepEqual(rescore(parsed, V1), {
      version: 1, value: 62, counts: { high: 1, medium: 1, low: 1 },
      lenses: [{ lens: "contract", value: 87, high: 0, medium: 1, low: 1 }, { lens: "tests", value: 75, high: 1, medium: 0, low: 0 }],
    })
    assert.equal(rescore(parsed, V2).value, 64)
  })

  it("rescore_floorsAtZero_whenPenaltiesExceedTheMaximum", () => {
    const parsed = parseReport(report({ runId: "rv-20261101T000000Z-aaaaaa", merge: ["high", "high", "high", "high", "high"].map((impact, index) => finding(impact, `tests/T${index}`)) }))!

    assert.equal(rescore(parsed, V1).value, 0)
  })

  it("rescore_givesNoScore_whenALensDidNotRunOrAFindingIsUnverified", () => {
    const notRun = parseReport(report({ runId: "rv-20261101T000000Z-aaaaaa", notRun: "tests" }))!
    const unverified = parseReport(report({ runId: "rv-20261101T000000Z-aaaaaa", unverified: [finding("high", "tests/T1")] }))!

    assert.deepEqual(rescore(notRun, V1), { version: 1, value: null, counts: null, lenses: null })
    assert.equal(rescore(unverified, V1).value, null)
  })

  it("loadFormulas_refusesAVersionWithoutANumericPenaltyForEveryImpact", (t) => {
    const dir = fs.mkdtempSync(path.join(process.env["TMPDIR"] ?? "/tmp", "review-score-"))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    const file = path.join(dir, "review-score.json")
    fs.writeFileSync(file, JSON.stringify({ max: 100, versions: [{ version: 1, penalty: { high: 25, medium: 10 } }] }))

    assert.throws(() => loadFormulas(file), /penalty\.low must be a number >= 0/)
  })

  it("loadFormulas_refusesEachMalformedShape", (t) => {
    const dir = fs.mkdtempSync(path.join(process.env["TMPDIR"] ?? "/tmp", "review-score-"))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    const penalty = { high: 25, medium: 10, low: 3 }
    const cases: Array<[unknown, RegExp]> = [
      [[], /expected \{"max": number, "versions"/],
      [{ versions: [] }, /expected \{"max": number, "versions"/],
      [{ max: 100, versions: {} }, /expected \{"max": number, "versions"/],
      [{ max: 100, versions: [7] }, /versions\[0\]: expected \{"version": integer/],
      [{ max: 100, versions: [{ version: 1.5, penalty }] }, /versions\[0\]: expected \{"version": integer/],
      [{ max: 100, versions: [{ version: 1 }] }, /versions\[0\]: expected \{"version": integer/],
      [{ max: 100, versions: [{ version: 1, penalty: { ...penalty, high: "25" } }] }, /penalty\.high must be a number >= 0/],
      [{ max: 100, versions: [{ version: 1, penalty: { ...penalty, medium: -1 } }] }, /penalty\.medium must be a number >= 0/],
    ]
    for (const [content, message] of cases) {
      const file = path.join(dir, "review-score.json")
      fs.writeFileSync(file, JSON.stringify(content))
      assert.throws(() => loadFormulas(file), message, JSON.stringify(content))
    }
  })

  it("theShippedFormulaFile_loads_withVersionsInIncreasingOrder", () => {
    const formulas = loadFormulas(path.join(CHECKOUT, "workflows", "review-score.json"))

    assert.ok(formulas.length > 0)
    assert.deepEqual(formulas.map((formula) => formula.version), formulas.map((_, index) => index + 1))
  })
})

describe("review-scores runner", () => {
  let box: MeasureSandbox

  beforeEach(() => {
    box = new MeasureSandbox()
    box.write("keel/workflows/review-score.json", JSON.stringify({ max: 100, versions: [{ ...V1, max: undefined }, { ...V2, max: undefined }] }))
  })
  afterEach(() => box.cleanup())

  function journal(session: string, workflow: string, reports: string[]): void {
    const lines = reports.flatMap((text, index) => [
      { type: "started", key: `k${index}`, label: "report" },
      { type: "started", key: `a${index}`, label: "audit:combined" },
      { type: "result", key: `a${index}`, result: "VERDICT: PASS audit text is not a report" },
      { type: "result", key: `k${index}`, result: text },
    ])
    box.write(`data/projects/-work/${session}/subagents/workflows/${workflow}/journal.jsonl`, lines.map((line) => JSON.stringify(line)).join("\n") + "\n")
  }

  it("ships an executable wrapper", () => {
    assert.ok(isExecutable(path.join(CHECKOUT, "measure", TOOL)))
  })

  it("scoresRootRoundsOnly_underEveryVersion_skippingSandboxesDeltasAndUnreadableReports", () => {
    journal("s1", "wf_1", [
      report({ runId: "rv-20261101T000000Z-aaaaaa", non: [finding("low", "contract/C1")] }),
      report({ runId: "rv-20261101T010000Z-bbbbbb", rootRunId: "rv-20261101T000000Z-aaaaaa" }),
    ])
    journal("s2", "wf_2", [
      report({ runId: "rv-20261102T000000Z-cccccc", merge: [finding("high", "tests/T1")] }),
      report({ runId: "rv-20261102T000000Z-dddddd", repoRoot: "/private/var/folders/x/eval" }),
      "The reporter failed.",
      report({ runId: "rv-20261104T000000Z-eeeeee" }),
    ])

    const [completed, result] = box.runJson(TOOL)

    assert.equal(completed.status, 0, completed.stderr)
    assert.equal(result.runs, 3)
    assert.deepEqual(result.skipped, { "delta round": 1, "eval sandbox repo": 1, "no verdict or lenses-fired line": 1 })
    assert.deepEqual(result.versions.map((v: any) => [v.version, v.scored, v.na, v.mean, v.median, v.p10, v.below_90]), [[1, 3, 0, 90.67, 97, 75, 0.33], [2, 3, 0, 89.67, 99, 70, 0.33]])
    assert.deepEqual(result.versions[0].lowest.map((run: any) => [run.run_id, run.score]), [["rv-20261102T000000Z-cccccc", 75], ["rv-20261101T000000Z-aaaaaa", 97], ["rv-20261104T000000Z-eeeeee", 100]])
    assert.deepEqual(result.versions[0].by_lens.map((lens: any) => [lens.lens, lens.runs, lens.mean]), [["tests", 3, 91.67], ["contract", 3, 99]])
    assert.deepEqual(result.moved, [
      { run_id: "rv-20261102T000000Z-cccccc", from: 75, to: 70, delta: -5 },
      { run_id: "rv-20261101T000000Z-aaaaaa", from: 97, to: 99, delta: 2 },
    ])
  })

  it("ordersLensesOfEqualMeanByName_andReadsOnlyStringResultsOfTheReportStep", () => {
    const text = report({ runId: "rv-20261101T000000Z-aaaaaa", fired: "tests, contract" })
    const lines = [
      { type: "started", key: "k0", label: "report" },
      { type: "progress", key: "k0", result: report({ runId: "rv-20261101T000000Z-ffffff", fired: "tests, contract" }) },
      { type: "result", key: "k0", result: { error: "reporter crashed" } },
      { type: "result", key: "k0", result: text },
    ]
    box.write("data/projects/-work/s1/subagents/workflows/wf_1/journal.jsonl", lines.map((line) => JSON.stringify(line)).join("\n") + "\n")

    const [, result] = box.runJson(TOOL, ["--versions", "1"])

    assert.equal(result.runs, 1)
    assert.deepEqual(result.skipped, {})
    assert.deepEqual(result.versions[0].by_lens.map((lens: any) => lens.lens), ["contract", "tests"])
  })

  it("skipsAClaimWithoutRunIdOrRootRunId_andScoresAClaimWithoutRepoRoot", () => {
    journal("s1", "wf_1", [
      report({ runId: "x", claim: { v: 1, repo_root: "/work/app", root_run_id: "rv-20261101T000000Z-aaaaaa" } }),
      report({ runId: "x", claim: { v: 1, repo_root: "/work/app", run_id: "rv-20261101T000000Z-bbbbbb" } }),
      report({ runId: "x", claim: { v: 1, run_id: "rv-20261101T000000Z-cccccc", root_run_id: "rv-20261101T000000Z-cccccc" } }),
    ])

    const [, result] = box.runJson(TOOL, ["--versions", "1"])

    assert.deepEqual(result.skipped, { "no run_id": 2 })
    assert.deepEqual(result.versions[0].lowest.map((run: any) => [run.run_id, run.repo_roots]), [["rv-20261101T000000Z-cccccc", []]])
  })

  it("keepsTheLastReportOfARun_andHonoursSinceAndAllRounds", () => {
    journal("s1", "wf_1", [
      report({ runId: "rv-20261101T000000Z-aaaaaa", merge: [finding("high", "tests/T1")] }),
      report({ runId: "rv-20261101T000000Z-aaaaaa" }),
      report({ runId: "rv-20261103T010000Z-bbbbbb", rootRunId: "rv-20261101T000000Z-aaaaaa" }),
    ])

    const [, all] = box.runJson(TOOL, ["--versions", "1", "--all-rounds"])
    const [, recent] = box.runJson(TOOL, ["--versions", "1", "--all-rounds", "--since", "2026-11-02"])

    assert.deepEqual(all.versions[0].lowest.map((run: any) => [run.run_id, run.score]), [["rv-20261101T000000Z-aaaaaa", 100], ["rv-20261103T010000Z-bbbbbb", 100]])
    assert.equal(all.moved, undefined)
    assert.equal(recent.runs, 1)
    assert.equal(recent.skipped["before --since"], 1)
  })

  it("backfill_appendsOneVersionOnce_andSkipsRunsAlreadyLoggedUnderIt", () => {
    journal("s1", "wf_1", [
      report({ runId: "rv-20261101T000000Z-aaaaaa", merge: [finding("medium", "tests/T1")] }),
      report({ runId: "rv-20261102T000000Z-cccccc" }),
    ])
    box.appendLog("keel-review-scores.jsonl", { run_id: "rv-20261102T000000Z-cccccc", score_version: 1, score: 100 })

    const [first, firstResult] = box.runJson(TOOL, ["--versions", "1", "--backfill"])
    const [, secondResult] = box.runJson(TOOL, ["--versions", "1", "--backfill"])

    assert.equal(first.status, 0, first.stderr)
    assert.deepEqual(firstResult.backfilled, { appended: 1, already_logged: 1 })
    assert.deepEqual(secondResult.backfilled, { appended: 0, already_logged: 2 })
    const rows = fs.readFileSync(path.join(box.data, "logs", "keel-review-scores.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line))
    assert.equal(rows.length, 2)
    assert.deepEqual({ ...rows[1], ts: "-" }, {
      ts: "-", source: "backfill", run_id: "rv-20261101T000000Z-aaaaaa", root_run_id: "rv-20261101T000000Z-aaaaaa", repo_roots: ["/work/app"],
      verdict: "NEEDS_FIXES", score: 90, high: 0, medium: 1, low: 0, score_version: 1, round: "root",
      lenses: [{ lens: "contract", score: 100, high: 0, medium: 0, low: 0 }, { lens: "tests", score: 90, high: 0, medium: 1, low: 0 }],
    })
  })

  it("refusesAPositionalArgument_asAUsageError", () => {
    const completed = box.runMeasure(TOOL, ["stray"])

    assert.equal(completed.status, 2)
    assert.equal(completed.stdout, "")
  })

  it("refusesBackfillAcrossSeveralVersions_andAnUnknownVersion_asUsageErrors", () => {
    const severalRun = box.runMeasure(TOOL, ["--backfill"])
    const unknown = box.runMeasure(TOOL, ["--versions", "9"])

    assert.equal(severalRun.status, 2)
    assert.match(severalRun.stderr, /--backfill takes exactly one formula version/)
    assert.equal(unknown.status, 2)
    assert.match(unknown.stderr, /no formula version 9/)
    assert.equal(fs.existsSync(path.join(box.data, "logs", "keel-review-scores.jsonl")), false)
  })
})
