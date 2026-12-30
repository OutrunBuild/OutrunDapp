/** ABI tuple decode: viem emits positional arrays or name-keyed objects depending on the
 *  output shape — Object.values restores positional order for the object form. */
export function tupleOrNull(value: unknown): readonly unknown[] | null {
  if (Array.isArray(value)) return value
  if (value !== null && typeof value === 'object') return Object.values(value)
  return null
}

/** Same normalization for callers that treat a missing tuple as empty. */
export function tupleArray(value: unknown): readonly unknown[] {
  return tupleOrNull(value) ?? []
}
