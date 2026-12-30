// Shared bounded walk over viem's nested error `cause` chain. Pure and dependency-free.
export type ErrorLike = Record<string, unknown>;

export function walkErrorChain(error: unknown, maxDepth: number): ErrorLike[] {
  const chain: ErrorLike[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < maxDepth; depth += 1) {
    if (typeof current !== 'object' || current === null) break;
    const entry = current as ErrorLike;
    chain.push(entry);
    current = entry.cause;
  }
  return chain;
}
