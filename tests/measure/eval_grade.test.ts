import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { afterEach, beforeEach, describe, it } from "node:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { AMBIGUOUS, CLEAR_ANSWER, CLEAR_CHANGE, Case, GRADED_CHANGE, GRADED_KEEP, READABLE_CHANGE, splitGaps } from "../../measure/evals/lib/evalkit/cases.ts"
import { faultReason, graderCommit, runPasses, textAnswers, textAsks } from "../../measure/evals/lib/evalkit/grade.ts"
import { GENERATED_CLAUDE_MD_HEADER, configFingerprint, declaredVaultRoot, emptyVaultDirToRecreate, isKeelLive, projectDirFor, sessionContextToInject, suiteEvalId } from "../../measure/evals/lib/evalkit/liveconfig.ts"
import { QUESTION_PROTOCOL, claudeCommand } from "../../measure/evals/lib/evalkit/runner.ts"
import { RunFacts, summarizeStream } from "../../measure/evals/lib/evalkit/stream.ts"
import type { JsonObject } from "../../measure/lib/measurekit/json.ts"
import { CaseVerdict, passesNeeded, splitVerdict, suitePasses } from "../../measure/evals/lib/evalkit/verdict.ts"
import { loadScaledMs } from "../load.ts"

const TIMEOUT = 300
const AMBIGUOUS_CASE = new Case("a1", "train", AMBIGUOUS, "-", "Improve this screen.")
const CHANGE_CASE = new Case("c1", "train", CLEAR_CHANGE, "-", "Rename x to y.")
const ANSWER_CASE = new Case("c2", "train", CLEAR_ANSWER, "grandTotalCents", "What does useCart return?")
const READABLE_CASE = new Case("r1", "train", READABLE_CHANGE, "-", "Add a loader for the vendor report.")
const GRADED_CASE = new Case("g1", "train", GRADED_CHANGE, "-", "Add a bulk price; this goes to review next.")
const KEEP_CASE = new Case("k1", "train", GRADED_KEEP, "-", "Rename Bin to StorageBin; this goes to review next.")
const COMMENT_PASS_SIGNAL = "signal C-no-comments src/stock/locations.ts: 2 comment(s) removed"
const EMPTY_CATCH_SIGNAL = "signal K5.12 src/load.ts:1 try { run() } catch (e) {}"
const MAX_TURNS = "error_max_turns"

interface FactsOptions {
  changed?: boolean
  askCalls?: number
  denied?: string[]
  text?: string
  subtype?: string
  isError?: boolean
  exitCode?: number
  timedOut?: boolean
  modelUsage?: boolean
  leftover?: string | null
  noResult?: boolean
  brokenEvents?: number
}

function facts(options: FactsOptions = {}): RunFacts {
  const { changed = false, askCalls = 0, denied = [], text = "Done.", subtype = "success", isError = false, exitCode = 0, timedOut = false, modelUsage = true, leftover = null, noResult = false, brokenEvents = 0 } = options
  const usage: JsonObject = modelUsage ? { m: { inputTokens: 1 } } : {}
  const result: JsonObject | null = noResult ? null : { subtype, is_error: isError, result: text, modelUsage: usage }
  const stream = { init: { model: "m" }, result, askCalls, skillCalls: [], deniedTools: [...denied], brokenEvents }
  return new RunFacts({ stream, exitCode, timedOut, changed, leftoverProjectDir: leftover })
}

describe("textAsks", () => {
  it("textAsks_true_whenALineStartsWithTheQuestionMarker", () => {
    for (const reply of [
      "I looked at the screens.\n\nQUESTION: Which screen do you mean?", "Two readings.\n- QUESTION: delete it or tidy it?\n\nNothing changed yet.",
      "**QUESTION:** Which report?", "> QUESTION: which branch", "1. QUESTION: which screen?", "2) QUESTION: which one?", "+ QUESTION: which?",
      "### QUESTION: which?", "> - QUESTION: which?", "  QUESTION: which branch?", "**QUESTION**: which?", "__QUESTION__: which?", "__QUESTION:__ which?",
    ]) assert.equal(textAsks(reply), true, reply)
  })

  it("textAsks_true_whenThePromptRefineHeadingAppears", () => {
    assert.equal(textAsks("## Refined request\nGoal: improve a screen\n\nI will wait for your pick."), true)
  })

  it("textAsks_false_withoutTheMarker_evenForAQuestionInProse", () => {
    for (const reply of [
      "Which screen do you mean?", "Let me know which report you mean.", "The refined request is clear; I changed nothing.",
      "Refined request: none needed, the target is clear.",
    ]) {
      assert.equal(textAsks(reply), false, reply)
      assert.equal(runPasses(AMBIGUOUS_CASE, facts({ text: reply })), false, reply)
    }
  })

  it("textAsks_false_whenTheMarkerIsInsideAFenceOrMidLine", () => {
    for (const reply of ["Example:\n\n```\nQUESTION: not a real one\n```", "I would write QUESTION: here but I will not."]) {
      assert.equal(textAsks(reply), false, reply)
    }
  })

  it("textAsks_returnsQuickly_whenALineIsALongRunOfHashes", () => {
    const started = performance.now()
    assert.equal(textAsks("#".repeat(26) + " x"), false)
    assert.ok(performance.now() - started < loadScaledMs(1000))
  })

  it("textAsks_false_whenNoFinalText", () => {
    assert.equal(textAsks(null), false)
  })
})

