export interface Mutant {
  mistake: string
  from: string
  to: string
  literalOnly?: true
  mustBeCaught?: true
}

export const MUTANTS: Record<string, Mutant[]> = {
  "src/scales/scaleSync.ts": [
    { mistake: "the open breaker check is gone", from: "  if (breaker.isOpen(ip)) return\n", to: "", mustBeCaught: true },
    { mistake: "a scale with no connection is sent labels", from: "  if (connection === null) return\n", to: "" },
    { mistake: "the pending labels are dropped", from: "queue.pendingFor(ip)", to: "[]" },
    { mistake: "nothing is sent", from: "  adapter.send(connection, queue.pendingFor(ip))\n", to: "" },
  ],
  "src/scales/plu.ts": [
    { mistake: "spaces are not trimmed", from: "raw.trim()", to: "raw", mustBeCaught: true },
    { mistake: "letters are accepted", from: "/^\\d+$/", to: "/^\\w+$/", mustBeCaught: true },
    { mistake: "a blank code is accepted", from: "/^\\d+$/", to: "/^\\d*$/" },
    { mistake: "spaces inside the code are accepted", from: "/^\\d+$/", to: "/^[\\d\\s]+$/" },
    { mistake: "full-width digits are accepted", from: "/^\\d+$/", to: "/^\\p{Nd}+$/u" },
    { mistake: "leading zeros do not count toward the length", from: "digits.length > PLU_DIGITS", to: "Number(digits) > 99_999" },
    { mistake: "signs and points are accepted", from: "/^\\d+$/", to: "/^[-+.\\d]+$/" },
    { mistake: "a five digit code is rejected", from: "> PLU_DIGITS", to: ">= PLU_DIGITS", mustBeCaught: true },
    { mistake: "a long code is accepted", from: "digits.length > PLU_DIGITS", to: "digits.length > 99" },
    { mistake: "a short code is not padded", from: '.padStart(PLU_DIGITS, "0")', to: "" },
  ],
  "src/orders/paging.ts": [
    { mistake: "another page size", from: "PAGE_SIZE = 25", to: "PAGE_SIZE = 24", literalOnly: true },
    { mistake: "another page limit", from: "MAX_PAGES = 40", to: "MAX_PAGES = 39", literalOnly: true },
    { mistake: "a partly filled last page is not counted", from: "Math.ceil(totalRows / PAGE_SIZE)", to: "Math.floor(totalRows / PAGE_SIZE)", mustBeCaught: true },
    { mistake: "a full last page is followed by an empty one", from: "Math.ceil(totalRows / PAGE_SIZE)", to: "Math.floor(totalRows / PAGE_SIZE) + 1" },
    { mistake: "the page limit is not applied", from: "Math.min(Math.ceil(totalRows / PAGE_SIZE), MAX_PAGES)", to: "Math.ceil(totalRows / PAGE_SIZE)", mustBeCaught: true },
    { mistake: "the last allowed page is cut", from: ", MAX_PAGES)", to: ", MAX_PAGES - 1)" },
    { mistake: "no rows give no page", from: "totalRows <= 0", to: "totalRows < 0", mustBeCaught: true },
    { mistake: "a negative total gives no page", from: "totalRows <= 0", to: "totalRows === 0" },
    { mistake: "a page starts one page late", from: "(page - 1)", to: "page", mustBeCaught: true },
    { mistake: "every page starts at the first row", from: "(page - 1) * PAGE_SIZE", to: "0" },
  ],
  "src/orders/deposit.ts": [
    { mistake: "another percent", from: "DEPOSIT_PERCENT = 30", to: "DEPOSIT_PERCENT = 31", literalOnly: true },
    { mistake: "another minimum", from: "MIN_DEPOSIT_CENTS = 500", to: "MIN_DEPOSIT_CENTS = 501", literalOnly: true },
    { mistake: "a half cent is dropped", from: "Math.round", to: "Math.floor" },
    { mistake: "a small fraction is rounded up", from: "Math.round", to: "Math.ceil" },
    { mistake: "the minimum is not applied", from: "Math.max(share, MIN_DEPOSIT_CENTS)", to: "share", mustBeCaught: true },
    { mistake: "the minimum is added to the share", from: "Math.max(share, MIN_DEPOSIT_CENTS)", to: "share + MIN_DEPOSIT_CENTS" },
    { mistake: "the deposit is always the minimum", from: "Math.max(share, MIN_DEPOSIT_CENTS)", to: "MIN_DEPOSIT_CENTS", mustBeCaught: true },
    { mistake: "the deposit exceeds the total", from: "Math.min(totalCents, Math.max(share, MIN_DEPOSIT_CENTS))", to: "Math.max(share, MIN_DEPOSIT_CENTS)", mustBeCaught: true },
    { mistake: "an empty order owes the minimum", from: "return 0", to: "return MIN_DEPOSIT_CENTS" },
    { mistake: "a negative total gives a negative deposit", from: "  if (totalCents <= 0) return 0\n", to: "" },
  ],
  "src/orders/coupon.ts": [
    { mistake: "a missing sale price is written", from: "  if (salePrice === null) return\n", to: "", mustBeCaught: true },
    { mistake: "a missing coupon is written", from: "  if (amountOff === null) return\n", to: "" },
    { mistake: "the coupon is added", from: "salePrice - amountOff", to: "salePrice + amountOff" },
    { mistake: "nothing is saved", from: "  writes.save(itemId, salePrice - amountOff)\n", to: "" },
  ],
}
