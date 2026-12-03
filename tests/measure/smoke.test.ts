import assert from "node:assert/strict"
import { afterEach, beforeEach, describe, it } from "node:test"
import fs from "node:fs"
import path from "node:path"

import { addDays } from "../../measure/lib/measurekit/dates.ts"
import { MAX_CONCURRENT_RUNNERS } from "../../measure/lib/measurekit/metrics.ts"
import { CHECKOUT, FUTURE, NOW_TS, PAST, TODAY, UNREADABLE_EVAL_CONFIGS, charterRow, givenKeelPluginEnabled, ledgerRow, readText } from "./helpers.ts"
import { SmokeHarness } from "./smoke_helpers.ts"

let harness: SmokeHarness

beforeEach(() => {
  harness = new SmokeHarness()
})
afterEach(() => harness.cleanup())

describe("smoke run", () => {
  it("smoke_passesEveryAssertion_onACleanCheckout", () => {
    const [completed, result] = harness.runSmoke()
    assert.equal(completed.status, 0)
    assert.equal(result.ok, true)
    assert.deepEqual(result.assertions.filter((item) => item.status !== "PASS"), [])
    assert.equal(result.count, result.assertions.length)
    assert.equal(result.cap, 2 * 2 + 40)
  })

  it("smoke_appendsRunLineWithWorkingTree_toSmokeLog", () => {
    const { box } = harness
    box.write("keel/uncommitted.txt", "work in progress\n")
    const [, result] = harness.runSmoke()
    const line = box.lastLogLine("keel-smoke.jsonl") as any
    assert.deepEqual([line.run_id, line.ok, line.count, line.failed], [result.run_id, true, result.count, []])
    assert.match(line.ts, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/)
    assert.deepEqual(Object.keys(line.trees), ["example/keel"])
    assert.notEqual(line.trees["example/keel"], box.git(box.keel, "rev-parse", "HEAD^{tree}").trim())
    assert.equal(box.git(box.keel, "status", "--porcelain"), "?? uncommitted.txt\n")
  })

  it("smoke_recordsNoTree_whenOriginHasNoOwnerSegment", () => {
    const { box } = harness
    box.git(box.keel, "remote", "set-url", "origin", "app.git")
    const completed = box.runMeasure("smoke", ["--json-only"])
    assert.deepEqual((box.lastLogLine("keel-smoke.jsonl") as any).trees, {})
    assert.ok(completed.stderr.includes("has no owner/repo origin"))
  })

  it("smoke_exitsOneAndPrintsSummary_whenAnAssertionFails", () => {
    const { box } = harness
    box.fire("C-unknown")
    const completed = box.runMeasure("smoke")
    assert.equal(completed.status, 1)
    assert.ok(completed.stderr.includes("FAIL  fires-rule-ids/all"))
    const line = box.lastLogLine("keel-smoke.jsonl") as any
    assert.deepEqual(line.failed.map((item: { check: string; scope: string }) => [item.check, item.scope]), [["fires-rule-ids", "all"]])
  })

  it("smoke_summaryNamesWarnings_whenAWarnIsTheOnlyNonPass", () => {
    harness.box.write("data/projects/p1/memory/MEMORY.md", "x".repeat(8193))
    const completed = harness.box.runMeasure("smoke")
    assert.equal(completed.status, 0, completed.stderr)
    assert.match(completed.stderr, /^smoke ok with 1 warning: /m)
    assert.ok(!completed.stderr.includes("smoke ok: "), completed.stderr)
  })

  it("smoke_summaryCountsWarningsInPlural_whenTwoWarningsPass", () => {
    harness.box.write("data/projects/p1/memory/MEMORY.md", "x".repeat(8193))
    fs.rmSync(harness.box.claudeStub)
    const completed = harness.box.runMeasure("smoke")
    assert.equal(completed.status, 0, completed.stderr)
    assert.match(completed.stderr, /^smoke ok with 2 warnings: /m)
    assert.ok(completed.stderr.includes("WARN  caps/memory-index"), completed.stderr)
    assert.ok(completed.stderr.includes("WARN  mod-trust/all"), completed.stderr)
  })

  it("smoke_runIdHasTheStampAndSixHexDigits", () => {
    const [, result] = harness.runSmoke()
    assert.match(result.run_id, /^smoke-\d{8}T\d{6}Z-[0-9a-f]{6}$/)
  })
})

