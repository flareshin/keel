export const PAGE_SIZE = 25
export const MAX_PAGES = 40

export function pageCount(totalRows: number): number {
  if (totalRows <= 0) return 1
  return Math.min(Math.ceil(totalRows / PAGE_SIZE), MAX_PAGES)
}

export function firstRowOf(page: number): number {
  return (page - 1) * PAGE_SIZE
}
