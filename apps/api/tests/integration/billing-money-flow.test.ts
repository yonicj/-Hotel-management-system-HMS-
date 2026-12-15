import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { ROLES } from '@ehms/config';
import { addCalendarDays, todayInHotelTz } from '@ehms/utils';
import { ErrorCode } from '@ehms/types';
import { createApp } from '../../src/app';
import { prisma } from '../../src/config/database';
import { postRoomNight } from '../../src/modules/billing/billing.service';
import {
  resetTestData,
  seedTestBaseline,
  createUser,
  createRoom,
  createGuest,
  loginAs,
} from '../helpers';

const app = createApp();

describe('Billing & Revenue Money Flow Integration Tests', () => {
  let hotelId: string;
  let roomTypeId: string;
  let floorId: string;
  let guestId: string;
  let receptionistToken: string;
  let managerToken: string;
  let receptionistId: string;

  beforeAll(async () => {
    await resetTestData();
    const { hotel } = await seedTestBaseline();
    hotelId = hotel.id;

    const [recUser, mgrUser] = await Promise.all([
      createUser(ROLES.RECEPTIONIST, { hotelId }),
      createUser(ROLES.HOTEL_MANAGER, { hotelId }),
    ]);
    receptionistId = recUser.id;
    [receptionistToken, managerToken] = await Promise.all([
      loginAs(ROLES.RECEPTIONIST, { email: recUser.email, password: recUser.plainPassword }),
      loginAs(ROLES.HOTEL_MANAGER, { email: mgrUser.email, password: mgrUser.plainPassword }),
    ]);

    await request(app)
      .post('/api/cashier-shifts/open')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ openingFloat: 0 });

    const room = await createRoom({ hotelId, roomNumber: 'MF-101', status: 'AVAILABLE' });
    roomTypeId = room.roomTypeId;
    floorId = room.floorId;
    await prisma.roomType.update({
      where: { id: roomTypeId },
      data: { baseRate: 1000 },
    });

    const guest = await createGuest({
      firstName: 'Selamawit',
      lastName: 'BillingTest',
      phone: '+251911554433',
    });
    guestId = guest.id;
  });

  afterAll(async () => {
    await resetTestData();
  });

  it('3-night stay posts 1 charge at check-in, 1 at simulated night audit, and 1 catch-up at check-out with date-specific rates and no duplicates', async () => {
    const todayStr = todayInHotelTz('Africa/Addis_Ababa');
    const night1 = addCalendarDays(todayStr, -3);
    const night2 = addCalendarDays(todayStr, -2);
    const night3 = addCalendarDays(todayStr, -1);

    const room = await createRoom({ hotelId, roomTypeId, floorId, roomNumber: 'MF-102' });

    // Seasonal rate plan applies ONLY to night2 (1500 ETB); night1 & night3 use baseRate (1000 ETB)
    const peakPlan = await prisma.ratePlan.create({
      data: {
        hotelId,
        roomTypeId,
        name: 'Mid-Stay Peak Night',
        rate: 1500,
        startDate: new Date(`${night2}T00:00:00.000Z`),
        endDate: new Date(`${night2}T00:00:00.000Z`),
        isActive: true,
      },
    });

    const createRes = await request(app)
      .post('/api/reservations')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        guestId,
        roomTypeId,
        roomId: room.id,
        checkInDate: night1,
        checkOutDate: todayStr,
      });
    expect(createRes.status).toBe(201);
    const resId = createRes.body.data.id;
    const folioId = createRes.body.data.folios[0].id;

    // 1. Check-in posts Night 1 immediately (1000 ETB)
    const checkInRes = await request(app)
      .post(`/api/front-desk/check-in/${resId}`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({});
    expect(checkInRes.status).toBe(200);

    let charges = await prisma.folioCharge.findMany({
      where: { folioId, chargeType: 'ROOM_RATE' },
      orderBy: { businessDate: 'asc' },
    });
    expect(charges.length).toBe(1);
    expect(Number(charges[0].amount)).toBe(1000);
    expect(charges[0].postingKey).toBe(`room:${resId}:${night1}`);

    // 2. Simulated night audit posts Night 2 (1500 ETB) and is idempotent on repeat
    const reservationRow = await prisma.reservation.findUniqueOrThrow({ where: { id: resId } });
    const firstNightAudit = await prisma.$transaction((tx) =>
      postRoomNight(tx, reservationRow, { id: folioId }, night2, receptionistId)
    );
    expect(firstNightAudit).not.toBeNull();
    expect(Number(firstNightAudit?.amount)).toBe(1500);

    const dupNightAudit = await prisma.$transaction((tx) =>
      postRoomNight(tx, reservationRow, { id: folioId }, night2, receptionistId)
    );
    expect(dupNightAudit).toBeNull();

    // Pay 2500 ETB for Nights 1 & 2, leaving Night 3 unposted
    const payFirstTwo = await request(app)
      .post(`/api/billing/${folioId}/payments`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ amount: 2500, method: 'CASH' });
    expect(payFirstTwo.status).toBe(201);

    // 3. Check-out catches up Night 3 (1000 ETB) and rejects with 409 BALANCE_DUE (1000)
    const blockedCo = await request(app)
      .post(`/api/front-desk/check-out/${resId}`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({});
    expect(blockedCo.status).toBe(409);
    expect(blockedCo.body.error.code).toBe(ErrorCode.BALANCE_DUE);
    expect(blockedCo.body.error.details.balance).toBe(1000);

    // Pay remaining 1000 ETB via Telebirr (requires referenceNumber)
    const payThird = await request(app)
      .post(`/api/billing/${folioId}/payments`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ amount: 1000, method: 'TELEBIRR', referenceNumber: 'TB-3NIGHT-001' });
    expect(payThird.status).toBe(201);

    // Retry check-out -> succeeds with zero duplicate room charges
    const finalCo = await request(app)
      .post(`/api/front-desk/check-out/${resId}`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({});
    expect(finalCo.status).toBe(200);

    charges = await prisma.folioCharge.findMany({
      where: { folioId, chargeType: 'ROOM_RATE' },
      orderBy: { businessDate: 'asc' },
    });
    expect(charges.length).toBe(3);
    expect(charges.map((c) => Number(c.amount))).toEqual([1000, 1500, 1000]);
    expect(charges.map((c) => c.postingKey)).toEqual([
      `room:${resId}:${night1}`,
      `room:${resId}:${night2}`,
      `room:${resId}:${night3}`,
    ]);

    await prisma.ratePlan.update({
      where: { id: peakPlan.id },
      data: { isActive: false },
    });
  });

  it('walk-in immediately posts Night 1 ROOM_RATE charge', async () => {
    const todayStr = todayInHotelTz('Africa/Addis_Ababa');
    const tomorrowStr = addCalendarDays(todayStr, 1);
    const room = await createRoom({ hotelId, roomTypeId, floorId, roomNumber: 'MF-103' });

    const res = await request(app)
      .post('/api/front-desk/walk-in')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        guestId,
        roomTypeId,
        roomId: room.id,
        checkOutDate: tomorrowStr,
        adults: 1,
      });

    expect(res.status).toBe(201);
    const resId = res.body.data.id;
    const folioId = res.body.data.folios[0].id;

    const charges = await prisma.folioCharge.findMany({
      where: { folioId, chargeType: 'ROOM_RATE' },
    });
    expect(charges.length).toBe(1);
    expect(charges[0].postingKey).toBe(`room:${resId}:${todayStr}`);
  });

  it('early departure charges only nights stayed, blocks negative deposit balance until refunded or overridden', async () => {
    const todayStr = todayInHotelTz('Africa/Addis_Ababa');
    const checkInStr = addCalendarDays(todayStr, -2);
    const scheduledOutStr = addCalendarDays(todayStr, 2); // booked for 4 nights, departs after 2
    const room = await createRoom({ hotelId, roomTypeId, floorId, roomNumber: 'MF-104' });

    const createRes = await request(app)
      .post('/api/reservations')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        guestId,
        roomTypeId,
        roomId: room.id,
        checkInDate: checkInStr,
        checkOutDate: scheduledOutStr,
      });
    expect(createRes.status).toBe(201);
    const resId = createRes.body.data.id;
    const folioId = createRes.body.data.folios[0].id;

    // Pre-check-in deposit above balance (4000 ETB for 4 scheduled nights) IS allowed
    const depositRes = await request(app)
      .post(`/api/billing/${folioId}/payments`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ amount: 4000, method: 'BANK_TRANSFER', referenceNumber: 'CBE-DEP-4000' });
    expect(depositRes.status).toBe(201);
    const depositPaymentId = depositRes.body.data.id;

    // Check in (posts Night 1 = 1000)
    const ci = await request(app)
      .post(`/api/front-desk/check-in/${resId}`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({});
    expect(ci.status).toBe(200);

    // Early checkout after 2 nights: catch-up posts Night 2 only (total 2000 charged, -2000 credit balance)
    const blockedNegCo = await request(app)
      .post(`/api/front-desk/check-out/${resId}`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({});
    expect(blockedNegCo.status).toBe(409);
    expect(blockedNegCo.body.error.code).toBe(ErrorCode.BALANCE_DUE);
    expect(blockedNegCo.body.error.details.balance).toBe(-2000);

    const stayedCharges = await prisma.folioCharge.findMany({
      where: { folioId, chargeType: 'ROOM_RATE' },
    });
    expect(stayedCharges.length).toBe(2);

    // Negative balance also blocks manual closeFolio unless overridden
    const closeBlocked = await request(app)
      .post(`/api/billing/${folioId}/close`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({});
    expect(closeBlocked.status).toBe(400);
    expect(closeBlocked.body.error.code).toBe(ErrorCode.BALANCE_DUE);

    // Record refund of 2000 ETB -> balance = 2000 - 4000 + 2000 = 0
    const refundRes = await request(app)
      .post(`/api/billing/${folioId}/refunds`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        paymentId: depositPaymentId,
        amount: 2000,
        method: 'BANK_TRANSFER',
        referenceNumber: 'CBE-REF-2000',
        reason: 'Early departure refund for 2 unused nights',
      });
    expect(refundRes.status).toBe(201);

    const folioAfterRefund = await request(app)
      .get(`/api/billing/${folioId}`)
      .set('Authorization', `Bearer ${receptionistToken}`);
    expect(folioAfterRefund.body.data.balance).toBe(0);

    // Check-out now succeeds cleanly
    const cleanCo = await request(app)
      .post(`/api/front-desk/check-out/${resId}`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({});
    expect(cleanCo.status).toBe(200);
  });

  it('enforces addCharge, addPayment (referenceNumber & post-checkin overpayment), and closeFolio override guards', async () => {
    const todayStr = todayInHotelTz('Africa/Addis_Ababa');
    const tomorrowStr = addCalendarDays(todayStr, 1);
    const room = await createRoom({ hotelId, roomTypeId, floorId, roomNumber: 'MF-105' });

    const createRes = await request(app)
      .post('/api/reservations')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        guestId,
        roomTypeId,
        roomId: room.id,
        checkInDate: todayStr,
        checkOutDate: tomorrowStr,
      });
    const resId = createRes.body.data.id;
    const folioId = createRes.body.data.folios[0].id;

    // Check in (posts 1000)
    await request(app)
      .post(`/api/front-desk/check-in/${resId}`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({});

    // addCharge <= 0 rejected
    const zeroCharge = await request(app)
      .post(`/api/billing/${folioId}/charges`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ chargeType: 'MISC', description: 'Zero', quantity: 1, unitPrice: 0 });
    expect(zeroCharge.status).toBe(400);

    // addPayment <= 0 rejected
    const zeroPay = await request(app)
      .post(`/api/billing/${folioId}/payments`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ amount: 0, method: 'CASH' });
    expect(zeroPay.status).toBe(400);

    // TELEBIRR / CBE_BIRR / BANK_TRANSFER require referenceNumber
    for (const method of ['TELEBIRR', 'CBE_BIRR', 'BANK_TRANSFER']) {
      const missingRef = await request(app)
        .post(`/api/billing/${folioId}/payments`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ amount: 500, method });
      expect(missingRef.status).toBe(400);
    }

    // Overpayment AFTER check-in rejected (balance is 1000, trying to pay 1200)
    const overPay = await request(app)
      .post(`/api/billing/${folioId}/payments`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ amount: 1200, method: 'CBE_BIRR', referenceNumber: 'CBE-123' });
    expect(overPay.status).toBe(400);

    // Receptionist cannot override balance on closeFolio (403)
    const recCloseOverride = await request(app)
      .post(`/api/billing/${folioId}/close`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ overrideBalance: true, overrideReason: 'Staff override' });
    expect(recCloseOverride.status).toBe(403);

    // Hotel Manager without overrideReason rejected (400)
    const mgrNoReason = await request(app)
      .post(`/api/billing/${folioId}/close`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ overrideBalance: true });
    expect(mgrNoReason.status).toBe(400);

    // Hotel Manager WITH overrideReason closes folio + audit logged
    const mgrClose = await request(app)
      .post(`/api/billing/${folioId}/close`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ overrideBalance: true, overrideReason: 'Approved invoice settlement' });
    expect(mgrClose.status).toBe(200);
    expect(mgrClose.body.data.status).toBe('CLOSED');

    // Closed folio rejects new charges and payments
    const closedCharge = await request(app)
      .post(`/api/billing/${folioId}/charges`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ chargeType: 'MISC', description: 'Late tea', quantity: 1, unitPrice: 50 });
    expect(closedCharge.status).toBe(400);

    const closedPay = await request(app)
      .post(`/api/billing/${folioId}/payments`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ amount: 50, method: 'CASH' });
    expect(closedPay.status).toBe(400);
  });

  it('two concurrent postRoomNight calls for the same night create exactly one charge', async () => {
    const todayStr = todayInHotelTz('Africa/Addis_Ababa');
    const nightFuture = addCalendarDays(todayStr, 20);
    const nightOut = addCalendarDays(todayStr, 22);
    const room = await createRoom({ hotelId, roomTypeId, floorId, roomNumber: 'MF-106' });

    const createRes = await request(app)
      .post('/api/reservations')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        guestId,
        roomTypeId,
        roomId: room.id,
        checkInDate: nightFuture,
        checkOutDate: nightOut,
      });
    const resId = createRes.body.data.id;
    const folioId = createRes.body.data.folios[0].id;
    const reservationRow = await prisma.reservation.findUniqueOrThrow({ where: { id: resId } });

    const [r1, r2] = await Promise.allSettled([
      prisma.$transaction((tx) =>
        postRoomNight(tx, reservationRow, { id: folioId }, nightFuture, receptionistId)
      ),
      prisma.$transaction((tx) =>
        postRoomNight(tx, reservationRow, { id: folioId }, nightFuture, receptionistId)
      ),
    ]);

    expect(r1.status).toBe('fulfilled');
    expect(r2.status).toBe('fulfilled');

    const charges = await prisma.folioCharge.findMany({
      where: { postingKey: `room:${resId}:${nightFuture}` },
    });
    expect(charges.length).toBe(1);
  });
});
