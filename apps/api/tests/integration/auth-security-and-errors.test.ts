import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { ROLES } from '@ehms/config';
import { ErrorCode } from '@ehms/types';
import { createApp } from '../../src/app';
import { prisma } from '../../src/config/database';
import { redis } from '../../src/config/redis';
import { env } from '../../src/config/env';
import { AUDIT_ACTIONS } from '../../src/shared/utils/audit';
import { hashAuthToken } from '../../src/shared/middleware/authenticate';
import {
  resetTestData,
  seedTestBaseline,
  createUser,
} from '../helpers';

const app = createApp();
const repoRoot = path.resolve(__dirname, '../../../..');

function extractCookieValue(setCookieHeaders: unknown, name: string): string | null {
  const list = Array.isArray(setCookieHeaders) ? setCookieHeaders : [];
  const row = list.find((item) => typeof item === 'string' && item.startsWith(`${name}=`));
  return row ?? null;
}

describe('Auth Security Hardening, Password Rotation, Error Contracts & URL Consistency', () => {
  let hotelId: string;

  beforeAll(async () => {
    await resetTestData();
    const { hotel } = await seedTestBaseline();
    hotelId = hotel.id;
  });

  afterAll(async () => {
    await resetTestData();
  });

  describe('1. Refresh Token Hashing, Reuse Detection, Cookie Security, CORS & CSRF', () => {
    it('stores only hashed refresh tokens, sets httpOnly SameSite=Lax path=/api/auth cookie, revokes family on reuse, and enforces CSRF + CORS', async () => {
      const user = await createUser(ROLES.RECEPTIONIST, {
        hotelId,
        password: 'StrongPassword10!',
      });

      // CORS preflight / header verification
      const allowedCors = await request(app)
        .get('/health')
        .set('Origin', env.CORS_ORIGIN);
      expect(allowedCors.headers['access-control-allow-origin']).toBe(env.CORS_ORIGIN);
      expect(allowedCors.headers['access-control-allow-credentials']).toBe('true');

      const foreignCors = await request(app)
        .get('/health')
        .set('Origin', 'https://attacker.example.com');
      expect(foreignCors.headers['access-control-allow-origin']).toBeUndefined();

      // Login sets cookie & omits refreshToken from JSON
      const loginRes = await request(app)
        .post('/api/auth/login')
        .send({ email: user.email, password: user.plainPassword });
      expect(loginRes.status).toBe(200);
      expect(loginRes.body.data.accessToken).toBeDefined();
      expect(loginRes.body.data.refreshToken).toBeUndefined();

      const cookie1 = extractCookieValue(loginRes.headers['set-cookie'], 'refreshToken');
      expect(cookie1).not.toBeNull();
      expect(cookie1).toContain('HttpOnly');
      expect(cookie1).toContain('Path=/api/auth');
      expect(cookie1).toContain('SameSite=Lax');

      const rawRt1 = cookie1!.split(';')[0].split('=').slice(1).join('=');
      const decoded1 = jwt.verify(rawRt1, env.JWT_REFRESH_SECRET) as { familyId: string };
      const storedFamilyRaw = await redis.get(`auth:rt:family:${decoded1.familyId}`);
      expect(storedFamilyRaw).not.toBeNull();
      expect(storedFamilyRaw).toContain(hashAuthToken(rawRt1));
      expect(storedFamilyRaw).not.toContain(rawRt1);

      // CSRF checks on /refresh and /logout
      const refreshNoHeader = await request(app)
        .post('/api/auth/refresh')
        .set('Cookie', cookie1!)
        .send({});
      expect(refreshNoHeader.status).toBe(403);
      expect(refreshNoHeader.body.error.code).toBe(ErrorCode.FORBIDDEN);

      const refreshForeignOrigin = await request(app)
        .post('/api/auth/refresh')
        .set('X-Requested-With', 'XMLHttpRequest')
        .set('Origin', 'https://attacker.example.com')
        .set('Cookie', cookie1!)
        .send({});
      expect(refreshForeignOrigin.status).toBe(403);

      const logoutNoHeader = await request(app)
        .post('/api/auth/logout')
        .set('Authorization', `Bearer ${loginRes.body.data.accessToken}`)
        .send({});
      expect(logoutNoHeader.status).toBe(403);

      const logoutForeignOrigin = await request(app)
        .post('/api/auth/logout')
        .set('Authorization', `Bearer ${loginRes.body.data.accessToken}`)
        .set('X-Requested-With', 'XMLHttpRequest')
        .set('Origin', 'https://attacker.example.com')
        .send({});
      expect(logoutForeignOrigin.status).toBe(403);

      // Valid refresh rotates cookie1 -> cookie2
      const refreshOk = await request(app)
        .post('/api/auth/refresh')
        .set('X-Requested-With', 'XMLHttpRequest')
        .set('Origin', env.CORS_ORIGIN)
        .set('Cookie', cookie1!)
        .send({});
      expect(refreshOk.status).toBe(200);
      expect(refreshOk.body.data.accessToken).toBeDefined();
      const cookie2 = extractCookieValue(refreshOk.headers['set-cookie'], 'refreshToken');
      expect(cookie2).not.toBeNull();
      expect(cookie2).not.toBe(cookie1);

      // Reuse already-rotated cookie1 -> 401, logs TOKEN_REUSE_DETECTED, and revokes cookie2 too!
      const reuseRes = await request(app)
        .post('/api/auth/refresh')
        .set('X-Requested-With', 'XMLHttpRequest')
        .set('Cookie', cookie1!)
        .send({});
      expect(reuseRes.status).toBe(401);

      const auditReuse = await prisma.auditLog.findFirst({
        where: { userId: user.id, action: AUDIT_ACTIONS.TOKEN_REUSE_DETECTED },
        orderBy: { createdAt: 'desc' },
      });
      expect(auditReuse).not.toBeNull();

      // Newly rotated cookie2 is ALSO revoked as part of family revocation
      const useCookie2AfterBreach = await request(app)
        .post('/api/auth/refresh')
        .set('X-Requested-With', 'XMLHttpRequest')
        .set('Cookie', cookie2!)
        .send({});
      expect(useCookie2AfterBreach.status).toBe(401);
    });
  });

  describe('2. In-Memory Web Token Storage & Fail-Closed Redis 503', () => {
    it('web auth store, layout, and client never read or write tokens to localStorage', () => {
      const storeSrc = fs.readFileSync(path.join(repoRoot, 'apps/web/stores/auth.store.ts'), 'utf8');
      const clientSrc = fs.readFileSync(path.join(repoRoot, 'apps/web/lib/api-client.ts'), 'utf8');
      const layoutSrc = fs.readFileSync(
        path.join(repoRoot, 'apps/web/app/(dashboard)/layout.tsx'),
        'utf8'
      );
      expect(storeSrc).not.toMatch(/\blocalStorage\.(getItem|setItem|removeItem)/);
      expect(clientSrc).not.toMatch(/\blocalStorage\.(getItem|setItem|removeItem)/);
      expect(layoutSrc).not.toMatch(/\blocalStorage\.(getItem|setItem|removeItem)/);
    });

    it('fails closed with 503 SERVICE_UNAVAILABLE when Redis is unreachable during auth', async () => {
      const user = await createUser(ROLES.RECEPTIONIST, {
        hotelId,
        password: 'StrongPassword10!',
      });
      const loginRes = await request(app)
        .post('/api/auth/login')
        .send({ email: user.email, password: user.plainPassword });
      expect(loginRes.status).toBe(200);

      const redisSpy = vi
        .spyOn(redis, 'get')
        .mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:6379'));

      const protectedRes = await request(app)
        .get('/api/rooms')
        .set('Authorization', `Bearer ${loginRes.body.data.accessToken}`);
      redisSpy.mockRestore();

      expect(protectedRes.status).toBe(503);
      expect(protectedRes.body.error.code).toBe(ErrorCode.SERVICE_UNAVAILABLE);
    });
  });

  describe('3. Account Lockout & Identical Generic Failure Messages', () => {
    it('returns identical message for unknown email and wrong password, locks for 15 min after 5 failures, and resets on success', async () => {
      const user = await createUser(ROLES.RECEPTIONIST, {
        hotelId,
        password: 'ValidUserPass10!',
      });

      const unknownRes = await request(app)
        .post('/api/auth/login')
        .send({ email: 'does-not-exist@grandhotel.com', password: 'SomePassword10!' });
      expect(unknownRes.status).toBe(401);

      let lastWrongRes: request.Response | null = null;
      for (let i = 0; i < 5; i++) {
        lastWrongRes = await request(app)
          .post('/api/auth/login')
          .send({ email: user.email, password: 'WrongPassword10!' });
        expect(lastWrongRes.status).toBe(401);
        expect(lastWrongRes.body.error.message).toBe(unknownRes.body.error.message);
      }

      const lockedUser = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(lockedUser.failedLoginCount).toBe(5);
      expect(lockedUser.lockedUntil).not.toBeNull();
      const lockMs = lockedUser.lockedUntil!.getTime() - Date.now();
      expect(lockMs).toBeGreaterThan(14 * 60 * 1000);

      // Even valid password fails while locked
      const blockedValid = await request(app)
        .post('/api/auth/login')
        .send({ email: user.email, password: 'ValidUserPass10!' });
      expect(blockedValid.status).toBe(401);

      // Simulate lockout expiration -> login succeeds and resets failedLoginCount
      await prisma.user.update({
        where: { id: user.id },
        data: { lockedUntil: new Date(Date.now() - 1000) },
      });
      const recovered = await request(app)
        .post('/api/auth/login')
        .send({ email: user.email, password: 'ValidUserPass10!' });
      expect(recovered.status).toBe(200);

      const resetUser = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(resetUser.failedLoginCount).toBe(0);
      expect(resetUser.lockedUntil).toBeNull();
    });
  });

  describe('4. 10-Char Password Minimum, Change Password & mustChangePassword Gate', () => {
    it('enforces >= 10 chars, restricts mustChangePassword routes except me/change-password/logout, and clears gate on change', async () => {
      const user = await createUser(ROLES.RECEPTIONIST, {
        hotelId,
        password: 'TempPassword10!',
      });
      await prisma.user.update({
        where: { id: user.id },
        data: { mustChangePassword: true },
      });

      const loginRes = await request(app)
        .post('/api/auth/login')
        .send({ email: user.email, password: 'TempPassword10!' });
      expect(loginRes.status).toBe(200);
      const token = loginRes.body.data.accessToken;

      // Protected business route is blocked with 403 PASSWORD_CHANGE_REQUIRED
      const blockedRooms = await request(app)
        .get('/api/rooms')
        .set('Authorization', `Bearer ${token}`);
      expect(blockedRooms.status).toBe(403);
      expect(blockedRooms.body.error.code).toBe(ErrorCode.PASSWORD_CHANGE_REQUIRED);

      // Exempt routes (/me and /change-password validation check) remain accessible
      const meRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${token}`);
      expect(meRes.status).toBe(200);
      expect(meRes.body.data.mustChangePassword).toBe(true);

      // Password shorter than 10 characters rejected
      const tooShort = await request(app)
        .post('/api/auth/change-password')
        .set('Authorization', `Bearer ${token}`)
        .send({ currentPassword: 'TempPassword10!', newPassword: 'Short123!' });
      expect(tooShort.status).toBe(400);
      expect(tooShort.body.error.code).toBe(ErrorCode.VALIDATION_ERROR);

      // Valid >= 10 char password change succeeds and unlocks protected routes
      const changeOk = await request(app)
        .post('/api/auth/change-password')
        .set('Authorization', `Bearer ${token}`)
        .send({ currentPassword: 'TempPassword10!', newPassword: 'RotatedLongPassword1!' });
      expect(changeOk.status).toBe(200);
      expect(changeOk.body.data.mustChangePassword).toBe(false);

      const roomsAfter = await request(app)
        .get('/api/rooms')
        .set('Authorization', `Bearer ${token}`);
      expect(roomsAfter.status).toBe(200);

      // Admin createUser enforces minimum 10-character passwords too
      const roles = await prisma.role.findMany();
      const recRole = roles.find((r) => r.name === ROLES.RECEPTIONIST)!;
      const mgr = await createUser(ROLES.HOTEL_MANAGER, { hotelId, password: 'ManagerPass10!' });
      const mgrLogin = await request(app)
        .post('/api/auth/login')
        .send({ email: mgr.email, password: 'ManagerPass10!' });
      const shortUserCreate = await request(app)
        .post('/api/users')
        .set('Authorization', `Bearer ${mgrLogin.body.data.accessToken}`)
        .send({
          firstName: 'Short',
          lastName: 'Pass',
          email: 'short.pass@grandhotel.com',
          password: 'Only9Char',
          roleId: recRole.id,
        });
      expect(shortUserCreate.status).toBe(400);
      expect(shortUserCreate.body.error.code).toBe(ErrorCode.VALIDATION_ERROR);

      // Verify seed.ts configures mustChangePassword = true outside tests
      const seedSrc = fs.readFileSync(
        path.join(repoRoot, 'apps/api/src/database/prisma/seed.ts'),
        'utf8'
      );
      expect(seedSrc).toContain("process.env.NODE_ENV !== 'test'");
      expect(seedSrc).toContain('mustChangePassword');
    });
  });

  describe('5. Ports, URLs, & Config Consistency', () => {
    it('aligns API PORT, NEXT_PUBLIC_API_URL, CORS_ORIGIN, docker-compose, playwright.config, and .env.example', () => {
      expect(env.PORT).toBe(4000);
      expect(env.CORS_ORIGIN).toBe('http://localhost:3000');

      const envExample = fs.readFileSync(path.join(repoRoot, '.env.example'), 'utf8');
      expect(envExample).toContain('PORT=4000');
      expect(envExample).toContain('CORS_ORIGIN=http://localhost:3000');
      expect(envExample).toContain('NEXT_PUBLIC_API_URL=http://localhost:4000/api');

      const compose = fs.readFileSync(path.join(repoRoot, 'docker-compose.yml'), 'utf8');
      expect(compose).toContain('CORS_ORIGIN');
      expect(compose).toContain('NEXT_PUBLIC_API_URL');

      const pwConfig = fs.readFileSync(path.join(repoRoot, 'playwright.config.ts'), 'utf8');
      expect(pwConfig).toContain("PORT: '4000'");
      expect(pwConfig).toContain('CORS_ORIGIN');
      expect(pwConfig).toContain("http://localhost:4000/api");
    });
  });
});
