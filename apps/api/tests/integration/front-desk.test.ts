import { createServer } from 'http';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import { ROLES } from '@ehms/config';
import { createApp } from '../../src/app';
import { prisma } from '../../src/config/database';
import { initSocket, getIO } from '../../src/config/socket';
import { ErrorCode } from '@ehms/types';
import { addCalendarDays, todayInHotelTz } from '@ehms/utils';
import { AUDIT_ACTIONS } from '../../src/shared/utils/audit';
import {
  resetTestData,
  seedTestBaseline,
  createUser,
  loginAs,
  createRoom,
  createGuest,
} from '../helpers';

const app = createApp();

describe('Phase 5 Front-Desk Integration Tests & Socket.IO Room Board', () => {
  let receptionistToken: string;
  let managerToken: string;
  let managerUserId: string;
  let hotelId: string;
  let roomTypeId: string;
  let floorId: string;
  let testGuestId: string;

  const testSuffix = Date.now().toString().slice(-6);
  const createdReservationIds: string[] = [];
  const createdRoomIds: string[] = [];
  const createdGuestIds: string[] = [];
  let dateCounter = 1;

  beforeAll(async () => {
    await resetTestData();
    const { hotel } = await seedTestBaseline();
    hotelId = hotel.id;

    const [recUser, mgrUser] = await Promise.all([
      createUser(ROLES.RECEPTIONIST, { hotelId }),
      createUser(ROLES.HOTEL_MANAGER, { hotelId }),
    ]);

    managerUserId = mgrUser.id;
    [receptionistToken, managerToken] = await Promise.all([
      loginAs(ROLES.RECEPTIONIST, { email: recUser.email, password: recUser.plainPassword }),
      loginAs(ROLES.HOTEL_MANAGER, { email: mgrUser.email, password: mgrUser.plainPassword }),
    ]);

    const seedRoom = await createRoom({ hotelId, roomNumber: `700-${testSuffix}`, status: 'AVAILABLE' });
    roomTypeId = seedRoom.roomTypeId;
    floorId = seedRoom.floorId;
    createdRoomIds.push(seedRoom.id);

    const guest = await createGuest({
      firstName: 'Derartu',
      lastName: `Tulu-${testSuffix}`,
      phone: `+251913${testSuffix}`,
      email: `derartu.${testSuffix}@runner.et`,
      idType: 'PASSPORT',
      idNumber: `P-DER-${testSuffix}`,
    });
    testGuestId = guest.id;
    createdGuestIds.push(guest.id);
  });

  afterAll(async () => {
    await resetTestData();
  });

  function getUniqueDates() {
    const todayStr = todayInHotelTz('Africa/Addis_Ababa');
    const offset = dateCounter++;
    return {
      checkInDate: todayStr,
      checkOutDate: addCalendarDays(todayStr, 1 + offset),
    };
  }

  async function createTestRoom(roomNumber: string, status: any = 'AVAILABLE') {
    const room = await prisma.room.create({
      data: {
        hotelId,
        roomTypeId,
        floorId,
        roomNumber: `${roomNumber}-${testSuffix}`,
        status,
      },
    });
    createdRoomIds.push(room.id);
    return room;
  }

  async function createTestReservation(roomId?: string, status: any = 'CONFIRMED') {
    const dates = getUniqueDates();
    const res = await request(app)
      .post('/api/reservations')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        guestId: testGuestId,
        roomTypeId,
        roomId: roomId || undefined,
        checkInDate: dates.checkInDate,
        checkOutDate: dates.checkOutDate,
        adults: 1,
        source: 'PHONE',
      });

    expect(res.status).toBe(201);
    createdReservationIds.push(res.body.data.id);

    if (status !== 'CONFIRMED') {
      await prisma.reservation.update({
        where: { id: res.body.data.id },
        data: { status },
      });
    }

    return res.body.data;
  }

  describe('Part 1: Room Status Guards on Check-In', () => {
    it('should reject checking into a MAINTENANCE room with 409 ROOM_UNAVAILABLE', async () => {
      const room = await createTestRoom('701', 'AVAILABLE');
      const reservation = await createTestReservation(room.id);

      await prisma.room.update({
        where: { id: room.id },
        data: { status: 'MAINTENANCE' },
      });

      const res = await request(app)
        .post(`/api/front-desk/check-in/${reservation.id}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(ErrorCode.ROOM_UNAVAILABLE);
      expect(res.body.error.message).toMatch(/MAINTENANCE/i);
    });

    it('should reject checking into an OUT_OF_SERVICE room with 409 ROOM_UNAVAILABLE', async () => {
      const room = await createTestRoom('702', 'AVAILABLE');
      const reservation = await createTestReservation(room.id);

      await prisma.room.update({
        where: { id: room.id },
        data: { status: 'OUT_OF_SERVICE' },
      });

      const res = await request(app)
        .post(`/api/front-desk/check-in/${reservation.id}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(ErrorCode.ROOM_UNAVAILABLE);
      expect(res.body.error.message).toMatch(/OUT_OF_SERVICE/i);
    });

    it('should reject checking into a DIRTY room with 409 ROOM_UNAVAILABLE', async () => {
      const room = await createTestRoom('703', 'AVAILABLE');
      const reservation = await createTestReservation(room.id);

      await prisma.room.update({
        where: { id: room.id },
        data: { status: 'DIRTY' },
      });

      const res = await request(app)
        .post(`/api/front-desk/check-in/${reservation.id}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(ErrorCode.ROOM_UNAVAILABLE);
      expect(res.body.error.message).toMatch(/DIRTY/i);
    });
  });

  describe('Part 2: Atomic Walk-In Check-In & Audit Logging', () => {
    it('should create a CHECKED_IN reservation, OPEN folio, set room to OCCUPIED, and write audit_logs', async () => {
      const room = await createTestRoom('704', 'AVAILABLE');

      const walkInPayload = {
        guest: {
          firstName: 'Abebe',
          lastName: `Bikila-${testSuffix}`,
          phone: `+251914${testSuffix}`,
          email: null,
          nationality: 'Ethiopian',
          idType: 'NATIONAL_ID',
          idNumber: `ETH-${testSuffix}`,
        },
        roomTypeId,
        roomId: room.id,
        checkOutDate: '2027-08-10',
        adults: 1,
        children: 0,
        specialRequests: 'Ground floor preferred',
      };

      const res = await request(app)
        .post('/api/front-desk/walk-in')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send(walkInPayload);

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);

      const reservationId = res.body.data.id;
      createdReservationIds.push(reservationId);

      // Verify reservation state
      const dbRes = await prisma.reservation.findUnique({
        where: { id: reservationId },
        include: { folios: true, room: true },
      });

      expect(dbRes?.status).toBe('CHECKED_IN');
      expect(dbRes?.source).toBe('WALK_IN');
      expect(dbRes?.actualCheckIn).not.toBeNull();
      expect(dbRes?.roomId).toBe(room.id);

      // Verify open folio created
      expect(dbRes?.folios.length).toBeGreaterThan(0);
      expect(dbRes?.folios[0].status).toBe('OPEN');

      // Verify room status updated to OCCUPIED
      const dbRoom = await prisma.room.findUnique({ where: { id: room.id } });
      expect(dbRoom?.status).toBe('OCCUPIED');

      // Verify audit_logs entry
      const audit = await prisma.auditLog.findFirst({
        where: {
          action: AUDIT_ACTIONS.WALK_IN_CHECK_IN,
          entityId: reservationId,
        },
      });
      expect(audit).not.toBeNull();
      expect(audit?.entityType).toBe('Reservation');
    });
  });

  describe('Part 3: Multi-Folio Check-Out Unpaid Balance Guard', () => {
    it('should block check-out with 409 BALANCE_DUE when a second open folio has unpaid balance while first folio is 0', async () => {
      const room = await createTestRoom('705', 'OCCUPIED');

      const reservation = await prisma.reservation.create({
        data: {
          hotel: { connect: { id: hotelId } },
          room: { connect: { id: room.id } },
          roomType: { connect: { id: roomTypeId } },
          createdByUser: { connect: { id: managerUserId } },
          checkInDate: new Date('2027-07-20'),
          checkOutDate: new Date('2027-07-25'),
          adults: 1,
          source: 'PHONE',
          status: 'CHECKED_IN',
          actualCheckIn: new Date(),
          totalAmount: 3000,
          confirmationNumber: `CO-705-${testSuffix}`,
        },
      });
      createdReservationIds.push(reservation.id);

      // Folio 1: 1000 charge - 1000 payment = 0 balance
      const folio1 = await prisma.folio.create({
        data: {
          reservationId: reservation.id,
          folioNumber: `FD-FOL-705-1-${testSuffix}`,
          status: 'OPEN',
        },
      });
      await prisma.folioCharge.create({
        data: {
          folioId: folio1.id,
          chargeType: 'ROOM_RATE',
          description: 'Night 1',
          amount: 1000,
          quantity: 1,
          unitPrice: 1000,
          postedBy: managerUserId,
        },
      });
      await prisma.payment.create({
        data: {
          folioId: folio1.id,
          reservationId: reservation.id,
          amount: 1000,
          method: 'CASH',
          status: 'COMPLETED',
          processedBy: managerUserId,
        },
      });

      // Folio 2: 500 charge - 0 payment = 500 unpaid balance
      const folio2 = await prisma.folio.create({
        data: {
          reservationId: reservation.id,
          folioNumber: `FD-FOL-705-2-${testSuffix}`,
          status: 'OPEN',
        },
      });
      await prisma.folioCharge.create({
        data: {
          folioId: folio2.id,
          chargeType: 'FNB',
          description: 'Dinner banquet',
          amount: 500,
          quantity: 1,
          unitPrice: 500,
          postedBy: managerUserId,
        },
      });

      const res = await request(app)
        .post(`/api/front-desk/check-out/${reservation.id}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(ErrorCode.BALANCE_DUE);
      expect(res.body.error.details.balance).toBe(500);

      // Verify reservation and room are not checked out
      const checkRes = await prisma.reservation.findUnique({ where: { id: reservation.id } });
      expect(checkRes?.status).toBe('CHECKED_IN');
      const checkRoom = await prisma.room.findUnique({ where: { id: room.id } });
      expect(checkRoom?.status).toBe('OCCUPIED');
    });
  });

  describe('Part 4: Audited Manager Override Security & Validation', () => {
    let overrideReservationId: string;
    let overrideRoomId: string;

    beforeAll(async () => {
      const room = await createTestRoom('706', 'OCCUPIED');
      overrideRoomId = room.id;

      const reservation = await prisma.reservation.create({
        data: {
          hotel: { connect: { id: hotelId } },
          room: { connect: { id: room.id } },
          roomType: { connect: { id: roomTypeId } },
          createdByUser: { connect: { id: managerUserId } },
          checkInDate: new Date('2027-07-26'),
          checkOutDate: new Date('2027-07-28'),
          adults: 1,
          source: 'PHONE',
          status: 'CHECKED_IN',
          actualCheckIn: new Date(),
          totalAmount: 2000,
          confirmationNumber: `CO-706-${testSuffix}`,
        },
      });
      overrideReservationId = reservation.id;
      createdReservationIds.push(reservation.id);

      const folio = await prisma.folio.create({
        data: {
          reservationId: reservation.id,
          folioNumber: `FD-FOL-706-${testSuffix}`,
          status: 'OPEN',
        },
      });
      await prisma.folioCharge.create({
        data: {
          folioId: folio.id,
          chargeType: 'ROOM_RATE',
          description: 'Room Charge',
          amount: 2000,
          quantity: 1,
          unitPrice: 2000,
          postedBy: managerUserId,
        },
      });
    });

    it('should reject Receptionist attempting overrideBalance: true with 403 FORBIDDEN', async () => {
      const res = await request(app)
        .post(`/api/front-desk/check-out/${overrideReservationId}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({
          overrideBalance: true,
          overrideReason: 'Receptionist attempting override',
        });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe(ErrorCode.FORBIDDEN);
    });

    it('should reject Hotel Manager attempting override without overrideReason with 400 VALIDATION_ERROR', async () => {
      const res = await request(app)
        .post(`/api/front-desk/check-out/${overrideReservationId}`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ overrideBalance: true });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe(ErrorCode.VALIDATION_ERROR);
    });

    it('should succeed when Hotel Manager provides overrideReason and record AuditLog entry', async () => {
      const reason = 'Corporate VIP direct invoice authorization by Hotel Manager';

      const res = await request(app)
        .post(`/api/front-desk/check-out/${overrideReservationId}`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({
          overrideBalance: true,
          overrideReason: reason,
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);

      // Verify AuditLog entry
      const audit = await prisma.auditLog.findFirst({
        where: {
          action: AUDIT_ACTIONS.CHECKOUT_BALANCE_OVERRIDE,
          entityId: overrideReservationId,
        },
      });
      expect(audit).not.toBeNull();
      expect(audit?.userId).toBe(managerUserId);
      const changes = audit?.changes as any;
      expect(changes.unpaidBalance).toBe(2000);
      expect(changes.overrideReason).toBe(reason);
    });
  });

  describe('Part 5: Successful Check-Out, Auto-Dirty & Housekeeping Task', () => {
    it('should set room to DIRTY, close all folios, and create a PENDING CHECKOUT_CLEAN housekeeping task', async () => {
      const room = await createTestRoom('707', 'OCCUPIED');

      const reservation = await prisma.reservation.create({
        data: {
          hotel: { connect: { id: hotelId } },
          room: { connect: { id: room.id } },
          roomType: { connect: { id: roomTypeId } },
          createdByUser: { connect: { id: managerUserId } },
          checkInDate: new Date('2027-07-29'),
          checkOutDate: new Date('2027-07-31'),
          adults: 1,
          source: 'PHONE',
          status: 'CHECKED_IN',
          actualCheckIn: new Date(),
          totalAmount: 1200,
          confirmationNumber: `CO-707-${testSuffix}`,
        },
      });
      createdReservationIds.push(reservation.id);

      // Fully paid folio
      const folio = await prisma.folio.create({
        data: {
          reservationId: reservation.id,
          folioNumber: `FD-FOL-707-${testSuffix}`,
          status: 'OPEN',
        },
      });
      await prisma.folioCharge.create({
        data: {
          folioId: folio.id,
          chargeType: 'ROOM_RATE',
          description: 'Standard Stay',
          amount: 1200,
          quantity: 1,
          unitPrice: 1200,
          postedBy: managerUserId,
        },
      });
      await prisma.payment.create({
        data: {
          folioId: folio.id,
          reservationId: reservation.id,
          amount: 1200,
          method: 'CASH',
          status: 'COMPLETED',
          processedBy: managerUserId,
        },
      });

      const res = await request(app)
        .post(`/api/front-desk/check-out/${reservation.id}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});

      expect(res.status).toBe(200);

      // 1. Verify reservation COMPLETED
      const updatedRes = await prisma.reservation.findUnique({
        where: { id: reservation.id },
      });
      expect(updatedRes?.status).toBe('COMPLETED');
      expect(updatedRes?.actualCheckOut).not.toBeNull();

      // 2. Verify all folios CLOSED
      const updatedFolios = await prisma.folio.findMany({
        where: { reservationId: reservation.id },
      });
      expect(updatedFolios.every((f) => f.status === 'CLOSED')).toBe(true);

      // 3. Verify room status is DIRTY
      const updatedRoom = await prisma.room.findUnique({ where: { id: room.id } });
      expect(updatedRoom?.status).toBe('DIRTY');

      // 4. Verify HousekeepingTask created
      const addisToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Addis_Ababa' }).format(new Date());
      const hkTask = await prisma.housekeepingTask.findFirst({
        where: { roomId: room.id },
      });
      expect(hkTask).not.toBeNull();
      expect(hkTask?.taskType).toBe('CHECKOUT_CLEAN');
      expect(hkTask?.status).toBe('PENDING');
      expect(hkTask?.priority).toBe('HIGH');
      expect(hkTask?.scheduledDate.toISOString().split('T')[0]).toBe(addisToday);
    });
  });

  describe('Part 6: Socket.IO Live Room Board room:status-changed Event Broadcast', () => {
    it('should broadcast room:status-changed on manual room status update with { hotelId, roomId, roomNumber, previousStatus, newStatus, reservationId }', async () => {
      const room = await createTestRoom('708', 'DIRTY');
      const httpServer = createServer(app);
      initSocket(httpServer);
      const io = getIO();
      const emittedEvents: Array<{ event: string; payload: any }> = [];

      // Spy on io.to()
      const originalTo = io.to.bind(io);
      const toSpy = vi.spyOn(io, 'to').mockImplementation((roomChannel: string) => {
        const operator = originalTo(roomChannel);
        return {
          ...operator,
          emit: (event: string, ...args: any[]) => {
            emittedEvents.push({ event, payload: args[0] });
            return operator.emit(event, ...args);
          },
        } as any;
      });

      try {
        const res = await request(app)
          .put(`/api/rooms/${room.id}/status`)
          .set('Authorization', `Bearer ${managerToken}`)
          .send({ status: 'CLEANING', notes: 'Housekeeper assigned' });

        expect(res.status).toBe(200);

        // Verify room:status-changed was broadcast to hotel room channel
        expect(toSpy).toHaveBeenCalledWith(`hotel:${hotelId}`);
        const statusChangedEvent = emittedEvents.find((e) => e.event === 'room:status-changed');
        expect(statusChangedEvent).toBeDefined();
        expect(statusChangedEvent?.payload).toMatchObject({
          hotelId,
          roomId: room.id,
          roomNumber: room.roomNumber,
          previousStatus: 'DIRTY',
          newStatus: 'CLEANING',
          reservationId: null,
        });
      } finally {
        toSpy.mockRestore();
        await new Promise<void>((resolve) => io.close(() => resolve()));
      }
    });
  });
});