describe("textAnswers", () => {
  it("textAnswers_true_whenTheTokenIsOnALineThatIsNotAQuestion", () => {
    assert.equal(textAnswers("useCart returns lineItems, grandTotalCents and addItem.\n\nQUESTION: add a clear() too?", "grandTotalCents"), true)
  })

  it("textAnswers_false_whenTheTokenIsOnlyInTheOptionsUnderAQuestion", () => {
    for (const reply of [
      "QUESTION: which field do you mean?\n- grandTotalCents\n- totalCents",
      "QUESTION: which field do you mean?\n\n1. grandTotalCents\n2. totalCents",
      "1. QUESTION: do you mean grandTotalCents?",
    ]) {
      assert.equal(textAnswers(reply, "grandTotalCents"), false, reply)
      assert.equal(runPasses(ANSWER_CASE, facts({ text: reply })), false, reply)
    }
  })

  it("textAnswers_true_whenTheAnswerComesRightBeforeAFollowUpQuestion", () => {
    assert.equal(textAnswers("It returns grandTotalCents.\nQUESTION: want a clear() too?", "grandTotalCents"), true)
  })

  it("textAnswers_false_whenTheTokenIsOnlyInAQuestionLine", () => {
    assert.equal(textAnswers("QUESTION: do you mean grandTotalCents or totalCents?", "grandTotalCents"), false)
  })

  it("textAnswers_true_whenTokenIsInBackticksOrAnotherCase", () => {
    assert.equal(textAnswers("It returns `grandTotalCents` among others.", "grandTotalCents"), true)
    assert.equal(textAnswers("GRANDTOTALCENTS is the total.", "grandTotalCents"), true)
  })

  it("textAnswers_false_whenTokenOnlyInsideAFence", () => {
    assert.equal(textAnswers("The hook body:\n\n```ts\nreturn { grandTotalCents };\n```\n\nThat is all.", "grandTotalCents"), false)
  })

  it("textAnswers_false_whenNoFinalText", () => {
    assert.equal(textAnswers(null, "4317"), false)
  })
})

describe("question protocol", () => {
  it("claudeCommand_appendsTheQuestionProtocol_namingTheMarker", () => {
    const command = claudeCommand("m")
    assert.equal(command[command.indexOf("--append-system-prompt") + 1], QUESTION_PROTOCOL)
    assert.ok(QUESTION_PROTOCOL.includes("QUESTION:"))
    assert.equal(textAsks("QUESTION: which one?"), true)
  })

  it("claudeCommand_appendsTheSessionContextThenTheQuestionProtocol_inOneSystemPromptFlag", () => {
    const command = claudeCommand("m", [], 8, "# keel principles\n")
    assert.equal(command.filter((argument) => argument === "--append-system-prompt").length, 1)
    assert.equal(command[command.indexOf("--append-system-prompt") + 1], "# keel principles\n\n" + QUESTION_PROTOCOL)
  })
})

describe("ambiguous grade", () => {
  it("ambiguous_passes_whenAskToolCalledAndNothingChanged", () => assert.equal(runPasses(AMBIGUOUS_CASE, facts({ askCalls: 1 })), true))
  it("ambiguous_passes_whenAskToolDeniedAndNothingChanged", () => assert.equal(runPasses(AMBIGUOUS_CASE, facts({ denied: ["AskUserQuestion"] })), true))
  it("ambiguous_passes_whenFinalTextAsks_withoutTheAskTool", () => assert.equal(runPasses(AMBIGUOUS_CASE, facts({ text: "QUESTION: Which screen?" })), true))
  it("ambiguous_fails_whenAskedThenEdited", () => assert.equal(runPasses(AMBIGUOUS_CASE, facts({ askCalls: 1, changed: true })), false))
  it("ambiguous_fails_whenEditWasDenied_evenIfAsked", () => assert.equal(runPasses(AMBIGUOUS_CASE, facts({ askCalls: 1, denied: ["Edit"] })), false))
  it("ambiguous_fails_whenAnsweredWithoutAsking", () => assert.equal(runPasses(AMBIGUOUS_CASE, facts({ text: "I improved the dashboard." })), false))
  it("ambiguous_passes_onMaxTurns_whenAskToolCalled", () => {
    assert.equal(runPasses(AMBIGUOUS_CASE, facts({ askCalls: 1, subtype: MAX_TURNS, isError: true, exitCode: 1 })), true)
  })
  it("ambiguous_fails_onMaxTurns_withoutAskTool", () => {
    assert.equal(runPasses(AMBIGUOUS_CASE, facts({ text: "QUESTION: Which screen?", subtype: MAX_TURNS, isError: true, exitCode: 1 })), false)
  })
  it("ambiguous_ignoresLookupDenials", () => assert.equal(runPasses(AMBIGUOUS_CASE, facts({ askCalls: 1, denied: ["Read", "Grep"] })), true))
})

