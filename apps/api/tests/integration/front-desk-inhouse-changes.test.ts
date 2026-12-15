import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import { io as ioClient, Socket } from 'socket.io-client';
import { AddressInfo } from 'net';
import http from 'http';
import { createApp } from '../../src/app';
import { initSocket } from '../../src/config/socket';
import { prisma } from '../../src/config/database';
import { ROLES } from '@ehms/config';
import { ErrorCode, RoomStatusChangedEventPayload, SOCKET_EVENTS } from '@ehms/types';
import { addCalendarDays, formatDateOnly, todayInHotelTz } from '@ehms/utils';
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

describe('Phase 5.5: In-House Changes (Extend, Shorten, Move, Undo Check-In)', () => {
  let hotelId: string;
  let otherHotelId: string;
  let receptionistToken: string;
  let managerToken: string;
  let adminToken: string;
  let housekeeperToken: string;
  let otherHotelManagerToken: string;

  let standardTypeId: string;
  let deluxeTypeId: string;
  let todayStr: string;

  let httpServer: http.Server;
  let baseUrl: string;
  const openSockets: Socket[] = [];

  async function createCheckedInStay(opts?: {
    roomNumber?: string;
    roomTypeId?: string;
    checkInOffset?: number;
    checkOutOffset?: number;
    adults?: number;
    children?: number;
  }) {
    const inOffset = opts?.checkInOffset ?? 0;
    const outOffset = opts?.checkOutOffset ?? 3;
    const checkInStr = addCalendarDays(todayStr, inOffset);
    const checkOutStr = addCalendarDays(todayStr, outOffset);
    const chosenTypeId = opts?.roomTypeId ?? standardTypeId;
    const nightlyRate = chosenTypeId === deluxeTypeId ? 2500 : 1000;

    const room = await createRoom({
      hotelId,
      roomNumber: opts?.roomNumber ?? `IH-${Math.floor(Math.random() * 9000 + 1000)}`,
      roomTypeId: chosenTypeId,
      status: 'AVAILABLE',
    });

    const guest = await createGuest({
      firstName: 'Abebe',
      lastName: 'Kebede',
      phone: `+251911${Math.floor(100000 + Math.random() * 899999)}`,
      idType: 'PASSPORT',
      idNumber: `EP-${Math.floor(100000 + Math.random() * 899999)}`,
      nationality: 'Ethiopian',
    });

    const reservation = await createReservation({
      hotelId,
      guestId: guest.id,
      roomId: room.id,
      roomTypeId: room.roomTypeId,
      checkInDate: checkInStr,
      checkOutDate: checkOutStr,
      totalAmount: nightlyRate * (outOffset - inOffset),
      status: 'CONFIRMED',
      adults: opts?.adults ?? 1,
      children: opts?.children ?? 0,
    });

    const checkInRes = await request(app)
      .post(`/api/front-desk/check-in/${reservation.id}`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({});

    expect(checkInRes.status).toBe(200);
    return {
      room,
      guest,
      reservation: checkInRes.body.data,
      folioId: checkInRes.body.data.folios[0].id as string,
      checkInStr,
      checkOutStr,
    };
  }

  function connectSocket(token: string): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const socket = ioClient(baseUrl, {
        transports: ['websocket'],
        auth: { token },
        forceNew: true,
      });
      openSockets.push(socket);
      socket.on('connect', () => resolve(socket));
      socket.on('connect_error', (err) => reject(err));
    });
  }

  beforeAll(async () => {
    await resetTestData();
    const { hotel } = await seedTestBaseline();
    hotelId = hotel.id;
    todayStr = todayInHotelTz(hotel.timezone);

    const otherHotel = await prisma.hotel.create({
      data: {
        name: 'Other Addis Hotel',
        address: '456 Bole Rd',
        city: 'Addis Ababa',
        country: 'Ethiopia',
        phone: '+251922000001',
        email: 'other-hotel@test.com',
        timezone: 'Africa/Addis_Ababa',
      },
    });
    otherHotelId = otherHotel.id;

    const stdType = await prisma.roomType.create({
      data: {
        hotelId,
        name: 'Standard Single',
        baseRate: 1000,
        maxOccupancy: 2,
      },
    });
    standardTypeId = stdType.id;

    const dlxType = await prisma.roomType.create({
      data: {
        hotelId,
        name: 'Deluxe Suite',
        baseRate: 2500,
        maxOccupancy: 4,
      },
    });
    deluxeTypeId = dlxType.id;

    await createUser(ROLES.RECEPTIONIST, { hotelId, email: 'rec-inhouse@test.com' });
    await createUser(ROLES.HOTEL_MANAGER, { hotelId, email: 'mgr-inhouse@test.com' });
    await createUser(ROLES.SUPER_ADMIN, { hotelId, email: 'adm-inhouse@test.com' });
    await createUser(ROLES.HOUSEKEEPER, { hotelId, email: 'hk-inhouse@test.com' });
    await createUser(ROLES.HOTEL_MANAGER, {
      hotelId: otherHotelId,
      email: 'other-mgr-inhouse@test.com',
    });

    receptionistToken = await loginAs(ROLES.RECEPTIONIST, { email: 'rec-inhouse@test.com' });
    managerToken = await loginAs(ROLES.HOTEL_MANAGER, { email: 'mgr-inhouse@test.com' });
    adminToken = await loginAs(ROLES.SUPER_ADMIN, { email: 'adm-inhouse@test.com' });
    housekeeperToken = await loginAs(ROLES.HOUSEKEEPER, { email: 'hk-inhouse@test.com' });
    otherHotelManagerToken = await loginAs(ROLES.HOTEL_MANAGER, {
      email: 'other-mgr-inhouse@test.com',
    });

    await request(app)
      .post('/api/cashier-shifts/open')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ openingFloat: 0 });

    httpServer = http.createServer(app);
    initSocket(httpServer);
    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => {
        const addr = httpServer.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    for (const sock of openSockets) {
      sock.disconnect();
    }
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
    });
  });

  beforeEach(() => {
    for (const sock of openSockets) {
      sock.disconnect();
    }
    openSockets.length = 0;
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 1. Extend Stay: POST /api/front-desk/:reservationId/extend
  // ───────────────────────────────────────────────────────────────────────────
  describe('POST /api/front-desk/:reservationId/extend', () => {
    it('extends stay, recalculates totalAmount in Decimal, writes audit log, and emits room event after commit', async () => {
      const { reservation, room, checkOutStr } = await createCheckedInStay({
        checkInOffset: 0,
        checkOutOffset: 2,
      });

      const socket = await connectSocket(managerToken);
      const events: RoomStatusChangedEventPayload[] = [];
      socket.on(SOCKET_EVENTS.ROOM_STATUS_CHANGED, (payload: RoomStatusChangedEventPayload) => {
        events.push(payload);
      });

      const extendedDate = addCalendarDays(checkOutStr, 2); // total 4 nights
      const res = await request(app)
        .post(`/api/front-desk/${reservation.id}/extend`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ newCheckOutDate: extendedDate });

      expect(res.status).toBe(200);
      expect(formatDateOnly(res.body.data.checkOutDate)).toBe(extendedDate);
      expect(Number(res.body.data.totalAmount)).toBe(4000);

      const dbRes = await prisma.reservation.findUnique({ where: { id: reservation.id } });
      expect(formatDateOnly(dbRes!.checkOutDate)).toBe(extendedDate);
      expect(Number(dbRes!.totalAmount)).toBe(4000);

      const audit = await prisma.auditLog.findFirst({
        where: { entityType: 'Reservation', entityId: reservation.id, action: 'STAY_EXTENDED' },
      });
      expect(audit).not.toBeNull();
      expect((audit!.changes as any).after.checkOutDate).toBe(extendedDate);

      await new Promise((r) => setTimeout(r, 80));
      expect(events.some((e) => e.roomId === room.id && e.reservationId === reservation.id)).toBe(
        true
      );
    });

    it('also allows Hotel Manager and Super Admin and returns 409 ROOM_UNAVAILABLE with conflictingArrivalDate when blocked', async () => {
      const { reservation, room, guest, checkOutStr } = await createCheckedInStay({
        checkInOffset: 0,
        checkOutOffset: 2,
      });

      // Next guest arrives on checkOutStr + 1 for 2 nights
      const nextArrivalStr = addCalendarDays(checkOutStr, 1);
      await createReservation({
        hotelId,
        guestId: guest.id,
        roomId: room.id,
        roomTypeId: standardTypeId,
        checkInDate: nextArrivalStr,
        checkOutDate: addCalendarDays(nextArrivalStr, 2),
        status: 'CONFIRMED',
      });

      const socket = await connectSocket(managerToken);
      const events: RoomStatusChangedEventPayload[] = [];
      socket.on(SOCKET_EVENTS.ROOM_STATUS_CHANGED, (payload: RoomStatusChangedEventPayload) => {
        events.push(payload);
      });

      const blockedRes = await request(app)
        .post(`/api/front-desk/${reservation.id}/extend`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ newCheckOutDate: addCalendarDays(checkOutStr, 3) });

      expect(blockedRes.status).toBe(409);
      expect(blockedRes.body.error.code).toBe(ErrorCode.ROOM_UNAVAILABLE);
      expect(blockedRes.body.error.details.conflictingArrivalDate).toBe(nextArrivalStr);

      await new Promise((r) => setTimeout(r, 60));
      expect(events).toHaveLength(0);

      // Extending right up to nextArrivalStr (back-to-back) should succeed for Super Admin
      const allowedRes = await request(app)
        .post(`/api/front-desk/${reservation.id}/extend`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ newCheckOutDate: nextArrivalStr });

      expect(allowedRes.status).toBe(200);
      expect(formatDateOnly(allowedRes.body.data.checkOutDate)).toBe(nextArrivalStr);
    });

    it('rejects non-later date (400), non-checked-in reservation (400), Housekeeper (403), and other hotel (404)', async () => {
      const { reservation, checkOutStr } = await createCheckedInStay({
        checkInOffset: 0,
        checkOutOffset: 3,
      });

      // Same date -> 400
      const sameDate = await request(app)
        .post(`/api/front-desk/${reservation.id}/extend`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ newCheckOutDate: checkOutStr });
      expect(sameDate.status).toBe(400);

      // Earlier date -> 400
      const earlierDate = await request(app)
        .post(`/api/front-desk/${reservation.id}/extend`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ newCheckOutDate: addCalendarDays(checkOutStr, -1) });
      expect(earlierDate.status).toBe(400);

      // Housekeeper -> 403
      const forbidden = await request(app)
        .post(`/api/front-desk/${reservation.id}/extend`)
        .set('Authorization', `Bearer ${housekeeperToken}`)
        .send({ newCheckOutDate: addCalendarDays(checkOutStr, 1) });
      expect(forbidden.status).toBe(403);

      // Cross-hotel -> 404
      const crossHotel = await request(app)
        .post(`/api/front-desk/${reservation.id}/extend`)
        .set('Authorization', `Bearer ${otherHotelManagerToken}`)
        .send({ newCheckOutDate: addCalendarDays(checkOutStr, 1) });
      expect(crossHotel.status).toBe(404);

      // Non-checked-in reservation -> 400
      const confirmedRes = await createReservation({
        hotelId,
        guestId: (await createGuest({ phone: '+251911009901' })).id,
        roomTypeId: standardTypeId,
        checkInDate: addCalendarDays(todayStr, 5),
        checkOutDate: addCalendarDays(todayStr, 7),
        status: 'CONFIRMED',
      });
      const notCheckedIn = await request(app)
        .post(`/api/front-desk/${confirmedRes.id}/extend`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ newCheckOutDate: addCalendarDays(todayStr, 8) });
      expect(notCheckedIn.status).toBe(400);
    });

    it('prevents race condition double-booking when extending concurrently against a new reservation', async () => {
      const { reservation, room, guest, checkOutStr } = await createCheckedInStay({
        roomNumber: 'RACE-EXT-101',
        checkInOffset: 0,
        checkOutOffset: 2,
      });

      const extendReq = request(app)
        .post(`/api/front-desk/${reservation.id}/extend`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ newCheckOutDate: addCalendarDays(checkOutStr, 2) });

      const newBookingReq = request(app)
        .post('/api/reservations')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({
          guestId: guest.id,
          roomTypeId: standardTypeId,
          roomId: room.id,
          checkInDate: checkOutStr,
          checkOutDate: addCalendarDays(checkOutStr, 2),
          adults: 1,
          children: 0,
          source: 'WALK_IN',
        });

      const [extRes, bookRes] = await Promise.all([extendReq, newBookingReq]);
      const statuses = [extRes.status, bookRes.status].sort((a, b) => a - b);
      expect([
        [200, 409],
        [201, 409],
      ]).toContainEqual(statuses);

      const loser = extRes.status === 409 ? extRes : bookRes;
      expect(loser.status).toBe(409);
      expect(loser.body.error.code).toBe(ErrorCode.ROOM_UNAVAILABLE);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 2. Early Departure / Shorten Stay: POST /api/front-desk/:reservationId/shorten
  // ───────────────────────────────────────────────────────────────────────────
  describe('POST /api/front-desk/:reservationId/shorten', () => {
    it('shortens stay when future nights are unposted, recalculates totalAmount, skips future nights on checkout, and emits room event', async () => {
      const { reservation, folioId } = await createCheckedInStay({
        checkInOffset: 0,
        checkOutOffset: 4, // 4 nights scheduled; only Night 1 (today) is posted
      });

      const socket = await connectSocket(receptionistToken);
      const events: RoomStatusChangedEventPayload[] = [];
      socket.on(SOCKET_EVENTS.ROOM_STATUS_CHANGED, (payload: RoomStatusChangedEventPayload) => {
        events.push(payload);
      });

      const newShortCheckOut = addCalendarDays(todayStr, 1); // early departure tomorrow (1 night total)
      const res = await request(app)
        .post(`/api/front-desk/${reservation.id}/shorten`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ newCheckOutDate: newShortCheckOut, reason: 'Guest flight moved earlier' });

      expect(res.status).toBe(200);
      expect(formatDateOnly(res.body.data.checkOutDate)).toBe(newShortCheckOut);
      expect(Number(res.body.data.totalAmount)).toBe(1000);

      // Future nights must NOT be posted
      const roomCharges = await prisma.folioCharge.findMany({
        where: { folioId, chargeType: 'ROOM_RATE' },
      });
      expect(roomCharges).toHaveLength(1);
      expect(formatDateOnly(roomCharges[0].businessDate!)).toBe(todayStr);

      // Verify full settlement at 1000 ETB + checkout succeeds
      await request(app)
        .post(`/api/billing/${folioId}/payments`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ amount: 1000, method: 'CASH' })
        .expect(201);

      const checkOutRes = await request(app)
        .post(`/api/front-desk/check-out/${reservation.id}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});
      expect(checkOutRes.status).toBe(200);

      const audit = await prisma.auditLog.findFirst({
        where: { entityType: 'Reservation', entityId: reservation.id, action: 'STAY_SHORTENED' },
      });
      expect(audit).not.toBeNull();

      await new Promise((r) => setTimeout(r, 80));
      expect(events.some((e) => e.reservationId === reservation.id)).toBe(true);
    });

    it('blocks with 409 when nights on or after newCheckOutDate are already posted (until Phase 6.1 reversal exists)', async () => {
      const { reservation, folioId, checkInStr } = await createCheckedInStay({
        checkInOffset: 0,
        checkOutOffset: 4,
      });

      const mgrUser = await prisma.user.findUnique({ where: { email: 'mgr-inhouse@test.com' } });
      const night2Str = addCalendarDays(checkInStr, 1);
      const night3Str = addCalendarDays(checkInStr, 2);

      // Simulate night audit already posting night 2 and night 3
      await prisma.folioCharge.create({
        data: {
          folioId,
          chargeType: 'ROOM_RATE',
          description: `Room charge - ${night2Str}`,
          quantity: 1,
          unitPrice: 1000,
          amount: 1000,
          businessDate: new Date(`${night2Str}T00:00:00.000Z`),
          postingKey: `room:${reservation.id}:${night2Str}`,
          postedBy: mgrUser!.id,
        },
      });
      await prisma.folioCharge.create({
        data: {
          folioId,
          chargeType: 'ROOM_RATE',
          description: `Room charge - ${night3Str}`,
          quantity: 1,
          unitPrice: 1000,
          amount: 1000,
          businessDate: new Date(`${night3Str}T00:00:00.000Z`),
          postingKey: `room:${reservation.id}:${night3Str}`,
          postedBy: mgrUser!.id,
        },
      });

      // Attempt to shorten to night2Str -> night2 & night3 are already posted
      const res = await request(app)
        .post(`/api/front-desk/${reservation.id}/shorten`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ newCheckOutDate: night2Str });

      expect(res.status).toBe(409);
      expect(res.body.error.message).toMatch(/Phase 6\.1/i);
      expect(res.body.error.details.postedNights).toEqual([night2Str, night3Str]);
    });

    it('rejects date before today (400), date <= checkInDate (400), date >= current checkOutDate (400)', async () => {
      const { reservation, checkOutStr } = await createCheckedInStay({
        checkInOffset: 0,
        checkOutOffset: 3,
      });

      const beforeToday = await request(app)
        .post(`/api/front-desk/${reservation.id}/shorten`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ newCheckOutDate: addCalendarDays(todayStr, -1) });
      expect(beforeToday.status).toBe(400);

      const equalToday = await request(app)
        .post(`/api/front-desk/${reservation.id}/shorten`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ newCheckOutDate: todayStr });
      expect(equalToday.status).toBe(400);

      const notEarlier = await request(app)
        .post(`/api/front-desk/${reservation.id}/shorten`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ newCheckOutDate: checkOutStr });
      expect(notEarlier.status).toBe(400);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 3. Room Move: POST /api/front-desk/:reservationId/move
  // ───────────────────────────────────────────────────────────────────────────
  describe('POST /api/front-desk/:reservationId/move', () => {
    it('moves guest to AVAILABLE room of higher room type, sets old room DIRTY + CHECKOUT_CLEAN, new room OCCUPIED, uses new rate for future nights, and emits events after commit', async () => {
      const { reservation, room: oldRoom } = await createCheckedInStay({
        roomNumber: 'MOVE-101',
        roomTypeId: standardTypeId,
        checkInOffset: 0,
        checkOutOffset: 3, // Night 1 posted at 1000; Nights 2 & 3 future at Deluxe 2500
      });

      const newRoom = await createRoom({
        hotelId,
        roomNumber: 'MOVE-201',
        roomTypeId: deluxeTypeId,
        status: 'AVAILABLE',
      });

      const socket = await connectSocket(receptionistToken);
      const events: RoomStatusChangedEventPayload[] = [];
      socket.on(SOCKET_EVENTS.ROOM_STATUS_CHANGED, (payload: RoomStatusChangedEventPayload) => {
        events.push(payload);
      });

      const moveRes = await request(app)
        .post(`/api/front-desk/${reservation.id}/move`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ toRoomId: newRoom.id, reason: 'Air conditioning malfunction' });

      expect(moveRes.status).toBe(200);
      expect(moveRes.body.data.roomId).toBe(newRoom.id);
      expect(moveRes.body.data.roomTypeId).toBe(deluxeTypeId);
      // Night 1 (1000) + Night 2 (2500) + Night 3 (2500) = 6000
      expect(Number(moveRes.body.data.totalAmount)).toBe(6000);

      const dbOld = await prisma.room.findUnique({ where: { id: oldRoom.id } });
      const dbNew = await prisma.room.findUnique({ where: { id: newRoom.id } });
      expect(dbOld!.status).toBe('DIRTY');
      expect(dbNew!.status).toBe('OCCUPIED');

      const hkTask = await prisma.housekeepingTask.findFirst({
        where: { roomId: oldRoom.id, taskType: 'CHECKOUT_CLEAN' },
      });
      expect(hkTask).not.toBeNull();
      expect(hkTask!.status).toBe('PENDING');

      const moveAudit = await prisma.auditLog.findFirst({
        where: { entityType: 'Reservation', entityId: reservation.id, action: 'ROOM_MOVED' },
      });
      expect(moveAudit).not.toBeNull();

      await new Promise((r) => setTimeout(r, 80));
      expect(
        events.some(
          (e) =>
            e.roomId === oldRoom.id &&
            e.previousStatus === 'OCCUPIED' &&
            e.newStatus === 'DIRTY'
        )
      ).toBe(true);
      expect(
        events.some(
          (e) =>
            e.roomId === newRoom.id &&
            e.previousStatus === 'AVAILABLE' &&
            e.newStatus === 'OCCUPIED'
        )
      ).toBe(true);
    });

    it('allows Hotel Manager to keep the old rate with reason, while rejecting Receptionist override (403) and missing override reason (400)', async () => {
      const { reservation, folioId } = await createCheckedInStay({
        roomNumber: 'KEEP-101',
        roomTypeId: standardTypeId,
        checkInOffset: -2,
        checkOutOffset: 1, // 3 nights: Night 1 (today-2) posted at 1000; Night 2 (today-1) & Night 3 (today) unposted
      });

      const deluxeRoom = await createRoom({
        hotelId,
        roomNumber: 'KEEP-201',
        roomTypeId: deluxeTypeId,
        status: 'AVAILABLE',
      });

      // Receptionist attempting keepOldRate -> 403
      const recAttempt = await request(app)
        .post(`/api/front-desk/${reservation.id}/move`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({
          toRoomId: deluxeRoom.id,
          reason: 'Plumbing leak',
          keepOldRate: true,
          keepOldRateReason: 'Complimentary upgrade',
        });
      expect(recAttempt.status).toBe(403);

      // Hotel Manager without keepOldRateReason -> 400
      const missingReason = await request(app)
        .post(`/api/front-desk/${reservation.id}/move`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({
          toRoomId: deluxeRoom.id,
          reason: 'Plumbing leak',
          keepOldRate: true,
        });
      expect(missingReason.status).toBe(400);

      // Hotel Manager with keepOldRate + keepOldRateReason -> 200 and total remains 3000 (3 * 1000)
      const okRes = await request(app)
        .post(`/api/front-desk/${reservation.id}/move`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({
          toRoomId: deluxeRoom.id,
          reason: 'Plumbing leak',
          keepOldRate: true,
          keepOldRateReason: 'Service recovery courtesy upgrade',
        });
      expect(okRes.status).toBe(200);
      expect(okRes.body.data.roomId).toBe(deluxeRoom.id);
      expect(Number(okRes.body.data.totalAmount)).toBe(3000);

      // Check-out today catches up Night 2 (today-1) at old rate (1000) -> 2000 total balance
      const checkoutBlocked = await request(app)
        .post(`/api/front-desk/check-out/${reservation.id}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});
      expect(checkoutBlocked.status).toBe(409);
      expect(checkoutBlocked.body.error.code).toBe(ErrorCode.BALANCE_DUE);
      expect(checkoutBlocked.body.error.details.balance).toBe(2000);

      // Clean audit log for override
      const overrideAudit = await prisma.auditLog.findFirst({
        where: {
          entityType: 'Reservation',
          entityId: reservation.id,
          action: 'ROOM_MOVE_RATE_OVERRIDE',
        },
      });
      expect(overrideAudit).not.toBeNull();

      // Verify folioId still has 2 charges at old rate (1000 each)
      const charges = await prisma.folioCharge.findMany({ where: { folioId } });
      expect(charges).toHaveLength(2);
      expect(charges.every((c) => Number(c.amount) === 1000)).toBe(true);
    });

    it('rejects move to non-AVAILABLE room (DIRTY/MAINTENANCE) or reserved room for remaining nights without emitting events', async () => {
      const { reservation, guest } = await createCheckedInStay({
        roomNumber: 'MV-SRC-101',
        roomTypeId: standardTypeId,
        checkInOffset: 0,
        checkOutOffset: 3,
      });

      const dirtyRoom = await createRoom({
        hotelId,
        roomNumber: 'MV-DIRTY',
        roomTypeId: standardTypeId,
        status: 'DIRTY',
      });
      const maintRoom = await createRoom({
        hotelId,
        roomNumber: 'MV-MAINT',
        roomTypeId: standardTypeId,
        status: 'MAINTENANCE',
      });
      const bookedRoom = await createRoom({
        hotelId,
        roomNumber: 'MV-BOOKED',
        roomTypeId: standardTypeId,
        status: 'AVAILABLE',
      });

      // Another reservation starts tomorrow on bookedRoom
      await createReservation({
        hotelId,
        guestId: guest.id,
        roomId: bookedRoom.id,
        roomTypeId: standardTypeId,
        checkInDate: addCalendarDays(todayStr, 1),
        checkOutDate: addCalendarDays(todayStr, 3),
        status: 'CONFIRMED',
      });

      const socket = await connectSocket(receptionistToken);
      const events: RoomStatusChangedEventPayload[] = [];
      socket.on(SOCKET_EVENTS.ROOM_STATUS_CHANGED, (payload: RoomStatusChangedEventPayload) => {
        events.push(payload);
      });

      const dirtyRes = await request(app)
        .post(`/api/front-desk/${reservation.id}/move`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ toRoomId: dirtyRoom.id, reason: 'Guest request' });
      expect(dirtyRes.status).toBe(409);
      expect(dirtyRes.body.error.code).toBe(ErrorCode.ROOM_UNAVAILABLE);

      const maintRes = await request(app)
        .post(`/api/front-desk/${reservation.id}/move`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ toRoomId: maintRoom.id, reason: 'Guest request' });
      expect(maintRes.status).toBe(409);
      expect(maintRes.body.error.code).toBe(ErrorCode.ROOM_UNAVAILABLE);

      const overlapRes = await request(app)
        .post(`/api/front-desk/${reservation.id}/move`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ toRoomId: bookedRoom.id, reason: 'Guest request' });
      expect(overlapRes.status).toBe(409);
      expect(overlapRes.body.error.code).toBe(ErrorCode.ROOM_UNAVAILABLE);
      expect(overlapRes.body.error.details.conflictingArrivalDate).toBe(
        addCalendarDays(todayStr, 1)
      );

      // Missing reason -> 400
      const freeRoom = await createRoom({
        hotelId,
        roomNumber: 'MV-FREE',
        roomTypeId: standardTypeId,
        status: 'AVAILABLE',
      });
      const noReason = await request(app)
        .post(`/api/front-desk/${reservation.id}/move`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ toRoomId: freeRoom.id, reason: '' });
      expect(noReason.status).toBe(400);

      await new Promise((r) => setTimeout(r, 60));
      expect(events).toHaveLength(0);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 4. Undo Check-In: POST /api/front-desk/:reservationId/undo-check-in
  // ───────────────────────────────────────────────────────────────────────────
  describe('POST /api/front-desk/:reservationId/undo-check-in', () => {
    it('allows Hotel Manager to undo check-in when only Night 1 charge exists: restores room to AVAILABLE (effective RESERVED), sets reservation CONFIRMED, zeros folio via reversal, writes audit logs, emits socket event, and allows clean re-check-in', async () => {
      const { reservation, room, folioId } = await createCheckedInStay({
        roomNumber: 'UNDO-101',
        checkInOffset: 0,
        checkOutOffset: 2,
      });

      const socket = await connectSocket(managerToken);
      const events: RoomStatusChangedEventPayload[] = [];
      socket.on(SOCKET_EVENTS.ROOM_STATUS_CHANGED, (payload: RoomStatusChangedEventPayload) => {
        events.push(payload);
      });

      const res = await request(app)
        .post(`/api/front-desk/${reservation.id}/undo-check-in`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ reason: 'Checked in wrong guest' });

      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('CONFIRMED');
      expect(res.body.data.actualCheckIn).toBeNull();

      const dbRoom = await prisma.room.findUnique({ where: { id: room.id } });
      expect(dbRoom!.status).toBe('AVAILABLE');

      // Verify folio balance returned to 0 via compensating reversal (not delete)
      const folioRes = await request(app)
        .get(`/api/billing/${folioId}`)
        .set('Authorization', `Bearer ${managerToken}`);
      expect(folioRes.status).toBe(200);
      expect(Number(folioRes.body.data.balance)).toBe(0);
      expect(folioRes.body.data.charges).toHaveLength(2);
      expect(folioRes.body.data.charges.some((c: any) => c.reversesChargeId)).toBe(true);

      const undoAudit = await prisma.auditLog.findFirst({
        where: {
          entityType: 'Reservation',
          entityId: reservation.id,
          action: 'CHECK_IN_UNDONE',
        },
      });
      expect(undoAudit).not.toBeNull();

      await new Promise((r) => setTimeout(r, 80));
      expect(
        events.some(
          (e) =>
            e.roomId === room.id &&
            e.previousStatus === 'OCCUPIED' &&
            e.newStatus === 'AVAILABLE' &&
            e.effectiveStatus === 'RESERVED'
        )
      ).toBe(true);

      // Re-checking in the reservation afterwards should succeed and repost Night 1 cleanly
      const reCheckIn = await request(app)
        .post(`/api/front-desk/check-in/${reservation.id}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});
      expect(reCheckIn.status).toBe(200);

      const folioAfterReCheckIn = await request(app)
        .get(`/api/billing/${folioId}`)
        .set('Authorization', `Bearer ${managerToken}`);
      expect(Number(folioAfterReCheckIn.body.data.balance)).toBe(1000);
    });

    it('rejects Receptionist (403) and blocks when payments or extra charges exist (409)', async () => {
      const { reservation, folioId } = await createCheckedInStay({
        roomNumber: 'UNDO-BLK1',
        checkInOffset: 0,
        checkOutOffset: 2,
      });

      // Receptionist -> 403 Forbidden
      const recAttempt = await request(app)
        .post(`/api/front-desk/${reservation.id}/undo-check-in`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});
      expect(recAttempt.status).toBe(403);

      // Add an extra F&B charge -> Manager undo must be blocked with 409
      await request(app)
        .post(`/api/billing/${folioId}/charges`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({
          chargeType: 'FNB',
          description: 'Coffee service',
          quantity: 1,
          unitPrice: 150,
        })
        .expect(201);

      const extraChargeBlocked = await request(app)
        .post(`/api/front-desk/${reservation.id}/undo-check-in`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({});
      expect(extraChargeBlocked.status).toBe(409);

      // Second stay with a payment on folio -> Manager undo must be blocked with 409
      const stayWithPayment = await createCheckedInStay({
        roomNumber: 'UNDO-BLK2',
        checkInOffset: 0,
        checkOutOffset: 2,
      });

      await request(app)
        .post(`/api/billing/${stayWithPayment.folioId}/payments`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ amount: 500, method: 'CASH' })
        .expect(201);

      const paymentBlocked = await request(app)
        .post(`/api/front-desk/${stayWithPayment.reservation.id}/undo-check-in`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({});
      expect(paymentBlocked.status).toBe(409);
    });
  });
});
