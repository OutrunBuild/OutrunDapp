// CDP redeem shape (pure): the position standing read decodes by position, and the SY to burn
// follows the ENTERED amount. Both were latent defects in the committed flow — the named read
// of a positional tuple threw "Cannot mix BigInt and other types" (the redeem was dead on every
// chain), and the full-repay classification compared the row's outstanding debt with the
// on-chain debt, so once alive it would have taken the WHOLE position for any entered amount.
import { readFileSync } from 'node:fs';

import { formatUnits } from 'viem';

import { describe, expect, it } from 'vitest';

import {
  CDP_REDEEM_APPROVAL_WINDOW_SECONDS,
  cdpRedeemApprovalOf,
  cdpRedeemShape,
  cdpStandingOf,
} from '../../components/portfolio/portfolio-dialogs';

const E18 = 10n ** 18n;
const OWNER = '0xd769abf765b492c02b0eb633efba5456ba89b429';

// OutStake's cumulative-rate unit and duty cap (OutrunStakingPositionUpgradeable.sol): the cap is
// 15%/yr expressed as a per-second rate, the only regime in which the redeem pull grows.
const RAY = 10n ** 27n;
const DUTY_CAP = 1000000004431822129783699001n;

// The cap has no getter (`DUTY_CAP` is private), so the frontend mirrors it. The authoritative
// copy is `contracts/constants/outstake.json`, regenerated from the OutStake checkout by
// `node scripts/export-outstake-constants.mjs`; the comparison at the bottom of this file is the
// alarm that says an upgrade lifting the cap has to move the mirror. The record lives in the tree,
// so the alarm runs on every machine and in CI — no sibling checkout, no silent skip.
const OUTSTAKE_CONSTANTS = new URL('../../contracts/constants/outstake.json', import.meta.url);

const readConstants = (): { outstakeCommit: string; dutyCap: string } =>
  JSON.parse(readFileSync(OUTSTAKE_CONSTANTS, 'utf8')) as {
    outstakeCommit: string;
    dutyCap: string;
  };

const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

/** The contract's `_rpow` (half-up per squaring step), ported so the model below is the
 *  executor's accrual and not a float approximation of it. */
function rpow(x: bigint, n: bigint): bigint {
  let z = RAY;
  while (n > 0n) {
    if (n & 1n) z = (z * x + RAY / 2n) / RAY;
    x = (x * x + RAY / 2n) / RAY;
    n >>= 1n;
  }
  return z;
}

/** What `redeem` pulls, mirrored from the contract: pending interest keeps compounding for
 *  `seconds` since the position's last settlement (÷ RAY, floored), then `_computeRedeemLegs`
 *  splits the legs (full = exact, partial = ceil pro-rata). */
function pullAfter(input: {
  principalDebt: bigint;
  accruedInterest: bigint;
  syStaked: bigint;
  syRedeemed: bigint;
  duty: bigint;
  seconds: number;
}): bigint {
  const pending = (input.principalDebt * (rpow(input.duty, BigInt(input.seconds)) - RAY)) / RAY;
  const interest = input.accruedInterest + pending;
  if (input.syRedeemed === input.syStaked) return input.principalDebt + interest;
  return (
    ceilDiv(input.principalDebt * input.syRedeemed, input.syStaked) +
    ceilDiv(interest * input.syRedeemed, input.syStaked)
  );
}

describe('cdpStandingOf', () => {
  it('reads the viem positional tuple (owner, syStaked, principalDebt, accruedInterest, lastRate)', () => {
    expect(cdpStandingOf([OWNER, 30_000n * E18, 30_000n * E18, 0n, 10n ** 27n])).toEqual({
      syStaked: 30_000n * E18,
      principalDebt: 30_000n * E18,
      accruedInterest: 0n,
    });
  });

  it('reads a named-struct decode (object) in ABI order', () => {
    expect(
      cdpStandingOf({
        owner: OWNER,
        syStaked: 10n * E18,
        principalDebt: 10n * E18,
        accruedInterest: 2n * E18,
        lastRate: 10n ** 27n,
      }),
    ).toEqual({ syStaked: 10n * E18, principalDebt: 10n * E18, accruedInterest: 2n * E18 });
  });

  it('an unreadable value decodes as a zero standing (the empty-position guard rejects it)', () => {
    expect(cdpStandingOf(null)).toEqual({ syStaked: 0n, principalDebt: 0n, accruedInterest: 0n });
    expect(cdpStandingOf(undefined)).toEqual({
      syStaked: 0n,
      principalDebt: 0n,
      accruedInterest: 0n,
    });
  });
});

