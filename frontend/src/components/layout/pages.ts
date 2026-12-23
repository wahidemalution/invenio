/** Page numbers to show, always at most seven places; null is a gap. */
export function pageList(page: number, pages: number): (number | null)[] {
  const run = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
  if (pages <= 7) return run(1, pages)
  if (page <= 4) return [...run(1, 5), null, pages]
  if (page >= pages - 3) return [1, null, ...run(pages - 4, pages)]
  return [1, null, page - 1, page, page + 1, null, pages]
}
