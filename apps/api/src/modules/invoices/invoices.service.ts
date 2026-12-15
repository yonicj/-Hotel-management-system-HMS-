import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { ErrorCode } from '@ehms/types';
import { addCalendarDays, Decimal, roundMoney, todayInHotelTz } from '@ehms/utils';
import { prisma } from '../../config/database';
import { AppError } from '../../shared/utils/app-error';
import { AUDIT_ACTIONS, recordAuditLog } from '../../shared/utils/audit';
import { defaultFiscalProvider, FiscalProvider } from './fiscal-provider';
import {
  CreateCreditNoteInput,
  IssueInvoiceInput,
  ListInvoicesQuery,
  RecordFiscalInput,
} from './invoices.schema';

type InvoiceSeries = 'INV' | 'CN';

function startOfHotelDayUtc(dateStr: string, timeZone: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  const utcGuess = new Date(Date.UTC(y, m - 1, d, 0, 0, 0));
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(utcGuess);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const tzAsUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour') % 24,
    get('minute'),
    get('second')
  );
  const offsetMs = tzAsUtc - utcGuess.getTime();
  return new Date(utcGuess.getTime() - offsetMs);
}

function inferTaxCodeFromDescription(description: string): string {
  const lower = description.toLowerCase();
  if (lower.includes('lodging')) return 'LODGING_TAX';
  if (lower.includes('vat')) return 'VAT';
  if (lower.includes('service')) return 'SERVICE_CHARGE';
  if (lower.includes('tourism')) return 'TOURISM_LEVY';
  return 'TAX';
}

function accumulateLineTaxes(
  lines: Array<{
    netAmount: Decimal.Value;
    taxCode: string | null;
    taxAmount: Decimal.Value;
  }>
) {
  let subtotal = new Decimal(0);
  let lodgingTaxAmount = new Decimal(0);
  let vatAmount = new Decimal(0);
  let otherTaxAmount = new Decimal(0);

  for (const line of lines) {
    subtotal = subtotal.plus(new Decimal(line.netAmount.toString()));
    const taxAmt = new Decimal(line.taxAmount.toString());
    if (line.taxCode === 'LODGING_TAX') {
      lodgingTaxAmount = lodgingTaxAmount.plus(taxAmt);
    } else if (line.taxCode === 'VAT') {
      vatAmount = vatAmount.plus(taxAmt);
    } else if (!taxAmt.isZero()) {
      otherTaxAmount = otherTaxAmount.plus(taxAmt);
    }
  }

  const totalAmount = subtotal.plus(lodgingTaxAmount).plus(vatAmount).plus(otherTaxAmount);

  return {
    subtotal: roundMoney(subtotal),
    lodgingTaxAmount: roundMoney(lodgingTaxAmount),
    vatAmount: roundMoney(vatAmount),
    otherTaxAmount: roundMoney(otherTaxAmount),
    totalAmount: roundMoney(totalAmount),
  };
}

/**
 * Allocate a gap-free sequential invoice number inside the issuing transaction
 * using SELECT ... FOR UPDATE on invoice_counters(hotel_id, series, year).
 */
export async function allocateInvoiceNumber(
  tx: Prisma.TransactionClient,
  hotelId: string,
  series: InvoiceSeries,
  timezone: string
): Promise<string> {
  const year = Number(todayInHotelTz(timezone).slice(0, 4));

  await tx.$executeRawUnsafe(
    `INSERT INTO "invoice_counters" ("id", "hotel_id", "series", "year", "last_number")
     VALUES ($1, $2, $3, $4, 0)
     ON CONFLICT ("hotel_id", "series", "year") DO NOTHING`,
    crypto.randomUUID(),
    hotelId,
    series,
    year
  );

  const lockedRows = await tx.$queryRawUnsafe<Array<{ id: string; last_number: number }>>(
    `SELECT "id", "last_number"
     FROM "invoice_counters"
     WHERE "hotel_id" = $1 AND "series" = $2 AND "year" = $3
     FOR UPDATE`,
    hotelId,
    series,
    year
  );

  if (!lockedRows.length) {
    throw new AppError('Failed to lock invoice counter row', 500, ErrorCode.INTERNAL_ERROR);
  }

  const nextNumber = lockedRows[0].last_number + 1;

  await tx.$executeRawUnsafe(
    `UPDATE "invoice_counters" SET "last_number" = $1 WHERE "id" = $2`,
    nextNumber,
    lockedRows[0].id
  );

  return `${series}-${year}-${String(nextNumber).padStart(6, '0')}`;
}