describe('cdpRedeemShape', () => {
  const syStaked = 30_000n * E18;

  it('an entered 1 UUSD against a 30,000 debt burns 1 UUSD worth of SY — never the whole position', () => {
    const shape = cdpRedeemShape({
      amount: '1',
      syStaked,
      principalDebt: 30_000n * E18,
      accruedInterest: 0n,
      decimals: 18,
    });
    expect(shape.totalDebt).toBe(30_000n * E18);
    expect(shape.syRedeemed).toBe(E18);
  });

  it('an entry equal to the standing debt resolves to the whole position through the pro-rata', () => {
    expect(
      cdpRedeemShape({
        amount: '30000',
        syStaked,
        principalDebt: 30_000n * E18,
        accruedInterest: 0n,
        decimals: 18,
      }).syRedeemed,
    ).toBe(syStaked);
  });

  it('an entry past the standing debt takes the whole standing', () => {
    expect(
      cdpRedeemShape({
        amount: '30000.5',
        syStaked,
        principalDebt: 30_000n * E18,
        accruedInterest: 0n,
        decimals: 18,
      }).syRedeemed,
    ).toBe(syStaked);
  });

  it('the standing debt includes accrued interest, and a partial leg pro-rates ceil', () => {
    const shape = cdpRedeemShape({
      amount: '15000',
      syStaked,
      principalDebt: 20_000n * E18,
      accruedInterest: 10_000n * E18,
      decimals: 18,
    });
    expect(shape.totalDebt).toBe(30_000n * E18);
    expect(shape.syRedeemed).toBe(15_000n * E18);
  });

  it('a fractional entry rounds the burned SY up to whole base units', () => {
    expect(
      cdpRedeemShape({
        amount: '0.000000000000000001',
        syStaked,
        principalDebt: 60_000n * E18,
        accruedInterest: 0n,
        decimals: 18,
      }).syRedeemed,
    ).toBe(1n);
  });

  it('the live positionDebt denominator includes pending interest (stored totalDebt omits it)', () => {
    // 1000 principal + 0 settled accrued + 150 pending => live positionDebt 1150; a 500 entry
    // pro-rates against 1150 (not 1000), so the pull stays within the typed amount.
    const shape = cdpRedeemShape({
      amount: '500',
      syStaked: 1_000n * E18,
      principalDebt: 1_000n * E18,
      accruedInterest: 0n,
      totalDebt: 1_150n * E18,
      decimals: 18,
    });
    expect(shape.totalDebt).toBe(1_150n * E18);
    expect(shape.syRedeemed).toBe(434_782_608_695_652_173_914n);
    expect(shape.syRedeemed).toBeLessThan(1_000n * E18);
  });

  it('an entry equal to the live positionDebt resolves to the whole position through the pro-rata', () => {
    expect(
      cdpRedeemShape({
        amount: '1150',
        syStaked: 1_000n * E18,
        principalDebt: 1_000n * E18,
        accruedInterest: 0n,
        totalDebt: 1_150n * E18,
        decimals: 18,
      }).syRedeemed,
    ).toBe(1_000n * E18);
  });

  it('wei boundaries at decimals 18 and 6: below debt stays partial, equal/above is full, never > syStaked', () => {
    for (const [decimals, syStaked, totalDebt] of [
      [18, 60_000n * E18, 30_000n * E18],
      [6, 60_000n * 10n ** 6n, 30_000n * 10n ** 6n],
    ] as const) {
      // one base unit below the debt stays a partial pro-rata (never burns the whole position)
      const below = cdpRedeemShape({
        amount: formatUnits(totalDebt - 1n, decimals),
        syStaked,
        principalDebt: totalDebt,
        accruedInterest: 0n,
        decimals,
      });
      expect(below.syRedeemed).toBeLessThan(syStaked);
      expect(below.syRedeemed).toBeGreaterThan(0n);
      // equal and one unit above classify full (the clamp keeps the burned SY at the standing)
      for (const entered of [totalDebt, totalDebt + 1n]) {
        const shape = cdpRedeemShape({
          amount: formatUnits(entered, decimals),
          syStaked,
          principalDebt: totalDebt,
          accruedInterest: 0n,
          decimals,
        });
        expect(shape.syRedeemed).toBe(syStaked);
        expect(shape.syRedeemed).toBeLessThanOrEqual(syStaked);
      }
    }
  });
});

