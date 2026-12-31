// Contract suites pin rules in product stylesheets. Parse the sheets (postcss) and index each
// declaration by selector so a commented-out rule is never counted and source order stays
// available for precedence assertions.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, type Declaration, Rule } from 'postcss';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return cssFiles(full);
    return name.endsWith('.css') ? [full] : [];
  });
}

export type CssSource = { file: string; content: string };

export function productCssSources(): CssSource[] {
  return [...cssFiles(path.join(ROOT, 'app')), ...cssFiles(path.join(ROOT, 'components'))].map(
    (file) => ({ file: path.relative(ROOT, file), content: readFileSync(file, 'utf8') }),
  );
}

export function productCss(): string {
  return productCssSources()
    .map(({ content }) => content)
    .join('\n');
}

export type CssDecl = {
  selector: string;
  prop: string;
  value: string;
  important: boolean;
  line: number;
};

export function cssDeclarations(propFilter: string | RegExp): CssDecl[] {
  const decls: CssDecl[] = [];
  parse(productCss()).walkDecls(propFilter, (decl: Declaration) => {
    if (!(decl.parent instanceof Rule)) return;
    for (const selector of decl.parent.selectors) {
      decls.push({
        selector,
        prop: decl.prop,
        value: decl.value.trim(),
        important: decl.important === true,
        line: decl.source?.start?.line ?? 0,
      });
    }
  });
  return decls;
}

export function findDeclaration(decls: readonly CssDecl[], selector: string): CssDecl | undefined {
  return decls.find((decl) => decl.selector === selector);
}
