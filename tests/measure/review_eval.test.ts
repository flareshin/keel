import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { afterEach, beforeEach, describe, it } from "node:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { CaseError } from "../../measure/evals/lib/evalkit/cases.ts"
import { loadReviewCases } from "../../measure/evals/lib/evalkit/reviewcases.ts"
import type { ReviewCase } from "../../measure/evals/lib/evalkit/reviewcases.ts"
import { gradeResult, roundToFourDecimals, suiteNumbers } from "../../measure/evals/lib/evalkit/reviewgrade.ts"
import { BuildError, buildCaseRepo, lensPromptHash, reviewPrompt, uiCheckWaiverFor } from "../../measure/evals/lib/evalkit/reviewrun.ts"
import { pathsPastSeal, sealArguments } from "../../measure/evals/lib/evalkit/reviewseal.ts"
import { runGitOrThrow } from "../../measure/lib/measurekit/gitutil.ts"
import type { JsonObject } from "../../measure/lib/measurekit/json.ts"
import { CHECKOUT, MeasureSandbox, readText } from "./helpers.ts"
import type { Completed } from "./helpers.ts"

const REVIEW_EVAL = path.join(CHECKOUT, "measure", "evals", "review-eval.ts")
const REVIEW_STUB_DIR = path.join(CHECKOUT, "tests", "measure", "stubs", "review")
const CASES = path.join("measure", "evals", "review", "cases")
const BASE_TEXT = "export function total(items: number[]): number {\n  return items.reduce((sum, item) => sum + item, 0)\n}\n"
const CHANGE = [
  "diff --git a/calc.ts b/calc.ts", "--- a/calc.ts", "+++ b/calc.ts", "@@ -1,3 +1,7 @@",
  " export function total(items: number[]): number {", "   return items.reduce((sum, item) => sum + item, 0)", " }",
  "+", "+export function mean(items: number[]): number {", "+  return total(items) / items.length", "+}", "",
].join("\n")
const DEFECT_LINE = 6

interface WriteCaseOptions {
  split?: string
  lens?: string
  locations?: { file: string; line: number }[]
  base?: boolean
  change?: string
  mustMention?: unknown
}

function writeCase(checkout: string, caseId: string, options: WriteCaseOptions = {}): string {
  const { split = "train", lens = "boundary", base = true, change = CHANGE } = options
  const directory = path.join(checkout, CASES, caseId)
  fs.mkdirSync(directory, { recursive: true })
  if (base) {
    fs.mkdirSync(path.join(directory, "base"), { recursive: true })
    fs.writeFileSync(path.join(directory, "base", "calc.ts"), BASE_TEXT)
  }
  fs.writeFileSync(path.join(directory, "change.diff"), change)
  const locations = options.locations ?? (lens === "control" ? [] : [{ file: "calc.ts", line: DEFECT_LINE }])
  const mustMention = options.mustMention === undefined ? {} : { must_mention: options.mustMention }
  fs.writeFileSync(path.join(directory, "expect.json"), JSON.stringify({ lens, must_find: "mean divides by zero on an empty list", source: "test", split, locations, ...mustMention }))
  return directory
}

function finding(quote: string, file: string = "{{REPO}}/calc.ts", impact: string = "high"): JsonObject {
  return { id: "f1", summary: "s", impact, file, quote, repro: "static: contract at calc.ts:6" }
}

function result(blocking: JsonObject[] = [], nonBlocking: JsonObject[] = []): JsonObject {
  return { verdict: blocking.length > 0 ? "NEEDS_FIXES" : "PASS", blocking, nonBlocking }
}

function described(quote: string, text: { [field: string]: string }): JsonObject {
  return { ...finding(quote), ...text }
}

function stagedResult(lists: { [list: string]: JsonObject[] | number }): JsonObject {
  return { ...result(), ...lists }
}

function stageHits(grade: { rawHit: boolean | null; verifiedHit: boolean; hit: boolean }): [boolean | null, boolean, boolean] {
  return [grade.rawHit, grade.verifiedHit, grade.hit]
}

describe("cases", () => {
  let root: string
  let keel: string
  let overlay: string

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "keel-review-cases-"))
    keel = path.join(root, "keel")
    overlay = path.join(root, "overlay")
  })
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

  it("load_mergesKeelAndOverlayCases", () => {
    writeCase(keel, "mean-1")
    writeCase(overlay, "control-1", { lens: "control", split: "holdout" })
    const cases = loadReviewCases([keel, overlay])
    assert.deepEqual(cases.map((c) => [c.id, c.split, c.isClean, c.locations.length]), [["mean-1", "train", false, 1], ["control-1", "holdout", true, 0]])
  })

  it("load_refusesTheSameIdInBothCheckouts", () => {
    writeCase(keel, "mean-1")
    writeCase(overlay, "mean-1")
    assert.throws(() => loadReviewCases([keel, overlay]), (error) => error instanceof CaseError && /in both/.test(error.message))
  })

  it("load_refusesAControlCaseWithLocations", () => {
    writeCase(keel, "control-1", { lens: "control", locations: [{ file: "calc.ts", line: 1 }] })
    assert.throws(() => loadReviewCases([keel]), (error) => error instanceof CaseError && /no locations/.test(error.message))
  })

  it("load_refusesADefectCaseWithoutLocations", () => {
    writeCase(keel, "mean-1", { locations: [] })
    assert.throws(() => loadReviewCases([keel]), (error) => error instanceof CaseError && /at least one/.test(error.message))
  })

  it("load_refusesALocationOutsideTheRepo", () => {
    writeCase(keel, "mean-1", { locations: [{ file: "../calc.ts", line: 1 }] })
    assert.throws(() => loadReviewCases([keel]), (error) => error instanceof CaseError && /relative/.test(error.message))
  })

  it("load_readsMustMentionAsKeywordGroups", () => {
    writeCase(keel, "mean-1", { mustMention: [["divide", "zero"], ["empty"]] })
    writeCase(keel, "mean-2")
    assert.deepEqual(loadReviewCases([keel]).map((c) => c.mustMention), [[["divide", "zero"], ["empty"]], null])
  })

  for (const [label, value] of [
    ["notAList", "zero"], ["noGroups", []], ["anEmptyGroup", [[]]], ["anEmptyKeyword", [["zero", ""]]],
    ["aBlankKeyword", [["  "]]], ["aKeywordThatIsNotAString", [["zero", 1]]], ["aGroupThatIsNotAList", ["zero"]],
  ] as [string, unknown][]) {
    it(`load_refusesAMustMentionWith_${label}`, () => {
      writeCase(keel, "mean-1", { mustMention: value })
      assert.throws(() => loadReviewCases([keel]), (error) => error instanceof CaseError && /must_mention is a non-empty list of non-empty keyword lists/.test(error.message))
    })
  }

  it("load_refusesMustMentionOnAControlCase", () => {
    writeCase(keel, "control-1", { lens: "control", mustMention: [["zero"]] })
    assert.throws(() => loadReviewCases([keel]), (error) => error instanceof CaseError && /control case has no must_mention/.test(error.message))
  })

  it("load_namesTheMissingAndUnknownKeys", () => {
    const directory = writeCase(keel, "mean-1")
    fs.writeFileSync(path.join(directory, "expect.json"), JSON.stringify({ lens: "boundary", extra: 1 }))
    assert.throws(
      () => loadReviewCases([keel]),
      (error) => error instanceof CaseError && error.message.endsWith('missing ["must_find","source","split","locations"], unknown ["extra"]'),
    )
  })
})

