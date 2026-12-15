import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { ROLES } from '@ehms/config';
import { ErrorCode } from '@ehms/types';
import { addCalendarDays, todayInHotelTz } from '@ehms/utils';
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

describe('Services & Service Orders Integration Tests (FR-070)', () => {
  let hotelId: string;
  let roomTypeId: string;
  let floorId: string;
  let guestId: string;

  let managerId: string;
  let managerToken: string;
  let receptionistToken: string;
  let accountantToken: string;
  let housekeeperToken: string;
  let generalStaffToken: string;

  beforeAll(async () => {
    await resetTestData();
    const { hotel } = await seedTestBaseline();
    hotelId = hotel.id;

    const [mgr, rec, acc, hk, staff] = await Promise.all([
      createUser(ROLES.HOTEL_MANAGER, { hotelId }),
      createUser(ROLES.RECEPTIONIST, { hotelId }),
      createUser(ROLES.ACCOUNTANT, { hotelId }),
      createUser(ROLES.HOUSEKEEPER, { hotelId }),
      createUser(ROLES.GENERAL_STAFF, { hotelId }),
    ]);
    managerId = mgr.id;

    [managerToken, receptionistToken, accountantToken, housekeeperToken, generalStaffToken] =
      await Promise.all([
        loginAs(ROLES.HOTEL_MANAGER, { email: mgr.email, password: mgr.plainPassword }),
        loginAs(ROLES.RECEPTIONIST, { email: rec.email, password: rec.plainPassword }),
        loginAs(ROLES.ACCOUNTANT, { email: acc.email, password: acc.plainPassword }),
        loginAs(ROLES.HOUSEKEEPER, { email: hk.email, password: hk.plainPassword }),
        loginAs(ROLES.GENERAL_STAFF, { email: staff.email, password: staff.plainPassword }),
      ]);

    const room = await createRoom({ hotelId, roomNumber: 'SRV-101', status: 'AVAILABLE' });
    roomTypeId = room.roomTypeId;
    floorId = room.floorId;

    const guest = await createGuest({
      firstName: 'Tewodros',
      lastName: 'ServiceGuest',
      phone: '+251911445566',
    });
    guestId = guest.id;
  });

  afterAll(async () => {
    await resetTestData();
  });

  async function makeReservation(roomNumber: string, status: 'PENDING' | 'CONFIRMED' | 'CHECKED_IN' | 'COMPLETED') {
    const todayStr = todayInHotelTz('Africa/Addis_Ababa');
    const tomorrowStr = addCalendarDays(todayStr, 1);
    const room = await createRoom({
      hotelId,
      roomTypeId,
      floorId,
      roomNumber,
      status: status === 'CHECKED_IN' ? 'OCCUPIED' : 'AVAILABLE',
    });

    const reservation = await createReservation({
      hotelId,
      roomTypeId,
      roomId: room.id,
      guestId,
      createdBy: managerId,
      checkInDate: todayStr,
      checkOutDate: tomorrowStr,
      status,
      totalAmount: 1000,
    });
    return {
      reservationId: reservation.id,
      folioId: reservation.folios[0].id,
      roomId: room.id,
    };
  }

  it('baseline bootstrap does not seed dev sample catalogue services', async () => {
    const seeded = await prisma.service.findMany({ where: { hotelId } });
    expect(seeded).toHaveLength(0);
  });

  it('supports Service CRUD under /api/services and deactivates instead of deleting', async () => {
    // Create with default isTaxable = true
    const createRes = await request(app)
      .post('/api/services')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        name: 'Express Pressing',
        category: 'LAUNDRY',
        unitPrice: 220,
      });
    expect(createRes.status).toBe(201);
    const svc = createRes.body.data;
    expect(svc.name).toBe('Express Pressing');
    expect(svc.category).toBe('LAUNDRY');
    expect(Number(svc.unitPrice)).toBe(220);
    expect(svc.isTaxable).toBe(true);
    expect(svc.isActive).toBe(true);

    // Non-taxable service
    const nontaxRes = await request(app)
      .post('/api/services')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        name: 'Airport Shuttle',
        category: 'MISC',
        unitPrice: 950,
        isTaxable: false,
      });
    expect(nontaxRes.status).toBe(201);
    expect(nontaxRes.body.data.isTaxable).toBe(false);

    // List & filter
    const listRes = await request(app)
      .get('/api/services?category=LAUNDRY&isActive=true')
      .set('Authorization', `Bearer ${receptionistToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.some((s: any) => s.id === svc.id)).toBe(true);

    // Update
    const updateRes = await request(app)
      .patch(`/api/services/${svc.id}`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ unitPrice: 275, isTaxable: false });
    expect(updateRes.status).toBe(200);
    expect(Number(updateRes.body.data.unitPrice)).toBe(275);
    expect(updateRes.body.data.isTaxable).toBe(false);

    // DELETE deactivates rather than hard-deleting
    const delRes = await request(app)
      .delete(`/api/services/${svc.id}`)
      .set('Authorization', `Bearer ${managerToken}`);
    expect(delRes.status).toBe(200);
    expect(delRes.body.data.isActive).toBe(false);

    const dbRow = await prisma.service.findUnique({ where: { id: svc.id } });
    expect(dbRow).not.toBeNull();
    expect(dbRow?.isActive).toBe(false);

    // Ordering an inactive service is rejected (409)
    const { reservationId } = await makeReservation('SRV-DEACT-1', 'CHECKED_IN');
    const orderInactive = await request(app)
      .post('/api/service-orders')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ reservationId, serviceId: svc.id, quantity: 1 });
    expect(orderInactive.status).toBe(409);
  });

  it('rejects ordering on non-CHECKED_IN reservations (PENDING, CONFIRMED, COMPLETED)', async () => {
    const svcRes = await request(app)
      .post('/api/services')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ name: 'Fresh Juice', category: 'FNB', unitPrice: 150 });
    const serviceId = svcRes.body.data.id;

    for (const status of ['PENDING', 'CONFIRMED', 'COMPLETED'] as const) {
      const { reservationId } = await makeReservation(`SRV-STAT-${status}`, status);
      const res = await request(app)
        .post('/api/service-orders')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ reservationId, serviceId, quantity: 1 });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(ErrorCode.CONFLICT);
      expect(res.body.error.message).toContain('CHECKED_IN');
    }
  });

  it('maps categories cleanly to chargeTypes, snapshots unitPrice so later price changes do not alter past orders, and logs audit entries', async () => {
    const categories = [
      { name: 'Room Dinner', category: 'FNB', price: 450, expectedChargeType: 'FNB' },
      { name: 'Sparkling Water', category: 'MINIBAR', price: 120, expectedChargeType: 'MINIBAR' },
      { name: 'Suit Cleaning', category: 'LAUNDRY', price: 300, expectedChargeType: 'LAUNDRY' },
      { name: 'Airport Pickup', category: 'Airport pickup', price: 1200, expectedChargeType: 'MISC' },
    ];

    const { reservationId, folioId } = await makeReservation('SRV-SNAP-1', 'CHECKED_IN');

    const createdServices: any[] = [];
    for (const item of categories) {
      const sRes = await request(app)
        .post('/api/services')
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ name: item.name, category: item.category, unitPrice: item.price });
      expect(sRes.status).toBe(201);
      createdServices.push({ ...item, id: sRes.body.data.id });
    }

    // Place orders at initial prices
    const createdOrders: any[] = [];
    for (const svc of createdServices) {
      const oRes = await request(app)
        .post('/api/service-orders')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({
          reservationId,
          serviceId: svc.id,
          quantity: 2,
          notes: `Order for ${svc.name}`,
        });
      expect(oRes.status).toBe(201);
      const order = oRes.body.data;
      expect(order.status).toBe('POSTED');
      expect(Number(order.unitPrice)).toBe(svc.price);
      expect(Number(order.totalAmount)).toBe(svc.price * 2);
      expect(order.folioCharge).toBeDefined();
      expect(order.folioCharge.chargeType).toBe(svc.expectedChargeType);
      expect(Number(order.folioCharge.amount)).toBe(svc.price * 2);
      createdOrders.push(order);

      const audit = await prisma.auditLog.findFirst({
        where: { action: 'SERVICE_ORDER_CREATED', entityId: order.id },
      });
      expect(audit).not.toBeNull();
    }

    // Increase Dinner price from 450 -> 700 AFTER order was placed
    const dinnerSvc = createdServices[0];
    const priceChange = await request(app)
      .patch(`/api/services/${dinnerSvc.id}`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ unitPrice: 700 });
    expect(priceChange.status).toBe(200);

    // Past order and folio charge MUST preserve the original 450 price & 900 total
    const pastOrderAfter = await prisma.serviceOrder.findUniqueOrThrow({
      where: { id: createdOrders[0].id },
      include: { folioCharge: true },
    });
    expect(Number(pastOrderAfter.unitPrice)).toBe(450);
    expect(Number(pastOrderAfter.totalAmount)).toBe(900);
    expect(Number(pastOrderAfter.folioCharge?.unitPrice)).toBe(450);
    expect(Number(pastOrderAfter.folioCharge?.amount)).toBe(900);

    // New order on the updated service uses 700
    const newOrderRes = await request(app)
      .post('/api/service-orders')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ reservationId, serviceId: dinnerSvc.id, quantity: 1 });
    expect(newOrderRes.status).toBe(201);
    expect(Number(newOrderRes.body.data.unitPrice)).toBe(700);
    expect(Number(newOrderRes.body.data.totalAmount)).toBe(700);

    const folioRes = await request(app)
      .get(`/api/billing/${folioId}`)
      .set('Authorization', `Bearer ${accountantToken}`);
    expect(folioRes.status).toBe(200);
    // 2*(450 + 120 + 300 + 1200) + 700 = 4140 + 700 = 4840
    expect(folioRes.body.data.totalCharges).toBe(4840);
  });

  it('cancels a service order with a reason by reversing the folio charge via 6.1 and marking CANCELLED', async () => {
    const svcRes = await request(app)
      .post('/api/services')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ name: 'Laundry Wash & Fold', category: 'LAUNDRY', unitPrice: 350 });
    const serviceId = svcRes.body.data.id;

    const { reservationId, folioId } = await makeReservation('SRV-CANC-1', 'CHECKED_IN');

    const orderRes = await request(app)
      .post('/api/service-orders')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ reservationId, serviceId, quantity: 2, notes: 'Bag #4' });
    expect(orderRes.status).toBe(201);
    const orderId = orderRes.body.data.id;
    const origChargeId = orderRes.body.data.folioChargeId;

    // Missing reason -> 400
    const noReasonRes = await request(app)
      .post(`/api/service-orders/${orderId}/cancel`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ reason: '   ' });
    expect(noReasonRes.status).toBe(400);

    // Receptionist cannot cancel/reverse (asks a manager -> 403)
    const recCancelRes = await request(app)
      .post(`/api/service-orders/${orderId}/cancel`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ reason: 'Guest changed mind' });
    expect(recCancelRes.status).toBe(403);

    // Hotel Manager cancels with reason -> creates 6.1 reversal & marks order CANCELLED
    const cancelRes = await request(app)
      .post(`/api/service-orders/${orderId}/cancel`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ reason: 'Guest did not submit laundry bag' });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data.status).toBe('CANCELLED');
    expect(cancelRes.body.data.cancelReason).toBe('Guest did not submit laundry bag');
    expect(cancelRes.body.data.cancelledAt).toBeTruthy();
    expect(cancelRes.body.data.reversal.reversesChargeId).toBe(origChargeId);
    expect(cancelRes.body.data.reversal.description).toMatch(/^Reversal of /);
    expect(Number(cancelRes.body.data.reversal.amount)).toBe(-700);

    // Net folio charges balance to 0
    const folioRes = await request(app)
      .get(`/api/billing/${folioId}`)
      .set('Authorization', `Bearer ${accountantToken}`);
    expect(folioRes.body.data.totalCharges).toBe(0);
    expect(folioRes.body.data.balance).toBe(0);

    // Audit logs recorded for both CHARGE_REVERSED and SERVICE_ORDER_CANCELLED
    const chargeAudit = await prisma.auditLog.findFirst({
      where: { action: 'CHARGE_REVERSED', entityId: cancelRes.body.data.reversal.id },
    });
    const orderAudit = await prisma.auditLog.findFirst({
      where: { action: 'SERVICE_ORDER_CANCELLED', entityId: orderId },
    });
    expect(chargeAudit).not.toBeNull();
    expect(orderAudit).not.toBeNull();

    // Double cancel -> 409
    const dupCancelRes = await request(app)
      .post(`/api/service-orders/${orderId}/cancel`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ reason: 'Retry cancel' });
    expect(dupCancelRes.status).toBe(409);
  });

  it('lists and filters service orders by reservation, date, and status', async () => {
    const todayStr = todayInHotelTz('Africa/Addis_Ababa');
    const tomorrowStr = addCalendarDays(todayStr, 1);

    const svcRes = await request(app)
      .post('/api/services')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ name: 'Coffee Pot', category: 'FNB', unitPrice: 100 });
    const serviceId = svcRes.body.data.id;

    const stayA = await makeReservation('SRV-FLT-A', 'CHECKED_IN');
    const stayB = await makeReservation('SRV-FLT-B', 'CHECKED_IN');

    const ordA1 = await request(app)
      .post('/api/service-orders')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ reservationId: stayA.reservationId, serviceId, quantity: 1 });
    const ordA2 = await request(app)
      .post('/api/service-orders')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ reservationId: stayA.reservationId, serviceId, quantity: 2 });
    const ordB1 = await request(app)
      .post('/api/service-orders')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ reservationId: stayB.reservationId, serviceId, quantity: 1 });

    // Cancel ordA2 so we have both POSTED and CANCELLED for stayA
    await request(app)
      .post(`/api/service-orders/${ordA2.body.data.id}/cancel`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ reason: 'Wrong room' });

    // Filter by reservation
    const byRes = await request(app)
      .get(`/api/service-orders?reservation=${stayA.reservationId}`)
      .set('Authorization', `Bearer ${accountantToken}`);
    expect(byRes.status).toBe(200);
    expect(byRes.body.data.map((o: any) => o.id).sort()).toEqual(
      [ordA1.body.data.id, ordA2.body.data.id].sort()
    );

    // Filter by reservation + status=CANCELLED
    const byCancelled = await request(app)
      .get(`/api/service-orders?reservation=${stayA.reservationId}&status=CANCELLED`)
      .set('Authorization', `Bearer ${accountantToken}`);
    expect(byCancelled.status).toBe(200);
    expect(byCancelled.body.data).toHaveLength(1);
    expect(byCancelled.body.data[0].id).toBe(ordA2.body.data.id);

    // Filter by today's hotel-local date includes stayB's order; tomorrow returns empty
    const byToday = await request(app)
      .get(`/api/service-orders?date=${todayStr}&reservation=${stayB.reservationId}`)
      .set('Authorization', `Bearer ${accountantToken}`);
    expect(byToday.status).toBe(200);
    expect(byToday.body.data).toHaveLength(1);
    expect(byToday.body.data[0].id).toBe(ordB1.body.data.id);

    const byTomorrow = await request(app)
      .get(`/api/service-orders?date=${tomorrowStr}&reservation=${stayB.reservationId}`)
      .set('Authorization', `Bearer ${accountantToken}`);
    expect(byTomorrow.status).toBe(200);
    expect(byTomorrow.body.data).toHaveLength(0);
  });

  it('enforces role permissions: Receptionist/Manager can order, Accountant can read only, Housekeeper/Staff denied', async () => {
    const svcRes = await request(app)
      .post('/api/services')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ name: 'RBAC Service', category: 'MISC', unitPrice: 200 });
    const serviceId = svcRes.body.data.id;
    const { reservationId } = await makeReservation('SRV-RBAC-1', 'CHECKED_IN');

    // Accountant can read services and service orders
    expect(
      (await request(app).get('/api/services').set('Authorization', `Bearer ${accountantToken}`)).status
    ).toBe(200);
    expect(
      (await request(app).get('/api/service-orders').set('Authorization', `Bearer ${accountantToken}`)).status
    ).toBe(200);

    // Accountant cannot create/update services or place/cancel orders
    expect(
      (
        await request(app)
          .post('/api/services')
          .set('Authorization', `Bearer ${accountantToken}`)
          .send({ name: 'Rogue', category: 'MISC', unitPrice: 50 })
      ).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .post('/api/service-orders')
          .set('Authorization', `Bearer ${accountantToken}`)
          .send({ reservationId, serviceId, quantity: 1 })
      ).status
    ).toBe(403);

    // Receptionist cannot create services (403)
    expect(
      (
        await request(app)
          .post('/api/services')
          .set('Authorization', `Bearer ${receptionistToken}`)
          .send({ name: 'Rogue', category: 'MISC', unitPrice: 50 })
      ).status
    ).toBe(403);

    // Housekeeper & General Staff cannot access /api/services or /api/service-orders
    for (const token of [housekeeperToken, generalStaffToken]) {
      expect(
        (await request(app).get('/api/services').set('Authorization', `Bearer ${token}`)).status
      ).toBe(403);
      expect(
        (await request(app).get('/api/service-orders').set('Authorization', `Bearer ${token}`)).status
      ).toBe(403);
      expect(
        (
          await request(app)
            .post('/api/service-orders')
            .set('Authorization', `Bearer ${token}`)
            .send({ reservationId, serviceId, quantity: 1 })
        ).status
      ).toBe(403);
    }
  });
});
