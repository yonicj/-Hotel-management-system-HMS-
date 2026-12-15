import { ChargeType, Prisma, PrismaClient } from '@prisma/client';
import { Decimal, formatDateOnly, roundMoney } from '@ehms/utils';
import { AUDIT_ACTIONS, recordAuditLog } from '../../shared/utils/audit';

export type TaxCodeType = 'LODGING_TAX' | 'VAT' | 'SERVICE_CHARGE' | 'TOURISM_LEVY';
export type TaxAppliesToType = 'ROOM_ONLY' | 'ALL_CHARGES';

export interface TaxRuleSpec {
  id?: string;
  code: TaxCodeType | string;
  name: string;
  rate: Decimal.Value;
  appliesTo: TaxAppliesToType | string;
  baseIncludesPriorTaxes: boolean;
  sortOrder: number;
  isActive: boolean;
  effectiveFrom?: Date | string | null;
  effectiveTo?: Date | string | null;
}

export interface CalculatedTaxLine {
  ruleId?: string;
  code: string;
  name: string;
  rate: Decimal;
  description: string;
  amount: Decimal;
}

export interface TaxCalculationResult {
  netAmount: Decimal;
  taxLines: CalculatedTaxLine[];
  totalTax: Decimal;
  grossAmount: Decimal;
}

function formatRatePercent(rateDecimal: Decimal): string {
  const pct = rateDecimal.times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  return pct.toNumber().toString();
}

function isRuleApplicableOnDate(
  rule: TaxRuleSpec,
  chargeType: string,
  businessDateStr: string
): boolean {
  if (!rule.isActive) return false;

  if (rule.effectiveFrom) {
    const fromStr = formatDateOnly(rule.effectiveFrom);
    if (businessDateStr < fromStr) return false;
  }
  if (rule.effectiveTo) {
    const toStr = formatDateOnly(rule.effectiveTo);
    if (businessDateStr > toStr) return false;
  }

  if (rule.appliesTo === 'ROOM_ONLY') {
    return chargeType === 'ROOM_RATE';
  }
  return rule.appliesTo === 'ALL_CHARGES';
}