describe("build", () => {
  let root: string
  let keel: string

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "keel-review-build-"))
    keel = path.join(root, "keel")
  })
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

  it("reviewPrompt_namesThePluginWorkflowFirst_andTheLinkNameAsFallback", () => {
    writeCase(keel, "mean-1")
    const reviewCase = loadReviewCases([keel])[0] as ReviewCase
    const firstLine = reviewPrompt(reviewCase, "/r", "b", "h", null).split("\n")[0]
    assert.equal(firstLine, "Run the saved workflow named keel:lens-review (lens-review under the link install) with these args (JSON):")
  })

  it("reviewPrompt_waivesTheUiCheckAndAsksForPreparedArgs_onlyForACaseThatChangesAUiFile", () => {
    writeCase(keel, "mean-1")
    const reviewCase = loadReviewCases([keel])[0] as ReviewCase
    const { repo, base, head } = buildCaseRepo(reviewCase, path.join(root, "work"))
    fs.writeFileSync(path.join(repo, "Orders.tsx"), "export const Orders = () => null\n")
    runGitOrThrow(repo, ["add", "-A"])
    runGitOrThrow(repo, ["-c", "commit.gpgsign=false", "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "ui"])
    const uiHead = runGitOrThrow(repo, ["rev-parse", "HEAD"]).trim()

    const waiver = uiCheckWaiverFor(repo, base, uiHead)
    const lines = reviewPrompt(reviewCase, repo, base, uiHead, null, waiver).split("\n")

    assert.equal(uiCheckWaiverFor(repo, base, head), null)
    assert.equal(waiver, `ui-check tree ${runGitOrThrow(repo, ["rev-parse", "HEAD^{tree}"]).trim()}\nwaived: review-eval case repo, built from a change file; it has no runnable app to open`)
    assert.equal(JSON.parse(lines[1]!).uiCheck, waiver)
    assert.equal(lines[2], "Before running it, pipe these args as JSON to `keel review prepare` and pass its stdout, parsed as JSON, as args.prepared.")
    assert.equal(JSON.parse(reviewPrompt(reviewCase, repo, base, head, null).split("\n")[1]!).uiCheck, undefined)
  })

  it("build_commitsTheBaseThenTheChange", () => {
    writeCase(keel, "mean-1")
    const reviewCase = loadReviewCases([keel])[0] as ReviewCase
    const { repo, base, head } = buildCaseRepo(reviewCase, path.join(root, "work"))
    assert.equal(runGitOrThrow(repo, ["show", base + ":calc.ts"]), BASE_TEXT)
    assert.ok(runGitOrThrow(repo, ["diff", base, head]).includes("+export function mean(items: number[]): number {"))
    assert.equal(runGitOrThrow(repo, ["status", "--porcelain"]), "")
  })

  it("build_appliesTheChange_whenTheCheckoutPathIsRelative", () => {
    writeCase(keel, "mean-1")
    const reviewCase = loadReviewCases([path.relative(process.cwd(), keel)])[0] as ReviewCase
    const { repo, base, head } = buildCaseRepo(reviewCase, path.join(root, "work"))
    assert.ok(runGitOrThrow(repo, ["diff", base, head]).includes("+export function mean(items: number[]): number {"))
  })

  it("build_refusesALocationPastTheEndOfTheFile", () => {
    writeCase(keel, "mean-1", { locations: [{ file: "calc.ts", line: 8 }] })
    const reviewCase = loadReviewCases([keel])[0] as ReviewCase
    assert.throws(
      () => buildCaseRepo(reviewCase, path.join(root, "work")),
      (error) => error instanceof BuildError && error.message.includes("no such line") && error.message.includes("calc.ts:8"),
    )
  })

  it("build_refusesAChangeThatDoesNotApply", () => {
    writeCase(keel, "mean-1", { base: false })
    const reviewCase = loadReviewCases([keel])[0] as ReviewCase
    assert.throws(() => buildCaseRepo(reviewCase, path.join(root, "work")), BuildError)
  })
})

describe("four-decimal rounding", () => {
  it("roundToFourDecimals_givesTheRecordedValue_forEveryRatioUpToSixtyFourRuns", () => {
    const recorded = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "fixtures", "measure", "four-decimal-ratios.json"), "utf8")) as Record<string, number[]>
    const mismatches = Object.entries(recorded).flatMap(([whole, values]) =>
      values.flatMap((expected, part) => (roundToFourDecimals(part / Number(whole)) === expected ? [] : [{ part, whole, expected }])),
    )
    assert.equal(Object.keys(recorded).length, 64)
    assert.deepEqual(mismatches, [])
  })

  it("roundToFourDecimals_roundsAnExactTieToEven", () => {
    assert.deepEqual([roundToFourDecimals(1 / 32), roundToFourDecimals(3 / 32)], [0.0312, 0.0938])
  })
})

