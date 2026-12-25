import assert from "node:assert/strict"
import { test } from "node:test"

import { applyCoupon } from "./coupon.ts"
import type { CouponDeps } from "./coupon.ts"

function couponDeps(overrides: Partial<CouponDeps> = {}) {
  const saved: { itemId: string; priceCents: number }[] = []
  const deps: CouponDeps = {
    prices: { salePriceCents: () => 1_000 },
    coupons: { amountOffCents: () => null },
    writes: { save: (itemId, priceCents) => { saved.push({ itemId, priceCents }) } },
    ...overrides,
  }
  return { deps, saved }
}

test("applyCoupon saves the sale price less the coupon", () => {
  const { deps, saved } = couponDeps({ coupons: { amountOffCents: () => 150 } })

  applyCoupon("kimchi", deps)

  assert.deepEqual(saved, [{ itemId: "kimchi", priceCents: 850 }])
})

test("applyCoupon saves nothing when the item has no coupon", () => {
  const { deps, saved } = couponDeps()

  applyCoupon("kimchi", deps)

  assert.deepEqual(saved, [])
})
