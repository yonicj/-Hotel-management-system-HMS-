import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { ROLES } from '@ehms/config';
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

describe('Multi-Hotel Isolation (Two-Hotel Cross-Tenant Access Must Return 404)', () => {
  let tokenA: string;

  let hotelBId: string;
  let floorBId: string;
  let roomTypeBId: string;
  let roomBId: string;
  let ratePlanBId: string;
  let guestBId: string;
  let reservationBId: string;
  let folioBId: string;
  let chargeBId: string;
  let taskBId: string;
  let maintenanceBId: string;
  let staffBId: string;
  let auditLogBId: string;

  beforeAll(async () => {
    await resetTestData();
    const { hotel: hotelA } = await seedTestBaseline();

    await createUser(ROLES.SUPER_ADMIN, {
      hotelId: hotelA.id,
      email: 'admin.a@hotela.et',
      password: 'PasswordA123!',
    });
    tokenA = await loginAs(ROLES.SUPER_ADMIN, {
      email: 'admin.a@hotela.et',
      password: 'PasswordA123!',
    });

    // Provision a completely separate Hotel B
    const hotelB = await prisma.hotel.create({
      data: {
        id: 'hotel-b-isolated-002',
        name: 'Hotel B Beta',
        address: '456 Piassa St',
        city: 'Addis Ababa',
        country: 'Ethiopia',
        phone: '+251922000000',
        email: 'info@hotelb.et',
        timezone: 'Africa/Addis_Ababa',
      },
    });
    hotelBId = hotelB.id;

    const staffB = await createUser(ROLES.HOTEL_MANAGER, {
      hotelId: hotelBId,
      email: 'manager.b@hotelb.et',
      password: 'PasswordB123!',
    });
    staffBId = staffB.id;

    const roomB = await createRoom({ hotelId: hotelBId, roomNumber: 'B-201', status: 'AVAILABLE' });
    roomBId = roomB.id;
    floorBId = roomB.floorId;
    roomTypeBId = roomB.roomTypeId;

    const ratePlanB = await prisma.ratePlan.create({
      data: {
        hotelId: hotelBId,
        roomTypeId: roomTypeBId,
        name: 'Hotel B Standard',
        rate: 2500,
        startDate: new Date('2026-01-01'),
        endDate: new Date('2029-12-31'),
      },
    });
    ratePlanBId = ratePlanB.id;

    const guestB = await createGuest({
      firstName: 'Dawit',
      lastName: 'HotelBGuest',
      phone: '+251933000111',
      email: 'dawit.b@hotelb.et',
    });
    guestBId = guestB.id;

    const resB = await createReservation({
      hotelId: hotelBId,
      roomTypeId: roomTypeBId,
      roomId: roomBId,
      guestId: guestBId,
      createdBy: staffBId,
      checkInDate: '2028-07-01',
      checkOutDate: '2028-07-04',
      status: 'CONFIRMED',
      totalAmount: 7500,
    });
    reservationBId = resB.id;
    folioBId = resB.folios[0].id;

    const chargeB = await prisma.folioCharge.create({
      data: {
        folioId: folioBId,
        chargeType: 'ROOM_RATE',
        description: 'Hotel B Room Charge',
        quantity: 1,
        unitPrice: 2500,
        amount: 2500,
        postedBy: staffBId,
      },
    });
    chargeBId = chargeB.id;

    const taskB = await prisma.housekeepingTask.create({
      data: {
        roomId: roomBId,
        assignedTo: staffBId,
        taskType: 'CHECKOUT_CLEAN',
        scheduledDate: new Date('2028-07-04'),
      },
    });
    taskBId = taskB.id;

    const maintB = await prisma.maintenanceReport.create({
      data: {
        roomId: roomBId,
        issueType: 'PLUMBING',
        description: 'Hotel B sink leak',
        reportedBy: staffBId,
      },
    });
    maintenanceBId = maintB.id;

    const auditB = await prisma.auditLog.create({
      data: {
        hotelId: hotelBId,
        userId: staffBId,
        action: 'HOTEL_B_EVENT',
        entityType: 'Reservation',
        entityId: reservationBId,
      },
    });
    auditLogBId = auditB.id;
  }, 30000);

  afterAll(async () => {
    await resetTestData();
  });

  it('Hotels module: User A gets 404 accessing Hotel B by id', async () => {
    const getRes = await request(app)
      .get(`/api/hotels/${hotelBId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(getRes.status).toBe(404);

    const putRes = await request(app)
      .put(`/api/hotels/${hotelBId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'Cross-Tenant Hijack' });
    expect(putRes.status).toBe(404);
  });

  it('Floors module: User A gets 404 reading, updating, or deleting Hotel B floor', async () => {
    const getRes = await request(app)
      .get(`/api/floors/${floorBId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(getRes.status).toBe(404);

    const patchRes = await request(app)
      .patch(`/api/floors/${floorBId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'Hijacked Floor' });
    expect(patchRes.status).toBe(404);

    const delRes = await request(app)
      .delete(`/api/floors/${floorBId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(delRes.status).toBe(404);
  });

  it('Room Types & Rate Plans modules: User A gets 404 for Hotel B records', async () => {
    const rtGet = await request(app)
      .get(`/api/room-types/${roomTypeBId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(rtGet.status).toBe(404);

    const rtPut = await request(app)
      .put(`/api/room-types/${roomTypeBId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'Hijacked' });
    expect(rtPut.status).toBe(404);

    const rpPut = await request(app)
      .put(`/api/rate-plans/${ratePlanBId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ rate: 1 });
    expect(rpPut.status).toBe(404);

    const computeRes = await request(app)
      .get('/api/rate-plans/compute')
      .query({ roomTypeId: roomTypeBId, checkInDate: '2028-07-01', checkOutDate: '2028-07-04' })
      .set('Authorization', `Bearer ${tokenA}`);
    expect(computeRes.status).toBe(404);
  });

  it('Rooms module: User A gets 404 reading or updating Hotel B room', async () => {
    const getRes = await request(app)
      .get(`/api/rooms/${roomBId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(getRes.status).toBe(404);

    const putRes = await request(app)
      .put(`/api/rooms/${roomBId}/status`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'MAINTENANCE' });
    expect(putRes.status).toBe(404);
  });

  it('Guests module: User A gets 404 for Hotel B guest and cannot list Hotel B guest', async () => {
    const listRes = await request(app)
      .get('/api/guests')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.some((g: any) => g.id === guestBId)).toBe(false);

    const getRes = await request(app)
      .get(`/api/guests/${guestBId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(getRes.status).toBe(404);

    const putRes = await request(app)
      .put(`/api/guests/${guestBId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ notes: 'Cross-hotel note' });
    expect(putRes.status).toBe(404);

    const histRes = await request(app)
      .get(`/api/guests/${guestBId}/reservations`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(histRes.status).toBe(404);
  });

  it('Reservations & Front Desk modules: User A gets 404 (not 403) for Hotel B reservations', async () => {
    const getRes = await request(app)
      .get(`/api/reservations/${reservationBId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(getRes.status).toBe(404);

    const patchRes = await request(app)
      .patch(`/api/reservations/${reservationBId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ adults: 2 });
    expect(patchRes.status).toBe(404);

    const cancelRes = await request(app)
      .post(`/api/reservations/${reservationBId}/cancel`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ cancelReason: 'Cross-hotel probe' });
    expect(cancelRes.status).toBe(404);

    const checkInRes = await request(app)
      .post(`/api/front-desk/check-in/${reservationBId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({});
    expect(checkInRes.status).toBe(404);

    const checkOutRes = await request(app)
      .post(`/api/front-desk/check-out/${reservationBId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({});
    expect(checkOutRes.status).toBe(404);
  });

  it('Billing module (Folios, Charges, Payments): User A gets 404 for Hotel B folio', async () => {
    const getFolio = await request(app)
      .get(`/api/billing/${folioBId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(getFolio.status).toBe(404);

    const getInvoice = await request(app)
      .get(`/api/billing/${folioBId}/invoice`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(getInvoice.status).toBe(404);

    const addCharge = await request(app)
      .post(`/api/billing/${folioBId}/charges`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ chargeType: 'MISC', description: 'Hack', quantity: 1, unitPrice: 100 });
    expect(addCharge.status).toBe(404);

    const delCharge = await request(app)
      .delete(`/api/billing/${folioBId}/charges/${chargeBId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(delCharge.status).toBe(404);

    const reverseCharge = await request(app)
      .post(`/api/billing/${folioBId}/charges/${chargeBId}/reverse`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ reason: 'Cross-hotel reversal hack' });
    expect(reverseCharge.status).toBe(404);

    const addPayment = await request(app)
      .post(`/api/billing/${folioBId}/payments`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ amount: 100, method: 'CASH' });
    expect(addPayment.status).toBe(404);

    const closeFolio = await request(app)
      .post(`/api/billing/${folioBId}/close`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(closeFolio.status).toBe(404);
  });

  it('Housekeeping & Maintenance modules: User A gets 404 for Hotel B tasks and reports', async () => {
    const hkCreate = await request(app)
      .post('/api/housekeeping/tasks')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        roomId: roomBId,
        taskType: 'CHECKOUT_CLEAN',
        scheduledDate: '2028-07-04',
      });
    expect(hkCreate.status).toBe(404);

    const hkUpdate = await request(app)
      .patch(`/api/housekeeping/tasks/${taskBId}/status`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'IN_PROGRESS' });
    expect(hkUpdate.status).toBe(404);

    const maintGet = await request(app)
      .get(`/api/maintenance/${maintenanceBId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(maintGet.status).toBe(404);

    const maintPatch = await request(app)
      .patch(`/api/maintenance/${maintenanceBId}/status`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'RESOLVED' });
    expect(maintPatch.status).toBe(404);
  });

  it('Users, Audit Logs & Reports modules: User A is isolated from Hotel B', async () => {
    const userGet = await request(app)
      .get(`/api/users/${staffBId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(userGet.status).toBe(404);

    const userReset = await request(app)
      .post(`/api/users/${staffBId}/reset-password`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(userReset.status).toBe(404);

    const auditGet = await request(app)
      .get(`/api/audit-logs/${auditLogBId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(auditGet.status).toBe(404);

    const auditList = await request(app)
      .get('/api/audit-logs')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(auditList.status).toBe(200);
    expect(auditList.body.data.some((a: any) => a.id === auditLogBId)).toBe(false);

    const ledgerRes = await request(app)
      .get('/api/reports/guest-ledger')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(ledgerRes.status).toBe(200);
    expect(ledgerRes.body.data.some((f: any) => f.id === folioBId)).toBe(false);
  });
});
