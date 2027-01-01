// Contract gate between the subgraph's schema and the documents the app actually sends.
// Every GraphQL document in graph-repository.ts is a hand-written string literal; the only
// validator today is graph-node at request time, so a schema rename lands green and shows up
// as "no data" on the list pages. This reconciles the two hand-maintained surfaces before
// merge: each document's selection fields must exist on the entity its root field maps to.
//
// Scope: field names only. graph-node generates the argument surface (`where` filters such as
// verseId_in / hourStart_gte, the Verse_filter type, orderBy values) from the entity itself,
// so those names never appear in schema.graphql and cannot be reconciled against it. `_meta`
// (the root and the META_FRAGMENT body) is graph-node's own shape, not an SDL entity, and is
// exempt for the same reason.
//
// Classification is mechanical, like the invalidation table next door: every GraphQL-bearing
// literal is either a document the audit parses or an entry registered below with its reason,
// so a document written in a shape this file does not recognise fails loudly instead of being
// skipped. Documents live in graph-repository.ts (AGENTS.md §4 single source); a document
// moved to another module must move this audit with it.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const REPOSITORY_SOURCE = readFileSync(
  new URL('../../../lib/data/graph/graph-repository.ts', import.meta.url),
  'utf8',
)
  // Prose mentions "query runner (…)" — comments are not documents.
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\/\/[^\n]*/g, '');

