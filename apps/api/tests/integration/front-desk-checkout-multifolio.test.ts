import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { ROLES } from '@ehms/config';
import { createApp } from '../../src/app';
import { prisma } from '../../src/config/database';
import { ErrorCode } from '@ehms/types';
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

describe('Phase 5 Integration Tests: Multi-Folio Check-Out, Manager Override & Housekeeping', () => {
  let receptionistToken: string;
  let managerToken: string;
  let managerUserId: string;
  let adminToken: string;
  let adminUserId: string;

  let hotelId: string;
  let roomTypeId: string;
  let floorId: string;
  let testGuestId: string;

  const testSuffix = Date.now().toString().slice(-6);
  const createdReservationIds: string[] = [];
  const createdRoomIds: string[] = [];
  const createdGuestIds: string[] = [];

  beforeAll(async () => {
    await resetTestData();
    const { hotel } = await seedTestBaseline();
    hotelId = hotel.id;

    const [recUser, mgrUser, adminUser] = await Promise.all([
      createUser(ROLES.RECEPTIONIST, { hotelId }),
      createUser(ROLES.HOTEL_MANAGER, { hotelId }),
      createUser(ROLES.SUPER_ADMIN, { hotelId }),
    ]);

    managerUserId = mgrUser.id;
    adminUserId = adminUser.id;

    [receptionistToken, managerToken, adminToken] = await Promise.all([
      loginAs(ROLES.RECEPTIONIST, { email: recUser.email, password: recUser.plainPassword }),
      loginAs(ROLES.HOTEL_MANAGER, { email: mgrUser.email, password: mgrUser.plainPassword }),
      loginAs(ROLES.SUPER_ADMIN, { email: adminUser.email, password: adminUser.plainPassword }),
    ]);

    const seedRoom = await createRoom({ hotelId, roomNumber: `700-${testSuffix}`, status: 'AVAILABLE' });
    roomTypeId = seedRoom.roomTypeId;
    floorId = seedRoom.floorId;
    createdRoomIds.push(seedRoom.id);

    const guest = await createGuest({
      firstName: 'Kenenisa',
      lastName: `Bekele-${testSuffix}`,
      phone: `+251912${testSuffix}`,
      email: `kenenisa.${testSuffix}@runner.et`,
      idType: 'PASSPORT',
      idNumber: `P-KEN-${testSuffix}`,
    });
    testGuestId = guest.id;
    createdGuestIds.push(guest.id);
  });

  afterAll(async () => {
    await resetTestData();
  });

  async function createTestCheckedInReservation(opts: {
    roomNumber: string;
    foliosData: Array<{
      charges: Array<{ amount: number; description: string; chargeType: 'ROOM_RATE' | 'FNB' | 'MINIBAR' | 'LAUNDRY' | 'MISC' }>;
      payments: Array<{ amount: number; status: 'COMPLETED' | 'PENDING' | 'FAILED' }>;
    }>;
  }) {
    // 1. Create room
    const room = await prisma.room.create({
      data: {
        hotelId,
        roomTypeId,
        floorId,
        roomNumber: `${opts.roomNumber}-${testSuffix}`,
        status: 'OCCUPIED',
      },
    });
    createdRoomIds.push(room.id);

    // 2. Create reservation
    const reservation = await prisma.reservation.create({
      data: {
        hotel: { connect: { id: hotelId } },
        room: { connect: { id: room.id } },
        roomType: { connect: { id: roomTypeId } },
        createdByUser: { connect: { id: managerUserId } },
        checkInDate: new Date('2027-04-01'),
        checkOutDate: new Date('2027-04-05'),
        adults: 1,
        source: 'PHONE',
        status: 'CHECKED_IN',
        actualCheckIn: new Date(),
        totalAmount: 4000,
        confirmationNumber: `CO-${opts.roomNumber}-${testSuffix}`,
      },
    });
    createdReservationIds.push(reservation.id);

    // 3. Link guest
    await prisma.reservationGuest.create({
      data: {
        reservationId: reservation.id,
        guestId: testGuestId,
        isPrimary: true,
      },
    });

    // 4. Create folios with charges and payments
    let fCount = 1;
    for (const fData of opts.foliosData) {
      const folio = await prisma.folio.create({
        data: {
          reservationId: reservation.id,
          folioNumber: `MF-FOL-${opts.roomNumber}-${fCount}-${testSuffix}`,
          status: 'OPEN',
        },
      });

      for (const ch of fData.charges) {
        await prisma.folioCharge.create({
          data: {
            folioId: folio.id,
            chargeType: ch.chargeType,
            description: ch.description,
            amount: ch.amount,
            quantity: 1,
            unitPrice: ch.amount,
            postedBy: managerUserId,
          },
        });
      }

      for (const py of fData.payments) {
        await prisma.payment.create({
          data: {
            folioId: folio.id,
            reservationId: reservation.id,
            amount: py.amount,
            method: 'CASH',
            status: py.status,
            processedBy: managerUserId,
          },
        });
      }

      fCount++;
    }

    return { reservation, room };
  }

  describe('Multi-Folio Unpaid Balance Validation', () => {
    it('should block check-out when second open folio has unpaid balance while first open folio is zero balance', async () => {
      // Folio 1: 1000 charge - 1000 payment = 0 balance
      // Folio 2: 450 charge - 0 payment = 450 unpaid balance
      const { reservation, room } = await createTestCheckedInReservation({
        roomNumber: '601',
        foliosData: [
          {
            charges: [{ amount: 1000, description: 'Room Charge Night 1', chargeType: 'ROOM_RATE' }],
            payments: [{ amount: 1000, status: 'COMPLETED' }],
          },
          {
            charges: [{ amount: 450, description: 'Restaurant Dinner', chargeType: 'FNB' }],
            payments: [],
          },
        ],
      });

      const res = await request(app)
        .post(`/api/front-desk/check-out/${reservation.id}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(ErrorCode.BALANCE_DUE);
      expect(res.body.error.details.balance).toBe(450);

      // Verify room remains OCCUPIED and reservation remains CHECKED_IN
      const checkRoom = await prisma.room.findUnique({ where: { id: room.id } });
      expect(checkRoom?.status).toBe('OCCUPIED');

      const checkRes = await prisma.reservation.findUnique({ where: { id: reservation.id } });
      expect(checkRes?.status).toBe('CHECKED_IN');
    });

    it('should sum charges minus completed payments across ALL open folios', async () => {
      // Folio 1: 600 charge - 200 completed payment = 400 balance
      // Folio 2: 300 charge - 100 completed payment (and 100 PENDING payment ignored) = 200 balance
      // Total unpaid balance: 400 + 200 = 600
      const { reservation } = await createTestCheckedInReservation({
        roomNumber: '602',
        foliosData: [
          {
            charges: [{ amount: 600, description: 'Room Charge', chargeType: 'ROOM_RATE' }],
            payments: [{ amount: 200, status: 'COMPLETED' }],
          },
          {
            charges: [{ amount: 300, description: 'Spa Service', chargeType: 'MISC' }],
            payments: [
              { amount: 100, status: 'COMPLETED' },
              { amount: 100, status: 'PENDING' }, // Pending payments do not reduce balance
            ],
          },
        ],
      });

      const res = await request(app)
        .post(`/api/front-desk/check-out/${reservation.id}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(ErrorCode.BALANCE_DUE);
      expect(res.body.error.details.balance).toBe(600);
    });

    it('should reject check-out if reservation is not in CHECKED_IN status', async () => {
      // Create confirmed reservation
      const room = await prisma.room.create({
        data: {
          hotelId,
          roomTypeId,
          floorId,
          roomNumber: `603-${testSuffix}`,
          status: 'AVAILABLE',
        },
      });
      createdRoomIds.push(room.id);

      const reservation = await prisma.reservation.create({
        data: {
          hotel: { connect: { id: hotelId } },
          room: { connect: { id: room.id } },
          roomType: { connect: { id: roomTypeId } },
          createdByUser: { connect: { id: managerUserId } },
          checkInDate: new Date('2027-04-10'),
          checkOutDate: new Date('2027-04-12'),
          adults: 1,
          source: 'PHONE',
          status: 'CONFIRMED',
          totalAmount: 2000,
          confirmationNumber: `CO-603-${testSuffix}`,
        },
      });
      createdReservationIds.push(reservation.id);

      const res = await request(app)
        .post(`/api/front-desk/check-out/${reservation.id}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe(ErrorCode.VALIDATION_ERROR);
    });
  });

  describe('Audited Manager Override Security & Validation', () => {
    it('should reject override when requested by a Receptionist with 403 FORBIDDEN', async () => {
      const { reservation } = await createTestCheckedInReservation({
        roomNumber: '604',
        foliosData: [
          {
            charges: [{ amount: 800, description: 'Room Charge', chargeType: 'ROOM_RATE' }],
            payments: [],
          },
        ],
      });

      const res = await request(app)
        .post(`/api/front-desk/check-out/${reservation.id}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({
          overrideBalance: true,
          overrideReason: 'Receptionist attempting override',
        });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe(ErrorCode.FORBIDDEN);
      expect(res.body.error.message).toMatch(/Only a Hotel Manager or Super Admin/i);
    });

    it('should reject manager override when overrideReason is missing or empty with 400 VALIDATION_ERROR', async () => {
      const { reservation } = await createTestCheckedInReservation({
        roomNumber: '605',
        foliosData: [
          {
            charges: [{ amount: 750, description: 'Room Charge', chargeType: 'ROOM_RATE' }],
            payments: [],
          },
        ],
      });

      // Missing reason
      const resMissing = await request(app)
        .post(`/api/front-desk/check-out/${reservation.id}`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ overrideBalance: true });

      expect(resMissing.status).toBe(400);
      expect(resMissing.body.error.code).toBe(ErrorCode.VALIDATION_ERROR);

      // Empty string / whitespace reason
      const resEmpty = await request(app)
        .post(`/api/front-desk/check-out/${reservation.id}`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ overrideBalance: true, overrideReason: '   ' });

      expect(resEmpty.status).toBe(400);
      expect(resEmpty.body.error.code).toBe(ErrorCode.VALIDATION_ERROR);
    });

    it('should allow Hotel Manager override with valid reason, close ALL folios, set room DIRTY, create HousekeepingTask and record audit log', async () => {
      const { reservation, room } = await createTestCheckedInReservation({
        roomNumber: '606',
        foliosData: [
          {
            charges: [{ amount: 1500, description: 'Room Charge', chargeType: 'ROOM_RATE' }],
            payments: [{ amount: 500, status: 'COMPLETED' }], // 1000 balance
          },
          {
            charges: [{ amount: 350, description: 'Mini bar consumption', chargeType: 'MINIBAR' }],
            payments: [], // 350 balance
          },
        ],
      });

      const overrideReason = 'Corporate direct billing approved by General Manager';

      const res = await request(app)
        .post(`/api/front-desk/check-out/${reservation.id}`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({
          overrideBalance: true,
          overrideReason,
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);

      // 1. Verify reservation completed
      const updatedRes = await prisma.reservation.findUnique({
        where: { id: reservation.id },
      });
      expect(updatedRes?.status).toBe('COMPLETED');
      expect(updatedRes?.actualCheckOut).not.toBeNull();

      // 2. Verify all open folios are closed
      const folios = await prisma.folio.findMany({
        where: { reservationId: reservation.id },
      });
      expect(folios.length).toBe(2);
      expect(folios.every((f) => f.status === 'CLOSED')).toBe(true);

      // 3. Verify room status is DIRTY
      const updatedRoom = await prisma.room.findUnique({
        where: { id: room.id },
      });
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

      // 5. Verify Audit Logs
      const overrideAudit = await prisma.auditLog.findFirst({
        where: {
          action: AUDIT_ACTIONS.CHECKOUT_BALANCE_OVERRIDE,
          entityId: reservation.id,
        },
      });
      expect(overrideAudit).not.toBeNull();
      expect(overrideAudit?.userId).toBe(managerUserId);
      const changes = overrideAudit?.changes as any;
      expect(changes.unpaidBalance).toBe(1350); // 1000 + 350
      expect(changes.overrideReason).toBe(overrideReason);

      const checkOutAudit = await prisma.auditLog.findFirst({
        where: {
          action: AUDIT_ACTIONS.CHECK_OUT,
          entityId: reservation.id,
        },
      });
      expect(checkOutAudit).not.toBeNull();
      expect(checkOutAudit?.userId).toBe(managerUserId);

      const roomDirtyAudit = await prisma.auditLog.findFirst({
        where: {
          action: AUDIT_ACTIONS.ROOM_STATUS_UPDATED,
          entityId: room.id,
        },
      });
      expect(roomDirtyAudit).not.toBeNull();
    });

    it('should allow Super Admin override with valid reason', async () => {
      const { reservation, room } = await createTestCheckedInReservation({
        roomNumber: '607',
        foliosData: [
          {
            charges: [{ amount: 2000, description: 'Presidential Suite surcharge', chargeType: 'ROOM_RATE' }],
            payments: [],
          },
        ],
      });

      const res = await request(app)
        .post(`/api/front-desk/check-out/${reservation.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          overrideBalance: true,
          overrideReason: 'Super Admin manual VIP override',
        });

      expect(res.status).toBe(200);

      const updatedRes = await prisma.reservation.findUnique({ where: { id: reservation.id } });
      expect(updatedRes?.status).toBe('COMPLETED');

      const updatedRoom = await prisma.room.findUnique({ where: { id: room.id } });
      expect(updatedRoom?.status).toBe('DIRTY');
    });
  });

  describe('Clean Multi-Folio Check-Out (Zero Remaining Balance)', () => {
    it('should check out cleanly when all open folios have zero balance without requiring any override', async () => {
      // Folio 1: 500 charge - 500 payment = 0 balance
      // Folio 2: 250 charge - 250 payment = 0 balance
      const { reservation, room } = await createTestCheckedInReservation({
        roomNumber: '608',
        foliosData: [
          {
            charges: [{ amount: 500, description: 'Room Charge', chargeType: 'ROOM_RATE' }],
            payments: [{ amount: 500, status: 'COMPLETED' }],
          },
          {
            charges: [{ amount: 250, description: 'Laundry', chargeType: 'LAUNDRY' }],
            payments: [{ amount: 250, status: 'COMPLETED' }],
          },
        ],
      });

      const res = await request(app)
        .post(`/api/front-desk/check-out/${reservation.id}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);

      // 1. Verify reservation COMPLETED
      const updatedRes = await prisma.reservation.findUnique({ where: { id: reservation.id } });
      expect(updatedRes?.status).toBe('COMPLETED');
      expect(updatedRes?.actualCheckOut).not.toBeNull();

      // 2. Verify all folios CLOSED
      const folios = await prisma.folio.findMany({ where: { reservationId: reservation.id } });
      expect(folios.every((f) => f.status === 'CLOSED')).toBe(true);

      // 3. Verify room status is DIRTY
      const updatedRoom = await prisma.room.findUnique({ where: { id: room.id } });
      expect(updatedRoom?.status).toBe('DIRTY');

      // 4. Verify HousekeepingTask created
      const hkTask = await prisma.housekeepingTask.findFirst({ where: { roomId: room.id } });
      expect(hkTask).not.toBeNull();
      expect(hkTask?.taskType).toBe('CHECKOUT_CLEAN');
      expect(hkTask?.status).toBe('PENDING');
      expect(hkTask?.priority).toBe('HIGH');

      // 5. Verify NO balance override audit log was generated
      const overrideAudit = await prisma.auditLog.findFirst({
        where: {
          action: AUDIT_ACTIONS.CHECKOUT_BALANCE_OVERRIDE,
          entityId: reservation.id,
        },
      });
      expect(overrideAudit).toBeNull();

      // 6. Verify standard CHECK_OUT audit log exists
      const checkOutAudit = await prisma.auditLog.findFirst({
        where: {
          action: AUDIT_ACTIONS.CHECK_OUT,
          entityId: reservation.id,
        },
      });
      expect(checkOutAudit).not.toBeNull();
    });
  });
});
