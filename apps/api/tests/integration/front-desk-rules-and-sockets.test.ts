import { createServer, Server as HttpServer } from 'http';
import { AddressInfo } from 'net';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import { io as ioClient, Socket as ClientSocket } from 'socket.io-client';
import { ROLES } from '@ehms/config';
import { ErrorCode, RoomStatusChangedEventPayload, SOCKET_EVENTS } from '@ehms/types';
import { addCalendarDays, todayInHotelTz } from '@ehms/utils';
import { createApp } from '../../src/app';
import { prisma } from '../../src/config/database';
import { initSocket } from '../../src/config/socket';
import * as auditUtils from '../../src/shared/utils/audit';
import {
  resetTestData,
  seedTestBaseline,
  createUser,
  loginAs,
  createRoom,
  createGuest,
} from '../helpers';

const app = createApp();

describe('Front-Desk Check-In Rules, Stored Status Guards, Post-Commit Events & Socket Isolation', () => {
  let hotelAId: string;
  let hotelBId: string;
  let roomTypeAId: string;
  let floorAId: string;
  let recAToken: string;
  let mgrAToken: string;
  let mgrBToken: string;

  beforeAll(async () => {
    await resetTestData();
    const { hotel } = await seedTestBaseline();
    hotelAId = hotel.id;

    const hotelB = await prisma.hotel.create({
      data: {
        name: 'Addis Second Property Hotel B',
        address: 'Kazanchis, Addis Ababa',
        city: 'Addis Ababa',
        country: 'Ethiopia',
        phone: '+251115559999',
        email: 'hotelb@ehms-test.local',
        timezone: 'Africa/Addis_Ababa',
      },
    });
    hotelBId = hotelB.id;

    const recA = await createUser(ROLES.RECEPTIONIST, { hotelId: hotelAId });
    const mgrA = await createUser(ROLES.HOTEL_MANAGER, { hotelId: hotelAId });
    const mgrB = await createUser(ROLES.HOTEL_MANAGER, { hotelId: hotelBId });

    [recAToken, mgrAToken, mgrBToken] = await Promise.all([
      loginAs(ROLES.RECEPTIONIST, { email: recA.email, password: recA.plainPassword }),
      loginAs(ROLES.HOTEL_MANAGER, { email: mgrA.email, password: mgrA.plainPassword }),
      loginAs(ROLES.HOTEL_MANAGER, { email: mgrB.email, password: mgrB.plainPassword }),
    ]);

    const seedRoom = await createRoom({ hotelId: hotelAId, roomNumber: 'R100' });
    roomTypeAId = seedRoom.roomTypeId;
    floorAId = seedRoom.floorId;

    await prisma.roomType.update({
      where: { id: roomTypeAId },
      data: { maxOccupancy: 2 },
    });
  });

  afterAll(async () => {
    await resetTestData();
  });

  describe('1. Arrival Date & Early Check-In Override Rules', () => {
    it('rejects check-in before scheduled arrival date when no override is requested', async () => {
      const todayStr = todayInHotelTz('Africa/Addis_Ababa');
      const futureArrival = addCalendarDays(todayStr, 3);
      const futureDeparture = addCalendarDays(todayStr, 5);

      const room = await createRoom({ hotelId: hotelAId, roomTypeId: roomTypeAId, floorId: floorAId, roomNumber: 'ED-101' });
      const guest = await createGuest();

      const createRes = await request(app)
        .post('/api/reservations')
        .set('Authorization', `Bearer ${recAToken}`)
        .send({
          guestId: guest.id,
          roomTypeId: roomTypeAId,
          roomId: room.id,
          checkInDate: futureArrival,
          checkOutDate: futureDeparture,
          adults: 1,
        });
      expect(createRes.status).toBe(201);

      const res = await request(app)
        .post(`/api/front-desk/check-in/${createRes.body.data.id}`)
        .set('Authorization', `Bearer ${mgrAToken}`)
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe(ErrorCode.VALIDATION_ERROR);
      expect(res.body.error.message).toMatch(/override/i);
    });

    it('rejects early check-in override from Receptionist (403) and Manager without reason (400)', async () => {
      const todayStr = todayInHotelTz('Africa/Addis_Ababa');
      const futureArrival = addCalendarDays(todayStr, 2);
      const futureDeparture = addCalendarDays(todayStr, 4);

      const room = await createRoom({ hotelId: hotelAId, roomTypeId: roomTypeAId, floorId: floorAId, roomNumber: 'ED-102' });
      const guest = await createGuest();

      const createRes = await request(app)
        .post('/api/reservations')
        .set('Authorization', `Bearer ${recAToken}`)
        .send({
          guestId: guest.id,
          roomTypeId: roomTypeAId,
          roomId: room.id,
          checkInDate: futureArrival,
          checkOutDate: futureDeparture,
          adults: 1,
        });
      expect(createRes.status).toBe(201);
      const resId = createRes.body.data.id;

      const recOverride = await request(app)
        .post(`/api/front-desk/check-in/${resId}`)
        .set('Authorization', `Bearer ${recAToken}`)
        .send({ overrideEarlyCheckIn: true, overrideReason: 'VIP guest arrived early' });
      expect(recOverride.status).toBe(403);
      expect(recOverride.body.error.code).toBe(ErrorCode.FORBIDDEN);

      const mgrNoReason = await request(app)
        .post(`/api/front-desk/check-in/${resId}`)
        .set('Authorization', `Bearer ${mgrAToken}`)
        .send({ overrideEarlyCheckIn: true, overrideReason: '   ' });
      expect(mgrNoReason.status).toBe(400);
      expect(mgrNoReason.body.error.code).toBe(ErrorCode.VALIDATION_ERROR);
    });

    it('allows Hotel Manager early check-in override with reason and records AuditLog', async () => {
      const todayStr = todayInHotelTz('Africa/Addis_Ababa');
      const futureArrival = addCalendarDays(todayStr, 2);
      const futureDeparture = addCalendarDays(todayStr, 4);

      const room = await createRoom({ hotelId: hotelAId, roomTypeId: roomTypeAId, floorId: floorAId, roomNumber: 'ED-103' });
      const guest = await createGuest();

      const createRes = await request(app)
        .post('/api/reservations')
        .set('Authorization', `Bearer ${recAToken}`)
        .send({
          guestId: guest.id,
          roomTypeId: roomTypeAId,
          roomId: room.id,
          checkInDate: futureArrival,
          checkOutDate: futureDeparture,
          adults: 1,
        });
      expect(createRes.status).toBe(201);
      const resId = createRes.body.data.id;

      const res = await request(app)
        .post(`/api/front-desk/check-in/${resId}`)
        .set('Authorization', `Bearer ${mgrAToken}`)
        .send({
          overrideEarlyCheckIn: true,
          overrideReason: 'Diplomatic flight arrived early',
        });

      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('CHECKED_IN');

      const audit = await prisma.auditLog.findFirst({
        where: {
          entityId: resId,
          action: auditUtils.AUDIT_ACTIONS.EARLY_CHECK_IN_OVERRIDE,
        },
      });
      expect(audit).not.toBeNull();
      expect((audit?.changes as any)?.overrideReason).toBe('Diplomatic flight arrived early');
    });

    it('rejects walk-in check-in when checkOutDate is not after hotel-local today', async () => {
      const todayStr = todayInHotelTz('Africa/Addis_Ababa');
      const room = await createRoom({ hotelId: hotelAId, roomTypeId: roomTypeAId, floorId: floorAId, roomNumber: 'ED-104' });
      const guest = await createGuest();

      const res = await request(app)
        .post('/api/front-desk/walk-in')
        .set('Authorization', `Bearer ${recAToken}`)
        .send({
          guestId: guest.id,
          roomTypeId: roomTypeAId,
          roomId: room.id,
          checkOutDate: todayStr,
          adults: 1,
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe(ErrorCode.VALIDATION_ERROR);
    });
  });

  describe('2. Max Occupancy Enforcement (409 VALIDATION_ERROR)', () => {
    it('rejects check-in and walk-in when adults + children exceed maxOccupancy with 409 VALIDATION_ERROR, and passes at exact maxOccupancy', async () => {
      const todayStr = todayInHotelTz('Africa/Addis_Ababa');
      const tomorrowStr = addCalendarDays(todayStr, 1);
      const guest = await createGuest();

      const room1 = await createRoom({ hotelId: hotelAId, roomTypeId: roomTypeAId, floorId: floorAId, roomNumber: 'OC-101' });
      const resTooMany = await request(app)
        .post('/api/reservations')
        .set('Authorization', `Bearer ${recAToken}`)
        .send({
          guestId: guest.id,
          roomTypeId: roomTypeAId,
          roomId: room1.id,
          checkInDate: todayStr,
          checkOutDate: tomorrowStr,
          adults: 2,
          children: 1,
        });
      expect(resTooMany.status).toBe(201);

      const failCheckIn = await request(app)
        .post(`/api/front-desk/check-in/${resTooMany.body.data.id}`)
        .set('Authorization', `Bearer ${recAToken}`)
        .send({});
      expect(failCheckIn.status).toBe(409);
      expect(failCheckIn.body.error.code).toBe(ErrorCode.VALIDATION_ERROR);

      const failWalkIn = await request(app)
        .post('/api/front-desk/walk-in')
        .set('Authorization', `Bearer ${recAToken}`)
        .send({
          guestId: guest.id,
          roomTypeId: roomTypeAId,
          roomId: room1.id,
          checkOutDate: tomorrowStr,
          adults: 2,
          children: 1,
        });
      expect(failWalkIn.status).toBe(409);
      expect(failWalkIn.body.error.code).toBe(ErrorCode.VALIDATION_ERROR);

      // Exact limit (1 adult + 1 child === maxOccupancy 2) succeeds cleanly on a clean room
      const room2 = await createRoom({ hotelId: hotelAId, roomTypeId: roomTypeAId, floorId: floorAId, roomNumber: 'OC-102' });
      const passWalkIn = await request(app)
        .post('/api/front-desk/walk-in')
        .set('Authorization', `Bearer ${recAToken}`)
        .send({
          guestId: guest.id,
          roomTypeId: roomTypeAId,
          roomId: room2.id,
          checkOutDate: tomorrowStr,
          adults: 1,
          children: 1,
        });
      expect(passWalkIn.status).toBe(201);

      const room3 = await createRoom({ hotelId: hotelAId, roomTypeId: roomTypeAId, floorId: floorAId, roomNumber: 'OC-103' });
      const resAtLimit = await request(app)
        .post('/api/reservations')
        .set('Authorization', `Bearer ${recAToken}`)
        .send({
          guestId: guest.id,
          roomTypeId: roomTypeAId,
          roomId: room3.id,
          checkInDate: todayStr,
          checkOutDate: tomorrowStr,
          adults: 1,
          children: 1,
        });
      expect(resAtLimit.status).toBe(201);

      const passCheckIn = await request(app)
        .post(`/api/front-desk/check-in/${resAtLimit.body.data.id}`)
        .set('Authorization', `Bearer ${recAToken}`)
        .send({});
      expect(passCheckIn.status).toBe(200);
    });
  });

  describe('3. Primary Guest Visitor Register Fields (422 VALIDATION_ERROR)', () => {
    it('rejects check-in with 422 listing missing fields when primary guest lacks idType, idNumber, or nationality', async () => {
      const todayStr = todayInHotelTz('Africa/Addis_Ababa');
      const tomorrowStr = addCalendarDays(todayStr, 1);

      const incompleteGuest = await prisma.guest.create({
        data: {
          firstName: 'Incomplete',
          lastName: 'Visitor',
          phone: '+251911000111',
          idType: null,
          idNumber: null,
          nationality: null,
        },
      });
      const room = await createRoom({ hotelId: hotelAId, roomTypeId: roomTypeAId, floorId: floorAId, roomNumber: 'VG-101' });

      const createRes = await request(app)
        .post('/api/reservations')
        .set('Authorization', `Bearer ${recAToken}`)
        .send({
          guestId: incompleteGuest.id,
          roomTypeId: roomTypeAId,
          roomId: room.id,
          checkInDate: todayStr,
          checkOutDate: tomorrowStr,
          adults: 1,
        });
      expect(createRes.status).toBe(201);

      const failRes = await request(app)
        .post(`/api/front-desk/check-in/${createRes.body.data.id}`)
        .set('Authorization', `Bearer ${recAToken}`)
        .send({});
      expect(failRes.status).toBe(422);
      expect(failRes.body.error.code).toBe(ErrorCode.VALIDATION_ERROR);
      expect(failRes.body.error.details?.missingFields).toEqual(
        expect.arrayContaining(['idType', 'idNumber', 'nationality'])
      );

      // Walk-in missing only nationality & idType returns 422 with exact missingFields (no silent NATIONAL_ID default)
      const failWalkIn = await request(app)
        .post('/api/front-desk/walk-in')
        .set('Authorization', `Bearer ${recAToken}`)
        .send({
          guest: {
            firstName: 'WalkIn',
            lastName: 'NoNationality',
            phone: '+251911000222',
            idNumber: 'P-9988',
          },
          roomTypeId: roomTypeAId,
          roomId: room.id,
          checkOutDate: tomorrowStr,
          adults: 1,
        });
      expect(failWalkIn.status).toBe(422);
      expect(failWalkIn.body.error.code).toBe(ErrorCode.VALIDATION_ERROR);
      expect(failWalkIn.body.error.details?.missingFields).toEqual(['idType', 'nationality']);
    });
  });

  describe('4. Companion Guests & Stored Room Guard (AVAILABLE only)', () => {
    it('attaches companion guests as non-primary ReservationGuest rows on check-in and walk-in, and blocks stored RESERVED rooms', async () => {
      const todayStr = todayInHotelTz('Africa/Addis_Ababa');
      const tomorrowStr = addCalendarDays(todayStr, 1);

      const primary = await createGuest();
      const existingCompanion = await createGuest({
        idType: null,
        idNumber: null,
        nationality: null,
      });

      const storedReservedRoom = await createRoom({
        hotelId: hotelAId,
        roomTypeId: roomTypeAId,
        floorId: floorAId,
        roomNumber: 'SG-101',
        status: 'RESERVED',
      });

      const resForReserved = await request(app)
        .post('/api/reservations')
        .set('Authorization', `Bearer ${recAToken}`)
        .send({
          guestId: primary.id,
          roomTypeId: roomTypeAId,
          roomId: storedReservedRoom.id,
          checkInDate: todayStr,
          checkOutDate: tomorrowStr,
          adults: 1,
        });
      expect(resForReserved.status).toBe(201);

      const rejectedReserved = await request(app)
        .post(`/api/front-desk/check-in/${resForReserved.body.data.id}`)
        .set('Authorization', `Bearer ${recAToken}`)
        .send({});
      expect(rejectedReserved.status).toBe(409);
      expect(rejectedReserved.body.error.code).toBe(ErrorCode.ROOM_UNAVAILABLE);

      // Now AVAILABLE room with companions at check-in
      const availableRoom = await createRoom({
        hotelId: hotelAId,
        roomTypeId: roomTypeAId,
        floorId: floorAId,
        roomNumber: 'SG-102',
        status: 'AVAILABLE',
      });
      const resForAvailable = await request(app)
        .post('/api/reservations')
        .set('Authorization', `Bearer ${recAToken}`)
        .send({
          guestId: primary.id,
          roomTypeId: roomTypeAId,
          roomId: availableRoom.id,
          checkInDate: todayStr,
          checkOutDate: tomorrowStr,
          adults: 2,
        });
      expect(resForAvailable.status).toBe(201);

      const ciRes = await request(app)
        .post(`/api/front-desk/check-in/${resForAvailable.body.data.id}`)
        .set('Authorization', `Bearer ${recAToken}`)
        .send({
          companionGuestIds: [existingCompanion.id],
          companions: [
            {
              firstName: 'Inline',
              lastName: 'Companion',
              phone: '+251911887766',
            },
          ],
        });
      expect(ciRes.status).toBe(200);

      const rgRows = await prisma.reservationGuest.findMany({
        where: { reservationId: resForAvailable.body.data.id },
      });
      expect(rgRows).toHaveLength(3);
      expect(rgRows.filter((r) => r.isPrimary)).toHaveLength(1);
      expect(rgRows.filter((r) => !r.isPrimary)).toHaveLength(2);

      // Walk-in check-in with inline companion guest
      const walkInRoom = await createRoom({
        hotelId: hotelAId,
        roomTypeId: roomTypeAId,
        floorId: floorAId,
        roomNumber: 'SG-103',
        status: 'AVAILABLE',
      });
      const walkInRes = await request(app)
        .post('/api/front-desk/walk-in')
        .set('Authorization', `Bearer ${recAToken}`)
        .send({
          guestId: primary.id,
          companions: [
            {
              firstName: 'WalkIn',
              lastName: 'Companion',
              phone: '+251911776655',
            },
          ],
          roomTypeId: roomTypeAId,
          roomId: walkInRoom.id,
          checkOutDate: tomorrowStr,
          adults: 2,
        });
      expect(walkInRes.status).toBe(201);

      const walkInRgRows = await prisma.reservationGuest.findMany({
        where: { reservationId: walkInRes.body.data.id },
      });
      expect(walkInRgRows).toHaveLength(2);
      expect(walkInRgRows.filter((r) => r.isPrimary)).toHaveLength(1);
      expect(walkInRgRows.filter((r) => !r.isPrimary)).toHaveLength(1);
    });
  });

  describe('5. Authenticated Two-Hotel Socket.IO Isolation & Post-Commit Rollback Guarantee', () => {
    let httpServer: HttpServer;
    let ioServer: ReturnType<typeof initSocket>;
    let baseUrl: string;

    beforeAll(async () => {
      httpServer = createServer(app);
      ioServer = initSocket(httpServer);
      await new Promise<void>((resolve) => {
        httpServer.listen(0, '127.0.0.1', () => resolve());
      });
      const { port } = httpServer.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${port}`;
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => ioServer.close(() => resolve()));
      if (httpServer.listening) {
        await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      }
    });

    function connectClient(
      options: { token?: string; queryHotelId?: string } = {}
    ): Promise<ClientSocket> {
      return new Promise((resolve, reject) => {
        const socket = ioClient(baseUrl, {
          transports: ['websocket'],
          forceNew: true,
          auth: options.token ? { token: options.token } : undefined,
          query: options.queryHotelId ? { hotelId: options.queryHotelId } : undefined,
        });
        socket.once('connect', () => resolve(socket));
        socket.once('connect_error', (err) => {
          socket.disconnect();
          reject(err);
        });
      });
    }

    it('rejects unauthenticated and invalid-token socket handshakes', async () => {
      await expect(connectClient()).rejects.toThrow(/Authentication required/i);
      await expect(connectClient({ token: 'invalid.jwt.token' })).rejects.toThrow(/Invalid or expired token/i);
    });

    it('isolates rooms by token hotelId, ignores client join:hotel, includes effectiveStatus, and emits nothing on forced rollback', async () => {
      const socketA = await connectClient({ token: mgrAToken, queryHotelId: hotelBId });
      const socketB = await connectClient({ token: mgrBToken, queryHotelId: hotelAId });

      // Attempt explicit room hijacking via client event
      socketA.emit('join:hotel', hotelBId);
      socketB.emit('join:hotel', hotelAId);
      await new Promise((r) => setTimeout(r, 80));

      const eventsA: RoomStatusChangedEventPayload[] = [];
      const eventsB: RoomStatusChangedEventPayload[] = [];

      socketA.on(SOCKET_EVENTS.ROOM_STATUS_CHANGED, (payload: RoomStatusChangedEventPayload) => {
        eventsA.push(payload);
      });
      socketB.on(SOCKET_EVENTS.ROOM_STATUS_CHANGED, (payload: RoomStatusChangedEventPayload) => {
        eventsB.push(payload);
      });

      try {
        const todayStr = todayInHotelTz('Africa/Addis_Ababa');
        const tomorrowStr = addCalendarDays(todayStr, 1);
        const guest = await createGuest();
        const roomA = await createRoom({
          hotelId: hotelAId,
          roomTypeId: roomTypeAId,
          floorId: floorAId,
          roomNumber: 'SK-101',
          status: 'AVAILABLE',
        });

        const booking = await request(app)
          .post('/api/reservations')
          .set('Authorization', `Bearer ${recAToken}`)
          .send({
            guestId: guest.id,
            roomTypeId: roomTypeAId,
            roomId: roomA.id,
            checkInDate: todayStr,
            checkOutDate: tomorrowStr,
            adults: 1,
          });
        expect(booking.status).toBe(201);

        // Wait briefly for post-booking event on socketA, verify Hotel B received nothing
        await new Promise((r) => setTimeout(r, 120));
        expect(eventsB).toHaveLength(0);
        const bookingEvent = eventsA.find(
          (e) => e.roomId === roomA.id && e.reservationId === booking.body.data.id
        );
        expect(bookingEvent).toBeDefined();
        expect(bookingEvent?.effectiveStatus).toBe('RESERVED');

        eventsA.length = 0;

        // Force mid-transaction failure during check-in AFTER room status transition is queued
        const spy = vi
          .spyOn(auditUtils, 'recordAuditLog')
          .mockRejectedValueOnce(new Error('Simulated DB rollback mid-transaction'));

        const failedCheckIn = await request(app)
          .post(`/api/front-desk/check-in/${booking.body.data.id}`)
          .set('Authorization', `Bearer ${recAToken}`)
          .send({});
        spy.mockRestore();

        expect(failedCheckIn.status).toBe(500);
        await new Promise((r) => setTimeout(r, 120));

        // Rolled back: DB stayed intact AND zero socket events emitted
        const roomAfterRollback = await prisma.room.findUniqueOrThrow({ where: { id: roomA.id } });
        const resAfterRollback = await prisma.reservation.findUniqueOrThrow({ where: { id: booking.body.data.id } });
        expect(roomAfterRollback.status).toBe('AVAILABLE');
        expect(resAfterRollback.status).toBe(booking.body.data.status);
        expect(eventsA).toHaveLength(0);
        expect(eventsB).toHaveLength(0);

        // Now perform a real committed check-in and confirm Hotel A receives event with effectiveStatus & Hotel B stays silent
        const okCheckIn = await request(app)
          .post(`/api/front-desk/check-in/${booking.body.data.id}`)
          .set('Authorization', `Bearer ${recAToken}`)
          .send({});
        expect(okCheckIn.status).toBe(200);

        await new Promise((r) => setTimeout(r, 120));

        expect(eventsA).toHaveLength(1);
        expect(eventsA[0]).toMatchObject({
          hotelId: hotelAId,
          roomId: roomA.id,
          roomNumber: roomA.roomNumber,
          previousStatus: 'AVAILABLE',
          newStatus: 'OCCUPIED',
          effectiveStatus: 'OCCUPIED',
          reservationId: booking.body.data.id,
        });
        expect(eventsB).toHaveLength(0);
      } finally {
        socketA.disconnect();
        socketB.disconnect();
      }
    });
  });
});