function computeForwardTaxes(net: Decimal, rules: TaxRuleSpec[]): {
  lines: CalculatedTaxLine[];
  totalTax: Decimal;
} {
  let runningTax = new Decimal(0);
  const lines: CalculatedTaxLine[] = [];

  for (const rule of rules) {
    const rate = new Decimal(rule.rate.toString());
    if (rate.lessThanOrEqualTo(0)) continue;

    const taxBase = rule.baseIncludesPriorTaxes ? net.plus(runningTax) : net;
    const taxAmount = taxBase.times(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    if (taxAmount.greaterThan(0)) {
      runningTax = runningTax.plus(taxAmount);
      lines.push({
        ruleId: rule.id,
        code: rule.code,
        name: rule.name,
        rate,
        description: `${rule.name} (${formatRatePercent(rate)}%)`,
        amount: taxAmount,
      });
    }
  }

  return { lines, totalTax: runningTax };
}

/**
 * Compute per-line taxes (half-up to 2dp per tax line and per charge) for a charge.
 * Supports both tax-exclusive and tax-inclusive pricing using Decimal rule-chain arithmetic.
 */
export function calculateTaxes(params: {
  amount: Decimal.Value;
  chargeType: ChargeType | string;
  taxable: boolean;
  businessDate: string | Date;
  taxInclusivePricing: boolean;
  rules: TaxRuleSpec[];
}): TaxCalculationResult {
  const entered = new Decimal(params.amount.toString()).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

  if (!params.taxable || params.chargeType === 'TAX' || entered.lessThanOrEqualTo(0)) {
    return {
      netAmount: entered,
      taxLines: [],
      totalTax: new Decimal(0),
      grossAmount: entered,
    };
  }

  const businessDateStr = formatDateOnly(params.businessDate);
  const applicableRules = [...params.rules]
    .filter((r) => isRuleApplicableOnDate(r, params.chargeType, businessDateStr))
    .sort((a, b) => a.sortOrder - b.sortOrder || String(a.code).localeCompare(String(b.code)));

  if (applicableRules.length === 0) {
    return {
      netAmount: entered,
      taxLines: [],
      totalTax: new Decimal(0),
      grossAmount: entered,
    };
  }

  if (!params.taxInclusivePricing) {
    const forward = computeForwardTaxes(entered, applicableRules);
    return {
      netAmount: entered,
      taxLines: forward.lines,
      totalTax: forward.totalTax,
      grossAmount: entered.plus(forward.totalTax),
    };
  }

  // Tax-inclusive pricing: solve for net from the rule chain multiplier so net + taxes === gross
  let taxRatio = new Decimal(0);
  for (const rule of applicableRules) {
    const rate = new Decimal(rule.rate.toString());
    if (rate.lessThanOrEqualTo(0)) continue;
    const contribution = rule.baseIncludesPriorTaxes
      ? new Decimal(1).plus(taxRatio).times(rate)
      : rate;
    taxRatio = taxRatio.plus(contribution);
  }

  const divisor = new Decimal(1).plus(taxRatio);
  const initialNet = entered.div(divisor).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

  const centOffsets = [0, -0.01, 0.01, -0.02, 0.02, -0.03, 0.03];
  for (const offset of centOffsets) {
    const candidateNet = initialNet.plus(offset).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    if (candidateNet.lessThanOrEqualTo(0)) continue;

    const forward = computeForwardTaxes(candidateNet, applicableRules);
    if (candidateNet.plus(forward.totalTax).equals(entered)) {
      return {
        netAmount: candidateNet,
        taxLines: forward.lines,
        totalTax: forward.totalTax,
        grossAmount: entered,
      };
    }
  }

  // Fallback for irreducible 1-cent rounding jumps on non-divisible gross pennies:
  // preserve gross === net + sum(taxLines) exact to 2 decimals.
  const fallback = computeForwardTaxes(initialNet, applicableRules);
  const adjustedNet = entered
    .minus(fallback.totalTax)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

  return {
    netAmount: adjustedNet,
    taxLines: fallback.lines,
    totalTax: fallback.totalTax,
    grossAmount: adjustedNet.plus(fallback.totalTax),
  };
}

export function isAddisAbabaCity(city?: string | null): boolean {
  return (city ?? '').trim().toLowerCase() === 'addis ababa';
}

/**
 * Seed the four canonical Ethiopian tax rules for a hotel.
 * LODGING_TAX is active ONLY when hotel.city is Addis Ababa; VAT is active at 15%.
 * SERVICE_CHARGE and TOURISM_LEVY are seeded inactive at 0%.
 */
export async function seedDefaultTaxRules(
  client: PrismaClient | Prisma.TransactionClient,
  hotel: { id: string; city?: string | null }
) {
  const isAddis = isAddisAbabaCity(hotel.city);

  const defaults: Array<{
    code: TaxCodeType;
    name: string;
    rate: string;
    appliesTo: TaxAppliesToType;
    baseIncludesPriorTaxes: boolean;
    sortOrder: number;
    isActive: boolean;
  }> = [
    {
      code: 'LODGING_TAX',
      name: 'Lodging Tax',
      rate: '0.0500',
      appliesTo: 'ROOM_ONLY',
      baseIncludesPriorTaxes: false,
      sortOrder: 1,
      isActive: isAddis,
    },
    {
      code: 'VAT',
      name: 'VAT',
      rate: '0.1500',
      appliesTo: 'ALL_CHARGES',
      baseIncludesPriorTaxes: false,
      sortOrder: 2,
      isActive: true,
    },
    {
      code: 'SERVICE_CHARGE',
      name: 'Service Charge',
      rate: '0.0000',
      appliesTo: 'ALL_CHARGES',
      baseIncludesPriorTaxes: false,
      sortOrder: 3,
      isActive: false,
    },
    {
      code: 'TOURISM_LEVY',
      name: 'Tourism Levy',
      rate: '0.0000',
      appliesTo: 'ROOM_ONLY',
      baseIncludesPriorTaxes: false,
      sortOrder: 4,
      isActive: false,
    },
  ];

  const createdOrExisting = [];
  for (const rule of defaults) {
    const existing = await client.taxRule.findFirst({
      where: { hotelId: hotel.id, code: rule.code },
    });
    if (existing) {
      createdOrExisting.push(existing);
    } else {
      const created = await client.taxRule.create({
        data: {
          hotelId: hotel.id,
          code: rule.code,
          name: rule.name,
          rate: rule.rate,
          appliesTo: rule.appliesTo,
          baseIncludesPriorTaxes: rule.baseIncludesPriorTaxes,
          sortOrder: rule.sortOrder,
          isActive: rule.isActive,
        },
      });
      createdOrExisting.push(created);
    }
  }

  return createdOrExisting;
}

/**
 * Post a FolioCharge and all applicable child TAX FolioCharge rows atomically inside tx.
 */
export async function postChargeWithTaxesInTx(
  tx: Prisma.TransactionClient,
  params: {
    folioId: string;
    hotelId: string;
    chargeType: ChargeType;
    description: string;
    quantity: number;
    unitPrice: Decimal.Value;
    businessDate: Date;
    postedBy: string;
    taxable?: boolean;
    postingKey?: string | null;
    reversesChargeId?: string | null;
    parentChargeId?: string | null;
    skipAudit?: boolean;
    auditChangesExtra?: Record<string, any>;
  }
) {
  const effectiveTaxable =
    params.chargeType === 'TAX' || Boolean(params.reversesChargeId)
      ? false
      : params.taxable ?? true;

  const hotel = await tx.hotel.findUnique({
    where: { id: params.hotelId },
    select: { taxInclusivePricing: true },
  });
  const taxInclusivePricing = hotel?.taxInclusivePricing ?? false;

  const rules = effectiveTaxable
    ? await tx.taxRule.findMany({
        where: { hotelId: params.hotelId, isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
      })
    : [];

  const enteredUnitPrice = new Decimal(params.unitPrice.toString());
  const enteredTotal = enteredUnitPrice
    .times(params.quantity)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

  const calculation = calculateTaxes({
    amount: enteredTotal,
    chargeType: params.chargeType,
    taxable: effectiveTaxable,
    businessDate: params.businessDate,
    taxInclusivePricing,
    rules,
  });

  const parentAmount = roundMoney(calculation.netAmount);
  const parentUnitPrice =
    !taxInclusivePricing || calculation.totalTax.isZero()
      ? roundMoney(enteredUnitPrice)
      : params.quantity === 1
      ? parentAmount
      : roundMoney(calculation.netAmount.div(params.quantity));

  const parentCharge = await tx.folioCharge.create({
    data: {
      folioId: params.folioId,
      chargeType: params.chargeType,
      description: params.description,
      quantity: params.quantity,
      unitPrice: parentUnitPrice,
      amount: parentAmount,
      businessDate: params.businessDate,
      taxable: effectiveTaxable,
      ...(params.reversesChargeId ? { reversesChargeId: params.reversesChargeId } : {}),
      ...(params.parentChargeId ? { parentChargeId: params.parentChargeId } : {}),
      ...(params.postingKey !== undefined ? { postingKey: params.postingKey } : {}),
      postedBy: params.postedBy,
    },
  });

  const taxCharges = [];
  for (const taxLine of calculation.taxLines) {
    const taxAmount = roundMoney(taxLine.amount);
    const childCharge = await tx.folioCharge.create({
      data: {
        folioId: params.folioId,
        chargeType: 'TAX',
        taxCode: taxLine.code as any,
        description: taxLine.description,
        quantity: 1,
        unitPrice: taxAmount,
        amount: taxAmount,
        businessDate: params.businessDate,
        taxable: false,
        parentChargeId: parentCharge.id,
        postingKey: null,
        postedBy: params.postedBy,
      },
    });
    taxCharges.push(childCharge);
  }

  if (!params.skipAudit) {
    await recordAuditLog({
      hotelId: params.hotelId,
      userId: params.postedBy,
      action: AUDIT_ACTIONS.FOLIO_CHARGE_POSTED,
      entityType: 'FolioCharge',
      entityId: parentCharge.id,
      changes: {
        folioId: params.folioId,
        chargeType: params.chargeType,
        description: params.description,
        quantity: params.quantity,
        unitPrice: parentUnitPrice.toString(),
        amount: parentAmount.toString(),
        taxable: effectiveTaxable,
        businessDate: formatDateOnly(params.businessDate),
        ...(params.postingKey ? { postingKey: params.postingKey } : {}),
        ...(taxCharges.length > 0
          ? {
              taxLines: taxCharges.map((tc) => ({
                id: tc.id,
                description: tc.description,
                amount: tc.amount.toString(),
              })),
            }
          : {}),
        ...(params.auditChangesExtra ?? {}),
      },
      tx,
    });
  }

  return {
    charge: parentCharge,
    taxCharges,
    calculation,
  };
}
