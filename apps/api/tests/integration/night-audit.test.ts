import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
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

describe('Night Audit Integration Tests (Phase 8)', () => {
  let hotelId: string;
  let roomTypeId: string;
  let floorId: string;
  let guestId: string;

  let managerId: string;
  let managerToken: string;
  let accountantToken: string;
  let receptionistToken: string;

  let todayStr: string;
  let dayMinus3: string;
  let dayMinus2: string;
  let dayMinus1: string;
  let tomorrowStr: string;

  beforeAll(async () => {
    todayStr = todayInHotelTz('Africa/Addis_Ababa');
    dayMinus3 = addCalendarDays(todayStr, -3);
    dayMinus2 = addCalendarDays(todayStr, -2);
    dayMinus1 = addCalendarDays(todayStr, -1);
    tomorrowStr = addCalendarDays(todayStr, 1);
  });

  beforeEach(async () => {
    await resetTestData();
    const { hotel } = await seedTestBaseline();
    hotelId = hotel.id;

    // Ensure hotel is Addis Ababa (both 5% Lodging Tax + 15% VAT active) and reset goLiveDate null initially
    await prisma.hotel.update({
      where: { id: hotelId },
      data: {
        city: 'Addis Ababa',
        goLiveDate: null,
        noShowFeeType: 'FIRST_NIGHT',
        noShowFeeValue: 100,
        noShowFeeTaxable: true,
      },
    });
    await seedDefaultTaxRules(prisma, { id: hotelId, city: 'Addis Ababa' });

    const [mgr, acc, rec] = await Promise.all([
      createUser(ROLES.HOTEL_MANAGER, { hotelId }),
      createUser(ROLES.ACCOUNTANT, { hotelId }),
      createUser(ROLES.RECEPTIONIST, { hotelId }),
    ]);
    managerId = mgr.id;

    [managerToken, accountantToken, receptionistToken] = await Promise.all([
      loginAs(ROLES.HOTEL_MANAGER, { email: mgr.email, password: mgr.plainPassword }),
      loginAs(ROLES.ACCOUNTANT, { email: acc.email, password: acc.plainPassword }),
      loginAs(ROLES.RECEPTIONIST, { email: rec.email, password: rec.plainPassword }),
    ]);

    const baseRoom = await createRoom({
      hotelId,
      roomNumber: 'NA-BASE',
      status: 'AVAILABLE',
    });
    roomTypeId = baseRoom.roomTypeId;
    floorId = baseRoom.floorId;
    await prisma.roomType.update({ where: { id: roomTypeId }, data: { baseRate: 1000 } });

    const guest = await createGuest({
      firstName: 'Dawit',
      lastName: 'NightAudit',
      phone: '+251911778899',
      idType: 'PASSPORT',
      idNumber: 'NA-PASS-001',
      nationality: 'Ethiopian',
    });
    guestId = guest.id;
  });

  afterAll(async () => {
    await resetTestData();
  });

  async function seedCheckedInStay(opts: {
    roomNum: string;
    checkInDate: string;
    checkOutDate: string;
    nightlyRate?: number;
    withOpenFolio?: boolean;
  }) {
    const room = await createRoom({
      hotelId,
      roomTypeId,
      floorId,
      roomNumber: opts.roomNum,
      status: 'OCCUPIED',
    });
    const res = await prisma.reservation.create({
      data: {
        hotelId,
        roomTypeId,
        roomId: room.id,
        confirmationNumber: `NA-${opts.roomNum}-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        checkInDate: new Date(`${opts.checkInDate}T00:00:00.000Z`),
        checkOutDate: new Date(`${opts.checkOutDate}T00:00:00.000Z`),
        adults: 1,
        children: 0,
        status: 'CHECKED_IN',
        source: 'WALK_IN',
        totalAmount: (opts.nightlyRate ?? 1000) * 3,
        createdBy: managerId,
        reservationGuests: {
          create: { guestId, isPrimary: true },
        },
      },
    });
    let folio: { id: string } | null = null;
    if (opts.withOpenFolio !== false) {
      folio = await prisma.folio.create({
        data: {
          reservationId: res.id,
          folioNumber: `FOL-${opts.roomNum}-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
          status: 'OPEN',
        },
      });
    }
    return { room, reservation: res, folio };
  }

  it('1. Running twice for the same date posts room night + taxes once and returns stored summary', async () => {
    const { reservation, folio } = await seedCheckedInStay({
      roomNum: 'NA-101',
      checkInDate: dayMinus1,
      checkOutDate: tomorrowStr,
    });

    // Unauthorized role cannot run night audit
    const forbidden = await request(app)
      .post('/api/night-audit/run')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ auditDate: dayMinus1 });
    expect(forbidden.status).toBe(403);

    // First run on dayMinus1
    const run1 = await request(app)
      .post('/api/night-audit/run')
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({ auditDate: dayMinus1 });
    expect(run1.status).toBe(200);
    expect(run1.body.data.status).toBe('COMPLETED');
    expect(run1.body.data.details.roomsOccupied).toBe(1);
    expect(run1.body.data.details.roomRevenueNet).toBe(1000);
    // 5% lodging (50) + 15% VAT (150) = 200
    expect(run1.body.data.details.taxes).toBe(200);
    expect(run1.body.data.details.postedCharges).toBe(1);

    const chargesAfterRun1 = await prisma.folioCharge.findMany({
      where: { folioId: folio!.id },
      orderBy: { postedAt: 'asc' },
    });
    // 1 ROOM_RATE + 2 TAX lines = 3 charges
    expect(chargesAfterRun1).toHaveLength(3);
    expect(chargesAfterRun1.find((c) => c.chargeType === 'ROOM_RATE')?.postingKey).toBe(
      `room:${reservation.id}:${dayMinus1}`
    );

    // Second run for the same date returns stored summary & adds zero charges
    const run2 = await request(app)
      .post('/api/night-audit/run')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ auditDate: dayMinus1 });
    expect(run2.status).toBe(200);
    expect(run2.body.data.id).toBe(run1.body.data.id);
    expect(run2.body.data.details.roomRevenueNet).toBe(1000);

    const chargesAfterRun2 = await prisma.folioCharge.findMany({
      where: { folioId: folio!.id },
    });
    expect(chargesAfterRun2).toHaveLength(3);
  });

  it('2. Retry after forced failure isolates error, saves COMPLETED_WITH_ERRORS, and retry posts only missing nights', async () => {
    const goodStay = await seedCheckedInStay({
      roomNum: 'NA-201',
      checkInDate: dayMinus1,
      checkOutDate: tomorrowStr,
      withOpenFolio: true,
    });
    // Missing OPEN folio causes ROOM_NIGHT step to fail for brokenStay only
    const brokenStay = await seedCheckedInStay({
      roomNum: 'NA-202',
      checkInDate: dayMinus1,
      checkOutDate: tomorrowStr,
      withOpenFolio: false,
    });

    const firstAttempt = await request(app)
      .post('/api/night-audit/run')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ auditDate: dayMinus1 });
    expect(firstAttempt.status).toBe(200);
    expect(firstAttempt.body.data.status).toBe('COMPLETED_WITH_ERRORS');
    expect(firstAttempt.body.data.details.errors).toHaveLength(1);
    expect(firstAttempt.body.data.details.errors[0].reservationId).toBe(brokenStay.reservation.id);
    expect(firstAttempt.body.data.details.errors[0].step).toBe('ROOM_NIGHT');
    expect(firstAttempt.body.data.details.roomRevenueNet).toBe(1000);
    expect(firstAttempt.body.data.details.taxes).toBe(200);

    // Cannot advance to today while dayMinus1 is COMPLETED_WITH_ERRORS
    const skipAttempt = await request(app)
      .post('/api/night-audit/run')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ auditDate: todayStr });
    expect(skipAttempt.status).toBe(409);
    expect(skipAttempt.body.error.code).toBe(ErrorCode.CONFLICT);

    // Fix brokenStay by creating its OPEN folio, then retry dayMinus1 with no date (defaults to nextPendingAuditDate)
    const fixedFolio = await prisma.folio.create({
      data: {
        reservationId: brokenStay.reservation.id,
        folioNumber: `FOL-FIX-${Date.now()}`,
        status: 'OPEN',
      },
    });

    const retryAttempt = await request(app)
      .post('/api/night-audit/run')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({});
    expect(retryAttempt.status).toBe(200);
    expect(retryAttempt.body.data.auditDate).toBe(dayMinus1);
    expect(retryAttempt.body.data.status).toBe('COMPLETED');
    expect(retryAttempt.body.data.details.errors).toEqual([]);
    expect(retryAttempt.body.data.details.postedCharges).toBe(1);
    expect(retryAttempt.body.data.details.skippedDuplicates).toBe(1);
    expect(retryAttempt.body.data.details.roomsOccupied).toBe(2);
    expect(retryAttempt.body.data.details.roomRevenueNet).toBe(2000);
    expect(retryAttempt.body.data.details.taxes).toBe(400);

    // goodStay still has exactly 3 charges (1 ROOM_RATE + 2 TAX), brokenStay now has 3 charges
    const goodCharges = await prisma.folioCharge.findMany({
      where: { folioId: goodStay.folio!.id },
    });
    const brokenCharges = await prisma.folioCharge.findMany({
      where: { folioId: fixedFolio.id },
    });
    expect(goodCharges).toHaveLength(3);
    expect(brokenCharges).toHaveLength(3);
  });

  it('3. Enforces goLiveDate, sequential audit progression (rejects skipping a day), and rejects future dates', async () => {
    // Configure goLiveDate = dayMinus3 via PATCH /api/hotel
    const patchRes = await request(app)
      .patch('/api/hotel')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ goLiveDate: dayMinus3 });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.goLiveDate).toBe(dayMinus3);

    // Status & front-desk summary both report "Audit pending for <dayMinus3>"
    const statusBefore = await request(app)
      .get('/api/night-audit/status')
      .set('Authorization', `Bearer ${managerToken}`);
    expect(statusBefore.status).toBe(200);
    expect(statusBefore.body.data.nextPendingAuditDate).toBe(dayMinus3);
    expect(statusBefore.body.data.pendingMessage).toBe(`Audit pending for ${dayMinus3}`);

    const fdSummary = await request(app)
      .get('/api/front-desk/summary')
      .set('Authorization', `Bearer ${receptionistToken}`);
    expect(fdSummary.status).toBe(200);
    expect(fdSummary.body.data.oldestUnauditedNightDate).toBe(dayMinus3);

    // Trying to audit dayMinus2 before dayMinus3 is rejected (409 CONFLICT)
    const skipFirst = await request(app)
      .post('/api/night-audit/run')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ auditDate: dayMinus2 });
    expect(skipFirst.status).toBe(409);
    expect(skipFirst.body.error.code).toBe(ErrorCode.CONFLICT);

    // Future date is rejected (400 VALIDATION_ERROR)
    const futureRes = await request(app)
      .post('/api/night-audit/run')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ auditDate: tomorrowStr });
    expect(futureRes.status).toBe(400);
    expect(futureRes.body.error.code).toBe(ErrorCode.VALIDATION_ERROR);

    // Run default (no auditDate) -> audits dayMinus3
    const auditD3 = await request(app)
      .post('/api/night-audit/run')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({});
    expect(auditD3.status).toBe(200);
    expect(auditD3.body.data.auditDate).toBe(dayMinus3);
    expect(auditD3.body.data.status).toBe('COMPLETED');

    // Trying to skip dayMinus2 directly to dayMinus1 is rejected (409 CONFLICT)
    const skipD2 = await request(app)
      .post('/api/night-audit/run')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ auditDate: dayMinus1 });
    expect(skipD2.status).toBe(409);
    expect(skipD2.body.error.code).toBe(ErrorCode.CONFLICT);

    // Auditing dayMinus2 succeeds
    const auditD2 = await request(app)
      .post('/api/night-audit/run')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ auditDate: dayMinus2 });
    expect(auditD2.status).toBe(200);
    expect(auditD2.body.data.status).toBe('COMPLETED');
  });

  it('4. Two simultaneous night-audit runs produce one 200 and one 409 CONFLICT', async () => {
    // Seed multiple stays so Phase 2 performs DB writes while concurrent request acquires Phase 1 lock
    for (let i = 1; i <= 5; i += 1) {
      await seedCheckedInStay({
        roomNum: `NA-CONC-${i}`,
        checkInDate: dayMinus1,
        checkOutDate: tomorrowStr,
      });
    }

    const req1 = request(app)
      .post('/api/night-audit/run')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ auditDate: dayMinus1 });
    const req2 = request(app)
      .post('/api/night-audit/run')
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({ auditDate: dayMinus1 });

    const results = await Promise.all([req1, req2]);
    const statuses = results.map((r) => r.status).sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const conflictRes = results.find((r) => r.status === 409)!;
    expect(conflictRes.body.error.code).toBe(ErrorCode.CONFLICT);

    const completedRes = results.find((r) => r.status === 200)!;
    expect(completedRes.body.data.status).toBe('COMPLETED');
    expect(completedRes.body.data.details.roomsOccupied).toBe(5);
    expect(completedRes.body.data.details.roomRevenueNet).toBe(5000);
  });

  it('5. Marks un-checked-in arrivals as NO_SHOW with deposit, lists overstays without auto-checkout, and includes payments & open shift warnings', async () => {
    // A. Open a cashier shift and take a deposit + a payment on dayMinus1
    const shiftRes = await request(app)
      .post('/api/cashier-shifts/open')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ openingFloat: 500 });
    expect(shiftRes.status).toBe(201);

    // B. CONFIRMED arrival on dayMinus1 with 500 ETB TELEBIRR deposit -> becomes NO_SHOW with 1200 fee => 700 balance
    const noShowRoom = await createRoom({
      hotelId,
      roomTypeId,
      floorId,
      roomNumber: 'NA-NS-1',
      status: 'AVAILABLE',
    });
    const noShowBooking = await request(app)
      .post('/api/reservations')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        guestId,
        roomTypeId,
        roomId: noShowRoom.id,
        checkInDate: dayMinus1,
        checkOutDate: tomorrowStr,
      });
    expect(noShowBooking.status).toBe(201);
    const noShowResId = noShowBooking.body.data.id;

    await request(app)
      .patch(`/api/reservations/${noShowResId}`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ status: 'CONFIRMED' });

    const noShowFolio = await prisma.folio.findFirstOrThrow({
      where: { reservationId: noShowResId },
    });
    const depRes = await request(app)
      .post(`/api/billing/${noShowFolio.id}/payments`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        amount: 500,
        method: 'TELEBIRR',
        referenceNumber: 'TLB-NA-500',
      });
    expect(depRes.status).toBe(201);

    // Adjust payment processedAt inside dayMinus1 window so paymentsByMethod catches it on dayMinus1
    await prisma.payment.update({
      where: { id: depRes.body.data.id },
      data: { processedAt: new Date(`${dayMinus1}T15:00:00.000Z`) },
    });

    // C. Overstay reservation: CHECKED_IN with checkOutDate === dayMinus1 (should NOT be checked out)
    const overstay = await seedCheckedInStay({
      roomNum: 'NA-OVER-1',
      checkInDate: dayMinus3,
      checkOutDate: dayMinus1,
    });

    // Verify preChecks surface open shift, overstay, and unconfirmed arrival
    const preStatus = await request(app)
      .get('/api/night-audit/status')
      .set('Authorization', `Bearer ${accountantToken}`);
    expect(preStatus.status).toBe(200);
    expect(preStatus.body.data.preChecks).toMatchObject({
      openShiftsCount: 1,
      overstaysCount: 1,
      unconfirmedArrivalsCount: 1,
    });

    // Run night audit for dayMinus1
    const auditRes = await request(app)
      .post('/api/night-audit/run')
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({ auditDate: dayMinus1 });
    expect(auditRes.status).toBe(200);
    expect(auditRes.body.data.status).toBe('COMPLETED');

    const details = auditRes.body.data.details;
    // Overstay is NOT counted as occupying night dayMinus1 (checkOutDate <= D) and remains CHECKED_IN
    expect(details.overstays.count).toBe(1);
    expect(details.overstays.items[0].reservationId).toBe(overstay.reservation.id);
    const overstayAfter = await prisma.reservation.findUniqueOrThrow({
      where: { id: overstay.reservation.id },
    });
    expect(overstayAfter.status).toBe('CHECKED_IN');

    // NO_SHOW transition + deposit settlement: 1000 fee + 150 VAT (LODGING_TAX is ROOM_ONLY) = 1150, deposit 500 -> balance 650
    expect(details.noShows.count).toBe(1);
    expect(details.noShows.items[0].reservationId).toBe(noShowResId);
    expect(details.noShows.items[0].feeNetAmount).toBe(1000);
    expect(details.noShows.items[0].feeTotalWithTax).toBe(1150);
    expect(details.noShows.items[0].depositPaid).toBe(500);
    expect(details.noShows.items[0].balance).toBe(650);
    expect(details.noShows.items[0].folioStatus).toBe('OPEN');

    const updatedNoShowRes = await prisma.reservation.findUniqueOrThrow({
      where: { id: noShowResId },
    });
    expect(updatedNoShowRes.status).toBe('NO_SHOW');

    // Payments summary & open cashier shift warning
    expect(details.paymentsByMethod.TELEBIRR).toEqual({ count: 1, total: 500 });
    expect(details.totalPayments).toBe(500);
    expect(details.openCashierShiftsCount).toBe(1);
    expect(details.openShiftsWarning).toContain('cashier shift(s) are still open');
  });
});
