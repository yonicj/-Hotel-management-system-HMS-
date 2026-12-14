import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { ROLES, PERMISSIONS } from '@ehms/config';
import { todayInHotelTz } from '@ehms/utils';
import { createApp } from '../../src/app';
import { prisma } from '../../src/config/database';
import { redis, setCache, deleteCachePattern } from '../../src/config/redis';
import {
  resetTestData,
  seedTestBaseline,
  createUser,
  createRoom,
  createGuest,
  loginAs,
} from '../helpers';

const app = createApp();

describe('Admin Modules Integration (Hotel, Floors, Roles/Permissions, Users, effectiveStatus)', () => {
  let hotelId: string;
  let adminToken: string;
  let managerToken: string;
  let receptionistToken: string;
  let staffToken: string;
  let roomTypeId: string;

  beforeAll(async () => {
    await resetTestData();
    const { hotel } = await seedTestBaseline();
    hotelId = hotel.id;

    adminToken = await loginAs(ROLES.SUPER_ADMIN);
    managerToken = await loginAs(ROLES.HOTEL_MANAGER);
    receptionistToken = await loginAs(ROLES.RECEPTIONIST);
    staffToken = await loginAs(ROLES.GENERAL_STAFF);

    const room = await createRoom({ hotelId, roomNumber: '101', status: 'AVAILABLE' });
    roomTypeId = room.roomTypeId;
  });

  afterAll(async () => {
    await deleteCachePattern('permissions:role:*').catch(() => {});
    await resetTestData();
  });

  describe('1. Hotels (GET /api/hotel, PATCH /api/hotel)', () => {
    it('restricts GET and PATCH /api/hotel to Hotel Manager and Super Admin only', async () => {
      const recRes = await request(app)
        .get('/api/hotel')
        .set('Authorization', `Bearer ${receptionistToken}`);
      expect(recRes.status).toBe(403);

      const recPatch = await request(app)
        .patch('/api/hotel')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ name: 'Hijacked Hotel' });
      expect(recPatch.status).toBe(403);

      const mgrRes = await request(app)
        .get('/api/hotel')
        .set('Authorization', `Bearer ${managerToken}`);
      expect(mgrRes.status).toBe(200);
      expect(mgrRes.body.data.id).toBe(hotelId);

      const admRes = await request(app)
        .get('/api/hotel')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(admRes.status).toBe(200);
      expect(admRes.body.data.id).toBe(hotelId);
    });

    it('updates hotel configuration fields via PATCH /api/hotel and records AuditLog', async () => {
      const res = await request(app)
        .patch('/api/hotel')
        .set('Authorization', `Bearer ${managerToken}`)
        .send({
          name: 'Skylight Grand Hotel',
          address: 'Bole Road 45',
          phone: '+251911223344',
          email: 'reservations@skylight.et',
          timezone: 'Africa/Addis_Ababa',
          currency: 'ETB',
          taxInclusivePricing: true,
          checkInTime: '15:00',
          checkOutTime: '11:30',
          pendingHoldHours: 48,
        });

      expect(res.status).toBe(200);
      expect(res.body.data.name).toBe('Skylight Grand Hotel');
      expect(res.body.data.taxInclusivePricing).toBe(true);
      expect(res.body.data.checkInTime).toBe('15:00');
      expect(res.body.data.checkOutTime).toBe('11:30');
      expect(res.body.data.pendingHoldHours).toBe(48);

      const audit = await prisma.auditLog.findFirst({
        where: { entityType: 'Hotel', entityId: hotelId, action: 'HOTEL_UPDATED' },
      });
      expect(audit).not.toBeNull();
    });
  });

  describe('2. Floors (/api/floors CRUD & non-empty conflict)', () => {
    let emptyFloorId: string;
    let occupiedFloorId: string;

    it('creates, updates, blocks delete with 409 when floor has rooms, and deletes empty floor', async () => {
      const f1 = await request(app)
        .post('/api/floors')
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ floorNumber: 10, name: 'Tenth Floor' });
      expect(f1.status).toBe(201);
      occupiedFloorId = f1.body.data.id;

      const f2 = await request(app)
        .post('/api/floors')
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ floorNumber: 11, name: 'Eleventh Floor' });
      expect(f2.status).toBe(201);
      emptyFloorId = f2.body.data.id;

      const upd = await request(app)
        .patch(`/api/floors/${emptyFloorId}`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ name: 'Penthouse Floor' });
      expect(upd.status).toBe(200);
      expect(upd.body.data.name).toBe('Penthouse Floor');

      // Attach room to occupiedFloorId using floorId
      const roomRes = await request(app)
        .post('/api/rooms')
        .set('Authorization', `Bearer ${managerToken}`)
        .send({
          roomNumber: '1001',
          roomTypeId,
          floorId: occupiedFloorId,
        });
      expect(roomRes.status).toBe(201);
      expect(roomRes.body.data.floorId).toBe(occupiedFloorId);

      // Floor with rooms -> 409 CONFLICT
      const delOccupied = await request(app)
        .delete(`/api/floors/${occupiedFloorId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(delOccupied.status).toBe(409);

      // Empty floor -> 200
      const delEmpty = await request(app)
        .delete(`/api/floors/${emptyFloorId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(delEmpty.status).toBe(200);

      const auditDelete = await prisma.auditLog.findFirst({
        where: { entityType: 'Floor', entityId: emptyFloorId, action: 'FLOOR_DELETED' },
      });
      expect(auditDelete).not.toBeNull();
    });
  });

  describe('3. Roles & Permissions (/api/roles, /api/permissions, Redis cache invalidation)', () => {
    it('lists roles & permissions, rejects edits to the 5 read-only seeded roles, and clears Redis cache on General Staff edit', async () => {
      const rolesRes = await request(app)
        .get('/api/roles')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(rolesRes.status).toBe(200);
      const roles: any[] = rolesRes.body.data;

      const permsRes = await request(app)
        .get('/api/permissions')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(permsRes.status).toBe(200);
      const perms: any[] = permsRes.body.data;
      expect(perms.length).toBeGreaterThanOrEqual(60);

      // Verify all 5 other seeded roles are read-only (403)
      const readOnlyNames = [
        ROLES.SUPER_ADMIN,
        ROLES.HOTEL_MANAGER,
        ROLES.RECEPTIONIST,
        ROLES.HOUSEKEEPER,
        ROLES.ACCOUNTANT,
      ];
      for (const name of readOnlyNames) {
        const r = roles.find((item) => item.name === name);
        expect(r).toBeDefined();
        expect(r.isEditable).toBe(false);

        const putRes = await request(app)
          .put(`/api/roles/${r.id}/permissions`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ permissionIds: [perms[0].id] });
        expect(putRes.status).toBe(403);
      }

      // General Staff IS editable
      const genStaff = roles.find((item) => item.name === ROLES.GENERAL_STAFF);
      expect(genStaff).toBeDefined();
      expect(genStaff.isEditable).toBe(true);

      // Prime Redis cache for General Staff without guests:read
      await setCache(`permissions:role:${ROLES.GENERAL_STAFF}`, [PERMISSIONS.ROOMS_READ], 600);
      const beforeGuest = await request(app)
        .get('/api/guests')
        .set('Authorization', `Bearer ${staffToken}`);
      expect(beforeGuest.status).toBe(403);

      // Grant rooms:read + guests:read to General Staff
      const guestsRead = perms.find((p) => p.resource === 'guests' && p.action === 'read');
      const roomsRead = perms.find((p) => p.resource === 'rooms' && p.action === 'read');
      const updateRes = await request(app)
        .put(`/api/roles/${genStaff.id}/permissions`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ permissionIds: [roomsRead.id, guestsRead.id] });
      expect(updateRes.status).toBe(200);

      // Redis cache key must be cleared immediately
      const cachedAfter = await redis.get(`permissions:role:${ROLES.GENERAL_STAFF}`);
      expect(cachedAfter).toBeNull();

      // General Staff now has guests:read immediately
      const afterGuest = await request(app)
        .get('/api/guests')
        .set('Authorization', `Bearer ${staffToken}`);
      expect(afterGuest.status).toBe(200);

      // Custom role is also editable
      const customRes = await request(app)
        .post('/api/roles')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Night Supervisor', description: 'Custom supervisor role' });
      expect(customRes.status).toBe(201);
      expect(customRes.body.data.isEditable).toBe(true);

      const customUpdate = await request(app)
        .put(`/api/roles/${customRes.body.data.id}/permissions`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ permissions: [PERMISSIONS.ROOMS_READ] });
      expect(customUpdate.status).toBe(200);
    });
  });

  describe('4. Staff / Users (/api/users, role protection, reset-password)', () => {
    it('supports create, update, role assignment, deactivate, reset-password, and Super Admin guard', async () => {
      const roles = await prisma.role.findMany();
      const recRole = roles.find((r) => r.name === ROLES.RECEPTIONIST)!;
      const hkRole = roles.find((r) => r.name === ROLES.HOUSEKEEPER)!;
      const superRole = roles.find((r) => r.name === ROLES.SUPER_ADMIN)!;

      // Hotel Manager cannot create Super Admin (403)
      const createSuperAttempt = await request(app)
        .post('/api/users')
        .set('Authorization', `Bearer ${managerToken}`)
        .send({
          firstName: 'Rogue',
          lastName: 'Admin',
          email: 'rogue.super@grandhotel.com',
          password: 'Password123!',
          roleId: superRole.id,
        });
      expect(createSuperAttempt.status).toBe(403);

      // Hotel Manager creates a Receptionist
      const createStaffRes = await request(app)
        .post('/api/users')
        .set('Authorization', `Bearer ${managerToken}`)
        .send({
          firstName: 'Abebe',
          lastName: 'Staff',
          email: 'abebe.staff@grandhotel.com',
          password: 'Password123!',
          roleId: recRole.id,
        });
      expect(createStaffRes.status).toBe(201);
      const staffId = createStaffRes.body.data.id;

      // Assign Housekeeper role
      const assignRes = await request(app)
        .patch(`/api/users/${staffId}/role`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ roleId: hkRole.id });
      expect(assignRes.status).toBe(200);
      expect(assignRes.body.data.roleId).toBe(hkRole.id);

      // Hotel Manager cannot promote staff to Super Admin or modify existing Super Admin
      const promoteAttempt = await request(app)
        .patch(`/api/users/${staffId}/role`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ roleId: superRole.id });
      expect(promoteAttempt.status).toBe(403);

      const superUser = await prisma.user.findFirstOrThrow({
        where: { hotelId, roleId: superRole.id },
      });
      const modifySuperAttempt = await request(app)
        .patch(`/api/users/${superUser.id}`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ firstName: 'Tampered' });
      expect(modifySuperAttempt.status).toBe(403);

      const resetSuperAttempt = await request(app)
        .post(`/api/users/${superUser.id}/reset-password`)
        .set('Authorization', `Bearer ${managerToken}`);
      expect(resetSuperAttempt.status).toBe(403);

      // Hotel Manager resets staff password -> returns temporaryPassword & sets mustChangePassword
      const resetRes = await request(app)
        .post(`/api/users/${staffId}/reset-password`)
        .set('Authorization', `Bearer ${managerToken}`);
      expect(resetRes.status).toBe(200);
      expect(resetRes.body.data.mustChangePassword).toBe(true);
      expect(typeof resetRes.body.data.temporaryPassword).toBe('string');

      const loginTemp = await request(app)
        .post('/api/auth/login')
        .send({
          email: 'abebe.staff@grandhotel.com',
          password: resetRes.body.data.temporaryPassword,
        });
      expect(loginTemp.status).toBe(200);
      expect(loginTemp.body.data.user.mustChangePassword).toBe(true);

      // Receptionist cannot call reset-password
      const recReset = await request(app)
        .post(`/api/users/${staffId}/reset-password`)
        .set('Authorization', `Bearer ${receptionistToken}`);
      expect(recReset.status).toBe(403);

      // Deactivate user (row persists with isActive: false)
      const deactRes = await request(app)
        .patch(`/api/users/${staffId}/deactivate`)
        .set('Authorization', `Bearer ${managerToken}`);
      expect(deactRes.status).toBe(200);
      expect(deactRes.body.data.isActive).toBe(false);

      const userInDb = await prisma.user.findUnique({ where: { id: staffId } });
      expect(userInDb).not.toBeNull();
      expect(userInDb?.isActive).toBe(false);
    });
  });

  describe('5. effectiveStatus (GET /api/rooms, room-rack, availability, no RESERVED DB writes)', () => {
    it('computes effectiveStatus RESERVED for rooms arriving today without writing RESERVED to DB', async () => {
      const availRoom = await createRoom({
        hotelId,
        roomTypeId,
        roomNumber: 'EFF-201',
        status: 'AVAILABLE',
      });
      const guest = await createGuest({
        firstName: 'Hanna',
        lastName: 'ArrivingToday',
        phone: '+251911778899',
      });

      const todayStr = todayInHotelTz('Africa/Addis_Ababa');
      const tomorrowDate = new Date(`${todayStr}T00:00:00.000Z`);
      tomorrowDate.setUTCDate(tomorrowDate.getUTCDate() + 1);
      const tomorrowStr = tomorrowDate.toISOString().slice(0, 10);

      // Before reservation: status=AVAILABLE, effectiveStatus=AVAILABLE
      const beforeRooms = await request(app)
        .get('/api/rooms')
        .set('Authorization', `Bearer ${receptionistToken}`);
      expect(beforeRooms.status).toBe(200);
      const roomBefore = beforeRooms.body.data.find((r: any) => r.id === availRoom.id);
      expect(roomBefore.status).toBe('AVAILABLE');
      expect(roomBefore.effectiveStatus).toBe('AVAILABLE');

      // Create PENDING reservation arriving today
      const resCreate = await request(app)
        .post('/api/reservations')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({
          guestId: guest.id,
          roomTypeId,
          roomId: availRoom.id,
          checkInDate: todayStr,
          checkOutDate: tomorrowStr,
        });
      expect(resCreate.status).toBe(201);

      // DB row must STILL have status = AVAILABLE
      const rawRoom = await prisma.room.findUniqueOrThrow({ where: { id: availRoom.id } });
      expect(rawRoom.status).toBe('AVAILABLE');

      // GET /api/rooms and /api/front-desk/room-rack return status=AVAILABLE, effectiveStatus=RESERVED
      const afterRooms = await request(app)
        .get('/api/rooms')
        .set('Authorization', `Bearer ${receptionistToken}`);
      const roomAfter = afterRooms.body.data.find((r: any) => r.id === availRoom.id);
      expect(roomAfter.status).toBe('AVAILABLE');
      expect(roomAfter.effectiveStatus).toBe('RESERVED');

      const rackRes = await request(app)
        .get('/api/front-desk/room-rack')
        .set('Authorization', `Bearer ${receptionistToken}`);
      expect(rackRes.status).toBe(200);
      const rackRooms = rackRes.body.data.flatMap((floor: any) => floor.rooms);
      const rackRoom = rackRooms.find((r: any) => r.id === availRoom.id);
      expect(rackRoom.effectiveStatus).toBe('RESERVED');

      // Writing RESERVED directly via PUT /api/rooms/:id/status is blocked
      const writeReservedAttempt = await request(app)
        .put(`/api/rooms/${availRoom.id}/status`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ status: 'RESERVED' });
      expect(writeReservedAttempt.status).toBe(400);

      // Cancel reservation -> effectiveStatus returns to AVAILABLE
      const cancelRes = await request(app)
        .post(`/api/reservations/${resCreate.body.data.id}/cancel`)
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({ reason: 'Guest changed dates' });
      expect(cancelRes.status).toBe(200);
      expect(cancelRes.body.data.cancelledAt).toBeDefined();

      const revertedRooms = await request(app)
        .get(`/api/rooms/${availRoom.id}`)
        .set('Authorization', `Bearer ${receptionistToken}`);
      expect(revertedRooms.status).toBe(200);
      expect(revertedRooms.body.data.effectiveStatus).toBe('AVAILABLE');
    });
  });
});