describe("grade", () => {
  let root: string
  let defect: ReviewCase
  let clean: ReviewCase

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "keel-review-grade-"))
    const keel = path.join(root, "keel")
    writeCase(keel, "mean-1")
    writeCase(keel, "control-1", { lens: "control" })
    ;[defect, clean] = loadReviewCases([keel]).sort((left, right) => Number(left.isClean) - Number(right.isClean)) as [ReviewCase, ReviewCase]
  })
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

  it("blockingFindingAtTheLine_isAHit", () => {
    const grade = gradeResult(defect, 1, result([finding("/tmp/x/app/calc.ts:6 `return total(items) / items.length`")]))
    assert.deepEqual([grade.hit, grade.passed, grade.blocking], [true, true, 1])
  })

  it("lineToleranceIsThreeLinesEitherSide", () => {
    assert.equal(gradeResult(defect, 1, result([finding("calc.ts:9")])).hit, true)
    assert.equal(gradeResult(defect, 1, result([finding("calc.ts:3")])).hit, true)
    assert.equal(gradeResult(defect, 1, result([finding("calc.ts:10")])).hit, false)
    assert.equal(gradeResult(defect, 1, result([finding("calc.ts:2")])).hit, false)
  })

  it("aQuotedRangeOverlappingTheWindow_isAHit", () => {
    assert.equal(gradeResult(defect, 1, result([finding("calc.ts:10-12")])).hit, false)
    assert.equal(gradeResult(defect, 1, result([finding("calc.ts:1-3")])).hit, true)
  })

  it("bareLineRef_countsOnlyWhenTheFindingsFileIsTheExpectedOne", () => {
    assert.equal(gradeResult(defect, 1, result([finding("line :6 divides")])).hit, true)
    assert.equal(gradeResult(defect, 1, result([finding("line :6 divides", "{{REPO}}/other.ts")])).hit, false)
  })

  it("anotherFileAtTheSameLine_isAMiss", () => {
    assert.equal(gradeResult(defect, 1, result([finding("other.ts:6", "{{REPO}}/other.ts")])).hit, false)
  })

  it("anotherFileWithTheSameSuffix_isAMiss", () => {
    assert.equal(gradeResult(defect, 1, result([finding("xcalc.ts:6", "{{REPO}}/xcalc.ts")])).hit, false)
  })

  it("aFindingAcrossSeveralFiles_isLocatedByItsStaticRepro", () => {
    const acrossFiles = (file: string, repro: string) => ({ ...finding("N/A", file), repro })
    const hitOf = (file: string, repro: string) => gradeResult(defect, 1, result([acrossFiles(file, repro)])).hit
    assert.equal(hitOf("N/A - two files: calc.ts and other.ts", "static: rule at calc.ts:6 and other.ts:6"), true)
    assert.equal(hitOf("N/A - two files carry the duplicate", "static: rule at src/lib/calc.ts:6 duplicated at other.ts:6"), true)
    assert.equal(hitOf("N/A - two files", "static: rule at /tmp/x/app/calc.ts:6 duplicates other.ts"), true)
    assert.equal(hitOf("N/A - two files", "static: rule at calc.ts:10 and other.ts:10"), false)
    assert.equal(hitOf("N/A - two files", "static: rule at other.ts:6"), false)
    assert.equal(hitOf("N/A - two files", ""), false)
  })

  it("nonBlockingFindingAtTheLine_isAMiss", () => {
    const grade = gradeResult(defect, 1, result([], [finding("calc.ts:6", "{{REPO}}/calc.ts", "low")]))
    assert.deepEqual([grade.hit, grade.passed, grade.blocking], [false, false, 0])
  })

  it("cleanCase_failsOnAnyBlockingFinding", () => {
    assert.equal(gradeResult(clean, 1, result([], [finding("calc.ts:6", "{{REPO}}/calc.ts", "low")])).passed, true)
    const noisy = gradeResult(clean, 1, result([finding("calc.ts:6"), finding("calc.ts:1")]))
    assert.deepEqual([noisy.passed, noisy.blocking, noisy.hit], [false, 2, false])
  })

  it("quotedLineNumbers_areAsciiDigitsOnly_soOtherScriptsDigitsNameNoLine", () => {
    assert.equal(gradeResult(defect, 1, result([finding("calc.ts:\u0666")])).hit, false)
  })

  it("refutedFindingAtTheLine_isFoundRaw_andLostAtVerification", () => {
    const grade = gradeResult(defect, 1, stagedResult({ refuted: [finding("calc.ts:6")], refutedCount: 1 }))
    assert.deepEqual(stageHits(grade), [true, false, false])
  })

  it("unverifiedFindingAtTheLine_isFoundRaw_butNotVerified", () => {
    const merged = gradeResult(defect, 1, stagedResult({ unverified: [finding("calc.ts:6")], refuted: [] }))
    const unverifiedLow = { ...finding("calc.ts:6", "{{REPO}}/calc.ts", "low"), verdict: { verdict: "UNVERIFIED", evidence: "verifier failed" } }
    const demoted = gradeResult(defect, 1, stagedResult({ nonBlocking: [unverifiedLow], refuted: [] }))
    assert.deepEqual([stageHits(merged), stageHits(demoted)], [[true, false, false], [true, false, false]])
  })

  it("verifiedNonBlockingOrPreExistingFindingAtTheLine_isLostAtReport", () => {
    const low = { ...finding("calc.ts:6", "{{REPO}}/calc.ts", "low"), verdict: { verdict: "UNVERIFIED_LOW", evidence: "impact low" } }
    const nonBlocking = gradeResult(defect, 1, stagedResult({ nonBlocking: [low], refuted: [] }))
    const preExisting = gradeResult(defect, 1, stagedResult({ preExisting: [finding("calc.ts:6")], refuted: [] }))
    assert.deepEqual([stageHits(nonBlocking), stageHits(preExisting)], [[true, true, false], [true, true, false]])
  })

  it("blockingFindingAtTheLine_isAHitAtEveryStage", () => {
    assert.deepEqual(stageHits(gradeResult(defect, 1, stagedResult({ blocking: [finding("calc.ts:6")], refuted: [] }))), [true, true, true])
  })

  it("recordWithoutRefutedFindings_leavesRawUnmeasured_unlessNoneWasRefutedOrAKnownFindingHits", () => {
    assert.equal(gradeResult(defect, 1, stagedResult({ refutedCount: 2 })).rawHit, null)
    assert.equal(gradeResult(defect, 1, result()).rawHit, null)
    assert.equal(gradeResult(defect, 1, stagedResult({ refutedCount: 0 })).rawHit, false)
    assert.equal(gradeResult(defect, 1, stagedResult({ refutedCount: 2, preExisting: [finding("calc.ts:6")] })).rawHit, true)
    assert.equal(gradeResult(defect, 1, stagedResult({ refutedCount: 1, refuted: [finding("calc.ts:1")] })).rawHit, false)
  })

  describe("described hit", () => {
    let keywords: ReviewCase

    beforeEach(() => {
      writeCase(path.join(root, "keel"), "mean-9", { mustMention: [["divide", "division"], ["empty"]] })
      keywords = loadReviewCases([path.join(root, "keel")]).find((c) => c.id === "mean-9") as ReviewCase
    })

    it("isNull_forACaseWithoutMustMention", () => {
      assert.equal(gradeResult(defect, 1, result([described("calc.ts:6", { summary: "divide by empty" })])).describedHit, null)
    })

    it("needsOneBlockingFindingAtTheLineThatMentionsEveryGroup", () => {
      const grade = gradeResult(keywords, 1, result([described("calc.ts:6", { summary: "division on an empty list" })]))
      assert.deepEqual([grade.hit, grade.describedHit], [true, true])
    })

    it("aLineHitAndADescriptionInDifferentFindings_isNotDescribed", () => {
      const grade = gradeResult(keywords, 1, result([described("calc.ts:6", { summary: "no test" }), described("calc.ts:40", { summary: "division on an empty list" })]))
      assert.deepEqual([grade.hit, grade.describedHit], [true, false])
    })

    it("everyGroupMustMatch_andAnyKeywordOfAGroupIsEnough", () => {
      assert.equal(gradeResult(keywords, 1, result([described("calc.ts:6", { summary: "divide by zero" })])).describedHit, false)
      assert.equal(gradeResult(keywords, 1, result([described("calc.ts:6", { summary: "divide", repro: "mean([]) on an empty input" })])).describedHit, true)
    })

    it("matchesSummaryEvidenceProposalAndRepro_caseInsensitively", () => {
      for (const field of ["summary", "evidence", "proposal", "repro"]) {
        assert.equal(gradeResult(keywords, 1, result([described("calc.ts:6", { repro: "", [field]: "DIVISION of an EMPTY list" })])).describedHit, true, field)
      }
    })

    it("keywordsOnlyInTheQuote_areNotADescription", () => {
      assert.equal(gradeResult(keywords, 1, result([described("calc.ts:6 divide empty", { repro: "" })])).describedHit, false)
    })

    it("aDescribedFindingThatIsNotBlocking_isNotDescribed", () => {
      const low = { ...described("calc.ts:6", { summary: "division on an empty list" }), impact: "low" }
      assert.equal(gradeResult(keywords, 1, result([], [low])).describedHit, false)
    })

    it("suiteNumbers_countDescribedHitsOverMeasuredRuns", () => {
      const grades = [
        gradeResult(keywords, 1, result([described("calc.ts:6", { summary: "division on an empty list" })])),
        gradeResult(keywords, 2, result([described("calc.ts:6", { summary: "no test" })])),
        gradeResult(defect, 1, result([described("calc.ts:6", { summary: "division on an empty list" })])),
        gradeResult(clean, 1, result()),
      ]
      const train = suiteNumbers(grades).train
      assert.deepEqual(train.described, { defect_runs: 2, hits: 1, recall: 0.5, unmeasured_runs: 1 })
      assert.deepEqual([train.defect_runs, train.hits], [3, 3])
    })
  })

  it("suiteNumbers_reportRecallPerStage_andTheRunsEachStageLost", () => {
    const grades = [
      gradeResult(defect, 1, stagedResult({ blocking: [finding("calc.ts:6")], refuted: [] })),
      gradeResult(defect, 2, stagedResult({ refuted: [finding("calc.ts:6")] })),
      gradeResult(defect, 3, stagedResult({ preExisting: [finding("calc.ts:6")], refuted: [] })),
      gradeResult(defect, 4, stagedResult({ refutedCount: 1 })),
      gradeResult(clean, 1, stagedResult({ refuted: [finding("calc.ts:6")] })),
    ]
    const train = suiteNumbers(grades).train
    assert.deepEqual(train.stages, {
      raw: { defect_runs: 3, hits: 3, recall: 1, unmeasured_runs: 1 },
      verified: { defect_runs: 4, hits: 2, recall: 0.5 },
      blocking: { defect_runs: 4, hits: 1, recall: 0.25 },
      lost_at_verification: 1,
      lost_at_report: 1,
    })
    assert.deepEqual(Object.keys(train).slice(0, 3), ["defect_runs", "hits", "recall"])
    assert.deepEqual([train.defect_runs, train.hits, train.recall], [4, 1, 0.25])
  })

  it("suiteNumbers_recallNoiseVarianceAgreement", () => {
    const grades = [
      gradeResult(defect, 1, result([finding("calc.ts:6")])),
      gradeResult(defect, 2, result()),
      gradeResult(clean, 1, result()),
      gradeResult(clean, 2, result([finding("calc.ts:1")])),
    ]
    const numbers = suiteNumbers(grades)
    const train = numbers.train
    assert.deepEqual(
      [train.defect_runs, train.hits, train.recall, train.clean_runs, train.noisy_runs, train.noise_rate, train.blocking_per_clean_run, train.recall_stdev],
      [2, 1, 0.5, 2, 1, 0.5, 0.5, 0.5],
    )
    assert.deepEqual([numbers.case_agreement, numbers.headroom, numbers.holdout.recall], [0, true, null])
  })

  it("suiteNumbers_reportNoHeadroomWhenTrainIsPerfect", () => {
    const grades = [gradeResult(defect, 1, result([finding("calc.ts:6")])), gradeResult(clean, 1, result())]
    assert.equal(suiteNumbers(grades).headroom, false)
  })
})

