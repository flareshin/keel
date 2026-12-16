import assert from "node:assert/strict"
import { afterEach, beforeEach, describe, it } from "node:test"
import fs from "node:fs"
import path from "node:path"

import { SmokeHarness } from "./smoke_helpers.ts"

const BASELINE_FILE = "keel/measure/core-size-baseline.json"
const BASELINE_NAME = "measure/core-size-baseline.json"
const DESIGN_BYTES = 100

describe("core-growth", () => {
  let harness: SmokeHarness
  let loc: number

  beforeEach(() => {
    harness = new SmokeHarness()
    harness.box.write("keel/docs/DESIGN.md", "d".repeat(DESIGN_BYTES))
    harness.box.write("keel/lib/tool.ts", "x\n".repeat(20))
    harness.box.commitAll(harness.box.keel)
    const [, report] = harness.box.runJson("weekly")
    loc = report.core_size.non_test_loc
  })
  afterEach(() => harness.cleanup())

  const assertStatus = (status: string, detailPart: string = "") => harness.assertStatus("core-growth", "all", status, detailPart)
  const designBytes = (bytes: number) => harness.box.write("keel/docs/DESIGN.md", "d".repeat(bytes))
  const entry = (design_md_bytes: number, non_test_loc: number) => ({ since: "2026-12-16", design_md_bytes, non_test_loc, why: "test baseline" })
  const writeBaseline = (...entries: object[]) => harness.box.write(BASELINE_FILE, JSON.stringify({ entries }))

  it("coreGrowth_passesAndPrintsEachMeasure_whenSizeEqualsTheBaseline", () => {
    writeBaseline(entry(DESIGN_BYTES, loc))
    const item = assertStatus("PASS", "design_md_bytes 100 vs baseline 100 (+0.0%)")
    assert.ok(item.detail.includes(`non_test_loc ${loc} vs baseline ${loc} (+0.0%)`), item.detail)
  })

  it("coreGrowth_passes_whenDesignGrowsExactlyTenPercent", () => {
    writeBaseline(entry(DESIGN_BYTES, loc))
    designBytes(110)
    assertStatus("PASS", "design_md_bytes 110 vs baseline 100 (+10.0%)")
  })

  it("coreGrowth_warns_whenDesignGrowsPastTenPercent", () => {
    writeBaseline(entry(DESIGN_BYTES, loc))
    designBytes(111)
    const item = assertStatus("WARN", "design_md_bytes 111 vs baseline 100 (+11.0%)")
    assert.ok(item.detail.includes("over 10%: design_md_bytes"), item.detail)
    assert.ok(item.detail.includes(BASELINE_NAME), item.detail)
  })

  it("coreGrowth_warns_whenNonTestLocGrowsPastTenPercent", () => {
    writeBaseline(entry(DESIGN_BYTES, loc / 2))
    const item = assertStatus("WARN", `non_test_loc ${loc} vs baseline ${loc / 2} (+100.0%)`)
    assert.ok(item.detail.includes("over 10%: non_test_loc"), item.detail)
  })

  it("coreGrowth_judgesAgainstTheNewestEntry_notTheFirst", () => {
    writeBaseline(entry(10, 1), entry(DESIGN_BYTES, loc))
    assertStatus("PASS", "design_md_bytes 100 vs baseline 100")
  })

  it("coreGrowth_passes_whenTheSizeShrinks", () => {
    writeBaseline(entry(200, loc * 2))
    assertStatus("PASS", "design_md_bytes 100 vs baseline 200 (-50.0%)")
  })

  it("coreGrowth_warnsNamingTheFile_whenThereIsNoBaseline", () => {
    fs.rmSync(path.join(harness.box.root, BASELINE_FILE))
    assertStatus("WARN", `core growth not checked: ${BASELINE_NAME} is missing`)
  })

  it("coreGrowth_warns_whenTheBaselineIsNotJson", () => {
    harness.box.write(BASELINE_FILE, "{not json")
    assertStatus("WARN", `core growth not checked: ${BASELINE_NAME}`)
  })

  it("coreGrowth_warns_whenTheNewestEntryHasNoPositiveSize", () => {
    writeBaseline(entry(DESIGN_BYTES, 0))
    assertStatus("WARN", "core growth not checked")
  })
})
