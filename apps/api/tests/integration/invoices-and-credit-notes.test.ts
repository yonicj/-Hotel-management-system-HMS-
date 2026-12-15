import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { ROLES } from '@ehms/config';
import { addCalendarDays, todayInHotelTz } from '@ehms/utils';
import { createApp } from '../../src/app';
import { prisma } from '../../src/config/database';
import { seedDefaultTaxRules } from '../../src/modules/billing/tax-engine';
import {
  resetTestData,
  seedTestBaseline,
  createUser,
  createRoom,
  createGuest,
  loginAs,
} from '../helpers';

const app = createApp();

describe('Invoices, Credit Notes, Gap-Free Numbering & Immutability Tests (Phase 6.4)', () => {
  let hotelId: string;
  let roomTypeId: string;
  let floorId: string;
  let guestId: string;

  let managerToken: string;
  let accountantToken: string;
  let receptionistToken: string;

  let hotelBToken: string;

  beforeAll(async () => {
    await resetTestData();
    const { hotel } = await seedTestBaseline();
    hotelId = hotel.id;
    await seedDefaultTaxRules(prisma, hotel);

    const [mgr, acc, rec] = await Promise.all([
      createUser(ROLES.HOTEL_MANAGER, { hotelId }),
      createUser(ROLES.ACCOUNTANT, { hotelId }),
      createUser(ROLES.RECEPTIONIST, { hotelId }),
    ]);

    [managerToken, accountantToken, receptionistToken] = await Promise.all([
      loginAs(ROLES.HOTEL_MANAGER, { email: mgr.email, password: mgr.plainPassword }),
      loginAs(ROLES.ACCOUNTANT, { email: acc.email, password: acc.plainPassword }),
      loginAs(ROLES.RECEPTIONIST, { email: rec.email, password: rec.plainPassword }),
    ]);

    await request(app)
      .post('/api/cashier-shifts/open')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ openingFloat: 0 });

    const room = await createRoom({ hotelId, roomNumber: 'INV64-BASE', status: 'AVAILABLE' });
    roomTypeId = room.roomTypeId;
    floorId = room.floorId;
    await prisma.roomType.update({ where: { id: roomTypeId }, data: { baseRate: 3000 } });

    const guest = await createGuest({
      firstName: 'Marta',
      lastName: 'InvoiceGuest',
      phone: '+251911990011',
      idType: 'PASSPORT',
      idNumber: 'INV-EP-01',
      nationality: 'Ethiopian',
    });
    guestId = guest.id;

    // Hotel B for cross-tenant isolation
    const hotelB = await prisma.hotel.create({
      data: {
        name: 'Hotel B Invoice Isolation',
        address: 'Bole',
        city: 'Addis Ababa',
        country: 'Ethiopia',
        phone: '+251911220033',
        email: 'hotelb@inv.et',
      },
    });
    const mgrB = await createUser(ROLES.HOTEL_MANAGER, { hotelId: hotelB.id });
    hotelBToken = await loginAs(ROLES.HOTEL_MANAGER, {
      email: mgrB.email,
      password: mgrB.plainPassword,
    });
  });

  afterAll(async () => {
    await resetTestData();
  });

  async function createCheckedInFolio(roomNum: string) {
    const todayStr = todayInHotelTz('Africa/Addis_Ababa');
    const tomorrowStr = addCalendarDays(todayStr, 1);
    const room = await createRoom({ hotelId, roomTypeId, floorId, roomNumber: roomNum });
    const res = await request(app)
      .post('/api/reservations')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        guestId,
        roomTypeId,
        roomId: room.id,
        checkInDate: todayStr,
        checkOutDate: tomorrowStr,
      });
    expect(res.status).toBe(201);
    const reservationId = res.body.data.id;
    const folioId = res.body.data.folios[0].id;

    const ci = await request(app)
      .post(`/api/front-desk/check-in/${reservationId}`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({});
    expect(ci.status).toBe(200);

    return { reservationId, folioId };
  }

  it('10 concurrent invoice issues produce gap-free sequential numbers 1 to 10 via SELECT ... FOR UPDATE', async () => {
    const folios: string[] = [];
    for (let i = 1; i <= 10; i += 1) {
      const { folioId } = await createCheckedInFolio(`CONC-INV-${i}`);
      folios.push(folioId);
    }

    const hotelYear = todayInHotelTz('Africa/Addis_Ababa').slice(0, 4);

    const results = await Promise.all(
      folios.map((fId, idx) =>
        request(app)
          .post(`/api/billing/${fId}/invoices`)
          .set('Authorization', `Bearer ${receptionistToken}`)
          .send({ buyerName: `Concurrent Buyer ${idx + 1}` })
      )
    );

    expect(results.every((r) => r.status === 201)).toBe(true);
    const numbers = results.map((r) => r.body.data.invoiceNumber).sort();
    const expected = Array.from({ length: 10 }, (_, idx) => {
      const seq = String(idx + 1).padStart(6, '0');
      return `INV-${hotelYear}-${seq}`;
    });

    expect(numbers).toEqual(expected);
  });

  it('omits reversed charges, matches folio totals exactly, enforces one active INVOICE per folio, supports credit notes + re-issue without moving money', async () => {
    const { reservationId, folioId } = await createCheckedInFolio('EXACT-INV-1');

    // Add Laundry service 100.00 (+ 15.00 VAT = 115.00)
    const laundrySvc = await prisma.service.create({
      data: { hotelId, name: 'Laundry Pressing', category: 'LAUNDRY', unitPrice: 100, isTaxable: true },
    });
    const ordRes = await request(app)
      .post('/api/service-orders')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ reservationId, serviceId: laundrySvc.id, quantity: 1 });
    expect(ordRes.status).toBe(201);

    // Add FNB dinner 200.00 (+ 30.00 VAT = 230.00) and then reverse it
    const fnbRes = await request(app)
      .post(`/api/billing/${folioId}/charges`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ chargeType: 'FNB', description: 'Wrong Dinner', quantity: 1, unitPrice: 200 });
    expect(fnbRes.status).toBe(201);

    const revRes = await request(app)
      .post(`/api/billing/${folioId}/charges/${fnbRes.body.data.id}/reverse`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ reason: 'Posted in error' });
    expect(revRes.status).toBe(201);

    // Folio totalCharges = (3000 + 150 + 450) + (100 + 15) = 3715.00
    const folioRes = await request(app)
      .get(`/api/billing/${folioId}`)
      .set('Authorization', `Bearer ${managerToken}`);
    expect(folioRes.body.data.totalCharges).toBe(3715);

    // Issue invoice on OPEN folio (also valid on closed folio)
    const invRes = await request(app)
      .post(`/api/billing/${folioId}/invoices`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ buyerTin: '0012345678' });
    expect(invRes.status).toBe(201);

    const invoice = invRes.body.data;
    expect(invoice.type).toBe('INVOICE');
    expect(invoice.buyerName).toBe('Marta InvoiceGuest');
    expect(invoice.buyerTin).toBe('0012345678');
    expect(Number(invoice.subtotal)).toBe(3100);
    expect(Number(invoice.lodgingTaxAmount)).toBe(150);
    expect(Number(invoice.vatAmount)).toBe(465);
    expect(Number(invoice.otherTaxAmount)).toBe(0);
    expect(Number(invoice.totalAmount)).toBe(folioRes.body.data.totalCharges);
    // Reversed dinner & its reversal must be omitted cleanly
    expect(invoice.lines.some((l: any) => l.description.includes('Wrong Dinner'))).toBe(false);

    // Second active INVOICE on same folio blocked (409)
    const dupInv = await request(app)
      .post(`/api/billing/${folioId}/invoices`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({});
    expect(dupInv.status).toBe(409);

    // Receptionist cannot issue credit note (403); Accountant/Manager can (201)
    const recCn = await request(app)
      .post(`/api/invoices/${invoice.id}/credit-note`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ reason: 'Test' });
    expect(recCn.status).toBe(403);

    // Partial credit note for Laundry net line + Laundry VAT line
    const laundryLines = invoice.lines.filter(
      (l: any) =>
        l.description.includes('Laundry Pressing') ||
        (l.taxCode === 'VAT' && Number(l.taxAmount) === 15)
    );
    expect(laundryLines).toHaveLength(2);

    const partialCnRes = await request(app)
      .post(`/api/invoices/${invoice.id}/credit-note`)
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({
        reason: 'Waive laundry charge',
        lineIds: laundryLines.map((l: any) => l.id),
      });
    expect(partialCnRes.status).toBe(201);
    const partialCn = partialCnRes.body.data;
    expect(partialCn.type).toBe('CREDIT_NOTE');
    expect(partialCn.invoiceNumber).toMatch(/^CN-\d{4}-000001$/);
    expect(partialCn.relatedInvoiceId).toBe(invoice.id);
    expect(Number(partialCn.subtotal)).toBe(-100);
    expect(Number(partialCn.vatAmount)).toBe(-15);
    expect(Number(partialCn.totalAmount)).toBe(-115);

    // Credit note does NOT create any payments or refunds (money stays untouched until 6.5 refund)
    const paymentsCount = await prisma.payment.count({ where: { folioId } });
    const refundsCount = await prisma.refund.count({ where: { folioId } });
    expect(paymentsCount).toBe(0);
    expect(refundsCount).toBe(0);

    // Partial credit note leaves invoice partially active -> re-issuing new invoice still blocked
    const stillActiveInv = await request(app)
      .post(`/api/billing/${folioId}/invoices`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({});
    expect(stillActiveInv.status).toBe(409);

    // Credit the remaining lines of the invoice (omitting lineIds credits remaining uncredited lines)
    const restCnRes = await request(app)
      .post(`/api/invoices/${invoice.id}/credit-note`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ reason: 'Re-issue after buyer TIN correction' });
    expect(restCnRes.status).toBe(201);
    const restCn = restCnRes.body.data;
    expect(Number(restCn.subtotal)).toBe(-3000);
    expect(Number(restCn.lodgingTaxAmount)).toBe(-150);
    expect(Number(restCn.vatAmount)).toBe(-450);
    expect(Number(restCn.totalAmount)).toBe(-3600);

    // Now folio has zero active invoice -> issuing a NEW INVOICE succeeds!
    const newInvRes = await request(app)
      .post(`/api/billing/${folioId}/invoices`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ buyerName: 'Grand Corporate Buyer', buyerTin: '9988776655' });
    expect(newInvRes.status).toBe(201);
    expect(newInvRes.body.data.buyerName).toBe('Grand Corporate Buyer');
  });

  it('enforces DB immutability triggers on invoices & invoice_lines, allows write-once fiscal fields with audit log, and respects checkout fiscal gate', async () => {
    const { folioId } = await createCheckedInFolio('IMMUT-INV-1');

    const invRes = await request(app)
      .post(`/api/billing/${folioId}/invoices`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({});
    expect(invRes.status).toBe(201);
    const invoice = invRes.body.data;
    const firstLine = invoice.lines[0];

    // 1. Direct SQL UPDATE/DELETE rejected on invoices & invoice_lines
    await expect(
      prisma.$executeRawUnsafe(
        `UPDATE invoices SET total_amount = 1.00 WHERE id = $1`,
        invoice.id
      )
    ).rejects.toThrow(/Invoices are immutable/);

    await expect(
      prisma.$executeRawUnsafe(`DELETE FROM invoices WHERE id = $1`, invoice.id)
    ).rejects.toThrow(/Invoices cannot be deleted/);

    await expect(
      prisma.$executeRawUnsafe(
        `UPDATE invoice_lines SET net_amount = 1.00 WHERE id = $1`,
        firstLine.id
      )
    ).rejects.toThrow(/Invoice lines are immutable/);

    await expect(
      prisma.$executeRawUnsafe(`DELETE FROM invoice_lines WHERE id = $1`, firstLine.id)
    ).rejects.toThrow(/Invoice lines are immutable/);

    // 2. Set fiscalReceiptNumber & fiscalMachineId ONCE via ManualFiscalProvider endpoint
    const fiscalRes = await request(app)
      .post(`/api/invoices/${invoice.id}/fiscal`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        fiscalReceiptNumber: 'FR-2026-8801',
        fiscalMachineId: 'MRC-ETH-009',
      });
    expect(fiscalRes.status).toBe(200);
    expect(fiscalRes.body.data.fiscalReceiptNumber).toBe('FR-2026-8801');
    expect(fiscalRes.body.data.fiscalMachineId).toBe('MRC-ETH-009');
    expect(fiscalRes.body.data.eInvoiceIrn).toBeNull();

    const fiscalAudit = await prisma.auditLog.findFirst({
      where: { action: 'INVOICE_FISCAL_RECORDED', entityId: invoice.id },
    });
    expect(fiscalAudit).not.toBeNull();

    // Re-setting fiscalReceiptNumber is blocked both at HTTP (409) and SQL trigger level
    const dupFiscalHttp = await request(app)
      .post(`/api/invoices/${invoice.id}/fiscal`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ fiscalReceiptNumber: 'FR-OVERWRITE' });
    expect(dupFiscalHttp.status).toBe(409);

    await expect(
      prisma.$executeRawUnsafe(
        `UPDATE invoices SET fiscal_receipt_number = 'FR-SQL-HACK' WHERE id = $1`,
        invoice.id
      )
    ).rejects.toThrow(/Fiscal field fiscal_receipt_number can only be set once/);

    // Third fiscal field (still null) can be set once independently
    const irnRes = await request(app)
      .patch(`/api/invoices/${invoice.id}/fiscal`)
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({ eInvoiceIrn: 'IRN-ETH-2026-001' });
    expect(irnRes.status).toBe(200);
    expect(irnRes.body.data.eInvoiceIrn).toBe('IRN-ETH-2026-001');

    // 3. Checkout fiscal gate: defaults to false; blocks checkout when true until fiscalReceiptNumber set
    const hotel = await prisma.hotel.findUniqueOrThrow({ where: { id: hotelId } });
    expect(hotel.requireFiscalReceiptBeforeCheckout).toBe(false);

    const stay2 = await createCheckedInFolio('FISC-CO-1');
    const payRes = await request(app)
      .post(`/api/billing/${stay2.folioId}/payments`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ amount: 3600, method: 'CASH' });
    expect(payRes.status).toBe(201);

    await prisma.hotel.update({
      where: { id: hotelId },
      data: { requireFiscalReceiptBeforeCheckout: true },
    });

    try {
      const blockedCo = await request(app)
        .post(`/api/front-desk/check-out/${stay2.reservationId}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});
      expect(blockedCo.status).toBe(409);

      const inv2 = await request(app)
        .post(`/api/billing/${stay2.folioId}/invoices`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ fiscalReceiptNumber: 'FR-CO-999' });
      expect(inv2.status).toBe(201);

      const okCo = await request(app)
        .post(`/api/front-desk/check-out/${stay2.reservationId}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});
      expect(okCo.status).toBe(200);
    } finally {
      await prisma.hotel.update({
        where: { id: hotelId },
        data: { requireFiscalReceiptBeforeCheckout: false },
      });
    }
  });

  it('supports GET /api/invoices filters, print-ready GET /api/invoices/:id, and two-hotel isolation', async () => {
    const todayStr = todayInHotelTz('Africa/Addis_Ababa');
    const tomorrowStr = addCalendarDays(todayStr, 1);

    const listAll = await request(app)
      .get(`/api/invoices?from=${todayStr}&to=${todayStr}`)
      .set('Authorization', `Bearer ${accountantToken}`);
    expect(listAll.status).toBe(200);
    expect(listAll.body.data.length).toBeGreaterThanOrEqual(2);

    const onlyCredits = await request(app)
      .get('/api/invoices?type=CREDIT_NOTE')
      .set('Authorization', `Bearer ${accountantToken}`);
    expect(onlyCredits.status).toBe(200);
    expect(onlyCredits.body.data.length).toBeGreaterThanOrEqual(1);
    expect(onlyCredits.body.data.every((i: any) => i.type === 'CREDIT_NOTE')).toBe(true);

    const byGuest = await request(app)
      .get('/api/invoices?guest=Marta')
      .set('Authorization', `Bearer ${accountantToken}`);
    expect(byGuest.status).toBe(200);
    expect(byGuest.body.data.length).toBeGreaterThanOrEqual(1);

    const targetInv = listAll.body.data[0];
    const byNum = await request(app)
      .get(`/api/invoices?number=${targetInv.invoiceNumber}`)
      .set('Authorization', `Bearer ${accountantToken}`);
    expect(byNum.status).toBe(200);
    expect(byNum.body.data).toHaveLength(1);

    const futureList = await request(app)
      .get(`/api/invoices?from=${tomorrowStr}&to=${tomorrowStr}`)
      .set('Authorization', `Bearer ${accountantToken}`);
    expect(futureList.status).toBe(200);
    expect(futureList.body.data).toHaveLength(0);

    // Print-ready detail payload
    const detailRes = await request(app)
      .get(`/api/invoices/${targetInv.id}`)
      .set('Authorization', `Bearer ${receptionistToken}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.data.hotel).toBeDefined();
    expect(detailRes.body.data.guest).toBeDefined();
    expect(detailRes.body.data.reservation).toBeDefined();
    expect(detailRes.body.data.folio).toBeDefined();
    expect(Array.isArray(detailRes.body.data.lines)).toBe(true);

    // Hotel B gets 404 for Hotel A's invoice
    const crossHotelGet = await request(app)
      .get(`/api/invoices/${targetInv.id}`)
      .set('Authorization', `Bearer ${hotelBToken}`);
    expect(crossHotelGet.status).toBe(404);
  });
});
