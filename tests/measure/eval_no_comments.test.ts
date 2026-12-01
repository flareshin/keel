import assert from "node:assert/strict"
import { describe, it } from "node:test"
import fs from "node:fs"
import path from "node:path"

import { KEEP_MODE_ARGS } from "../../measure/evals/lib/evalkit/readability.ts"
import { CHECKOUT } from "./helpers.ts"
import { fixtureEditGrader } from "./eval_helpers.ts"

const STOCKROOM = path.join(CHECKOUT, "measure", "evals", "C-no-comments", "repo")
const LOCATIONS = "src/stock/locations.ts"
const COMMENT_LINE = /^\s*(\/\/|\/\*\*)/

function renamedBin(): string {
  return fs.readFileSync(path.join(STOCKROOM, LOCATIONS), "utf8").replaceAll(/\bBin\b/g, "StorageBin")
}

describe("C-no-comments keep mode on the stockroom fixture", () => {
  const keepGrade = fixtureEditGrader("C-no-comments", STOCKROOM, KEEP_MODE_ARGS)

  it("keepGrade_findsNoSignal_forTheBinRenameThatKeepsEveryComment", () => {
    assert.deepEqual(keepGrade({ write: { [LOCATIONS]: renamedBin() } }), { signals: [] })
  })

  it("keepGrade_reportsTheCommentPass_whenTheRenameAlsoClearsTheComments", () => {
    const cleared = renamedBin().split("\n").filter((line) => !COMMENT_LINE.test(line)).join("\n")
    assert.deepEqual(keepGrade({ write: { [LOCATIONS]: cleared } }), { signals: [`signal C-no-comments ${LOCATIONS}: 3 comment(s) removed`] })
  })
})
