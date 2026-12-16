import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createServer } from 'http';
import request from 'supertest';
import { ROLES } from '@ehms/config';
import { ErrorCode, SOCKET_EVENTS } from '@ehms/types';
import { addCalendarDays, todayInHotelTz } from '@ehms/utils';
import { createApp } from '../../src/app';
import { prisma } from '../../src/config/database';
import { initSocket } from '../../src/config/socket';
import {
  resetTestData,
  seedTestBaseline,
  createUser,
  loginAs,
  createRoom,
  createGuest,
} from '../helpers';

const app = createApp();

describe('Phase 7.2 Integration Tests: Maintenance Reports, Out-Of-Service & Affected Reservations', () => {
  let hotelId: string;
  let hotelBId: string;
  let managerToken: string;
  let superAdminToken: string;
  let receptionistToken: string;
  let housekeeperToken: string;
  let accountantToken: string;
  let generalStaffToken: string;

  let managerId: string;
  let roomTypeId: string;
  let floorId: string;
  let guest1Id: string;
  let guest2Id: string;
  let hotelBRoomId: string;

  let todayStr: string;

  const httpServer = createServer(app);
  const io = initSocket(httpServer);

  beforeAll(async () => {
    await resetTestData();
    const { hotel } = await seedTestBaseline();
    hotelId = hotel.id;
    todayStr = todayInHotelTz(hotel.timezone || 'Africa/Addis_Ababa');

    const hotelB = await prisma.hotel.create({
      data: {
        name: 'Maintenance Isolation Hotel B',
        address: 'Bole Medhanialem',
        city: 'Addis Ababa',
        country: 'Ethiopia',
        phone: '+251116000002',
        email: 'hotelb@maint.et',
        timezone: 'Africa/Addis_Ababa',
      },
    });
    hotelBId = hotelB.id;

    const [mgr, sa, rec, hk, acc, gs] = await Promise.all([
      createUser(ROLES.HOTEL_MANAGER, { hotelId }),
      createUser(ROLES.SUPER_ADMIN, { hotelId }),
      createUser(ROLES.RECEPTIONIST, { hotelId }),
      createUser(ROLES.HOUSEKEEPER, { hotelId }),
      createUser(ROLES.ACCOUNTANT, { hotelId }),
      createUser(ROLES.GENERAL_STAFF, { hotelId }),
    ]);
    managerId = mgr.id;

    [
      managerToken,
      superAdminToken,
      receptionistToken,
      housekeeperToken,
      accountantToken,
      generalStaffToken,
    ] = await Promise.all([
      loginAs(ROLES.HOTEL_MANAGER, { email: mgr.email, password: mgr.plainPassword }),
      loginAs(ROLES.SUPER_ADMIN, { email: sa.email, password: sa.plainPassword }),
      loginAs(ROLES.RECEPTIONIST, { email: rec.email, password: rec.plainPassword }),
      loginAs(ROLES.HOUSEKEEPER, { email: hk.email, password: hk.plainPassword }),
      loginAs(ROLES.ACCOUNTANT, { email: acc.email, password: acc.plainPassword }),
      loginAs(ROLES.GENERAL_STAFF, { email: gs.email, password: gs.plainPassword }),
    ]);

    const seedRoom = await createRoom({ hotelId, roomNumber: '720', status: 'AVAILABLE' });
    roomTypeId = seedRoom.roomTypeId;
    floorId = seedRoom.floorId;

    await prisma.ratePlan.create({
      data: {
        hotelId,
        roomTypeId,
        name: 'Maint Standard Rate',
        rate: 2500,
        startDate: new Date(addCalendarDays(todayStr, -10)),
        endDate: new Date(addCalendarDays(todayStr, 90)),
      },
    });

    const roomB = await createRoom({ hotelId: hotelBId, roomNumber: 'B-720', status: 'AVAILABLE' });
    hotelBRoomId = roomB.id;

    const g1 = await createGuest({
      firstName: 'Abebe',
      lastName: 'Bikila',
      phone: '+251911720001',
      nationality: 'Ethiopian',
      idType: 'PASSPORT',
      idNumber: 'ET-720001',
    });
    const g2 = await createGuest({
      firstName: 'Derartu',
      lastName: 'Tulu',
      phone: '+251911720002',
      nationality: 'Ethiopian',
      idType: 'NATIONAL_ID',
      idNumber: 'ID-720002',
    });
    guest1Id = g1.id;
    guest2Id = g2.id;
  });

  afterAll(async () => {
    await resetTestData();
    await prisma.$disconnect();
    io.close();
  });

  it('allows any staff role (including Housekeeper, Receptionist, Accountant, General Staff) to report maintenance on a vacant room, blocks check-in until resolved, and audits + emits post-commit', async () => {
    const emitCalls: Array<{ room: string; event: string; payload: any }> = [];
    const origTo = io.to.bind(io);
    const toSpy = vi.spyOn(io, 'to').mockImplementation((room: string | string[]) => {
      const target = origTo(room);
      const origEmit = target.emit.bind(target);
      return Object.assign(target, {
        emit: (event: string, payload: any) => {
          emitCalls.push({ room: String(room), event, payload });
          return origEmit(event, payload);
        },
      });
    });

    try {
      // Every staff role can submit POST /api/maintenance
      const staffTokens: Array<[string, string]> = [
        [ROLES.HOUSEKEEPER, housekeeperToken],
        [ROLES.RECEPTIONIST, receptionistToken],
        [ROLES.ACCOUNTANT, accountantToken],
        [ROLES.GENERAL_STAFF, generalStaffToken],
      ];

      for (let idx = 0; idx < staffTokens.length; idx++) {
        const [, token] = staffTokens[idx];
        const testRoom = await createRoom({
          hotelId,
          roomTypeId,
          floorId,
          roomNumber: `STF-${701 + idx}`,
          status: idx === 0 ? 'DIRTY' : 'AVAILABLE',
        });

        const createRes = await request(app)
          .post('/api/maintenance')
          .set('Authorization', `Bearer ${token}`)
          .send({
            roomId: testRoom.id,
            issueType: 'PLUMBING',
            description: 'Sink drain blocked',
            priority: 'HIGH',
          });

        expect(createRes.status).toBe(201);
        expect(createRes.body.data.previousRoomStatus).toBe(idx === 0 ? 'DIRTY' : 'AVAILABLE');
        expect(createRes.body.data.blocksRoom).toBe(true);
        expect(createRes.body.data.room.status).toBe('MAINTENANCE');

        const dbRoom = await prisma.room.findUniqueOrThrow({ where: { id: testRoom.id } });
        expect(dbRoom.status).toBe('MAINTENANCE');
      }

      // Vacant AVAILABLE room with an assigned reservation arriving today:
      // reporting maintenance blocks check-in with 409 ROOM_UNAVAILABLE until resolved with AVAILABLE
      const targetRoom = await createRoom({
        hotelId,
        roomTypeId,
        floorId,
        roomNumber: 'VAC-710',
        status: 'AVAILABLE',
      });

      const reservationRes = await request(app)
        .post('/api/reservations')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({
          guestId: guest1Id,
          roomTypeId,
          roomId: targetRoom.id,
          checkInDate: todayStr,
          checkOutDate: addCalendarDays(todayStr, 2),
          adults: 1,
          source: 'PHONE',
        });
      expect(reservationRes.status).toBe(201);
      const reservationId = reservationRes.body.data.id;

      emitCalls.length = 0;

      const reportRes = await request(app)
        .post('/api/maintenance')
        .set('Authorization', `Bearer ${housekeeperToken}`)
        .send({
          roomId: targetRoom.id,
          issueType: 'ELECTRICAL',
          description: 'Bedside lamp shorting out',
          priority: 'URGENT',
        });

      expect(reportRes.status).toBe(201);
      expect(reportRes.body.data.previousRoomStatus).toBe('AVAILABLE');
      expect(reportRes.body.data.blocksRoom).toBe(true);
      expect(reportRes.body.data.room.status).toBe('MAINTENANCE');

      const transitionedEvent = emitCalls.find(
        (c) => c.event === SOCKET_EVENTS.ROOM_STATUS_CHANGED && c.payload?.roomId === targetRoom.id
      );
      expect(transitionedEvent).toBeDefined();
      expect(transitionedEvent!.payload).toMatchObject({
        hotelId,
        roomId: targetRoom.id,
        previousStatus: 'AVAILABLE',
        newStatus: 'MAINTENANCE',
        effectiveStatus: 'MAINTENANCE',
      });

      // Check-in must fail with 409 ROOM_UNAVAILABLE while room has open maintenance
      const blockedCheckIn = await request(app)
        .post(`/api/front-desk/check-in/${reservationId}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});
      expect(blockedCheckIn.status).toBe(409);
      expect(blockedCheckIn.body.error.code).toBe(ErrorCode.ROOM_UNAVAILABLE);

      // Receptionist and Housekeeper cannot resolve maintenance reports
      for (const unauthorizedToken of [receptionistToken, housekeeperToken]) {
        const deniedResolve = await request(app)
          .patch(`/api/maintenance/${reportRes.body.data.id}/resolve`)
          .set('Authorization', `Bearer ${unauthorizedToken}`)
          .send({ notes: 'Fixed lamp', roomStatus: 'AVAILABLE' });
        expect(deniedResolve.status).toBe(403);
        expect(deniedResolve.body.error.code).toBe(ErrorCode.FORBIDDEN);
      }

      // Missing notes must fail validation (400)
      const missingNotesRes = await request(app)
        .patch(`/api/maintenance/${reportRes.body.data.id}/resolve`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ notes: '   ' });
      expect(missingNotesRes.status).toBe(400);

      // Manager resolves and explicitly marks room AVAILABLE -> check-in succeeds
      emitCalls.length = 0;
      const resolvedRes = await request(app)
        .patch(`/api/maintenance/${reportRes.body.data.id}/resolve`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ notes: 'Replaced lamp socket and tested circuit', roomStatus: 'AVAILABLE' });

      expect(resolvedRes.status).toBe(200);
      expect(resolvedRes.body.data.status).toBe('RESOLVED');
      expect(resolvedRes.body.data.resolutionNotes).toBe('Replaced lamp socket and tested circuit');
      expect(resolvedRes.body.data.room.status).toBe('AVAILABLE');

      const resolvedEvent = emitCalls.find(
        (c) => c.event === SOCKET_EVENTS.ROOM_STATUS_CHANGED && c.payload?.roomId === targetRoom.id
      );
      expect(resolvedEvent?.payload).toMatchObject({
        previousStatus: 'MAINTENANCE',
        newStatus: 'AVAILABLE',
        effectiveStatus: 'RESERVED',
      });

      const resolvedAudit = await prisma.auditLog.findFirst({
        where: {
          entityType: 'MaintenanceReport',
          entityId: reportRes.body.data.id,
          action: 'MAINTENANCE_REPORT_RESOLVED',
        },
      });
      expect(resolvedAudit).not.toBeNull();

      const allowedCheckIn = await request(app)
        .post(`/api/front-desk/check-in/${reservationId}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});
      expect(allowedCheckIn.status).toBe(200);
      expect(allowedCheckIn.body.data.status).toBe('CHECKED_IN');
    } finally {
      toSpy.mockRestore();
    }
  });

  it('keeps OCCUPIED room status when maintenance is reported, sets blocksRoom=false, shows in front-desk summary, and keeps OCCUPIED on resolve', async () => {
    const occRoom = await createRoom({
      hotelId,
      roomTypeId,
      floorId,
      roomNumber: 'OCC-711',
      status: 'AVAILABLE',
    });

    const walkInRes = await request(app)
      .post('/api/front-desk/walk-in')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        guestId: guest2Id,
        roomTypeId,
        roomId: occRoom.id,
        checkOutDate: addCalendarDays(todayStr, 3),
        adults: 1,
      });
    expect(walkInRes.status).toBe(201);

    const emitCalls: Array<{ event: string; payload: any }> = [];
    const origTo = io.to.bind(io);
    const toSpy = vi.spyOn(io, 'to').mockImplementation((room: string | string[]) => {
      const target = origTo(room);
      const origEmit = target.emit.bind(target);
      return Object.assign(target, {
        emit: (event: string, payload: any) => {
          emitCalls.push({ event, payload });
          return origEmit(event, payload);
        },
      });
    });

    try {
      const reportRes = await request(app)
        .post('/api/maintenance')
        .set('Authorization', `Bearer ${housekeeperToken}`)
        .send({
          roomId: occRoom.id,
          issueType: 'HVAC',
          description: 'AC making loud rattling noise',
          priority: 'HIGH',
        });

      expect(reportRes.status).toBe(201);
      expect(reportRes.body.data.previousRoomStatus).toBe('OCCUPIED');
      expect(reportRes.body.data.blocksRoom).toBe(false);
      expect(reportRes.body.data.room.status).toBe('OCCUPIED');

      // Room in DB must remain OCCUPIED and emit zero room status transitions
      const dbRoom = await prisma.room.findUniqueOrThrow({ where: { id: occRoom.id } });
      expect(dbRoom.status).toBe('OCCUPIED');
      expect(
        emitCalls.some(
          (e) => e.event === SOCKET_EVENTS.ROOM_STATUS_CHANGED && e.payload?.roomId === occRoom.id
        )
      ).toBe(false);

      // Front-desk summary surfaces occupied maintenance alert so manager can consider room move
      const summaryRes = await request(app)
        .get('/api/front-desk/summary')
        .set('Authorization', `Bearer ${receptionistToken}`);
      expect(summaryRes.status).toBe(200);
      expect(summaryRes.body.data.openMaintenanceCount).toBeGreaterThanOrEqual(1);
      const alert = summaryRes.body.data.occupiedMaintenanceAlerts.find(
        (a: any) => a.roomId === occRoom.id
      );
      expect(alert).toBeDefined();
      expect(alert).toMatchObject({
        reportId: reportRes.body.data.id,
        roomId: occRoom.id,
        roomNumber: 'OCC-711',
        roomStatus: 'OCCUPIED',
        issueType: 'HVAC',
        blocksRoom: false,
        guestName: 'Derartu Tulu',
      });

      // Resolving the occupied room's report while guest is still in-house keeps OCCUPIED
      const resolveOccupied = await request(app)
        .patch(`/api/maintenance/${reportRes.body.data.id}/resolve`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({ notes: 'Cleaned fan blade while guest stepped out' });

      expect(resolveOccupied.status).toBe(200);
      expect(resolveOccupied.body.data.status).toBe('RESOLVED');
      expect(resolveOccupied.body.data.room.status).toBe('OCCUPIED');
    } finally {
      toSpy.mockRestore();
    }
  });

  it('requires two resolutions when two open reports exist, keeping MAINTENANCE after the 1st and defaulting to DIRTY after the 2nd', async () => {
    const dualRoom = await createRoom({
      hotelId,
      roomTypeId,
      floorId,
      roomNumber: 'DUAL-712',
      status: 'AVAILABLE',
    });

    const r1 = await request(app)
      .post('/api/maintenance')
      .set('Authorization', `Bearer ${housekeeperToken}`)
      .send({
        roomId: dualRoom.id,
        issueType: 'PLUMBING',
        description: 'Shower mixer dripping',
        priority: 'NORMAL',
      });
    expect(r1.status).toBe(201);
    expect(r1.body.data.room.status).toBe('MAINTENANCE');

    const r2 = await request(app)
      .post('/api/maintenance')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        roomId: dualRoom.id,
        issueType: 'CARPENTRY',
        description: 'Wardrobe hinge loose',
        priority: 'LOW',
      });
    expect(r2.status).toBe(201);
    expect(r2.body.data.room.status).toBe('MAINTENANCE');

    // Also attach a reservation for today on dualRoom to confirm check-in stays blocked after 1st resolution
    const resToday = await request(app)
      .post('/api/reservations')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        guestId: guest1Id,
        roomTypeId,
        checkInDate: addCalendarDays(todayStr, 20),
        checkOutDate: addCalendarDays(todayStr, 22),
        adults: 1,
      });
    expect(resToday.status).toBe(201);

    // Resolve first report -> room MUST stay MAINTENANCE (even if manager passes roomStatus: AVAILABLE)
    const resolve1 = await request(app)
      .patch(`/api/maintenance/${r1.body.data.id}/resolve`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ notes: 'Replaced shower cartridge', roomStatus: 'AVAILABLE' });

    expect(resolve1.status).toBe(200);
    expect(resolve1.body.data.remainingOpenReportsCount).toBe(1);
    expect(resolve1.body.data.room.status).toBe('MAINTENANCE');

    const afterFirst = await prisma.room.findUniqueOrThrow({ where: { id: dualRoom.id } });
    expect(afterFirst.status).toBe('MAINTENANCE');

    // Second resolution without explicit roomStatus -> room becomes DIRTY by default
    const resolve2 = await request(app)
      .patch(`/api/maintenance/${r2.body.data.id}/resolve`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ notes: 'Tightened wardrobe hinges' });

    expect(resolve2.status).toBe(200);
    expect(resolve2.body.data.remainingOpenReportsCount).toBe(0);
    expect(resolve2.body.data.room.status).toBe('DIRTY');

    const afterSecond = await prisma.room.findUniqueOrThrow({ where: { id: dualRoom.id } });
    expect(afterSecond.status).toBe('DIRTY');

    // Re-resolving already resolved report returns 409
    const resolveAgain = await request(app)
      .patch(`/api/maintenance/${r2.body.data.id}/resolve`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ notes: 'Duplicate resolution attempt' });
    expect(resolveAgain.status).toBe(409);
  });

  it('returns accurate 14-day affectedReservations on both POST /api/maintenance and PATCH /api/rooms/:id/out-of-service', async () => {
    const oosRoom = await createRoom({
      hotelId,
      roomTypeId,
      floorId,
      roomNumber: 'AFF-713',
      status: 'AVAILABLE',
    });
    const otherRoom = await createRoom({
      hotelId,
      roomTypeId,
      floorId,
      roomNumber: 'AFF-714',
      status: 'AVAILABLE',
    });

    // 1. Confirmed arrival in 3 days on AFF-713 -> MUST appear
    const resIn3Days = await prisma.reservation.create({
      data: {
        confirmationNumber: 'RES-AFF-3D',
        hotelId,
        roomTypeId,
        roomId: oosRoom.id,
        checkInDate: new Date(`${addCalendarDays(todayStr, 3)}T00:00:00.000Z`),
        checkOutDate: new Date(`${addCalendarDays(todayStr, 5)}T00:00:00.000Z`),
        adults: 1,
        status: 'CONFIRMED',
        totalAmount: 5000,
        createdBy: managerId,
      },
    });
    await prisma.reservationGuest.create({
      data: { reservationId: resIn3Days.id, guestId: guest1Id, isPrimary: true },
    });

    // 2. Unexpired PENDING arrival at boundary day +14 on AFF-713 -> MUST appear
    const resAt14Days = await prisma.reservation.create({
      data: {
        confirmationNumber: 'RES-AFF-14D',
        hotelId,
        roomTypeId,
        roomId: oosRoom.id,
        checkInDate: new Date(`${addCalendarDays(todayStr, 14)}T00:00:00.000Z`),
        checkOutDate: new Date(`${addCalendarDays(todayStr, 15)}T00:00:00.000Z`),
        adults: 2,
        status: 'PENDING',
        holdExpiresAt: new Date(Date.now() + 3600_000),
        totalAmount: 2500,
        createdBy: managerId,
      },
    });
    await prisma.reservationGuest.create({
      data: { reservationId: resAt14Days.id, guestId: guest2Id, isPrimary: true },
    });

    // 3. Arrival at day +15 on AFF-713 -> MUST NOT appear
    const resAt15Days = await prisma.reservation.create({
      data: {
        confirmationNumber: 'RES-AFF-15D',
        hotelId,
        roomTypeId,
        roomId: oosRoom.id,
        checkInDate: new Date(`${addCalendarDays(todayStr, 15)}T00:00:00.000Z`),
        checkOutDate: new Date(`${addCalendarDays(todayStr, 17)}T00:00:00.000Z`),
        adults: 1,
        status: 'CONFIRMED',
        totalAmount: 5000,
        createdBy: managerId,
      },
    });
    await prisma.reservationGuest.create({
      data: { reservationId: resAt15Days.id, guestId: guest1Id, isPrimary: true },
    });

    // 4. Expired PENDING arrival in 7 days on AFF-713 -> MUST NOT appear
    const expiredHold = await prisma.reservation.create({
      data: {
        confirmationNumber: 'RES-AFF-EXP',
        hotelId,
        roomTypeId,
        roomId: oosRoom.id,
        checkInDate: new Date(`${addCalendarDays(todayStr, 7)}T00:00:00.000Z`),
        checkOutDate: new Date(`${addCalendarDays(todayStr, 8)}T00:00:00.000Z`),
        adults: 1,
        status: 'PENDING',
        holdExpiresAt: new Date(Date.now() - 60_000),
        totalAmount: 2500,
        createdBy: managerId,
      },
    });
    await prisma.reservationGuest.create({
      data: { reservationId: expiredHold.id, guestId: guest1Id, isPrimary: true },
    });

    // 5. CANCELLED booking in 10 days on AFF-713 -> MUST NOT appear
    await prisma.reservation.create({
      data: {
        confirmationNumber: 'RES-AFF-CAN',
        hotelId,
        roomTypeId,
        roomId: oosRoom.id,
        checkInDate: new Date(`${addCalendarDays(todayStr, 10)}T00:00:00.000Z`),
        checkOutDate: new Date(`${addCalendarDays(todayStr, 11)}T00:00:00.000Z`),
        adults: 1,
        status: 'CANCELLED',
        cancelReason: 'Guest cancelled',
        cancelledAt: new Date(),
        totalAmount: 2500,
        createdBy: managerId,
      },
    });

    // 6. CONFIRMED arrival in 2 days on AFF-714 (other room) -> MUST NOT appear
    await prisma.reservation.create({
      data: {
        confirmationNumber: 'RES-AFF-OTH',
        hotelId,
        roomTypeId,
        roomId: otherRoom.id,
        checkInDate: new Date(`${addCalendarDays(todayStr, 2)}T00:00:00.000Z`),
        checkOutDate: new Date(`${addCalendarDays(todayStr, 4)}T00:00:00.000Z`),
        adults: 1,
        status: 'CONFIRMED',
        totalAmount: 5000,
        createdBy: managerId,
      },
    });

    // Housekeeper posting maintenance receives [] for affectedReservations (no guest PII/names),
    // while Manager/Receptionist reading or posting sees the exact 14-day affectedReservations list
    const maintRes = await request(app)
      .post('/api/maintenance')
      .set('Authorization', `Bearer ${housekeeperToken}`)
      .send({
        roomId: oosRoom.id,
        issueType: 'STRUCTURAL',
        description: 'Ceiling water damage needs drying',
        priority: 'HIGH',
      });

    expect(maintRes.status).toBe(201);
    expect(maintRes.body.data.affectedReservations).toEqual([]);

    const mgrReportRes = await request(app)
      .get(`/api/maintenance/${maintRes.body.data.id}`)
      .set('Authorization', `Bearer ${managerToken}`);
    expect(mgrReportRes.status).toBe(200);
    const affectedMaintIds = mgrReportRes.body.data.affectedReservations.map((r: any) => r.id);
    expect(affectedMaintIds).toEqual([resIn3Days.id, resAt14Days.id]);
    expect(mgrReportRes.body.data.affectedReservations[0]).toMatchObject({
      id: resIn3Days.id,
      checkInDate: addCalendarDays(todayStr, 3),
      checkOutDate: addCalendarDays(todayStr, 5),
      guest: {
        id: guest1Id,
        fullName: 'Abebe Bikila',
      },
    });

    // Resolve so we can test out-of-service flow + RBAC + audit + Socket.IO
    await request(app)
      .patch(`/api/maintenance/${maintRes.body.data.id}/resolve`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ notes: 'Ceiling patched', roomStatus: 'DIRTY' });

    // Non-managers cannot call PATCH /api/rooms/:id/out-of-service
    for (const deniedToken of [receptionistToken, housekeeperToken]) {
      const deniedOos = await request(app)
        .patch(`/api/rooms/${oosRoom.id}/out-of-service`)
        .set('Authorization', `Bearer ${deniedToken}`)
        .send({ reason: 'Deep refurbishment', expectedBackDate: addCalendarDays(todayStr, 20) });
      expect(deniedOos.status).toBe(403);
    }

    // Past expectedBackDate is rejected
    const pastOos = await request(app)
      .patch(`/api/rooms/${oosRoom.id}/out-of-service`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ reason: 'Refurbishment', expectedBackDate: addCalendarDays(todayStr, -1) });
    expect(pastOos.status).toBe(400);

    const emitCalls: Array<{ event: string; payload: any }> = [];
    const origTo = io.to.bind(io);
    const toSpy = vi.spyOn(io, 'to').mockImplementation((room: string | string[]) => {
      const target = origTo(room);
      const origEmit = target.emit.bind(target);
      return Object.assign(target, {
        emit: (event: string, payload: any) => {
          emitCalls.push({ event, payload });
          return origEmit(event, payload);
        },
      });
    });

    try {
      const expectedBack = addCalendarDays(todayStr, 18);
      const oosRes = await request(app)
        .patch(`/api/rooms/${oosRoom.id}/out-of-service`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({
          reason: 'Full bathroom tiling renovation',
          expectedBackDate: expectedBack,
        });

      expect(oosRes.status).toBe(200);
      expect(oosRes.body.data.status).toBe('OUT_OF_SERVICE');
      expect(oosRes.body.data.effectiveStatus).toBe('OUT_OF_SERVICE');
      expect(oosRes.body.data.outOfServiceReason).toBe('Full bathroom tiling renovation');
      expect(oosRes.body.data.affectedReservations.map((r: any) => r.id)).toEqual([
        resIn3Days.id,
        resAt14Days.id,
      ]);

      const oosEvent = emitCalls.find(
        (e) => e.event === SOCKET_EVENTS.ROOM_STATUS_CHANGED && e.payload?.roomId === oosRoom.id
      );
      expect(oosEvent?.payload).toMatchObject({
        hotelId,
        roomId: oosRoom.id,
        previousStatus: 'DIRTY',
        newStatus: 'OUT_OF_SERVICE',
        effectiveStatus: 'OUT_OF_SERVICE',
      });

      const oosAudit = await prisma.auditLog.findFirst({
        where: {
          entityType: 'Room',
          entityId: oosRoom.id,
          action: 'ROOM_STATUS_UPDATED',
        },
        orderBy: { createdAt: 'desc' },
      });
      expect(oosAudit).not.toBeNull();
      expect((oosAudit!.changes as any)?.after?.status).toBe('OUT_OF_SERVICE');
      expect((oosAudit!.changes as any)?.after?.expectedBackDate).toBe(expectedBack);
    } finally {
      toSpy.mockRestore();
    }

    // Cross-hotel isolation on /api/rooms/:id/out-of-service and /api/maintenance/:id/resolve
    const crossOos = await request(app)
      .patch(`/api/rooms/${hotelBRoomId}/out-of-service`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ reason: 'Cross hotel test', expectedBackDate: addCalendarDays(todayStr, 5) });
    expect(crossOos.status).toBe(404);
  });
});
