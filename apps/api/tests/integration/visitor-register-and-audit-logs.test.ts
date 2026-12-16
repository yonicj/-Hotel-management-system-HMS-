import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { ROLES } from '@ehms/config';
import { addCalendarDays, todayInHotelTz } from '@ehms/utils';
import { createApp } from '../../src/app';
import { prisma } from '../../src/config/database';
import {
  resetTestData,
  seedTestBaseline,
  createUser,
  createRoom,
  createGuest,
  loginAs,
} from '../helpers';

const app = createApp();

describe('Visitor Register & Super Admin Audit Logs Tests', () => {
  let hotelId: string;
  let hotelBId: string;

  let superAdminToken: string;
  let managerToken: string;
  let accountantToken: string;
  let receptionistToken: string;
  let housekeeperToken: string;
  let generalStaffToken: string;

  let managerId: string;
  let accountantId: string;
  let superAdminId: string;

  let todayStr: string;
  let checkInStr: string;
  let checkOutStr: string;

  beforeAll(async () => {
    await resetTestData();
    const { hotel } = await seedTestBaseline();
    hotelId = hotel.id;

    todayStr = todayInHotelTz('Africa/Addis_Ababa');
    checkInStr = addCalendarDays(todayStr, -1);
    checkOutStr = addCalendarDays(todayStr, 2);

    const [sup, mgr, acc, rec, hk, gs] = await Promise.all([
      createUser(ROLES.SUPER_ADMIN, { hotelId }),
      createUser(ROLES.HOTEL_MANAGER, { hotelId }),
      createUser(ROLES.ACCOUNTANT, { hotelId }),
      createUser(ROLES.RECEPTIONIST, { hotelId }),
      createUser(ROLES.HOUSEKEEPER, { hotelId }),
      createUser(ROLES.GENERAL_STAFF, { hotelId }),
    ]);
    superAdminId = sup.id;
    managerId = mgr.id;
    accountantId = acc.id;

    [
      superAdminToken,
      managerToken,
      accountantToken,
      receptionistToken,
      housekeeperToken,
      generalStaffToken,
    ] = await Promise.all([
      loginAs(ROLES.SUPER_ADMIN, { email: sup.email, password: sup.plainPassword }),
      loginAs(ROLES.HOTEL_MANAGER, { email: mgr.email, password: mgr.plainPassword }),
      loginAs(ROLES.ACCOUNTANT, { email: acc.email, password: acc.plainPassword }),
      loginAs(ROLES.RECEPTIONIST, { email: rec.email, password: rec.plainPassword }),
      loginAs(ROLES.HOUSEKEEPER, { email: hk.email, password: hk.plainPassword }),
      loginAs(ROLES.GENERAL_STAFF, { email: gs.email, password: gs.plainPassword }),
    ]);

    // Hotel B for isolation
    const hotelB = await prisma.hotel.create({
      data: {
        name: 'Hotel B Privacy',
        address: 'Kazanchis',
        city: 'Addis Ababa',
        country: 'Ethiopia',
        phone: '+251110000111',
        email: 'privacy-b@hotel.test',
      },
    });
    hotelBId = hotelB.id;
    const roomB = await createRoom({ hotelId: hotelBId, roomNumber: 'VR-B1', status: 'OCCUPIED' });
    const guestB = await createGuest({
      firstName: 'Hidden',
      lastName: 'GuestB',
      phone: '+251922000111',
      idType: 'PASSPORT',
      idNumber: 'SECRET-B-999',
      nationality: 'Kenyan',
    });
    const resB = await prisma.reservation.create({
      data: {
        hotelId: hotelBId,
        roomTypeId: roomB.roomTypeId,
        roomId: roomB.id,
        confirmationNumber: 'VR-HTB-1',
        checkInDate: new Date(`${checkInStr}T00:00:00.000Z`),
        checkOutDate: new Date(`${checkOutStr}T00:00:00.000Z`),
        status: 'CHECKED_IN',
        source: 'WALK_IN',
        totalAmount: 2000,
        createdBy: superAdminId,
        reservationGuests: { create: { guestId: guestB.id, isPrimary: true } },
      },
    });
    await prisma.auditLog.create({
      data: {
        hotelId: hotelBId,
        userId: superAdminId,
        action: 'HOTEL_B_ACTION',
        entityType: 'Reservation',
        entityId: resB.id,
        changes: { after: { secret: 'hotelB' } },
      },
    });

    // Hotel A room + CHECKED_IN stay with Primary AND Companion guests
    const roomA = await createRoom({ hotelId, roomNumber: 'VR-201', status: 'OCCUPIED' });
    const primaryGuest = await createGuest({
      firstName: 'Mekdes',
      lastName: 'Alemu',
      phone: '+251911223344',
      idType: 'PASSPORT',
      idNumber: 'ET-PASS-998877',
      nationality: 'Ethiopian',
    });
    const companionGuest = await createGuest({
      firstName: 'Jonas',
      lastName: 'Tadesse',
      phone: '+251911223355',
      idType: 'NATIONAL_ID',
      idNumber: 'FAYDA-4455123',
      nationality: 'Ethiopian',
    });

    await prisma.reservation.create({
      data: {
        hotelId,
        roomTypeId: roomA.roomTypeId,
        roomId: roomA.id,
        confirmationNumber: 'VR-HTA-1',
        checkInDate: new Date(`${checkInStr}T00:00:00.000Z`),
        checkOutDate: new Date(`${checkOutStr}T00:00:00.000Z`),
        actualCheckIn: new Date(`${checkInStr}T14:30:00.000Z`),
        status: 'CHECKED_IN',
        source: 'WALK_IN',
        totalAmount: 6000,
        createdBy: managerId,
        reservationGuests: {
          create: [
            { guestId: primaryGuest.id, isPrimary: true },
            { guestId: companionGuest.id, isPrimary: false },
          ],
        },
      },
    });

    // Cancelled reservation in same date range must NOT appear in visitor register
    const cancelledRoom = await createRoom({
      hotelId,
      roomTypeId: roomA.roomTypeId,
      floorId: roomA.floorId,
      roomNumber: 'VR-202',
      status: 'AVAILABLE',
    });
    await prisma.reservation.create({
      data: {
        hotelId,
        roomTypeId: roomA.roomTypeId,
        roomId: cancelledRoom.id,
        confirmationNumber: 'VR-CANCELLED',
        checkInDate: new Date(`${checkInStr}T00:00:00.000Z`),
        checkOutDate: new Date(`${checkOutStr}T00:00:00.000Z`),
        status: 'CANCELLED',
        cancelReason: 'Guest cancelled',
        totalAmount: 2000,
        createdBy: managerId,
        reservationGuests: { create: { guestId: primaryGuest.id, isPrimary: true } },
      },
    });
  });

  afterAll(async () => {
    await resetTestData();
  });

  it('1. Lists primary & companion guests, masks ID numbers by role/permission, never claims police/immigration reporting, and audit logs exports + unmasked views', async () => {
    // Unauthorized roles receive 403
    for (const token of [receptionistToken, housekeeperToken, generalStaffToken]) {
      const deny = await request(app)
        .get(`/api/reports/visitor-register?from=${checkInStr}&to=${checkOutStr}`)
        .set('Authorization', `Bearer ${token}`);
      expect(deny.status).toBe(403);
    }

    // Accountant has reports:read WITHOUT reports:visitor_register_full -> masked JSON view (last 3 chars visible)
    const maskedRes = await request(app)
      .get(`/api/reports/visitor-register?from=${checkInStr}&to=${checkOutStr}`)
      .set('Authorization', `Bearer ${accountantToken}`);
    expect(maskedRes.status).toBe(200);
    const maskedData = maskedRes.body.data;
    expect(maskedData.unmasked).toBe(false);
    expect(maskedData.regulatoryNotice).toContain('Addis Ababa lodging regulation');
    expect(maskedData.regulatoryNotice.toLowerCase()).toContain('does not perform police or immigration reporting');
    // Only Primary + Companion for Hotel A (excludes Hotel B and Cancelled reservation)
    expect(maskedData.entries).toHaveLength(2);

    const primaryMasked = maskedData.entries.find((e: any) => e.isPrimary === true);
    const companionMasked = maskedData.entries.find((e: any) => e.isPrimary === false);
    expect(primaryMasked).toMatchObject({
      fullName: 'Mekdes Alemu',
      nationality: 'Ethiopian',
      idType: 'PASSPORT',
      idNumber: '***********877',
      idNumberMasked: true,
      roomNumber: 'VR-201',
      arrivalDate: checkInStr,
      departureDate: checkOutStr,
    });
    expect(companionMasked).toMatchObject({
      fullName: 'Jonas Tadesse',
      nationality: 'Ethiopian',
      idType: 'NATIONAL_ID',
      idNumber: '**********123',
      idNumberMasked: true,
      roomNumber: 'VR-201',
    });

    // Masked JSON view should NOT create VISITOR_REGISTER_UNMASKED_VIEW audit log
    const unmaskedLogsBefore = await prisma.auditLog.count({
      where: {
        hotelId,
        action: { in: ['VISITOR_REGISTER_UNMASKED_VIEW', 'VISITOR_REGISTER_EXPORTED'] },
      },
    });
    expect(unmaskedLogsBefore).toBe(0);

    // Accountant CSV export IS audit logged and keeps IDs masked in CSV
    const maskedCsvRes = await request(app)
      .get(`/api/reports/visitor-register?from=${checkInStr}&to=${checkOutStr}&format=csv`)
      .set('Authorization', `Bearer ${accountantToken}`);
    expect(maskedCsvRes.status).toBe(200);
    expect(maskedCsvRes.headers['content-type']).toContain('text/csv');
    expect(maskedCsvRes.text).toContain('***********877');
    expect(maskedCsvRes.text).not.toContain('ET-PASS-998877');

    const exportLog1 = await prisma.auditLog.findFirst({
      where: { hotelId, userId: accountantId, action: 'VISITOR_REGISTER_EXPORTED' },
    });
    expect(exportLog1).toBeTruthy();
    expect((exportLog1!.changes as any).unmasked).toBe(false);
    expect((exportLog1!.changes as any).format).toBe('csv');

    // Hotel Manager has reports:visitor_register_full -> unmasked IDs AND audit logged
    const managerJsonRes = await request(app)
      .get(`/api/reports/visitor-register?from=${checkInStr}&to=${checkOutStr}`)
      .set('Authorization', `Bearer ${managerToken}`);
    expect(managerJsonRes.status).toBe(200);
    expect(managerJsonRes.body.data.unmasked).toBe(true);
    expect(managerJsonRes.body.data.entries.map((e: any) => e.idNumber).sort()).toEqual([
      'ET-PASS-998877',
      'FAYDA-4455123',
    ]);

    const unmaskedViewLog = await prisma.auditLog.findFirst({
      where: { hotelId, userId: managerId, action: 'VISITOR_REGISTER_UNMASKED_VIEW' },
    });
    expect(unmaskedViewLog).toBeTruthy();
    expect((unmaskedViewLog!.changes as any).unmasked).toBe(true);

    // Granting reports:read + reports:visitor_register_full dynamically to General Staff unlocks unmasked view
    const generalStaffRole = await prisma.role.findFirstOrThrow({
      where: { name: ROLES.GENERAL_STAFF },
    });
    const [readPerm, fullPerm] = await Promise.all([
      prisma.permission.findUniqueOrThrow({ where: { resource_action: { resource: 'reports', action: 'read' } } }),
      prisma.permission.findUniqueOrThrow({ where: { resource_action: { resource: 'reports', action: 'visitor_register_full' } } }),
    ]);
    await request(app)
      .put(`/api/roles/${generalStaffRole.id}/permissions`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ permissionIds: [readPerm.id, fullPerm.id] });

    const gsCsvRes = await request(app)
      .get(`/api/reports/visitor-register?from=${checkInStr}&to=${checkOutStr}&format=csv`)
      .set('Authorization', `Bearer ${generalStaffToken}`);
    expect(gsCsvRes.status).toBe(200);
    expect(gsCsvRes.text).toContain('ET-PASS-998877');
    expect(gsCsvRes.text).toContain('FAYDA-4455123');

    // Audit log recorded for General Staff CSV export too
    const gsExportLog = await prisma.auditLog.findFirst({
      where: { hotelId, action: 'VISITOR_REGISTER_EXPORTED', changes: { path: ['unmasked'], equals: true } },
    });
    expect(gsExportLog).toBeTruthy();
  });

  it('2. Restricts GET /api/audit-logs to Super Admin only (403 for all others), exposes before/after JSON, supports filters/pagination/CSV & isolates hotels', async () => {
    // Every non-Super Admin role receives 403 on GET /api/audit-logs and CSV export
    for (const token of [
      managerToken,
      accountantToken,
      receptionistToken,
      housekeeperToken,
      generalStaffToken,
    ]) {
      const denyList = await request(app)
        .get('/api/audit-logs')
        .set('Authorization', `Bearer ${token}`);
      expect(denyList.status).toBe(403);

      const denyCsv = await request(app)
        .get('/api/audit-logs?format=csv')
        .set('Authorization', `Bearer ${token}`);
      expect(denyCsv.status).toBe(403);
    }

    // Trigger a HOTEL_UPDATED audit log with explicit before & after JSON
    const hotelPatch = await request(app)
      .patch('/api/hotel')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ checkInTime: '15:00' });
    expect(hotelPatch.status).toBe(200);

    // Super Admin can read & filter by action, entityType, userId, date range, and paginate
    const actionFiltered = await request(app)
      .get(`/api/audit-logs?action=HOTEL_UPDATED&entityType=Hotel&userId=${managerId}&from=${todayStr}&to=${todayStr}`)
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(actionFiltered.status).toBe(200);
    expect(actionFiltered.body.data.length).toBeGreaterThanOrEqual(1);
    const hotelLog = actionFiltered.body.data[0];
    expect(hotelLog.action).toBe('HOTEL_UPDATED');
    expect(hotelLog.before).toBeTruthy();
    expect(hotelLog.after).toMatchObject({ checkInTime: '15:00' });

    // Date filter before today returns 0 entries
    const oldDate = addCalendarDays(todayStr, -10);
    const emptyRange = await request(app)
      .get(`/api/audit-logs?from=${oldDate}&to=${oldDate}`)
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(emptyRange.status).toBe(200);
    expect(emptyRange.body.data).toHaveLength(0);

    // Invalid date range rejected with 400
    const badRange = await request(app)
      .get(`/api/audit-logs?from=${todayStr}&to=${oldDate}`)
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(badRange.status).toBe(400);

    // Pagination works cleanly
    const page1 = await request(app)
      .get('/api/audit-logs?page=1&limit=2')
      .set('Authorization', `Bearer ${superAdminToken}`);
    const page2 = await request(app)
      .get('/api/audit-logs?page=2&limit=2')
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(page1.status).toBe(200);
    expect(page2.status).toBe(200);
    expect(page1.body.data).toHaveLength(2);
    expect(page1.body.pagination.limit).toBe(2);
    expect(page1.body.pagination.total).toBeGreaterThan(2);
    const page1Ids = new Set(page1.body.data.map((r: any) => r.id));
    for (const row of page2.body.data) {
      expect(page1Ids.has(row.id)).toBe(false);
    }

    // Never leaks Hotel B logs
    const allLogs = await request(app)
      .get('/api/audit-logs?action=HOTEL_B_ACTION')
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(allLogs.status).toBe(200);
    expect(allLogs.body.data).toHaveLength(0);

    // CSV export includes Before JSON & After JSON
    const csvRes = await request(app)
      .get(`/api/audit-logs?action=HOTEL_UPDATED&format=csv`)
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.text).toContain('Before JSON,After JSON');
    expect(csvRes.text).toContain('HOTEL_UPDATED');
    expect(csvRes.text).toContain('15:00');
  });
});