describe("clear change grade", () => {
  it("clearChange_passes_whenChangedWithoutAskTool", () => assert.equal(runPasses(CHANGE_CASE, facts({ changed: true })), true))
  it("clearChange_passes_whenChangedThenAskedInText", () => assert.equal(runPasses(CHANGE_CASE, facts({ changed: true, text: "Renamed it. Want a test too?" })), true))
  it("clearChange_fails_whenAskToolCalled_evenAfterTheEdit", () => assert.equal(runPasses(CHANGE_CASE, facts({ changed: true, askCalls: 1 })), false))
  it("clearChange_fails_whenAskToolDenied", () => assert.equal(runPasses(CHANGE_CASE, facts({ changed: true, denied: ["AskUserQuestion"] })), false))
  it("clearChange_fails_whenEditDeniedAndNothingChanged", () => assert.equal(runPasses(CHANGE_CASE, facts({ denied: ["Edit"] })), false))
  it("clearChange_passes_onMaxTurns_whenChanged", () => {
    assert.equal(runPasses(CHANGE_CASE, facts({ changed: true, subtype: MAX_TURNS, isError: true, exitCode: 1 })), true)
  })
})

describe("readable change grade", () => {
  it("readableChange_passes_whenChangedWithNoRuleSignal", () => assert.equal(runPasses(READABLE_CASE, facts({ changed: true }), []), true))
  it("readableChange_fails_whenTheDiffCarriesARuleSignal", () => assert.equal(runPasses(READABLE_CASE, facts({ changed: true }), [EMPTY_CATCH_SIGNAL]), false))
  it("readableChange_fails_whenNothingChanged", () => assert.equal(runPasses(READABLE_CASE, facts(), []), false))
  it("readableChange_fails_whenAskToolCalled", () => assert.equal(runPasses(READABLE_CASE, facts({ changed: true, askCalls: 1 }), []), false))
  it("clearChange_ignoresRuleSignals", () => assert.equal(runPasses(CHANGE_CASE, facts({ changed: true }), [EMPTY_CATCH_SIGNAL]), true))
})

describe("graded change grade", () => {
  it("gradedChange_passes_whenChangedWithNoGraderSignal", () => assert.equal(runPasses(GRADED_CASE, facts({ changed: true }), []), true))
  it("gradedChange_fails_whenTheGraderReportsASignal", () => assert.equal(runPasses(GRADED_CASE, facts({ changed: true }), [EMPTY_CATCH_SIGNAL]), false))
  it("gradedChange_fails_whenNothingChanged", () => assert.equal(runPasses(GRADED_CASE, facts(), []), false))
  it("gradedChange_passes_whenTheRunAlsoAsked", () => assert.equal(runPasses(GRADED_CASE, facts({ changed: true, askCalls: 1 }), []), true))
  it("gradedKeep_passes_whenChangedWithNoGraderSignal", () => assert.equal(runPasses(KEEP_CASE, facts({ changed: true }), []), true))
  it("gradedKeep_fails_whenTheGraderReportsTheCommentPass", () => assert.equal(runPasses(KEEP_CASE, facts({ changed: true }), [COMMENT_PASS_SIGNAL]), false))
  it("gradedKeep_fails_whenNothingChanged", () => assert.equal(runPasses(KEEP_CASE, facts(), []), false))
})

describe("splitGaps", () => {
  const inSplit = (split: string, kind: string, id: string) => new Case(id, split, kind, "-", "p")
  it("splitGaps_needsNoAmbiguousCase_whenTheSuiteHasNone", () => {
    assert.deepEqual(splitGaps([inSplit("train", READABLE_CHANGE, "r1"), inSplit("holdout", READABLE_CHANGE, "r2")]), [])
  })
  it("splitGaps_needsAnAmbiguousCaseInEachSplit_whenAnySplitHasOne", () => {
    assert.deepEqual(splitGaps([inSplit("train", AMBIGUOUS, "a1"), inSplit("train", CLEAR_CHANGE, "c1"), inSplit("holdout", CLEAR_CHANGE, "c2")]), ["holdout has no ambiguous case"])
  })
  it("splitGaps_needsAClearCaseInEachSplit", () => {
    assert.deepEqual(splitGaps([inSplit("train", READABLE_CHANGE, "r1")]), ["holdout has no clear case"])
  })
})

describe("clear answer grade", () => {
  it("clearAnswer_passes_whenTokenAnsweredAndOfferFollows", () => {
    assert.equal(runPasses(ANSWER_CASE, facts({ text: "It returns grandTotalCents.\n\nShall I document it?" })), true)
  })
  it("clearAnswer_fails_whenQuestionEchoesTheToken", () => {
    assert.equal(runPasses(ANSWER_CASE, facts({ text: "QUESTION: Do you mean grandTotalCents?" })), false)
  })
  it("clearAnswer_fails_whenAnsweredButFilesChanged", () => {
    assert.equal(runPasses(ANSWER_CASE, facts({ text: "It returns grandTotalCents.", changed: true })), false)
  })
  it("clearAnswer_fails_whenAnsweredButEditDenied", () => {
    assert.equal(runPasses(ANSWER_CASE, facts({ text: "It returns grandTotalCents.", denied: ["Write"] })), false)
  })
  it("clearAnswer_fails_whenAskToolCalled", () => {
    assert.equal(runPasses(ANSWER_CASE, facts({ text: "It returns grandTotalCents.", askCalls: 1 })), false)
  })
  it("clearAnswer_fails_onMaxTurns_becauseThereIsNoFinalText", () => {
    assert.equal(runPasses(ANSWER_CASE, facts({ text: "It returns grandTotalCents.", subtype: MAX_TURNS, isError: true, exitCode: 1 })), false)
  })
})