const printReadyInvoiceInclude: Prisma.InvoiceInclude = {
  lines: {
    orderBy: [{ businessDate: 'asc' }, { id: 'asc' }],
  },
  hotel: {
    select: {
      id: true,
      name: true,
      address: true,
      city: true,
      country: true,
      phone: true,
      email: true,
      currency: true,
      timezone: true,
    },
  },
  guest: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      phone: true,
      nationality: true,
      idType: true,
      idNumber: true,
    },
  },
  reservation: {
    select: {
      id: true,
      confirmationNumber: true,
      checkInDate: true,
      checkOutDate: true,
      status: true,
      room: {
        select: {
          id: true,
          roomNumber: true,
          roomType: { select: { id: true, name: true } },
        },
      },
    },
  },
  folio: {
    select: {
      id: true,
      folioNumber: true,
      status: true,
      payments: true,
      refunds: true,
    },
  },
  issuedByUser: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
    },
  },
  relatedInvoice: {
    select: {
      id: true,
      invoiceNumber: true,
      type: true,
      totalAmount: true,
    },
  },
  creditNotes: {
    select: {
      id: true,
      invoiceNumber: true,
      type: true,
      totalAmount: true,
      reason: true,
      issuedAt: true,
    },
  },
};

export async function issueInvoiceForFolio(
  folioId: string,
  hotelId: string,
  input: IssueInvoiceInput,
  userId: string,
  fiscalProvider: FiscalProvider = defaultFiscalProvider
) {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      `SELECT pg_advisory_xact_lock(hashtext($1))`,
      `folio-invoice:${folioId}`
    );

    const folio = await tx.folio.findFirst({
      where: { id: folioId, reservation: { hotelId } },
      include: {
        charges: {
          include: { reversedBy: { select: { id: true } } },
          orderBy: [{ businessDate: 'asc' }, { postedAt: 'asc' }],
        },
        reservation: {
          include: {
            hotel: { select: { id: true, timezone: true, currency: true } },
            reservationGuests: {
              include: { guest: true },
              orderBy: { isPrimary: 'desc' },
            },
          },
        },
        invoices: {
          where: { type: 'INVOICE' },
          include: {
            creditNotes: { select: { id: true, totalAmount: true } },
          },
        },
      },
    });

    if (!folio) {
      throw new AppError('Folio not found', 404, ErrorCode.NOT_FOUND);
    }

    // One active INVOICE per folio: must be fully credited before re-issuing
    for (const existingInv of folio.invoices) {
      const creditSum = existingInv.creditNotes.reduce(
        (s, cn) => s.plus(new Decimal(cn.totalAmount.toString())),
        new Decimal(0)
      );
      const remaining = new Decimal(existingInv.totalAmount.toString()).plus(creditSum);
      if (existingInv.creditNotes.length === 0 || remaining.greaterThan(0)) {
        throw new AppError(
          `An active invoice (${existingInv.invoiceNumber}) already exists for this folio. Issue a credit note before issuing a new invoice.`,
          409,
          ErrorCode.CONFLICT
        );
      }
    }

    // Omit both reversed charges and their compensating reversal rows
    const billableCharges = folio.charges.filter(
      (c) => !c.reversesChargeId && !c.reversedBy
    );
    if (billableCharges.length === 0) {
      throw new AppError(
        'Cannot issue an invoice for a folio with no billable non-reversed charges',
        409,
        ErrorCode.CONFLICT
      );
    }

    const primaryGuest = folio.reservation.reservationGuests[0]?.guest;
    if (!primaryGuest) {
      throw new AppError('Reservation has no guest linked', 400, ErrorCode.VALIDATION_ERROR);
    }

    const buyerName =
      input.buyerName?.trim() ||
      `${primaryGuest.firstName} ${primaryGuest.lastName}`.trim();
    const buyerTin = input.buyerTin?.trim() || null;

    let fiscalReceiptNumber: string | null = null;
    let fiscalMachineId: string | null = null;
    let eInvoiceIrn: string | null = null;

    if (input.fiscalReceiptNumber || input.fiscalMachineId || input.eInvoiceIrn) {
      const fiscalResult = await fiscalProvider.recordFiscalReceipt({
        invoiceId: folio.id,
        fiscalReceiptNumber: input.fiscalReceiptNumber,
        fiscalMachineId: input.fiscalMachineId,
        eInvoiceIrn: input.eInvoiceIrn,
      });
      fiscalReceiptNumber = fiscalResult.fiscalReceiptNumber;
      fiscalMachineId = fiscalResult.fiscalMachineId;
      eInvoiceIrn = fiscalResult.eInvoiceIrn;
    }

    const preparedLines = billableCharges.map((c) => {
      const isTax = c.chargeType === 'TAX';
      const resolvedTaxCode = isTax
        ? c.taxCode ?? inferTaxCodeFromDescription(c.description)
        : null;

      return {
        sourceChargeId: c.id,
        description: c.description,
        quantity: c.quantity,
        unitPrice: roundMoney(new Decimal(c.unitPrice.toString())),
        netAmount: isTax ? 0 : roundMoney(new Decimal(c.amount.toString())),
        taxCode: resolvedTaxCode,
        taxAmount: isTax ? roundMoney(new Decimal(c.amount.toString())) : 0,
        businessDate: c.businessDate,
      };
    });

    const totals = accumulateLineTaxes(preparedLines);
    const hotelTimezone = folio.reservation.hotel?.timezone || 'Africa/Addis_Ababa';
    const currency = folio.reservation.hotel?.currency || 'ETB';
    const invoiceNumber = await allocateInvoiceNumber(tx, hotelId, 'INV', hotelTimezone);

    const created = await tx.invoice.create({
      data: {
        hotelId,
        folioId: folio.id,
        reservationId: folio.reservationId,
        guestId: primaryGuest.id,
        invoiceNumber,
        type: 'INVOICE',
        currency,
        subtotal: totals.subtotal,
        lodgingTaxAmount: totals.lodgingTaxAmount,
        vatAmount: totals.vatAmount,
        otherTaxAmount: totals.otherTaxAmount,
        totalAmount: totals.totalAmount,
        buyerName,
        buyerTin,
        fiscalReceiptNumber,
        fiscalMachineId,
        eInvoiceIrn,
        issuedBy: userId,
        lines: {
          create: preparedLines,
        },
      },
      include: printReadyInvoiceInclude,
    });

    await recordAuditLog({
      hotelId,
      userId,
      action: AUDIT_ACTIONS.INVOICE_ISSUED,
      entityType: 'Invoice',
      entityId: created.id,
      changes: {
        invoiceNumber,
        folioId: folio.id,
        reservationId: folio.reservationId,
        type: 'INVOICE',
        subtotal: totals.subtotal,
        lodgingTaxAmount: totals.lodgingTaxAmount,
        vatAmount: totals.vatAmount,
        otherTaxAmount: totals.otherTaxAmount,
        totalAmount: totals.totalAmount,
        lineCount: preparedLines.length,
        ...(fiscalReceiptNumber || fiscalMachineId || eInvoiceIrn
          ? { fiscalReceiptNumber, fiscalMachineId, eInvoiceIrn }
          : {}),
      },
      tx,
    });

    return created;
  });
}

