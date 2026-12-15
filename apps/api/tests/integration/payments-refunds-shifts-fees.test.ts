import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { ROLES } from '@ehms/config';
import { ErrorCode } from '@ehms/types';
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

describe('Payments, Refunds, Deposits, Cashier Shifts & Fee Settlement Tests (Phase 6.5)', () => {
  let hotelId: string;
  let roomTypeId: string;
  let floorId: string;
  let guestId: string;

  let managerToken: string;
  let accountantToken: string;
  let receptionistToken: string;
  let receptionist2Token: string;

  let receptionistId: string;
  let accountantId: string;

  beforeAll(async () => {
    await resetTestData();
    const { hotel } = await seedTestBaseline();
    hotelId = hotel.id;

    const [mgr, acc, rec, rec2] = await Promise.all([
      createUser(ROLES.HOTEL_MANAGER, { hotelId }),
      createUser(ROLES.ACCOUNTANT, { hotelId }),
      createUser(ROLES.RECEPTIONIST, { hotelId }),
      createUser(ROLES.RECEPTIONIST, { hotelId }),
    ]);
    receptionistId = rec.id;
    accountantId = acc.id;

    [managerToken, accountantToken, receptionistToken, receptionist2Token] = await Promise.all([
      loginAs(ROLES.HOTEL_MANAGER, { email: mgr.email, password: mgr.plainPassword }),
      loginAs(ROLES.ACCOUNTANT, { email: acc.email, password: acc.plainPassword }),
      loginAs(ROLES.RECEPTIONIST, { email: rec.email, password: rec.plainPassword }),
      loginAs(ROLES.RECEPTIONIST, { email: rec2.email, password: rec2.plainPassword }),
    ]);

    const room = await createRoom({ hotelId, roomNumber: 'PAY65-BASE', status: 'AVAILABLE' });
    roomTypeId = room.roomTypeId;
    floorId = room.floorId;
    await prisma.roomType.update({ where: { id: roomTypeId }, data: { baseRate: 1000 } });

    const guest = await createGuest({
      firstName: 'Almaz',
      lastName: 'Payments',
      phone: '+251911334455',
      idType: 'PASSPORT',
      idNumber: 'PAY-EP-01',
      nationality: 'Ethiopian',
    });
    guestId = guest.id;
  });

  afterAll(async () => {
    await resetTestData();
  });

  async function createStay(roomNum: string, opts?: { offsetDays?: number; nights?: number; checkIn?: boolean }) {
    const todayStr = todayInHotelTz('Africa/Addis_Ababa');
    const inStr = addCalendarDays(todayStr, opts?.offsetDays ?? 0);
    const outStr = addCalendarDays(inStr, opts?.nights ?? 2);
    const room = await createRoom({ hotelId, roomTypeId, floorId, roomNumber: roomNum });

    const res = await request(app)
      .post('/api/reservations')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        guestId,
        roomTypeId,
        roomId: room.id,
        checkInDate: inStr,
        checkOutDate: outStr,
      });
    expect(res.status).toBe(201);
    const reservationId = res.body.data.id;
    const folioId = res.body.data.folios[0].id;

    if (opts?.checkIn) {
      const ci = await request(app)
        .post(`/api/front-desk/check-in/${reservationId}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});
      expect(ci.status).toBe(200);
    }

    return { reservationId, folioId, inStr, outStr };
  }

  it('requires an open cashier shift for CASH payment and CASH refund (409 SHIFT_REQUIRED)', async () => {
    const { folioId } = await createStay('SHF-REQ-1', { checkIn: true });

    // CASH payment without an open shift -> 409 SHIFT_REQUIRED
    const noShiftPay = await request(app)
      .post(`/api/billing/${folioId}/payments`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ amount: 500, method: 'CASH' });
    expect(noShiftPay.status).toBe(409);
    expect(noShiftPay.body.error.code).toBe(ErrorCode.SHIFT_REQUIRED);

    // Electronic payment still succeeds without a shift
    const cardPay = await request(app)
      .post(`/api/billing/${folioId}/payments`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ amount: 500, method: 'TELEBIRR', referenceNumber: 'TB-NOSHIFT-1' });
    expect(cardPay.status).toBe(201);

    // CASH refund without an open shift for accountant -> 409 SHIFT_REQUIRED
    const noShiftRefund = await request(app)
      .post(`/api/billing/${folioId}/refunds`)
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({
        paymentId: cardPay.body.data.id,
        amount: 100,
        method: 'CASH',
        reason: 'Cash refund check',
      });
    expect(noShiftRefund.status).toBe(409);
    expect(noShiftRefund.body.error.code).toBe(ErrorCode.SHIFT_REQUIRED);
  });

  it('requires referenceNumber for all electronic methods, warns without blocking on duplicate reference, and supports partial payments', async () => {
    const { folioId } = await createStay('ELEC-1', { checkIn: true });

    for (const method of ['CREDIT_CARD', 'DEBIT_CARD', 'BANK_TRANSFER', 'TELEBIRR', 'CBE_BIRR']) {
      const missing = await request(app)
        .post(`/api/billing/${folioId}/payments`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ amount: 100, method });
      expect(missing.status).toBe(400);
    }

    // Open shift for receptionist so CASH partial payment works
    const shiftRes = await request(app)
      .post('/api/cashier-shifts/open')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ openingFloat: 200 });
    expect(shiftRes.status).toBe(201);

    // Partial payments: CREDIT_CARD 350 + CASH 400 + VOUCHER 250 = 1000
    const p1 = await request(app)
      .post(`/api/billing/${folioId}/payments`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ amount: 350, method: 'CREDIT_CARD', referenceNumber: 'VISA-DUP-999' });
    expect(p1.status).toBe(201);
    expect(p1.body.data.warnings).toEqual([]);

    // Reuse same referenceNumber for same method -> warns, does NOT block!
    const p2 = await request(app)
      .post(`/api/billing/${folioId}/payments`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ amount: 150, method: 'CREDIT_CARD', referenceNumber: 'VISA-DUP-999' });
    expect(p2.status).toBe(201);
    expect(p2.body.data.warnings.length).toBeGreaterThan(0);
    expect(p2.body.data.warnings[0]).toContain('VISA-DUP-999');

    const p3 = await request(app)
      .post(`/api/billing/${folioId}/payments`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ amount: 250, method: 'CASH' });
    expect(p3.status).toBe(201);
    expect(p3.body.data.cashierShiftId).toBe(shiftRes.body.data.id);

    const p4 = await request(app)
      .post(`/api/billing/${folioId}/payments`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ amount: 250, method: 'VOUCHER', referenceNumber: 'VCH-100' });
    expect(p4.status).toBe(201);

    const folio = await request(app)
      .get(`/api/billing/${folioId}`)
      .set('Authorization', `Bearer ${receptionistToken}`);
    expect(folio.body.data.balance).toBe(0);

    // Close receptionist shift so subsequent tests start cleanly
    await request(app)
      .post(`/api/cashier-shifts/${shiftRes.body.data.id}/close`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ actualCash: 450 });
  });

  it('enforces payments:refund RBAC and caps concurrent refunds on the same payment via SELECT ... FOR UPDATE without mutating the original payment', async () => {
    const { folioId } = await createStay('REF-CAP-1');

    // Pre-arrival deposit of 1,000 ETB via TELEBIRR
    const dep = await request(app)
      .post(`/api/billing/${folioId}/payments`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ amount: 1000, method: 'TELEBIRR', referenceNumber: 'TB-CAP-1000' });
    expect(dep.status).toBe(201);
    const paymentId = dep.body.data.id;

    // Receptionist denied payments:refund (403)
    const recRefund = await request(app)
      .post(`/api/billing/${folioId}/refunds`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        paymentId,
        amount: 200,
        method: 'TELEBIRR',
        referenceNumber: 'TB-REF-REC',
        reason: 'Unauthorized refund',
      });
    expect(recRefund.status).toBe(403);

    // Two concurrent refunds of 600 each on a 1,000 payment -> one 201, one 409
    const [r1, r2] = await Promise.all([
      request(app)
        .post(`/api/billing/${folioId}/refunds`)
        .set('Authorization', `Bearer ${accountantToken}`)
        .send({
          paymentId,
          amount: 600,
          method: 'TELEBIRR',
          referenceNumber: 'TB-REF-A',
          reason: 'Concurrent refund A',
        }),
      request(app)
        .post(`/api/billing/${folioId}/refunds`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({
          paymentId,
          amount: 600,
          method: 'TELEBIRR',
          referenceNumber: 'TB-REF-B',
          reason: 'Concurrent refund B',
        }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    // Remaining 400 succeeds cleanly, then +1 is rejected
    const final400 = await request(app)
      .post(`/api/billing/${folioId}/refunds`)
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({
        paymentId,
        amount: 400,
        method: 'BANK_TRANSFER',
        referenceNumber: 'BT-REF-FINAL',
        reason: 'Remaining balance refund',
      });
    expect(final400.status).toBe(201);

    const over1 = await request(app)
      .post(`/api/billing/${folioId}/refunds`)
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({
        paymentId,
        amount: 1,
        method: 'BANK_TRANSFER',
        referenceNumber: 'BT-REF-OVER',
        reason: 'Exceeds payment amount',
      });
    expect(over1.status).toBe(409);

    // Original payment stays untouched
    const origPayment = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
    expect(Number(origPayment.amount)).toBe(1000);
    expect(origPayment.status).toBe('COMPLETED');
  });

  it('tracks shift expectedCash = openingFloat + cashPayments - cashRefunds, variance, immutability, and manager visibility', async () => {
    const { folioId } = await createStay('SHF-VAR-1', { checkIn: true });

    // Open shift for receptionist2 with opening float 500
    const openRes = await request(app)
      .post('/api/cashier-shifts/open')
      .set('Authorization', `Bearer ${receptionist2Token}`)
      .send({ openingFloat: 500, notes: 'Morning drawer' });
    expect(openRes.status).toBe(201);
    const shiftId = openRes.body.data.id;

    // Opening a second shift while one is OPEN is rejected (409)
    const dupOpen = await request(app)
      .post('/api/cashier-shifts/open')
      .set('Authorization', `Bearer ${receptionist2Token}`)
      .send({ openingFloat: 100 });
    expect(dupOpen.status).toBe(409);

    // Open shift for accountant too (so accountant can issue CASH refund in their shift, OR test same-shift payment & refund!)
    // Actually take CASH payment 600 as accountant after opening accountant shift so cash payments & cash refund are in the same shift!
    const accOpen = await request(app)
      .post('/api/cashier-shifts/open')
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({ openingFloat: 1000 });
    expect(accOpen.status).toBe(201);
    const accShiftId = accOpen.body.data.id;

    // CASH payment 600 + DEBIT_CARD 200 (card should not affect expectedCash)
    const cashPay = await request(app)
      .post(`/api/billing/${folioId}/payments`)
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({ amount: 600, method: 'CASH' });
    expect(cashPay.status).toBe(201);

    const cardPay = await request(app)
      .post(`/api/billing/${folioId}/payments`)
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({ amount: 200, method: 'DEBIT_CARD', referenceNumber: 'DC-SHF-1' });
    expect(cardPay.status).toBe(201);

    // CASH refund 150
    const cashRef = await request(app)
      .post(`/api/billing/${folioId}/refunds`)
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({
        paymentId: cashPay.body.data.id,
        amount: 150,
        method: 'CASH',
        reason: 'Partial drawer cash refund',
      });
    expect(cashRef.status).toBe(201);

    // Expected cash = 1000 + 600 - 150 = 1450.00
    const currRes = await request(app)
      .get('/api/cashier-shifts/current')
      .set('Authorization', `Bearer ${accountantToken}`);
    expect(currRes.status).toBe(200);
    expect(currRes.body.data.expectedCash).toBe(1450);

    // Close with actualCash = 1430.00 -> variance = -20.00
    const closeRes = await request(app)
      .post(`/api/cashier-shifts/${accShiftId}/close`)
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({ actualCash: 1430 });
    expect(closeRes.status).toBe(200);
    expect(Number(closeRes.body.data.expectedCash)).toBe(1450);
    expect(Number(closeRes.body.data.actualCash)).toBe(1430);
    expect(Number(closeRes.body.data.variance)).toBe(-20);
    expect(closeRes.body.data.status).toBe('CLOSED');

    // Closed shift is immutable (API 409 & DB trigger)
    const reclose = await request(app)
      .post(`/api/cashier-shifts/${accShiftId}/close`)
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({ actualCash: 1450 });
    expect(reclose.status).toBe(409);

    await expect(
      prisma.$executeRawUnsafe(
        `UPDATE cashier_shifts SET variance = 0 WHERE id = $1`,
        accShiftId
      )
    ).rejects.toThrow(/Closed cashier shifts are immutable/);

    await expect(
      prisma.$executeRawUnsafe(`DELETE FROM cashier_shifts WHERE id = $1`, accShiftId)
    ).rejects.toThrow(/Cashier shifts cannot be deleted/);

    // Manager can list ALL shifts across users; Receptionist cannot list another user's shifts
    const mgrList = await request(app)
      .get('/api/cashier-shifts')
      .set('Authorization', `Bearer ${managerToken}`);
    expect(mgrList.status).toBe(200);
    expect(mgrList.body.data.some((s: any) => s.userId === accountantId)).toBe(true);
    expect(mgrList.body.data.some((s: any) => s.id === shiftId)).toBe(true);

    const recBlocked = await request(app)
      .get(`/api/cashier-shifts?userId=${accountantId}`)
      .set('Authorization', `Bearer ${receptionistToken}`);
    expect(recBlocked.status).toBe(403);

    await request(app)
      .post(`/api/cashier-shifts/${shiftId}/close`)
      .set('Authorization', `Bearer ${receptionist2Token}`)
      .send({ actualCash: 500 });
  });

  it('tracks depositPaid on reservation responses, applies taxed late cancellation fee against deposit (refund due vs balance due), and handles night-audit no-show fees', async () => {
    // Enable default Addis Ababa taxes on this hotel for this test
    await seedDefaultTaxRules(prisma, { id: hotelId, city: 'Addis Ababa' });
    await prisma.hotel.update({
      where: { id: hotelId },
      data: {
        cancellationFreeHours: 24,
        cancellationFeeType: 'FIRST_NIGHT',
        cancellationFeeValue: 100,
        cancellationFeeTaxable: true,
        noShowFeeType: 'FIRST_NIGHT',
        noShowFeeValue: 100,
        noShowFeeTaxable: true,
      },
    });

    // A) Pre-arrival deposit of 2,000 ETB shows depositPaid=2000; late cancellation charges 1000 + 150 VAT = 1150 -> balance -850 (refund due, folio stays OPEN)
    const stayA = await createStay('FEE-CANCEL-1', { offsetDays: 0, nights: 2 });
    const depA = await request(app)
      .post(`/api/billing/${stayA.folioId}/payments`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ amount: 2000, method: 'CBE_BIRR', referenceNumber: 'CBE-DEP-2000' });
    expect(depA.status).toBe(201);

    const resGet = await request(app)
      .get(`/api/reservations/${stayA.reservationId}`)
      .set('Authorization', `Bearer ${receptionistToken}`);
    expect(resGet.status).toBe(200);
    expect(resGet.body.data.depositPaid).toBe(2000);

    const cancelA = await request(app)
      .post(`/api/reservations/${stayA.reservationId}/cancel`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ cancelReason: 'Late travel change' });
    expect(cancelA.status).toBe(200);
    expect(cancelA.body.data.status).toBe('CANCELLED');
    // 1000 CANCELLATION_FEE + 150 VAT (LODGING_TAX ROOM_ONLY does not apply) = 1150; deposit 2000 -> -850 refund due
    expect(cancelA.body.data.settlement.feeTotalWithTax).toBe(1150);
    expect(cancelA.body.data.settlement.balance).toBe(-850);
    expect(cancelA.body.data.settlement.folioStatus).toBe('OPEN');

    // Refund the excess 850 -> folio balance becomes 0 and can close cleanly
    const refA = await request(app)
      .post(`/api/billing/${stayA.folioId}/refunds`)
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({
        paymentId: depA.body.data.id,
        amount: 850,
        method: 'CBE_BIRR',
        referenceNumber: 'CBE-REF-850',
        reason: 'Refund excess deposit after late cancellation fee',
      });
    expect(refA.status).toBe(201);

    const closeA = await request(app)
      .post(`/api/billing/${stayA.folioId}/close`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({});
    expect(closeA.status).toBe(200);
    expect(closeA.body.data.status).toBe('CLOSED');

    // B) Free cancellation (> 24h out, no deposit) -> zero fee, folio closes cleanly at 0 balance
    const stayFree = await createStay('FEE-FREE-1', { offsetDays: 5, nights: 2 });
    const cancelFree = await request(app)
      .post(`/api/reservations/${stayFree.reservationId}/cancel`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ cancelReason: 'Cancelled well in advance' });
    expect(cancelFree.status).toBe(200);
    expect(cancelFree.body.data.settlement.feeTotalWithTax).toBe(0);
    expect(cancelFree.body.data.settlement.balance).toBe(0);
    expect(cancelFree.body.data.settlement.folioStatus).toBe('CLOSED');

    // C) Night audit detects no-show with partial deposit 500 -> posts NO_SHOW_FEE 1000 + 150 VAT = 1150 -> leaves 650 balance due (OPEN)
    const stayNoShow = await createStay('FEE-NS-1', { offsetDays: -1, nights: 2 });
    // Confirm the reservation (stays CONFIRMED, never checked in)
    await prisma.reservation.update({
      where: { id: stayNoShow.reservationId },
      data: { status: 'CONFIRMED' },
    });
    await request(app)
      .post(`/api/billing/${stayNoShow.folioId}/payments`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ amount: 500, method: 'TELEBIRR', referenceNumber: 'TB-NS-500' });

    const naRes = await request(app)
      .post('/api/night-audit/run')
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({});
    expect(naRes.status).toBe(200);

    const nsResRow = await prisma.reservation.findUniqueOrThrow({
      where: { id: stayNoShow.reservationId },
    });
    expect(nsResRow.status).toBe('NO_SHOW');

    const nsFolio = await request(app)
      .get(`/api/billing/${stayNoShow.folioId}`)
      .set('Authorization', `Bearer ${accountantToken}`);
    expect(nsFolio.body.data.status).toBe('OPEN');
    expect(nsFolio.body.data.totalCharges).toBe(1150);
    expect(nsFolio.body.data.balance).toBe(650);

    // Silence unused variable lint check on receptionistId
    expect(receptionistId).toBeTruthy();
  });
});
