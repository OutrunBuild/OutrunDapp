// Genesis verdict displays (What's-Next lead + Fast-reached note) follow the rendered page
// chain's funds — same selection as the meters (probe > rendered-chain SSR row > canonical
// fallback). The page renders ONE chain (verse.chainId), so the provider's data chain is the
// view chain; suites pin it per case. Rendered on the server, no live provider needed.
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';

import { GenesisActionLead, GenesisFastNote } from '../../components/verse/genesis-verdict';
import { VerseLiveProvider } from '../../components/verse/genesis-live';

const CHAIN_ROWS = {
  '11155111': { normalRaised: 0, leverageInterest: 0, preorderRaised: 0, participantCount: 0 },
  '84532': {
    normalRaised: 20_000,
    leverageInterest: 2_000,
    preorderRaised: 0,
    participantCount: 1,
  },
} as const;

/** `dataChainId` IS the rendered page chain (verse.chainId) — the provider's only chain input. */
function withProvider(child: ReturnType<typeof createElement>, dataChainId = 11155111): string {
  return renderToString(
    createElement(VerseLiveProvider, {
      verseIdParam: '21',
      dataChainId,
      deployedChainIds: [11155111, 84532, 421614],
      chainAggregates: CHAIN_ROWS,
      children: child,
    }),
  );
}

describe('GenesisActionLead view-chain verdict', () => {
  it('a met spoke page reads the met copy even with the unmet canonical fallback', () => {
    const html = withProvider(
      createElement(GenesisActionLead, {
        locale: 'en',
        fastGenesis: false,
        deadlinePassed: true,
        threshold: 20_000,
        fallbackMet: false,
      }),
      84532,
    );
    expect(html).toContain('Threshold met.');
    expect(html).not.toContain('Threshold not met.');
  });

  it('an unmet governance page keeps the missed copy', () => {
    const html = withProvider(
      createElement(GenesisActionLead, {
        locale: 'en',
        fastGenesis: false,
        deadlinePassed: true,
        threshold: 20_000,
        fallbackMet: false,
      }),
    );
    expect(html).toContain('Threshold not met.');
  });

  it('no chain-specific row (no aggregates) keeps the server verdict', () => {
    const html = renderToString(
      createElement(VerseLiveProvider, {
        verseIdParam: '21',
        dataChainId: 11155111,
        deployedChainIds: null,
        chainAggregates: null,
        children: createElement(GenesisActionLead, {
          locale: 'en',
          fastGenesis: false,
          deadlinePassed: true,
          threshold: 20_000,
          fallbackMet: true,
        }),
      }),
    );
    expect(html).toContain('Threshold met.');
  });
});

describe('GenesisFastNote view-chain verdict', () => {
  it('marks data-reached when the rendered chain met the threshold', () => {
    const html = withProvider(
      createElement(GenesisFastNote, { locale: 'en', threshold: 20_000, fallbackMet: false }),
      84532,
    );
    expect(html).toContain('data-reached');
    expect(html).toContain('Threshold reached');
  });

  it('keeps the unreached note on the unmet governance page', () => {
    const html = withProvider(
      createElement(GenesisFastNote, { locale: 'en', threshold: 20_000, fallbackMet: true }),
    );
    expect(html).not.toContain('data-reached');
    expect(html).not.toContain('Threshold reached');
  });

  it('joins the zh reached line with the locale-owned sentence punctuation', () => {
    const html = withProvider(
      createElement(GenesisFastNote, { locale: 'zh', threshold: 20_000, fallbackMet: false }),
      84532,
    );
    expect(html).toContain('已达标 · 待推进。已满足成功门槛');
    // The dictionary owns the separator: no ASCII ". " leaks into the zh sentence.
    expect(html).not.toContain('待推进. 已满足');
  });
});
