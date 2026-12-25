import assert from "node:assert/strict"
import { test } from "node:test"

import { formatPlu } from "./plu.ts"

test("formatPlu pads a short code to five digits", () => {
  assert.equal(formatPlu("42"), "00042")
})

test("formatPlu rejects a six digit code", () => {
  assert.throws(() => formatPlu("123456"), /more than 5 digits/)
})