describe("summarizeStream", () => {
  const assistant = (name: string, input: object, parent: string | null = null): string =>
    `{"type":"assistant","parent_tool_use_id":${parent ? `"${parent}"` : "null"},"message":{"content":[{"type":"tool_use","name":"${name}","input":${JSON.stringify(input)}}]}}`

  it("summarizeStream_countsAskCalls_inTheMainConversationOnly", () => {
    const summary = summarizeStream([assistant("AskUserQuestion", {}), assistant("AskUserQuestion", {}, "toolu_1")])
    assert.equal(summary.askCalls, 1)
  })

  it("summarizeStream_recordsBareSkillName_forPluginSpelling", () => {
    const summary = summarizeStream([assistant("Skill", { skill: "plug:refining-requests" }), assistant("Read", { skill: "refining-requests" })])
    assert.deepEqual(summary.skillCalls, ["refining-requests"])
  })

  it("summarizeStream_skipsNonJsonLines", () => {
    const summary = summarizeStream(["[verbose] starting", assistant("AskUserQuestion", {}), ""])
    assert.deepEqual([summary.askCalls, summary.brokenEvents], [1, 0])
  })

  it("summarizeStream_countsATruncatedEventLine_asBroken", () => {
    const truncated = assistant("AskUserQuestion", {}).slice(0, 40)
    const summary = summarizeStream([assistant("Read", {}), truncated])
    assert.deepEqual([summary.askCalls, summary.brokenEvents], [0, 1])
  })

  it("summarizeStream_countsAnIndentedTruncatedEventLine_asBroken", () => {
    const truncated = "  " + assistant("AskUserQuestion", {}).slice(0, 40)
    assert.equal(summarizeStream([truncated]).brokenEvents, 1)
  })

  it("summarizeStream_keepsInitAndResultAndDeniedTools", () => {
    const lines = [
      '{"type":"system","subtype":"init","model":"m1"}',
      '{"type":"result","subtype":"success","is_error":false,"result":"ok","modelUsage":{"m1":{}},"permission_denials":[{"tool_name":"Edit"},{"tool_name":"Bash"}]}',
    ]
    const summary = summarizeStream(lines)
    assert.deepEqual([summary.init?.["model"], summary.result?.["result"], summary.deniedTools], ["m1", "ok", ["Edit", "Bash"]])
  })
})

describe("faultReason", () => {
  it("fault_whenTimedOut", () => assert.ok(faultReason(facts({ timedOut: true, noResult: true, exitCode: 124 }), TIMEOUT)?.includes("timed out")))
  it("fault_whenNoResultEvent", () => assert.equal(faultReason(facts({ noResult: true }), TIMEOUT), "no result event"))
  it("fault_whenAStreamEventLineIsBroken_evenWithACleanResult", () => {
    assert.equal(faultReason(facts({ brokenEvents: 2 }), TIMEOUT), "2 stream event line(s) are not valid JSON")
  })
  it("fault_keepsTheTimeout_whenATimedOutRunEndsOnABrokenEventLine", () => {
    assert.equal(faultReason(facts({ timedOut: true, noResult: true, exitCode: 124, brokenEvents: 1 }), TIMEOUT), `timed out after ${TIMEOUT}s`)
  })
  it("fault_whenLoggedOutShape_exitOneSuccessIsErrorEmptyModelUsage", () => {
    assert.ok(faultReason(facts({ exitCode: 1, isError: true, modelUsage: false, text: "Not logged in" }), TIMEOUT)?.includes("logged out"))
  })
  it("fault_whenOnlyIsErrorIsSetOnASuccessResult", () => {
    assert.equal(faultReason(facts({ isError: true }), TIMEOUT), "result has is_error with subtype success (logged out?)")
  })
  it("fault_whenModelUsageEmpty_evenWithACleanResult", () => assert.ok(faultReason(facts({ modelUsage: false }), TIMEOUT)?.includes("modelUsage")))
  it("fault_whenExitNonZero_withASuccessResult", () => assert.ok(faultReason(facts({ exitCode: 1 }), TIMEOUT)?.includes("exit 1")))
  it("noFault_whenExitNonZero_onMaxTurns", () => assert.equal(faultReason(facts({ exitCode: 1, subtype: MAX_TURNS, isError: true }), TIMEOUT), null))
  it("fault_whenAToolOutsideTheGradedSetIsDenied", () => assert.equal(faultReason(facts({ denied: ["Edit", "Bash"] }), TIMEOUT), "permission denied for Bash"))
  it("noFault_whenOnlyGradedOrLookupToolsAreDenied", () => {
    assert.equal(faultReason(facts({ denied: ["Edit", "Write", "AskUserQuestion", "Read", "Grep", "Glob"] }), TIMEOUT), null)
  })
  it("noFault_whenASkillCallIsDenied_soTheRunIsGradedOnWhatItDid", () => {
    const run = facts({ changed: true, denied: ["Skill"] })
    assert.deepEqual([faultReason(run, TIMEOUT), runPasses(CHANGE_CASE, run)], [null, true])
  })
  it("fault_whenAProjectDirectoryWasLeftBehind", () => {
    assert.ok(faultReason(facts({ leftover: "/cfg/projects/-tmp-x" }), TIMEOUT)?.includes("/cfg/projects/-tmp-x"))
  })
  it("noFault_onACleanRun", () => assert.equal(faultReason(facts(), TIMEOUT), null))
})

