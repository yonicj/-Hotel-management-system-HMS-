import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { ROLES } from '@ehms/config';
import { createApp } from '../../src/app';
import { prisma } from '../../src/config/database';
import {
  assertSafeTestDatabase,
  resetTestData,
  seedTestBaseline,
  createUser,
  createRoom,
  createGuest,
  createReservation,
  loginAs,
} from '../helpers';

describe('Test Infrastructure & Safety Guards', () => {
  const app = createApp();

  beforeAll(async () => {
    await resetTestData();
    await seedTestBaseline();
  });

  afterAll(async () => {
    await resetTestData();
  });

  it('assertSafeTestDatabase refuses non-test/non-e2e databases', () => {
    expect(() => assertSafeTestDatabase('hms_db')).toThrow(/REFUSED/);
    expect(() => assertSafeTestDatabase('postgres')).toThrow(/REFUSED/);
    expect(() => assertSafeTestDatabase('hms_test')).not.toThrow();
    expect(() => assertSafeTestDatabase('hms_e2e')).not.toThrow();
  });

  it('resetTestData refuses to run when DATABASE_URL points to a non-test database', async () => {
    const originalUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = 'postgresql://hms_admin:hms_secure_pass@localhost:5432/hms_db';
    try {
      await expect(resetTestData(prisma)).rejects.toThrow(/REFUSED/);
    } finally {
      process.env.DATABASE_URL = originalUrl;
    }
  });

  it('createApp() handles HTTP requests via Supertest without listening on a port', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('seedTestBaseline + factories + loginAs work cleanly and resetTestData truncates all tables including trigger-protected rows', async () => {
    const user = await createUser(ROLES.RECEPTIONIST);
    const room = await createRoom({ status: 'AVAILABLE' });
    const guest = await createGuest({ email: null });
    const reservation = await createReservation({
      roomId: room.id,
      roomTypeId: room.roomTypeId,
      guestId: guest.id,
      createdBy: user.id,
    });
    const token = await loginAs(ROLES.RECEPTIONIST, {
      email: user.email,
      password: user.plainPassword,
    });

    expect(token).toBeTruthy();
    expect(reservation.folios.length).toBe(1);

    // Insert trigger-protected financial and audit rows
    await prisma.folioCharge.create({
      data: {
        folioId: reservation.folios[0].id,
        chargeType: 'ROOM_RATE',
        description: 'Truncate test charge',
        amount: 200,
        quantity: 1,
        unitPrice: 200,
        postedBy: user.id,
      },
    });
    await prisma.auditLog.create({
      data: {
        userId: user.id,
        action: 'INFRA_TEST',
        entityType: 'Reservation',
        entityId: reservation.id,
      },
    });

    // TRUNCATE ... RESTART IDENTITY CASCADE clears even trigger-protected tables
    await resetTestData();

    const [hotels, users, rooms, guests, reservations, charges, audits] = await Promise.all([
      prisma.hotel.count(),
      prisma.user.count(),
      prisma.room.count(),
      prisma.guest.count(),
      prisma.reservation.count(),
      prisma.folioCharge.count(),
      prisma.auditLog.count(),
    ]);

    expect(hotels).toBe(0);
    expect(users).toBe(0);
    expect(rooms).toBe(0);
    expect(guests).toBe(0);
    expect(reservations).toBe(0);
    expect(charges).toBe(0);
    expect(audits).toBe(0);

    // Re-seed baseline for clean post-state
    await seedTestBaseline();
  });
});
