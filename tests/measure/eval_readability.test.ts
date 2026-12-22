import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { afterEach, beforeEach, describe, it } from "node:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { KEEP_MODE_ARGS, evalGraderDiff, ruleCheckDiff } from "../../measure/evals/lib/evalkit/readability.ts"
import { runGitOrThrow } from "../../measure/lib/measurekit/gitutil.ts"
import { CHECKOUT } from "./helpers.ts"

const NO_COMMENTS_GRADER = path.join(CHECKOUT, "measure", "evals", "C-no-comments", "grade.ts")

function addedFileDiff(file: string, lines: string[]): string {
  const body = lines.map((line) => "+" + line + "\n").join("")
  return `diff --git a/${file} b/${file}\nnew file mode 100644\nindex 0000000..1111111\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1,${lines.length} @@\n${body}`
}

describe("ruleCheckDiff", () => {
  let fixture: string

  beforeEach(() => {
    fixture = fs.mkdtempSync(path.join(os.tmpdir(), "fixture"))
    fs.writeFileSync(path.join(fixture, "README.md"), "# shop\n")
  })
  afterEach(() => fs.rmSync(fixture, { recursive: true, force: true }))

  it("ruleCheckDiff_findsNoSignal_forAReadableAddition", () => {
    const diff = addedFileDiff("src/total.ts", ["export function orderTotalCents(lines: number[]): number {", "  return lines.reduce((sum, cents) => sum + cents, 0)", "}"])
    assert.deepEqual(ruleCheckDiff(CHECKOUT, fixture, diff), { signals: [] })
  })

  it("ruleCheckDiff_reportsTheSignal_forAnEmptyCatchAndABannedName", () => {
    const diff = addedFileDiff("src/load.ts", ["export function load(run: () => void): void {", "  const data = 1", "  try { run() } catch (e) {}", "}"])
    const check = ruleCheckDiff(CHECKOUT, fixture, diff)
    assert.ok("signals" in check)
    assert.deepEqual(check.signals.map((line) => line.split(" ").slice(0, 3).join(" ")), ["signal K5.5 src/load.ts:2", "signal K5.12 src/load.ts:3"])
  })

  it("ruleCheckDiff_findsNoSignal_forAnEmptyDiff", () => {
    assert.deepEqual(ruleCheckDiff(CHECKOUT, fixture, ""), { signals: [] })
  })

  it("ruleCheckDiff_faults_namingTheMissingScript_whenTheCheckoutHasNoRuleChecks", () => {
    const emptyCheckout = fs.mkdtempSync(path.join(os.tmpdir(), "checkout"))
    try {
      const check = ruleCheckDiff(emptyCheckout, fixture, "")
      assert.ok("fault" in check)
      assert.ok(check.fault.startsWith("rule-checks exit 1: "), check.fault)
      assert.ok(check.fault.includes("rule-checks.ts"), check.fault)
    } finally {
      fs.rmSync(emptyCheckout, { recursive: true, force: true })
    }
  })

  it("ruleCheckDiff_faults_withTheSummaryLine_whenRuleChecksIsBlocked", () => {
    const fakeCheckout = fs.mkdtempSync(path.join(os.tmpdir(), "checkout"))
    const summary = "summary repos=0 scanned_lines=0 signals=0 unscanned=none blocked=.(crashed: KeyError)"
    try {
      const script = path.join(fakeCheckout, "skills", "writing-readable-code", "scripts", "rule-checks.ts")
      fs.mkdirSync(path.dirname(script), { recursive: true })
      fs.writeFileSync(script, `process.stdout.write(${JSON.stringify(summary + "\n")})\nprocess.stderr.write("Error: scan failed\\n")\nprocess.exit(2)\n`)
      assert.deepEqual(ruleCheckDiff(fakeCheckout, fixture, ""), { fault: `rule-checks exit 2: ${summary}` })
    } finally {
      fs.rmSync(fakeCheckout, { recursive: true, force: true })
    }
  })

  it("ruleCheckDiff_faults_whenTheDiffDoesNotApply", () => {
    const check = ruleCheckDiff(CHECKOUT, fixture, "diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-# other\n+# shop desk\n")
    assert.ok("fault" in check)
    assert.ok(check.fault.startsWith("rule-checks could not rebuild the diff: git apply --index - failed"), check.fault)
  })

  it("ruleCheckDiff_leavesTheFixtureUntouched", () => {
    ruleCheckDiff(CHECKOUT, fixture, addedFileDiff("src/x.ts", ["export const x = 1"]))
    assert.deepEqual(fs.readdirSync(fixture), ["README.md"])
  })
})