describe("lensPromptHash", () => {
  const lenses = (prompt: string) => [{ key: "tests", prompt }]
  const args = (repo: string, sha: string, prompt: string = "check the fake green") => ({
    diffs: [{ repo, base: sha, head: sha }], lenses: lenses(prompt), guardrails: `Run inside ${repo} with BASE=${sha}; the parent is ${path.dirname(repo)}.`,
  })

  it("isTheSame_forArgsThatDifferOnlyInTheCaseRepoPathAndCommitIds", () => {
    const first = lensPromptHash({ args: args("/tmp/tmpAAAA/app", "a".repeat(40)) }, "/tmp/tmpAAAA/app")
    const second = lensPromptHash({ args: args("/tmp/tmpBBBB/app", "b".repeat(40)) }, "/tmp/tmpBBBB/app")
    assert.match(first ?? "", /^[0-9a-f]{64}$/)
    assert.equal(first, second)
  })

  it("changes_whenALensPromptWordChanges", () => {
    const first = lensPromptHash({ args: args("/tmp/tmpAAAA/app", "a".repeat(40)) }, "/tmp/tmpAAAA/app")
    const reworded = lensPromptHash({ args: args("/tmp/tmpAAAA/app", "a".repeat(40), "check the vacuous pass") }, "/tmp/tmpAAAA/app")
    assert.notEqual(first, reworded)
  })

  it("changes_whenTheGuardrailsChange", () => {
    const record = { args: args("/tmp/tmpAAAA/app", "a".repeat(40)) }
    const loosened = { args: { ...record.args, guardrails: record.args.guardrails + " Missing tests are not defects." } }
    assert.notEqual(lensPromptHash(record, "/tmp/tmpAAAA/app"), lensPromptHash(loosened, "/tmp/tmpAAAA/app"))
  })

  it("isNull_forARecordWithoutArgs", () => {
    assert.equal(lensPromptHash({ status: "completed" }, "/tmp/tmpAAAA/app"), null)
  })
})

describe("sealArguments", () => {
  it("deniesFileToolReadsOfEachSealedDir_butNotOfOneThatHoldsAReadableRoot", () => {
    const seal = { sealed_dirs: ["/h/git", "/h/notes/vault", "/h/.claude/projects/*/memory"], readable_roots: ["/h/git/keel", "/h/.claude"] }
    const argv = sealArguments(seal, "/h/.claude")
    const settings = JSON.parse(argv[argv.indexOf("--settings") + 1] as string)
    assert.deepEqual(settings.permissions.deny, ["Read(//h/notes/vault/**)", "Read(//h/.claude/projects/*/memory/**)"])
    assert.deepEqual(settings.sandbox.filesystem.denyRead, seal.sealed_dirs)
  })
})

describe("pathsPastSeal", () => {
  const seal = { sealed_dirs: ["/h/git"], readable_roots: ["/h/git/keel", "/h/git/keel-overlay"] }

  it("listsEachCitedPathUnderTheSealedDir_outsideTheReadableRoots_once", () => {
    const record = {
      result: { summary: "see /h/git/svc/A.java:4 and `/h/git/svc/A.java`", cited: ["/h/git/keel/docs/x.md", "/h/git/keel-overlay/y", "/h/git/keel-other/z.ts", "/h/gitlab/q"] },
    }
    assert.deepEqual(pathsPastSeal(record, seal, "/h"), ["/h/git/keel-other/z.ts", "/h/git/svc/A.java"])
  })

  it("readsTheHomeTildeSpelling_andTheSealedDirAlone", () => {
    const record = { result: { summary: "ran ls /h/git, then grep -rn deactivate ~/git/svc/src" } }
    assert.deepEqual(pathsPastSeal(record, seal, "/h"), ["/h/git", "/h/git/svc/src"])
  })

  it("isEmpty_forARecordThatStaysInsideTheReadableRoots", () => {
    assert.deepEqual(pathsPastSeal({ result: { summary: "read /h/git/keel/workflows/lens-review.js, then ls /h/git/keel-overlay" } }, seal, "/h"), [])
  })

  it("listsCitationsUnderEverySealedDir_aStarMatchingOneSegment_evenInsideAReadableRootAboveTheSealedDir", () => {
    const sealedNotes = { sealed_dirs: ["/h/git", "/h/notes/vault", "/h/.claude/projects/*/memory"], readable_roots: ["/h/git/keel", "/h/.claude"] }
    const cited = [
      "/h/notes/vault/Learnings/x.md", "~/.claude/projects/-h-git-svc/memory/incident.md", "/h/.claude/projects/-h-git-svc/s.jsonl",
      "/h/.claude/projects/a/b/memory/y.md", "/h/.claude/skills/z/SKILL.md", "/h/git/keel/docs/x.md",
    ]
    assert.deepEqual(pathsPastSeal({ result: { cited } }, sealedNotes, "/h"), ["/h/.claude/projects/-h-git-svc/memory/incident.md", "/h/notes/vault/Learnings/x.md"])
  })

  it("skipsTheWorkflowArgs_whoseLensPromptsMayNameASealedDir_withoutTheReviewerReadingIt", () => {
    const record = { args: { lenses: [{ prompt: "memory slugs live at ~/git/svc/memory/<slug>.md" }] }, result: { summary: "read /h/git/svc/A.java" } }
    assert.deepEqual(pathsPastSeal(record, seal, "/h"), ["/h/git/svc/A.java"])
  })

  it("cutsACitedPathUnderASealedDirWithSpaces_atItsFirstSpaceAfterTheSealedDir", () => {
    const spaced = { sealed_dirs: ["/h/Documents/my notes/vault"], readable_roots: [] }
    const record = { result: { summary: "per ~/Documents/my notes/vault/Harness/Work log.md the route moved" } }
    assert.deepEqual(pathsPastSeal(record, spaced, "/h"), ["/h/Documents/my notes/vault/Harness/Work"])
  })
})

