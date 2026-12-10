import assert from "node:assert/strict"
import { afterEach, beforeEach, describe, it } from "node:test"
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"

import { skillCatalogSha256 } from "../../measure/evals/lib/evalkit/skillcatalog.ts"
import { addDays } from "../../measure/lib/measurekit/dates.ts"
import { FUTURE, NOW_TS, PAST, TODAY, MeasureSandbox, UNREADABLE_EVAL_CONFIGS, givenKeelPluginEnabled, ledgerRow } from "./helpers.ts"
import type { LedgerRowValues } from "./helpers.ts"

describe("measure run", () => {
  let box: MeasureSandbox

  beforeEach(() => {
    box = new MeasureSandbox()
  })
  afterEach(() => box.cleanup())

  const givenKeelRows = (...rows: LedgerRowValues[]) => box.writeLedger("keel/ledger.tsv", rows)

  it("run_countsFiresInWindow_excludingErrorsAndOtherIds", () => {
    givenKeelRows(ledgerRow("C-demo"))
    box.fire("C-demo")
    box.fire("C-demo", NOW_TS, "pass")
    box.fire("C-demo", NOW_TS, "error")
    box.fire("C-other")
    box.fire("C-demo", addDays(TODAY, -90) + "T00:00:00Z")
    const [completed, result] = box.runJson("run", ["C-demo"])
    assert.equal(completed.status, 0, completed.stderr)
    assert.deepEqual([result.id, result.metric, result.count, result.status], ["C-demo", "fires:C-demo", 2, "PASS"])
  })

  it("run_countsNoFire_fromAProbeSession", () => {
    givenKeelRows(ledgerRow("C-demo"))
    box.fire("C-demo")
    box.appendLog("keel-fires.jsonl", { ts: NOW_TS, rule_id: "C-demo", hook: "ship-gate", outcome: "deny", session: "s1" })
    box.appendLog("keel-fires.jsonl", { ts: NOW_TS, rule_id: "C-demo", hook: "ship-gate", outcome: "deny", session: "0f8fad5b-d9cb-469f-a165-70867728950e" })
    const [, result] = box.runJson("run", ["C-demo"])
    assert.equal(result.count, 2)
  })

  it("run_countsNoFire_markedProcedural", () => {
    givenKeelRows(ledgerRow("C-demo"))
    box.fire("C-demo")
    box.appendLog("keel-fires.jsonl", { ts: NOW_TS, rule_id: "C-demo", hook: "git-guard", outcome: "deny", session: "-", kind: "procedural" })
    const [, result] = box.runJson("run", ["C-demo"])
    assert.equal(result.count, 1)
  })

  it("run_countsNoFire_whoseTimestampIsNotAString", () => {
    givenKeelRows(ledgerRow("C-demo", { grace_until: PAST }))
    box.appendLog("keel-fires.jsonl", { ts: null, rule_id: "C-demo", hook: "ship-gate", outcome: "deny", session: "-" })
    box.appendLog("keel-fires.jsonl", { ts: 20991231, rule_id: "C-demo", hook: "ship-gate", outcome: "deny", session: "-" })
    const [completed, result] = box.runJson("run", ["C-demo"])
    assert.deepEqual([completed.status, result.count, result.status], [1, 0, "FAIL"])
  })

  it("run_skipsContractMissLines_becauseTheyRecordAPayloadChangeNotADecision", () => {
    givenKeelRows(ledgerRow("C-demo"))
    box.fire("C-demo")
    box.fire("C-demo", NOW_TS, "contract-miss")
    const [, result] = box.runJson("run", ["C-demo"])
    assert.equal(result.count, 1)
  })

  it("run_skipsWarnLines_becauseTheHookLetTheActionThroughWithoutADecision", () => {
    givenKeelRows(ledgerRow("C-demo", { grace_until: PAST }))
    box.fire("C-demo", NOW_TS, "warn")
    box.fire("C-demo", NOW_TS, "warn")
    let [completed, result] = box.runJson("run", ["C-demo"])
    assert.deepEqual([completed.status, result.count, result.status], [1, 0, "FAIL"])
    box.fire("C-demo", NOW_TS, "deny")
    box.fire("C-demo", NOW_TS, "pass")
    box.fire("C-demo", NOW_TS, "record")
    ;[completed, result] = box.runJson("run", ["C-demo"])
    assert.deepEqual([completed.status, result.count, result.status], [0, 3, "PASS"])
  })

  it("run_includesOlderFires_whenSinceIsGiven", () => {
    givenKeelRows(ledgerRow("C-demo"))
    box.fire("C-demo", "2020-01-02T00:00:00Z")
    const [, result] = box.runJson("run", ["C-demo", "--since", "2020-01-01"])
    assert.equal(result.count, 1)
  })

  it("run_reportsGrace_whenZeroItemsBeforeGraceUntil", () => {
    givenKeelRows(ledgerRow("C-demo", { grace_until: FUTURE }))
    const [completed, result] = box.runJson("run", ["C-demo"])
    assert.deepEqual([completed.status, result.count, result.status], [0, 0, "GRACE"])
  })

  it("run_failsWithExitOne_whenZeroItemsAfterGraceUntil", () => {
    givenKeelRows(ledgerRow("C-demo", { grace_until: PAST }))
    const [completed, result] = box.runJson("run", ["C-demo"])
    assert.deepEqual([completed.status, result.status], [1, "FAIL"])
  })

  it("run_countsNothing_forEvalsMetric_whenTheNewestLineFailsAfterAnOlderPass", () => {
    givenKeelRows(ledgerRow("C-demo", { metric: "evals:demo" }))
    box.appendLog("keel-evals.jsonl", { ts: "2026-11-02T10:00:00Z", eval_id: "demo", rule_id: "C-demo", case: "b", pass: false, model: "m" })
    box.appendLog("keel-evals.jsonl", { ts: "2026-11-01T10:00:00Z", eval_id: "demo", rule_id: "C-demo", case: "a", pass: true, model: "m" })
    const [completed, result] = box.runJson("run", ["C-demo", "--since", "2026-10-01"])
    assert.deepEqual([completed.status, result.count, result.status], [1, 0, "FAIL"])
  })

  it("run_countsOneItem_forEvalsMetric_whenTheNewestOfManyLinesPasses", () => {
    givenKeelRows(ledgerRow("C-demo", { metric: "evals:demo" }))
    box.appendLog("keel-evals.jsonl", { ts: "2026-11-03T10:00:00Z", eval_id: "demo", rule_id: "C-demo", case: "c", pass: true, model: "m" })
    box.appendLog("keel-evals.jsonl", { ts: "2026-11-01T10:00:00Z", eval_id: "demo", rule_id: "C-demo", case: "a", pass: true, model: "m" })
    box.appendLog("keel-evals.jsonl", { ts: "2026-11-02T10:00:00Z", eval_id: "demo", rule_id: "C-demo", case: "b", pass: false, model: "m" })
    const [, result] = box.runJson("run", ["C-demo", "--since", "2026-10-01"])
    assert.deepEqual([result.count, result.items.map((item: { case: string }) => item.case), result.status], [1, ["c"], "PASS"])
  })

  it("run_countsNothing_forEvalsMetric_whenALaterLineInTheFileSharesTheNewestTsAndFails", () => {
    givenKeelRows(ledgerRow("C-demo", { metric: "evals:demo" }))
    box.appendLog("keel-evals.jsonl", { ts: "2026-11-02T10:00:00Z", eval_id: "demo", rule_id: "C-demo", case: "a", pass: true, model: "m" })
    box.appendLog("keel-evals.jsonl", { ts: "2026-11-02T10:00:00Z", eval_id: "demo", rule_id: "C-demo", case: "b", pass: false, model: "m" })
    const [completed, result] = box.runJson("run", ["C-demo", "--since", "2026-10-01"])
    assert.deepEqual([completed.status, result.count, result.status], [1, 0, "FAIL"])
  })

  it("run_countsNothing_forEvalsMetric_whenTheOnlyPassingLineIsBeforeSince", () => {
    givenKeelRows(ledgerRow("C-demo", { metric: "evals:demo", grace_until: PAST }))
    box.appendLog("keel-evals.jsonl", { ts: "2026-09-01T10:00:00Z", eval_id: "demo", rule_id: "C-demo", case: "a", pass: true, model: "m" })
    const [completed, result] = box.runJson("run", ["C-demo", "--since", "2026-10-01"])
    assert.deepEqual([completed.status, result.count, result.status], [1, 0, "FAIL"])
  })

  const givenEvalLine = (fields: Record<string, unknown>) =>
    box.appendLog("keel-evals.jsonl", { eval_id: "demo", rule_id: "C-demo", case: "suite", model: "m", ...fields })
  const regradeOf = (runTs: string | null) => ({ regraded_from: "keel-eval-demo-old", grader: "g", run_ts: runTs })

  it("run_countsNothing_forEvalsMetric_whenAPassingRegradeIsOfARunOlderThanAFailingRun", () => {
    givenKeelRows(ledgerRow("C-demo", { metric: "evals:demo" }))
    givenEvalLine({ ts: "2026-11-01T10:20:00Z", run_ts: "2026-11-01T10:00:00Z", pass: true })
    givenEvalLine({ ts: "2026-11-02T10:20:00Z", pass: false })
    givenEvalLine({ ts: "2026-11-03T10:00:00Z", pass: true, ...regradeOf("2026-11-01T10:00:00Z") })
    const [completed, result] = box.runJson("run", ["C-demo", "--since", "2026-10-01"])
    assert.deepEqual([completed.status, result.count, result.status], [1, 0, "FAIL"])
  })

  it("run_countsNothing_forEvalsMetric_whenAPassingRegradesRunStartedBeforeSince", () => {
    givenKeelRows(ledgerRow("C-demo", { metric: "evals:demo", grace_until: PAST }))
    givenEvalLine({ ts: "2026-11-03T10:00:00Z", pass: true, ...regradeOf("2026-09-01T10:00:00Z") })
    const [completed, result] = box.runJson("run", ["C-demo", "--since", "2026-10-01"])
    assert.deepEqual([completed.status, result.count, result.status], [1, 0, "FAIL"])
  })

  it("run_countsNothing_forEvalsMetric_whenAPassingRegradeHasNoRunTime", () => {
    givenKeelRows(ledgerRow("C-demo", { metric: "evals:demo", grace_until: PAST }))
    givenEvalLine({ ts: "2026-11-03T10:00:00Z", pass: true, ...regradeOf(null) })
    const [completed, result] = box.runJson("run", ["C-demo", "--since", "2026-10-01"])
    assert.deepEqual([completed.status, result.count, result.status], [1, 0, "FAIL"])
  })

  it("run_countsOneItem_forEvalsMetric_whenAPassingRegradeIsOfTheNewestRun", () => {
    givenKeelRows(ledgerRow("C-demo", { metric: "evals:demo" }))
    givenEvalLine({ ts: "2026-11-02T10:20:00Z", run_ts: "2026-11-02T10:00:00Z", pass: false })
    givenEvalLine({ ts: "2026-11-03T10:00:00Z", pass: true, ...regradeOf("2026-11-02T10:00:00Z") })
    const [, result] = box.runJson("run", ["C-demo", "--since", "2026-10-01"])
    assert.deepEqual([result.count, result.items.map((item: { ts: string }) => item.ts), result.status], [1, ["2026-11-03T10:00:00Z"], "PASS"])
  })

  it("run_countsNothing_forEvalsMetric_whenTheNewestLineIsAFailingRegrade", () => {
    givenKeelRows(ledgerRow("C-demo", { metric: "evals:demo" }))
    givenEvalLine({ ts: "2026-11-02T10:20:00Z", run_ts: "2026-11-02T10:00:00Z", pass: true })
    givenEvalLine({ ts: "2026-11-03T10:00:00Z", pass: false, ...regradeOf("2026-11-02T10:00:00Z") })
    const [completed, result] = box.runJson("run", ["C-demo", "--since", "2026-10-01"])
    assert.deepEqual([completed.status, result.count, result.status], [1, 0, "FAIL"])
  })

  it("run_usesOverlayRunner_whenKeelHasNone", () => {
    givenKeelRows(ledgerRow("C-demo", { metric: "run:demo-runner" }))
    box.write("overlay/measure/metrics/demo-runner", '#!/bin/bash\necho \'{"count": 2, "items": ["a", "b"]}\'\n', true)
    const [, result] = box.runJson("run", ["C-demo"])
    assert.deepEqual([result.count, result.items, result.status], [2, ["a", "b"], "PASS"])
  })

  it("run_carriesARunnersExtraKeys_butNeverLetsThemReplaceOrFakeTheResultFields", () => {
    givenKeelRows(ledgerRow("C-demo", { metric: "run:extras" }))
    box.write("overlay/measure/metrics/extras", '#!/bin/bash\necho \'{"count": 1, "items": ["a"], "id": "other", "metric": "other", "status": "FAIL", "error": "boom", "note": "kept"}\'\n', true)
    const [completed, result] = box.runJson("run", ["C-demo"])
    assert.equal(completed.status, 0, completed.stderr)
    assert.deepEqual(result, { id: "C-demo", metric: "run:extras", count: 1, items: ["a"], status: "PASS", note: "kept" })
  })

  it("run_failsWithError_whenTheRunnerCountIsABoolean", () => {
    givenKeelRows(ledgerRow("C-demo", { metric: "run:odd" }))
    box.write("keel/measure/metrics/odd", "#!/bin/bash\necho '{\"count\": true, \"items\": []}'\n", true)
    const [completed, result] = box.runJson("run", ["C-demo"])
    assert.deepEqual([completed.status, result.status, result.count], [1, "FAIL", 0])
    assert.ok(result.error.includes('must print {"count": int'), result.error)
  })

  it("run_countsTheRunnerCount_whenItIsAnIntegralNumberInAnySpelling", () => {
    givenKeelRows(ledgerRow("C-demo", { metric: "run:odd" }))
    for (const [printed, count] of [["1.0", 1], ["12345678901234567890", 1.2345678901234567e19]] as const) {
      box.write("keel/measure/metrics/odd", `#!/bin/bash\necho '{"count": ${printed}, "items": []}'\n`, true)
      const [completed, result] = box.runJson("run", ["C-demo"])
      assert.deepEqual([completed.status, result.status, result.count], [0, "PASS", count])
    }
  })

  it("run_failsWithError_whenRunnerPrintsNoJson", () => {
    givenKeelRows(ledgerRow("C-demo", { metric: "run:broken", grace_until: FUTURE }))
    box.write("keel/measure/metrics/broken", "#!/bin/bash\necho not-json\n", true)
    const [completed, result] = box.runJson("run", ["C-demo"])
    assert.deepEqual([completed.status, result.status], [1, "FAIL"])
    assert.ok(result.error.includes("did not print one JSON object"))
  })

  it("run_failsWithError_whenRunnerIsMissing", () => {
    givenKeelRows(ledgerRow("C-demo", { metric: "run:absent" }))
    const [completed, result] = box.runJson("run", ["C-demo"])
    assert.equal(completed.status, 1)
    assert.ok(result.error.includes("no runner"))
  })

  it("run_countsOneItem_whenExistsMetricFindsThePath", () => {
    const repo = path.join(box.root, "target")
    box.write("target/lint/rule.cfg", "rule\n")
    box.initRepo(repo, "https://example.invalid/acme/target.git")
    box.commitAll(repo)
    givenKeelRows(ledgerRow("C-demo", { layer: "repo", enforced_at: "repo:acme/target:lint/rule.cfg", metric: `exists:${repo}:HEAD:lint/rule.cfg` }))
    const [, result] = box.runJson("run", ["C-demo"])
    assert.deepEqual([result.count, result.items, result.status], [1, ["HEAD:lint/rule.cfg"], "PASS"])
  })

  it("run_failsExistsMetric_whenThePathIsMissing", () => {
    const repo = path.join(box.root, "target")
    box.write("target/README", "x\n")
    box.initRepo(repo)
    box.commitAll(repo)
    givenKeelRows(ledgerRow("C-demo", { metric: `exists:${repo}:HEAD:lint/rule.cfg` }))
    const [completed, result] = box.runJson("run", ["C-demo"])
    assert.deepEqual([completed.status, result.count, result.status], [1, 0, "FAIL"])
  })

  it("run_findsOverlayRows_fromTheOverlayLedger", () => {
    givenKeelRows(ledgerRow("C-demo"))
    box.writeLedger("overlay/ledger.tsv", [ledgerRow("O-demo", { scope: "overlay", incidents: "private:a,private:b" })])
    box.fire("O-demo")
    const [, result] = box.runJson("run", ["O-demo"])
    assert.deepEqual([result.id, result.status], ["O-demo", "PASS"])
  })

  describe("evals metric on a skill-enforced row", () => {
    const SKILL_FILE = "keel/skills/demo-skill/SKILL.md"
    const PRINCIPLES_FILE = "keel/PRINCIPLES.md"
    const sha = (content: string) => createHash("sha256").update(content).digest("hex")
    const fingerprintOf = (skill: string, principles: string) =>
      ({ link_mode: "plugin", claude_md_sha256: null, principles_md_sha256: sha(principles), skill_md_sha256: sha(skill), session_context_sha256: sha(principles) })

    beforeEach(() => {
      givenKeelPluginEnabled(box)
      box.write(PRINCIPLES_FILE, "# Principles\n")
      givenKeelRows(ledgerRow("C-demo", { layer: "skill", enforced_at: "skill:demo-skill", metric: "evals:demo", grace_until: PAST }))
    })

    it("run_countsThePass_whenTheNewestLineMeasuredTheSkillAsItIsNow", () => {
      box.write(SKILL_FILE, "# skill v2\n")
      givenEvalLine({ ts: NOW_TS, pass: true, ...fingerprintOf("# skill v2\n", "# Principles\n") })
      const [completed, result] = box.runJson("run", ["C-demo"])
      assert.deepEqual([completed.status, result.count, result.status], [0, 1, "PASS"], completed.stderr)
    })

    it("run_failsWithARerunHint_whenTheSkillChangedAfterTheNewestPass", () => {
      box.write(SKILL_FILE, "# skill v2\n")
      givenEvalLine({ ts: NOW_TS, pass: true, ...fingerprintOf("# skill v1\n", "# Principles\n") })
      const [completed, result] = box.runJson("run", ["C-demo"])
      assert.deepEqual([completed.status, result.count, result.status], [1, 0, "FAIL"])
      assert.match(result.error, /skill_md_sha256/)
      assert.match(result.error, /measure\/evals\/eval --model m demo/)
    })

    it("run_countsThePassWithoutANote_whenTheNewestLineMeasuredTheFilesThePluginServes_whileTheCheckoutDiffers", () => {
      const servedSkill = "---\nname: demo-skill\ndescription: The copy the plugin serves.\n---\n"
      box.write(SKILL_FILE, "---\nname: demo-skill\ndescription: The checkout measure runs from.\n---\n")
      box.write("served/skills/demo-skill/SKILL.md", servedSkill)
      box.write("served/PRINCIPLES.md", "# Served principles\n")
      box.installPlugins([{ id: "keel@keel", installPath: path.join(box.root, "stale-cache"), readFromFolder: path.join(box.root, "served") }])
      const servedCatalog = skillCatalogSha256(path.join(box.root, "served"), box.data)
      assert.notEqual(servedCatalog, skillCatalogSha256(box.keel, box.data))
      givenEvalLine({ ts: NOW_TS, pass: true, ...fingerprintOf(servedSkill, "# Served principles\n"), skill_catalog_sha256: servedCatalog })
      const [completed, result] = box.runJson("run", ["C-demo"])
      assert.deepEqual([completed.status, result.count, result.status, result.note], [0, 1, "PASS", undefined], completed.stderr)
    })

    it("run_failsAsStale_whenThePrinciplesChangedAfterTheNewestPass", () => {
      box.write(SKILL_FILE, "# skill\n")
      givenEvalLine({ ts: NOW_TS, pass: true, ...fingerprintOf("# skill\n", "# Old principles\n") })
      const [completed, result] = box.runJson("run", ["C-demo"])
      assert.deepEqual([completed.status, result.status], [1, "FAIL"])
      assert.match(result.error, /principles_md_sha256/)
    })

    it("run_reportsGraceWithTheStaleReason_whenTheRowIsStillInGrace", () => {
      givenKeelRows(ledgerRow("C-demo", { layer: "skill", enforced_at: "skill:demo-skill", metric: "evals:demo", grace_until: FUTURE }))
      box.write(SKILL_FILE, "# skill v2\n")
      givenEvalLine({ ts: NOW_TS, pass: true, ...fingerprintOf("# skill v1\n", "# Principles\n") })
      const [completed, result] = box.runJson("run", ["C-demo"])
      assert.deepEqual([completed.status, result.count, result.status], [0, 0, "GRACE"])
      assert.match(result.error, /skill_md_sha256/)
    })

    it("run_failsAsStaleOnTheSessionContextAlone_whenTheNewestPassPredatesItsFingerprint", () => {
      box.write(SKILL_FILE, "# skill\n")
      const { session_context_sha256: _, ...withoutSessionContext } = fingerprintOf("# skill\n", "# Principles\n")
      givenEvalLine({ ts: NOW_TS, pass: true, ...withoutSessionContext })
      const [completed, result] = box.runJson("run", ["C-demo"])
      assert.deepEqual([completed.status, result.count, result.status], [1, 0, "FAIL"])
      assert.match(result.error, /\(session_context_sha256 changed since\)/)
    })

    for (const { name, breakConfig, cause } of UNREADABLE_EVAL_CONFIGS) {
      it(`run_reportsARowErrorInsteadOfCrashing_when${name}`, () => {
        box.write(SKILL_FILE, "# skill\n")
        givenEvalLine({ ts: NOW_TS, pass: true, ...fingerprintOf("# skill\n", "# Principles\n") })
        breakConfig(box)
        const [completed, result] = box.runJson("run", ["C-demo"])
        assert.deepEqual([completed.status, result?.count, result?.status], [1, 0, "FAIL"], completed.stderr)
        assert.match(result.error, /^cannot fingerprint the current config of eval demo: /)
        assert.match(result.error, cause)
      })
    }

    const LINK_STATE_FILE = "data/state/keel/link-state.json"
    const MALFORMED_LINK_CONFIGS = [
      { name: "TheLinkStateModeIsUnknown", breakConfig: () => box.write(LINK_STATE_FILE, JSON.stringify({ schema: 1, mode: "partial" })), cause: /mode must be "full" or "plugin", got "partial"/ },
      { name: "TheSettingsJsonIsMalformed", breakConfig: () => box.write("data/settings.json", "{not json"), cause: /in JSON at position/ },
      { name: "TheLinkStateIsNotUtf8", breakConfig: () => fs.writeFileSync(path.join(box.root, LINK_STATE_FILE), Buffer.from([0xff, 0xfe])), cause: /link-state\.json is not valid UTF-8/ },
    ]
    for (const { name, breakConfig, cause } of MALFORMED_LINK_CONFIGS) {
      it(`run_reportsARowErrorInsteadOfCrashing_when${name}`, () => {
        box.write(SKILL_FILE, "# skill\n")
        givenEvalLine({ ts: NOW_TS, pass: true, ...fingerprintOf("# skill\n", "# Principles\n") })
        breakConfig()
        const [completed, result] = box.runJson("run", ["C-demo"])
        assert.deepEqual([completed.status, result?.count, result?.status], [1, 0, "FAIL"], completed.stderr)
        assert.match(result.error, /^cannot fingerprint the current config of eval demo: /)
        assert.match(result.error, cause)
      })
    }

    it("run_countsThePassWithANote_whenOnlyTheSkillCatalogChangedSinceIt", () => {
      box.write(SKILL_FILE, "# skill\n")
      const passCatalog = skillCatalogSha256(box.keel, box.data)
      givenEvalLine({ ts: NOW_TS, pass: true, ...fingerprintOf("# skill\n", "# Principles\n"), skill_catalog_sha256: passCatalog })
      box.write("data/skills/owner-skill/SKILL.md", "---\nname: owner-skill\ndescription: Added after the pass.\n---\n")
      const [completed, result] = box.runJson("run", ["C-demo"])
      assert.deepEqual([completed.status, result.count, result.status, result.error], [0, 1, "PASS", undefined], completed.stderr)
      assert.match(result.note, /^the skill catalog changed since eval demo's newest pass; it still counts/)
    })

    it("run_countsThePassWithoutANote_whenTheSkillCatalogIsUnchanged", () => {
      box.write(SKILL_FILE, "# skill\n")
      givenEvalLine({ ts: NOW_TS, pass: true, ...fingerprintOf("# skill\n", "# Principles\n"), skill_catalog_sha256: skillCatalogSha256(box.keel, box.data) })
      const [completed, result] = box.runJson("run", ["C-demo"])
      assert.deepEqual([completed.status, result.count, result.status, result.note], [0, 1, "PASS", undefined], completed.stderr)
    })

    it("run_addsNoCatalogNote_whenTheNewestPassRecordedNoSkillCatalog", () => {
      box.write(SKILL_FILE, "# skill\n")
      givenEvalLine({ ts: NOW_TS, pass: true, ...fingerprintOf("# skill\n", "# Principles\n") })
      box.write("data/skills/owner-skill/SKILL.md", "---\nname: owner-skill\ndescription: Added after the pass.\n---\n")
      const [completed, result] = box.runJson("run", ["C-demo"])
      assert.deepEqual([completed.status, result.count, result.status, result.note], [0, 1, "PASS", undefined], completed.stderr)
    })

    it("run_countsThePassWithANoteNamingTheReadError_whenASkillMdOfTheCatalogCannotBeRead", () => {
      box.write(SKILL_FILE, "# skill\n")
      givenEvalLine({ ts: NOW_TS, pass: true, ...fingerprintOf("# skill\n", "# Principles\n"), skill_catalog_sha256: skillCatalogSha256(box.keel, box.data) })
      fs.chmodSync(box.write("data/skills/locked/SKILL.md", "---\nname: locked\n---\n"), 0o000)
      const [completed, result] = box.runJson("run", ["C-demo"])
      assert.deepEqual([completed.status, result.count, result.status, result.error], [0, 1, "PASS", undefined], completed.stderr)
      assert.match(result.note, /^cannot hash the current skill catalog to compare with eval demo's newest pass: EACCES/)
    })

    it("run_failsAsStale_whenTheNewestPassPredatesConfigFingerprints", () => {
      box.write(SKILL_FILE, "# skill\n")
      givenEvalLine({ ts: NOW_TS, pass: true })
      const [completed, result] = box.runJson("run", ["C-demo"])
      assert.deepEqual([completed.status, result.count, result.status], [1, 0, "FAIL"])
      assert.match(result.error, /skill_md_sha256/)
    })
  })

  it("run_expandsTilde_whenDataAndOverlayDirsStartWithTilde", () => {
    const home = box.env["HOME"] as string
    givenKeelRows(ledgerRow("C-demo"))
    box.writeLedger("home/ov/ledger.tsv", [ledgerRow("O-demo", { scope: "overlay", incidents: "private:a,private:b" })])
    const fires = path.join(home, "kd", "logs", "keel-fires.jsonl")
    fs.mkdirSync(path.dirname(fires), { recursive: true })
    fs.writeFileSync(fires, `{"ts": "${NOW_TS}", "rule_id": "O-demo", "hook": "ship-gate", "outcome": "deny", "session": "-"}\n`)
    box.env["KEEL_DATA_DIR"] = "~/kd"
    box.env["KEEL_OVERLAY_DIR"] = "~/ov"
    const [completed, result] = box.runJson("run", ["O-demo"])
    assert.equal(completed.status, 0, completed.stderr)
    assert.deepEqual([result.count, result.status], [1, "PASS"])
  })

  it("run_exitsTwo_whenIdIsUnknown", () => {
    givenKeelRows(ledgerRow("C-demo"))
    const completed = box.runMeasure("run", ["C-nope"])
    assert.equal(completed.status, 2)
    assert.equal(completed.stdout, "")
  })

  it("run_exitsTwo_whenSinceIsNotADate", () => {
    givenKeelRows(ledgerRow("C-demo"))
    const completed = box.runMeasure("run", ["C-demo", "--since", "yesterday"])
    assert.equal(completed.status, 2)
  })

  it("run_exitsTwo_whenSinceIsAnImpossibleDate", () => {
    givenKeelRows(ledgerRow("C-demo"))
    const completed = box.runMeasure("run", ["C-demo", "--since", "2026-02-30"])
    assert.equal(completed.status, 2)
  })
})