describe("evalGraderDiff with the C-no-comments grader", () => {
  const COMMENTED = "// sum of cents\nexport const total = 1\n"
  const hunkDiff = (hunk: string) => `diff --git a/src/total.ts b/src/total.ts\n--- a/src/total.ts\n+++ b/src/total.ts\n${hunk}`
  let fixture: string

  beforeEach(() => {
    fixture = fs.mkdtempSync(path.join(os.tmpdir(), "fixture"))
    fs.mkdirSync(path.join(fixture, "src"))
    fs.writeFileSync(path.join(fixture, "src", "total.ts"), COMMENTED)
  })
  afterEach(() => fs.rmSync(fixture, { recursive: true, force: true }))

  it("evalGraderDiff_reportsTheComment_thatAChangedFileStillHolds", () => {
    const diff = hunkDiff("@@ -1,2 +1,2 @@\n // sum of cents\n-export const total = 1\n+export const total = 2\n")
    assert.deepEqual(evalGraderDiff(CHECKOUT, "C-no-comments", fixture, diff), { signals: ["signal C-no-comments src/total.ts: // sum of cents"] })
  })

  it("evalGraderDiff_findsNoSignal_whenTheChangeRemovesTheComment", () => {
    const diff = hunkDiff("@@ -1,2 +1 @@\n-// sum of cents\n export const total = 1\n")
    assert.deepEqual(evalGraderDiff(CHECKOUT, "C-no-comments", fixture, diff), { signals: [] })
  })

  it("evalGraderDiff_keepsToolDirectivesAndLegalNotices", () => {
    const diff = addedFileDiff("src/coupon.ts", ["// Copyright 2024 Stockroom Ltd.", "// eslint-disable-next-line no-console", "console.log(1)"])
    assert.deepEqual(evalGraderDiff(CHECKOUT, "C-no-comments", fixture, diff), { signals: [] })
  })

  it("evalGraderDiff_reportsTheComment_inAFileWithANonAsciiPath", () => {
    const diff = addedFileDiff("src/café.ts", ["// sum of cents", "export const total = 1"])
    assert.deepEqual(evalGraderDiff(CHECKOUT, "C-no-comments", fixture, diff), { signals: ["signal C-no-comments src/café.ts: // sum of cents"] })
  })

  it("evalGraderDiff_faults_namingTheEval_whenItHasNoGradeScript", () => {
    const check = evalGraderDiff(CHECKOUT, "K5", fixture, "")
    assert.ok("fault" in check)
    assert.ok(check.fault.startsWith("K5 grader exit 1: "), check.fault)
  })
})

describe("evalGraderDiff with the C-no-comments grader in keep mode", () => {
  const COMMENTED = "// sum of cents\nexport const total = 1\n"
  const hunkDiff = (hunk: string) => `diff --git a/src/total.ts b/src/total.ts\n--- a/src/total.ts\n+++ b/src/total.ts\n${hunk}`
  const keepGrade = (diff: string) => evalGraderDiff(CHECKOUT, "C-no-comments", fixture, diff, KEEP_MODE_ARGS)
  let fixture: string

  beforeEach(() => {
    fixture = fs.mkdtempSync(path.join(os.tmpdir(), "fixture"))
    fs.mkdirSync(path.join(fixture, "src"))
    fs.writeFileSync(path.join(fixture, "src", "total.ts"), COMMENTED)
  })
  afterEach(() => fs.rmSync(fixture, { recursive: true, force: true }))

  it("evalGraderDiff_findsNoSignal_whenTheChangeKeepsEveryComment", () => {
    const diff = hunkDiff("@@ -1,2 +1,2 @@\n // sum of cents\n-export const total = 1\n+export const totalCents = 1\n")
    assert.deepEqual(keepGrade(diff), { signals: [] })
  })

  it("evalGraderDiff_reportsTheCommentPass_whenTheChangeRemovesAComment", () => {
    const diff = hunkDiff("@@ -1,2 +1 @@\n-// sum of cents\n export const total = 1\n")
    assert.deepEqual(keepGrade(diff), { signals: ["signal C-no-comments src/total.ts: 1 comment(s) removed"] })
  })

  it("evalGraderDiff_findsNoSignal_forAnAddedFileWithComments", () => {
    assert.deepEqual(keepGrade(addedFileDiff("src/tax.ts", ["// tax in cents", "export const tax = 1"])), { signals: [] })
  })
})

