import { describe, it, expect } from 'vitest';
import { Decimal } from '@ehms/utils';
import { calculateTaxes, TaxRuleSpec } from './tax-engine';

const DEFAULT_ADDIS_RULES: TaxRuleSpec[] = [
  {
    code: 'LODGING_TAX',
    name: 'Lodging Tax',
    rate: '0.0500',
    appliesTo: 'ROOM_ONLY',
    baseIncludesPriorTaxes: false,
    sortOrder: 1,
    isActive: true,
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

describe('Tax Engine Unit Tests', () => {
  it('Exclusive: room 3,000.00 gives lodging 150.00, VAT 450.00, total 3,600.00', () => {
    const res = calculateTaxes({
      amount: 3000,
      chargeType: 'ROOM_RATE',
      taxable: true,
      businessDate: '2026-12-15',
      taxInclusivePricing: false,
      rules: DEFAULT_ADDIS_RULES,
    });

    expect(res.netAmount.toFixed(2)).toBe('3000.00');
    expect(res.taxLines).toHaveLength(2);
    expect(res.taxLines[0].code).toBe('LODGING_TAX');
    expect(res.taxLines[0].amount.toFixed(2)).toBe('150.00');
    expect(res.taxLines[0].description).toContain('Lodging Tax');
    expect(res.taxLines[0].description).toContain('5%');
    expect(res.taxLines[1].code).toBe('VAT');
    expect(res.taxLines[1].amount.toFixed(2)).toBe('450.00');
    expect(res.taxLines[1].description).toContain('VAT');
    expect(res.taxLines[1].description).toContain('15%');
    expect(res.totalTax.toFixed(2)).toBe('600.00');
    expect(res.grossAmount.toFixed(2)).toBe('3600.00');
  });

  it('Inclusive: gross 3,000.00 gives net 2,500.00, lodging 125.00, VAT 375.00', () => {
    const res = calculateTaxes({
      amount: 3000,
      chargeType: 'ROOM_RATE',
      taxable: true,
      businessDate: '2026-12-15',
      taxInclusivePricing: true,
      rules: DEFAULT_ADDIS_RULES,
    });

    expect(res.netAmount.toFixed(2)).toBe('2500.00');
    expect(res.taxLines).toHaveLength(2);
    expect(res.taxLines[0].code).toBe('LODGING_TAX');
    expect(res.taxLines[0].amount.toFixed(2)).toBe('125.00');
    expect(res.taxLines[1].code).toBe('VAT');
    expect(res.taxLines[1].amount.toFixed(2)).toBe('375.00');
    expect(res.totalTax.toFixed(2)).toBe('500.00');
    expect(res.grossAmount.toFixed(2)).toBe('3000.00');
    expect(res.netAmount.plus(res.totalTax).toFixed(2)).toBe('3000.00');
  });

  it('Service 100.00 gives VAT 15.00 and no lodging tax', () => {
    const res = calculateTaxes({
      amount: 100,
      chargeType: 'LAUNDRY',
      taxable: true,
      businessDate: '2026-12-15',
      taxInclusivePricing: false,
      rules: DEFAULT_ADDIS_RULES,
    });

    expect(res.netAmount.toFixed(2)).toBe('100.00');
    expect(res.taxLines).toHaveLength(1);
    expect(res.taxLines[0].code).toBe('VAT');
    expect(res.taxLines[0].amount.toFixed(2)).toBe('15.00');
    expect(res.totalTax.toFixed(2)).toBe('15.00');
    expect(res.grossAmount.toFixed(2)).toBe('115.00');

    // Non-taxable service yields zero tax
    const nonTax = calculateTaxes({
      amount: 100,
      chargeType: 'MISC',
      taxable: false,
      businessDate: '2026-12-15',
      taxInclusivePricing: false,
      rules: DEFAULT_ADDIS_RULES,
    });
    expect(nonTax.taxLines).toHaveLength(0);
    expect(nonTax.totalTax.toFixed(2)).toBe('0.00');
  });

  it('Rounding: 3 nights at 1,333.33 give per-night lodging 66.67 (200.01) and VAT 200.00 (600.00)', () => {
    let lodgingSum = new Decimal(0);
    let vatSum = new Decimal(0);

    for (const date of ['2026-12-15', '2026-12-16', '2026-12-17']) {
      const res = calculateTaxes({
        amount: '1333.33',
        chargeType: 'ROOM_RATE',
        taxable: true,
        businessDate: date,
        taxInclusivePricing: false,
        rules: DEFAULT_ADDIS_RULES,
      });

      expect(res.taxLines[0].amount.toFixed(2)).toBe('66.67');
      expect(res.taxLines[1].amount.toFixed(2)).toBe('200.00');
      lodgingSum = lodgingSum.plus(res.taxLines[0].amount);
      vatSum = vatSum.plus(res.taxLines[1].amount);
    }

    expect(lodgingSum.toFixed(2)).toBe('200.01');
    expect(vatSum.toFixed(2)).toBe('600.00');
  });

  it('Respects inactive flags, effectiveFrom/effectiveTo date ranges, and baseIncludesPriorTaxes chaining', () => {
    const rules: TaxRuleSpec[] = [
      {
        code: 'SERVICE_CHARGE',
        name: 'Service Charge',
        rate: '0.1000',
        appliesTo: 'ALL_CHARGES',
        baseIncludesPriorTaxes: false,
        sortOrder: 1,
        isActive: true,
        effectiveFrom: '2026-12-10',
        effectiveTo: '2026-12-20',
      },
      {
        code: 'VAT',
        name: 'VAT',
        rate: '0.1500',
        appliesTo: 'ALL_CHARGES',
        baseIncludesPriorTaxes: true, // compounds on net + Service Charge
        sortOrder: 2,
        isActive: true,
        effectiveFrom: '2026-01-01',
        effectiveTo: null,
      },
      {
        code: 'TOURISM_LEVY',
        name: 'Inactive Levy',
        rate: '0.0200',
        appliesTo: 'ROOM_ONLY',
        baseIncludesPriorTaxes: false,
        sortOrder: 3,
        isActive: false,
      },
    ];

    // Before Service Charge effectiveFrom -> only VAT applies (15% of 1000 = 150.00)
    const beforeRange = calculateTaxes({
      amount: 1000,
      chargeType: 'ROOM_RATE',
      taxable: true,
      businessDate: '2026-12-09',
      taxInclusivePricing: false,
      rules,
    });
    expect(beforeRange.taxLines).toHaveLength(1);
    expect(beforeRange.taxLines[0].code).toBe('VAT');
    expect(beforeRange.taxLines[0].amount.toFixed(2)).toBe('150.00');

    // Inside range (exclusive): SC = 100.00, VAT on (1000 + 100) = 165.00, total = 1265.00
    const insideExclusive = calculateTaxes({
      amount: 1000,
      chargeType: 'ROOM_RATE',
      taxable: true,
      businessDate: '2026-12-15',
      taxInclusivePricing: false,
      rules,
    });
    expect(insideExclusive.taxLines.map((l) => `${l.code}:${l.amount.toFixed(2)}`)).toEqual([
      'SERVICE_CHARGE:100.00',
      'VAT:165.00',
    ]);
    expect(insideExclusive.grossAmount.toFixed(2)).toBe('1265.00');

    // Inside range (inclusive): gross 1265.00 -> net 1000.00, SC 100.00, VAT 165.00
    const insideInclusive = calculateTaxes({
      amount: 1265,
      chargeType: 'ROOM_RATE',
      taxable: true,
      businessDate: '2026-12-15',
      taxInclusivePricing: true,
      rules,
    });
    expect(insideInclusive.netAmount.toFixed(2)).toBe('1000.00');
    expect(insideInclusive.taxLines.map((l) => `${l.code}:${l.amount.toFixed(2)}`)).toEqual([
      'SERVICE_CHARGE:100.00',
      'VAT:165.00',
    ]);

    // After Service Charge effectiveTo -> only VAT applies again
    const afterRange = calculateTaxes({
      amount: 1000,
      chargeType: 'ROOM_RATE',
      taxable: true,
      businessDate: '2026-12-21',
      taxInclusivePricing: false,
      rules,
    });
    expect(afterRange.taxLines).toHaveLength(1);
    expect(afterRange.taxLines[0].code).toBe('VAT');
    expect(afterRange.taxLines[0].amount.toFixed(2)).toBe('150.00');
  });
});
