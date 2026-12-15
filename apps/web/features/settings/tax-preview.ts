import type { TaxRuleItem } from '@ehms/api-client';

export interface PreviewTaxLine {
  code: string;
  name: string;
  ratePercent: number;
  perNightAmount: number;
  twoNightsAmount: number;
}

export interface TwoNightPreviewResult {
  nightlyInput: number;
  nights: number;
  taxInclusivePricing: boolean;
  perNightNet: number;
  perNightTax: number;
  perNightGross: number;
  twoNightNet: number;
  twoNightTax: number;
  twoNightGross: number;
  lines: PreviewTaxLine[];
}

const RATE_SCALE = 10_000; // Decimal(6,4): 0.1500 => 1500

function toCents(val: number | string): number {
  return Math.round((Number(val || 0) + Number.EPSILON) * 100);
}

function toRateBps(rate: number | string): number {
  return Math.round((Number(rate || 0) + Number.EPSILON) * RATE_SCALE);
}

/**
 * Exact half-up division of non-negative integers: round(num / denom)
 */
function divRoundHalfUp(num: number, denom: number): number {
  if (num <= 0) return 0;
  return Math.floor((num * 2 + denom) / (2 * denom));
}

function computeForwardTaxesCents(netCents: number, rules: TaxRuleItem[]) {
  let runningTaxCents = 0;
  const lines: Array<{
    code: string;
    name: string;
    ratePercent: number;
    amountCents: number;
  }> = [];

  for (const rule of rules) {
    const rateBps = toRateBps(rule.rate);
    if (rateBps <= 0) continue;

    const baseCents = rule.baseIncludesPriorTaxes ? netCents + runningTaxCents : netCents;
    const taxCents = divRoundHalfUp(baseCents * rateBps, RATE_SCALE);
    if (taxCents > 0) {
      runningTaxCents += taxCents;
      lines.push({
        code: rule.code,
        name: rule.name,
        ratePercent: Number((rateBps / 100).toFixed(2)),
        amountCents: taxCents,
      });
    }
  }

  return { lines, totalTaxCents: runningTaxCents };
}

/**
 * Mirrors apps/api/src/modules/billing/tax-engine.ts semantics for the
 * 2 nights at 3,000 ETB preview (each night posted as one ROOM_RATE charge).
 */
export function calculateTwoNightRoomTaxPreview(
  rules: TaxRuleItem[],
  taxInclusivePricing: boolean,
  nightlyRate = 3000,
  nights = 2
): TwoNightPreviewResult {
  const enteredCents = toCents(nightlyRate);
  const activeRoomRules = [...rules]
    .filter((r) => r.isActive && (r.appliesTo === 'ROOM_ONLY' || r.appliesTo === 'ALL_CHARGES'))
    .sort((a, b) => a.sortOrder - b.sortOrder || String(a.code).localeCompare(String(b.code)));

  if (activeRoomRules.length === 0) {
    return {
      nightlyInput: enteredCents / 100,
      nights,
      taxInclusivePricing,
      perNightNet: enteredCents / 100,
      perNightTax: 0,
      perNightGross: enteredCents / 100,
      twoNightNet: (enteredCents * nights) / 100,
      twoNightTax: 0,
      twoNightGross: (enteredCents * nights) / 100,
      lines: [],
    };
  }

  let perNightNetCents = enteredCents;
  let perNightTaxCents = 0;
  let perNightGrossCents = enteredCents;
  let perNightLines: Array<{
    code: string;
    name: string;
    ratePercent: number;
    amountCents: number;
  }> = [];

  if (!taxInclusivePricing) {
    const forward = computeForwardTaxesCents(enteredCents, activeRoomRules);
    perNightLines = forward.lines;
    perNightTaxCents = forward.totalTaxCents;
    perNightGrossCents = enteredCents + perNightTaxCents;
  } else {
    // Solve multiplier in double-scaled precision (10^8) then search +-3 cents
    let taxRatio = 0;
    for (const rule of activeRoomRules) {
      const rate = Number(rule.rate || 0);
      if (rate <= 0) continue;
      taxRatio += rule.baseIncludesPriorTaxes ? (1 + taxRatio) * rate : rate;
    }

    const initialNetCents = Math.round(enteredCents / (1 + taxRatio));
    const centOffsets = [0, -1, 1, -2, 2, -3, 3];
    let matched = false;

    for (const offset of centOffsets) {
      const candidateNetCents = initialNetCents + offset;
      if (candidateNetCents <= 0) continue;
      const forward = computeForwardTaxesCents(candidateNetCents, activeRoomRules);
      if (candidateNetCents + forward.totalTaxCents === enteredCents) {
        perNightNetCents = candidateNetCents;
        perNightLines = forward.lines;
        perNightTaxCents = forward.totalTaxCents;
        perNightGrossCents = enteredCents;
        matched = true;
        break;
      }
    }

    if (!matched) {
      const fallback = computeForwardTaxesCents(initialNetCents, activeRoomRules);
      perNightNetCents = enteredCents - fallback.totalTaxCents;
      perNightLines = fallback.lines;
      perNightTaxCents = fallback.totalTaxCents;
      perNightGrossCents = perNightNetCents + perNightTaxCents;
    }
  }

  return {
    nightlyInput: enteredCents / 100,
    nights,
    taxInclusivePricing,
    perNightNet: perNightNetCents / 100,
    perNightTax: perNightTaxCents / 100,
    perNightGross: perNightGrossCents / 100,
    twoNightNet: (perNightNetCents * nights) / 100,
    twoNightTax: (perNightTaxCents * nights) / 100,
    twoNightGross: (perNightGrossCents * nights) / 100,
    lines: perNightLines.map((l) => ({
      code: l.code,
      name: l.name,
      ratePercent: l.ratePercent,
      perNightAmount: l.amountCents / 100,
      twoNightsAmount: (l.amountCents * nights) / 100,
    })),
  };
}