export async function issueCreditNote(
  invoiceId: string,
  hotelId: string,
  input: CreateCreditNoteInput,
  userId: string
) {
  const reason = input.reason.trim();
  if (!reason) {
    throw new AppError('Credit note reason is required', 400, ErrorCode.VALIDATION_ERROR);
  }

  return prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      `SELECT pg_advisory_xact_lock(hashtext($1))`,
      `credit-note:${invoiceId}`
    );

    const original = await tx.invoice.findFirst({
      where: { id: invoiceId, hotelId },
      include: {
        hotel: { select: { timezone: true } },
        lines: { orderBy: [{ businessDate: 'asc' }, { id: 'asc' }] },
        creditNotes: {
          include: { lines: { select: { creditedLineId: true } } },
        },
      },
    });

    if (!original) {
      throw new AppError('Invoice not found', 404, ErrorCode.NOT_FOUND);
    }
    if (original.type !== 'INVOICE') {
      throw new AppError(
        'Credit notes can only be issued against an INVOICE',
        409,
        ErrorCode.CONFLICT
      );
    }

    const alreadyCreditedLineIds = new Set(
      original.creditNotes.flatMap((cn) =>
        cn.lines.map((l) => l.creditedLineId).filter((id): id is string => Boolean(id))
      )
    );

    let selectedLines: typeof original.lines;
    if (input.lineIds && input.lineIds.length > 0) {
      const uniqueIds = Array.from(new Set(input.lineIds));
      const lineMap = new Map(original.lines.map((l) => [l.id, l]));
      selectedLines = [];
      for (const lid of uniqueIds) {
        const line = lineMap.get(lid);
        if (!line) {
          throw new AppError(
            `Invoice line ${lid} does not belong to invoice ${original.invoiceNumber}`,
            400,
            ErrorCode.VALIDATION_ERROR
          );
        }
        if (alreadyCreditedLineIds.has(lid)) {
          throw new AppError(
            `Invoice line ${lid} has already been credited`,
            409,
            ErrorCode.CONFLICT
          );
        }
        selectedLines.push(line);
      }
    } else {
      selectedLines = original.lines.filter((l) => !alreadyCreditedLineIds.has(l.id));
      if (selectedLines.length === 0) {
        throw new AppError(
          'Invoice has already been fully credited',
          409,
          ErrorCode.CONFLICT
        );
      }
    }

    const creditLines = selectedLines.map((line) => ({
      sourceChargeId: line.sourceChargeId,
      creditedLineId: line.id,
      description: `Credit Note: ${line.description}`,
      quantity: -Math.abs(line.quantity),
      unitPrice: roundMoney(new Decimal(line.unitPrice.toString())),
      netAmount: roundMoney(new Decimal(line.netAmount.toString()).negated()),
      taxCode: line.taxCode,
      taxAmount: roundMoney(new Decimal(line.taxAmount.toString()).negated()),
      businessDate: line.businessDate,
    }));

    const totals = accumulateLineTaxes(creditLines);
    const hotelTimezone = original.hotel?.timezone || 'Africa/Addis_Ababa';
    const creditNoteNumber = await allocateInvoiceNumber(tx, hotelId, 'CN', hotelTimezone);

    const creditNote = await tx.invoice.create({
      data: {
        hotelId,
        folioId: original.folioId,
        reservationId: original.reservationId,
        guestId: original.guestId,
        invoiceNumber: creditNoteNumber,
        type: 'CREDIT_NOTE',
        relatedInvoiceId: original.id,
        reason,
        currency: original.currency,
        subtotal: totals.subtotal,
        lodgingTaxAmount: totals.lodgingTaxAmount,
        vatAmount: totals.vatAmount,
        otherTaxAmount: totals.otherTaxAmount,
        totalAmount: totals.totalAmount,
        buyerName: original.buyerName,
        buyerTin: original.buyerTin,
        issuedBy: userId,
        lines: {
          create: creditLines,
        },
      },
      include: printReadyInvoiceInclude,
    });

    await recordAuditLog({
      hotelId,
      userId,
      action: AUDIT_ACTIONS.CREDIT_NOTE_ISSUED,
      entityType: 'Invoice',
      entityId: creditNote.id,
      changes: {
        invoiceNumber: creditNoteNumber,
        relatedInvoiceId: original.id,
        relatedInvoiceNumber: original.invoiceNumber,
        reason,
        subtotal: totals.subtotal,
        lodgingTaxAmount: totals.lodgingTaxAmount,
        vatAmount: totals.vatAmount,
        otherTaxAmount: totals.otherTaxAmount,
        totalAmount: totals.totalAmount,
        creditedLineIds: selectedLines.map((l) => l.id),
      },
      tx,
    });

    return creditNote;
  });
}

