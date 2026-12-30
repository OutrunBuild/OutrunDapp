// The Tailwind v4 theme bridge in app/globals.css must map --color-border:
// foundations.md documents `border-border` as the semantic utility for --color-border and
// components/ui/button.tsx uses it. tailwindcss only emits a color utility for keys in
// @theme/@theme inline, so an omitted --color-border key silently drops `.border-border`.
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compile } from 'tailwindcss';

const GLOBALS_CSS = path.resolve(process.cwd(), 'app/globals.css');
const TOKENS_CSS = path.resolve(process.cwd(), 'components/design-system/tokens.css');

const require = createRequire(import.meta.url);

function resolvePackageCss(id: string, base: string): string {
  let packageDir: string;
  try {
    packageDir = path.dirname(require.resolve(`${id}/package.json`, { paths: [base] }));
  } catch {
    let dir = base;
    for (;;) {
      const candidate = path.join(dir, 'node_modules', id);
      if (existsSync(candidate)) {
        packageDir = candidate;
        break;
      }
      const parent = path.dirname(dir);
      if (parent === dir) throw new Error(`cannot resolve stylesheet package: ${id}`);
      dir = parent;
    }
  }
  const manifest = JSON.parse(readFileSync(path.join(packageDir, 'package.json'), 'utf8')) as {
    exports?: Record<string, unknown>;
  };
  const flat: string[] = [];
  const walk = (value: unknown) => {
    if (typeof value === 'string') flat.push(value);
    else if (value && typeof value === 'object') Object.values(value).forEach(walk);
  };
  walk(manifest.exports?.['.']);
  const entry = flat.find((value) => value.endsWith('.css'));
  return entry ? path.join(packageDir, entry) : path.join(packageDir, 'index.css');
}

async function buildUtility(classes: string[]): Promise<string> {
  const compiler = await compile(readFileSync(GLOBALS_CSS, 'utf8'), {
    base: path.dirname(GLOBALS_CSS),
    async loadStylesheet(id, base) {
      const file = id.startsWith('.') ? path.resolve(base, id) : resolvePackageCss(id, base);
      return { path: file, base: path.dirname(file), content: readFileSync(file, 'utf8') };
    },
  });
  return compiler.build(classes);
}

describe('app/globals.css theme bridge: --color-border → border-border', () => {
  it('emits .border-border resolving to the tokens.css --color-border value', async () => {
    const token = readFileSync(TOKENS_CSS, 'utf8')
      .match(/--color-border\s*:\s*([^;]+);/)?.[1]
      ?.trim();
    expect(token, 'components/design-system/tokens.css must define --color-border').toBeTruthy();

    const css = await buildUtility(['border-border']);
    const rule = css.match(/\.border-border\s*\{([^}]*)\}/);
    expect(
      rule,
      'tailwindcss did not emit .border-border — app/globals.css @theme inline is missing --color-border (foundations.md:24 / components/ui/button.tsx:19)',
    ).not.toBeNull();
    const decl = rule![1];
    const borderColor = decl.match(/border-color\s*:\s*([^;]+);/)?.[1]?.trim();
    expect(borderColor, '.border-border must set border-color').toBeTruthy();
    const resolvesToToken =
      borderColor === 'var(--color-border)'
        ? /(?:^|[;{}\s])--color-border\s*:\s*#262A38/i.test(css)
        : borderColor?.toLowerCase() === token!.toLowerCase();
    expect(
      resolvesToToken,
      `.border-border sets border-color:${borderColor} which does not resolve to tokens.css ${token}`,
    ).toBe(true);
  });
});