const SCHEMA_SOURCE = readFileSync(
  new URL('../../../subgraph/schema.graphql', import.meta.url),
  'utf8',
)
  // `id: ID! # {chainId}-{verseId}` — comment braces would truncate the type block.
  .replace(/#[^\n]*/g, '');

/** `type Verse @entity(immutable: false) { … }` → field names, keyed by type. Braces and
 *  parentheses are scanned rather than lines: a one-line type or a directive carrying
 *  `field: "…"` must parse the same as the multi-line form. */
function parseSchemaTypes(source: string): Map<string, Set<string>> {
  const types = new Map<string, Set<string>>();
  for (const head of source.matchAll(/type\s+(\w+)[^{]*\{/g)) {
    const fields = new Set<string>();
    let depth = 1;
    let parens = 0;
    let token = '';
    for (let i = head.index! + head[0].length; i < source.length && depth > 0; i++) {
      const char = source[i]!;
      if (char === '{') {
        depth += 1;
      } else if (char === '}') {
        depth -= 1;
      } else if (depth === 1) {
        if (char === '(') {
          // A field may declare arguments (`field(limit: Int): String`); the name settles
          // before the parameters, so it must not be swallowed by them.
          const declared = /^([A-Za-z_]\w*)\s*$/.exec(token);
          if (declared) fields.add(declared[1]!);
          token = '';
          parens += 1;
          continue;
        }
        if (char === ')') {
          parens -= 1;
          continue;
        }
        if (parens > 0) continue;
        if (/[\s,]/.test(char)) {
          const field = /^([A-Za-z_]\w*)\s*:/.exec(token);
          if (field) fields.add(field[1]!);
          token = '';
        } else {
          token += char;
        }
      }
    }
    types.set(head[1]!, fields);
  }
  return types;
}

const ENTITIES = parseSchemaTypes(SCHEMA_SOURCE);

/** Root field → the entity graph-node derives it from (the query API is schema-generated). */
const ROOT_ENTITIES: Record<string, string> = {
  verses: 'Verse',
  genesisParticipations: 'GenesisParticipation',
  preorderParticipations: 'PreorderParticipation',
  leveragedGenesisParticipations: 'LeveragedGenesisParticipation',
  participationClaims: 'ParticipationClaim',
  referralRebates: 'ReferralRebate',
  governanceCycles: 'GovernanceCycle',
  vaultVoteStats: 'VaultVoteStats',
  governanceProposals: 'GovernanceProposal',
  verseStageChanges: 'VerseStageChange',
  vaultActivities: 'VaultActivity',
  vaults: 'Vault',
  pools: 'Pool',
  verseHourDatas: 'VerseHourData',
  poolFeeHourDatas: 'PoolFeeHourData',
  poolFees: 'PoolFee',
  protocolStats: 'ProtocolStats',
};

/** graph-node's own root field (`_meta`), not an SDL entity. */
const GRAPH_NODE_ROOT_FIELDS = new Set(['_meta']);

/** Same-file UPPER_CASE constants that hold a projection (`const VERSE_PROJECTION = '…'`).
 *  Interpolating one is a DRY refactor, not an escape hatch: the audit resolves it rather
 *  than rejecting it, so pulling a repeated projection into a constant stays safe. The
 *  literal must be the whole declaration — a `'a' + 'b'` constant is left unresolved (loud)
 *  rather than half-read (silently missing the concatenated half). */
const SOURCE_CONSTANTS = new Map<string, string>();
for (const declaration of REPOSITORY_SOURCE.matchAll(
  /const\s+([A-Z][A-Z0-9_]*)\s*=\s*(?:'([^'\n]*)'|`([^`]*)`)\s*;/g,
)) {
  SOURCE_CONSTANTS.set(declaration[1]!, declaration[2] ?? declaration[3] ?? '');
}

/** Index of the `}` matching the `{` at `open`; quoted spans are skipped so a `}` inside a
 *  string (a filter value, a TS expression) cannot close the span early. */
const matchingBrace = (text: string, open: number): number => {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '"' || text[i] === "'") {
      const quote = text[i];
      i += 1;
      while (i < text.length && text[i] !== quote) i += text[i] === '\\' ? 2 : 1;
    } else if (text[i] === '{') depth += 1;
    else if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  throw new Error(`unbalanced interpolation: ${text.slice(open, open + 40)}`);
};

/** Index just past the `)` matching the `(` at `start`; string literals may carry parens. */
function skipParens(text: string, start: number): number {
  let depth = 0;
  let i = start;
  do {
    if (text[i] === '"') {
      i += 1;
      while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
    } else if (text[i] === '(') {
      depth += 1;
    } else if (text[i] === ')') {
      depth -= 1;
    }
    i += 1;
  } while (i < text.length && depth > 0);
  return i;
}

/** Index just past any `@directive(…)` chain starting at `start`. */
function skipDirectives(text: string, start: number): number {
  let i = start;
  while (text[i] === '@') {
    const name = /^@[A-Za-z_]\w*/.exec(text.slice(i));
    if (!name) break;
    i += name[0].length;
    while (i < text.length && /\s/.test(text[i]!)) i += 1;
    if (text[i] === '(') i = skipParens(text, i);
    while (i < text.length && /\s/.test(text[i]!)) i += 1;
  }
  return i;
}

type Selection = { name: string; children: Selection[] };

/** Fields at one selection level. Arguments (balanced parens, string literals and filter
 *  objects inside), aliases, `@directive(…)` chains and `#` comments (to end of line) are
 *  skipped; fragment spreads and unresolvable interpolations are rejected with a message
 *  naming the document. */
function parseSelectionSet(
  body: string,
  context: string,
  resolving: ReadonlySet<string> = new Set(),
): Selection[] {
  const entries: Selection[] = [];
  let i = 0;
  while (i < body.length) {
    while (i < body.length && /[\s,]/.test(body[i]!)) i += 1;
    if (i >= body.length) break;
    if (body[i] === '#') {
      const end = body.indexOf('\n', i);
      i = end < 0 ? body.length : end + 1;
      continue;
    }
    if (body[i] === '.') throw new Error(`${context}: fragment spreads are not reconciled`);
    if (body[i] === '@') {
      // A directive between entries says nothing about the fields around it.
      i = skipDirectives(body, i);
      continue;
    }
    if (body[i] === '$' && body[i + 1] === '{') {
      const close = matchingBrace(body, i + 1);
      const expression = body.slice(i + 2, close).trim();
      const resolved = SOURCE_CONSTANTS.get(expression);
      if (resolved == null || resolving.has(expression)) {
        throw new Error(
          `${context}: interpolated projection \${${expression}} is not reconciled — ` +
            'inline the fields or extract them into a same-file UPPER_CASE constant',
        );
      }
      entries.push(...parseSelectionSet(resolved, context, new Set([...resolving, expression])));
      i = close + 1;
      continue;
    }
    const name = /^[A-Za-z_]\w*/.exec(body.slice(i));
    if (!name)
      throw new Error(`${context}: unparsed selection set near "${body.slice(i, i + 40)}"`);
    let field = name[0];
    i += name[0].length;
    while (i < body.length && /\s/.test(body[i]!)) i += 1;
    if (body[i] === ':') {
      // `alias: field` — the alias never reaches the graph, the field name is what matters.
      i += 1;
      while (i < body.length && /\s/.test(body[i]!)) i += 1;
      const real = /^[A-Za-z_]\w*/.exec(body.slice(i));
      if (!real) throw new Error(`${context}: unparsed alias near "${body.slice(i, i + 40)}"`);
      field = real[0];
      i += real[0].length;
      while (i < body.length && /\s/.test(body[i]!)) i += 1;
    }
    if (body[i] === '(') i = skipParens(body, i);
    while (i < body.length && /\s/.test(body[i]!)) i += 1;
    i = skipDirectives(body, i);
    let children: Selection[] = [];
    if (body[i] === '{') {
      const end = matchingBrace(body, i);
      children = parseSelectionSet(body.slice(i + 1, end), context, resolving);
      i = skipDirectives(body, end + 1);
    }
    entries.push({ name: field, children });
  }
  return entries;
}

/** Outer selection set of a `query …` document (the first `{` outside the variable block). */
function parseDocument(text: string, context: string): Selection[] {
  let parens = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '$' && text[i + 1] === '{') {
      i = matchingBrace(text, i + 1);
    } else if (text[i] === '(') {
      parens += 1;
    } else if (text[i] === ')') {
      parens -= 1;
    } else if (text[i] === '{' && parens === 0) {
      const end = matchingBrace(text, i);
      return parseSelectionSet(text.slice(i + 1, end), context);
    }
  }
  throw new Error(`${context}: document carries no selection set`);
}

