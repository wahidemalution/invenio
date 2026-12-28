/** True when two plain form snapshots differ (the split editor's dirty check). */
export function changed<T extends object>(initial: T, current: T): boolean {
  return JSON.stringify(initial) !== JSON.stringify(current)
}