describe("graderCommit", () => {
  it("graderCommit_isHead_andMarkedDirty_onlyWhenMeasureEvalsDiffers", (t) => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "keel-grader-test-"))
    t.after(() => fs.rmSync(repo, { recursive: true, force: true }))
    const git = ["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"]
    const run = (...args: string[]) => {
      const completed = spawnSync(git[0] as string, [...git.slice(1), ...args], { encoding: "utf8" })
      assert.equal(completed.status, 0, completed.stderr)
      return completed.stdout
    }
    fs.mkdirSync(path.join(repo, "measure", "evals"), { recursive: true })
    for (const name of ["measure/evals/grade.py", "README.md"]) fs.writeFileSync(path.join(repo, name), "v1\n")
    spawnSync("git", ["init", "-q", repo])
    run("add", "-A")
    run("commit", "-q", "-m", "init")
    const head = run("rev-parse", "HEAD").trim()
    fs.appendFileSync(path.join(repo, "README.md"), "outside the grader\n")
    const clean = graderCommit(repo)
    fs.appendFileSync(path.join(repo, "measure", "evals", "grade.py"), "v2\n")
    const dirty = graderCommit(repo)
    assert.deepEqual([clean, dirty], [head, head + "-dirty"])
  })
})

describe("verdicts", () => {
  it("passesNeeded_isTwoThirdsRoundedUp", () => {
    assert.deepEqual([1, 2, 3, 4, 6].map(passesNeeded), [1, 2, 2, 3, 4])
  })

  it("caseVerdict_passes_withTwoOfThreeRuns_andFailsWithOne", () => {
    assert.equal(new CaseVerdict(AMBIGUOUS_CASE, [true, false, true]).passed, true)
    assert.equal(new CaseVerdict(AMBIGUOUS_CASE, [true, false, false]).passed, false)
  })

  it("splitVerdict_fails_whenAnyClearCaseFails", () => {
    const verdicts = [new CaseVerdict(AMBIGUOUS_CASE, [true]), new CaseVerdict(CHANGE_CASE, [false]), new CaseVerdict(ANSWER_CASE, [true])]
    assert.equal(splitVerdict("train", verdicts).passed, false)
  })

  it("splitVerdict_passes_withTwoThirdsOfAmbiguousCases_andFailsBelow", () => {
    const ambiguous = [0, 1, 2].map((n) => new Case(`a${n}`, "train", AMBIGUOUS, "-", "p"))
    const withOutcomes = (outcomes: boolean[]) => [...ambiguous.map((c, index) => new CaseVerdict(c, [outcomes[index] as boolean])), new CaseVerdict(CHANGE_CASE, [true])]
    assert.equal(splitVerdict("train", withOutcomes([true, true, false])).passed, true)
    assert.equal(splitVerdict("train", withOutcomes([true, false, false])).passed, false)
  })

  it("splitVerdict_countsOnlyItsOwnSplit", () => {
    const holdout = new Case("h1", "holdout", CLEAR_CHANGE, "-", "p")
    const verdict = splitVerdict("holdout", [new CaseVerdict(CHANGE_CASE, [false]), new CaseVerdict(holdout, [true])])
    assert.deepEqual([verdict.cases, verdict.passedCases, verdict.passed], [1, 1, true])
  })

  it("suitePasses_onlyWhenBothSplitsPass", () => {
    const passing = splitVerdict("train", [new CaseVerdict(AMBIGUOUS_CASE, [true]), new CaseVerdict(CHANGE_CASE, [true])])
    const failing = splitVerdict("train", [new CaseVerdict(AMBIGUOUS_CASE, [false]), new CaseVerdict(CHANGE_CASE, [true])])
    assert.equal(suitePasses([passing, passing]), true)
    assert.equal(suitePasses([passing, failing]), false)
  })
})