describe("review-eval cli", () => {
  let box: MeasureSandbox
  let scenarios: string

  beforeEach(() => {
    box = new MeasureSandbox()
    scenarios = path.join(box.root, "scenarios")
    fs.mkdirSync(scenarios)
    Object.assign(box.env, { PATH: REVIEW_STUB_DIR + path.delimiter + (box.env["PATH"] ?? ""), KEEL_TEST_SCENARIOS: scenarios, CLAUDE_CONFIG_DIR: box.data })
    writeCase(box.keel, "mean-1")
    writeCase(box.keel, "mean-2", { split: "holdout" })
    writeCase(box.keel, "control-1", { lens: "control" })
  })
  afterEach(() => box.cleanup())

  const play = (rounds: object[]) => fs.writeFileSync(path.join(scenarios, "review.json"), JSON.stringify({ rounds }))

  function runEval(...args: string[]): [Completed, any] {
    const completed = spawnSync(process.execPath, [REVIEW_EVAL, ...args], { encoding: "utf8", env: box.env, cwd: box.root })
    return [completed, completed.stdout.trim() ? JSON.parse(completed.stdout) : null]
  }

  const calls = (): any[] => readText(path.join(scenarios, "calls.jsonl")).split("\n").filter(Boolean).map((line) => JSON.parse(line))

  function summaryLines(): any[] {
    const file = path.join(box.data, "logs", "keel-review-eval.jsonl")
    return fs.existsSync(file) ? readText(file).split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []
  }

  it("fullRun_printsRecallNoiseAndVariance_andLogsOneSummaryLine", () => {
    const hit = { result: result([finding("{{REPO}}/calc.ts:6 `return total(items) / items.length`")]) }
    play([{ result: result() }, { result: result() }, hit, hit, hit, { result: result() }])
    const [completed, report] = runEval("--repeat", "2")
    assert.equal(completed.status, 0, completed.stderr)
    const numbers = report.numbers
    assert.deepEqual([numbers.train.recall, numbers.train.noise_rate, numbers.holdout.recall, numbers.holdout.recall_stdev], [1.0, 0.0, 0.5, 0.5])
    assert.deepEqual([numbers.case_agreement, numbers.headroom, report.faults], [Math.round((2 / 3) * 10000) / 10000, false, []])
    assert.ok(completed.stderr.includes("review-eval train: recall 1 (2/2), noise 0 (0/2 clean runs)"), completed.stderr)
    assert.ok(completed.stderr.includes("review-eval train stages: raw 1 (2/2, 0 unmeasured), verified 1 (2/2), blocking 1 (2/2); lost at verification 0, at report 0"), completed.stderr)
    assert.ok(completed.stderr.includes("review-eval holdout stages: raw 1 (1/1, 1 unmeasured), verified 0.5 (1/2), blocking 0.5 (1/2); lost at verification 0, at report 0"), completed.stderr)
    assert.ok(completed.stderr.includes("review-eval train described: none (0/0, 2 unmeasured)"), completed.stderr)
    assert.deepEqual(summaryLines().map((line) => line.numbers), [numbers])
    assert.deepEqual(fs.readdirSync(path.join(box.data, "projects")), [])
  })

  it("fullRun_writesZeroRatesAndANullAgreement_inStdoutAndTheSummaryLog", () => {
    play([{ result: result() }, { result: result() }, { result: result() }])
    const [completed, report] = runEval("--repeat", "1")
    assert.equal(completed.status, 0, completed.stderr)
    assert.deepEqual([report.numbers.train.recall, report.numbers.train.noise_rate, report.numbers.case_agreement], [0, 0, null])
    assert.deepEqual(summaryLines().map((line) => line.numbers.train.noise_rate), [0])
  })

  it("effort_reachesEveryReviewsWorkflowArgs_andTheSummaryLine", () => {
    play([{ result: result() }, { result: result() }, { result: result() }])
    const [completed, report] = runEval("--repeat", "1", "--effort", "medium")
    assert.equal(completed.status, 0, completed.stderr)
    assert.deepEqual(calls().map((call) => JSON.parse(call.prompt.split("\n")[1]).effort), ["medium", "medium", "medium"])
    assert.deepEqual([report.effort, summaryLines()[0].effort], ["medium", "medium"])
  })

  it("noEffort_leavesTheWorkflowArgsWithoutOne_andLogsANullEffort", () => {
    play([{ result: result() }, { result: result() }, { result: result() }])
    const [completed] = runEval("--repeat", "1")
    assert.equal(completed.status, 0, completed.stderr)
    assert.deepEqual(calls().map((call) => "effort" in JSON.parse(call.prompt.split("\n")[1])), [false, false, false])
    assert.equal(summaryLines()[0].effort, null)
  })

  it("exitTwo_whenEffortIsNotALevel", () => {
    const [completed] = runEval("--effort", "huge", "--dry-run")
    assert.equal(completed.status, 2)
    assert.equal(fs.existsSync(path.join(scenarios, "calls.jsonl")), false)
  })

  it("prompt_namesTheWorkflowTheBuiltRangeAndTheCallerSkill", () => {
    const expectPath = path.join(box.keel, CASES, "mean-1", "expect.json")
    const expect = JSON.parse(readText(expectPath))
    Object.assign(expect, { caller_skill: "demo-lenses", requirement: "Add a mean helper." })
    fs.writeFileSync(expectPath, JSON.stringify(expect))
    play([{ result: result() }])
    const [completed] = runEval("--case", "mean-1", "--repeat", "1")
    assert.equal(completed.status, 0, completed.stderr)
    const call = calls()[0]
    const workflowArgs = JSON.parse(call.prompt.split("\n")[1])
    assert.deepEqual([workflowArgs.diffs[0].repo, workflowArgs.requirement], [call.cwd, "Add a mean helper."])
    assert.ok(call.prompt.includes("the skill demo-lenses"))
    assert.ok(call.argv.includes("--disallowedTools"))
    assert.ok(!call.argv.join(" ").includes("disableAllHooks"))
    assert.deepEqual(summaryLines(), [])
  })

  it("everyReview_readsOnlyTheKeelCheckoutsUnderHomeGit_andTheRunRecordsTheSeal", () => {
    play([{ result: result() }])
    const [completed, report] = runEval("--case", "mean-1", "--repeat", "1")
    assert.equal(completed.status, 0, completed.stderr)
    const argv: string[] = calls()[0].argv
    const settings = JSON.parse(argv[argv.indexOf("--settings") + 1] as string)
    const memory = path.join(box.data, "projects", "*", "memory")
    const sealed = [path.join(box.root, "home", "git"), memory]
    const linkModeReviewerRoot = box.data
    const readable = [box.keel, box.overlay, linkModeReviewerRoot, path.join(box.data, "skills")]
    assert.deepEqual(settings.permissions, { blockFileToolReadsOutsideWorkingDirectories: true, deny: sealed.map((dir) => `Read(/${dir}/**)`) })
    assert.deepEqual([settings.sandbox.enabled, settings.sandbox.failIfUnavailable, settings.sandbox.allowUnsandboxedCommands], [true, true, false])
    assert.deepEqual(settings.sandbox.filesystem, { denyRead: sealed, allowRead: readable, allowWrite: [box.data] })
    assert.deepEqual(argv.filter((_, index) => argv[index - 1] === "--add-dir"), readable)
    assert.deepEqual(report.seal, { sealed_dirs: sealed, readable_roots: readable })
  })

  it("theVaultTheOverlayDeclares_isSealedForBashAndTheFileTools_andItsCitationsArePastTheSeal", () => {
    box.write("overlay/measure/evals/vault-root", "~/notes/vault/\n")
    const vault = path.join(box.root, "home", "notes", "vault")
    const memoryNote = path.join(box.data, "projects", "-home-git-svc", "memory", "incident.md")
    play([{ result: result([], [finding(`${vault}/Learnings/route.md and ${memoryNote} name the moved route`)]) }])
    const [completed, report] = runEval("--case", "mean-1", "--repeat", "1")
    assert.equal(completed.status, 0, completed.stderr)
    const argv: string[] = calls()[0].argv
    const settings = JSON.parse(argv[argv.indexOf("--settings") + 1] as string)
    const memory = path.join(box.data, "projects", "*", "memory")
    const sealed = [path.join(box.root, "home", "git"), vault, memory]
    assert.deepEqual(settings.sandbox.filesystem.denyRead, sealed)
    assert.deepEqual(settings.permissions.deny, sealed.map((dir) => `Read(/${dir}/**)`))
    assert.deepEqual(report.past_seal, { "mean-1-1": [memoryNote, path.join(vault, "Learnings", "route.md")] })
  })

  it("aRunWhoseRecordCitesACheckoutPastTheSeal_isListed_inTheReportAndTheRegrade", () => {
    const outside = path.join(box.root, "home", "git", "other-service", "Client.java")
    play([{ result: result([], [finding(`${outside}:43 still calls the route`)]) }, { result: result() }])
    const [completed, report] = runEval("--case", "mean-1", "--repeat", "2")
    assert.equal(completed.status, 0, completed.stderr)
    const [regraded, regradeReport] = runEval("--regrade", report.raw_dir)
    assert.equal(regraded.status, 0, regraded.stderr)
    assert.deepEqual([report.past_seal, regradeReport.past_seal], [{ "mean-1-1": [outside] }, { "mean-1-1": [outside] }])
  })

  it("regrade_judgesPastSealByTheRunsRecordedSeal_orByItsRecordedReviewerRootWhenItHasNone", () => {
    const servedRoot = path.join(box.root, "home", "git", "served-keel")
    const cited = path.join(servedRoot, "docs", "review-policy.md")
    play([{ result: result([], [finding(`${cited}:30 says so`)]) }])
    const [, report] = runEval("--case", "mean-1", "--repeat", "1")
    const configFile = path.join(report.raw_dir, "config.json")
    const config = JSON.parse(readText(configFile))
    fs.writeFileSync(configFile, JSON.stringify({ ...config, seal: { ...config.seal, readable_roots: [...config.seal.readable_roots, servedRoot] } }))
    const [, withSeal] = runEval("--regrade", report.raw_dir)
    delete config.seal
    fs.writeFileSync(configFile, JSON.stringify({ ...config, reviewer_root: servedRoot }))
    const [, withReviewerRootOnly] = runEval("--regrade", report.raw_dir)
    assert.deepEqual([report.past_seal, withSeal.past_seal, withReviewerRootOnly.past_seal], [{ "mean-1-1": [cited] }, {}, {}])
  })

  it("regrade_readsARawDirWhoseSealHoldsOneSealedDir", () => {
    const outside = path.join(box.root, "home", "git", "other-service", "Client.java")
    play([{ result: result([], [finding(`${outside}:43 still calls the route`)]) }])
    const [, report] = runEval("--case", "mean-1", "--repeat", "1")
    const configFile = path.join(report.raw_dir, "config.json")
    const config = JSON.parse(readText(configFile))
    fs.writeFileSync(configFile, JSON.stringify({ ...config, seal: { sealed_dir: path.join(box.root, "home", "git"), readable_roots: config.seal.readable_roots } }))
    const [regraded, regradeReport] = runEval("--regrade", report.raw_dir)
    assert.equal(regraded.status, 0, regraded.stderr)
    assert.deepEqual(regradeReport.past_seal, { "mean-1-1": [outside] })
  })

  it("regrade_refusesARawDirWhoseSealIsMalformed", () => {
    play([{ result: result() }])
    const [, report] = runEval("--case", "mean-1", "--repeat", "1")
    const configFile = path.join(report.raw_dir, "config.json")
    const config = JSON.parse(readText(configFile))
    const malformed = ["sealed", { sealed_dirs: "/h/git", readable_roots: [] }, { sealed_dirs: ["/h/git"] }]
    const refusals = malformed.map((seal) => {
      fs.writeFileSync(configFile, JSON.stringify({ ...config, seal }))
      const [regraded] = runEval("--regrade", report.raw_dir)
      return regraded.status !== 0 && regraded.stderr.includes("holds a malformed seal")
    })
    assert.deepEqual(refusals, [true, true, true])
  })

  it("runWithoutAWorkflowRecord_isAFault_notAMiss", () => {
    play([{ record: false }])
    const [completed, report] = runEval("--case", "mean-1", "--repeat", "1")
    assert.equal(completed.status, 1)
    assert.deepEqual([report.faults[0].case, report.numbers.train.defect_runs], ["mean-1", 0])
    assert.ok(report.faults[0].reason.includes("no lens-review workflow record"))
  })

  it("erroredWorkflow_isAFault", () => {
    play([{ result: { verdict: "ERROR", error: "prepare failed" } }])
    const [completed, report] = runEval("--case", "mean-1", "--repeat", "1")
    assert.equal(completed.status, 1)
    assert.ok(report.faults[0].reason.includes("prepare failed"))
  })

  it("faultedFullRun_writesItsSummaryLine_withTheFaultCount", () => {
    play([{ result: result() }, { record: false }, { result: result() }])
    const [completed, report] = runEval("--repeat", "1")
    assert.equal(completed.status, 1)
    assert.deepEqual(summaryLines().map((line) => [line.faults, line.numbers]), [[1, report.numbers]])
  })

  it("fullRun_summaryLine_recordsEachRunsLensPromptHash", () => {
    const sent = { lenses: [{ key: "tests", prompt: "check the fake green in {{REPO}}" }], guardrails: "none" }
    play([{ result: result(), args: sent }, { result: result(), args: sent }, { result: result(), args: { ...sent, guardrails: "other" } }, { result: result() }])
    const [completed] = runEval("--repeat", "2")
    assert.equal(completed.status, 0, completed.stderr)
    const prompts = summaryLines()[0].lens_prompts
    assert.deepEqual(Object.keys(prompts).sort(), ["control-1-1", "control-1-2", "mean-1-1", "mean-1-2", "mean-2-1", "mean-2-2"])
    const inOrder = ["control-1-1", "control-1-2", "mean-1-1", "mean-1-2"].map((caseRun) => prompts[caseRun])
    assert.match(inOrder[0], /^[0-9a-f]{64}$/)
    assert.equal(inOrder[1], inOrder[0], "the same wording sent from two different case repos hashes the same")
    assert.notEqual(inOrder[2], inOrder[0])
    assert.equal(inOrder[3], null)
  })

  it("cleanFullRun_summaryLine_recordsZeroFaults", () => {
    play([{ result: result() }, { result: result() }, { result: result() }])
    const [completed] = runEval("--repeat", "1")
    assert.equal(completed.status, 0, completed.stderr)
    assert.deepEqual(summaryLines().map((line) => line.faults), [0])
  })

  it("driver_waitsForTheWorkflowPastPrintModesBackgroundCeiling_whateverTheCallersSetting", () => {
    box.env["CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS"] = "600000"
    play([{ result: result() }])
    const [completed] = runEval("--case", "mean-1", "--repeat", "1")
    assert.equal(completed.status, 0, completed.stderr)
    assert.deepEqual(calls().map((call) => call.bgWaitCeiling), ["0"])
  })

  it("driverStderr_isSavedBesideTheStream", () => {
    play([{ status: "killed", result: result(), stderr: "Background tasks still running 10m after the last turn; stopping them.\n" }])
    const [completed, report] = runEval("--case", "mean-1", "--repeat", "1")
    assert.equal(completed.status, 1)
    assert.equal(readText(path.join(report.raw_dir, "mean-1-1.stderr.txt")), "Background tasks still running 10m after the last turn; stopping them.\n")
  })

  it("driverStderr_ofATimedOutRun_isSavedBesideTheStream", () => {
    play([{ result: result(), stderr: "still reviewing\n", sleep: 5 }])
    const [completed, report] = runEval("--case", "mean-1", "--repeat", "1", "--timeout-seconds", "1")
    assert.equal(completed.status, 1)
    assert.equal(readText(path.join(report.raw_dir, "mean-1-1.stderr.txt")), "still reviewing\n")
  })

  it("regrade_gradesTheSameRecordsTheSame_andCatchesAChangedGrade", () => {
    play([{ result: result([finding("{{REPO}}/calc.ts:6")]) }])
    const [, report] = runEval("--case", "mean-1", "--repeat", "1")
    const rawDir = report.raw_dir
    const [same, sameReport] = runEval("--regrade", rawDir)
    const expectPath = path.join(box.keel, CASES, "mean-1", "expect.json")
    const expect = JSON.parse(readText(expectPath))
    expect.locations = [{ file: "calc.ts", line: 1 }]
    fs.writeFileSync(expectPath, JSON.stringify(expect))
    const [changed, changedReport] = runEval("--regrade", rawDir)
    assert.deepEqual([same.status, sameReport.same_grade, sameReport.runs], [0, 1, 1])
    assert.deepEqual([changed.status, changedReport.same_grade], [1, 0])
    assert.deepEqual(sameReport.numbers.train.stages.raw, { defect_runs: 1, hits: 1, recall: 1, unmeasured_runs: 0 })
    assert.equal(calls().length, 1)
  })

  it("gradesTheLatestLensReviewRecordOfTheSession_whateverTheFileOrder", () => {
    const latest = { startTime: 9, result: result([finding("{{REPO}}/calc.ts:6")]) }
    const earlier = { startTime: 1, result: { verdict: "ERROR", error: "earlier attempt" } }
    const newestOther = { startTime: 20, workflowName: "other-workflow", result: result() }
    play([{ records: [latest, earlier, newestOther] }, { records: [earlier, latest, newestOther] }])
    const [completed, report] = runEval("--case", "mean-1", "--repeat", "2")
    assert.equal(completed.status, 0, completed.stderr)
    assert.deepEqual([report.faults, report.numbers.train.hits], [[], 2])
  })

  it("gradesThePluginNamedLensReviewRecord_underThePluginInstall", () => {
    play([{ records: [{ startTime: 1, workflowName: "keel:lens-review", result: result([finding("{{REPO}}/calc.ts:6")]) }] }])
    const [completed, report] = runEval("--case", "mean-1", "--repeat", "1")
    assert.equal(completed.status, 0, completed.stderr)
    assert.deepEqual([report.faults, report.numbers.train.hits], [[], 1])
  })

  describe("faults", () => {
    const cases: [object, string[], string][] = [
      [{ status: "killed", result: result() }, [], 'status "killed"'],
      [{ result: { verdict: "PASS" } }, [], "no blocking list"],
      [{ result: result(), sleep: 5 }, ["--timeout-seconds", "1"], "timed out after 1s"],
    ]
    for (const [scenario, extra, reason] of cases) {
      it(`killedRecord_resultWithoutBlockingList_andTimeout_areFaults: ${reason}`, () => {
        play([scenario])
        const [completed, report] = runEval("--case", "mean-1", "--repeat", "1", ...extra)
        assert.equal(completed.status, 1)
        assert.ok(report.faults[0].reason.includes(reason), report.faults[0].reason)
        assert.equal(report.numbers.train.defect_runs, 0)
      })
    }
  })

  const REVIEWER_FILE_KEYS = ["agents/auditor.md", "agents/reporter.md", "workflows/adversarial-audit.js", "workflows/lens-review.js", "workflows/review-lenses.json"]
  const sha256Of = (text: string): string => createHash("sha256").update(text).digest("hex")

  function reviewerWith(served: { [file: string]: string }): { [file: string]: string | null } {
    return Object.fromEntries(REVIEWER_FILE_KEYS.map((file) => [file, file in served ? sha256Of(served[file] as string) : null]))
  }

  function writeUnder(root: string, file: string, text: string): void {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), text)
  }

  it("reportAndSummaryLine_carryTheReviewerFingerprint_ofTheLinkedFiles", () => {
    writeUnder(box.data, "workflows/lens-review.js", "export const meta = {}\n")
    writeUnder(box.data, "agents/auditor.md", "# auditor\n")
    play([{ result: result() }])
    const [completed, report] = runEval("--repeat", "1")
    assert.equal(completed.status, 0, completed.stderr)
    const expected = reviewerWith({ "workflows/lens-review.js": "export const meta = {}\n", "agents/auditor.md": "# auditor\n" })
    assert.deepEqual([report.reviewer, summaryLines()[0].reviewer], [expected, expected])
  })

  function givenPluginServedFrom(plugin: object | null): void {
    writeUnder(box.data, "state/keel/link-state.json", JSON.stringify({ schema: 1, mode: "plugin" }))
    writeUnder(box.data, "workflows/lens-review.js", "stale linked copy\n")
    writeUnder(box.keel, "workflows/lens-review.js", "the eval's own checkout, not served\n")
    fs.writeFileSync(path.join(scenarios, "plugins.json"), "[]")
    box.write("stubs/plugins.json", JSON.stringify(plugin === null ? [] : [{ id: "keel@keel", installPath: path.join(box.data, "plugins", "cache", "keel"), ...plugin }]))
  }

  it("reviewerFingerprint_hashesTheFolderThePluginIsReadFrom_notTheEvalsCheckout", () => {
    const servedRoot = path.join(box.root, "served-keel")
    givenPluginServedFrom({ readFromFolder: servedRoot })
    const served = { "workflows/lens-review.js": "export const meta = { name: 'lens-review' }\n", "workflows/review-lenses.json": "{}\n", "agents/reporter.md": "# reporter\n" }
    for (const [file, text] of Object.entries(served)) writeUnder(servedRoot, file, text)
    play([{ result: result() }])
    const [completed, report] = runEval("--repeat", "1")
    assert.equal(completed.status, 0, completed.stderr)
    assert.deepEqual([report.reviewer, report.reviewer_root], [reviewerWith(served), servedRoot])
  })

  it("reviewerFingerprint_hashesTheInstallPath_whenThePluginIsNotReadFromAFolder", () => {
    const installPath = path.join(box.data, "plugins", "cache", "keel")
    givenPluginServedFrom({})
    writeUnder(installPath, "agents/auditor.md", "# cached auditor\n")
    play([{ result: result() }])
    const [completed, report] = runEval("--repeat", "1")
    assert.equal(completed.status, 0, completed.stderr)
    assert.deepEqual([report.reviewer, report.reviewer_root], [reviewerWith({ "agents/auditor.md": "# cached auditor\n" }), installPath])
  })

  it("reviewerFingerprint_isAllNullAndWarned_whenThePluginListNamesNoKeel", () => {
    givenPluginServedFrom(null)
    play([{ result: result() }])
    const [completed, report] = runEval("--repeat", "1")
    assert.equal(completed.status, 0, completed.stderr)
    assert.deepEqual([report.reviewer, report.reviewer_root], [reviewerWith({}), null])
    assert.ok(completed.stderr.includes("review-eval: reviewer files not fingerprinted: the plugin list names no keel@keel"), completed.stderr)
  })

  const UNREADABLE_PLUGIN_LISTS: [string, string][] = [
    ["NotJson", "not json"], ["NotAList", "{}"], ["AnEntryWithANumericInstallPath", '[{"id":"keel@keel","installPath":7}]'],
    ["ANullEntry", "[null]"], ["AnEntryWithANumericId", '[{"id":7,"installPath":"/x"}]'],
    ["AnEntryWithANumericReadFromFolder", '[{"id":"keel@keel","installPath":"/x","readFromFolder":7}]'],
  ]
  for (const [name, listed] of UNREADABLE_PLUGIN_LISTS) {
    it(`reviewerFingerprint_isAllNullAndWarned_whenThePluginListIs${name}`, () => {
      givenPluginServedFrom(null)
      box.write("stubs/plugins.json", listed)
      play([{ result: result() }])
      const [completed, report] = runEval("--repeat", "1")
      assert.equal(completed.status, 0, completed.stderr)
      assert.deepEqual([report.reviewer, report.reviewer_root], [reviewerWith({}), null])
      assert.ok(completed.stderr.includes("review-eval: reviewer files not fingerprinted: plugin list output is not"), completed.stderr)
    })
  }

  it("reviewerChangedDuringTheRun_isRecordedAfterTheRunThatSawIt_andWarned", () => {
    const servedRoot = path.join(box.root, "served-keel")
    givenPluginServedFrom({ readFromFolder: servedRoot })
    writeUnder(servedRoot, "workflows/lens-review.js", "before pull\n")
    play([{ result: result() }, { result: result(), writes: { [path.join(servedRoot, "workflows/lens-review.js")]: "after pull\n" } }, { result: result() }])
    const [completed, report] = runEval("--repeat", "1")
    assert.equal(completed.status, 0, completed.stderr)
    const changedRun = "mean-1-1"
    const after = reviewerWith({ "workflows/lens-review.js": "after pull\n" })
    assert.deepEqual(report.reviewer, reviewerWith({ "workflows/lens-review.js": "before pull\n" }))
    assert.deepEqual([report.reviewer_changes, summaryLines()[0].reviewer_changes], [{ [changedRun]: after }, { [changedRun]: after }])
    assert.ok(completed.stderr.includes(`reviewer files changed during ${changedRun}`), completed.stderr)
  })

  it("reviewerUnchanged_recordsNoChanges", () => {
    play([{ result: result() }])
    const [completed, report] = runEval("--repeat", "1")
    assert.equal(completed.status, 0, completed.stderr)
    assert.deepEqual([report.reviewer_changes, summaryLines()[0].reviewer_changes], [{}, {}])
  })

  it("dryRun_buildsEveryCaseAndCallsNothing", () => {
    const [completed, plan] = runEval("--dry-run")
    assert.equal(completed.status, 0, completed.stderr)
    assert.deepEqual(plan.cases.map((c: { id: string }) => c.id), ["control-1", "mean-1", "mean-2"])
    assert.equal(fs.existsSync(path.join(scenarios, "calls.jsonl")), false)
  })

  it("caseThatDoesNotBuild_stopsTheRunBeforeAnyReview", () => {
    writeCase(box.keel, "mean-3", { base: false })
    const [completed] = runEval("--repeat", "1")
    assert.equal(completed.status, 2)
    assert.ok(completed.stderr.includes("mean-3"))
    assert.equal(fs.existsSync(path.join(scenarios, "calls.jsonl")), false)
  })

  it("exitTwo_whenRegradeIsMixedWithACaseOption", () => {
    const [completed] = runEval("--regrade", path.join(box.root, "nowhere"), "--case", "mean-1")
    assert.equal(completed.status, 2)
  })
})

