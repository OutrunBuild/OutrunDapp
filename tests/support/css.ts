// Contract suites pin rules in app/globals.css. Parse the sheet (postcss) and index each
// declaration by selector so a commented-out rule is never counted and source order stays
// available for precedence assertions.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, type Declaration, Rule } from 'postcss';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const css = readFileSync(path.join(ROOT, 'app/globals.css'), 'utf8');

export type CssDecl = {
  selector: string;
  prop: string;
  value: string;
  important: boolean;
  line: number;
};

export function cssDeclarations(propFilter: string | RegExp): CssDecl[] {
  const decls: CssDecl[] = [];
  parse(css).walkDecls(propFilter, (decl: Declaration) => {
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
