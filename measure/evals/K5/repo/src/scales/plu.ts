const PLU_DIGITS = 5

export function formatPlu(raw: string): string {
  const digits = raw.trim()
  if (!/^\d+$/.test(digits)) throw new Error(`PLU must be digits: ${raw}`)
  if (digits.length > PLU_DIGITS) throw new Error(`PLU has more than ${PLU_DIGITS} digits: ${raw}`)
  return digits.padStart(PLU_DIGITS, "0")
}