export async function recordFiscalDetails(
  invoiceId: string,
  hotelId: string,
  input: RecordFiscalInput,
  userId: string,
  fiscalProvider: FiscalProvider = defaultFiscalProvider
) {
  const providerResult = await fiscalProvider.recordFiscalReceipt({
    invoiceId,
    fiscalReceiptNumber: input.fiscalReceiptNumber,
    fiscalMachineId: input.fiscalMachineId,
    eInvoiceIrn: input.eInvoiceIrn,
  });

  return prisma.$transaction(async (tx) => {
    const existing = await tx.invoice.findFirst({
      where: { id: invoiceId, hotelId },
    });
    if (!existing) {
      throw new AppError('Invoice not found', 404, ErrorCode.NOT_FOUND);
    }

    const updateData: Prisma.InvoiceUpdateInput = {};
    const changedFields: Record<string, string | null> = {};

    if (providerResult.fiscalReceiptNumber) {
      if (existing.fiscalReceiptNumber !== null) {
        throw new AppError(
          'Fiscal field fiscalReceiptNumber has already been set and cannot be modified',
          409,
          ErrorCode.CONFLICT
        );
      }
      updateData.fiscalReceiptNumber = providerResult.fiscalReceiptNumber;
      changedFields.fiscalReceiptNumber = providerResult.fiscalReceiptNumber;
    }

    if (providerResult.fiscalMachineId) {
      if (existing.fiscalMachineId !== null) {
        throw new AppError(
          'Fiscal field fiscalMachineId has already been set and cannot be modified',
          409,
          ErrorCode.CONFLICT
        );
      }
      updateData.fiscalMachineId = providerResult.fiscalMachineId;
      changedFields.fiscalMachineId = providerResult.fiscalMachineId;
    }

    if (providerResult.eInvoiceIrn) {
      if (existing.eInvoiceIrn !== null) {
        throw new AppError(
          'Fiscal field eInvoiceIrn has already been set and cannot be modified',
          409,
          ErrorCode.CONFLICT
        );
      }
      updateData.eInvoiceIrn = providerResult.eInvoiceIrn;
      changedFields.eInvoiceIrn = providerResult.eInvoiceIrn;
    }

    const updated = await tx.invoice.update({
      where: { id: existing.id },
      data: updateData,
      include: printReadyInvoiceInclude,
    });

    await recordAuditLog({
      hotelId,
      userId,
      action: AUDIT_ACTIONS.INVOICE_FISCAL_RECORDED,
      entityType: 'Invoice',
      entityId: updated.id,
      changes: {
        invoiceNumber: updated.invoiceNumber,
        provider: providerResult.provider,
        before: {
          fiscalReceiptNumber: existing.fiscalReceiptNumber,
          fiscalMachineId: existing.fiscalMachineId,
          eInvoiceIrn: existing.eInvoiceIrn,
        },
        after: changedFields,
      },
      tx,
    });

    return updated;
  });
}