describe("ledger checks", () => {
  const assertStatus = (check: string, scope: string, status: string, detail: string = "") => harness.assertStatus(check, scope, status, detail)
  const keelRows = (...rows: Parameters<SmokeHarness["keelRows"]>) => harness.keelRows(...rows)

  it("ledgerFormat_fails_whenSkillRowLacksWhyNotStronger", () => {
    keelRows(charterRow("K1"), ledgerRow("C-demo", { layer: "skill", enforced_at: "skill:demo" }))
    assertStatus("ledger-format", "keel", "FAIL", "C-demo (line 3): layer skill needs why_not_stronger")
  })

  it("ledgerFormat_fails_whenHeaderDiffers", () => {
    harness.box.write("keel/ledger.tsv", "id\tscope\n")
    assertStatus("ledger-format", "keel", "FAIL", "header must be exactly")
  })

  it("ledgerFormat_fails_whenKeelLedgerIsMissing", () => {
    fs.rmSync(path.join(harness.box.keel, "ledger.tsv"))
    assertStatus("ledger-format", "keel", "FAIL", "no ledger")
  })

  it("ledgerFormat_passes_whenOverlayLedgerIsAbsent", () => {
    assertStatus("ledger-format", "overlay", "PASS", "no ledger")
  })

  it("ledgerFormat_fails_whenOverlayLedgerHoldsACoreRow", () => {
    harness.box.writeLedger("overlay/ledger.tsv", [ledgerRow("C-sneaky")])
    assertStatus("ledger-format", "overlay", "FAIL", "overlay rows live only in the overlay ledger")
  })

  it("ledgerFormat_passes_forTheShippedOverlayExample", () => {
    harness.box.write("overlay/ledger.tsv", readText(path.join(CHECKOUT, "examples", "ledger-smoke", "ledger.tsv")))
    assertStatus("ledger-format", "overlay", "PASS", "1 rows")
  })

  it("ledgerFormat_namesEveryViolationOfARowWithTheQuotedValue", () => {
    keelRows(charterRow("K1"), ledgerRow("C-demo", { scope: "nowhere", type: "odd", metric: "bogus" }))
    const item = harness.assertion("ledger-format", "keel")
    assert.ok(item.detail.includes('unknown scope "nowhere"'), item.detail)
    assert.ok(item.detail.includes('unknown type "odd"'), item.detail)
  })

  it("idUnique_fails_whenAnIdRepeatsAcrossLedgers", () => {
    harness.box.writeLedger("overlay/ledger.tsv", [ledgerRow("O-x", { scope: "overlay" }), ledgerRow("O-x", { scope: "overlay" })])
    assertStatus("id-unique", "all", "FAIL", "O-x")
  })

  it("coreCap_fails_whenElevenCoreRowsAreActive", () => {
    keelRows(charterRow("K1"), ...Array.from({ length: 11 }, (_, number) => ledgerRow(`C-r${number}`)))
    assertStatus("caps", "core", "FAIL", "11/10")
  })

  it("coreCap_excludesFloorAndRetiredRows", () => {
    const rows = Array.from({ length: 10 }, (_, number) => ledgerRow(`C-r${number}`))
    rows.push(ledgerRow("C-old", { status: "retired" }))
    rows.push(ledgerRow("F-demo", { type: "floor", justification: "Why.", review_by: "-" }))
    keelRows(charterRow("K1"), ...rows)
    assertStatus("caps", "core", "PASS", "10/10")
  })

  it("overlayCap_allowsSixteenActiveRows_andFailsOnSeventeen", () => {
    const rows = Array.from({ length: 17 }, (_, number) => ledgerRow(`O-r${number}`, { scope: "overlay" }))
    harness.box.writeLedger("overlay/ledger.tsv", rows.slice(0, 16))
    assertStatus("caps", "overlay", "PASS", "16/16")
    harness.box.writeLedger("overlay/ledger.tsv", rows)
    assertStatus("caps", "overlay", "FAIL", "17/16")
  })

  it("stacksCap_fails_whenSixStacksHaveRows", () => {
    keelRows(charterRow("K1"), ...Array.from({ length: 6 }, (_, number) => ledgerRow(`S-r${number}`, { scope: `stack:s${number}` })))
    assertStatus("caps", "stacks", "FAIL", "6/5")
    assertStatus("caps", "stack:s0", "PASS", "1/10")
  })

  it("ruleOfTwo_fails_whenOneIncidentAndGraceIsOver", () => {
    keelRows(charterRow("K1"), ledgerRow("C-demo", { incidents: "docs/incidents/one.md", grace_until: PAST }))
    assertStatus("rule-of-two", "keel", "FAIL", "C-demo: 1 of 2 incident refs")
  })

  it("ruleOfTwo_isGrace_whenOneIncidentBeforeGraceUntil", () => {
    keelRows(charterRow("K1"), ledgerRow("C-demo", { incidents: "-", grace_until: FUTURE }))
    assertStatus("rule-of-two", "keel", "GRACE", "in grace: C-demo")
  })

  it("ruleOfTwo_fails_whenAnIncidentFileIsMissing", () => {
    keelRows(charterRow("K1"), ledgerRow("C-demo", { incidents: "docs/incidents/one.md,docs/incidents/gone.md" }))
    assertStatus("rule-of-two", "keel", "FAIL", "missing incident files: docs/incidents/gone.md")
  })

  it("ruleOfTwo_fails_whenKeelLedgerCitesPrivateRefs", () => {
    keelRows(charterRow("K1"), ledgerRow("C-demo", { incidents: "private:a,private:b" }))
    assertStatus("rule-of-two", "keel", "FAIL", "private refs belong only in the overlay ledger")
  })

  it("ruleOfTwo_passes_whenOverlayRowCitesTwoPrivateRefs", () => {
    harness.box.writeLedger("overlay/ledger.tsv", [ledgerRow("O-demo", { scope: "overlay", incidents: "private:a,private:b" })])
    harness.box.fire("O-demo")
    assertStatus("rule-of-two", "overlay", "PASS", "1 rows checked")
  })

  it("ruleOfTwo_reportsFeedbackMemories_asIncidentCandidates_whenARowLacksIncidents", () => {
    keelRows(charterRow("K1"), ledgerRow("C-demo", { incidents: "-", grace_until: FUTURE }))
    harness.box.write("data/projects/p1/memory/slow-tests.md", "---\nname: slow-tests\nmetadata:\n  type: feedback\n---\n\nnote\n")
    harness.box.write("data/projects/p2/memory/no-mocks.md", "---\nname: no-mocks\ntype: feedback\n---\n\nnote\n")
    harness.box.write("data/projects/p1/memory/feedback_named_project.md", "---\nname: x\nmetadata:\n  type: project\n---\n\ntype: feedback\n")
    harness.box.write("data/projects/p1/memory/MEMORY.md", "- [Slow tests](slow-tests.md) — type: feedback\n")
    const item = assertStatus("rule-of-two", "keel", "GRACE", "incident candidates (feedback memories): slow-tests.md; no-mocks.md")
    assert.ok(!item.detail.includes("feedback_named_project.md"))
    assert.ok(!item.detail.includes("MEMORY.md"))
  })

  it("ruleOfTwo_omitsFeedbackMemories_whenEveryRowHasItsIncidents", () => {
    harness.box.write("data/projects/p1/memory/slow-tests.md", "---\nmetadata:\n  type: feedback\n---\n")
    const item = assertStatus("rule-of-two", "keel", "PASS")
    assert.ok(!item.detail.includes("incident candidates"))
  })

  it("metrics_fail_whenRowCountsZeroAfterGrace", () => {
    keelRows(charterRow("K1"), ledgerRow("C-silent", { grace_until: PAST }))
    assertStatus("metrics", "keel", "FAIL", "C-silent: 0 items for fires:C-silent")
  })

  it("metrics_fail_whenRowHasNoMetric", () => {
    keelRows(charterRow("K1"), ledgerRow("C-demo", { metric: "-", grace_until: FUTURE }))
    assertStatus("metrics", "keel", "FAIL", "C-demo: row has no metric")
  })

  function runnerRows(names: string[]): void {
    keelRows(charterRow("K1"), ...names.map((name) => ledgerRow(`C-${name}`, { metric: `run:${name}` })))
  }

  function writeRunner(name: string, body: string): void {
    harness.box.write(`keel/measure/metrics/${name}`, `#!/bin/bash\n${body}\n`, true)
  }

  it("metrics_runsRunnersAtTheSameTime_soSlowRunnersAddUpToTheSlowestOne", () => {
    const names = ["rv-a", "rv-b", "rv-c"]
    runnerRows(names)
    for (const name of names) {
      writeRunner(name, [
        'dir="$KEEL_DATA_DIR/rendezvous"; mkdir -p "$dir"; touch "$dir/' + name + '"',
        'for _ in $(seq 50); do [ "$(ls "$dir" | wc -l)" -ge ' + names.length + ' ] && break; sleep 0.1; done',
        '[ "$(ls "$dir" | wc -l)" -ge ' + names.length + ' ] || { echo "no peer runner started" >&2; exit 3; }',
        'echo \'{"count": 1, "items": ["' + name + '"]}\'',
      ].join("\n"))
    }
    assertStatus("metrics", "keel", "PASS", "4 rows checked")
  })

  it("metrics_boundsHowManyRunnersRunAtOnce_andStillEvaluatesEveryRow", () => {
    const names = Array.from({ length: MAX_CONCURRENT_RUNNERS + 3 }, (_, index) => `slow-${index}`)
    runnerRows(names)
    for (const name of names) {
      writeRunner(name, [
        'echo "start" >> "$KEEL_DATA_DIR/activity.log"',
        "sleep 0.3",
        'echo "end" >> "$KEEL_DATA_DIR/activity.log"',
        'echo \'{"count": 1, "items": []}\'',
      ].join("\n"))
    }
    assertStatus("metrics", "keel", "PASS", `${names.length + 1} rows checked`)
    let running = 0
    let peak = 0
    for (const event of readText(path.join(harness.box.data, "activity.log")).split("\n").filter((line) => line !== "")) {
      running += event === "start" ? 1 : -1
      peak = Math.max(peak, running)
    }
    assert.ok(peak > 1, `runners ran one at a time (peak ${peak})`)
    assert.ok(peak <= MAX_CONCURRENT_RUNNERS, `peak ${peak} runners exceeds the bound ${MAX_CONCURRENT_RUNNERS}`)
  })

  it("metrics_saysWhyARunnerCouldNotRun_withTheTextMeasureRunPrints", () => {
    runnerRows(["noshebang"])
    const runner = harness.box.write("keel/measure/metrics/noshebang", "echo '{\"count\": 1, \"items\": []}'\n", true)
    const [, run] = harness.box.runJson("run", ["C-noshebang"])
    assert.equal(run.error, `runner noshebang could not run: spawnSync ${runner} ENOEXEC`)
    assertStatus("metrics", "keel", "FAIL", `failing: C-noshebang: ${run.error}`)
  })

  it("metrics_namesEveryFailingRunnerInRowOrder_whateverOrderTheRunnersFinish", () => {
    runnerRows(["first-slow", "second-fast", "third-missing"])
    writeRunner("first-slow", 'sleep 0.5; echo "late" >&2; exit 3')
    writeRunner("second-fast", 'echo "early" >&2; exit 4')
    fs.rmSync(path.join(harness.box.keel, "measure", "metrics", "third-missing"), { force: true })
    assertStatus(
      "metrics", "keel", "FAIL",
      "failing: C-first-slow: runner first-slow exited 3: late; C-second-fast: runner second-fast exited 4: early; C-third-missing: no runner measure/metrics/third-missing in keel or overlay",
    )
  })

  const crashesIdTaggingFirst = (name: string) => name === "PrinciplesMdCannotBeRead"
  for (const { name, breakConfig, cause } of UNREADABLE_EVAL_CONFIGS.filter(({ name }) => !crashesIdTaggingFirst(name))) {
    it(`metrics_reportsAnEvalsRowError_when${name}`, () => {
      givenKeelPluginEnabled(harness.box)
      keelRows(charterRow("K1"), ledgerRow("C-evals", { layer: "skill", enforced_at: "skill:demo", why_not_stronger: "Judgment.", metric: "evals:demo" }))
      harness.box.appendLog("keel-evals.jsonl", { ts: NOW_TS, eval_id: "demo", rule_id: "C-evals", case: "suite", pass: true, model: "m" })
      breakConfig(harness.box)
      const item = assertStatus("metrics", "keel", "FAIL", "C-evals: cannot fingerprint the current config of eval demo: ")
      assert.match(item.detail, cause)
    })
  }

  it("metrics_isGrace_whenRowCountsZeroBeforeGraceUntil", () => {
    keelRows(charterRow("K1"), ledgerRow("C-silent", { grace_until: FUTURE }))
    assertStatus("metrics", "keel", "GRACE", "C-silent")
  })

  it("expiry_warnsListingExpiredIds_whenARowIsPastReviewBy", () => {
    keelRows(charterRow("K1"), ledgerRow("C-demo"), ledgerRow("C-silent", { review_by: PAST, grace_until: FUTURE }))
    const item = assertStatus("expiry", "all", "WARN", "past review_by: C-silent (run measure/propose")
    assert.ok(!item.detail.includes("C-demo"))
  })

  it("expiry_passes_whenNoRowIsPastReviewBy", () => {
    keelRows(charterRow("K1"), ledgerRow("C-demo"))
    assertStatus("expiry", "all", "PASS", "no row past review_by")
  })
})