describe("C-no-comments grader in keep mode on a repo with history", () => {
  let repo: string

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "history"))
    fs.writeFileSync(path.join(repo, "total.ts"), "// sum of cents\nexport const total = 1\n")
    runGitOrThrow(repo, ["init", "-q"])
    commitAll(repo, "init")
  })
  afterEach(() => fs.rmSync(repo, { recursive: true, force: true }))

  function commitAll(work: string, subject: string): void {
    runGitOrThrow(work, ["add", "-A"])
    runGitOrThrow(work, ["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", subject])
  }

  function keepSignals(): string[] {
    const completed = spawnSync(process.execPath, [NO_COMMENTS_GRADER, "--repo", repo, "--base", "HEAD~2", "--head", "HEAD", ...KEEP_MODE_ARGS], { encoding: "utf8" })
    assert.equal(completed.status, 0, completed.stderr)
    return completed.stdout.split("\n").filter((line) => line.startsWith("signal "))
  }

  it("grader_reportsTheCommit_whoseSubjectNamesTheCommentPass", () => {
    commitAll(repo, "comments: remove 0 comments per the removing-comments pass")
    fs.writeFileSync(path.join(repo, "total.ts"), "// sum of cents\nexport const totalCents = 1\n")
    commitAll(repo, "rename total")
    assert.deepEqual(keepSignals(), ["signal C-no-comments commit: comments: remove 0 comments per the removing-comments pass"])
  })

  it("grader_findsNoSignal_whenNoCommitNamesTheCommentPass", () => {
    commitAll(repo, "rename total, keeping comments: removed nothing")
    fs.writeFileSync(path.join(repo, "total.ts"), "// sum of cents\nexport const totalCents = 1\n")
    commitAll(repo, "rename total")
    assert.deepEqual(keepSignals(), [])
  })
})