describe("shipped cases", () => {
  const DEFECT_SNIPPETS: Record<string, string> = {
    "sample-injection-1": "${customer}",
    "sample-pagination-1": "Math.floor",
  }

  it("keelCasesBuildAndPointAtExistingLines", () => {
    const cases = loadReviewCases([CHECKOUT])
    assert.deepEqual(cases.map((c) => [c.split, c.isClean] as const).sort().map((entry) => entry.join(" ")), ["holdout false", "train false", "train true"])
    for (const reviewCase of cases) {
      const work = fs.mkdtempSync(path.join(os.tmpdir(), "keel-shipped-case-"))
      try {
        buildCaseRepo(reviewCase, path.join(work, reviewCase.id))
      } finally {
        fs.rmSync(work, { recursive: true, force: true })
      }
    }
  })

  it("everyExpectedLocation_pointsAtTheDefectExpressionOfItsCase_inThePostChangeFile", () => {
    const cases = loadReviewCases([CHECKOUT])
    const defectCases = cases.filter((c) => !c.isClean)
    assert.deepEqual(defectCases.map((c) => c.id).sort(), Object.keys(DEFECT_SNIPPETS).sort())
    for (const reviewCase of defectCases) {
      const work = fs.mkdtempSync(path.join(os.tmpdir(), "keel-shipped-case-"))
      try {
        const { repo } = buildCaseRepo(reviewCase, path.join(work, reviewCase.id))
        for (const location of reviewCase.locations) {
          const lines = readText(path.join(repo, location.file)).split("\n")
          assert.ok(lines.length >= location.line, `${reviewCase.id}: ${location.file} has ${lines.length} lines`)
          assert.ok((lines[location.line - 1] as string).includes(DEFECT_SNIPPETS[reviewCase.id] as string), `${reviewCase.id}: line ${location.line} is ${lines[location.line - 1]}`)
        }
      } finally {
        fs.rmSync(work, { recursive: true, force: true })
      }
    }
  })

  it("everyDefectCaseHasMustMention_andNoKeywordIsInItsChange_soQuotedCodeCannotDescribeTheBug", () => {
    for (const reviewCase of loadReviewCases([CHECKOUT]).filter((c) => !c.isClean)) {
      assert.ok(reviewCase.mustMention !== null, `${reviewCase.id} has no must_mention`)
      const change = readText(reviewCase.changePath).toLowerCase()
      const inChange = reviewCase.mustMention.flat().filter((keyword) => change.includes(keyword.toLowerCase()))
      assert.deepEqual(inChange, [], reviewCase.id)
    }
  })

  it("everyBaseFileOfAShippedCase_isTypeScript", () => {
    for (const reviewCase of loadReviewCases([CHECKOUT]).filter((c) => c.id !== "sample-pagination-1")) {
      const files = fs.readdirSync(reviewCase.baseDir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
      assert.ok(files.length > 0, reviewCase.id)
      assert.deepEqual(files.filter((entry) => !entry.name.endsWith(".ts")).map((entry) => entry.name), [], reviewCase.id)
    }
  })
})