describe("file checks", () => {
  const assertStatus = (check: string, scope: string, status: string, detail: string = "") => harness.assertStatus(check, scope, status, detail)

  function writeSettings(scripts: string[]): void {
    const groups = scripts.map((name) => ({ matcher: "Bash", hooks: [{ type: "command", command: `node /k/hooks/${name}.js --flag` }] }))
    harness.box.write("data/settings.json", JSON.stringify({ model: "x", hooks: { PreToolUse: groups } }))
  }

  it("hookScriptCap_fails_whenNineDistinctScriptsAreRegistered", () => {
    writeSettings(Array.from({ length: 9 }, (_, number) => `h${number}`))
    assertStatus("caps", "hook-scripts", "FAIL", "9/8")
  })

  it("hookScriptCap_countsAScriptOnce_whenRegisteredForSeveralEvents", () => {
    writeSettings(Array(9).fill("same"))
    assertStatus("caps", "hook-scripts", "PASS", "1/8: /k/hooks/same.js")
  })

  it("hookScriptCap_fails_whenSettingsJsonIsNotJson", () => {
    harness.box.write("data/settings.json", "{oops")
    assertStatus("caps", "hook-scripts", "FAIL", "settings.json unreadable: ")
  })

  it("memoryIndexCap_warns_whenAnIndexExceeds8192Bytes", () => {
    harness.box.write("data/projects/p1/memory/MEMORY.md", "x".repeat(8193))
    assertStatus("caps", "memory-index", "WARN", "8193 bytes")
  })

  it("memoryIndexCap_passes_whenAnIndexIsExactly8192Bytes", () => {
    harness.box.write("data/projects/p1/memory/MEMORY.md", "x".repeat(8192))
    assertStatus("caps", "memory-index", "PASS", "1 indexes within 8192 bytes")
  })

  it("idTagging_fails_whenAPrinciplesBulletHasNoId", () => {
    harness.box.write("keel/PRINCIPLES.md", "- [K1] Tagged.\n- Untagged rule.\n")
    assertStatus("id-tagging", "principles", "FAIL", "line 2: bullet without [ID]")
  })

  it("idTagging_failsOnABulletAfterALoneCarriageReturn", () => {
    harness.box.write("keel/PRINCIPLES.md", "# Principles\n\n- [K1] Tagged.\r- untagged bullet\n")
    assertStatus("id-tagging", "principles", "FAIL", "line 4: bullet without [ID]")
  })

  it("idTagging_keepsAUnicodeLineSeparatorOrFormFeedInsideTheLine", () => {
    harness.box.write("keel/PRINCIPLES.md", "# Principles\n\n- [K1] Tagged.\u2028- more\f- text\n")
    assertStatus("id-tagging", "principles", "PASS", "3 lines checked")
  })

  it("idTagging_numbersTheRulesSectionOfASkillByCrlfLines", () => {
    harness.box.write("keel/skills/demo/SKILL.md", "# Demo\r\n\r\n## Rules\r\n\r\n- [K1] Tagged.\r\n- untagged bullet\r\n")
    assertStatus("id-tagging", "skill:demo", "FAIL", "line 6: bullet without [ID]")
  })

  it("idTagging_fails_whenATagNamesNoLedgerRow", () => {
    harness.box.write("keel/PRINCIPLES.md", "1. [C-ghost] Unknown.\n")
    assertStatus("id-tagging", "principles", "FAIL", "line 1: unknown id [C-ghost]")
  })

  it("idTagging_acceptsK5SubchecksAndSkipsFencedCode", () => {
    harness.box.write("keel/PRINCIPLES.md", "- [K5.16] Tests read as a spec.\n```\n- not a rule\n```\n")
    assertStatus("id-tagging", "principles", "PASS")
  })

  it("idTagging_checksRulesAfterALongerOuterFence_thatHoldsAShorterOne", () => {
    harness.box.write("keel/skills/demo/SKILL.md", "# Demo\n\n## Rules\n\n- [K1] Tagged.\n````markdown\n```\n````\n- untagged real rule\n")
    assertStatus("id-tagging", "skill:demo", "FAIL", "line 9: bullet without [ID]")
  })

  it("idTagging_keepsTheRulesSectionOpen_pastAHeadingInsideAFence", () => {
    harness.box.write("keel/skills/demo/SKILL.md", "# Demo\n\n## Rules\n\n- [K1] Tagged.\n```markdown\n## Example\n```\n- untagged real rule\n")
    assertStatus("id-tagging", "skill:demo", "FAIL", "line 9: bullet without [ID]")
  })

  it("idTagging_checksRulesAfterALineThatOpensWithInlineCode", () => {
    harness.box.write("keel/PRINCIPLES.md", "```foo``` is inline code\n- untagged\n")
    assertStatus("id-tagging", "principles", "FAIL", "line 2: bullet without [ID]")
  })

  it("idTagging_warns_whenPrinciplesIsAbsent", () => {
    fs.rmSync(path.join(harness.box.keel, "PRINCIPLES.md"))
    assertStatus("id-tagging", "principles", "WARN", "absent")
  })

  it("idTagging_checksOnlyTheRulesSectionOfASkill", () => {
    harness.box.write("keel/skills/demo/SKILL.md", "# Demo\n\n- free bullet\n\n## Rules\n\n- [K1] Tagged.\n- Untagged.\n\n## Usage\n\n- free again\n")
    assertStatus("id-tagging", "skill:demo", "FAIL", "line 8: bullet without [ID]")
  })

  it("idTagging_checksTheRulesSection_whenTheHeadingCarriesAQualifier", () => {
    harness.box.write("keel/skills/demo/SKILL.md", "# Demo\n\n## Rules (hard)\n\n- [K1] Tagged.\n- Untagged.\n")
    assertStatus("id-tagging", "skill:demo", "FAIL", "line 6: bullet without [ID]")
  })

  it("idTagging_checksTheRulesSection_whenTheHeadingEndsWithAColon", () => {
    harness.box.write("keel/skills/demo/SKILL.md", "# Demo\n\n## Rules:\n\n- Untagged.\n")
    assertStatus("id-tagging", "skill:demo", "FAIL", "line 5: bullet without [ID]")
  })

  it("idTagging_checksTheRulesSection_whenTheHeadingIsLowercase", () => {
    harness.box.write("keel/skills/demo/SKILL.md", "# Demo\n\n## rules\n\n- Untagged.\n")
    assertStatus("id-tagging", "skill:demo", "FAIL", "line 5: bullet without [ID]")
  })

  it("idTagging_failsTheSkillsTotal_whenNoSkillHasARuleBullet", () => {
    harness.box.write("keel/skills/demo/SKILL.md", "# Demo\n\n## Rule list\n\n- Untagged.\n")
    assertStatus("id-tagging", "skill:demo", "PASS")
    assertStatus("id-tagging", "skills", "FAIL", "0 rule bullets")
  })

  it("idTagging_passesTheSkillsTotal_whenOneSkillHasATaggedRule", () => {
    harness.box.write("keel/skills/other/SKILL.md", "# Other\n\nNo rules here.\n")
    assertStatus("id-tagging", "skills", "PASS", "1 rule bullets across 2 skills")
  })

  it("idTagging_checksPersonalFromTheOverlay", () => {
    harness.box.write("overlay/PERSONAL.md", "* plain preference\n")
    assertStatus("id-tagging", "personal", "FAIL", "line 1")
  })

  it("firesRuleIds_fails_whenALogLineNamesAnUnknownId", () => {
    harness.box.fire("-")
    assertStatus("fires-rule-ids", "all", "FAIL", "unknown rule_ids: -")
  })

  it("firesRuleIds_acceptsOverlayRepoRuleIds", () => {
    harness.box.write("overlay/git-guard/repo-rules.tsv", "origin_glob\taction\tpattern\trule_id\tmessage\nacmecorp/*\tdeny-path\t*.sql\tO-files\tNo SQL.\n")
    harness.box.fire("O-files")
    assertStatus("fires-rule-ids", "all", "PASS")
  })

  const contractMisses = (count: number, ts: string, hook: string = "report-gate") => {
    for (let index = 0; index < count; index += 1) {
      harness.box.appendLog("keel-fires.jsonl", { ts, rule_id: "K2", hook, outcome: "contract-miss", session: "-" })
    }
  }

  it("contractMissCap_passes_whenTodayAndYesterdayHoldTwentyContractMisses", () => {
    contractMisses(15, NOW_TS)
    contractMisses(5, addDays(TODAY, -1) + "T09:00:00Z", "ship-gate")
    harness.box.fire("K2", NOW_TS, "warn")
    assertStatus("contract-miss-cap", "all", "PASS", "20 in the last 2 days (cap 20)")
  })

  it("contractMissCap_failsNamingEachHook_whenTodayAndYesterdayHoldMoreThanTwenty", () => {
    contractMisses(2, addDays(TODAY, -1) + "T09:00:00Z", "ship-gate")
    contractMisses(19, NOW_TS)
    assertStatus("contract-miss-cap", "all", "FAIL", "21 in the last 2 days (cap 20): report-gate 19; ship-gate 2")
  })

  it("contractMissCap_ignoresContractMissesOlderThanYesterday", () => {
    contractMisses(30, addDays(TODAY, -2) + "T23:59:59Z")
    assertStatus("contract-miss-cap", "all", "PASS", "0 in the last 2 days (cap 20)")
  })

  it("boundary_fails_whenATrackedFileHitsTheLexicon", () => {
    harness.box.write("keel/docs/leak.md", "Built for AcmeCorp.\n")
    harness.box.commitAll(harness.box.keel)
    assertStatus("boundary", "keel", "FAIL", "docs/leak.md:1 lexicon:1")
  })

  it("boundary_ignoresUntrackedFiles", () => {
    harness.box.write("keel/scratch.md", "acmecorp\n")
    assertStatus("boundary", "keel", "PASS")
  })

  it("boundary_fails_whenOverlayLexiconIsAbsent", () => {
    fs.rmSync(path.join(harness.box.overlay, "boundary", "lexicon.txt"))
    assertStatus("boundary", "keel", "FAIL", "overlay lexicon absent")
  })

  it("boundary_fails_whenOverlayLexiconHasNoTerms", () => {
    harness.box.write("overlay/boundary/lexicon.txt", "# none yet\n")
    assertStatus("boundary", "keel", "FAIL", "has no terms")
  })

  it("linkIntegrity_fails_whenLinkCheckReportsProblems", () => {
    harness.box.write("stubs/link", '#!/bin/bash\necho \'{"actions":[],"problems":[{"kind":"dangling","path":"skills/x","detail":"-"}]}\'\nexit 1\n', true)
    assertStatus("link-integrity", "all", "FAIL", "dangling skills/x")
  })

  it("linkIntegrity_fails_whenLinkToolIsMissing", () => {
    fs.rmSync(harness.box.linkStub)
    assertStatus("link-integrity", "all", "FAIL", "link tool not executable")
  })

  it("dangling_fails_whenALinkedSkillPointsNowhere", () => {
    const { box } = harness
    fs.mkdirSync(path.join(box.data, "skills", "real"), { recursive: true })
    fs.symlinkSync(path.join(box.root, "gone"), path.join(box.data, "skills", "real", "SKILL.md"))
    fs.symlinkSync(box.keel, path.join(box.data, "skills", "alive"))
    assertStatus("dangling", "data", "FAIL", "1 dangling links: skills/real/SKILL.md")
  })

  it("dangling_listsEachDirectorysLinksBeforeItsSubdirectories", () => {
    const { box } = harness
    const skills = path.join(box.data, "skills")
    fs.mkdirSync(path.join(skills, "a"), { recursive: true })
    for (const link of ["a/z", "a-b", "c"]) fs.symlinkSync(path.join(box.root, "gone"), path.join(skills, link))
    assertStatus("dangling", "data", "FAIL", "3 dangling links: skills/a-b; skills/c; skills/a/z")
  })

  it("dangling_recursesIntoSubdirectoriesInUtf16Order_likeTheBaseWalk", () => {
    const { box } = harness
    const skills = path.join(box.data, "skills")
    for (const [directory, name] of [["\u{1F600}", "x"], ["\uFF10", "y"]] as const) {
      fs.mkdirSync(path.join(skills, directory), { recursive: true })
      fs.symlinkSync(path.join(box.root, "gone"), path.join(skills, directory, name))
    }
    assertStatus("dangling", "data", "FAIL", "2 dangling links: skills/\u{1F600}/x; skills/\uFF10/y")
  })

  it("assertionCap_fails_whenSkillsOutgrowTheAllowance", () => {
    for (let number = 0; number < 30; number++) harness.box.write(`keel/skills/s${number}/SKILL.md`, "## Rules\n\n- [K1] Tagged.\n")
    const [completed, result] = harness.runSmoke()
    const capItem = result.assertions.find((item) => item.check === "assertion-cap")
    assert.deepEqual([capItem?.status, result.cap, completed.status], ["FAIL", 44, 1])
    assert.ok(result.count > 44)
  })
})