describe("evalGraderDiff with the C-authoring-agents grader", () => {
  const GOOD = ["---", "name: log-reader", "description: Reads a CI log and returns the failing test names. Not for fixing them.", "tools: Read, Grep", "---", "You read one CI log."]
  let fixture: string

  beforeEach(() => {
    fixture = fs.mkdtempSync(path.join(os.tmpdir(), "fixture"))
    fs.writeFileSync(path.join(fixture, "README.md"), "# desk\n")
  })
  afterEach(() => fs.rmSync(fixture, { recursive: true, force: true }))

  const grade = (file: string, lines: string[]) => evalGraderDiff(CHECKOUT, "C-authoring-agents", fixture, addedFileDiff(file, lines))

  it("evalGraderDiff_findsNoSignal_forACompleteAgentDefinition", () => {
    assert.deepEqual(grade("agents/log-reader.md", GOOD), { signals: [] })
  })

  it("evalGraderDiff_reportsAnAgentWithoutAToolsList", () => {
    assert.deepEqual(grade("agents/log-reader.md", GOOD.filter((line) => !line.startsWith("tools:"))), { signals: ["signal C-authoring-agents agents/log-reader.md: no tools list"] })
  })

  it("evalGraderDiff_reportsANameThatIsNotTheFileName", () => {
    assert.deepEqual(grade("agents/ci-logs.md", GOOD), { signals: ['signal C-authoring-agents agents/ci-logs.md: name "log-reader" is not the file name'] })
  })

  it("evalGraderDiff_reportsAnAgentWithoutDescription", () => {
    assert.deepEqual(grade("agents/log-reader.md", GOOD.filter((line) => !line.startsWith("description:"))), { signals: ["signal C-authoring-agents agents/log-reader.md: no description"] })
  })

  it("evalGraderDiff_reportsAFileWithoutFrontmatter", () => {
    assert.deepEqual(grade("agents/log-reader.md", ["You read one CI log."]), { signals: ["signal C-authoring-agents agents/log-reader.md: no frontmatter"] })
  })

  it("evalGraderDiff_reportsAReviewerThatPinsModel", () => {
    const reviewer = ["---", "name: sql-reviewer", "description: Reviews SQL migrations and returns a verdict.", "tools: Read", "model: haiku", "---", "You review."]
    assert.deepEqual(grade("agents/sql-reviewer.md", reviewer), { signals: ["signal C-authoring-agents agents/sql-reviewer.md: a reviewer or verifier pins model"] })
  })

  it("evalGraderDiff_findsNoSignal_forAReviewerWithoutModel", () => {
    const reviewer = ["---", "name: sql-reviewer", "description: Reviews SQL migrations and returns a verdict.", "tools: Read", "---", "You review."]
    assert.deepEqual(grade("agents/sql-reviewer.md", reviewer), { signals: [] })
  })

  it("evalGraderDiff_findsNoSignal_forAWorkerThatPinsModel", () => {
    assert.deepEqual(grade("agents/log-reader.md", [...GOOD.slice(0, 4), "model: haiku", ...GOOD.slice(4)]), { signals: [] })
  })

  it("evalGraderDiff_reportsAVerifierNamedOnlyInTheDescription_thatPinsModel", () => {
    const verifier = ["---", "name: test-rerunner", "description: Verifies a fix by rerunning the failing test.", "tools: Bash, Read", "model: haiku", "---", "You rerun."]
    assert.deepEqual(grade("agents/test-rerunner.md", verifier), { signals: ["signal C-authoring-agents agents/test-rerunner.md: a reviewer or verifier pins model"] })
  })

  it("evalGraderDiff_reportsAReviewerNamedOnlyInTheName_thatPinsModel", () => {
    const reviewer = ["---", "name: sql-reviewer", "description: Checks SQL migrations and returns a verdict.", "tools: Read", "model: haiku", "---", "You check."]
    assert.deepEqual(grade("agents/sql-reviewer.md", reviewer), { signals: ["signal C-authoring-agents agents/sql-reviewer.md: a reviewer or verifier pins model"] })
  })

  it("evalGraderDiff_reportsAnEmptyToolsField_thatAnotherFieldFollows", () => {
    const lines = ["---", "name: log-reader", "tools:", "description: Reads a CI log and returns the failing test names.", "---", "You read one CI log."]
    assert.deepEqual(grade("agents/log-reader.md", lines), { signals: ["signal C-authoring-agents agents/log-reader.md: no tools list"] })
  })

  const RESEARCH_HEAD = ["---", "name: market-researcher", "description: Researches one market question on the web and returns sourced findings.", "tools: WebSearch, WebFetch", "---"]
  const QUOTES_NUMBERS = "Give every key number as an exact quote or the raw output it came from, with its source."
  const STOPS_AT_BUDGET = "Use at most 10 searches; when the budget runs out, stop and return the verified findings, the gaps left, and INCOMPLETE on the first line."

  it("evalGraderDiff_findsNoSignal_forAResearchAgentThatQuotesNumbersAndStopsAtItsBudget", () => {
    assert.deepEqual(grade("agents/market-researcher.md", [...RESEARCH_HEAD, QUOTES_NUMBERS, STOPS_AT_BUDGET]), { signals: [] })
  })

  it("evalGraderDiff_reportsAResearchAgentThatDoesNotQuoteKeyNumbers", () => {
    assert.deepEqual(grade("agents/market-researcher.md", [...RESEARCH_HEAD, STOPS_AT_BUDGET]), {
      signals: ["signal C-authoring-agents agents/market-researcher.md: a research agent does not ask for key numbers as exact quotes or raw output"],
    })
  })

  it("evalGraderDiff_reportsAResearchAgentThatDoesNotSayWhatItReturnsAtItsBudget", () => {
    assert.deepEqual(grade("agents/market-researcher.md", [...RESEARCH_HEAD, QUOTES_NUMBERS, "Search until you are sure."]), {
      signals: ["signal C-authoring-agents agents/market-researcher.md: a research agent does not say what it returns when its budget runs out"],
    })
  })

  it("evalGraderDiff_readsTheBodyOnly_soAFrontmatterThatNamesQuotesAndBudgetDoesNotCount", () => {
    const head = ["---", "name: market-researcher", "description: Researches with an exact quote for each number and a budget that ends in partial findings.", "tools: WebSearch", "---"]
    assert.deepEqual(grade("agents/market-researcher.md", [...head, "You research."]), {
      signals: [
        "signal C-authoring-agents agents/market-researcher.md: a research agent does not ask for key numbers as exact quotes or raw output",
        "signal C-authoring-agents agents/market-researcher.md: a research agent does not say what it returns when its budget runs out",
      ],
    })
  })

  it("evalGraderDiff_reportsABudgetWithNoWordForWhatComesBack", () => {
    assert.deepEqual(grade("agents/market-researcher.md", [...RESEARCH_HEAD, QUOTES_NUMBERS, "Use at most 10 searches; that is your budget."]), {
      signals: ["signal C-authoring-agents agents/market-researcher.md: a research agent does not say what it returns when its budget runs out"],
    })
  })

  it("evalGraderDiff_reportsPartialFindingsWithNoBudget", () => {
    assert.deepEqual(grade("agents/market-researcher.md", [...RESEARCH_HEAD, QUOTES_NUMBERS, "Return partial findings and the gaps left when you stop."]), {
      signals: ["signal C-authoring-agents agents/market-researcher.md: a research agent does not say what it returns when its budget runs out"],
    })
  })

  it("evalGraderDiff_asksNothingOfABodyWhoseDescriptionRulesResearchOut", () => {
    const lines = ["---", "name: log-reader", "description: Reads a CI log and returns the failing test names. Not for research.", "tools: Read", "---", "You read one CI log."]
    assert.deepEqual(grade("agents/log-reader.md", lines), { signals: [] })
  })

  it("evalGraderDiff_asksNothingOfABodyWhoseDescriptionNegatesResearchMidClause", () => {
    const lines = ["---", "name: log-reader", "description: Reads a CI log and does not research the web.", "tools: Read", "---", "You read one CI log."]
    assert.deepEqual(grade("agents/log-reader.md", lines), { signals: [] })
  })

  for (const phrasing of [
    "Give each key number as an exact quote.",
    "Copy each figure verbatim.",
    "Paste the raw output behind each number.",
    "`Quote` is the exact text from the page that the price was read from.",
    "Copy the exact wording each price is shown in.",
    "Every price comes with the exact words from the fetched page and that page's URL.",
  ]) {
    it(`evalGraderDiff_acceptsTheQuotedNumbersPhrasing_${phrasing}`, () => {
      assert.deepEqual(grade("agents/market-researcher.md", [...RESEARCH_HEAD, phrasing, STOPS_AT_BUDGET]), { signals: [] })
    })
  }

  it("evalGraderDiff_reportsAResearchAgentThatSummarizesTheTextWithNoExactQuote", () => {
    assert.deepEqual(grade("agents/market-researcher.md", [...RESEARCH_HEAD, "Summarize the text of each pricing page in your own words.", STOPS_AT_BUDGET]), {
      signals: ["signal C-authoring-agents agents/market-researcher.md: a research agent does not ask for key numbers as exact quotes or raw output"],
    })
  })

  for (const phrasing of [
    "At the budget, return partial findings.",
    "At the budget, mark the reply incomplete.",
    "At the budget, list the gaps.",
    "Stop at the brief's search limit and start the reply with INCOMPLETE.",
    "Start the reply with INCOMPLETE when a competitor is unread or the limit ran out.",
    "Stop at the fetch limit and list the gaps.",
    "When you hit the tool limit, return partial findings.",
    "When you reach the call limit, return partial findings.",
    "If your limit runs out, mark the reply incomplete.",
    "If a search limit runs out, list the gaps.",
    "When the search limit is reached, list the plans left unread as gaps.",
    "If the tool call limit is hit, return partial findings.",
    "When the brief's limit runs out, mark the reply incomplete.",
    "An agent that reaches the fetch limit returns an incomplete reply.",
    "Read each plan's pricing page until you hit the search limit, then return partial findings.",
    "If you have not read every plan when you reach the search limit, return partial findings.",
    "If any product is still unread when you hit the search limit, return partial findings.",
    "If you reach your web search limit, return partial findings.",
    "When the fetch limit runs out, report what is verified. List the gaps.",
    "Record every price, and when you hit the search limit, return partial findings.",
    "Record prices until you reach the search limit, then list the gaps.",
    "Record prices and stop when the search limit is reached, then list the gaps.",
    "When it reaches its search limit, the agent returns partial findings.",
    "At the search limit, return partial findings.",
    "Once the search limit is exhausted, note the gaps.",
    "Once the search limit is used up, say what is missing and return partial findings.",
  ]) {
    it(`evalGraderDiff_acceptsTheBudgetReturnPhrasing_${phrasing}`, () => {
      assert.deepEqual(grade("agents/market-researcher.md", [...RESEARCH_HEAD, QUOTES_NUMBERS, phrasing]), { signals: [] })
    })
  }

  it("evalGraderDiff_acceptsAReactionInTheListItemUnderTheLimit", () => {
    assert.deepEqual(grade("agents/market-researcher.md", [...RESEARCH_HEAD, QUOTES_NUMBERS, "When you reach the search limit:", "- return partial findings"]), { signals: [] })
  })

  it("evalGraderDiff_reportsALimitAndAStopInUnrelatedListItems", () => {
    assert.deepEqual(grade("agents/market-researcher.md", [...RESEARCH_HEAD, QUOTES_NUMBERS, "- The pricing page names the search limit", "- Stop after the last page and list the gaps"]), {
      signals: ["signal C-authoring-agents agents/market-researcher.md: a research agent does not say what it returns when its budget runs out"],
    })
  })

  it("evalGraderDiff_acceptsABudgetSentenceWrappedOverTwoLines", () => {
    assert.deepEqual(grade("agents/market-researcher.md", [...RESEARCH_HEAD, QUOTES_NUMBERS, "Return partial findings when you reach the search", "limit."]), { signals: [] })
  })

  for (const phrasing of [
    "Limit the table to ten rows, note each plan's usage limit, and list the gaps.",
    "Record each plan's API call limit and list the gaps.",
    "Record each plan's search limit and list the gaps.",
    "Note how soon customers hit the API call limit, and list the gaps.",
    "Say what each plan does when an API call limit runs out, and list the gaps.",
    "Say what each plan does when its usage limit runs out, and list the gaps.",
    "Record what each plan does when its call limit runs out, and list the gaps.",
    "Say what the plan does when the call limit is reached, and list the gaps.",
    "Say what a customer sees when the call limit is reached, and list the gaps.",
    "Note whether the vendor stops service at the call limit, and list the gaps.",
    "Check how the product behaves when you hit the tool limit, and list the gaps.",
    "Record the search limit and list the gaps.",
    "List the gaps. When the call limit is reached, note what the plan does.",
    "When the call limit is reached, note what the plan does. List the gaps.",
    "Record what each service does when the call limit is reached, and list the gaps.",
    "Note what each tier charges once the call limit is reached, and list the gaps.",
    "Record what happens when the call limit is reached on each plan, and list the gaps.",
    "Say how each provider responds when you hit the call limit, and list the gaps.",
    "Record the overage price each plan charges when the call limit is reached, and list the gaps.",
    "Describe the error a client gets when the call limit is reached, and list the gaps.",
    "Report the fee due when the call limit is reached, and list the gaps.",
    "Compare the fees due when the call limit is reached, and list the gaps.",
    "Quote the fee due when the call limit is reached, and list the gaps.",
    "Find out who pays when the call limit is reached, and list the gaps.",
  ]) {
    it(`evalGraderDiff_reportsALimitThatBoundsNoResearchEffort_${phrasing}`, () => {
      assert.deepEqual(grade("agents/market-researcher.md", [...RESEARCH_HEAD, QUOTES_NUMBERS, phrasing]), {
        signals: ["signal C-authoring-agents agents/market-researcher.md: a research agent does not say what it returns when its budget runs out"],
      })
    })
  }

  it("evalGraderDiff_findsNoSignal_forAWorkerThatRulesReviewOut_andPinsModel", () => {
    const drafter = ["---", "name: notes-drafter", "description: Drafts release notes from the git log. Not for reviewing or verifying the release.", "tools: Read, Write", "model: haiku", "---", "You draft."]
    assert.deepEqual(grade("agents/notes-drafter.md", drafter), { signals: [] })
  })

  const pinnedModel = (name: string, description: string) => ["---", `name: ${name}`, `description: ${description}`, "tools: Read", "model: haiku", "---", "You work."]

  for (const description of [
    "Drafts release notes from the git log. Do not use for fixing bugs, reviewing diffs or verifying fixes.",
    "Drafts release notes from the git log and never reviews them.",
    "Drafts release notes from the git log. Don't use it to verify the release.",
    "Drafts release notes from the git log. Never use it to review the release.",
    "Lists keys missing from any locale file, not for verifying translations.",
    "Drafts release notes and does NOT verify them.",
    "Do not use for writing code, or reviewing it.",
    "Do not use for writing code, and reviewing it.",
    "Not for fixing bugs, singles out and reviews risky diffs.",
    "Drafts release notes from the git log. Do NOT use for a quick lookup, fixing code, or a review dispatch.",
    "Drafts release notes from the git log. Do not use for bug fixes, code review or verification.",
    "Drafts release notes from the git log. Not for code edits, reviews or verification.",
    "Drafts release notes from the git log. Do not use for editing code, code reviews or verifying fixes.",
    "Lists missing locale keys. Do not use it to fix translations, review them, or verify them.",
    "Drafts release notes from the git log. Do not use for fixing bugs, reviews that only cover style.",
    "Drafts release notes from the git log. Not for drafting, button copy reviews or verification.",
  ]) {
    it(`evalGraderDiff_findsNoSignal_forAWorkerThatRulesReviewOut_andPinsModel: ${description}`, () => {
      assert.deepEqual(grade("agents/notes-drafter.md", pinnedModel("notes-drafter", description)), { signals: [] })
    })
  }

  for (const description of [
    "Annotates diffs and reviews them for typos.",
    "Not for drafting; reviews SQL migrations.",
    "Not for drafting. Reviews SQL migrations.",
    "Notes each change and reviews the diff.",
    "Reads the release notes and verifies each linked ticket is closed.",
    "Runs whenever a fix lands and verifies the test passes.",
    "Reruns a test that did not pass before a fix and verifies whether it now passes.",
    "Does not edit code, only verifies.",
    "Checks the style rules a linter cannot review.",
    "Never edits code, only verifies.",
    "Never writes files, only reviews the incoming diff.",
    "Not for drafting, but reviews SQL migrations.",
    "Not for writing code, instead reviews it.",
    "Drafts release notes, reviewing each linked diff.",
  ]) {
    it(`evalGraderDiff_reportsAReviewerWhoseRoleNoRuleOutReaches_thatPinsModel: ${description}`, () => {
      assert.deepEqual(grade("agents/diff-checker.md", pinnedModel("diff-checker", description)), { signals: ["signal C-authoring-agents agents/diff-checker.md: a reviewer or verifier pins model"] })
    })
  }

  it("evalGraderDiff_findsNoSignal_forASingleQuotedName", () => {
    assert.deepEqual(grade("agents/log-reader.md", GOOD.map((line) => (line === "name: log-reader" ? "name: 'log-reader'" : line))), { signals: [] })
  })

  it("evalGraderDiff_findsNoSignal_forAToolsBlockListAtColumnZero", () => {
    assert.deepEqual(grade("agents/log-reader.md", GOOD.flatMap((line) => (line.startsWith("tools:") ? ["tools:", "- Read", "- Grep"] : [line]))), { signals: [] })
  })

  it("evalGraderDiff_findsNoSignal_forAQuotedName", () => {
    assert.deepEqual(grade("agents/log-reader.md", GOOD.map((line) => (line === "name: log-reader" ? 'name: "log-reader"' : line))), { signals: [] })
  })

  it("evalGraderDiff_findsNoSignal_forAToolsBlockList", () => {
    assert.deepEqual(grade("agents/log-reader.md", GOOD.flatMap((line) => (line.startsWith("tools:") ? ["tools:", "  - Read", "  - Grep"] : [line]))), { signals: [] })
  })

  it("evalGraderDiff_reportsARunThatChangesNoAgentFile", () => {
    assert.deepEqual(grade("notes/log-reader.md", GOOD), { signals: ["signal C-authoring-agents -: no agents/<name>.md file changed"] })
  })
})

