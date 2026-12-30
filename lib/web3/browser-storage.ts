/** The browser's localStorage, or null when it is absent (SSR, privacy mode). */
export function safeLocalStorage(): Storage | null {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    // Privacy modes can throw on access itself.
    return null;
  }
}
