import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { ROLES } from '@ehms/config';
import { createApp } from '../../src/app';
import { prisma } from '../../src/config/database';
import { ErrorCode } from '@ehms/types';
import { addCalendarDays, todayInHotelTz } from '@ehms/utils';
import {
  resetTestData,
  seedTestBaseline,
  loginAs,
  createRoom,
  createGuest,
} from '../helpers';

const app = createApp();

function futureDateStr(daysFromNow: number): string {
  return addCalendarDays(todayInHotelTz('Africa/Addis_Ababa'), daysFromNow);
}

describe('Phase 5 Integration Tests: Check-In Room Status Guards & Walk-In Check-Ins', () => {
  let receptionistToken: string;
  let hotelId: string;
  let roomTypeId: string;
  let floorId: string;
  let testGuestId: string;

  const testSuffix = Date.now().toString().slice(-6);
  const createdReservationIds: string[] = [];
  const createdRoomIds: string[] = [];
  const createdGuestIds: string[] = [];

  let roomAvailableId: string;
  let roomReservedId: string;
  let roomDirtyId: string;
  let roomCleaningId: string;
  let roomMaintenanceId: string;
  let roomOOSId: string;
  let roomOccupiedId: string;

  beforeAll(async () => {
    await resetTestData();
    const { hotel } = await seedTestBaseline();
    hotelId = hotel.id;

    receptionistToken = await loginAs(ROLES.RECEPTIONIST);

    const guest = await createGuest({
      firstName: 'Tirunesh',
      lastName: `Dibaba-${testSuffix}`,
      phone: `+251911${testSuffix}`,
      email: `tirunesh.${testSuffix}@runner.et`,
      idType: 'PASSPORT',
      idNumber: `P-TIR-${testSuffix}`,
    });
    testGuestId = guest.id;
    createdGuestIds.push(guest.id);

    const rAvailable = await createRoom({ hotelId, roomNumber: `501-${testSuffix}`, status: 'AVAILABLE' });
    roomAvailableId = rAvailable.id;
    roomTypeId = rAvailable.roomTypeId;
    floorId = rAvailable.floorId;
    createdRoomIds.push(rAvailable.id);

    const rReserved = await createRoom({ hotelId, roomTypeId, floorId, roomNumber: `502-${testSuffix}`, status: 'RESERVED' });
    roomReservedId = rReserved.id;
    createdRoomIds.push(rReserved.id);

    const rDirty = await createRoom({ hotelId, roomTypeId, floorId, roomNumber: `503-${testSuffix}`, status: 'DIRTY' });
    roomDirtyId = rDirty.id;
    createdRoomIds.push(rDirty.id);

    const rCleaning = await createRoom({ hotelId, roomTypeId, floorId, roomNumber: `504-${testSuffix}`, status: 'CLEANING' });
    roomCleaningId = rCleaning.id;
    createdRoomIds.push(rCleaning.id);

    const rMaint = await createRoom({ hotelId, roomTypeId, floorId, roomNumber: `505-${testSuffix}`, status: 'MAINTENANCE' });
    roomMaintenanceId = rMaint.id;
    createdRoomIds.push(rMaint.id);

    const rOOS = await createRoom({ hotelId, roomTypeId, floorId, roomNumber: `506-${testSuffix}`, status: 'OUT_OF_SERVICE' });
    roomOOSId = rOOS.id;
    createdRoomIds.push(rOOS.id);

    const rOcc = await createRoom({ hotelId, roomTypeId, floorId, roomNumber: `507-${testSuffix}`, status: 'OCCUPIED' });
    roomOccupiedId = rOcc.id;
    createdRoomIds.push(rOcc.id);
  });

  afterAll(async () => {
    await resetTestData();
  });

  let dateCounter = 0;
  // Helper to create a confirmed reservation on disjoint dates (arrival <= today in hotel-local timezone)
  async function createTestReservation(roomId?: string) {
    const offset = (dateCounter++) * 2;
    const todayStr = todayInHotelTz('Africa/Addis_Ababa');
    const checkInDate = addCalendarDays(todayStr, -offset);
    const checkOutDate = addCalendarDays(checkInDate, 1);
    const res = await request(app)
      .post('/api/reservations')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        guestId: testGuestId,
        roomTypeId,
        roomId: roomId || undefined,
        checkInDate,
        checkOutDate,
        adults: 1,
        source: 'PHONE',
      });

    expect(res.status).toBe(201);
    createdReservationIds.push(res.body.data.id);
    return res.body.data;
  }

  // ═════════════════════════════════════════════════════════════════════════════
  // PART 1: Room Status Guards on Check-In
  // ═════════════════════════════════════════════════════════════════════════════
  describe('Part 1: Room Status Guards on Check-In', () => {
    it('should reject check-in when room is in MAINTENANCE status with 409 ROOM_UNAVAILABLE', async () => {
      // Create a fresh room in AVAILABLE status, book it, then simulate it transitioning to MAINTENANCE
      const maintTestRoom = await prisma.room.create({
        data: {
          hotelId,
          roomTypeId,
          floorId,
          roomNumber: `580-${testSuffix}`,
          status: 'AVAILABLE',
        },
      });
      createdRoomIds.push(maintTestRoom.id);

      const reservation = await createTestReservation(maintTestRoom.id);

      // Room placed under maintenance before check-in
      await prisma.room.update({
        where: { id: maintTestRoom.id },
        data: { status: 'MAINTENANCE' },
      });

      const res = await request(app)
        .post(`/api/front-desk/check-in/${reservation.id}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(ErrorCode.ROOM_UNAVAILABLE);
      expect(res.body.error.message).toMatch(/MAINTENANCE/i);

      // Also verify passing MAINTENANCE room as roomId override is rejected
      const res2 = await request(app)
        .post(`/api/front-desk/check-in/${reservation.id}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ roomId: roomMaintenanceId });

      expect(res2.status).toBe(409);
      expect(res2.body.error.code).toBe(ErrorCode.ROOM_UNAVAILABLE);
    });

    it('should reject check-in when room is in OUT_OF_SERVICE status with 409 ROOM_UNAVAILABLE', async () => {
      const oosTestRoom = await prisma.room.create({
        data: {
          hotelId,
          roomTypeId,
          floorId,
          roomNumber: `581-${testSuffix}`,
          status: 'AVAILABLE',
        },
      });
      createdRoomIds.push(oosTestRoom.id);

      const reservation = await createTestReservation(oosTestRoom.id);

      // Room taken out of service before guest arrives
      await prisma.room.update({
        where: { id: oosTestRoom.id },
        data: { status: 'OUT_OF_SERVICE' },
      });

      const res = await request(app)
        .post(`/api/front-desk/check-in/${reservation.id}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(ErrorCode.ROOM_UNAVAILABLE);
      expect(res.body.error.message).toMatch(/OUT_OF_SERVICE/i);

      // Also verify passing OUT_OF_SERVICE room as roomId override is rejected
      const res2 = await request(app)
        .post(`/api/front-desk/check-in/${reservation.id}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ roomId: roomOOSId });

      expect(res2.status).toBe(409);
      expect(res2.body.error.code).toBe(ErrorCode.ROOM_UNAVAILABLE);
    });

    it('should reject check-in when room is in DIRTY status with 409 ROOM_UNAVAILABLE', async () => {
      const reservation = await createTestReservation(roomDirtyId);

      const res = await request(app)
        .post(`/api/front-desk/check-in/${reservation.id}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(ErrorCode.ROOM_UNAVAILABLE);
      expect(res.body.error.message).toMatch(/DIRTY/i);
    });

    it('should reject check-in when room is in CLEANING status with 409 ROOM_UNAVAILABLE', async () => {
      const reservation = await createTestReservation(roomCleaningId);

      const res = await request(app)
        .post(`/api/front-desk/check-in/${reservation.id}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(ErrorCode.ROOM_UNAVAILABLE);
      expect(res.body.error.message).toMatch(/CLEANING/i);
    });

    it('should reject check-in when room is in OCCUPIED status with 409 ROOM_UNAVAILABLE', async () => {
      const reservation = await createTestReservation(roomOccupiedId);

      const res = await request(app)
        .post(`/api/front-desk/check-in/${reservation.id}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(ErrorCode.ROOM_UNAVAILABLE);
      expect(res.body.error.message).toMatch(/OCCUPIED/i);
    });

    it('should reject check-in if reservation has no assigned room and no roomId provided', async () => {
      // Create reservation without specific roomId (auto-assign pool)
      const reservation = await createTestReservation();
      // Ensure roomId is null
      await prisma.reservation.update({
        where: { id: reservation.id },
        data: { roomId: null },
      });

      const res = await request(app)
        .post(`/api/front-desk/check-in/${reservation.id}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe(ErrorCode.VALIDATION_ERROR);
      expect(res.body.error.message).toMatch(/No room assigned/i);
    });

    it('should reject check-in when stored room status is RESERVED with 409 ROOM_UNAVAILABLE (RESERVED is derived, never stored)', async () => {
      const reservation = await createTestReservation(roomReservedId);

      const res = await request(app)
        .post(`/api/front-desk/check-in/${reservation.id}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(ErrorCode.ROOM_UNAVAILABLE);
      expect(res.body.error.message).toMatch(/RESERVED/i);
    });

    it('should succeed check-in when room stored status is AVAILABLE (effectiveStatus RESERVED), update room to OCCUPIED and record AuditLog', async () => {
      const reservation = await createTestReservation(roomAvailableId);

      const res = await request(app)
        .post(`/api/front-desk/check-in/${reservation.id}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});

      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('CHECKED_IN');
      expect(res.body.data.actualCheckIn).toBeDefined();

      const updatedRoom = await prisma.room.findUnique({ where: { id: roomAvailableId } });
      expect(updatedRoom?.status).toBe('OCCUPIED');

      const checkInAudit = await prisma.auditLog.findFirst({
        where: { entityId: reservation.id, action: 'CHECK_IN' },
      });
      expect(checkInAudit).toBeDefined();

      const roomAudit = await prisma.auditLog.findFirst({
        where: { entityId: roomAvailableId, action: 'ROOM_STATUS_UPDATED' },
      });
      expect(roomAudit).toBeDefined();
    });

    it('should accept roomId override in check-in body and assign target room atomically', async () => {
      // Create a fresh available room for override test
      const freshRoom = await prisma.room.create({
        data: {
          hotelId,
          roomTypeId,
          floorId,
          roomNumber: `599-${testSuffix}`,
          status: 'AVAILABLE',
        },
      });
      createdRoomIds.push(freshRoom.id);

      // Create reservation without assigned room
      const reservation = await createTestReservation();
      await prisma.reservation.update({
        where: { id: reservation.id },
        data: { roomId: null },
      });

      // Check-in providing roomId in request body
      const res = await request(app)
        .post(`/api/front-desk/check-in/${reservation.id}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ roomId: freshRoom.id });

      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('CHECKED_IN');
      expect(res.body.data.roomId).toBe(freshRoom.id);

      const roomAfter = await prisma.room.findUnique({ where: { id: freshRoom.id } });
      expect(roomAfter?.status).toBe('OCCUPIED');
    });
  });

  // ═════════════════════════════════════════════════════════════════════════════
  // PART 2: Atomic Walk-In Check-In (POST /api/front-desk/walk-in)
  // ═════════════════════════════════════════════════════════════════════════════
  describe('Part 2: Atomic Walk-In Check-In (POST /api/front-desk/walk-in)', () => {
    it('should atomically check-in existing guest into AVAILABLE room, open folio and set room OCCUPIED', async () => {
      // Create a fresh room for walk-in
      const walkInRoom = await prisma.room.create({
        data: {
          hotelId,
          roomTypeId,
          floorId,
          roomNumber: `520-${testSuffix}`,
          status: 'AVAILABLE',
        },
      });
      createdRoomIds.push(walkInRoom.id);

      const res = await request(app)
        .post('/api/front-desk/walk-in')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({
          guestId: testGuestId,
          roomTypeId,
          roomId: walkInRoom.id,
          checkOutDate: futureDateStr(3),
          adults: 1,
          specialRequests: 'Quiet room near elevator',
        });

      expect(res.status).toBe(201);
      expect(res.body.data.status).toBe('CHECKED_IN');
      expect(res.body.data.source).toBe('WALK_IN');
      expect(res.body.data.actualCheckIn).toBeDefined();
      expect(res.body.data.roomId).toBe(walkInRoom.id);
      expect(res.body.data.folios).toBeDefined();
      expect(res.body.data.folios.length).toBeGreaterThan(0);
      expect(res.body.data.folios[0].status).toBe('OPEN');

      createdReservationIds.push(res.body.data.id);

      // Verify room was marked OCCUPIED
      const updatedRoom = await prisma.room.findUnique({ where: { id: walkInRoom.id } });
      expect(updatedRoom?.status).toBe('OCCUPIED');

      // Verify AuditLog written
      const auditEntry = await prisma.auditLog.findFirst({
        where: { entityId: res.body.data.id },
      });
      expect(auditEntry).toBeDefined();
    });

    it('should atomically register new walk-in guest without email and check them in', async () => {
      const walkInRoom2 = await prisma.room.create({
        data: {
          hotelId,
          roomTypeId,
          floorId,
          roomNumber: `521-${testSuffix}`,
          status: 'AVAILABLE',
        },
      });
      createdRoomIds.push(walkInRoom2.id);

      const walkInPhone = `+251933${testSuffix}`;
      const res = await request(app)
        .post('/api/front-desk/walk-in')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({
          guest: {
            firstName: 'Derartu',
            lastName: `Tulu-${testSuffix}`,
            phone: walkInPhone,
            nationality: 'Ethiopian',
            idType: 'NATIONAL_ID',
            idNumber: `ID-TULU-${testSuffix}`,
            // Optional email completely omitted
          },
          roomTypeId,
          roomId: walkInRoom2.id,
          checkOutDate: futureDateStr(2),
          adults: 2,
        });

      expect(res.status).toBe(201);
      expect(res.body.data.status).toBe('CHECKED_IN');
      expect(res.body.data.source).toBe('WALK_IN');
      expect(res.body.data.roomId).toBe(walkInRoom2.id);

      createdReservationIds.push(res.body.data.id);

      // Confirm guest was created with email null
      const createdGuest = await prisma.guest.findFirst({
        where: { phone: walkInPhone },
      });
      expect(createdGuest).toBeDefined();
      expect(createdGuest?.email).toBeNull();
      createdGuestIds.push(createdGuest!.id);

      // Confirm room updated to OCCUPIED
      const roomCheck = await prisma.room.findUnique({ where: { id: walkInRoom2.id } });
      expect(roomCheck?.status).toBe('OCCUPIED');
    });

    it('should reject walk-in check-in if target room is in DIRTY status with 409 ROOM_UNAVAILABLE', async () => {
      const res = await request(app)
        .post('/api/front-desk/walk-in')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({
          guestId: testGuestId,
          roomTypeId,
          roomId: roomDirtyId,
          checkOutDate: futureDateStr(3),
          adults: 1,
        });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(ErrorCode.ROOM_UNAVAILABLE);
      expect(res.body.error.message).toMatch(/DIRTY/i);
    });

    it('should reject walk-in check-in if target room is in MAINTENANCE status with 409 ROOM_UNAVAILABLE', async () => {
      const res = await request(app)
        .post('/api/front-desk/walk-in')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({
          guestId: testGuestId,
          roomTypeId,
          roomId: roomMaintenanceId,
          checkOutDate: futureDateStr(3),
          adults: 1,
        });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(ErrorCode.ROOM_UNAVAILABLE);
      expect(res.body.error.message).toMatch(/MAINTENANCE/i);
    });

    it('should reject walk-in check-in if checkOutDate is invalid or past', async () => {
      const freshRoom = await prisma.room.create({
        data: {
          hotelId,
          roomTypeId,
          floorId,
          roomNumber: `522-${testSuffix}`,
          status: 'AVAILABLE',
        },
      });
      createdRoomIds.push(freshRoom.id);

      const res = await request(app)
        .post('/api/front-desk/walk-in')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({
          guestId: testGuestId,
          roomTypeId,
          roomId: freshRoom.id,
          checkOutDate: '2020-01-01', // Past date
          adults: 1,
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe(ErrorCode.VALIDATION_ERROR);
    });
  });
});
