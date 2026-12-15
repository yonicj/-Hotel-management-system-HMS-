import { ErrorCode } from '@ehms/types';
import { Decimal } from '@ehms/utils';
import { prisma } from '../../config/database';
import { AppError } from '../../shared/utils/app-error';
import { AUDIT_ACTIONS, recordAuditLog } from '../../shared/utils/audit';
import { seedDefaultTaxRules } from '../billing/tax-engine';
import { UpdateTaxRuleInput } from './tax-rules.schema';

function serializeTaxRule(rule: any) {
  return {
    ...rule,
    rate: Number(rule.rate.toString()),
  };
}

export async function listTaxRules(hotelId: string) {
  let rules = await prisma.taxRule.findMany({
    where: { hotelId },
    orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
  });

  if (rules.length === 0) {
    const hotel = await prisma.hotel.findUnique({
      where: { id: hotelId },
      select: { id: true, city: true },
    });
    if (!hotel) {
      throw new AppError('Hotel not found', 404, ErrorCode.NOT_FOUND);
    }
    rules = await seedDefaultTaxRules(prisma, hotel);
  }

  return rules.map(serializeTaxRule);
}

export async function updateTaxRule(
  id: string,
  hotelId: string,
  input: UpdateTaxRuleInput,
  userId: string
) {
  const existing = await prisma.taxRule.findFirst({
    where: { id, hotelId },
  });
  if (!existing) {
    throw new AppError('Tax rule not found', 404, ErrorCode.NOT_FOUND);
  }

  const nextEffectiveFrom =
    input.effectiveFrom !== undefined
      ? input.effectiveFrom
        ? new Date(`${input.effectiveFrom}T00:00:00.000Z`)
        : null
      : existing.effectiveFrom;
  const nextEffectiveTo =
    input.effectiveTo !== undefined
      ? input.effectiveTo
        ? new Date(`${input.effectiveTo}T00:00:00.000Z`)
        : null
      : existing.effectiveTo;

  if (nextEffectiveFrom && nextEffectiveTo && nextEffectiveTo < nextEffectiveFrom) {
    throw new AppError(
      'effectiveTo date cannot be earlier than effectiveFrom date',
      400,
      ErrorCode.VALIDATION_ERROR
    );
  }

  return prisma.$transaction(async (tx) => {
    const updated = await tx.taxRule.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.rate !== undefined
          ? { rate: new Decimal(input.rate).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4) }
          : {}),
        ...(input.appliesTo !== undefined ? { appliesTo: input.appliesTo } : {}),
        ...(input.baseIncludesPriorTaxes !== undefined
          ? { baseIncludesPriorTaxes: input.baseIncludesPriorTaxes }
          : {}),
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        ...(input.effectiveFrom !== undefined ? { effectiveFrom: nextEffectiveFrom } : {}),
        ...(input.effectiveTo !== undefined ? { effectiveTo: nextEffectiveTo } : {}),
      },
    });

    await recordAuditLog({
      hotelId,
      userId,
      action: AUDIT_ACTIONS.TAX_RULE_UPDATED,
      entityType: 'TaxRule',
      entityId: id,
      changes: {
        code: existing.code,
        before: {
          name: existing.name,
          rate: existing.rate.toString(),
          appliesTo: existing.appliesTo,
          baseIncludesPriorTaxes: existing.baseIncludesPriorTaxes,
          sortOrder: existing.sortOrder,
          isActive: existing.isActive,
          effectiveFrom: existing.effectiveFrom,
          effectiveTo: existing.effectiveTo,
        },
        after: input,
      },
      tx,
    });

    return serializeTaxRule(updated);
  });
}
