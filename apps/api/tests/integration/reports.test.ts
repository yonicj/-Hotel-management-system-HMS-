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
  loginAs,
} from '../helpers';

const app = createApp();

describe('Reports Module SQL Aggregation, Reconciliation, RBAC & 3-Year Performance (Phase 9)', () => {
  let hotelId: string;
  let hotelBId: string;
  let roomTypeId: string;
  let floorId: string;
  let guestId: string;

  let accountantId: string;
  let managerToken: string;
  let accountantToken: string;
  let superAdminToken: string;
  let receptionistToken: string;
  let housekeeperToken: string;
  let generalStaffToken: string;

  let todayStr: string;
  let d1: string;
  let d2: string;
  let d3: string;

  beforeAll(async () => {
    await resetTestData();
    const { hotel } = await seedTestBaseline();
    hotelId = hotel.id;

    await prisma.hotel.update({
      where: { id: hotelId },
      data: { city: 'Addis Ababa' },
    });
    await seedDefaultTaxRules(prisma, { id: hotelId, city: 'Addis Ababa' });

    const hotelB = await prisma.hotel.create({
      data: {
        name: 'Other Isolation Hotel',
        address: 'Bole',
        city: 'Addis Ababa',
        country: 'Ethiopia',
        phone: '+251110000099',
        email: 'other@hotel.test',
      },
    });
    hotelBId = hotelB.id;
    await seedDefaultTaxRules(prisma, { id: hotelBId, city: 'Addis Ababa' });

    todayStr = todayInHotelTz('Africa/Addis_Ababa');
    d1 = addCalendarDays(todayStr, -2);
    d2 = addCalendarDays(todayStr, -1);
    d3 = addCalendarDays(todayStr, 0);

    const [sup, mgr, acc, rec, hk, gs] = await Promise.all([
      createUser(ROLES.SUPER_ADMIN, { hotelId }),
      createUser(ROLES.HOTEL_MANAGER, { hotelId }),
      createUser(ROLES.ACCOUNTANT, { hotelId }),
      createUser(ROLES.RECEPTIONIST, { hotelId }),
      createUser(ROLES.HOUSEKEEPER, { hotelId }),
      createUser(ROLES.GENERAL_STAFF, { hotelId }),
    ]);
    accountantId = acc.id;

    [
      superAdminToken,
      managerToken,
      accountantToken,
      receptionistToken,
      housekeeperToken,
      generalStaffToken,
    ] = await Promise.all([
      loginAs(ROLES.SUPER_ADMIN, { email: sup.email, password: sup.plainPassword }),
      loginAs(ROLES.HOTEL_MANAGER, { email: mgr.email, password: mgr.plainPassword }),
      loginAs(ROLES.ACCOUNTANT, { email: acc.email, password: acc.plainPassword }),
      loginAs(ROLES.RECEPTIONIST, { email: rec.email, password: rec.plainPassword }),
      loginAs(ROLES.HOUSEKEEPER, { email: hk.email, password: hk.plainPassword }),
      loginAs(ROLES.GENERAL_STAFF, { email: gs.email, password: gs.plainPassword }),
    ]);

    const guest = await createGuest({
      firstName: 'Abebe',
      lastName: 'Reports',
      phone: '+251911889900',
      idType: 'PASSPORT',
      idNumber: 'RPT-001',
      nationality: 'Ethiopian',
    });
    guestId = guest.id;
  });

  afterAll(async () => {
    await resetTestData();
  });

  it('1. Enforces reports:read RBAC (Accountant, Hotel Manager, Super Admin allowed; others 403) across all 5 endpoints', async () => {
    const endpoints = [
      '/api/reports/occupancy',
      '/api/reports/revenue',
      '/api/reports/tax',
      '/api/reports/cashier-shifts',
      '/api/reports/balances',
    ];

    for (const ep of endpoints) {
      for (const token of [accountantToken, managerToken, superAdminToken]) {
        const ok = await request(app).get(ep).set('Authorization', `Bearer ${token}`);
        expect(ok.status).toBe(200);
      }
      for (const token of [receptionistToken, housekeeperToken, generalStaffToken]) {
        const deny = await request(app).get(ep).set('Authorization', `Bearer ${token}`);
        expect(deny.status).toBe(403);
      }
    }
  });

  it('2. Computes exact Occupancy, ADR, RevPAR, Revenue, Tax Reconciliation (with Credit Notes), Cash Counts, Balances, Hotel Isolation & CSV exports from fixtures', async () => {
    // 5 rooms in Hotel A: 4 sellable + 1 OUT_OF_SERVICE -> roomsAvailable = 4/day
    const r1 = await createRoom({ hotelId, roomNumber: 'RPT-101', status: 'AVAILABLE' });
    roomTypeId = r1.roomTypeId;
    floorId = r1.floorId;
    const r2 = await createRoom({ hotelId, roomTypeId, floorId, roomNumber: 'RPT-102', status: 'OCCUPIED' });
    const r3 = await createRoom({ hotelId, roomTypeId, floorId, roomNumber: 'RPT-103', status: 'DIRTY' });
    const r4 = await createRoom({ hotelId, roomTypeId, floorId, roomNumber: 'RPT-104', status: 'MAINTENANCE' });
    await createRoom({ hotelId, roomTypeId, floorId, roomNumber: 'RPT-OOS', status: 'OUT_OF_SERVICE' });

    // Also add 2 rooms and ledger activity in Hotel B to prove strict hotel isolation
    const roomB = await createRoom({ hotelId: hotelBId, roomNumber: 'HTB-101', status: 'AVAILABLE' });
    const userB = await createUser(ROLES.ACCOUNTANT, { hotelId: hotelBId });
    const resB = await prisma.reservation.create({
      data: {
        hotelId: hotelBId,
        roomTypeId: roomB.roomTypeId,
        roomId: roomB.id,
        confirmationNumber: 'RPT-HTB-1',
        checkInDate: new Date(`${d1}T00:00:00.000Z`),
        checkOutDate: new Date(`${d3}T00:00:00.000Z`),
        status: 'CHECKED_IN',
        source: 'WALK_IN',
        totalAmount: 99999,
        createdBy: userB.id,
        reservationGuests: { create: { guestId, isPrimary: true } },
      },
    });
    const folioB = await prisma.folio.create({
      data: { reservationId: resB.id, folioNumber: 'FOL-HTB-1', status: 'OPEN' },
    });
    await prisma.folioCharge.create({
      data: {
        folioId: folioB.id,
        chargeType: 'ROOM_RATE',
        description: 'Hotel B Room Night',
        quantity: 1,
        unitPrice: 50000,
        amount: 50000,
        businessDate: new Date(`${d1}T00:00:00.000Z`),
        postedBy: userB.id,
      },
    });

    // Helper for Hotel A reservations with intentionally misleading reservation.totalAmount (99,999.00)
    // to verify reports pull revenue strictly from folio_charges by businessDate.
    async function seedStayWithFolio(params: {
      roomId: string;
      conf: string;
      status: 'CHECKED_IN' | 'COMPLETED';
      folioNumber: string;
      folioStatus: 'OPEN' | 'CLOSED';
      checkIn: string;
      checkOut: string;
    }) {
      const res = await prisma.reservation.create({
        data: {
          hotelId,
          roomTypeId,
          roomId: params.roomId,
          confirmationNumber: params.conf,
          checkInDate: new Date(`${params.checkIn}T00:00:00.000Z`),
          checkOutDate: new Date(`${params.checkOut}T00:00:00.000Z`),
          actualCheckIn: new Date(`${params.checkIn}T14:00:00.000Z`),
          actualCheckOut: params.status === 'COMPLETED' ? new Date(`${params.checkOut}T11:00:00.000Z`) : null,
          status: params.status,
          source: 'WALK_IN',
          totalAmount: 99999, // Must be ignored by ledger revenue reports
          createdBy: accountantId,
          reservationGuests: { create: { guestId, isPrimary: true } },
        },
      });
      const folio = await prisma.folio.create({
        data: { reservationId: res.id, folioNumber: params.folioNumber, status: params.folioStatus },
      });
      return { res, folio };
    }

    // Stay 1 (COMPLETED, settled & invoiced): D1 night 3,000 + Laundry 100 + taxes (Lodging 150, VAT 465) -> total 3,715
    const s1 = await seedStayWithFolio({
      roomId: r1.id,
      conf: 'RPT-S1',
      status: 'COMPLETED',
      folioNumber: 'FOL-RPT-1',
      folioStatus: 'CLOSED',
      checkIn: d1,
      checkOut: d2,
    });
    const s1RoomChg = await prisma.folioCharge.create({
      data: {
        folioId: s1.folio.id,
        chargeType: 'ROOM_RATE',
        description: 'Room Night D1 (3000)',
        quantity: 1,
        unitPrice: 3000,
        amount: 3000,
        businessDate: new Date(`${d1}T00:00:00.000Z`),
        postedBy: accountantId,
      },
    });
    await prisma.folioCharge.createMany({
      data: [
        {
          folioId: s1.folio.id,
          chargeType: 'TAX',
          taxCode: 'LODGING_TAX',
          description: 'Lodging Tax 5%',
          quantity: 1,
          unitPrice: 150,
          amount: 150,
          parentChargeId: s1RoomChg.id,
          businessDate: new Date(`${d1}T00:00:00.000Z`),
          postedBy: accountantId,
          taxable: false,
        },
        {
          folioId: s1.folio.id,
          chargeType: 'TAX',
          taxCode: 'VAT',
          description: 'VAT 15%',
          quantity: 1,
          unitPrice: 450,
          amount: 450,
          parentChargeId: s1RoomChg.id,
          businessDate: new Date(`${d1}T00:00:00.000Z`),
          postedBy: accountantId,
          taxable: false,
        },
      ],
    });
    const s1Laundry = await prisma.folioCharge.create({
      data: {
        folioId: s1.folio.id,
        chargeType: 'LAUNDRY',
        description: 'Laundry Express',
        quantity: 1,
        unitPrice: 100,
        amount: 100,
        businessDate: new Date(`${d1}T00:00:00.000Z`),
        postedBy: accountantId,
      },
    });
    await prisma.folioCharge.create({
      data: {
        folioId: s1.folio.id,
        chargeType: 'TAX',
        taxCode: 'VAT',
        description: 'VAT 15%',
        quantity: 1,
        unitPrice: 15,
        amount: 15,
        parentChargeId: s1Laundry.id,
        businessDate: new Date(`${d1}T00:00:00.000Z`),
        postedBy: accountantId,
        taxable: false,
      },
    });

    // Stay 2 (CHECKED_IN): D1 night 1,000 + D2 night 2,000 -> Room net = 3,000; Lodging = 150; VAT = 450; Total = 3,600
    const s2 = await seedStayWithFolio({
      roomId: r2.id,
      conf: 'RPT-S2',
      status: 'CHECKED_IN',
      folioNumber: 'FOL-RPT-2',
      folioStatus: 'OPEN',
      checkIn: d1,
      checkOut: d3,
    });
    await prisma.folioCharge.createMany({
      data: [
        {
          folioId: s2.folio.id,
          chargeType: 'ROOM_RATE',
          description: 'Room Night D1 (1000)',
          quantity: 1,
          unitPrice: 1000,
          amount: 1000,
          businessDate: new Date(`${d1}T00:00:00.000Z`),
          postedBy: accountantId,
        },
        {
          folioId: s2.folio.id,
          chargeType: 'TAX',
          taxCode: 'LODGING_TAX',
          description: 'Lodging Tax 5%',
          quantity: 1,
          unitPrice: 50,
          amount: 50,
          businessDate: new Date(`${d1}T00:00:00.000Z`),
          postedBy: accountantId,
          taxable: false,
        },
        {
          folioId: s2.folio.id,
          chargeType: 'TAX',
          taxCode: 'VAT',
          description: 'VAT 15%',
          quantity: 1,
          unitPrice: 150,
          amount: 150,
          businessDate: new Date(`${d1}T00:00:00.000Z`),
          postedBy: accountantId,
          taxable: false,
        },
        {
          folioId: s2.folio.id,
          chargeType: 'ROOM_RATE',
          description: 'Room Night D2 (2000)',
          quantity: 1,
          unitPrice: 2000,
          amount: 2000,
          businessDate: new Date(`${d2}T00:00:00.000Z`),
          postedBy: accountantId,
        },
        {
          folioId: s2.folio.id,
          chargeType: 'TAX',
          taxCode: 'LODGING_TAX',
          description: 'Lodging Tax 5%',
          quantity: 1,
          unitPrice: 100,
          amount: 100,
          businessDate: new Date(`${d2}T00:00:00.000Z`),
          postedBy: accountantId,
          taxable: false,
        },
        {
          folioId: s2.folio.id,
          chargeType: 'TAX',
          taxCode: 'VAT',
          description: 'VAT 15%',
          quantity: 1,
          unitPrice: 300,
          amount: 300,
          businessDate: new Date(`${d2}T00:00:00.000Z`),
          postedBy: accountantId,
          taxable: false,
        },
      ],
    });

    // Stay 3 (COMPLETED post-checkout with remaining unpaid balance = 1,200 ETB -> shows in postCheckoutBalances)
    const s3 = await seedStayWithFolio({
      roomId: r3.id,
      conf: 'RPT-S3-POST',
      status: 'COMPLETED',
      folioNumber: 'FOL-RPT-3-POST',
      folioStatus: 'CLOSED',
      checkIn: d1,
      checkOut: d2,
    });
    await prisma.folioCharge.create({
      data: {
        folioId: s3.folio.id,
        chargeType: 'MISC',
        description: 'Unpaid Minibar Override Charge',
        quantity: 1,
        unitPrice: 1200,
        amount: 1200,
        businessDate: new Date(`${todayStr}T00:00:00.000Z`),
        postedBy: accountantId,
        taxable: false,
      },
    });

    // Stay 4 (CHECKED_IN with 0 balance -> excluded from non-zero open balances)
    await seedStayWithFolio({
      roomId: r4.id,
      conf: 'RPT-S4-ZERO',
      status: 'CHECKED_IN',
      folioNumber: 'FOL-RPT-4-ZERO',
      folioStatus: 'OPEN',
      checkIn: d2,
      checkOut: d3,
    });

    // Cashier Shift 1 (CLOSED with variance): float 500 + CASH 3,715 - CASH refund 200 -> expected 4,015; actual 3,965 -> variance -50
    const shift1 = await prisma.cashierShift.create({
      data: {
        hotelId,
        userId: accountantId,
        openedAt: new Date(`${d1}T08:00:00.000Z`),
        closedAt: new Date(`${d1}T20:00:00.000Z`),
        openingFloat: 500,
        expectedCash: 4015,
        actualCash: 3965,
        variance: -50,
        status: 'CLOSED',
        notes: '50 ETB short at handoff',
      },
    });
    // Shift 2 (OPEN, today)
    await prisma.cashierShift.create({
      data: {
        hotelId,
        userId: accountantId,
        openedAt: new Date(`${todayStr}T07:00:00.000Z`),
        openingFloat: 300,
        status: 'OPEN',
      },
    });

    // Payments & Refunds in [d1, d2]
    const p1Cash = await prisma.payment.create({
      data: {
        folioId: s1.folio.id,
        reservationId: s1.res.id,
        cashierShiftId: shift1.id,
        amount: 3715,
        method: 'CASH',
        status: 'COMPLETED',
        processedBy: accountantId,
        processedAt: new Date(`${d1}T12:00:00.000Z`),
      },
    });
    await prisma.refund.create({
      data: {
        paymentId: p1Cash.id,
        folioId: s1.folio.id,
        cashierShiftId: shift1.id,
        amount: 200,
        method: 'CASH',
        reason: 'Partial discount refund',
        status: 'COMPLETED',
        processedBy: accountantId,
        processedAt: new Date(`${d1}T15:00:00.000Z`),
      },
    });
    // Pay 1,000 via TELEBIRR on Stay 2 (leaving in-house balance 3600 - 1000 = 2600)
    await prisma.payment.create({
      data: {
        folioId: s2.folio.id,
        reservationId: s2.res.id,
        amount: 1000,
        method: 'TELEBIRR',
        referenceNumber: 'TLB-RPT-1000',
        status: 'COMPLETED',
        processedBy: accountantId,
        processedAt: new Date(`${d2}T10:00:00.000Z`),
      },
    });

    // ── A. Occupancy Report [d1 .. d2] ───────────────────────────────────────
    const occRes = await request(app)
      .get(`/api/reports/occupancy?from=${d1}&to=${d2}`)
      .set('Authorization', `Bearer ${accountantToken}`);
    expect(occRes.status).toBe(200);
    const occ = occRes.body.data;
    expect(occ.daily).toHaveLength(2);
    expect(occ.daily[0]).toMatchObject({
      date: d1,
      roomsSold: 2,
      roomsAvailable: 4,
      occupancyPercent: 50,
      roomRevenueNet: 4000,
      adr: 2000,
      revpar: 1000,
    });
    expect(occ.daily[1]).toMatchObject({
      date: d2,
      roomsSold: 1,
      roomsAvailable: 4,
      occupancyPercent: 25,
      roomRevenueNet: 2000,
      adr: 2000,
      revpar: 500,
    });
    expect(occ.summary).toMatchObject({
      totalRoomNightsSold: 3,
      totalRoomNightsAvailable: 8,
      occupancyPercent: 37.5,
      totalRoomRevenueNet: 6000,
      adr: 2000,
      revpar: 750,
    });

    // ── B. Revenue Report [d1 .. d2] ─────────────────────────────────────────
    const revRes = await request(app)
      .get(`/api/reports/revenue?from=${d1}&to=${d2}`)
      .set('Authorization', `Bearer ${accountantToken}`);
    expect(revRes.status).toBe(200);
    const rev = revRes.body.data;
    expect(rev.summary).toMatchObject({
      totalRoomRevenueNet: 6000,
      totalNonRoomNetRevenue: 100,
      totalNetRevenue: 6100,
      totalTax: 1215,
      totalGrossRevenue: 7315,
      totalPaymentsCollected: 4715,
      totalRefundsIssued: 200,
      netPaymentsCollected: 4515,
    });
    expect(rev.byChargeCategory).toEqual(
      expect.arrayContaining([
        { category: 'ROOM_RATE', entryCount: 3, amount: 6000 },
        { category: 'LAUNDRY', entryCount: 1, amount: 100 },
        { category: 'TAX', entryCount: 7, amount: 1215 },
      ])
    );
    expect(rev.byPaymentMethod).toEqual(
      expect.arrayContaining([
        {
          method: 'CASH',
          paymentsCount: 1,
          paymentsTotal: 3715,
          refundsCount: 1,
          refundsTotal: 200,
          netCollected: 3515,
        },
        {
          method: 'TELEBIRR',
          paymentsCount: 1,
          paymentsTotal: 1000,
          refundsCount: 0,
          refundsTotal: 0,
          netCollected: 1000,
        },
      ])
    );

    // ── C. Tax Report from InvoiceLines + Credit Note Reconciliation ──────────
    const inv1 = await request(app)
      .post(`/api/billing/${s1.folio.id}/invoices`)
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({ buyerName: 'Buyer One' });
    expect(inv1.status).toBe(201);
    // Folio 1: net 3100, lodging 150, vat 465, total 3715

    const inv2 = await request(app)
      .post(`/api/billing/${s2.folio.id}/invoices`)
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({ buyerName: 'Buyer Two' });
    expect(inv2.status).toBe(201);
    // Folio 2: net 3000, lodging 150, vat 450, total 3600

    // Issue a credit note against Folio 2's full invoice -> reduces tax report cleanly back to Folio 1 totals!
    const cn2 = await request(app)
      .post(`/api/invoices/${inv2.body.data.id}/credit-note`)
      .set('Authorization', `Bearer ${accountantToken}`)
      .send({ reason: 'Full credit reversal for test reconciliation' });
    expect(cn2.status).toBe(201);

    const taxRes = await request(app)
      .get(`/api/reports/tax?from=${d1}&to=${todayStr}`)
      .set('Authorization', `Bearer ${accountantToken}`);
    expect(taxRes.status).toBe(200);
    const tax = taxRes.body.data;
    expect(tax.netAmount).toBe(3100);
    expect(tax.lodgingTaxAmount).toBe(150);
    expect(tax.vatAmount).toBe(465);
    expect(tax.totalTax).toBe(615);
    expect(tax.totalAmount).toBe(3715);
    expect(tax.reconciliation).toMatchObject({
      reconciled: true,
      invoiceCount: 2,
      creditNoteCount: 1,
      invoicesSubtotal: 3100,
      invoicesTotalTax: 615,
      invoicesTotalAmount: 3715,
      linesSubtotal: 3100,
      linesTotalTax: 615,
      linesTotalAmount: 3715,
      difference: 0,
    });
    const vatBreakdown = tax.taxBreakdown.find((t: any) => t.taxCode === 'VAT');
    expect(vatBreakdown).toMatchObject({
      taxCode: 'VAT',
      invoiceTaxAmount: 915,
      creditNoteTaxAmount: -450,
      netTaxAmount: 465,
    });

    // ── D. Cashier Shifts / Cash Counts Report ───────────────────────────────
    const cashRes = await request(app)
      .get(`/api/reports/cashier-shifts?from=${d1}&to=${todayStr}`)
      .set('Authorization', `Bearer ${accountantToken}`);
    expect(cashRes.status).toBe(200);
    const cash = cashRes.body.data;
    expect(cash.summary).toMatchObject({
      totalShifts: 2,
      openShiftsCount: 1,
      closedShiftsCount: 1,
      shiftsWithVarianceCount: 1,
      totalOpeningFloat: 800,
      totalCashPayments: 3715,
      totalCashRefunds: 200,
      totalExpectedCash: 4315,
      totalCountedCash: 3965,
      totalVariance: -50,
    });

    // ── E. Balances Report (In-House & Post-Checkout) ────────────────────────
    const balRes = await request(app)
      .get('/api/reports/balances')
      .set('Authorization', `Bearer ${accountantToken}`);
    expect(balRes.status).toBe(200);
    const bal = balRes.body.data;
    expect(bal.summary).toMatchObject({
      inHouseCount: 1,
      inHouseTotalBalance: 2600,
      postCheckoutCount: 2,
      postCheckoutTotalBalance: 1400,
      combinedTotalBalance: 4000,
    });
    expect(bal.inHouseBalances[0].folioNumber).toBe('FOL-RPT-2');
    expect(bal.postCheckoutBalances.map((b: any) => b.folioNumber)).toEqual([
      'FOL-RPT-3-POST',
      'FOL-RPT-1',
    ]);

    // ── F. CSV Exports on all 5 endpoints ────────────────────────────────────
    const csvChecks = [
      { url: `/api/reports/occupancy?from=${d1}&to=${d2}&format=csv`, header: 'Date,Rooms Sold,' },
      { url: `/api/reports/revenue?from=${d1}&to=${d2}&format=csv`, header: 'Section,Key / Date,' },
      { url: `/api/reports/tax?from=${d1}&to=${todayStr}&format=csv`, header: 'Section,Tax Code / Document Number,' },
      { url: `/api/reports/cashier-shifts?from=${d1}&to=${todayStr}&format=csv`, header: 'Shift ID,Cashier,Email,' },
      { url: '/api/reports/balances?format=csv', header: 'Section,Folio Number,Folio Status,' },
    ];
    for (const check of csvChecks) {
      const csvRes = await request(app)
        .get(check.url)
        .set('Authorization', `Bearer ${accountantToken}`);
      expect(csvRes.status).toBe(200);
      expect(csvRes.headers['content-type']).toContain('text/csv');
      expect(csvRes.headers['content-disposition']).toContain('attachment');
      expect(csvRes.text).toContain(check.header);
    }
  });

  it('3. Answers all 5 reports in under 1 second against a 3-year seeded dataset (1,095 days / ~38k+ rows)', async () => {
    await resetTestData();
    const { hotel } = await seedTestBaseline();
    const benchHotelId = hotel.id;
    const benchUser = await createUser(ROLES.ACCOUNTANT, { hotelId: benchHotelId });
    const benchToken = await loginAs(ROLES.ACCOUNTANT, {
      email: benchUser.email,
      password: benchUser.plainPassword,
    });

    const roomB1 = await createRoom({ hotelId: benchHotelId, roomNumber: 'B-101', status: 'AVAILABLE' });
    const roomB2 = await createRoom({ hotelId: benchHotelId, roomTypeId: roomB1.roomTypeId, floorId: roomB1.floorId, roomNumber: 'B-102', status: 'AVAILABLE' });
    const roomB3 = await createRoom({ hotelId: benchHotelId, roomTypeId: roomB1.roomTypeId, floorId: roomB1.floorId, roomNumber: 'B-103', status: 'AVAILABLE' });
    const roomB4 = await createRoom({ hotelId: benchHotelId, roomTypeId: roomB1.roomTypeId, floorId: roomB1.floorId, roomNumber: 'B-104', status: 'AVAILABLE' });
    const roomB5 = await createRoom({ hotelId: benchHotelId, roomTypeId: roomB1.roomTypeId, floorId: roomB1.floorId, roomNumber: 'B-105', status: 'AVAILABLE' });
    await createRoom({ hotelId: benchHotelId, roomTypeId: roomB1.roomTypeId, floorId: roomB1.floorId, roomNumber: 'B-OOS', status: 'OUT_OF_SERVICE' });
    const benchGuest = await createGuest({
      firstName: 'Three',
      lastName: 'YearBench',
      phone: '+251911654321',
      idType: 'PASSPORT',
      idNumber: 'BENCH-3YR',
      nationality: 'Ethiopian',
    });

    const startDate = addCalendarDays(todayStr, -1094); // 1,095 days (~3 years)
    const endDate = todayStr;

    // Bulk seed 3 years cleanly via PostgreSQL set-based INSERTs:
    // 1,095 days * 5 stays/day = 5,475 reservations (one per room per day), 5,475 folios,
    // 16,425 folio_charges, 5,475 payments, 5,475 invoices, 16,425 invoice_lines, 1,095 cashier_shifts.
    await prisma.$executeRawUnsafe(
      `
      WITH series AS (
        SELECT
          d::date AS biz_date,
          s AS slot,
          gen_random_uuid()::text AS res_id,
          gen_random_uuid()::text AS folio_id,
          gen_random_uuid()::text AS inv_id,
          CASE s
            WHEN 1 THEN $5
            WHEN 2 THEN $8
            WHEN 3 THEN $9
            WHEN 4 THEN $10
            ELSE $11
          END AS assigned_room_id
        FROM generate_series($1::date, $2::date, interval '1 day') d
        CROSS JOIN generate_series(1, 5) s
      ),
      ins_res AS (
        INSERT INTO reservations (
          id, hotel_id, room_type_id, room_id, confirmation_number,
          check_in_date, check_out_date, status, source, total_amount, created_by
        )
        SELECT
          res_id, $3, $4, assigned_room_id, 'B3Y-' || biz_date::text || '-' || slot,
          biz_date, (biz_date + 1),
          CASE WHEN biz_date = $2::date AND slot <= 2 THEN 'CHECKED_IN'::"ReservationStatus" ELSE 'COMPLETED'::"ReservationStatus" END,
          'WALK_IN'::"ReservationSource",
          2400.00, $6
        FROM series
      ),
      ins_rg AS (
        INSERT INTO reservation_guests (id, reservation_id, guest_id, is_primary)
        SELECT gen_random_uuid()::text, res_id, $7, true FROM series
      ),
      ins_fol AS (
        INSERT INTO folios (id, reservation_id, folio_number, status)
        SELECT
          folio_id, res_id, 'FB-' || biz_date::text || '-' || slot,
          CASE WHEN biz_date = $2::date AND slot <= 2 THEN 'OPEN'::"FolioStatus" ELSE 'CLOSED'::"FolioStatus" END
        FROM series
      ),
      ins_chg_room AS (
        INSERT INTO folio_charges (
          id, folio_id, charge_type, description, amount, quantity, unit_price, business_date, taxable, posted_by
        )
        SELECT
          gen_random_uuid()::text, folio_id, 'ROOM_RATE'::"ChargeType", 'Room Night', 2000.00, 1, 2000.00, biz_date, true, $6
        FROM series
      ),
      ins_chg_lodg AS (
        INSERT INTO folio_charges (
          id, folio_id, charge_type, tax_code, description, amount, quantity, unit_price, business_date, taxable, posted_by
        )
        SELECT
          gen_random_uuid()::text, folio_id, 'TAX'::"ChargeType", 'LODGING_TAX'::"TaxCode", 'Lodging Tax 5%', 100.00, 1, 100.00, biz_date, false, $6
        FROM series
      ),
      ins_chg_vat AS (
        INSERT INTO folio_charges (
          id, folio_id, charge_type, tax_code, description, amount, quantity, unit_price, business_date, taxable, posted_by
        )
        SELECT
          gen_random_uuid()::text, folio_id, 'TAX'::"ChargeType", 'VAT'::"TaxCode", 'VAT 15%', 300.00, 1, 300.00, biz_date, false, $6
        FROM series
      ),
      ins_pay AS (
        INSERT INTO payments (
          id, folio_id, reservation_id, amount, method, status, processed_by, processed_at
        )
        SELECT
          gen_random_uuid()::text, folio_id, res_id,
          CASE WHEN biz_date = $2::date AND slot = 1 THEN 1000.00 ELSE 2400.00 END,
          'CASH'::"PaymentMethod", 'COMPLETED'::"PaymentStatus", $6, (biz_date::timestamp AT TIME ZONE 'Africa/Addis_Ababa')
        FROM series
      ),
      ins_inv AS (
        INSERT INTO invoices (
          id, hotel_id, folio_id, reservation_id, guest_id, invoice_number,
          type, currency, subtotal, lodging_tax_amount, vat_amount, other_tax_amount, total_amount,
          buyer_name, issued_by, issued_at
        )
        SELECT
          inv_id, $3, folio_id, res_id, $7, 'INV-3Y-' || biz_date::text || '-' || slot,
          'INVOICE'::"InvoiceType", 'ETB', 2000.00, 100.00, 300.00, 0.00, 2400.00,
          'Benchmark Guest', $6, (biz_date::timestamp AT TIME ZONE 'Africa/Addis_Ababa')
        FROM series
      ),
      ins_il_net AS (
        INSERT INTO invoice_lines (id, invoice_id, description, quantity, unit_price, net_amount, tax_amount, business_date)
        SELECT gen_random_uuid()::text, inv_id, 'Room Night', 1, 2000.00, 2000.00, 0.00, biz_date FROM series
      ),
      ins_il_lodg AS (
        INSERT INTO invoice_lines (id, invoice_id, description, quantity, unit_price, net_amount, tax_code, tax_amount, business_date)
        SELECT gen_random_uuid()::text, inv_id, 'Lodging Tax 5%', 1, 100.00, 0.00, 'LODGING_TAX', 100.00, biz_date FROM series
      ),
      ins_il_vat AS (
        INSERT INTO invoice_lines (id, invoice_id, description, quantity, unit_price, net_amount, tax_code, tax_amount, business_date)
        SELECT gen_random_uuid()::text, inv_id, 'VAT 15%', 1, 300.00, 0.00, 'VAT', 300.00, biz_date FROM series
      )
      INSERT INTO cashier_shifts (id, hotel_id, user_id, opened_at, closed_at, opening_float, expected_cash, actual_cash, variance, status)
      SELECT
        gen_random_uuid()::text, $3, $6,
        (d::timestamp AT TIME ZONE 'Africa/Addis_Ababa'),
        ((d::timestamp + interval '8 hours') AT TIME ZONE 'Africa/Addis_Ababa'),
        500.00, 12500.00, 12500.00, 0.00, 'CLOSED'::"CashierShiftStatus"
      FROM generate_series($1::date, $2::date, interval '1 day') d
      `,
      startDate,
      endDate,
      benchHotelId,
      roomB1.roomTypeId,
      roomB1.id,
      benchUser.id,
      benchGuest.id,
      roomB2.id,
      roomB3.id,
      roomB4.id,
      roomB5.id
    );

    const queries = [
      { name: 'occupancy', url: `/api/reports/occupancy?from=${startDate}&to=${endDate}` },
      { name: 'revenue', url: `/api/reports/revenue?from=${startDate}&to=${endDate}` },
      { name: 'tax', url: `/api/reports/tax?from=${startDate}&to=${endDate}` },
      { name: 'cashier-shifts', url: `/api/reports/cashier-shifts?from=${startDate}&to=${endDate}` },
      { name: 'balances', url: '/api/reports/balances' },
    ];

    const timings: Record<string, number> = {};
    for (const q of queries) {
      const t0 = performance.now();
      const res = await request(app)
        .get(q.url)
        .set('Authorization', `Bearer ${benchToken}`);
      const elapsedMs = Math.round((performance.now() - t0) * 100) / 100;
      timings[q.name] = elapsedMs;
      expect(res.status).toBe(200);
      expect(elapsedMs).toBeLessThan(1000);
    }

    console.log('⏱️ 3-year seeded dataset report timings (ms):', JSON.stringify(timings));
  }, 30000);
});