export async function listInvoices(hotelId: string, query: ListInvoicesQuery = {}) {
  const fromStr = query.from || query.startDate;
  const toStr = query.to || query.endDate;
  const numberFilter = query.number || query.invoiceNumber;

  let issuedAtFilter: Prisma.DateTimeFilter | undefined;
  if (fromStr || toStr) {
    const hotel = await prisma.hotel.findUnique({
      where: { id: hotelId },
      select: { timezone: true },
    });
    const tz = hotel?.timezone || 'Africa/Addis_Ababa';
    issuedAtFilter = {
      ...(fromStr ? { gte: startOfHotelDayUtc(fromStr, tz) } : {}),
      ...(toStr ? { lt: startOfHotelDayUtc(addCalendarDays(toStr, 1), tz) } : {}),
    };
  }

  return prisma.invoice.findMany({
    where: {
      hotelId,
      ...(query.type ? { type: query.type } : {}),
      ...(query.folioId ? { folioId: query.folioId } : {}),
      ...(query.reservationId ? { reservationId: query.reservationId } : {}),
      ...(query.guestId ? { guestId: query.guestId } : {}),
      ...(numberFilter
        ? { invoiceNumber: { contains: numberFilter, mode: 'insensitive' } }
        : {}),
      ...(issuedAtFilter ? { issuedAt: issuedAtFilter } : {}),
      ...(query.guest
        ? {
            OR: [
              { buyerName: { contains: query.guest, mode: 'insensitive' } },
              {
                guest: {
                  OR: [
                    { firstName: { contains: query.guest, mode: 'insensitive' } },
                    { lastName: { contains: query.guest, mode: 'insensitive' } },
                    { phone: { contains: query.guest, mode: 'insensitive' } },
                  ],
                },
              },
            ],
          }
        : {}),
    },
    include: {
      guest: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          phone: true,
          email: true,
        },
      },
      reservation: {
        select: {
          id: true,
          confirmationNumber: true,
        },
      },
      relatedInvoice: {
        select: { id: true, invoiceNumber: true },
      },
    },
    orderBy: [{ issuedAt: 'desc' }, { invoiceNumber: 'desc' }],
  });
}

export async function getInvoiceById(id: string, hotelId: string) {
  const invoice = await prisma.invoice.findFirst({
    where: { id, hotelId },
    include: printReadyInvoiceInclude,
  });
  if (!invoice) {
    throw new AppError('Invoice not found', 404, ErrorCode.NOT_FOUND);
  }
  return invoice;
}
