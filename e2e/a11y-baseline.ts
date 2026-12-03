// Baseline merge rules for the axe gate (e2e/a11y.spec.ts). Keys are `<project>/<page>`: one
// page scans differently per viewport project, so each key is compared with itself only.
export type Entry = { id: string; impact: string; help: string; nodes: number };
export type Baseline = Record<string, Entry[]>;

// Nothing scans a key whose project or page no longer exists, so nothing compares it either:
// it only misleads readers until a rebuild drops it.
export function staleBaselineKeys(
  baseline: Baseline,
  projects: Set<string>,
  pages: Set<string>,
): string[] {
  return Object.keys(baseline).filter((key) => {
    const slash = key.indexOf('/');
    return slash < 0 || !projects.has(key.slice(0, slash)) || !pages.has(key.slice(slash + 1));
  });
}

// A rebuild runs once per project and each run sees only its own scan, so the fresh entries
// are merged over the stored ones (sibling projects survive) and stale keys are dropped.
export function mergeBaseline(
  baseline: Baseline,
  next: Baseline,
  projects: Set<string>,
  pages: Set<string>,
): Baseline {
  const stale = new Set(staleBaselineKeys(baseline, projects, pages));
  return Object.fromEntries(
    Object.entries({ ...baseline, ...next }).filter(([key]) => !stale.has(key)),
  );
}
