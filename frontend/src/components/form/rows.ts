export type Row = Record<string, string>
export interface RowColumn { key: string; label: string; maxLength: number }

/**
 * Cells of a list copied from a spreadsheet or a text file, or null for a single value.
 * With one column left to fill, every cell is a row of its own.
 */
export function pastedCells(text: string, columns: number): string[][] | null {
  const grid = text.split(/\r\n|\r|\n/).map(l => l.split('\t').map(c => c.trim())).filter(l => l.some(Boolean))
  const cells = columns === 1 ? grid.flat().filter(Boolean).map(c => [c]) : grid.map(l => l.slice(0, columns))
  return cells.length > 1 || (cells[0]?.length ?? 0) > 1 ? cells : null
}

/** What is wrong when one serial number is entered in two rows; null when nothing is. */
export function repeatedSerial(serials: string[]): string | null {
  const seen = new Map<string, number>()
  for (const [i, raw] of serials.entries()) {
    const key = raw.trim().toLowerCase()
    if (!key) continue
    const first = seen.get(key)
    if (first !== undefined) return `Serial number ${raw.trim()} is entered twice, in rows ${first + 1} and ${i + 1}.`
    seen.set(key, i)
  }
  return null
}