// `previewRedeem` prices the legs at the read's block; `redeem` settles them at ITS block. Once
// `duty > RAY` the interest leg compounds every second, so an allowance equal to the quote is
// already short when the batch lands and the redeem reverts on the shared allowance.
describe('cdpRedeemApprovalOf', () => {
  // 6-decimal uAsset debt against 18-decimal SY collateral: the decimals mix the live position
  // has, so the leg split runs on the real domains.
  const principalDebt = 1_000n * 10n ** 6n;
  const syStaked = 1_000n * E18;
  const accruedInterest = 5n * 10n ** 6n;

  it('the quoted pull is already short one minute later at a non-zero duty', () => {
    const shape = {
      principalDebt,
      accruedInterest,
      syStaked,
      syRedeemed: 500n * E18,
      duty: DUTY_CAP,
    };
    expect(pullAfter({ ...shape, seconds: 60 })).toBeGreaterThan(
      pullAfter({ ...shape, seconds: 0 }),
    );
  });

  it('the allowance covers the partial-redeem pull at inclusion', () => {
    const shape = {
      principalDebt,
      accruedInterest,
      syStaked,
      syRedeemed: 500n * E18,
      duty: DUTY_CAP,
    };
    const quote = pullAfter({ ...shape, seconds: 0 });
    expect(cdpRedeemApprovalOf({ pullAmount: quote, principalDebt })).toBeGreaterThanOrEqual(
      pullAfter({ ...shape, seconds: 60 }),
    );
  });

  it('the allowance covers a full redeem that lands after the whole spec window', () => {
    const shape = {
      principalDebt,
      accruedInterest,
      syStaked,
      syRedeemed: syStaked,
      duty: DUTY_CAP,
    };
    const quote = pullAfter({ ...shape, seconds: 0 });
    expect(cdpRedeemApprovalOf({ pullAmount: quote, principalDebt })).toBeGreaterThanOrEqual(
      pullAfter({ ...shape, seconds: CDP_REDEEM_APPROVAL_WINDOW_SECONDS }),
    );
  });

  it('the margin is priced at the duty cap, so no live rate can outrun it', () => {
    const atCap = (seconds: number): bigint =>
      pullAfter({
        principalDebt,
        accruedInterest,
        syStaked,
        syRedeemed: 500n * E18,
        duty: DUTY_CAP,
        seconds,
      });
    const approval = cdpRedeemApprovalOf({ pullAmount: atCap(0), principalDebt });
    expect(approval).toBeGreaterThanOrEqual(atCap(CDP_REDEEM_APPROVAL_WINDOW_SECONDS));
    // Every duty `setDuty` can install sits at or below the cap, so a rate change landing
    // between the quote and the redeem (old duty, then new) accrues no faster than this.
    expect(approval).toBeGreaterThanOrEqual(
      pullAfter({
        principalDebt,
        accruedInterest,
        syStaked,
        syRedeemed: 500n * E18,
        duty: RAY + (DUTY_CAP - RAY) / 2n,
        seconds: CDP_REDEEM_APPROVAL_WINDOW_SECONDS,
      }),
    );
  });

  it('the margin stays a dust fraction of the debt, never a blanket headroom', () => {
    const quote = 502_500_000n;
    const approval = cdpRedeemApprovalOf({ pullAmount: quote, principalDebt });
    expect(approval - quote).toBeGreaterThan(0n);
    expect(approval - quote).toBeLessThan(principalDebt / 1_000n);
  });
});

describe('duty-cap mirror', () => {
  // The ABI release pins the OutStake revision the shipped artifacts were exported from; a
  // constants record taken at another revision would anchor the alarm to code the frontend does
  // not ship against.
  it('is recorded at the revision the ABI release pins', () => {
    const deployment = JSON.parse(
      readFileSync(new URL('../../deployments/testnet/421614.json', import.meta.url), 'utf8'),
    ) as { abiVersion: string };
    const manifest = JSON.parse(
      readFileSync(
        new URL(`../../contracts/abi/${deployment.abiVersion}/manifest.json`, import.meta.url),
        'utf8',
      ),
    ) as { outstakeCommit: string };
    expect(readConstants().outstakeCommit).toBe(manifest.outstakeCommit);
  });

  it('matches the registered OutStake constant (an upgraded cap must move the mirror)', () => {
    const specCap = BigInt(readConstants().dutyCap);
    // A cap the local literal did not follow would price this file's approval margins below the
    // fastest rate the contract allows, so the literal is bound to the record instead of trusted.
    expect(DUTY_CAP).toBe(specCap);
    // principal = RAY makes the one-second margin exactly `cap − RAY`: a black-box read of
    // the mirrored constant, without exporting it.
    expect(cdpRedeemApprovalOf({ pullAmount: 0n, principalDebt: RAY, seconds: 1 })).toBe(
      specCap - RAY,
    );
  });
});
