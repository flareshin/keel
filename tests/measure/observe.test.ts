import assert from "node:assert/strict"
import { afterEach, beforeEach, describe, it } from "node:test"
import fs from "node:fs"

import { isCountedFire } from "../../measure/lib/measurekit/metrics.ts"
import { KEEL_SOURCE, LedgerRow, observedRuleIds, validateRow } from "../../measure/lib/measurekit/ledger.ts"
import { acceptedOutcomes } from "../../measure/lib/measurekit/smoke_wired.ts"
import { LEDGER_COLUMNS, MeasureSandbox, NOW_TS, charterRow, ledgerRow } from "./helpers.ts"
import type { LedgerRowValues } from "./helpers.ts"

function rowOf(values: LedgerRowValues): LedgerRow {
  return new LedgerRow(KEEL_SOURCE, 2, LEDGER_COLUMNS.map((column) => values[column]))
}

function observing(rowId: string, overrides: Partial<LedgerRowValues> = {}): LedgerRowValues {
  return ledgerRow(rowId, { enforced_at: "hook:git-guard", status: "observe", ...overrides })
}

describe("observe status in the ledger", () => {
  it("validateRow_acceptsObserve_onANonCharterNonFloorGitGuardRow", () => {
    assert.deepEqual(validateRow(rowOf(observing("C-demo"))), [])
  })

  it("validateRow_rejectsObserve_onACharterRow", () => {
    const problems = validateRow(rowOf(charterRow("K1", { enforced_at: "hook:git-guard", status: "observe" })))
    assert.ok(problems.some((problem) => problem.includes("charter and floor rows cannot observe")), problems.join("\n"))
  })

  it("validateRow_rejectsObserve_onAFloorRow", () => {
    const floor = observing("F-secrets", { type: "floor", justification: "Leaks are irreversible.", incidents: "-", review_by: "-" })
    const problems = validateRow(rowOf(floor))
    assert.ok(problems.some((problem) => problem.includes("charter and floor rows cannot observe")), problems.join("\n"))
  })

  it("validateRow_rejectsObserve_onCIsolation_becauseItGuardsTheLedgerItself", () => {
    const problems = validateRow(rowOf(observing("C-isolation")))
    assert.ok(problems.some((problem) => problem.includes("C-isolation guards the live ledger and cannot observe")), problems.join("\n"))
  })

  it("validateRow_acceptsObserve_onAnEnvPreflightStackRow", () => {
    assert.deepEqual(validateRow(rowOf(observing("S-demo", { scope: "stack:spring-maven", enforced_at: "hook:env-preflight" }))), [])
  })

  it("validateRow_rejectsObserve_onAHookThatCannotObserve", () => {
    const problems = validateRow(rowOf(observing("C-demo", { enforced_at: "hook:report-gate" })))
    assert.ok(problems.some((problem) => problem.includes("only git-guard, env-preflight rows can observe")), problems.join("\n"))
  })

  it("validateRow_rejectsObserve_onASkillRow", () => {
    const problems = validateRow(rowOf(observing("C-demo", { layer: "skill", enforced_at: "skill:demo", why_not_stronger: "Judgment." })))
    assert.ok(problems.some((problem) => problem.includes("only git-guard, env-preflight rows can observe")), problems.join("\n"))
  })
})

describe("observedRuleIds", () => {
  let box: MeasureSandbox

  beforeEach(() => {
    box = new MeasureSandbox()
  })
  afterEach(() => box.cleanup())

  it("observedRuleIds_returnsObservedRowsOfBothLedgers", () => {
    box.writeLedger("keel/ledger.tsv", [observing("C-demo"), ledgerRow("C-other", { enforced_at: "hook:git-guard" })])
    box.writeLedger("overlay/ledger.tsv", [observing("O-files", { scope: "overlay", incidents: "private:a,private:b" })])
    assert.deepEqual([...observedRuleIds(box.keel, box.overlay)].sort(), ["C-demo", "O-files"])
  })

  it("observedRuleIds_ignoresCharterAndFloorRows_evenWhenTheLedgerMarksThemObserve", () => {
    box.writeLedger("keel/ledger.tsv", [
      charterRow("K1", { enforced_at: "hook:git-guard", status: "observe" }),
      observing("F-secrets", { type: "floor", justification: "Leaks are irreversible.", incidents: "-", review_by: "-" }),
    ])
    assert.deepEqual([...observedRuleIds(box.keel, box.overlay)], [])
  })

  it("observedRuleIds_ignoresCharterAndFloorIds_whenARowDisguisesThemAsOverlayRows", () => {
    box.writeLedger("overlay/ledger.tsv", [
      observing("K1", { scope: "overlay", incidents: "private:a,private:b" }),
      observing("F-secrets", { scope: "overlay", incidents: "private:a,private:b" }),
    ])
    assert.deepEqual([...observedRuleIds(box.keel, box.overlay)], [])
  })

  it("observedRuleIds_ignoresACoreRow_placedInTheOverlayLedger", () => {
    box.writeLedger("overlay/ledger.tsv", [observing("C-comments")])
    assert.deepEqual([...observedRuleIds(box.keel, box.overlay)], [])
  })

  it("observedRuleIds_returnsNothing_whenALedgerHasAMalformedLine", () => {
    box.writeLedger("keel/ledger.tsv", [observing("C-demo")])
    fs.appendFileSync(`${box.keel}/ledger.tsv`, "C-short\tcore\n")
    assert.deepEqual([...observedRuleIds(box.keel, box.overlay)], [])
  })

  it("observedRuleIds_returnsNothing_whenALedgerCannotBeRead", () => {
    box.writeLedger("keel/ledger.tsv", [observing("C-demo")])
    fs.mkdirSync(`${box.overlay}/ledger.tsv`, { recursive: true })
    assert.deepEqual([...observedRuleIds(box.keel, box.overlay)], [])
  })
})

describe("would-deny fires", () => {
  it("isCountedFire_countsAWouldDeny_asADetection", () => {
    assert.equal(isCountedFire({ ts: NOW_TS, rule_id: "C-demo", hook: "git-guard", outcome: "would-deny", session: "-" }, "2000-01-01"), true)
  })

  it("acceptedOutcomes_alsoAcceptsAWouldDeny_forAnObservedRowWhoseFixtureExpectsADeny", () => {
    assert.deepEqual(acceptedOutcomes(rowOf(observing("C-demo")), "deny"), ["deny", "would-deny"])
  })

  it("acceptedOutcomes_keepsTheFixtureExpectation_forAnEnforcedRow", () => {
    assert.deepEqual(acceptedOutcomes(rowOf(ledgerRow("C-demo", { enforced_at: "hook:git-guard" })), "deny"), ["deny"])
  })
})
