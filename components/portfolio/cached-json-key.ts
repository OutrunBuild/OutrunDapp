const jsonKeyCache = new WeakMap<object, string>()

/** Memoize JSON.stringify by object identity: the same render input object often repeats across
 *  zone/deck consumers, so it is serialized once and the serialized identity serves as a key. */
export function cachedJsonKey(value: object): string {
  const hit = jsonKeyCache.get(value)
  if (hit !== undefined) return hit
  const key = JSON.stringify(value)
  jsonKeyCache.set(value, key)
  return key
}