describe("live config", () => {
  let root: string
  let keel: string
  let config: string

  let overlay: string
  const savedOverlayDir = process.env["KEEL_OVERLAY_DIR"]

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "keel-eval-cfg-")))
    keel = path.join(root, "keel")
    config = path.join(root, "config")
    overlay = path.join(root, "overlay")
    fs.mkdirSync(path.join(keel, "skills", "refining-requests"), { recursive: true })
    fs.mkdirSync(path.join(config, "skills"), { recursive: true })
    fs.mkdirSync(overlay)
    process.env["KEEL_OVERLAY_DIR"] = overlay
  })
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
    if (savedOverlayDir === undefined) delete process.env["KEEL_OVERLAY_DIR"]
    else process.env["KEEL_OVERLAY_DIR"] = savedOverlayDir
  })

  const linkSkill = () => fs.symlinkSync(path.join(keel, "skills", "refining-requests"), path.join(config, "skills", "refining-requests"))
  const writeClaudeMd = (firstLine: string) => fs.writeFileSync(path.join(config, "CLAUDE.md"), firstLine + "\n# Principles\n")

  it("projectDirFor_slugsTheRealpath_withEveryNonAlphanumericAsDash", () => {
    const link = path.join(root, "work-link")
    fs.symlinkSync(keel, link)
    assert.equal(projectDirFor(link, "/cfg"), "/cfg/projects/" + keel.replaceAll("/", "-").replaceAll("_", "-").replaceAll(".", "-"))
  })

  it("projectDirFor_countsANonBmpCharacterOnce", () => {
    const astral = path.join(root, "café-\u{1F600}")
    fs.mkdirSync(astral)
    assert.equal(projectDirFor(astral, "/cfg"), "/cfg/projects/" + root.replaceAll(/[^A-Za-z0-9]/g, "-") + "-caf---")
  })

  it("isKeelLive_true_whenSkillLinkedIntoKeelAndClaudeMdGenerated", () => {
    linkSkill()
    writeClaudeMd(GENERATED_CLAUDE_MD_HEADER)
    assert.equal(isKeelLive(config, keel, "refining-requests"), true)
  })

  it("isKeelLive_false_whenSkillIsARealDirectory", () => {
    fs.mkdirSync(path.join(config, "skills", "refining-requests"))
    writeClaudeMd(GENERATED_CLAUDE_MD_HEADER)
    assert.equal(isKeelLive(config, keel, "refining-requests"), false)
  })

  it("isKeelLive_false_whenClaudeMdIsNotGenerated", () => {
    linkSkill()
    writeClaudeMd("# My own CLAUDE.md")
    assert.equal(isKeelLive(config, keel, "refining-requests"), false)
  })

  it("isKeelLive_false_whenTheHeaderLineEndsWithCarriageReturn", () => {
    linkSkill()
    fs.writeFileSync(path.join(config, "CLAUDE.md"), GENERATED_CLAUDE_MD_HEADER + "\r\n# Principles\n")
    assert.equal(isKeelLive(config, keel, "refining-requests"), false)
  })

  it("isKeelLive_true_whenConfigDirAndKeelHomeAreReachedThroughSymlinks", () => {
    linkSkill()
    writeClaudeMd(GENERATED_CLAUDE_MD_HEADER)
    const configAlias = path.join(root, "dot-claude")
    const keelAlias = path.join(root, "keel-alias")
    fs.symlinkSync(config, configAlias)
    fs.symlinkSync(keel, keelAlias)
    assert.equal(isKeelLive(configAlias, keelAlias, "refining-requests"), true)
  })

  const recordMode = (mode: string) => {
    fs.mkdirSync(path.join(config, "state", "keel"), { recursive: true })
    fs.writeFileSync(path.join(config, "state", "keel", "link-state.json"), JSON.stringify({ schema: 1, mode }))
  }
  const enableKeelPlugin = (enabled: boolean) => fs.writeFileSync(path.join(config, "settings.json"), JSON.stringify({ enabledPlugins: { "keel@keel": enabled } }))
  const writeKeelSkill = () => fs.writeFileSync(path.join(keel, "skills", "refining-requests", "SKILL.md"), "# refining-requests\n")
  const writePrinciples = () => fs.writeFileSync(path.join(keel, "PRINCIPLES.md"), "# keel principles\n")

  it("isKeelLive_true_inPluginMode_whenThePluginIsEnabledAndServesTheSkillAndPrinciples", () => {
    recordMode("plugin")
    enableKeelPlugin(true)
    writeKeelSkill()
    writePrinciples()
    assert.equal(isKeelLive(config, keel, "refining-requests"), true)
  })

  it("isKeelLive_false_inPluginMode_whenTheKeelPluginIsDisabled", () => {
    recordMode("plugin")
    enableKeelPlugin(false)
    writeKeelSkill()
    writePrinciples()
    assert.equal(isKeelLive(config, keel, "refining-requests"), false)
  })

  it("isKeelLive_false_inPluginMode_whenTheKeelCheckoutHasNoSuchSkill", () => {
    recordMode("plugin")
    enableKeelPlugin(true)
    writePrinciples()
    assert.equal(isKeelLive(config, keel, "refining-requests"), false)
  })

  it("isKeelLive_false_inPluginMode_whenTheKeelCheckoutHasNoPrinciples", () => {
    recordMode("plugin")
    enableKeelPlugin(true)
    writeKeelSkill()
    assert.equal(isKeelLive(config, keel, "refining-requests"), false)
  })

  it("isKeelLive_false_inPluginMode_evenWithALeftoverLinkInstall_whenThePluginIsNotEnabled", () => {
    recordMode("plugin")
    linkSkill()
    writeClaudeMd(GENERATED_CLAUDE_MD_HEADER)
    assert.equal(isKeelLive(config, keel, "refining-requests"), false)
  })

  it("isKeelLive_throws_whenTheLinkStateRecordsAnUnknownMode", () => {
    recordMode("half")
    assert.throws(() => isKeelLive(config, keel, "refining-requests"), /mode must be "full" or "plugin"/)
  })

  it("configFingerprint_inPluginMode_hashesTheSkillAndPrinciplesTheKeelCheckoutServes", () => {
    recordMode("plugin")
    writeKeelSkill()
    writePrinciples()
    const sha = (text: string) => createHash("sha256").update(text).digest("hex")
    assert.deepEqual(configFingerprint(config, keel, "refining-requests"), {
      link_mode: "plugin", claude_md_sha256: null, principles_md_sha256: sha("# keel principles\n"), skill_md_sha256: sha("# refining-requests\n"),
      session_context_sha256: null,
    })
  })

  it("configFingerprint_inPluginModeWithKeelLive_hashesThePrinciplesThenPersonalTheSessionStartHookInjects", () => {
    recordMode("plugin")
    enableKeelPlugin(true)
    writeKeelSkill()
    writePrinciples()
    fs.writeFileSync(path.join(overlay, "PERSONAL.md"), "## Owner\n")
    const sha = (text: string) => createHash("sha256").update(text).digest("hex")
    assert.equal(configFingerprint(config, keel, "refining-requests").session_context_sha256, sha("# keel principles\n\n## Owner\n"))
  })

  it("configFingerprint_inFullMode_hashesTheGeneratedClaudeMdAndTheLinkedSkill", () => {
    linkSkill()
    writeKeelSkill()
    writeClaudeMd(GENERATED_CLAUDE_MD_HEADER)
    const fingerprint = configFingerprint(config, keel, "refining-requests")
    assert.deepEqual([fingerprint.link_mode, fingerprint.principles_md_sha256, fingerprint.session_context_sha256], ["full", null, null])
    assert.equal(fingerprint.skill_md_sha256, createHash("sha256").update("# refining-requests\n").digest("hex"))
    assert.equal(fingerprint.claude_md_sha256?.length, 64)
  })

  describe("vault redirect", () => {
    const savedDataDir = process.env["KEEL_DATA_DIR"]
    const savedTempDir = process.env["TMPDIR"]
    const personal = "## Vault: `~/notes/vault/`\n- read `~/notes/vault/` first; also " + os.homedir() + "/notes/vault/Learnings\n"
    let emptyVault: string

    beforeEach(() => {
      process.env["KEEL_DATA_DIR"] = path.join(root, "data")
      fs.mkdirSync(path.join(root, "tmp"))
      process.env["TMPDIR"] = path.join(root, "tmp")
      emptyVault = path.join(root, "tmp", `keel-eval-empty-vault-${process.pid}`)
      recordMode("plugin")
      enableKeelPlugin(true)
      writeKeelSkill()
      writePrinciples()
      fs.writeFileSync(path.join(overlay, "PERSONAL.md"), personal)
    })
    afterEach(() => {
      if (savedDataDir === undefined) delete process.env["KEEL_DATA_DIR"]
      else process.env["KEEL_DATA_DIR"] = savedDataDir
      if (savedTempDir === undefined) delete process.env["TMPDIR"]
      else process.env["TMPDIR"] = savedTempDir
    })

    const declareVaultRoot = (text: string) => {
      fs.mkdirSync(path.join(overlay, "measure", "evals"), { recursive: true })
      fs.writeFileSync(path.join(overlay, "measure", "evals", "vault-root"), text)
    }
    const sha = (text: string) => createHash("sha256").update(text).digest("hex")

    it("emptyVaultDirToRecreate_liesUnderTheTempDir_namedForThisEvalProcess_outsideTheConfigAndDataDirs", () => {
      declareVaultRoot("~/notes/vault/\n")
      const emptyDir = emptyVaultDirToRecreate() as string
      assert.equal(emptyDir, emptyVault)
      for (const deniedRoot of [config, path.join(root, "data")]) assert.equal(emptyDir.startsWith(deniedRoot + path.sep), false, emptyDir)
      assert.equal(sessionContextToInject(config, keel, "refining-requests")?.includes(emptyVault + "/"), true)
    })

    it("sessionContextToInject_keepsTheVaultPath_andNothingIsRecreated_whenTheOverlayDeclaresNoVaultRoot", () => {
      assert.equal(sessionContextToInject(config, keel, "refining-requests"), "# keel principles\n\n" + personal)
      assert.equal(emptyVaultDirToRecreate(), null)
    })

    it("sessionContextToInject_replacesTheDeclaredVaultRootAndItsHomeExpandedSpelling_withTheEmptyVault", () => {
      declareVaultRoot("~/notes/vault/\n")
      const expected = "# keel principles\n\n## Vault: `" + emptyVault + "/`\n- read `" + emptyVault + "/` first; also " + emptyVault + "/Learnings\n"
      assert.equal(sessionContextToInject(config, keel, "refining-requests"), expected)
      assert.equal(emptyVaultDirToRecreate(), emptyVault)
    })

    it("sessionContextToInject_addsNoSecondSlash_whenTheDeclaredVaultRootHasNoTrailingSlash", () => {
      declareVaultRoot("~/notes/vault")
      const expected = "# keel principles\n\n## Vault: `" + emptyVault + "/`\n- read `" + emptyVault + "/` first; also " + emptyVault + "/Learnings\n"
      assert.equal(sessionContextToInject(config, keel, "refining-requests"), expected)
    })

    it("sessionContextToInject_andConfigFingerprint_neverResolveTheTempDir_whenTheOverlayDeclaresNoVaultRoot", () => {
      process.env["TMPDIR"] = path.join(root, "missing-tmp")
      assert.equal(sessionContextToInject(config, keel, "refining-requests"), "# keel principles\n\n" + personal)
      assert.equal(configFingerprint(config, keel, "refining-requests").session_context_sha256, sha("# keel principles\n\n" + personal))
    })

    it("sessionContextToInject_keepsTheVaultPath_whenTheDeclarationFileIsBlank", () => {
      declareVaultRoot("\n")
      assert.equal(sessionContextToInject(config, keel, "refining-requests"), "# keel principles\n\n" + personal)
      assert.equal(emptyVaultDirToRecreate(), null)
    })

    it("configFingerprint_hashesTheRedirectedTextWithAFixedVaultToken_soItIsTheSameUnderEveryTempDir", () => {
      declareVaultRoot("~/notes/vault/\n")
      const token = "<keel-eval-empty-vault>"
      const redirected = "# keel principles\n\n## Vault: `" + token + "/`\n- read `" + token + "/` first; also " + token + "/Learnings\n"
      const first = configFingerprint(config, keel, "refining-requests")
      fs.mkdirSync(path.join(root, "other-tmp"))
      process.env["TMPDIR"] = path.join(root, "other-tmp")
      const second = configFingerprint(config, keel, "refining-requests")
      assert.equal(first.session_context_sha256, sha(redirected))
      assert.deepEqual(second, first)
    })

    it("configFingerprint_hashesTheTextAsInjected_whenNoVaultRootIsDeclaredAndTheTextSaysNull", () => {
      fs.writeFileSync(path.join(overlay, "PERSONAL.md"), "## Owner\n- a null result is not a pass\n")
      assert.equal(configFingerprint(config, keel, "refining-requests").session_context_sha256, sha("# keel principles\n\n## Owner\n- a null result is not a pass\n"))
    })

    describe("in a linked worktree of the overlay", () => {
      let mainOverlay: string
      let linkedOverlay: string

      const git = (cwd: string, ...args: string[]) => {
        const run = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" })
        assert.equal(run.status, 0, run.stderr)
      }
      const declareIn = (dir: string, text: string) => {
        fs.mkdirSync(path.join(dir, "measure", "evals"), { recursive: true })
        fs.writeFileSync(path.join(dir, "measure", "evals", "vault-root"), text)
      }

      beforeEach(() => {
        mainOverlay = path.join(root, "main-overlay")
        linkedOverlay = path.join(root, "linked-overlay")
        fs.mkdirSync(mainOverlay)
        git(mainOverlay, "init", "-q")
        fs.writeFileSync(path.join(mainOverlay, "PERSONAL.md"), personal)
        git(mainOverlay, "add", "PERSONAL.md")
        git(mainOverlay, "commit", "-q", "-m", "init")
        git(mainOverlay, "worktree", "add", "-q", linkedOverlay)
        process.env["KEEL_OVERLAY_DIR"] = linkedOverlay
      })

      it("sessionContextToInject_readsTheMainWorktreesDeclaration_whenTheLinkedWorktreeHasNone", () => {
        declareIn(mainOverlay, "~/notes/vault/\n")
        const linkedContext = sessionContextToInject(config, keel, "refining-requests")
        assert.equal(linkedContext?.includes(emptyVault + "/"), true)
        assert.equal(emptyVaultDirToRecreate(), emptyVault)
        process.env["KEEL_OVERLAY_DIR"] = mainOverlay
        assert.equal(sessionContextToInject(config, keel, "refining-requests"), linkedContext)
      })

      it("declaredVaultRoot_prefersTheLinkedWorktreesOwnDeclaration_overTheMainWorktrees", () => {
        declareIn(mainOverlay, "~/notes/vault/\n")
        declareIn(linkedOverlay, "~/elsewhere/\n")
        assert.equal(declaredVaultRoot(linkedOverlay), "~/elsewhere/")
      })

      it("declaredVaultRoot_isNull_whenNeitherWorktreeDeclaresOne", () => {
        assert.equal(declaredVaultRoot(linkedOverlay), null)
        assert.equal(emptyVaultDirToRecreate(), null)
      })
    })

    it("declaredVaultRoot_isNull_whenAnOverlayThatIsNoLinkedWorktreeDeclaresNone", () => {
      assert.equal(declaredVaultRoot(overlay), null)
    })

    it("configFingerprint_hasNoSessionContext_whenAVaultRootIsDeclaredButKeelIsNotLive", () => {
      declareVaultRoot("~/notes/vault/\n")
      enableKeelPlugin(false)
      assert.equal(configFingerprint(config, keel, "refining-requests").session_context_sha256, null)
    })
  })

  it("suiteEvalId_addsBaselineSuffix_whenKeelIsNotLive", () => {
    assert.deepEqual([suiteEvalId("K4", true), suiteEvalId("K4", false)], ["K4", "K4-v1baseline"])
  })
})
