import assert from "node:assert/strict"
import { afterEach, beforeEach, describe, it } from "node:test"
import fs from "node:fs"
import path from "node:path"

import { CHECKOUT, LEDGER_COLUMNS, TODAY, MeasureSandbox, readText } from "./helpers.ts"

const SEED_IDS = [
  "K1", "K2", "K3", "K4", "K5", "risk", "F-irreversible", "F-secrets", "F-attribution",
  "F-force-push", "F-hookskip", "F-mod-trust", "C-dispatch", "C-handoff", "C-isolation", "S-jdk", "C-review-command",
  "C-verbatim-fix", "C-precheck", "C-comments", "C-no-comments", "C-ui-check", "C-authoring-agents", "C-improving-structure",
  "C-descending-findings", "C-improving-agents", "C-fail-closed",
]
const SEED_GRACE_UNTIL = "2026-12-10"
const GRACE_UNTIL_OF_LATER_ROWS: Record<string, string> = { "C-ui-check": "2027-01-11", "C-fail-closed": "-" }
const STATUS_WITHOUT_EVIDENCE = TODAY <= SEED_GRACE_UNTIL ? "GRACE" : "FAIL"

function graceUntilOf(rowId: string): string {
  return GRACE_UNTIL_OF_LATER_ROWS[rowId] ?? SEED_GRACE_UNTIL
}

function statusWithoutEvidence(rowId: string): string {
  return TODAY <= graceUntilOf(rowId) ? "GRACE" : "FAIL"
}