/** Documents are self-contained quoted literals. Both quote styles count: every document is a
 *  template except the single-quoted `query { _meta … }` probe, and skipping that one would
 *  leave its root unaudited. */
const LITERALS = [
  ...[...REPOSITORY_SOURCE.matchAll(/`([^`]*)`/g)].map((literal) => literal[1]!),
  ...[...REPOSITORY_SOURCE.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)].map((literal) => literal[1]!),
];

/** A document starts with `query` and ends with its closing brace. Table entries such as
 *  `'query VerseDetail('` are prefixes — they stop at the name. */
const isDocument = (text: string): boolean => /^\s*query\b[\s\S]*\}\s*$/.test(text);

/** GraphQL-bearing literals that are not documents, each with the reason. Anything else
 *  carrying a selection set is a document the audit must be able to see: a shorthand
 *  `{ verses { … } }`, a document split across literals, or an unrecognised fragment is
 *  rejected below instead of silently skipped. */
const NON_DOCUMENT_LITERALS: ReadonlyMap<string, string> = new Map([
  [
    '_meta {',
    'META_FRAGMENT body interpolated as ${META_FRAGMENT}; its root is graph-node’s _meta, not an SDL entity',
  ],
]);

const DOCUMENTS = LITERALS.filter(isDocument).map((text) => ({
  name: /query\s*(\w*)/.exec(text)?.[1] || '(anonymous)',
  selections: parseDocument(text, `document "${text.trim().slice(0, 40)}…"`),
}));

const NAMES = new Set(DOCUMENTS.map((document) => document.name));

describe('GraphQL documents ↔ subgraph/schema.graphql', () => {
  it('enumerates the documents (the checks below stand on this list)', () => {
    expect(DOCUMENTS.length).toBeGreaterThanOrEqual(20);
    for (const name of [
      'VerseAggregates',
      'VersePageRows',
      'VerseDetail',
      'VerseListAll',
      'VerseRaisedSums',
    ]) {
      // The five documents the deployed-schema drift rejected — a rename here must not
      // silently drop one from the audit.
      expect(NAMES.has(name), name).toBe(true);
    }
  });

  it('classifies every GraphQL-bearing literal (a new document shape cannot escape)', () => {
    // `{` counts only when it opens a selection set — `${…}` interpolations are source text.
    const carriesSelectionSet = (text: string) => !isDocument(text) && /(^|[^$])\{/.test(text);
    const registered = [...NON_DOCUMENT_LITERALS.keys()];
    const unclassified = LITERALS.filter(
      (text) =>
        carriesSelectionSet(text) &&
        !registered.some((prefix) => text.trimStart().startsWith(prefix)),
    ).map((text) => text.trim().slice(0, 60));
    expect(unclassified).toEqual([]);
    // A registry entry whose literal is gone is dead weight — drop it with the literal.
    const dangling = registered.filter(
      (prefix) => !LITERALS.some((text) => text.trimStart().startsWith(prefix)),
    );
    expect(dangling).toEqual([]);
  });

  it('maps every queried root field to a schema entity (no document escapes the audit)', () => {
    const unmapped = [
      ...new Set(
        DOCUMENTS.flatMap((document) =>
          document.selections
            .map((selection) => selection.name)
            .filter((root) => !GRAPH_NODE_ROOT_FIELDS.has(root) && !ROOT_ENTITIES[root]),
        ),
      ),
    ].sort();
    // A new document's root field must be added to ROOT_ENTITIES, or the field check below
    // never looks at it.
    expect(unmapped).toEqual([]);
  });

  it('keeps the root-field map pointing at entities the schema declares', () => {
    const stale = Object.values(ROOT_ENTITIES)
      .filter((entity) => !ENTITIES.has(entity))
      .sort();
    expect(stale).toEqual([]);
  });

  it('selects only fields the mapped entity declares', () => {
    const violations: string[] = [];
    let checked = 0;
    for (const document of DOCUMENTS) {
      for (const root of document.selections) {
        if (GRAPH_NODE_ROOT_FIELDS.has(root.name)) continue;
        const entity = ROOT_ENTITIES[root.name];
        const fields = entity ? ENTITIES.get(entity) : undefined;
        if (!entity || !fields) {
          violations.push(`${document.name}: root ${root.name} has no entity mapping`);
          continue;
        }
        if (root.children.length === 0) {
          violations.push(`${document.name}: ${root.name} selects no fields`);
          continue;
        }
        for (const child of root.children) {
          checked += 1;
          if (child.children.length > 0) {
            // An object-valued field would need a type map the schema does not express in
            // this form; failing loudly beats skipping the subtree.
            violations.push(`${document.name}: ${root.name}.${child.name} nests a selection set`);
            continue;
          }
          if (!fields.has(child.name)) {
            violations.push(`${document.name}: ${entity}.${child.name} is not in the schema`);
          }
        }
      }
    }
    // The scanned-field floor keeps a broken walk from passing vacuously (the tree carries
    // ~180 fields today).
    expect(checked).toBeGreaterThan(150);
    expect(violations).toEqual([]);
  });
});

describe('helper contracts (the parser is what stands between a rename and a red gate)', () => {
  it('reads a projection pulled into a same-file constant instead of rejecting it', () => {
    expect(parseSelectionSet('verses ${META_FRAGMENT}', 'probe')).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: '_meta' })]),
    );
    const projection = parseSelectionSet('verses { verseId ${META_FRAGMENT} }', 'probe');
    expect(projection[0]!.children.map((child) => child.name)).toContain('_meta');
  });

  it('rejects an interpolation it cannot resolve, and says what to do', () => {
    expect(() => parseSelectionSet('verses { verseId ${NOT_A_CONSTANT} }', 'probe')).toThrow(
      /interpolated projection .* is not reconciled — inline the fields or extract them into a same-file UPPER_CASE constant/,
    );
    // A constant that (transitively) interpolates itself must fail instead of recursing.
    expect(() =>
      parseSelectionSet('verses ${META_FRAGMENT}', 'probe', new Set(['META_FRAGMENT'])),
    ).toThrow(/is not reconciled/);
  });

  it('reads the outer selection set past a variable block', () => {
    const selections = parseDocument(
      'query Probe($id: BigInt!) { verses(where: { verseId: $id }) { verseId } }',
      'probe',
    );
    expect(selections[0]!.name).toBe('verses');
    expect(selections[0]!.children.map((child) => child.name)).toEqual(['verseId']);
  });

  it('parses aliases, directives, string arguments and one-line type declarations', () => {
    const selections = parseSelectionSet(
      'first: verses(first: 1, where: { name: "a(b)c" }) @include(if: true) { field: verseId }',
      'probe',
    );
    expect(selections[0]!.name).toBe('verses');
    expect(selections[0]!.children[0]!.name).toBe('verseId');
    // A `}` inside a string argument must not close the selection set early.
    expect(
      parseSelectionSet('verses { a: name(arg: "}") b: symbol }', 'probe')[0]!.children,
    ).toHaveLength(2);
    const types = parseSchemaTypes(
      'type One @entity(immutable: false) { id: ID! chainId: Int! total: BigInt! }\ntype Two { id: ID! }',
    );
    expect([...types.get('One')!].sort()).toEqual(['chainId', 'id', 'total']);
    expect([...types.get('Two')!]).toEqual(['id']);
    const withDirective = parseSchemaTypes(
      'type Three { id: ID!\n  derived: Foo @derivedFrom(field: "three") }',
    );
    // `field` is a directive argument, not a field of the type.
    expect([...withDirective.get('Three')!].sort()).toEqual(['derived', 'id']);
    const withArguments = parseSchemaTypes('type Four { id: ID!\n  extra(arg: Int): String! }');
    // A parameterized field still declares its name before the parameters.
    expect([...withArguments.get('Four')!].sort()).toEqual(['extra', 'id']);
  });
});
