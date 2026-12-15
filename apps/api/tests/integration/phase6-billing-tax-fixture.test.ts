import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { ROLES } from '@ehms/config';
import { ErrorCode } from '@ehms/types';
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

describe('Phase 6 API-Level Fixture & Negative Path Verification', () => {
  let hotelId: string;
  let roomTypeId: string;
  let floorId: string;
  let guestId: string;
  let laundryServiceId: string;

  let receptionistToken: string;
  let accountantToken: string;
  let managerToken: string;

  beforeAll(async () => {
    await resetTestData();
    const { hotel } = await seedTestBaseline();
    hotelId = hotel.id;

    // Seed Addis Ababa tax rules: LODGING_TAX (5%, ROOM_ONLY, active) + VAT (15%, ALL_CHARGES, active)
    await seedDefaultTaxRules(prisma, hotel);

    const [rec, acc, mgr] = await Promise.all([
      createUser(ROLES.RECEPTIONIST, { hotelId }),
      createUser(ROLES.ACCOUNTANT, { hotelId }),
      createUser(ROLES.HOTEL_MANAGER, { hotelId }),
    ]);

    [receptionistToken, accountantToken, managerToken] = await Promise.all([
      loginAs(ROLES.RECEPTIONIST, { email: rec.email, password: rec.plainPassword }),
      loginAs(ROLES.ACCOUNTANT, { email: acc.email, password: acc.plainPassword }),
      loginAs(ROLES.HOTEL_MANAGER, { email: mgr.email, password: mgr.plainPassword }),
    ]);

    const room = await createRoom({ hotelId, roomNumber: 'FIX-101', status: 'AVAILABLE' });
    roomTypeId = room.roomTypeId;
    floorId = room.floorId;
    await prisma.roomType.update({ where: { id: roomTypeId }, data: { baseRate: 3000 } });

    const guest = await createGuest({
      firstName: 'Hanna',
      lastName: 'Tesfaye',
      phone: '+251911223344',
      idType: 'PASSPORT',
      idNumber: 'EP-6001',
      nationality: 'Ethiopian',
    });
    guestId = guest.id;

    const laundryRes = await request(app)
      .post('/api/services')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        name: 'Laundry',
        category: 'LAUNDRY',
        unitPrice: 100,
        isTaxable: true,
        isActive: true,
      });
    expect(laundryRes.status).toBe(201);
    laundryServiceId = laundryRes.body.data.id;
  });

  afterAll(async () => {
    await resetTestData();
  });

  it('Exclusive fixture: 2 nights @ 3,000 + Laundry 100 => net 6,100.00, lodging tax 300.00, VAT 915.00, total 7,315.00 across folio, invoice & tax report; plus negative guards', async () => {
    const todayStr = todayInHotelTz('Africa/Addis_Ababa');
    const checkInDate = addCalendarDays(todayStr, -2);
    const checkOutDate = todayStr;

    const reservation = await createReservation({
      hotelId,
      roomTypeId,
      roomId: (
        await prisma.room.findFirstOrThrow({ where: { hotelId, roomNumber: 'FIX-101' } })
      ).id,
      guestId,
      checkInDate,
      checkOutDate,
      status: 'CONFIRMED',
      totalAmount: 6000,
    });

    // Check in (posts night 1 automatically with Lodging Tax 150 + VAT 450)
    const checkInRes = await request(app)
      .post(`/api/front-desk/check-in/${reservation.id}`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({});
    expect(checkInRes.status).toBe(200);
    const folioId = checkInRes.body.data.folios[0].id as string;

    // Order Laundry (100.00 net + 15.00 VAT = 115.00)
    const orderRes = await request(app)
      .post('/api/service-orders')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        reservationId: reservation.id,
        serviceId: laundryServiceId,
        quantity: 1,
      });
    expect(orderRes.status).toBe(201);

    // Negative check 1: DELETE charge route must return 404
    const chargeToInspect = orderRes.body.data.folioCharge.id as string;
    const deleteRes = await request(app)
      .delete(`/api/billing/${folioId}/charges/${chargeToInspect}`)
      .set('Authorization', `Bearer ${managerToken}`);
    expect(deleteRes.status).toBe(404);

    // Negative check 2: Receptionist cannot reverse a charge (403)
    const revByRec = await request(app)
      .post(`/api/billing/${folioId}/charges/${chargeToInspect}/reverse`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({ reason: 'Unauthorized attempt' });
    expect(revByRec.status).toBe(403);

    // Negative check 3: Telebirr payment without referenceNumber is rejected (400 VALIDATION_ERROR)
    const noRefPay = await request(app)
      .post(`/api/billing/${folioId}/payments`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        amount: 100,
        method: 'TELEBIRR',
      });
    expect(noRefPay.status).toBe(400);
    expect(noRefPay.body.error.code).toBe(ErrorCode.VALIDATION_ERROR);

    // Attempt check-out before payment: catch-up posts night 2 (3,000 + 150 + 450 = 3,600),
    // blocking with BALANCE_DUE = 7,315.00
    const prePayCheckout = await request(app)
      .post(`/api/front-desk/check-out/${reservation.id}`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({});
    expect(prePayCheckout.status).toBe(409);
    expect(prePayCheckout.body.error.code).toBe(ErrorCode.BALANCE_DUE);
    expect(Number(prePayCheckout.body.error.details.balance)).toBe(7315);

    // 1) Verify Folio balance and totals === 7,315.00
    const folioRes = await request(app)
      .get(`/api/billing/${folioId}`)
      .set('Authorization', `Bearer ${accountantToken}`);
    expect(folioRes.status).toBe(200);
    expect(Number(folioRes.body.data.balance)).toBe(7315);
    expect(Number(folioRes.body.data.totalCharges)).toBe(7315);

    // 2) Verify Invoice totals === net 6,100.00, lodgingTax 300.00, vat 915.00, total 7,315.00
    const invoiceRes = await request(app)
      .post(`/api/billing/${folioId}/invoices`)
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({ buyerName: 'Hanna Tesfaye' });
    expect(invoiceRes.status).toBe(201);
    expect(Number(invoiceRes.body.data.subtotal)).toBe(6100);
    expect(Number(invoiceRes.body.data.lodgingTaxAmount)).toBe(300);
    expect(Number(invoiceRes.body.data.vatAmount)).toBe(915);
    expect(Number(invoiceRes.body.data.totalAmount)).toBe(7315);

    // 3) Verify Tax Report for this folio === net 6,100.00, lodgingTax 300.00, vat 915.00, total 7,315.00
    const taxReportRes = await request(app)
      .get(`/api/reports/tax?folioId=${folioId}`)
      .set('Authorization', `Bearer ${accountantToken}`);
    expect(taxReportRes.status).toBe(200);
    expect(taxReportRes.body.data.netAmount).toBe(6100);
    expect(taxReportRes.body.data.lodgingTaxAmount).toBe(300);
    expect(taxReportRes.body.data.vatAmount).toBe(915);
    expect(taxReportRes.body.data.totalTax).toBe(1215);
    expect(taxReportRes.body.data.totalAmount).toBe(7315);

    // Pay full 7,315.00 via Telebirr with reference, then verify Receptionist cannot refund (403)
    const payRes = await request(app)
      .post(`/api/billing/${folioId}/payments`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        amount: 7315,
        method: 'TELEBIRR',
        referenceNumber: 'TB-FIX-7315',
      });
    expect(payRes.status).toBe(201);

    const recRefundRes = await request(app)
      .post(`/api/billing/${folioId}/refunds`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        paymentId: payRes.body.data.id,
        amount: 50,
        method: 'TELEBIRR',
        referenceNumber: 'TB-REF-50',
        reason: 'Receptionist should be blocked',
      });
    expect(recRefundRes.status).toBe(403);
  });

  it('Inclusive fixture: 2 nights @ 3,000.00 gross per night => per-night net 2,500.00, lodging 125.00, VAT 375.00 across folio, invoice & tax report', async () => {
    await prisma.hotel.update({
      where: { id: hotelId },
      data: { taxInclusivePricing: true },
    });

    const room2 = await createRoom({
      hotelId,
      roomTypeId,
      floorId,
      roomNumber: 'FIX-102',
      status: 'AVAILABLE',
    });

    const todayStr = todayInHotelTz('Africa/Addis_Ababa');
    const checkInDate = addCalendarDays(todayStr, -2);
    const checkOutDate = todayStr;

    const reservation = await createReservation({
      hotelId,
      roomTypeId,
      roomId: room2.id,
      guestId,
      checkInDate,
      checkOutDate,
      status: 'CONFIRMED',
      totalAmount: 6000,
    });

    // Check in (posts night 1: 2,500 net + 125 lodging + 375 VAT = 3,000 gross)
    const checkInRes = await request(app)
      .post(`/api/front-desk/check-in/${reservation.id}`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({});
    expect(checkInRes.status).toBe(200);
    const folioId = checkInRes.body.data.folios[0].id as string;

    // Trigger checkout catch-up to post night 2 (without payment -> 409 BALANCE_DUE = 6,000)
    const catchUpCheckout = await request(app)
      .post(`/api/front-desk/check-out/${reservation.id}`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({});
    expect(catchUpCheckout.status).toBe(409);
    expect(catchUpCheckout.body.error.code).toBe(ErrorCode.BALANCE_DUE);
    expect(Number(catchUpCheckout.body.error.details.balance)).toBe(6000);

    // 1) Folio per-night charges + total balance
    const folioRes = await request(app)
      .get(`/api/billing/${folioId}`)
      .set('Authorization', `Bearer ${accountantToken}`);
    expect(folioRes.status).toBe(200);
    expect(Number(folioRes.body.data.balance)).toBe(6000);

    const charges = folioRes.body.data.charges as Array<{
      id: string;
      chargeType: string;
      taxCode?: string | null;
      amount: string | number;
      parentChargeId?: string | null;
    }>;

    const roomCharges = charges.filter((c) => c.chargeType === 'ROOM_RATE');
    expect(roomCharges).toHaveLength(2);
    for (const rc of roomCharges) {
      expect(Number(rc.amount)).toBe(2500);
      const children = charges.filter((c) => c.parentChargeId === rc.id);
      const lodging = children.find((c) => c.taxCode === 'LODGING_TAX');
      const vat = children.find((c) => c.taxCode === 'VAT');
      expect(Number(lodging?.amount)).toBe(125);
      expect(Number(vat?.amount)).toBe(375);
    }

    // 2) Invoice totals === subtotal 5,000.00, lodgingTax 250.00, vat 750.00, total 6,000.00
    const invoiceRes = await request(app)
      .post(`/api/billing/${folioId}/invoices`)
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({ buyerName: 'Hanna Tesfaye' });
    expect(invoiceRes.status).toBe(201);
    expect(Number(invoiceRes.body.data.subtotal)).toBe(5000);
    expect(Number(invoiceRes.body.data.lodgingTaxAmount)).toBe(250);
    expect(Number(invoiceRes.body.data.vatAmount)).toBe(750);
    expect(Number(invoiceRes.body.data.totalAmount)).toBe(6000);

    // 3) Tax report === netAmount 5,000.00, lodgingTaxAmount 250.00, vatAmount 750.00, totalAmount 6,000.00
    const taxReportRes = await request(app)
      .get(`/api/reports/tax?folioId=${folioId}`)
      .set('Authorization', `Bearer ${accountantToken}`);
    expect(taxReportRes.status).toBe(200);
    expect(taxReportRes.body.data.netAmount).toBe(5000);
    expect(taxReportRes.body.data.lodgingTaxAmount).toBe(250);
    expect(taxReportRes.body.data.vatAmount).toBe(750);
    expect(taxReportRes.body.data.totalAmount).toBe(6000);
  });
});
