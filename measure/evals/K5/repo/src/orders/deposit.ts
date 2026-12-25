export const DEPOSIT_PERCENT = 30
export const MIN_DEPOSIT_CENTS = 500

export function depositCents(totalCents: number): number {
  if (totalCents <= 0) return 0
  const share = Math.round((totalCents * DEPOSIT_PERCENT) / 100)
  return Math.min(totalCents, Math.max(share, MIN_DEPOSIT_CENTS))
}
