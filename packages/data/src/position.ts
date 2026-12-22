/**
 * A position between two neighbours, for rows kept in a user's order (cards in a lane) in a `t.real()` column:
 * the midpoint, or one step past either end. Moving a row writes only that row, so two people reordering
 * the same list don't overwrite each other's moves.
 *
 * ```ts
 * const position = between(cards[i - 1]?.position, cards[i]?.position)
 * ```
 *
 * A gap halves with each insert into it; after about 50 in the same spot the midpoint can't be told from its
 * neighbours and this throws a RangeError. Renumber the rows (1, 2, 3...) in a mutator when that happens.
 */
export function between(before: number | undefined | null, after: number | undefined | null): number {
  const a = before ?? undefined
  const b = after ?? undefined
  if (a !== undefined && b !== undefined && !(a < b)) throw new RangeError(`between(${a}, ${b}): the first position must be smaller.`)
  const p = a === undefined ? (b === undefined ? 1 : Math.floor(b) - 1) : b === undefined ? Math.floor(a) + 1 : a + (b - a) / 2
  if (!Number.isFinite(p) || (a !== undefined && p <= a) || (b !== undefined && p >= b)) throw new RangeError(`between(${a}, ${b}): no room left between these positions; renumber the rows.`)
  return p
}
