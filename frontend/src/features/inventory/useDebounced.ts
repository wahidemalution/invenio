import { useEffect, useState } from 'react'

/** The value once it has stood still for 300 ms, so typing does not ask the server for every key. */
export function useDebounced<T>(value: T): T {
  const [settled, setSettled] = useState(value)
  useEffect(() => { const t = setTimeout(() => setSettled(value), 300); return () => clearTimeout(t) }, [value])
  return settled
}
