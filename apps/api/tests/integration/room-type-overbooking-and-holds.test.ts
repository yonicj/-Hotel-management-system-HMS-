import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { ROLES } from '@ehms/config';
import { ErrorCode } from '@ehms/types';
import { createApp } from '../../src/app';
import { prisma } from '../../src/config/database';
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

describe('Room-Type Overbooking Prevention, Pending Holds & Cancellation Reason', () => {
  let hotelId: string;
  let floorId: string;
  let receptionistToken: string;
  let receptionistId: string;

  beforeAll(async () => {
    await resetTestData();
    const { hotel } = await seedTestBaseline();
    hotelId = hotel.id;

    const rec = await createUser(ROLES.RECEPTIONIST, { hotelId });
    receptionistId = rec.id;
    receptionistToken = await loginAs(ROLES.RECEPTIONIST, {
      email: rec.email,
      password: rec.plainPassword,
    });

    const floor = await prisma.floor.create({
      data: { hotelId, floorNumber: 8, name: 'Eighth Floor' },
    });
    floorId = floor.id;
  });

  afterAll(async () => {
    await resetTestData();
  });

  it('concurrent room-type bookings (no roomId) for the last sellable room give one 201 and one 409 ROOM_UNAVAILABLE with first full date', async () => {
    const rt = await prisma.roomType.create({
      data: {
        hotelId,
        name: 'Concurrent Last Room Type',
        description: 'Pool race test',
        baseRate: 2200,
        maxOccupancy: 2,
      },
    });

    // 1 sellable AVAILABLE room, 1 OUT_OF_SERVICE, 1 AVAILABLE with open MaintenanceReport
    await createRoom({ hotelId, roomTypeId: rt.id, floorId, roomNumber: 'RT-101', status: 'AVAILABLE' });
    await createRoom({ hotelId, roomTypeId: rt.id, floorId, roomNumber: 'RT-102', status: 'OUT_OF_SERVICE' });
    const maintRoom = await createRoom({
      hotelId,
      roomTypeId: rt.id,
      floorId,
      roomNumber: 'RT-103',
      status: 'AVAILABLE',
    });
    await prisma.maintenanceReport.create({
      data: {
        roomId: maintRoom.id,
        reportedBy: receptionistId,
        issueType: 'ELECTRICAL',
        description: 'Open maintenance prevents selling room',
        status: 'REPORTED',
      },
    });

    const guest1 = await createGuest();
    const guest2 = await createGuest();

    const [r1, r2] = await Promise.allSettled([
      request(app)
        .post('/api/reservations')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({
          guestId: guest1.id,
          roomTypeId: rt.id,
          checkInDate: '2027-03-10',
          checkOutDate: '2027-03-13',
          adults: 1,
        }),
      request(app)
        .post('/api/reservations')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({
          guestId: guest2.id,
          roomTypeId: rt.id,
          checkInDate: '2027-03-10',
          checkOutDate: '2027-03-13',
          adults: 1,
        }),
    ]);

    expect(r1.status).toBe('fulfilled');
    expect(r2.status).toBe('fulfilled');
    const responses = [
      (r1 as PromiseFulfilledResult<request.Response>).value,
      (r2 as PromiseFulfilledResult<request.Response>).value,
    ];

    const created = responses.filter((r) => r.status === 201);
    const rejected = responses.filter((r) => r.status === 409);

    expect(created).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].body.error.code).toBe(ErrorCode.ROOM_UNAVAILABLE);
    expect(rejected[0].body.error.details?.fullDate).toBe('2027-03-10');
  });

  it('accepts a 3-night booking overlapping two shorter non-overlapping bookings when capacity allows, and reports first full night when saturated', async () => {
    const rt = await prisma.roomType.create({
      data: {
        hotelId,
        name: 'Per-Night Capacity Twin',
        description: '2 sellable rooms',
        baseRate: 1800,
        maxOccupancy: 2,
      },
    });

    const room1 = await createRoom({ hotelId, roomTypeId: rt.id, floorId, roomNumber: 'PN-201', status: 'AVAILABLE' });
    const room2 = await createRoom({ hotelId, roomTypeId: rt.id, floorId, roomNumber: 'PN-202', status: 'AVAILABLE' });
    const guest = await createGuest();

    // Night 1 occupied on room1 (Apr 1 -> Apr 2)
    const short1 = await request(app)
      .post('/api/reservations')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        guestId: guest.id,
        roomTypeId: rt.id,
        roomId: room1.id,
        checkInDate: '2027-04-01',
        checkOutDate: '2027-04-02',
        adults: 1,
      });
    expect(short1.status).toBe(201);

    // Night 3 occupied on room2 (Apr 3 -> Apr 4) — never overlaps short1
    const short2 = await request(app)
      .post('/api/reservations')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        guestId: guest.id,
        roomTypeId: rt.id,
        roomId: room2.id,
        checkInDate: '2027-04-03',
        checkOutDate: '2027-04-04',
        adults: 1,
      });
    expect(short2.status).toBe(201);

    // Naive total overlap count (2 >= 2 sellable) would have wrongly rejected;
    // per-night counts are [1, 0, 1] < 2 so the 3-night Apr 1 -> Apr 4 request succeeds!
    const threeNight = await request(app)
      .post('/api/reservations')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        guestId: guest.id,
        roomTypeId: rt.id,
        checkInDate: '2027-04-01',
        checkOutDate: '2027-04-04',
        adults: 1,
      });
    expect(threeNight.status).toBe(201);

    // Now test first full night mid-range: fill 2027-05-02 completely (2 bookings) while 2027-05-01 has 0
    for (const rId of [room1.id, room2.id]) {
      const b = await request(app)
        .post('/api/reservations')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({
          guestId: guest.id,
          roomTypeId: rt.id,
          roomId: rId,
          checkInDate: '2027-05-02',
          checkOutDate: '2027-05-03',
          adults: 1,
        });
      expect(b.status).toBe(201);
    }

    const blockedMid = await request(app)
      .post('/api/reservations')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        guestId: guest.id,
        roomTypeId: rt.id,
        checkInDate: '2027-05-01',
        checkOutDate: '2027-05-04',
        adults: 1,
      });
    expect(blockedMid.status).toBe(409);
    expect(blockedMid.body.error.code).toBe(ErrorCode.ROOM_UNAVAILABLE);
    expect(blockedMid.body.error.details?.fullDate).toBe('2027-05-02');
  });

  it('assignRoom & room change re-check overlaps and map constraint conflicts to ROOM_UNAVAILABLE', async () => {
    const rt = await prisma.roomType.create({
      data: {
        hotelId,
        name: 'Assign Room Overlap Type',
        description: 'Assign room race test',
        baseRate: 2000,
        maxOccupancy: 2,
      },
    });
    const roomA = await createRoom({ hotelId, roomTypeId: rt.id, floorId, roomNumber: 'AR-301', status: 'AVAILABLE' });
    const roomB = await createRoom({ hotelId, roomTypeId: rt.id, floorId, roomNumber: 'AR-302', status: 'AVAILABLE' });
    const guest = await createGuest();

    // Create reservation 1 assigned to roomA
    const res1 = await request(app)
      .post('/api/reservations')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        guestId: guest.id,
        roomTypeId: rt.id,
        roomId: roomA.id,
        checkInDate: '2027-06-10',
        checkOutDate: '2027-06-13',
        adults: 1,
      });
    expect(res1.status).toBe(201);

    // Create reservation 2 assigned to roomB for overlapping dates
    const res2 = await request(app)
      .post('/api/reservations')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        guestId: guest.id,
        roomTypeId: rt.id,
        roomId: roomB.id,
        checkInDate: '2027-06-11',
        checkOutDate: '2027-06-14',
        adults: 1,
      });
    expect(res2.status).toBe(201);

    // Attempting assignRoom onto occupied roomA -> 409 ROOM_UNAVAILABLE
    const assignCollide = await request(app)
      .patch(`/api/reservations/${res2.body.data.id}/assign-room`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ roomId: roomA.id });
    expect(assignCollide.status).toBe(409);
    expect(assignCollide.body.error.code).toBe(ErrorCode.ROOM_UNAVAILABLE);

    // Attempting PATCH roomId onto occupied roomA -> 409 ROOM_UNAVAILABLE
    const patchCollide = await request(app)
      .patch(`/api/reservations/${res2.body.data.id}`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ roomId: roomA.id });
    expect(patchCollide.status).toBe(409);
    expect(patchCollide.body.error.code).toBe(ErrorCode.ROOM_UNAVAILABLE);

    // Race two concurrent assignRoom calls onto a fresh unoccupied roomC
    const roomC = await createRoom({ hotelId, roomTypeId: rt.id, floorId, roomNumber: 'AR-303', status: 'AVAILABLE' });
    const res3 = await request(app)
      .post('/api/reservations')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        guestId: guest.id,
        roomTypeId: rt.id,
        roomId: null,
        checkInDate: '2027-06-20',
        checkOutDate: '2027-06-23',
        adults: 1,
      });
    const res4 = await request(app)
      .post('/api/reservations')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        guestId: guest.id,
        roomTypeId: rt.id,
        roomId: null,
        checkInDate: '2027-06-21',
        checkOutDate: '2027-06-24',
        adults: 1,
      });
    // Manually unassign res3 and res4 rooms first if auto-assigned
    await prisma.reservation.updateMany({
      where: { id: { in: [res3.body.data.id, res4.body.data.id] } },
      data: { roomId: null },
    });

    const [a1, a2] = await Promise.allSettled([
      request(app)
        .patch(`/api/reservations/${res3.body.data.id}/assign-room`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ roomId: roomC.id }),
      request(app)
        .patch(`/api/reservations/${res4.body.data.id}/assign-room`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ roomId: roomC.id }),
    ]);
    const assignResponses = [
      (a1 as PromiseFulfilledResult<request.Response>).value,
      (a2 as PromiseFulfilledResult<request.Response>).value,
    ];
    expect(assignResponses.filter((r) => r.status === 200)).toHaveLength(1);
    const failedAssign = assignResponses.filter((r) => r.status === 409);
    expect(failedAssign).toHaveLength(1);
    expect(failedAssign[0].body.error.code).toBe(ErrorCode.ROOM_UNAVAILABLE);
  });

  it('sets holdExpiresAt on new PENDING bookings, ignores expired holds in availability, lists expired holds via GET /api/reservations/expired-holds, and lets staff cancel them', async () => {
    const rt = await prisma.roomType.create({
      data: {
        hotelId,
        name: 'Hold Expiry Room Type',
        description: 'Pending hold test',
        baseRate: 1500,
        maxOccupancy: 2,
      },
    });
    const room = await createRoom({ hotelId, roomTypeId: rt.id, floorId, roomNumber: 'HE-401', status: 'AVAILABLE' });
    const guest = await createGuest();

    // Booking 1 sets holdExpiresAt = now + pendingHoldHours (default 24h)
    const beforeCreate = Date.now();
    const res1 = await request(app)
      .post('/api/reservations')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        guestId: guest.id,
        roomTypeId: rt.id,
        roomId: room.id,
        checkInDate: '2027-07-01',
        checkOutDate: '2027-07-04',
        adults: 1,
      });
    expect(res1.status).toBe(201);
    const holdExp = new Date(res1.body.data.holdExpiresAt).getTime();
    expect(holdExp).toBeGreaterThanOrEqual(beforeCreate + 23 * 60 * 60 * 1000);

    // Simulate hold expiration in DB
    await prisma.reservation.update({
      where: { id: res1.body.data.id },
      data: { holdExpiresAt: new Date(Date.now() - 60_000) },
    });

    // 1. Availability search ignores expired hold immediately
    const availBeforeCancel = await request(app)
      .get('/api/rooms/availability')
      .query({ checkInDate: '2027-07-01', checkOutDate: '2027-07-04', roomTypeId: rt.id })
      .set('Authorization', `Bearer ${receptionistToken}`);
    expect(availBeforeCancel.status).toBe(200);
    expect(availBeforeCancel.body.data.map((r: any) => r.id)).toContain(room.id);

    // 2. Booking that same room succeeds cleanly
    const res2 = await request(app)
      .post('/api/reservations')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        guestId: guest.id,
        roomTypeId: rt.id,
        roomId: room.id,
        checkInDate: '2027-07-01',
        checkOutDate: '2027-07-04',
        adults: 1,
      });
    expect(res2.status).toBe(201);

    // 3. Create an expired hold on another room, list via GET /api/reservations/expired-holds, and let staff cancel it
    const room2 = await createRoom({ hotelId, roomTypeId: rt.id, floorId, roomNumber: 'HE-402', status: 'AVAILABLE' });
    const expiredBooking = await request(app)
      .post('/api/reservations')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        guestId: guest.id,
        roomTypeId: rt.id,
        roomId: room2.id,
        checkInDate: '2027-08-01',
        checkOutDate: '2027-08-03',
        adults: 1,
      });
    expect(expiredBooking.status).toBe(201);

    await prisma.reservation.update({
      where: { id: expiredBooking.body.data.id },
      data: { holdExpiresAt: new Date(Date.now() - 10_000) },
    });

    const availRoom2 = await request(app)
      .get('/api/rooms/availability')
      .query({ checkInDate: '2027-08-01', checkOutDate: '2027-08-03', roomTypeId: rt.id })
      .set('Authorization', `Bearer ${receptionistToken}`);
    expect(availRoom2.status).toBe(200);
    expect(availRoom2.body.data.map((r: any) => r.id)).toContain(room2.id);

    const listRes = await request(app)
      .get('/api/reservations/expired-holds')
      .set('Authorization', `Bearer ${receptionistToken}`);
    expect(listRes.status).toBe(200);
    const listedIds = listRes.body.data.map((r: any) => r.id);
    expect(listedIds).toContain(expiredBooking.body.data.id);
    // Unexpired res2 must NOT appear in expired-holds
    expect(listedIds).not.toContain(res2.body.data.id);

    const staffCancel = await request(app)
      .post(`/api/reservations/${expiredBooking.body.data.id}/cancel`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ cancelReason: 'HOLD_EXPIRED' });
    expect(staffCancel.status).toBe(200);

    const updatedExpired = await prisma.reservation.findUniqueOrThrow({
      where: { id: expiredBooking.body.data.id },
    });
    expect(updatedExpired.status).toBe('CANCELLED');
    expect(updatedExpired.cancelReason).toBe('HOLD_EXPIRED');
    expect(updatedExpired.cancelledAt).not.toBeNull();

    const listAfterCancel = await request(app)
      .get('/api/reservations/expired-holds')
      .set('Authorization', `Bearer ${receptionistToken}`);
    expect(listAfterCancel.status).toBe(200);
    expect(listAfterCancel.body.data.map((r: any) => r.id)).not.toContain(
      expiredBooking.body.data.id
    );

    const holdAudit = await prisma.auditLog.findFirst({
      where: {
        entityId: expiredBooking.body.data.id,
        action: AUDIT_ACTIONS.RESERVATION_CANCELLED,
      },
      orderBy: { createdAt: 'desc' },
    });
    expect(holdAudit).not.toBeNull();
    expect((holdAudit?.changes as any)?.after?.cancelReason).toBe('HOLD_EXPIRED');
  });

  it('requires a non-empty cancelReason on every cancellation and sets cancelledAt', async () => {
    const rt = await prisma.roomType.create({
      data: {
        hotelId,
        name: 'Cancel Reason Type',
        description: 'Cancel reason validation',
        baseRate: 1400,
        maxOccupancy: 2,
      },
    });
    const room = await createRoom({ hotelId, roomTypeId: rt.id, floorId, roomNumber: 'CR-501', status: 'AVAILABLE' });
    const guest = await createGuest();

    const created = await request(app)
      .post('/api/reservations')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        guestId: guest.id,
        roomTypeId: rt.id,
        roomId: room.id,
        checkInDate: '2027-09-01',
        checkOutDate: '2027-09-03',
        adults: 1,
      });
    expect(created.status).toBe(201);
    const resId = created.body.data.id;

    // Missing cancelReason via POST /cancel rejected
    const missingBody = await request(app)
      .post(`/api/reservations/${resId}/cancel`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({});
    expect(missingBody.status).toBe(400);
    expect(missingBody.body.error.code).toBe(ErrorCode.VALIDATION_ERROR);

    // Blank cancelReason via POST /cancel rejected
    const blankReason = await request(app)
      .post(`/api/reservations/${resId}/cancel`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ cancelReason: '   ' });
    expect(blankReason.status).toBe(400);
    expect(blankReason.body.error.code).toBe(ErrorCode.VALIDATION_ERROR);

    // Cancelling via PATCH without cancelReason rejected
    const patchNoReason = await request(app)
      .patch(`/api/reservations/${resId}`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ status: 'CANCELLED' });
    expect(patchNoReason.status).toBe(400);
    expect(patchNoReason.body.error.code).toBe(ErrorCode.VALIDATION_ERROR);

    // Valid cancellation with reason succeeds and records cancelledAt & cancelReason
    const validCancel = await request(app)
      .post(`/api/reservations/${resId}/cancel`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ cancelReason: 'Flight rescheduled by guest' });
    expect(validCancel.status).toBe(200);
    expect(validCancel.body.data.status).toBe('CANCELLED');
    expect(validCancel.body.data.cancelledAt).not.toBeNull();
    expect(validCancel.body.data.cancelReason).toBe('Flight rescheduled by guest');
  });
});