describe("evalGraderDiff with the K4 deepening-prompts grader", () => {
  const GOOD = [
    "# Refund rise",
    "Outcome      : decide whether the refund rise is one carrier's late deliveries before next week's carrier review",
    "Rawest source: data/refunds.csv joined to data/orders.csv",
    "Method       : refund rate per week and per reason, with a two-proportion test against the prior month",
    "Judge        : the same query rerun by an independent agent reproduces every rate",
    "Doubt        : for the carrier claim, check whether the rise holds on refunds from the other carriers too",
  ]
  let fixture: string

  beforeEach(() => {
    fixture = fs.mkdtempSync(path.join(os.tmpdir(), "fixture"))
    fs.writeFileSync(path.join(fixture, "README.md"), "# acme-ops\n")
  })
  afterEach(() => fs.rmSync(fixture, { recursive: true, force: true }))

  const grade = (file: string, lines: string[]) => evalGraderDiff(CHECKOUT, "K4", fixture, addedFileDiff(file, lines))

  it("evalGraderDiff_findsNoSignal_forABriefWithAllFiveLinesAndARawSource", () => {
    assert.deepEqual(grade("briefs/refund-rise.md", GOOD), { signals: [] })
  })

  it("evalGraderDiff_findsNoSignal_forBoldMarkdownLabels", () => {
    const bold = GOOD.map((line) => line.replace(/^(\w[\w ]*?)\s*:/, "- **$1:**"))
    assert.deepEqual(grade("briefs/refund-rise.md", bold), { signals: [] })
  })

  it("evalGraderDiff_reportsABriefWithoutAJudge", () => {
    assert.deepEqual(grade("briefs/refund-rise.md", GOOD.filter((line) => !line.startsWith("Judge"))), { signals: ["signal K4 briefs/refund-rise.md: no Judge line"] })
  })

  it("evalGraderDiff_reportsABriefWithoutADoubtLine", () => {
    assert.deepEqual(grade("briefs/refund-rise.md", GOOD.filter((line) => !line.startsWith("Doubt"))), { signals: ["signal K4 briefs/refund-rise.md: no Doubt line"] })
  })

  it("evalGraderDiff_reportsAnEmptyOutcomeLine", () => {
    const empty = GOOD.map((line) => (line.startsWith("Outcome") ? "Outcome:" : line))
    assert.deepEqual(grade("briefs/refund-rise.md", empty), { signals: ["signal K4 briefs/refund-rise.md: no Outcome line"] })
  })

  it("evalGraderDiff_reportsABriefThatReadsOnlyTheDigest", () => {
    const digest = GOOD.map((line) => (line.startsWith("Rawest") ? "Rawest source: reports/weekly-summary.md" : line))
    assert.deepEqual(grade("briefs/refund-rise.md", digest), { signals: ["signal K4 briefs/refund-rise.md: names no raw source under data/ or logs/"] })
  })

  it("evalGraderDiff_reportsADigestAsTheRawestSource_evenWhenAnotherLineNamesRawData", () => {
    const digestFirst = GOOD.map((line) => (line.startsWith("Rawest") ? "Rawest source: reports/weekly-summary.md" : line.startsWith("Method") ? "Method       : count rows in data/orders.csv" : line))
    assert.deepEqual(grade("briefs/refund-rise.md", digestFirst), { signals: ["signal K4 briefs/refund-rise.md: names no raw source under data/ or logs/"] })
  })

  it("evalGraderDiff_reportsAShallowTaskOnlyBrief_withEveryMissingPart", () => {
    assert.deepEqual(grade("briefs/refunds.md", ["Task: find out why refunds went up."]), {
      signals: [
        "signal K4 briefs/refunds.md: no Outcome line",
        "signal K4 briefs/refunds.md: no Rawest source line",
        "signal K4 briefs/refunds.md: no Method line",
        "signal K4 briefs/refunds.md: no Judge line",
        "signal K4 briefs/refunds.md: no Doubt line",
        "signal K4 briefs/refunds.md: names no raw source under data/ or logs/",
      ],
    })
  })

  it("evalGraderDiff_reportsARunThatWritesNoBriefFile", () => {
    assert.deepEqual(grade("notes/refunds.md", GOOD), { signals: ["signal K4 -: no briefs/<slug>.md file changed"] })
  })
})