describe("seed ledger", () => {
  let box: MeasureSandbox

  beforeEach(() => {
    box = new MeasureSandbox()
    fs.copyFileSync(path.join(CHECKOUT, "ledger.tsv"), path.join(box.keel, "ledger.tsv"))
    box.linkShippedRunners()
  })
  afterEach(() => box.cleanup())

  function seedRow(rowId: string): Record<string, string> {
    const lines = readText(path.join(CHECKOUT, "ledger.tsv")).split("\n").filter((line) => line !== "")
    const rows = lines.slice(1).map((line) => Object.fromEntries(line.split("\t").map((cell, index) => [LEDGER_COLUMNS[index], cell])))
    return rows.find((row) => row["id"] === rowId) as Record<string, string>
  }

  it("seedLedger_hasTheExactHeaderAndSeedIds", () => {
    const lines = readText(path.join(CHECKOUT, "ledger.tsv")).split("\n").filter((line) => line !== "")
    assert.equal(lines[0], LEDGER_COLUMNS.join("\t"))
    assert.deepEqual(lines.slice(1).map((line) => line.split("\t")[0]), SEED_IDS)
    assert.ok(lines.every((line) => line.split("\t").length === LEDGER_COLUMNS.length))
  })

  it("seedLedger_matchesTheDesignSeedTable_rowForRow_withLayerTheEnforcedAtKind", () => {
    const design = readText(path.join(CHECKOUT, "docs", "DESIGN.md")).split("\n")
    const start = design.findIndex((line) => line.startsWith("Seed rows, all `grace_until`"))
    assert.ok(start >= 0, "DESIGN.md lost its seed row table")
    const tableEnd = design.findIndex((line, index) => index > start + 1 && !line.startsWith("|"))
    const [header, , ...body] = design.slice(start + 2, tableEnd)
    assert.equal(header, "| id | scope | type | enforced_at | metric | review_by | incidents | status |")
    const documented = body.map((line) => line.slice(2, -2).split(" | ").map((cell) => cell.replace(/^`|`$/g, "")))
    const ledger = SEED_IDS.map((rowId) => seedRow(rowId)).map((row) => [
      row["id"], row["scope"], row["type"], row["enforced_at"], row["metric"], row["review_by"], row["incidents"] === "-" ? "-" : "cited", row["status"],
    ])
    assert.deepEqual(documented, ledger)
    for (const rowId of SEED_IDS) assert.equal(seedRow(rowId)["layer"], seedRow(rowId)["enforced_at"]!.split(":")[0], rowId)
  })

  it("seedLedger_givesEverySeedRowTheSeedGraceDate_andEachLaterRowItsOwn", () => {
    for (const rowId of SEED_IDS) assert.equal(seedRow(rowId)["grace_until"], graceUntilOf(rowId), rowId)
  })

  it("seedLedger_namesAtLeastTwoCheckedInIncidentFiles_onEveryRowThatCitesIncidents", () => {
    const citing = SEED_IDS.filter((rowId) => seedRow(rowId)["incidents"] !== "-")
    assert.deepEqual(citing, ["risk", "C-dispatch", "C-isolation", "S-jdk", "C-precheck", "C-comments", "C-no-comments", "C-improving-structure", "C-descending-findings", "C-fail-closed"])
    for (const rowId of SEED_IDS) {
      const incidents = seedRow(rowId)["incidents"]
      assert.ok(incidents !== undefined, `${rowId} has no incidents cell`)
      if (incidents === "-") continue
      const refs = incidents.split(",")
      assert.ok(new Set(refs).size >= 2, rowId)
      for (const ref of refs) assert.ok(fs.statSync(path.join(CHECKOUT, ref)).isFile(), `${rowId}: ${ref}`)
    }
  })

  it("seedLedger_retiresTheRowsWithNoIncident_andCoreRegistersNoPreCompactHook", () => {
    const retired = SEED_IDS.filter((rowId) => seedRow(rowId)["status"] === "retired")
    assert.deepEqual(retired, ["C-handoff", "C-review-command", "C-verbatim-fix", "C-authoring-agents", "C-improving-agents"])
    const core = JSON.parse(readText(path.join(CHECKOUT, "settings", "core.json")))
    assert.equal(core.hooks.PreCompact, undefined)
  })

  it("seedLedger_passesFormatUniquenessAndCaps", () => {
    const [, result] = box.runJson("smoke", ["--json-only"])
    const relevant = result.assertions.filter((item: { check: string }) => ["ledger-format", "id-unique", "caps"].includes(item.check))
    assert.deepEqual(relevant.filter((item: { status: string }) => item.status !== "PASS"), [])
    assert.deepEqual(relevant.find((item: { scope: string; check: string }) => item.check === "caps" && item.scope === "core"), { check: "caps", scope: "core", status: "PASS", detail: "10/10" })
  })

  it("seedLedger_isGraceUntilItsGraceDate_forRuleOfTwoAndMetricsWithNoFiresYet", () => {
    const [, result] = box.runJson("smoke", ["--json-only"])
    const statuses = new Map<string, string>(result.assertions.map((item: { check: string; scope: string; status: string }) => [`${item.check}/${item.scope}`, item.status]))
    assert.equal(statuses.get("rule-of-two/keel"), STATUS_WITHOUT_EVIDENCE)
    assert.equal(statuses.get("metrics/keel"), STATUS_WITHOUT_EVIDENCE)
  })

  it("seedLedger_runsEveryUnretiredRowMetric_withGraceStatusBeforeAnyFires", () => {
    for (const rowId of SEED_IDS.filter((id) => seedRow(id)["status"] !== "retired")) {
      const expectedStatus = statusWithoutEvidence(rowId)
      const [completed, result] = box.runJson("run", [rowId])
      assert.deepEqual([completed.status, result.status], [expectedStatus === "GRACE" ? 0 : 1, expectedStatus], rowId)
    }
  })

  for (const rowId of ["F-mod-trust", "F-force-push"]) {
    it(`seedLedger_existsMetricCountsTheShippedFile_whenTheLiveCheckoutHoldsIt: ${rowId}`, () => {
      const metric = seedRow(rowId)["metric"] as string
      assert.ok(metric.startsWith("exists:"), metric)
      const [repo, ref, file] = metric.slice("exists:".length).split(":") as [string, string, string]
      const live = path.join(box.env["HOME"] as string, repo.slice("~/".length))
      box.write(path.relative(box.root, path.join(live, file)), "shipped check\n")
      box.git(live, "init", "-q")
      box.commitAll(live)
      const [completed, result] = box.runJson("run", [rowId])
      assert.ok(fs.statSync(path.join(CHECKOUT, file)).isFile(), file)
      assert.deepEqual([repo.slice(0, 2), ref], ["~/", "HEAD"])
      assert.deepEqual([completed.status, result.status, result.count], [0, "PASS", 1])
    })
  }
})
