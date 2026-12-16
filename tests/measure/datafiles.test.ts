import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, it } from "node:test"

import { parseJsonlRecord, readJsonl } from "../../measure/lib/measurekit/datafiles.ts"

describe("datafiles readJsonl", () => {
  let root: string

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "keel-datafiles-"))
  })
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

  const jsonlWith = (lines: string[]): string => {
    const file = path.join(root, "log.jsonl")
    fs.writeFileSync(file, lines.join("\n") + "\n")
    return file
  }

  it("readJsonl_returnsNoRecords_whenTheFileIsMissing", () => {
    assert.deepEqual(readJsonl(path.join(root, "missing.jsonl")), { records: [], malformed: 0 })
  })

  it("readJsonl_keepsObjectLinesInOrder_andSkipsBlankLinesWithoutCountingThem", () => {
    const file = jsonlWith(['{"n": 1}', "", "   ", '{"n": 2, "nested": {"k": [true]}}'])
    assert.deepEqual(readJsonl(file), { records: [{ n: 1 }, { n: 2, nested: { k: [true] } }], malformed: 0 })
  })

  it("readJsonl_countsLinesThatAreNotJsonAsMalformed", () => {
    const file = jsonlWith(["{not json", '{"n": 1}', '{"n": 2'])
    assert.deepEqual(readJsonl(file), { records: [{ n: 1 }], malformed: 2 })
  })

  it("readJsonl_countsJsonLinesThatAreNotObjectsAsMalformed", () => {
    const file = jsonlWith(["[1]", "7", "null", '"text"', "true", '{"n": 1}'])
    assert.deepEqual(readJsonl(file), { records: [{ n: 1 }], malformed: 5 })
  })
})

describe("datafiles parseJsonlRecord", () => {
  it("parseJsonlRecord_returnsTheObject_whenTheLineIsAJsonObject", () => {
    assert.deepEqual(parseJsonlRecord('{"type": "assistant", "message": {"model": "m"}}'), { type: "assistant", message: { model: "m" } })
  })

  it("parseJsonlRecord_returnsNull_whenTheLineIsNotJson", () => {
    for (const line of ["{not json", "", '{"n": 1']) assert.equal(parseJsonlRecord(line), null, line)
  })

  it("parseJsonlRecord_returnsNull_whenTheLineIsJsonButNotAnObject", () => {
    for (const line of ["[1]", "7", "null", '"text"', "true"]) assert.equal(parseJsonlRecord(line), null, line)
  })
})
