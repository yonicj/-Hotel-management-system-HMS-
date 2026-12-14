import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { ROLES } from '@ehms/config';
import { addCalendarDays, todayInHotelTz } from '@ehms/utils';
import { createApp } from '../../src/app';
import { prisma } from '../../src/config/database';
import {
  resetTestData,
  seedTestBaseline,
  createUser,
  loginAs,
  createRoom,
  createGuest,
} from '../helpers';

const app = createApp();

describe('Front-Desk Read Endpoints, Multi-Folio Decimal Balance, Isolation & 100-Room Performance', () => {
  let hotelAId: string;
  let hotelBId: string;
  let recAId: string;
  let recAToken: string;
  let recBToken: string;
  let hkAToken: string;

  let floorA1Id: string;
  let floorA2Id: string;
  let roomTypeAId: string;

  let room101Id: string;
  let room102Id: string;
  let room103Id: string;
  let room201Id: string;
  let auditLogT2Id: string;

  let todayStr: string;
  let tomorrowStr: string;
  let twoDaysAgoStr: string;
  let threeDaysAgoStr: string;

  beforeAll(async () => {
    await resetTestData();
    const { hotel } = await seedTestBaseline();
    hotelAId = hotel.id;
    todayStr = todayInHotelTz('Africa/Addis_Ababa');
    tomorrowStr = addCalendarDays(todayStr, 1);
    twoDaysAgoStr = addCalendarDays(todayStr, -2);
    threeDaysAgoStr = addCalendarDays(todayStr, -3);

    const hotelB = await prisma.hotel.create({
      data: {
        name: 'Gondar Palace Hotel B',
        address: 'Piazza, Gondar',
        city: 'Gondar',
        country: 'Ethiopia',
        phone: '+251581112233',
        email: 'hotelb@grandhotel.et',
        timezone: 'Africa/Addis_Ababa',
      },
    });
    hotelBId = hotelB.id;

    const recA = await createUser(ROLES.RECEPTIONIST, { hotelId: hotelAId });
    recAId = recA.id;
    const hkA = await createUser(ROLES.HOUSEKEEPER, { hotelId: hotelAId });
    const recB = await createUser(ROLES.RECEPTIONIST, { hotelId: hotelBId });

    [recAToken, hkAToken, recBToken] = await Promise.all([
      loginAs(ROLES.RECEPTIONIST, { email: recA.email, password: recA.plainPassword }),
      loginAs(ROLES.HOUSEKEEPER, { email: hkA.email, password: hkA.plainPassword }),
      loginAs(ROLES.RECEPTIONIST, { email: recB.email, password: recB.plainPassword }),
    ]);

    const floor1 = await prisma.floor.create({
      data: { hotelId: hotelAId, floorNumber: 1, name: 'First Floor' },
    });
    const floor2 = await prisma.floor.create({
      data: { hotelId: hotelAId, floorNumber: 2, name: 'Second Floor' },
    });
    floorA1Id = floor1.id;
    floorA2Id = floor2.id;

    const rtA = await prisma.roomType.create({
      data: {
        hotelId: hotelAId,
        name: 'Executive King',
        description: 'Executive suite',
        baseRate: 2500,
        maxOccupancy: 2,
      },
    });
    roomTypeAId = rtA.id;

    const r101 = await createRoom({
      hotelId: hotelAId,
      roomTypeId: roomTypeAId,
      floorId: floorA1Id,
      roomNumber: '101',
      status: 'AVAILABLE',
    });
    const r102 = await createRoom({
      hotelId: hotelAId,
      roomTypeId: roomTypeAId,
      floorId: floorA1Id,
      roomNumber: '102',
      status: 'OCCUPIED',
    });
    const r103 = await createRoom({
      hotelId: hotelAId,
      roomTypeId: roomTypeAId,
      floorId: floorA1Id,
      roomNumber: '103',
      status: 'OCCUPIED',
    });
    const r201 = await createRoom({
      hotelId: hotelAId,
      roomTypeId: roomTypeAId,
      floorId: floorA2Id,
      roomNumber: '201',
      status: 'DIRTY',
    });
    room101Id = r101.id;
    room102Id = r102.id;
    room103Id = r103.id;
    room201Id = r201.id;

    const g1 = await createGuest({
      firstName: 'Tirunesh',
      lastName: 'Dibaba',
      phone: '+251911000101',
    });
    const g2 = await createGuest({
      firstName: 'Kenenisa',
      lastName: 'Bekele',
      phone: '+251911000102',
    });
    const g3 = await createGuest({
      firstName: 'Haile',
      lastName: 'Gebrselassie',
      phone: '+251911000103',
    });

    // 1. Arrival today (CONFIRMED, assigned Room 101, 3 nights, deposit 500.25 ETB)
    const arr1 = await prisma.reservation.create({
      data: {
        confirmationNumber: 'RES-ARR-101',
        hotelId: hotelAId,
        roomTypeId: roomTypeAId,
        roomId: room101Id,
        checkInDate: new Date(todayStr),
        checkOutDate: new Date(addCalendarDays(todayStr, 3)),
        adults: 2,
        children: 0,
        status: 'CONFIRMED',
        source: 'WEBSITE',
        totalAmount: 7500,
        createdBy: recAId,
      },
    });
    await prisma.reservationGuest.create({
      data: { reservationId: arr1.id, guestId: g1.id, isPrimary: true },
    });
    const arrFolio = await prisma.folio.create({
      data: { reservationId: arr1.id, folioNumber: 'FOL-ARR-101', status: 'OPEN' },
    });
    await prisma.payment.create({
      data: {
        reservationId: arr1.id,
        folioId: arrFolio.id,
        amount: 500.25,
        method: 'TELEBIRR',
        referenceNumber: 'TLB-50025',
        status: 'COMPLETED',
        processedBy: recAId,
      },
    });

    // 2. Arrival today (PENDING unassigned, valid unexpired hold)
    const arr2 = await prisma.reservation.create({
      data: {
        confirmationNumber: 'RES-ARR-102',
        hotelId: hotelAId,
        roomTypeId: roomTypeAId,
        roomId: null,
        checkInDate: new Date(todayStr),
        checkOutDate: new Date(addCalendarDays(todayStr, 2)),
        adults: 1,
        children: 0,
        status: 'PENDING',
        holdExpiresAt: new Date(Date.now() + 3600_000),
        source: 'PHONE',
        totalAmount: 5000,
        createdBy: recAId,
      },
    });
    await prisma.reservationGuest.create({
      data: { reservationId: arr2.id, guestId: g2.id, isPrimary: true },
    });

    // 3. Expired PENDING arrival today -> must be ignored!
    const expiredArr = await prisma.reservation.create({
      data: {
        confirmationNumber: 'RES-ARR-EXP',
        hotelId: hotelAId,
        roomTypeId: roomTypeAId,
        roomId: null,
        checkInDate: new Date(todayStr),
        checkOutDate: new Date(tomorrowStr),
        adults: 1,
        children: 0,
        status: 'PENDING',
        holdExpiresAt: new Date(Date.now() - 60_000),
        source: 'WEBSITE',
        totalAmount: 2500,
        createdBy: recAId,
      },
    });
    await prisma.reservationGuest.create({
      data: { reservationId: expiredArr.id, guestId: g2.id, isPrimary: true },
    });

    // 4. Tomorrow's arrival (only returned when ?date=tomorrowStr)
    const tomorrowArr = await prisma.reservation.create({
      data: {
        confirmationNumber: 'RES-ARR-TMR',
        hotelId: hotelAId,
        roomTypeId: roomTypeAId,
        roomId: room201Id,
        checkInDate: new Date(tomorrowStr),
        checkOutDate: new Date(addCalendarDays(tomorrowStr, 2)),
        adults: 1,
        children: 0,
        status: 'CONFIRMED',
        source: 'AGENT',
        totalAmount: 5000,
        createdBy: recAId,
      },
    });
    await prisma.reservationGuest.create({
      data: { reservationId: tomorrowArr.id, guestId: g3.id, isPrimary: true },
    });

    // 5. Departure today (CHECKED_IN in Room 102) with TWO OPEN folios + 1 CLOSED folio
    const depToday = await prisma.reservation.create({
      data: {
        confirmationNumber: 'RES-DEP-102',
        hotelId: hotelAId,
        roomTypeId: roomTypeAId,
        roomId: room102Id,
        checkInDate: new Date(twoDaysAgoStr),
        checkOutDate: new Date(todayStr),
        actualCheckIn: new Date(Date.now() - 2 * 86400_000),
        adults: 1,
        children: 0,
        status: 'CHECKED_IN',
        source: 'WALK_IN',
        totalAmount: 5000,
        createdBy: recAId,
      },
    });
    await prisma.reservationGuest.create({
      data: { reservationId: depToday.id, guestId: g2.id, isPrimary: true },
    });
    const f1 = await prisma.folio.create({
      data: { reservationId: depToday.id, folioNumber: 'FOL-DEP-102-A', status: 'OPEN' },
    });
    await prisma.folioCharge.create({
      data: {
        folioId: f1.id,
        chargeType: 'ROOM_RATE',
        description: 'Room stay',
        quantity: 1,
        unitPrice: 1200.5,
        amount: 1200.5,
        postedBy: recAId,
      },
    });
    await prisma.payment.create({
      data: {
        reservationId: depToday.id,
        folioId: f1.id,
        amount: 1200.5,
        method: 'CASH',
        status: 'COMPLETED',
        processedBy: recAId,
      },
    });

    // Second OPEN folio with exact Decimal arithmetic (345.75 + 54.25 - 100.10 = 299.90)
    const f2 = await prisma.folio.create({
      data: { reservationId: depToday.id, folioNumber: 'FOL-DEP-102-B', status: 'OPEN' },
    });
    await prisma.folioCharge.createMany({
      data: [
        {
          folioId: f2.id,
          chargeType: 'MINIBAR',
          description: 'Minibar snacks',
          quantity: 1,
          unitPrice: 345.75,
          amount: 345.75,
          postedBy: recAId,
        },
        {
          folioId: f2.id,
          chargeType: 'LAUNDRY',
          description: 'Express pressing',
          quantity: 1,
          unitPrice: 54.25,
          amount: 54.25,
          postedBy: recAId,
        },
      ],
    });
    await prisma.payment.create({
      data: {
        reservationId: depToday.id,
        folioId: f2.id,
        amount: 100.1,
        method: 'CBE_BIRR',
        referenceNumber: 'CBE-10010',
        status: 'COMPLETED',
        processedBy: recAId,
      },
    });

    // Closed folio must NOT count toward open folio balance
    const fClosed = await prisma.folio.create({
      data: { reservationId: depToday.id, folioNumber: 'FOL-DEP-102-C', status: 'CLOSED' },
    });
    await prisma.folioCharge.create({
      data: {
        folioId: fClosed.id,
        chargeType: 'MISC',
        description: 'Settled closed folio',
        quantity: 1,
        unitPrice: 999,
        amount: 999,
        postedBy: recAId,
      },
    });

    // 6. In-house stay arriving 3 days ago, departing tomorrow (Room 103, no open maintenance)
    const inHouseStay = await prisma.reservation.create({
      data: {
        confirmationNumber: 'RES-INH-103',
        hotelId: hotelAId,
        roomTypeId: roomTypeAId,
        roomId: room103Id,
        checkInDate: new Date(threeDaysAgoStr),
        checkOutDate: new Date(tomorrowStr),
        actualCheckIn: new Date(Date.now() - 3 * 86400_000),
        adults: 2,
        children: 0,
        status: 'CHECKED_IN',
        source: 'PHONE',
        totalAmount: 10000,
        createdBy: recAId,
      },
    });
    await prisma.reservationGuest.create({
      data: { reservationId: inHouseStay.id, guestId: g3.id, isPrimary: true },
    });

    // Maintenance: Room 102 has OPEN report; Room 103 has only RESOLVED report
    await prisma.maintenanceReport.createMany({
      data: [
        {
          roomId: room102Id,
          reportedBy: recAId,
          issueType: 'PLUMBING',
          description: 'Dripping faucet',
          status: 'IN_PROGRESS',
        },
        {
          roomId: room103Id,
          reportedBy: recAId,
          issueType: 'LIGHTING',
          description: 'Bulb replaced already',
          status: 'RESOLVED',
          resolvedBy: recAId,
          resolvedAt: new Date(),
        },
      ],
    });

    // Housekeeping task on dirty room 201 (PENDING)
    await prisma.housekeepingTask.create({
      data: {
        roomId: room201Id,
        taskType: 'CHECKOUT_CLEAN',
        status: 'PENDING',
        priority: 'HIGH',
        scheduledDate: new Date(todayStr),
      },
    });

    // Night audits: T-3 COMPLETED, T-2 FAILED -> oldest unaudited night is T-2
    await prisma.nightAuditLog.create({
      data: {
        hotelId: hotelAId,
        auditDate: new Date(threeDaysAgoStr),
        status: 'COMPLETED',
        runBy: recAId,
        completedAt: new Date(),
      },
    });
    const failedAudit = await prisma.nightAuditLog.create({
      data: {
        hotelId: hotelAId,
        auditDate: new Date(twoDaysAgoStr),
        status: 'FAILED',
        runBy: recAId,
      },
    });
    auditLogT2Id = failedAudit.id;

    // Hotel B separate data for two-hotel isolation
    const roomB = await createRoom({
      hotelId: hotelBId,
      roomNumber: 'B-901',
      status: 'AVAILABLE',
    });
    const guestB = await createGuest({
      firstName: 'HotelB',
      lastName: 'Visitor',
      phone: '+251922000901',
    });
    const resB = await prisma.reservation.create({
      data: {
        confirmationNumber: 'RES-HB-901',
        hotelId: hotelBId,
        roomTypeId: roomB.roomTypeId,
        roomId: roomB.id,
        checkInDate: new Date(todayStr),
        checkOutDate: new Date(tomorrowStr),
        adults: 1,
        children: 0,
        status: 'CONFIRMED',
        source: 'WALK_IN',
        totalAmount: 3000,
        createdBy: recAId,
      },
    });
    await prisma.reservationGuest.create({
      data: { reservationId: resB.id, guestId: guestB.id, isPrimary: true },
    });
  });

  afterAll(async () => {
    await resetTestData();
  });

  it('enforces FRONT_DESK_READ permission on all 5 read endpoints', async () => {
    for (const endpoint of [
      '/api/front-desk/arrivals',
      '/api/front-desk/departures',
      '/api/front-desk/in-house',
      '/api/front-desk/room-rack',
      '/api/front-desk/summary',
    ]) {
      const denied = await request(app)
        .get(endpoint)
        .set('Authorization', `Bearer ${hkAToken}`);
      expect(denied.status).toBe(403);

      const allowed = await request(app)
        .get(endpoint)
        .set('Authorization', `Bearer ${recAToken}`);
      expect(allowed.status).toBe(200);
    }
  });

  it('GET /arrivals defaults to hotel-local today, filters expired holds, returns guest/room/nights/deposit/balance, and paginates', async () => {
    const res = await request(app)
      .get('/api/front-desk/arrivals')
      .set('Authorization', `Bearer ${recAToken}`);

    expect(res.status).toBe(200);
    expect(res.body.pagination).toEqual({
      page: 1,
      limit: 20,
      total: 2,
      totalPages: 1,
    });

    const items: any[] = res.body.data;
    expect(items).toHaveLength(2);
    expect(items.some((i) => i.confirmationNumber === 'RES-ARR-EXP')).toBe(false);
    expect(items.some((i) => i.confirmationNumber === 'RES-HB-901')).toBe(false);

    const arr101 = items.find((i) => i.confirmationNumber === 'RES-ARR-101');
    expect(arr101).toMatchObject({
      guestName: 'Tirunesh Dibaba',
      guestPhone: '+251911000101',
      nights: 3,
      depositPaid: 500.25,
      balance: -500.25,
      room: {
        id: room101Id,
        roomNumber: '101',
        status: 'AVAILABLE',
        effectiveStatus: 'RESERVED',
      },
    });

    const arr102 = items.find((i) => i.confirmationNumber === 'RES-ARR-102');
    expect(arr102.room).toBeNull();
    expect(arr102.roomType.name).toBe('Executive King');
    expect(arr102.nights).toBe(2);

    // Pagination page=1, limit=1
    const paged = await request(app)
      .get('/api/front-desk/arrivals')
      .query({ page: 1, limit: 1 })
      .set('Authorization', `Bearer ${recAToken}`);
    expect(paged.status).toBe(200);
    expect(paged.body.data).toHaveLength(1);
    expect(paged.body.pagination).toEqual({ page: 1, limit: 1, total: 2, totalPages: 2 });

    // Query explicit ?date=tomorrowStr
    const tmrRes = await request(app)
      .get('/api/front-desk/arrivals')
      .query({ date: tomorrowStr })
      .set('Authorization', `Bearer ${recAToken}`);
    expect(tmrRes.status).toBe(200);
    expect(tmrRes.body.data).toHaveLength(1);
    expect(tmrRes.body.data[0].confirmationNumber).toBe('RES-ARR-TMR');
  });

  it('GET /departures computes exact Decimal balance across ALL open folios (including second open folio) and excludes closed folios', async () => {
    const res = await request(app)
      .get('/api/front-desk/departures')
      .set('Authorization', `Bearer ${recAToken}`);

    expect(res.status).toBe(200);
    expect(res.body.pagination.total).toBe(1);
    const dep = res.body.data[0];
    expect(dep.confirmationNumber).toBe('RES-DEP-102');
    expect(dep.room.roomNumber).toBe('102');
    expect(dep.openFoliosCount).toBe(2);
    expect(dep.balance).toBe(299.9);
  });

  it('GET /in-house lists checked-in guests with departure date, multi-folio balance, open-maintenance flag, and pagination', async () => {
    const res = await request(app)
      .get('/api/front-desk/in-house')
      .set('Authorization', `Bearer ${recAToken}`);

    expect(res.status).toBe(200);
    expect(res.body.pagination.total).toBe(2);

    const stay102 = res.body.data.find((i: any) => i.confirmationNumber === 'RES-DEP-102');
    const stay103 = res.body.data.find((i: any) => i.confirmationNumber === 'RES-INH-103');

    expect(stay102).toMatchObject({
      departureDate: todayStr,
      balance: 299.9,
      hasOpenMaintenance: true,
      guestName: 'Kenenisa Bekele',
    });
    expect(stay103).toMatchObject({
      departureDate: tomorrowStr,
      balance: 0,
      hasOpenMaintenance: false,
      guestName: 'Haile Gebrselassie',
    });

    // Paginate limit=1
    const paged = await request(app)
      .get('/api/front-desk/in-house')
      .query({ page: 2, limit: 1 })
      .set('Authorization', `Bearer ${recAToken}`);
    expect(paged.status).toBe(200);
    expect(paged.body.data).toHaveLength(1);
    expect(paged.body.pagination).toEqual({ page: 2, limit: 1, total: 2, totalPages: 2 });
  });

  it('GET /room-rack groups rooms by floor with effectiveStatus, currentGuest/departureDate, nextArrival, open maintenance & housekeeping task status', async () => {
    const res = await request(app)
      .get('/api/front-desk/room-rack')
      .set('Authorization', `Bearer ${recAToken}`);

    expect(res.status).toBe(200);
    const floors: any[] = res.body.data;
    expect(floors).toHaveLength(2);
    expect(floors[0].floorNumber).toBe(1);
    expect(floors[1].floorNumber).toBe(2);

    const floor1Rooms = floors[0].rooms;
    const floor2Rooms = floors[1].rooms;

    const r101 = floor1Rooms.find((r: any) => r.id === room101Id);
    expect(r101).toMatchObject({
      status: 'AVAILABLE',
      effectiveStatus: 'RESERVED',
      currentGuest: null,
      departureDate: null,
      hasOpenMaintenance: false,
      openHousekeepingTaskStatus: null,
      nextArrival: {
        confirmationNumber: 'RES-ARR-101',
        arrivalDate: todayStr,
        guestName: 'Tirunesh Dibaba',
      },
    });

    const r102 = floor1Rooms.find((r: any) => r.id === room102Id);
    expect(r102).toMatchObject({
      status: 'OCCUPIED',
      effectiveStatus: 'OCCUPIED',
      departureDate: todayStr,
      hasOpenMaintenance: true,
      currentGuest: {
        fullName: 'Kenenisa Bekele',
        phone: '+251911000102',
      },
    });

    const r201 = floor2Rooms.find((r: any) => r.id === room201Id);
    expect(r201).toMatchObject({
      status: 'DIRTY',
      effectiveStatus: 'DIRTY',
      openHousekeepingTaskStatus: 'PENDING',
      nextArrival: {
        confirmationNumber: 'RES-ARR-TMR',
        arrivalDate: tomorrowStr,
      },
    });
  });

  it('GET /summary returns counts and oldest unaudited night, and updates when night audits complete', async () => {
    const res1 = await request(app)
      .get('/api/front-desk/summary')
      .set('Authorization', `Bearer ${recAToken}`);

    expect(res1.status).toBe(200);
    expect(res1.body.data).toMatchObject({
      date: todayStr,
      arrivals: 2,
      departures: 1,
      inHouse: 2,
      roomsToClean: 1,
      oldestUnauditedNightDate: twoDaysAgoStr,
      roomsByEffectiveStatus: {
        AVAILABLE: 0,
        RESERVED: 1,
        OCCUPIED: 2,
        CLEANING: 0,
        DIRTY: 1,
        MAINTENANCE: 0,
        OUT_OF_SERVICE: 0,
      },
    });

    // Complete T-2 and T-1 audits -> oldestUnauditedNightDate becomes null
    await prisma.nightAuditLog.update({
      where: { id: auditLogT2Id },
      data: { status: 'COMPLETED', completedAt: new Date() },
    });
    await prisma.nightAuditLog.create({
      data: {
        hotelId: hotelAId,
        auditDate: new Date(addCalendarDays(todayStr, -1)),
        status: 'COMPLETED',
        runBy: recAId,
        completedAt: new Date(),
      },
    });

    const res2 = await request(app)
      .get('/api/front-desk/summary')
      .set('Authorization', `Bearer ${recAToken}`);
    expect(res2.status).toBe(200);
    expect(res2.body.data.oldestUnauditedNightDate).toBeNull();
  });

  it('isolates all front-desk read endpoints strictly per hotel', async () => {
    const [arrB, depB, inhB, rackB, sumB] = await Promise.all([
      request(app).get('/api/front-desk/arrivals').set('Authorization', `Bearer ${recBToken}`),
      request(app).get('/api/front-desk/departures').set('Authorization', `Bearer ${recBToken}`),
      request(app).get('/api/front-desk/in-house').set('Authorization', `Bearer ${recBToken}`),
      request(app).get('/api/front-desk/room-rack').set('Authorization', `Bearer ${recBToken}`),
      request(app).get('/api/front-desk/summary').set('Authorization', `Bearer ${recBToken}`),
    ]);

    expect(arrB.body.data.map((i: any) => i.confirmationNumber)).toEqual(['RES-HB-901']);
    expect(depB.body.data).toHaveLength(0);
    expect(inhB.body.data).toHaveLength(0);
    const roomsB = rackB.body.data.flatMap((f: any) => f.rooms);
    expect(roomsB).toHaveLength(1);
    expect(roomsB[0].roomNumber).toBe('B-901');
    expect(sumB.body.data).toMatchObject({
      arrivals: 1,
      departures: 0,
      inHouse: 0,
      roomsToClean: 0,
      oldestUnauditedNightDate: null,
    });
  });

  it('responds in under 200 ms on a seeded hotel of 100 rooms', async () => {
    const perfHotel = await prisma.hotel.create({
      data: {
        name: 'Addis Convention 100-Room Hotel',
        address: 'Bole Airport Rd',
        city: 'Addis Ababa',
        country: 'Ethiopia',
        phone: '+251115550100',
        email: 'perf@grandhotel.et',
        timezone: 'Africa/Addis_Ababa',
      },
    });

    const perfUser = await createUser(ROLES.RECEPTIONIST, { hotelId: perfHotel.id });
    const perfToken = await loginAs(ROLES.RECEPTIONIST, {
      email: perfUser.email,
      password: perfUser.plainPassword,
    });

    const perfRt = await prisma.roomType.create({
      data: {
        hotelId: perfHotel.id,
        name: 'Standard Perf',
        description: 'Standard room',
        baseRate: 2000,
        maxOccupancy: 2,
      },
    });

    const floors = await Promise.all(
      [1, 2, 3, 4, 5].map((num) =>
        prisma.floor.create({
          data: { hotelId: perfHotel.id, floorNumber: num, name: `Floor ${num}` },
        })
      )
    );

    const roomsData: Array<{
      hotelId: string;
      roomTypeId: string;
      floorId: string;
      roomNumber: string;
      status: any;
    }> = [];

    for (let fIdx = 0; fIdx < 5; fIdx++) {
      for (let rIdx = 1; rIdx <= 20; rIdx++) {
        const idx = fIdx * 20 + rIdx;
        const status =
          idx <= 25 ? 'OCCUPIED' : idx <= 35 ? 'DIRTY' : idx <= 40 ? 'CLEANING' : 'AVAILABLE';
        roomsData.push({
          hotelId: perfHotel.id,
          roomTypeId: perfRt.id,
          floorId: floors[fIdx].id,
          roomNumber: `${fIdx + 1}${String(rIdx).padStart(2, '0')}`,
          status,
        });
      }
    }

    await prisma.room.createMany({ data: roomsData });
    const createdRooms = await prisma.room.findMany({
      where: { hotelId: perfHotel.id },
      orderBy: { roomNumber: 'asc' },
    });
    expect(createdRooms).toHaveLength(100);

    const perfGuest = await createGuest({
      firstName: 'Perf',
      lastName: 'Guest',
      phone: '+251911999100',
    });

    // Seed 25 active stays, 15 today arrivals, 10 maintenance reports, 15 housekeeping tasks
    for (let i = 0; i < 25; i++) {
      const r = await prisma.reservation.create({
        data: {
          confirmationNumber: `PERF-IN-${i}`,
          hotelId: perfHotel.id,
          roomTypeId: perfRt.id,
          roomId: createdRooms[i].id,
          checkInDate: new Date(twoDaysAgoStr),
          checkOutDate: new Date(i < 10 ? todayStr : tomorrowStr),
          actualCheckIn: new Date(),
          adults: 1,
          children: 0,
          status: 'CHECKED_IN',
          source: 'WALK_IN',
          totalAmount: 4000,
          createdBy: perfUser.id,
        },
      });
      await prisma.reservationGuest.create({
        data: { reservationId: r.id, guestId: perfGuest.id, isPrimary: true },
      });
      const f = await prisma.folio.create({
        data: { reservationId: r.id, folioNumber: `FOL-PERF-${i}`, status: 'OPEN' },
      });
      await prisma.folioCharge.create({
        data: {
          folioId: f.id,
          chargeType: 'ROOM_RATE',
          description: 'Night stay',
          quantity: 1,
          unitPrice: 2000,
          amount: 2000,
          postedBy: perfUser.id,
        },
      });
    }

    for (let i = 40; i < 55; i++) {
      const r = await prisma.reservation.create({
        data: {
          confirmationNumber: `PERF-ARR-${i}`,
          hotelId: perfHotel.id,
          roomTypeId: perfRt.id,
          roomId: createdRooms[i].id,
          checkInDate: new Date(todayStr),
          checkOutDate: new Date(tomorrowStr),
          adults: 1,
          children: 0,
          status: 'CONFIRMED',
          source: 'WEBSITE',
          totalAmount: 2000,
          createdBy: perfUser.id,
        },
      });
      await prisma.reservationGuest.create({
        data: { reservationId: r.id, guestId: perfGuest.id, isPrimary: true },
      });
    }

    await prisma.maintenanceReport.createMany({
      data: createdRooms.slice(0, 10).map((room) => ({
        roomId: room.id,
        reportedBy: perfUser.id,
        issueType: 'AC',
        description: 'Perf check',
        status: 'REPORTED',
      })),
    });

    await prisma.housekeepingTask.createMany({
      data: createdRooms.slice(25, 40).map((room) => ({
        roomId: room.id,
        taskType: 'CHECKOUT_CLEAN',
        status: 'PENDING',
        priority: 'NORMAL',
        scheduledDate: new Date(todayStr),
      })),
    });

    // Warm up query path once, then measure every read endpoint strictly < 200ms
    await request(app).get('/api/front-desk/room-rack').set('Authorization', `Bearer ${perfToken}`);

    const endpoints = [
      '/api/front-desk/room-rack',
      '/api/front-desk/summary',
      '/api/front-desk/arrivals',
      '/api/front-desk/departures',
      '/api/front-desk/in-house',
    ];

    for (const ep of endpoints) {
      const start = performance.now();
      const resp = await request(app)
        .get(ep)
        .set('Authorization', `Bearer ${perfToken}`);
      const elapsedMs = performance.now() - start;

      expect(resp.status).toBe(200);
      expect(elapsedMs).toBeLessThan(200);
      if (ep === '/api/front-desk/room-rack') {
        const allRackRooms = resp.body.data.flatMap((fl: any) => fl.rooms);
        expect(allRackRooms).toHaveLength(100);
      }
    }
  });
});
