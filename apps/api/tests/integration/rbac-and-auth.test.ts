import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { prisma } from '../../src/config/database';
import { redis } from '../../src/config/redis';
import { ROLES, Role } from '@ehms/config';
import { ErrorCode } from '@ehms/types';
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

describe('Phase 2 Integration Test Matrix: Authentication, Token Revocation & 6x11 RBAC', () => {
  const TEST_PASSWORD = 'TestPassword123!';
  let hotelId: string;
  let testFolioId: string;
  const tokens: Record<string, string> = {};
  const userRecords: Record<string, any> = {};

  const SRS_ROLES: Role[] = [
    ROLES.SUPER_ADMIN,
    ROLES.HOTEL_MANAGER,
    ROLES.RECEPTIONIST,
    ROLES.HOUSEKEEPER,
    ROLES.ACCOUNTANT,
    ROLES.GENERAL_STAFF,
  ];

  beforeAll(async () => {
    await resetTestData();
    const { hotel } = await seedTestBaseline();
    hotelId = hotel.id;

    const room = await createRoom({ hotelId, roomNumber: 'T-101', status: 'AVAILABLE' });
    await prisma.ratePlan.create({
      data: {
        hotelId,
        roomTypeId: room.roomTypeId,
        name: 'Standard Rate',
        rate: 100,
        startDate: new Date('2026-01-01'),
        endDate: new Date('2028-12-31'),
      },
    });
    const guest = await createGuest({
      firstName: 'John',
      lastName: 'Tester',
      email: 'johntester@example.com',
      phone: '+251912345678',
    });

    for (const roleName of SRS_ROLES) {
      const emailSlug = roleName.toLowerCase().replace(/[^a-z0-9]/g, '');
      const email = `test-${emailSlug}@hms-matrix.com`;
      const user = await createUser(roleName, {
        hotelId,
        email,
        password: TEST_PASSWORD,
        firstName: 'Test',
        lastName: roleName,
      });
      userRecords[roleName] = user;
      tokens[roleName] = await loginAs(roleName, { email, password: TEST_PASSWORD });
    }

    const rbacReservation = await createReservation({
      hotelId,
      roomTypeId: room.roomTypeId,
      roomId: room.id,
      guestId: guest.id,
      createdBy: userRecords[ROLES.RECEPTIONIST].id,
      checkInDate: '2028-06-01',
      checkOutDate: '2028-06-05',
      status: 'CONFIRMED',
      totalAmount: 400,
    });
    testFolioId = rbacReservation.folios[0].id;
  }, 30000);

  afterAll(async () => {
    await resetTestData();
    await prisma.$disconnect();
    try {
      redis.disconnect();
    } catch {
      // ignore
    }
  });

  // ═════════════════════════════════════════════════════════════════════════════
  // PART 1: Authentication & Token Revocation
  // ═════════════════════════════════════════════════════════════════════════════
  describe('Part 1: Authentication, Token Refresh & Token Revocation', () => {
    it('POST /api/auth/login returns accessToken in JSON body, refreshToken in httpOnly cookie, and writes LOGIN_SUCCESS to AuditLog', async () => {
      const email = userRecords[ROLES.RECEPTIONIST].email;
      const res = await request(app)
        .post('/api/auth/login')
        .send({ email, password: TEST_PASSWORD });

      expect(res.status).toBe(200);
      expect(res.body.data).toBeDefined();
      expect(res.body.data.accessToken).toBeDefined();
      expect(res.body.data.refreshToken).toBeUndefined();
      const setCookie = res.headers['set-cookie'] as unknown as string[] | undefined;
      expect(setCookie?.some((c) => c.startsWith('refreshToken=') && c.includes('HttpOnly'))).toBe(
        true
      );
      expect(res.body.data.user.email).toBe(email);
      expect(res.body.data.user.role).toBe(ROLES.RECEPTIONIST);

      // Verify AuditLog row was written
      const auditEntry = await prisma.auditLog.findFirst({
        where: {
          userId: userRecords[ROLES.RECEPTIONIST].id,
          action: 'LOGIN_SUCCESS',
        },
        orderBy: { createdAt: 'desc' },
      });

      expect(auditEntry).not.toBeNull();
      expect(auditEntry?.action).toBe('LOGIN_SUCCESS');
      expect(auditEntry?.entityType).toBe('User');
    });

    it('POST /api/auth/refresh issues a new valid access token and rotates refresh cookie', async () => {
      const email = userRecords[ROLES.ACCOUNTANT].email;
      const agent = request.agent(app);
      const loginRes = await agent
        .post('/api/auth/login')
        .send({ email, password: TEST_PASSWORD });

      const firstCookie = (loginRes.headers['set-cookie'] as unknown as string[]).find((c) =>
        c.startsWith('refreshToken=')
      );

      const refreshRes = await agent
        .post('/api/auth/refresh')
        .set('X-Requested-With', 'XMLHttpRequest')
        .send({});

      expect(refreshRes.status).toBe(200);
      expect(refreshRes.body.data.accessToken).toBeDefined();
      const rotatedCookie = (refreshRes.headers['set-cookie'] as unknown as string[]).find((c) =>
        c.startsWith('refreshToken=')
      );
      expect(rotatedCookie).toBeDefined();
      expect(rotatedCookie).not.toBe(firstCookie);

      // Verify the new access token can make authenticated requests
      const testReq = await request(app)
        .get('/api/billing/' + testFolioId)
        .set('Authorization', `Bearer ${refreshRes.body.data.accessToken}`);

      expect(testReq.status).toBe(200);
    });

    it('POST /api/auth/logout revokes access & refresh tokens; subsequent calls fail with 401 UNAUTHORIZED', async () => {
      const email = userRecords[ROLES.HOUSEKEEPER].email;
      const loginRes = await request(app)
        .post('/api/auth/login')
        .send({ email, password: TEST_PASSWORD });

      const activeAccessToken = loginRes.body.data.accessToken;
      const cookieHeader = (loginRes.headers['set-cookie'] as unknown as string[]).find((c) =>
        c.startsWith('refreshToken=')
      )!;

      // Prove the token works prior to logout
      const beforeLogout = await request(app)
        .get('/api/housekeeping/board')
        .set('Authorization', `Bearer ${activeAccessToken}`);
      expect(beforeLogout.status).toBe(200);

      // Logout (requires X-Requested-With)
      const logoutRes = await request(app)
        .post('/api/auth/logout')
        .set('Authorization', `Bearer ${activeAccessToken}`)
        .set('X-Requested-With', 'XMLHttpRequest')
        .set('Cookie', cookieHeader)
        .send({});

      expect(logoutRes.status).toBe(200);

      // Subsequent request with the revoked access token must be rejected with 401 UNAUTHORIZED
      const afterLogout = await request(app)
        .get('/api/housekeeping/board')
        .set('Authorization', `Bearer ${activeAccessToken}`);

      expect(afterLogout.status).toBe(401);
      expect(afterLogout.body.error).toBeDefined();
      expect(afterLogout.body.error.code).toBe(ErrorCode.UNAUTHORIZED);

      // Subsequent refresh with the revoked refresh cookie must be rejected with 401 UNAUTHORIZED
      const refreshAfterLogout = await request(app)
        .post('/api/auth/refresh')
        .set('X-Requested-With', 'XMLHttpRequest')
        .set('Cookie', cookieHeader)
        .send({});

      expect(refreshAfterLogout.status).toBe(401);
      expect(refreshAfterLogout.body.error).toBeDefined();
      expect(refreshAfterLogout.body.error.code).toBe(ErrorCode.UNAUTHORIZED);
    });
  });

  // ═════════════════════════════════════════════════════════════════════════════
  // PART 2: 6 Roles x 11 Route Groups RBAC Matrix
  // ═════════════════════════════════════════════════════════════════════════════
  describe('Part 2: 6x11 RBAC Role-by-Route Matrix', () => {
    interface RouteCheck {
      group: string;
      endpoint: () => string;
      expected: Record<Role, 200 | 403>;
    }

    const routeChecks: RouteCheck[] = [
      {
        group: 'users',
        endpoint: () => '/api/users',
        expected: {
          [ROLES.SUPER_ADMIN]: 200,
          [ROLES.HOTEL_MANAGER]: 200,
          [ROLES.RECEPTIONIST]: 403,
          [ROLES.HOUSEKEEPER]: 403,
          [ROLES.ACCOUNTANT]: 403,
          [ROLES.GENERAL_STAFF]: 403,
        },
      },
      {
        group: 'rooms',
        endpoint: () => '/api/rooms',
        expected: {
          [ROLES.SUPER_ADMIN]: 200,
          [ROLES.HOTEL_MANAGER]: 200,
          [ROLES.RECEPTIONIST]: 200,
          [ROLES.HOUSEKEEPER]: 200,
          [ROLES.ACCOUNTANT]: 403,
          [ROLES.GENERAL_STAFF]: 200,
        },
      },
      {
        group: 'room-types',
        endpoint: () => '/api/room-types',
        expected: {
          [ROLES.SUPER_ADMIN]: 200,
          [ROLES.HOTEL_MANAGER]: 200,
          [ROLES.RECEPTIONIST]: 200,
          [ROLES.HOUSEKEEPER]: 403,
          [ROLES.ACCOUNTANT]: 403,
          [ROLES.GENERAL_STAFF]: 200,
        },
      },
      {
        group: 'rate-plans',
        endpoint: () => '/api/rate-plans',
        expected: {
          [ROLES.SUPER_ADMIN]: 200,
          [ROLES.HOTEL_MANAGER]: 200,
          [ROLES.RECEPTIONIST]: 200,
          [ROLES.HOUSEKEEPER]: 403,
          [ROLES.ACCOUNTANT]: 403,
          [ROLES.GENERAL_STAFF]: 403,
        },
      },
      {
        group: 'guests',
        endpoint: () => '/api/guests',
        expected: {
          [ROLES.SUPER_ADMIN]: 200,
          [ROLES.HOTEL_MANAGER]: 200,
          [ROLES.RECEPTIONIST]: 200,
          [ROLES.HOUSEKEEPER]: 403,
          [ROLES.ACCOUNTANT]: 200,
          [ROLES.GENERAL_STAFF]: 403,
        },
      },
      {
        group: 'reservations',
        endpoint: () => '/api/reservations',
        expected: {
          [ROLES.SUPER_ADMIN]: 200,
          [ROLES.HOTEL_MANAGER]: 200,
          [ROLES.RECEPTIONIST]: 200,
          [ROLES.HOUSEKEEPER]: 403,
          [ROLES.ACCOUNTANT]: 200,
          [ROLES.GENERAL_STAFF]: 403,
        },
      },
      {
        group: 'front-desk',
        endpoint: () => '/api/front-desk/room-rack',
        expected: {
          [ROLES.SUPER_ADMIN]: 200,
          [ROLES.HOTEL_MANAGER]: 200,
          [ROLES.RECEPTIONIST]: 200,
          [ROLES.HOUSEKEEPER]: 403,
          [ROLES.ACCOUNTANT]: 403,
          [ROLES.GENERAL_STAFF]: 403,
        },
      },
      {
        group: 'billing',
        endpoint: () => `/api/billing/${testFolioId}`,
        expected: {
          [ROLES.SUPER_ADMIN]: 200,
          [ROLES.HOTEL_MANAGER]: 200,
          [ROLES.RECEPTIONIST]: 200,
          [ROLES.HOUSEKEEPER]: 403,
          [ROLES.ACCOUNTANT]: 200,
          [ROLES.GENERAL_STAFF]: 200,
        },
      },
      {
        group: 'housekeeping',
        endpoint: () => '/api/housekeeping/board',
        expected: {
          [ROLES.SUPER_ADMIN]: 200,
          [ROLES.HOTEL_MANAGER]: 200,
          [ROLES.RECEPTIONIST]: 403,
          [ROLES.HOUSEKEEPER]: 200,
          [ROLES.ACCOUNTANT]: 403,
          [ROLES.GENERAL_STAFF]: 403,
        },
      },
      {
        group: 'night-audit',
        endpoint: () => '/api/night-audit/status',
        expected: {
          [ROLES.SUPER_ADMIN]: 200,
          [ROLES.HOTEL_MANAGER]: 200,
          [ROLES.RECEPTIONIST]: 403,
          [ROLES.HOUSEKEEPER]: 403,
          [ROLES.ACCOUNTANT]: 200,
          [ROLES.GENERAL_STAFF]: 403,
        },
      },
      {
        group: 'reports',
        endpoint: () => '/api/reports/occupancy',
        expected: {
          [ROLES.SUPER_ADMIN]: 200,
          [ROLES.HOTEL_MANAGER]: 200,
          [ROLES.RECEPTIONIST]: 403,
          [ROLES.HOUSEKEEPER]: 403,
          [ROLES.ACCOUNTANT]: 200,
          [ROLES.GENERAL_STAFF]: 403,
        },
      },
    ];

    const matrixResults: {
      route: string;
      role: string;
      status: number;
      outcome: 'ALLOWED' | 'FORBIDDEN';
      passed: boolean;
    }[] = [];

    for (const check of routeChecks) {
      describe(`Route Group: /api/${check.group}`, () => {
        for (const role of SRS_ROLES) {
          const expectedStatus = check.expected[role];

          it(`${role} -> ${expectedStatus === 200 ? '200 ALLOWED' : '403 FORBIDDEN'}`, async () => {
            const token = tokens[role];
            const url = check.endpoint();

            const res = await request(app)
              .get(url)
              .set('Authorization', `Bearer ${token}`);

            matrixResults.push({
              route: check.group,
              role,
              status: res.status,
              outcome: res.status === 200 ? 'ALLOWED' : 'FORBIDDEN',
              passed: res.status === expectedStatus,
            });

            expect(res.status).toBe(expectedStatus);

            if (expectedStatus === 403) {
              expect(res.body.error).toBeDefined();
              expect(res.body.error.code).toBe(ErrorCode.FORBIDDEN);
            } else {
              expect(res.status).toBe(200);
            }
          });
        }
      });
    }

    it('Prints complete 6x11 RBAC matrix summary table', () => {
      console.log('\n═══════════════════════════════════════════════════════════════════════════════');
      console.log('             PHASE 2: 6x11 ROLE-BY-ROUTE RBAC ACCESS MATRIX');
      console.log('═══════════════════════════════════════════════════════════════════════════════');
      console.log(
        'Route Group'.padEnd(16) +
          SRS_ROLES.map((r) => r.padEnd(16)).join('')
      );
      console.log('─'.repeat(16 + SRS_ROLES.length * 16));

      for (const check of routeChecks) {
        let row = check.group.padEnd(16);
        for (const role of SRS_ROLES) {
          const expected = check.expected[role];
          const label = expected === 200 ? '✅ 200 OK' : '⛔ 403 FORBID';
          row += label.padEnd(16);
        }
        console.log(row);
      }
      console.log('═══════════════════════════════════════════════════════════════════════════════\n');

      expect(matrixResults.every((r) => r.passed)).toBe(true);
    });
  });

  // ═════════════════════════════════════════════════════════════════════════════
  // PART 3: Financial Immutability & billing:reverse Role Enforcement
  // ═════════════════════════════════════════════════════════════════════════════
  describe('Part 3: Financial Immutability & billing:reverse Role Enforcement', () => {
    it('DELETE /api/billing/:folioId/charges/:chargeId route is removed completely (returns 404)', async () => {
      for (const role of SRS_ROLES) {
        const res = await request(app)
          .delete(`/api/billing/${testFolioId}/charges/dummy-charge-id`)
          .set('Authorization', `Bearer ${tokens[role]}`);

        expect(res.status).toBe(404);
      }
    });

    it('Receptionist, Housekeeper, and General Staff are blocked from reversing charges (403 FORBIDDEN)', async () => {
      for (const role of [ROLES.RECEPTIONIST, ROLES.HOUSEKEEPER, ROLES.GENERAL_STAFF]) {
        const res = await request(app)
          .post(`/api/billing/${testFolioId}/charges/dummy-charge-id/reverse`)
          .set('Authorization', `Bearer ${tokens[role]}`)
          .send({ reason: 'Unauthorized reversal attempt' });

        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe(ErrorCode.FORBIDDEN);
        expect(res.body.error.message).toContain('billing:reverse');
      }
    });

    it('Super Admin, Hotel Manager, and Accountant are authorized for billing:reverse', async () => {
      for (const role of [ROLES.SUPER_ADMIN, ROLES.HOTEL_MANAGER, ROLES.ACCOUNTANT]) {
        const res = await request(app)
          .post(`/api/billing/${testFolioId}/charges/00000000-0000-0000-0000-000000000000/reverse`)
          .set('Authorization', `Bearer ${tokens[role]}`)
          .send({ reason: 'RBAC check' });

        expect(res.status).toBe(404);
      }
    });
  });
});
