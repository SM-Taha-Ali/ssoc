import type { Money } from '@ssoc/contracts';
import { DomainError } from './errors.js';

export function assertValidMoney(m: Money, label = 'amount'): Money {
  if (!m || typeof m !== 'object') {
    throw new DomainError('INVALID_INPUT', `${label} must be an object with minor and currency`);
  }
  if (!Number.isSafeInteger(m.minor) || m.minor < 0) {
    throw new DomainError('MONEY_MISMATCH', `${label}.minor must be a non-negative safe integer`);
  }
  const currency = typeof m.currency === 'string' ? m.currency.trim().toUpperCase() : '';
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new DomainError('MONEY_MISMATCH', `${label}.currency must be a 3-letter ISO-4217 code`);
  }
  return { minor: m.minor, currency };
}

export function addMoney(a: Money, b: Money): Money {
  const va = assertValidMoney(a, 'a');
  const vb = assertValidMoney(b, 'b');
  if (va.currency !== vb.currency) {
    throw new DomainError(
      'MONEY_MISMATCH',
      `Cannot sum mismatched currencies ${va.currency} and ${vb.currency} without explicit conversion`
    );
  }
  const sum = va.minor + vb.minor;
  if (!Number.isSafeInteger(sum)) {
    throw new DomainError('MONEY_MISMATCH', 'Money sum exceeds JS safe integer range');
  }
  return { minor: sum, currency: va.currency };
}

export function sumMoneyByCurrency(items: readonly Money[]): Money[] {
  const totals = new Map<string, number>();
  for (const item of items) {
    const v = assertValidMoney(item);
    const next = (totals.get(v.currency) ?? 0) + v.minor;
    if (!Number.isSafeInteger(next)) {
      throw new DomainError('MONEY_MISMATCH', `Currency total for ${v.currency} exceeds safe integer range`);
    }
    totals.set(v.currency, next);
  }
  return [...totals.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, minor]) => ({ minor, currency }));
}

export function sumStepsTotal(steps: ReadonlyArray<{ cost: Money }>): { total: Money; firstDue: Money } {
  if (steps.length === 0) {
    throw new DomainError('INVALID_INPUT', 'At least one commercial step is required');
  }
  const first = assertValidMoney(steps[0].cost, 'steps[0].cost');
  let total = first;
  for (let i = 1; i < steps.length; i += 1) {
    total = addMoney(total, steps[i].cost);
  }
  return { total, firstDue: first };
}

/**
 * Computes minimum price floor in minor units accounting for economic cost,
 * target margin rate (0..1), and percentage-of-revenue fee rate (0..1).
 * Formula: totalEconomicCost / (1 - targetMarginRate - feeRate)
 */
export function computePriceFloorMinor(params: {
  economicCostMinor: number;
  targetMarginRate: number;
  feeRate: number;
}): number {
  if (!Number.isSafeInteger(params.economicCostMinor) || params.economicCostMinor < 0) {
    throw new DomainError('INVALID_INPUT', 'economicCostMinor must be a non-negative safe integer');
  }
  const denom = 1 - params.targetMarginRate - params.feeRate;
  if (denom <= 0) {
    throw new DomainError('INVALID_INPUT', '1 - targetMarginRate - feeRate must be positive; re-scope required');
  }
  return Math.ceil(params.economicCostMinor / denom);
}
