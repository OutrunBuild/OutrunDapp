// The wallet SDK boundary is an import boundary: the public shell (providers, account
// context, wallet control, loader entry) must not statically import Privy or wagmi, and
// the island leaf/provider config must be reachable only through the dynamic import in
// wallet-island-loader.ts. Without this, a stray value import drags the SDK back into the
// initial client chunk and runs it before first paint.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const root = join(fileURLToPath(new URL('../..', import.meta.url)));
const read = (file: string) => readFileSync(join(root, file), 'utf8');

const PUBLIC_SHELL_FILES = [
  'app/layout.tsx',
  'components/global/web3-providers.tsx',
  'components/global/app-shell.tsx',
  'components/global/account-center-context.ts',
  'components/global/page-chain-provider.tsx',
  'components/global/portfolio-nav-fallback.tsx',
  'components/global/connect-wallet-cta.tsx',
  'components/portfolio/portfolio-connect-handoff.tsx',
  'components/global/account-center-provider.tsx',
  'components/global/use-account-center.ts',
  'components/global/use-privy-wallet.ts',
  'components/global/wallet-control.tsx',
  'components/global/wallet-control-slot.ts',
  'components/global/wallet-selector-state.ts',
  'components/global/wallet-island-boundary.tsx',
  'components/global/wallet-island-loader.ts',
  'components/global/account-placeholder.tsx',
  'lib/web3/active-provider.ts',
];

function valueImports(source: string, includeDynamic = true): string[] {
  const hits: string[] = [];
  const file = ts.createSourceFile('shell.tsx', source, ts.ScriptTarget.Latest);
  function visit(node: Parameters<typeof ts.forEachChild>[0]) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const clause = ts.isImportDeclaration(node) ? node.importClause : node;
      if (clause?.isTypeOnly) return;
      const bindings = ts.isImportDeclaration(node)
        ? node.importClause?.namedBindings
        : node.exportClause;
      if (
        bindings &&
        'elements' in bindings &&
        bindings.elements.length &&
        bindings.elements.every((item) => item.isTypeOnly) &&
        !(ts.isImportDeclaration(node) && node.importClause?.name)
      )
        return;
      if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier))
        hits.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      ((includeDynamic && node.expression.kind === ts.SyntaxKind.ImportKeyword) ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    ) {
      const arg = node.arguments[0];
      if (arg && ts.isStringLiteralLike(arg)) hits.push(arg.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return hits;
}

function valueSdkImports(source: string): string[] {
  return valueImports(source).filter((name) =>
    /^(?:@privy-io\/|@wagmi\/|wagmi(?:\/|$))/.test(name),
  );
}

describe('wallet island static import boundary', () => {
  it.each([
    "import {\n useAccount\n} from 'wagmi'",
    "import 'wagmi/connectors'",
    "export * from '@privy-io/react-auth'",
    "const sdk = import('wagmi')",
    "export { useAccount } from 'wagmi'",
  ])('detects runtime edges even across multiple lines: %s', (source) => {
    expect(valueSdkImports(source)).not.toHaveLength(0);
  });

  it('ignores comments and erased wallet types', () => {
    expect(
      valueSdkImports("// import { x } from 'wagmi'\nimport { type Account } from 'wagmi'"),
    ).toEqual([]);
  });

  it('keeps Privy/wagmi value imports out of the public shell', () => {
    for (const file of PUBLIC_SHELL_FILES) {
      expect(valueSdkImports(read(file)), `${file} statically imports wallet SDK`).toEqual([]);
    }
  });

  it('reaches the island leaf only through the dynamic loader import', () => {
    const loader = read('components/global/wallet-island-loader.ts');
    expect(loader).toMatch(/import\(\s*['"]\.\/web3-wallet-island['"]\s*\)/);
    for (const file of PUBLIC_SHELL_FILES) {
      const imports = valueImports(
        read(file),
        file !== 'components/global/wallet-island-loader.ts',
      );
      expect(
        imports.filter((name) =>
          /(?:^|\/)(?:web3-wallet-island|wallet-provider-config)(?:\.tsx?)?$/.test(name),
        ),
        `${file} bypasses the island loader`,
      ).toEqual([]);
    }
  });

  it('keeps the provider config factory inside the island chunk', () => {
    expect(read('lib/web3/wallet-provider-config.ts')).toContain("from '@privy-io/wagmi'");
    expect(read('components/global/web3-wallet-island.tsx')).toContain(
      "from '@/lib/web3/wallet-provider-config'",
    );
  });
});
