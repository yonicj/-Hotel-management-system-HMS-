import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { ROLES } from '@ehms/config';
import { addCalendarDays, todayInHotelTz } from '@ehms/utils';
import { createApp } from '../../src/app';
import { prisma } from '../../src/config/database';
import { seedDefaultTaxRules } from '../../src/modules/billing/tax-engine';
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

describe('Tax Engine Database Posting & Reversal Integration Tests', () => {
  let hotelId: string;
  let roomTypeId: string;
  let floorId: string;
  let guestId: string;
  let managerId: string;
  let managerToken: string;
  let receptionistToken: string;

  beforeAll(async () => {
    await resetTestData();
    const { hotel } = await seedTestBaseline();
    hotelId = hotel.id;

    // Seed Addis Ababa default TaxRules for hotel
    await seedDefaultTaxRules(prisma, hotel);

    const [mgr, rec] = await Promise.all([
      createUser(ROLES.HOTEL_MANAGER, { hotelId }),
      createUser(ROLES.RECEPTIONIST, { hotelId }),
    ]);
    managerId = mgr.id;
    [managerToken, receptionistToken] = await Promise.all([
      loginAs(ROLES.HOTEL_MANAGER, { email: mgr.email, password: mgr.plainPassword }),
      loginAs(ROLES.RECEPTIONIST, { email: rec.email, password: rec.plainPassword }),
    ]);

    const room = await createRoom({ hotelId, roomNumber: 'TAX-101', status: 'AVAILABLE' });
    roomTypeId = room.roomTypeId;
    floorId = room.floorId;
    await prisma.roomType.update({ where: { id: roomTypeId }, data: { baseRate: 3000 } });

    const guest = await createGuest({
      firstName: 'Yared',
      lastName: 'TaxEngine',
      phone: '+251911770011',
      idType: 'PASSPORT',
      idNumber: 'TAX-EP-01',
      nationality: 'Ethiopian',
    });
    guestId = guest.id;
  });

  afterAll(async () => {
    await resetTestData();
  });

  it('seedDefaultTaxRules enables LODGING_TAX only for Addis Ababa and leaves VAT 15% active elsewhere', async () => {
    const addisRules = await prisma.taxRule.findMany({
      where: { hotelId },
      orderBy: { sortOrder: 'asc' },
    });
    expect(addisRules.map((r) => [r.code, Number(r.rate), r.appliesTo, r.isActive])).toEqual([
      ['LODGING_TAX', 0.05, 'ROOM_ONLY', true],
      ['VAT', 0.15, 'ALL_CHARGES', true],
      ['SERVICE_CHARGE', 0, 'ALL_CHARGES', false],
      ['TOURISM_LEVY', 0, 'ROOM_ONLY', false],
    ]);

    const hawassaHotel = await prisma.hotel.create({
      data: {
        name: 'Hawassa Lake Resort',
        address: 'Lake Shore',
        city: 'Hawassa',
        country: 'Ethiopia',
        phone: '+251922110022',
        email: 'info@hawassa.et',
      },
    });
    await seedDefaultTaxRules(prisma, hawassaHotel);

    const hawassaRules = await prisma.taxRule.findMany({
      where: { hotelId: hawassaHotel.id },
      orderBy: { sortOrder: 'asc' },
    });
    expect(hawassaRules.find((r) => r.code === 'LODGING_TAX')?.isActive).toBe(false);
    expect(hawassaRules.find((r) => r.code === 'VAT')?.isActive).toBe(true);
  });

  it('Exclusive check-in posts room 3,000 + lodging 150 + VAT 450 = 3,600, and reversal zeroes all tax lines', async () => {
    const todayStr = todayInHotelTz('Africa/Addis_Ababa');
    const tomorrowStr = addCalendarDays(todayStr, 1);
    const room = await createRoom({ hotelId, roomTypeId, floorId, roomNumber: 'TAX-EX-1' });

    const createRes = await request(app)
      .post('/api/reservations')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        guestId,
        roomTypeId,
        roomId: room.id,
        checkInDate: todayStr,
        checkOutDate: tomorrowStr,
      });
    expect(createRes.status).toBe(201);
    const resId = createRes.body.data.id;
    const folioId = createRes.body.data.folios[0].id;

    // Check in -> posts Night 1 (3000) + child TAX lines (150 + 450)
    const ci = await request(app)
      .post(`/api/front-desk/check-in/${resId}`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({});
    expect(ci.status).toBe(200);

    const folioBefore = await request(app)
      .get(`/api/billing/${folioId}`)
      .set('Authorization', `Bearer ${managerToken}`);
    expect(folioBefore.body.data.charges).toHaveLength(3);
    expect(folioBefore.body.data.totalCharges).toBe(3600);
    expect(folioBefore.body.data.balance).toBe(3600);

    const roomCharge = folioBefore.body.data.charges.find((c: any) => c.chargeType === 'ROOM_RATE');
    const taxLines = folioBefore.body.data.charges.filter((c: any) => c.chargeType === 'TAX');
    expect(taxLines).toHaveLength(2);
    expect(taxLines.every((t: any) => t.parentChargeId === roomCharge.id)).toBe(true);

    // Reverse the room charge -> child tax lines reverse in the same transaction, zeroing balance
    const rev = await request(app)
      .post(`/api/billing/${folioId}/charges/${roomCharge.id}/reverse`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ reason: 'Wrong rate check-in test' });
    expect(rev.status).toBe(201);
    expect(rev.body.data.childReversals).toHaveLength(2);

    const folioAfter = await request(app)
      .get(`/api/billing/${folioId}`)
      .set('Authorization', `Bearer ${managerToken}`);
    expect(folioAfter.body.data.charges).toHaveLength(6);
    expect(folioAfter.body.data.totalCharges).toBe(0);
    expect(folioAfter.body.data.balance).toBe(0);
  });

  it('Tax-inclusive pricing solves 3,000 gross into 2,500 net + 125 lodging + 375 VAT; changing a rule affects only future charges', async () => {
    const todayStr = todayInHotelTz('Africa/Addis_Ababa');
    const tomorrowStr = addCalendarDays(todayStr, 1);
    const room = await createRoom({ hotelId, roomTypeId, floorId, roomNumber: 'TAX-IN-1' });

    await prisma.hotel.update({
      where: { id: hotelId },
      data: { taxInclusivePricing: true },
    });

    try {
      const createRes = await request(app)
        .post('/api/reservations')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({
          guestId,
          roomTypeId,
          roomId: room.id,
          checkInDate: todayStr,
          checkOutDate: tomorrowStr,
        });
      const resId = createRes.body.data.id;
      const folioId = createRes.body.data.folios[0].id;

      const ci = await request(app)
        .post(`/api/front-desk/check-in/${resId}`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({});
      expect(ci.status).toBe(200);

      const folioRes = await request(app)
        .get(`/api/billing/${folioId}`)
        .set('Authorization', `Bearer ${managerToken}`);
      expect(folioRes.body.data.totalCharges).toBe(3000);
      expect(folioRes.body.data.balance).toBe(3000);

      const roomCharge = folioRes.body.data.charges.find((c: any) => c.chargeType === 'ROOM_RATE');
      const taxCharges = folioRes.body.data.charges.filter((c: any) => c.chargeType === 'TAX');
      expect(Number(roomCharge.amount)).toBe(2500);
      expect(taxCharges.map((t: any) => Number(t.amount)).sort((a: number, b: number) => a - b)).toEqual([
        125,
        375,
      ]);

      // Switch back to exclusive, order taxable (100 -> 115) & non-taxable (50 -> 50) services
      await prisma.hotel.update({
        where: { id: hotelId },
        data: { taxInclusivePricing: false },
      });

      const taxableSvc = await prisma.service.create({
        data: { hotelId, name: 'Pressing Shirt', category: 'LAUNDRY', unitPrice: 100, isTaxable: true },
      });
      const exemptSvc = await prisma.service.create({
        data: { hotelId, name: 'City Map', category: 'MISC', unitPrice: 50, isTaxable: false },
      });

      const ord1 = await request(app)
        .post('/api/service-orders')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ reservationId: resId, serviceId: taxableSvc.id, quantity: 1 });
      expect(ord1.status).toBe(201);
      expect(ord1.body.data.taxCharges).toHaveLength(1);
      expect(Number(ord1.body.data.taxCharges[0].amount)).toBe(15);

      const ord2 = await request(app)
        .post('/api/service-orders')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ reservationId: resId, serviceId: exemptSvc.id, quantity: 1 });
      expect(ord2.status).toBe(201);
      expect(ord2.body.data.taxCharges).toHaveLength(0);

      // Update VAT rate from 15% -> 10% and activate 10% Service Charge -> must NOT alter existing folio charges
      const vatRule = await prisma.taxRule.findFirstOrThrow({ where: { hotelId, code: 'VAT' } });
      await prisma.taxRule.update({ where: { id: vatRule.id }, data: { rate: '0.1000' } });

      // Existing charges still sum to 3000 + 115 + 50 = 3165
      const beforeFuture = await request(app)
        .get(`/api/billing/${folioId}`)
        .set('Authorization', `Bearer ${managerToken}`);
      expect(beforeFuture.body.data.balance).toBe(3165);

      // New manual charge uses new 10% VAT (200 -> 200 + 20 = 220)
      const manual = await request(app)
        .post(`/api/billing/${folioId}/charges`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ chargeType: 'FNB', description: 'Dinner', quantity: 1, unitPrice: 200 });
      expect(manual.status).toBe(201);
      expect(manual.body.data.taxCharges).toHaveLength(1);
      expect(Number(manual.body.data.taxCharges[0].amount)).toBe(20);

      // Restore VAT to 15% for cleanup hygiene
      await prisma.taxRule.update({ where: { id: vatRule.id }, data: { rate: '0.1500' } });
    } finally {
      await prisma.hotel.update({
        where: { id: hotelId },
        data: { taxInclusivePricing: false },
      });
    }
  });
});
