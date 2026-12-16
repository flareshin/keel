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

  it("coreGrowth_warns_whenTheBaselineIsNotAnObjectWithAnEntriesArray", () => {
    for (const text of ["null", "[]", "[{}]", '"entries"', "7", "{}", '{"entries": null}', '{"entries": {}}', '{"entries": "x"}']) {
      harness.box.write(BASELINE_FILE, text)
      assertStatus("WARN", `core growth not checked: ${BASELINE_NAME}: expected {"entries": [...]} as JSON`)
    }
  })

  it("coreGrowth_warns_whenTheBaselineIsNotValidUtf8", () => {
    fs.writeFileSync(path.join(harness.box.root, BASELINE_FILE), Buffer.from([0xff, 0xfe, 0x7b]))
    assertStatus("WARN", `core growth not checked: ${BASELINE_NAME}: expected {"entries": [...]} as JSON`)
  })

  it("coreGrowth_warns_whenThereAreNoEntries", () => {
    writeBaseline()
    assertStatus("WARN", `core growth not checked: ${BASELINE_NAME}: the newest entry needs since, why and positive design_md_bytes and non_test_loc`)
  })

  it("coreGrowth_warns_whenTheNewestEntryIsMalformed", () => {
    const valid = entry(DESIGN_BYTES, loc)
    const malformed: unknown[] = [
      null,
      "entry",
      7,
      [],
      [valid],
      {},
      { ...valid, since: undefined },
      { ...valid, since: 20261216 },
      { ...valid, since: null },
      { ...valid, why: undefined },
      { ...valid, why: 1 },
      { ...valid, design_md_bytes: undefined },
      { ...valid, design_md_bytes: "100" },
      { ...valid, design_md_bytes: null },
      { ...valid, design_md_bytes: 0 },
      { ...valid, design_md_bytes: -100 },
      { ...valid, non_test_loc: undefined },
      { ...valid, non_test_loc: String(loc) },
      { ...valid, non_test_loc: null },
      { ...valid, non_test_loc: 0 },
      { ...valid, non_test_loc: -loc },
    ]
    for (const newest of malformed) {
      writeBaseline(valid, newest as object)
      const item = assertStatus("WARN", `core growth not checked: ${BASELINE_NAME}: the newest entry needs since, why and positive design_md_bytes and non_test_loc`)
      assert.ok(!item.detail.includes("vs baseline"), item.detail)
    }
  })

  it("coreGrowth_passes_whenOnlyAnOlderEntryIsMalformed", () => {
    writeBaseline(null as unknown as object, { since: 1 }, entry(DESIGN_BYTES, loc))
    assertStatus("PASS", "design_md_bytes 100 vs baseline 100 (+0.0%)")
  })

  it("coreGrowth_passes_whenTheNewestEntryIsValidWithExtraFields", () => {
    writeBaseline({ ...entry(DESIGN_BYTES, loc), note: "extra" })
    assertStatus("PASS", "design_md_bytes 100 vs baseline 100 (+0.0%)")
  })

  it("coreGrowth_passes_whenTheSizeIsFractionalButPositive", () => {
    writeBaseline(entry(DESIGN_BYTES + 0.5, loc + 0.5))
    assertStatus("PASS", `non_test_loc ${loc} vs baseline ${loc + 0.5}`)
  })

  it("coreGrowth_warnsNamingTheGitFailure_whenTheCheckoutIsNotReadable", () => {
    writeBaseline(entry(DESIGN_BYTES, loc))
    fs.writeFileSync(path.join(harness.box.keel, ".git", "HEAD"), "garbage\n")
    assertStatus("WARN", "core growth not checked: git ls-files")
  })

  describe("measuredSize", () => {
    const measuredLoc = (): number => {
      const item = harness.assertion("core-growth", "all")
      const match = /non_test_loc (\d+) vs baseline/.exec(item.detail)
      assert.ok(match, item.detail)
      return Number(match[1])
    }
    const addTracked = (relativePath: string, content: string, executable: boolean = false) => {
      harness.box.write(relativePath, content, executable)
      harness.box.commitAll(harness.box.keel)
    }

    beforeEach(() => writeBaseline(entry(DESIGN_BYTES, loc)))

    it("coreGrowth_countsEachNewlineOfATrackedCodeFile", () => {
      assert.equal(measuredLoc(), loc)
      addTracked("keel/lib/helper.py", "a\nb\nc\n")
      assert.equal(measuredLoc(), loc + 3)
      addTracked("keel/lib/mod.mjs", "1\n2\n")
      addTracked("keel/lib/run.js", "1\n")
      addTracked("keel/lib/run.sh", "1\n2\n3\n4\n")
      assert.equal(measuredLoc(), loc + 3 + 2 + 1 + 4)
    })

    it("coreGrowth_countsAnExecutableFileWithoutAnExtension", () => {
      addTracked("keel/bin/tool", "a\nb\n", true)
      assert.equal(measuredLoc(), loc + 2)
    })

    it("coreGrowth_ignoresTestFiles", () => {
      addTracked("keel/tests/extra.test.ts", "a\nb\nc\n")
      addTracked("keel/tests/helper.ts", "a\n")
      assert.equal(measuredLoc(), loc)
    })

    it("coreGrowth_ignoresTrackedFilesThatAreNotCode", () => {
      addTracked("keel/docs/notes.md", "a\nb\n")
      addTracked("keel/lib/data.json", "{}\n")
      addTracked("keel/lib/plain", "a\nb\n")
      assert.equal(measuredLoc(), loc)
    })

    it("coreGrowth_countsZeroForATrackedFileDeletedFromDisk", () => {
      fs.rmSync(path.join(harness.box.keel, "lib", "tool.ts"))
      assert.equal(measuredLoc(), loc - 20)
    })

    it("coreGrowth_countsZeroDesignBytes_whenDesignMdIsMissing", () => {
      fs.rmSync(path.join(harness.box.keel, "docs", "DESIGN.md"))
      assertStatus("PASS", "design_md_bytes 0 vs baseline 100 (-100.0%)")
    })
  })
})
