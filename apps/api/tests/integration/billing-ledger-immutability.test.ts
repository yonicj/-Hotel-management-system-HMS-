import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { ROLES } from '@ehms/config';
import { ErrorCode } from '@ehms/types';
import { addCalendarDays, formatDateOnly, todayInHotelTz } from '@ehms/utils';
import { createApp } from '../../src/app';
import { prisma } from '../../src/config/database';
import {
  resetTestData,
  seedTestBaseline,
  createUser,
  createRoom,
  createGuest,
  createReservation,
  loginAs,
} from '../helpers';

const app = createApp();

describe('Billing Ledger Immutability & Charge Reversal Integration Tests', () => {
  let hotelId: string;
  let roomTypeId: string;
  let floorId: string;
  let guestId: string;

  let superAdminToken: string;
  let managerToken: string;
  let accountantToken: string;
  let receptionistToken: string;
  let managerId: string;

  beforeAll(async () => {
    await resetTestData();
    const { hotel } = await seedTestBaseline();
    hotelId = hotel.id;

    const [superAdmin, manager, accountant, receptionist] = await Promise.all([
      createUser(ROLES.SUPER_ADMIN, { hotelId }),
      createUser(ROLES.HOTEL_MANAGER, { hotelId }),
      createUser(ROLES.ACCOUNTANT, { hotelId }),
      createUser(ROLES.RECEPTIONIST, { hotelId }),
    ]);
    managerId = manager.id;

    [superAdminToken, managerToken, accountantToken, receptionistToken] = await Promise.all([
      loginAs(ROLES.SUPER_ADMIN, {
        email: superAdmin.email,
        password: superAdmin.plainPassword,
      }),
      loginAs(ROLES.HOTEL_MANAGER, {
        email: manager.email,
        password: manager.plainPassword,
      }),
      loginAs(ROLES.ACCOUNTANT, {
        email: accountant.email,
        password: accountant.plainPassword,
      }),
      loginAs(ROLES.RECEPTIONIST, {
        email: receptionist.email,
        password: receptionist.plainPassword,
      }),
    ]);

    await request(app)
      .post('/api/cashier-shifts/open')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ openingFloat: 0 });

    const room = await createRoom({ hotelId, roomNumber: 'INV-101', status: 'AVAILABLE' });
    roomTypeId = room.roomTypeId;
    floorId = room.floorId;

    const guest = await createGuest({
      firstName: 'Abebech',
      lastName: 'Ledger',
      phone: '+251911887766',
    });
    guestId = guest.id;
  });

  afterAll(async () => {
    await resetTestData();
  });

  async function createOpenFolioWithCharge(roomNum: string, opts?: { withChildTax?: boolean }) {
    const todayStr = todayInHotelTz('Africa/Addis_Ababa');
    const tomorrowStr = addCalendarDays(todayStr, 1);
    const room = await createRoom({ hotelId, roomTypeId, floorId, roomNumber: roomNum });

    const reservation = await createReservation({
      hotelId,
      roomTypeId,
      roomId: room.id,
      guestId,
      createdBy: managerId,
      checkInDate: todayStr,
      checkOutDate: tomorrowStr,
      status: 'CHECKED_IN',
      totalAmount: 1000,
    });
    const folioId = reservation.folios[0].id;

    const chargeRes = await request(app)
      .post(`/api/billing/${folioId}/charges`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        chargeType: 'FNB',
        description: 'Restaurant Dinner',
        quantity: 2,
        unitPrice: 500,
        businessDate: addCalendarDays(todayStr, -1),
      });
    expect(chargeRes.status).toBe(201);
    const charge = chargeRes.body.data;

    let childTax: any = null;
    if (opts?.withChildTax) {
      const taxRes = await request(app)
        .post(`/api/billing/${folioId}/charges`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({
          chargeType: 'TAX',
          description: 'VAT 15% on Restaurant Dinner',
          quantity: 1,
          unitPrice: 150,
          parentChargeId: charge.id,
          businessDate: addCalendarDays(todayStr, -1),
        });
      expect(taxRes.status).toBe(201);
      childTax = taxRes.body.data;
    }

    return { folioId, charge, childTax, reservationId: reservation.id };
  }

  it('DELETE /api/billing/:folioId/charges/:chargeId returns 404 (route removed completely)', async () => {
    const { folioId, charge } = await createOpenFolioWithCharge('INV-DEL-1');

    for (const token of [superAdminToken, managerToken, accountantToken, receptionistToken]) {
      const res = await request(app)
        .delete(`/api/billing/${folioId}/charges/${charge.id}`)
        .set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(404);
    }

    const rowStillExists = await prisma.folioCharge.findUnique({ where: { id: charge.id } });
    expect(rowStillExists).not.toBeNull();
  });

  it('Receptionist gets 403 FORBIDDEN on billing:reverse, while Manager, Accountant, and Super Admin are permitted', async () => {
    const { folioId, charge } = await createOpenFolioWithCharge('INV-RBAC-1');

    // Receptionist denied (403)
    const recRes = await request(app)
      .post(`/api/billing/${folioId}/charges/${charge.id}/reverse`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ reason: 'Guest disputed bill' });
    expect(recRes.status).toBe(403);
    expect(recRes.body.error.code).toBe(ErrorCode.FORBIDDEN);

    // Missing or whitespace reason fails validation (400) for authorized role
    const badReasonRes = await request(app)
      .post(`/api/billing/${folioId}/charges/${charge.id}/reverse`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ reason: '   ' });
    expect(badReasonRes.status).toBe(400);
    expect(badReasonRes.body.error.code).toBe(ErrorCode.VALIDATION_ERROR);

    // Accountant succeeds (201)
    const accRes = await request(app)
      .post(`/api/billing/${folioId}/charges/${charge.id}/reverse`)
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({ reason: 'Duplicate restaurant posting' });
    expect(accRes.status).toBe(201);

    // Hotel Manager & Super Admin succeed on their own charges
    const mgrCase = await createOpenFolioWithCharge('INV-RBAC-2');
    const mgrRes = await request(app)
      .post(`/api/billing/${mgrCase.folioId}/charges/${mgrCase.charge.id}/reverse`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ reason: 'Manager approved adjustment' });
    expect(mgrRes.status).toBe(201);

    const saCase = await createOpenFolioWithCharge('INV-RBAC-3');
    const saRes = await request(app)
      .post(`/api/billing/${saCase.folioId}/charges/${saCase.charge.id}/reverse`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ reason: 'Super Admin audit correction' });
    expect(saRes.status).toBe(201);
  });

  it('reverses charge + child tax lines atomically, leaves original rows unchanged, zeroes net balance, and writes CHARGE_REVERSED audit log', async () => {
    const { folioId, charge, childTax } = await createOpenFolioWithCharge('INV-REV-1', {
      withChildTax: true,
    });
    const hotelToday = todayInHotelTz('Africa/Addis_Ababa');

    const origBefore = await prisma.folioCharge.findUniqueOrThrow({ where: { id: charge.id } });
    const childBefore = await prisma.folioCharge.findUniqueOrThrow({ where: { id: childTax.id } });

    const beforeFolioRes = await request(app)
      .get(`/api/billing/${folioId}`)
      .set('Authorization', `Bearer ${managerToken}`);
    expect(beforeFolioRes.body.data.totalCharges).toBe(1150);
    expect(beforeFolioRes.body.data.balance).toBe(1150);

    const reason = 'Posted to wrong room folio';
    const revRes = await request(app)
      .post(`/api/billing/${folioId}/charges/${charge.id}/reverse`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ reason });

    expect(revRes.status).toBe(201);
    const revData = revRes.body.data;
    expect(revData.chargeType).toBe('FNB');
    expect(revData.description).toMatch(/^Reversal of /);
    expect(revData.reversesChargeId).toBe(charge.id);
    expect(Number(revData.amount)).toBe(-1000);
    expect(revData.quantity).toBe(-2);
    expect(formatDateOnly(revData.businessDate)).toBe(hotelToday);
    expect(revData.childReversals).toHaveLength(1);

    const childRev = revData.childReversals[0];
    expect(childRev.chargeType).toBe('TAX');
    expect(childRev.description).toMatch(/^Reversal of /);
    expect(childRev.reversesChargeId).toBe(childTax.id);
    expect(childRev.parentChargeId).toBe(revData.id);
    expect(Number(childRev.amount)).toBe(-150);
    expect(formatDateOnly(childRev.businessDate)).toBe(hotelToday);

    // Compare original rows BEFORE vs AFTER - every field must be unchanged
    const origAfter = await prisma.folioCharge.findUniqueOrThrow({ where: { id: charge.id } });
    const childAfter = await prisma.folioCharge.findUniqueOrThrow({ where: { id: childTax.id } });
    expect(origAfter).toEqual(origBefore);
    expect(childAfter).toEqual(childBefore);

    // Net ledger effect must be 0
    const afterFolioRes = await request(app)
      .get(`/api/billing/${folioId}`)
      .set('Authorization', `Bearer ${managerToken}`);
    expect(afterFolioRes.body.data.charges).toHaveLength(4);
    expect(afterFolioRes.body.data.totalCharges).toBe(0);
    expect(afterFolioRes.body.data.balance).toBe(0);

    // Audit log CHARGE_REVERSED recorded with reason
    const audit = await prisma.auditLog.findFirst({
      where: {
        action: 'CHARGE_REVERSED',
        entityType: 'FolioCharge',
        entityId: revData.id,
      },
    });
    expect(audit).not.toBeNull();
    expect((audit?.changes as any)?.reason).toBe(reason);
    expect((audit?.changes as any)?.reversesChargeId).toBe(charge.id);
  });

  it('rejects second reversal (409), reversing a reversal (409), and reversing a child already reversed by parent (409)', async () => {
    const { folioId, charge, childTax } = await createOpenFolioWithCharge('INV-409-1', {
      withChildTax: true,
    });

    const firstRev = await request(app)
      .post(`/api/billing/${folioId}/charges/${charge.id}/reverse`)
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({ reason: 'First valid reversal' });
    expect(firstRev.status).toBe(201);
    const reversalId = firstRev.body.data.id;

    // Second reversal of same charge -> 409
    const secondRev = await request(app)
      .post(`/api/billing/${folioId}/charges/${charge.id}/reverse`)
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({ reason: 'Duplicate reversal attempt' });
    expect(secondRev.status).toBe(409);
    expect(secondRev.body.error.code).toBe(ErrorCode.CONFLICT);

    // Reversing a reversal -> 409
    const revOfRev = await request(app)
      .post(`/api/billing/${folioId}/charges/${reversalId}/reverse`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ reason: 'Reverse the reversal' });
    expect(revOfRev.status).toBe(409);
    expect(revOfRev.body.error.code).toBe(ErrorCode.CONFLICT);

    // Child tax line already reversed in same tx -> 409
    const childRevAgain = await request(app)
      .post(`/api/billing/${folioId}/charges/${childTax.id}/reverse`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ reason: 'Double reverse child tax' });
    expect(childRevAgain.status).toBe(409);
    expect(childRevAgain.body.error.code).toBe(ErrorCode.CONFLICT);
  });

  it('concurrent reversal attempts yield exactly one 201 and one 409', async () => {
    const { folioId, charge } = await createOpenFolioWithCharge('INV-CONC-1');

    const [r1, r2] = await Promise.all([
      request(app)
        .post(`/api/billing/${folioId}/charges/${charge.id}/reverse`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ reason: 'Concurrent A' }),
      request(app)
        .post(`/api/billing/${folioId}/charges/${charge.id}/reverse`)
        .set('Authorization', `Bearer ${accountantToken}`)
        .send({ reason: 'Concurrent B' }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const reversalRows = await prisma.folioCharge.findMany({
      where: { reversesChargeId: charge.id },
    });
    expect(reversalRows).toHaveLength(1);
  });

  it('blocks reversing charges on a CLOSED folio (credit notes required after close)', async () => {
    const { folioId, charge } = await createOpenFolioWithCharge('INV-CLOSED-1');

    const payRes = await request(app)
      .post(`/api/billing/${folioId}/payments`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ amount: 1000, method: 'CASH' });
    expect(payRes.status).toBe(201);

    const closeRes = await request(app)
      .post(`/api/billing/${folioId}/close`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({});
    expect(closeRes.status).toBe(200);
    expect(closeRes.body.data.status).toBe('CLOSED');

    const closedRev = await request(app)
      .post(`/api/billing/${folioId}/charges/${charge.id}/reverse`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ reason: 'Post-close reversal attempt' });
    expect(closedRev.status).toBe(409);
    expect(closedRev.body.error.message).toMatch(/closed folio/i);
    expect(closedRev.body.error.message).toMatch(/credit notes/i);
  });

  it('direct SQL UPDATE of amount on folio_charges is rejected by the F2 immutability trigger', async () => {
    const { charge } = await createOpenFolioWithCharge('INV-SQL-1');

    let sqlError: any = null;
    try {
      await prisma.$executeRawUnsafe(
        `UPDATE folio_charges SET amount = 1.00 WHERE id = $1`,
        charge.id
      );
    } catch (err: any) {
      sqlError = err;
    }

    expect(sqlError).not.toBeNull();
    expect(String(sqlError.message)).toContain(
      'Cannot modify immutable financial columns on folio_charges table'
    );
  });
});
