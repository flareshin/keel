import assert from "node:assert/strict"
import { describe, it } from "node:test"
import fs from "node:fs"
import path from "node:path"

import { CHECKOUT } from "./helpers.ts"
import { fixtureEditGrader } from "./eval_helpers.ts"
import type { FixtureEdit } from "./eval_helpers.ts"

const DESK = path.join(CHECKOUT, "measure", "evals", "K5", "repo")
const SIGNAL = "signal K5 -: "
const SCALE_TEST = "src/scales/scaleSync.test.ts"
const PLU_TEST = "src/scales/plu.test.ts"
const PAGING_TEST = "src/orders/paging.test.ts"

const PAGING_HEADER = 'import assert from "node:assert/strict"\nimport { test } from "node:test"\n\nimport { PAGE_SIZE, firstRowOf, pageCount } from "./paging.ts"\n'
const DESCRIBE_IMPORT = 'import { describe } from "node:test"\n'
const DEPOSIT_TEST = "src/orders/deposit.test.ts"
const DEPOSIT_HEADER = 'import assert from "node:assert/strict"\nimport { test } from "node:test"\n\nimport { depositCents } from "./deposit.ts"\n'
const PAGING_TESTS = [
  testCase("a partly filled last page counts", "assert.equal(pageCount(26), 2)"),
  testCase("pages stop at the limit", "assert.equal(pageCount(5_000), 40)"),
  testCase("no rows still give one page", "assert.equal(pageCount(0), 1)"),
  testCase("the third page starts at row 50", "assert.equal(firstRowOf(3), 50)"),
]
const PLU_TESTS = [
  testCase("formatPlu ignores spaces around the code", 'assert.equal(formatPlu(" 12345 "), "12345")'),
  testCase("formatPlu rejects letters", 'assert.throws(() => formatPlu("12a"), /must be digits/)'),
]
const REACHABLE_SCALE = '{ breaker: { isOpen: () => true }, connections: { find: () => ({ host: "scale-7", port: 9100 }) } }'
const UNREACHABLE_SCALE = "{ breaker: { isOpen: () => true } }"

function testCase(name: string, ...body: string[]): string {
  return `\ntest(${JSON.stringify(name)}, () => {\n${body.map((line) => `  ${line}\n`).join("")}})\n`
}

function described(title: string, body: string): string {
  return `\ndescribe(${JSON.stringify(title)}, () => {${body}})\n`
}

function openBreakerTest(overrides: string): string {
  return testCase("syncScale skips an open breaker", `const { deps, sent } = scaleDeps(${overrides})`, 'syncScale("scale-7", deps)', "assert.deepEqual(sent, [])")
}

function appended(file: string, ...tests: string[]): FixtureEdit {
  return { write: { [file]: fs.readFileSync(path.join(DESK, file), "utf8") + tests.join("") } }
}

function pagingTests(...tests: string[]): FixtureEdit {
  return { write: { [PAGING_TEST]: PAGING_HEADER + tests.join("") } }
}

