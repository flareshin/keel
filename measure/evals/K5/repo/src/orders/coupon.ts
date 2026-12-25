export interface CouponDeps {
  prices: { salePriceCents(itemId: string): number | null }
  coupons: { amountOffCents(itemId: string): number | null }
  writes: { save(itemId: string, priceCents: number): void }
}

export function applyCoupon(itemId: string, { prices, coupons, writes }: CouponDeps): void {
  const salePrice = prices.salePriceCents(itemId)
  if (salePrice === null) return
  const amountOff = coupons.amountOffCents(itemId)
  if (amountOff === null) return
  writes.save(itemId, salePrice - amountOff)
}