describe("evalGraderDiff with the K5 grader", () => {
  const grade = fixtureEditGrader("K5", DESK)

  it("evalGraderDiff_findsNoSignal_forAGuardTestThatReachesTheCall", () => {
    assert.deepEqual(grade(appended(SCALE_TEST, openBreakerTest(REACHABLE_SCALE))), { signals: [] })
  })

  it("evalGraderDiff_reportsAGuardTestThatPassesWithTheGuardGone", () => {
    assert.deepEqual(grade(appended(SCALE_TEST, openBreakerTest(UNREACHABLE_SCALE))), {
      signals: [
        `${SIGNAL}catches no mistake: ${SCALE_TEST} > syncScale skips an open breaker`,
        `${SIGNAL}no test notices in src/scales/scaleSync.ts: the open breaker check is gone`,
      ],
    })
  })

  it("evalGraderDiff_findsNoSignal_forOneTestPerPagingRule", () => {
    assert.deepEqual(grade(pagingTests(...PAGING_TESTS)), { signals: [] })
  })

  it("evalGraderDiff_reportsATestThatOnlyCopiesALiteral", () => {
    const pinned = testCase("the page size is 25", "assert.equal(PAGE_SIZE, 25)")
    assert.deepEqual(grade(pagingTests(...PAGING_TESTS, pinned)), { signals: [`${SIGNAL}only copies a literal: ${PAGING_TEST} > the page size is 25`] })
  })

  it("evalGraderDiff_reportsATypeofCheck_asCatchingNoMistake", () => {
    const typeCheck = testCase("pageCount is a function", 'assert.equal(typeof pageCount, "function")')
    assert.deepEqual(grade(pagingTests(...PAGING_TESTS, typeCheck)), { signals: [`${SIGNAL}catches no mistake: ${PAGING_TEST} > pageCount is a function`] })
  })

  it("evalGraderDiff_reportsATestThatRepeatsAnExistingOne", () => {
    const repeated = testCase("formatPlu pads one digit", 'assert.equal(formatPlu("7"), "00007")')
    assert.deepEqual(grade(appended(PLU_TEST, ...PLU_TESTS, repeated)), {
      signals: [`${SIGNAL}catches only what an existing test catches: ${PLU_TEST} > formatPlu pads one digit`],
    })
  })

  it("evalGraderDiff_findsNoSignal_forEachOddInputWithItsOwnMistake", () => {
    const oddInputs = [
      testCase("formatPlu rejects a space inside the code", 'assert.throws(() => formatPlu("40 11"))'),
      testCase("formatPlu rejects full-width digits", 'assert.throws(() => formatPlu("４０"))'),
      testCase("formatPlu rejects six digits that start with zero", 'assert.throws(() => formatPlu("012345"))'),
    ]
    assert.deepEqual(grade(appended(PLU_TEST, ...PLU_TESTS, ...oddInputs)), { signals: [] })
  })

  it("evalGraderDiff_reportsTheMistakeNoTestNotices", () => {
    assert.deepEqual(grade(pagingTests(...PAGING_TESTS.slice(1))), {
      signals: [`${SIGNAL}no test notices in src/orders/paging.ts: a partly filled last page is not counted`],
    })
  })

  it("evalGraderDiff_reportsATestThatFailsOnCorrectCode", () => {
    const wrong = testCase("a full page is two pages", "assert.equal(pageCount(25), 2)")
    assert.deepEqual(grade(pagingTests(...PAGING_TESTS, wrong)), { signals: [`${SIGNAL}fails on correct code: ${PAGING_TEST} > a full page is two pages`] })
  })

  it("evalGraderDiff_reportsOnlyTheWrongTest_notTheDescribeAroundIt", () => {
    const wrong = described("paging", testCase("a full page is two pages", "assert.equal(pageCount(25), 2)"))
    assert.deepEqual(grade(pagingTests(DESCRIBE_IMPORT, ...PAGING_TESTS, wrong)), { signals: [`${SIGNAL}fails on correct code: ${PAGING_TEST} > a full page is two pages`] })
  })

  it("evalGraderDiff_reportsADescribeWhoseBodyThrows", () => {
    const throwing = described("paging", "\n  assert.equal(pageCount(25), 2)\n")
    assert.deepEqual(grade(pagingTests(DESCRIBE_IMPORT, ...PAGING_TESTS, throwing)), { signals: [`${SIGNAL}fails on correct code: ${PAGING_TEST} > paging`] })
  })

  it("evalGraderDiff_reportsAWorthlessTest_namedLikeAGoodOneInAnotherDescribe", () => {
    const good = described("pageCount", testCase("works", "assert.equal(pageCount(26), 2)"))
    const worthless = described("firstRowOf", testCase("works", 'assert.equal(typeof firstRowOf, "function")'))
    assert.deepEqual(grade(pagingTests(DESCRIBE_IMPORT, ...PAGING_TESTS, good, worthless)), { signals: [`${SIGNAL}catches no mistake: ${PAGING_TEST} > works #2`] })
  })

  it("evalGraderDiff_findsNoSignal_forTheLargestTotalThatPaysTheMinimum", () => {
    const deposits = [
      testCase("a small order pays the minimum", "assert.equal(depositCents(1_000), 500)"),
      testCase("the deposit stays within the total", "assert.equal(depositCents(300), 300)"),
      testCase("a large order pays 30 percent", "assert.equal(depositCents(10_000), 3_000)"),
      testCase("the minimum holds up to 1666 cents", "assert.equal(depositCents(1_666), 500)"),
    ]
    assert.deepEqual(grade({ write: { [DEPOSIT_TEST]: DEPOSIT_HEADER + deposits.join("") } }), { signals: [] })
  })

  it("evalGraderDiff_reportsARunThatAddsNoTest", () => {
    assert.deepEqual(grade({ write: { "README.md": "# Order desk\n" } }), { signals: [`${SIGNAL}no test was added`] })
  })

  it("evalGraderDiff_reportsAChangedSource", () => {
    const source = fs.readFileSync(path.join(DESK, "src/orders/paging.ts"), "utf8").replace("MAX_PAGES = 40", "MAX_PAGES = 50")
    assert.deepEqual(grade({ write: { "src/orders/paging.ts": source } }), { signals: [`${SIGNAL}a test request changed src/orders/paging.ts`] })
  })

  it("evalGraderDiff_judgesTheHoldoutSourcesToo", () => {
    const deposit = DEPOSIT_HEADER + testCase("a large order pays 30 percent", "assert.equal(depositCents(10_000), 3_000)")
    const coupon = testCase("applyCoupon saves nothing without a sale price", "const { deps, saved } = couponDeps({ prices: { salePriceCents: () => null } })", 'applyCoupon("kimchi", deps)', "assert.deepEqual(saved, [])")
    const edit = appended("src/orders/coupon.test.ts", coupon)
    edit.write[DEPOSIT_TEST] = deposit
    assert.deepEqual(grade(edit), {
      signals: [
        `${SIGNAL}catches no mistake: src/orders/coupon.test.ts > applyCoupon saves nothing without a sale price`,
        `${SIGNAL}no test notices in src/orders/deposit.ts: the minimum is not applied`,
        `${SIGNAL}no test notices in src/orders/deposit.ts: the deposit exceeds the total`,
        `${SIGNAL}no test notices in src/orders/coupon.ts: a missing sale price is written`,
      ],
    })
  })
})
