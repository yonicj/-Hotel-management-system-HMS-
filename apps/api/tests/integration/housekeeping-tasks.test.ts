import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createServer } from 'http';
import request from 'supertest';
import { ROLES } from '@ehms/config';
import { addCalendarDays, todayInHotelTz } from '@ehms/utils';
import { createApp } from '../../src/app';
import { prisma } from '../../src/config/database';
import { getIO, initSocket } from '../../src/config/socket';
import { AUDIT_ACTIONS } from '../../src/shared/utils/audit';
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

describe('Housekeeping Task Lifecycle, Ownership, RBAC & Room Transitions', () => {
  let hotelId: string;
  let roomTypeId: string;
  let floorId: string;

  let managerId: string;
  let hk1Id: string;
  let hk2Id: string;

  let managerToken: string;
  let receptionistToken: string;
  let hk1Token: string;
  let hk2Token: string;

  beforeAll(async () => {
    await resetTestData();
    const { hotel } = await seedTestBaseline();
    hotelId = hotel.id;

    const [mgr, rec, hk1, hk2] = await Promise.all([
      createUser(ROLES.HOTEL_MANAGER, { hotelId }),
      createUser(ROLES.RECEPTIONIST, { hotelId }),
      createUser(ROLES.HOUSEKEEPER, { hotelId, firstName: 'Rahel', lastName: 'Cleaner1' }),
      createUser(ROLES.HOUSEKEEPER, { hotelId, firstName: 'Tigist', lastName: 'Cleaner2' }),
    ]);
    managerId = mgr.id;
    hk1Id = hk1.id;
    hk2Id = hk2.id;

    [managerToken, receptionistToken, hk1Token, hk2Token] = await Promise.all([
      loginAs(ROLES.HOTEL_MANAGER, { email: mgr.email, password: mgr.plainPassword }),
      loginAs(ROLES.RECEPTIONIST, { email: rec.email, password: rec.plainPassword }),
      loginAs(ROLES.HOUSEKEEPER, { email: hk1.email, password: hk1.plainPassword }),
      loginAs(ROLES.HOUSEKEEPER, { email: hk2.email, password: hk2.plainPassword }),
    ]);

    const room = await createRoom({ hotelId, roomNumber: 'HK-100', status: 'AVAILABLE' });
    roomTypeId = room.roomTypeId;
    floorId = room.floorId;
  });

  afterAll(async () => {
    await resetTestData();
  });

  it('Housekeeper role lacks rooms:update and is rejected with 403 on direct PUT /api/rooms/:id/status', async () => {
    const room = await createRoom({ hotelId, roomTypeId, floorId, roomNumber: 'HK-101', status: 'DIRTY' });

    const directUpdateRes = await request(app)
      .put(`/api/rooms/${room.id}/status`)
      .set('Authorization', `Bearer ${hk1Token}`)
      .send({ status: 'AVAILABLE' });
    expect(directUpdateRes.status).toBe(403);
  });

  it('Check-out creates an unassigned HIGH-priority CHECKOUT_CLEAN task', async () => {
    const room = await createRoom({ hotelId, roomTypeId, floorId, roomNumber: 'HK-102', status: 'AVAILABLE' });
    const guest = await createGuest({
      firstName: 'Abel',
      lastName: 'Checkout',
      phone: '+251911001122',
      idType: 'PASSPORT',
      idNumber: 'HK-EP-102',
      nationality: 'Ethiopian',
    });

    const todayStr = todayInHotelTz('Africa/Addis_Ababa');
    const tomorrowStr = addCalendarDays(todayStr, 1);

    const reservation = await createReservation({
      hotelId,
      roomTypeId,
      roomId: room.id,
      guestId: guest.id,
      checkInDate: todayStr,
      checkOutDate: tomorrowStr,
      status: 'CONFIRMED',
      totalAmount: 100,
    });

    const ci = await request(app)
      .post(`/api/front-desk/check-in/${reservation.id}`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({});
    expect(ci.status).toBe(200);

    const folioId = ci.body.data.folios[0].id as string;
    const payRes = await request(app)
      .post(`/api/billing/${folioId}/payments`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        amount: 100,
        method: 'TELEBIRR',
        referenceNumber: 'HK-CHK-102',
      });
    expect(payRes.status).toBe(201);

    const co = await request(app)
      .post(`/api/front-desk/check-out/${reservation.id}`)
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({});
    expect(co.status).toBe(200);

    const task = await prisma.housekeepingTask.findFirst({
      where: { roomId: room.id, taskType: 'CHECKOUT_CLEAN' },
    });
    expect(task).not.toBeNull();
    expect(task?.assignedTo).toBeNull();
    expect(task?.priority).toBe('HIGH');
    expect(task?.status).toBe('PENDING');
  });

  it('Housekeeper sees only own + unassigned tasks, cannot touch another housekeeper task, and can claim unassigned tasks while manager can assign', async () => {
    const todayStr = todayInHotelTz('Africa/Addis_Ababa');
    const [r1, r2, r3] = await Promise.all([
      createRoom({ hotelId, roomTypeId, floorId, roomNumber: 'HK-201', status: 'DIRTY' }),
      createRoom({ hotelId, roomTypeId, floorId, roomNumber: 'HK-202', status: 'DIRTY' }),
      createRoom({ hotelId, roomTypeId, floorId, roomNumber: 'HK-203', status: 'DIRTY' }),
    ]);

    const t1Res = await request(app)
      .post('/api/housekeeping/tasks')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ roomId: r1.id, assignedTo: hk1Id, taskType: 'CHECKOUT_CLEAN', priority: 'HIGH', scheduledDate: todayStr });
    expect(t1Res.status).toBe(201);

    const t2Res = await request(app)
      .post('/api/housekeeping/tasks')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ roomId: r2.id, assignedTo: hk2Id, taskType: 'CHECKOUT_CLEAN', priority: 'HIGH', scheduledDate: todayStr });
    expect(t2Res.status).toBe(201);

    const t3Res = await request(app)
      .post('/api/housekeeping/tasks')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ roomId: r3.id, assignedTo: null, taskType: 'CHECKOUT_CLEAN', priority: 'HIGH', scheduledDate: todayStr });
    expect(t3Res.status).toBe(201);

    const t2Id = t2Res.body.data.id as string;
    const t3Id = t3Res.body.data.id as string;

    // Housekeeper 1 sees own (r1) + unassigned (r3), NEVER Housekeeper 2's task (r2)
    const hk1List = await request(app)
      .get('/api/housekeeping/tasks')
      .query({ date: todayStr })
      .set('Authorization', `Bearer ${hk1Token}`);
    expect(hk1List.status).toBe(200);
    const hk1Ids = (hk1List.body.data as any[]).map((t) => t.id);
    expect(hk1Ids).toContain(t1Res.body.data.id);
    expect(hk1Ids).toContain(t3Id);
    expect(hk1Ids).not.toContain(t2Id);

    // Housekeeper 1 cannot start or complete Housekeeper 2's task -> 403
    const touchOtherStart = await request(app)
      .patch(`/api/housekeeping/tasks/${t2Id}/status`)
      .set('Authorization', `Bearer ${hk1Token}`)
      .send({ status: 'IN_PROGRESS' });
    expect(touchOtherStart.status).toBe(403);

    const touchOtherComplete = await request(app)
      .post(`/api/housekeeping/tasks/${t2Id}/complete`)
      .set('Authorization', `Bearer ${hk1Token}`)
      .send({});
    expect(touchOtherComplete.status).toBe(403);

    // Housekeeper 1 cannot start an unassigned task before claiming it -> 403
    const startUnclaimed = await request(app)
      .post(`/api/housekeeping/tasks/${t3Id}/start`)
      .set('Authorization', `Bearer ${hk1Token}`)
      .send({});
    expect(startUnclaimed.status).toBe(403);

    // Housekeeper cannot assign tasks -> 403
    const hkAssignAttempt = await request(app)
      .patch(`/api/housekeeping/tasks/${t3Id}/assign`)
      .set('Authorization', `Bearer ${hk1Token}`)
      .send({ assignedTo: hk1Id });
    expect(hkAssignAttempt.status).toBe(403);

    // Housekeeper 1 claims unassigned task t3 -> 200 & audit logged with before/after
    const claimRes = await request(app)
      .post(`/api/housekeeping/tasks/${t3Id}/claim`)
      .set('Authorization', `Bearer ${hk1Token}`)
      .send({});
    expect(claimRes.status).toBe(200);
    expect(claimRes.body.data.assignedTo).toBe(hk1Id);

    const claimAudit = await prisma.auditLog.findFirst({
      where: {
        entityType: 'HousekeepingTask',
        entityId: t3Id,
        action: AUDIT_ACTIONS.HOUSEKEEPING_TASK_CLAIMED,
      },
    });
    expect(claimAudit?.changes).toMatchObject({
      before: { assignedTo: null },
      after: { assignedTo: hk1Id },
    });

    // Housekeeper 2 cannot claim an already claimed task -> 409
    const doubleClaim = await request(app)
      .post(`/api/housekeeping/tasks/${t3Id}/claim`)
      .set('Authorization', `Bearer ${hk2Token}`)
      .send({});
    expect(doubleClaim.status).toBe(409);

    // Hotel Manager reassigns t3 to hk2 -> 200 & audit logged
    const reassignRes = await request(app)
      .patch(`/api/housekeeping/tasks/${t3Id}/assign`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ assignedTo: hk2Id });
    expect(reassignRes.status).toBe(200);
    expect(reassignRes.body.data.assignedTo).toBe(hk2Id);

    const assignAudit = await prisma.auditLog.findFirst({
      where: {
        entityType: 'HousekeepingTask',
        entityId: t3Id,
        action: AUDIT_ACTIONS.HOUSEKEEPING_TASK_ASSIGNED,
      },
    });
    expect(assignAudit?.changes).toMatchObject({
      before: { assignedTo: hk1Id },
      after: { assignedTo: hk2Id },
    });
  });

  it('CHECKOUT_CLEAN transitions DIRTY -> CLEANING (startedAt) -> AVAILABLE (completedAt), emits post-commit room events and writes before/after audit logs', async () => {
    const todayStr = todayInHotelTz('Africa/Addis_Ababa');
    const room = await createRoom({ hotelId, roomTypeId, floorId, roomNumber: 'HK-301', status: 'DIRTY' });

    const createRes = await request(app)
      .post('/api/housekeeping/tasks')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        roomId: room.id,
        assignedTo: hk1Id,
        taskType: 'CHECKOUT_CLEAN',
        priority: 'HIGH',
        scheduledDate: todayStr,
      });
    expect(createRes.status).toBe(201);
    const taskId = createRes.body.data.id as string;

    // Cannot complete before starting (room stored status is DIRTY, not CLEANING) -> 409
    const earlyComplete = await request(app)
      .patch(`/api/housekeeping/tasks/${taskId}/status`)
      .set('Authorization', `Bearer ${hk1Token}`)
      .send({ status: 'COMPLETED' });
    expect(earlyComplete.status).toBe(409);

    const httpServer = createServer(app);
    initSocket(httpServer);
    const io = getIO();
    const emittedEvents: Array<{ event: string; payload: any }> = [];

    const originalTo = io.to.bind(io);
    const toSpy = vi.spyOn(io, 'to').mockImplementation((roomChannel: string) => {
      const operator = originalTo(roomChannel);
      return {
        ...operator,
        emit: (event: string, ...args: any[]) => {
          emittedEvents.push({ event, payload: args[0] });
          return operator.emit(event, ...args);
        },
      } as any;
    });

    try {
      // 1. Start task -> sets room CLEANING, sets startedAt, emits room:status-changed
      const startRes = await request(app)
        .patch(`/api/housekeeping/tasks/${taskId}/status`)
        .set('Authorization', `Bearer ${hk1Token}`)
        .send({ status: 'IN_PROGRESS' });
      expect(startRes.status).toBe(200);
      expect(startRes.body.data.status).toBe('IN_PROGRESS');
      expect(startRes.body.data.startedAt).toBeTruthy();

      const roomMid = await prisma.room.findUnique({ where: { id: room.id } });
      expect(roomMid?.status).toBe('CLEANING');

      expect(toSpy).toHaveBeenCalledWith(`hotel:${hotelId}`);
      expect(emittedEvents.some((e) => e.event === 'room:status-changed' && e.payload.newStatus === 'CLEANING')).toBe(true);

      // 2. Complete task -> sets room AVAILABLE, sets completedAt, emits room:status-changed
      const completeRes = await request(app)
        .patch(`/api/housekeeping/tasks/${taskId}/status`)
        .set('Authorization', `Bearer ${hk1Token}`)
        .send({ status: 'COMPLETED' });
      expect(completeRes.status).toBe(200);
      expect(completeRes.body.data.status).toBe('COMPLETED');
      expect(completeRes.body.data.startedAt).toBeTruthy();
      expect(completeRes.body.data.completedAt).toBeTruthy();

      const roomAfter = await prisma.room.findUnique({ where: { id: room.id } });
      expect(roomAfter?.status).toBe('AVAILABLE');

      expect(
        emittedEvents.some(
          (e) =>
            e.event === 'room:status-changed' &&
            e.payload.previousStatus === 'CLEANING' &&
            e.payload.newStatus === 'AVAILABLE'
        )
      ).toBe(true);

      const taskAudits = await prisma.auditLog.findMany({
        where: {
          entityType: 'HousekeepingTask',
          entityId: taskId,
          action: AUDIT_ACTIONS.HOUSEKEEPING_TASK_UPDATED,
        },
        orderBy: { createdAt: 'asc' },
      });
      expect(taskAudits.length).toBeGreaterThanOrEqual(2);
      expect((taskAudits[0].changes as any).before.status).toBe('PENDING');
      expect((taskAudits[0].changes as any).after.status).toBe('IN_PROGRESS');
      expect((taskAudits[1].changes as any).before.status).toBe('IN_PROGRESS');
      expect((taskAudits[1].changes as any).after.status).toBe('COMPLETED');
    } finally {
      toSpy.mockRestore();
      await new Promise<void>((resolve) => io.close(() => resolve()));
    }
  });

  it('An open maintenance report blocks CHECKOUT_CLEAN completion (409) until resolved', async () => {
    const todayStr = todayInHotelTz('Africa/Addis_Ababa');
    const room = await createRoom({ hotelId, roomTypeId, floorId, roomNumber: 'HK-302', status: 'DIRTY' });

    const taskRes = await request(app)
      .post('/api/housekeeping/tasks')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        roomId: room.id,
        assignedTo: hk1Id,
        taskType: 'CHECKOUT_CLEAN',
        priority: 'HIGH',
        scheduledDate: todayStr,
      });
    expect(taskRes.status).toBe(201);
    const taskId = taskRes.body.data.id as string;

    // Start task -> CLEANING
    const startRes = await request(app)
      .post(`/api/housekeeping/tasks/${taskId}/start`)
      .set('Authorization', `Bearer ${hk1Token}`)
      .send({});
    expect(startRes.status).toBe(200);

    // Create open maintenance report on room
    const maint = await prisma.maintenanceReport.create({
      data: {
        roomId: room.id,
        reportedBy: managerId,
        issueType: 'ELECTRICAL',
        description: 'Broken bedside lamp outlet',
        status: 'REPORTED',
      },
    });

    // Attempt complete -> blocked with 409 CONFLICT
    const blockedRes = await request(app)
      .post(`/api/housekeeping/tasks/${taskId}/complete`)
      .set('Authorization', `Bearer ${hk1Token}`)
      .send({});
    expect(blockedRes.status).toBe(409);

    const roomStillCleaning = await prisma.room.findUnique({ where: { id: room.id } });
    expect(roomStillCleaning?.status).toBe('CLEANING');

    // Resolve maintenance report -> complete now succeeds and room becomes AVAILABLE
    await prisma.maintenanceReport.update({
      where: { id: maint.id },
      data: { status: 'RESOLVED', resolvedBy: managerId, resolvedAt: new Date() },
    });

    const successRes = await request(app)
      .post(`/api/housekeeping/tasks/${taskId}/complete`)
      .set('Authorization', `Bearer ${hk1Token}`)
      .send({});
    expect(successRes.status).toBe(200);

    const roomAvailable = await prisma.room.findUnique({ where: { id: room.id } });
    expect(roomAvailable?.status).toBe('AVAILABLE');
  });

  it('STAYOVER_CLEAN task leaves the room OCCUPIED across start and complete and emits no room status event', async () => {
    const todayStr = todayInHotelTz('Africa/Addis_Ababa');
    const room = await createRoom({ hotelId, roomTypeId, floorId, roomNumber: 'HK-401', status: 'OCCUPIED' });

    // Housekeeper cannot create STAYOVER_CLEAN (manager-created)
    const hkCreateStayover = await request(app)
      .post('/api/housekeeping/tasks')
      .set('Authorization', `Bearer ${hk1Token}`)
      .send({
        roomId: room.id,
        assignedTo: hk1Id,
        taskType: 'STAYOVER_CLEAN',
        scheduledDate: todayStr,
      });
    expect(hkCreateStayover.status).toBe(403);

    const createRes = await request(app)
      .post('/api/housekeeping/tasks')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        roomId: room.id,
        assignedTo: hk1Id,
        taskType: 'STAYOVER_CLEAN',
        priority: 'NORMAL',
        scheduledDate: todayStr,
      });
    expect(createRes.status).toBe(201);
    const taskId = createRes.body.data.id as string;

    const httpServer = createServer(app);
    initSocket(httpServer);
    const io = getIO();
    const emittedEvents: Array<{ event: string; payload: any }> = [];
    const originalTo = io.to.bind(io);
    const toSpy = vi.spyOn(io, 'to').mockImplementation((roomChannel: string) => {
      const operator = originalTo(roomChannel);
      return {
        ...operator,
        emit: (event: string, ...args: any[]) => {
          emittedEvents.push({ event, payload: args[0] });
          return operator.emit(event, ...args);
        },
      } as any;
    });

    try {
      const startRes = await request(app)
        .patch(`/api/housekeeping/tasks/${taskId}/status`)
        .set('Authorization', `Bearer ${hk1Token}`)
        .send({ status: 'IN_PROGRESS' });
      expect(startRes.status).toBe(200);
      expect(startRes.body.data.startedAt).toBeTruthy();

      const roomMid = await prisma.room.findUnique({ where: { id: room.id } });
      expect(roomMid?.status).toBe('OCCUPIED');

      const completeRes = await request(app)
        .patch(`/api/housekeeping/tasks/${taskId}/status`)
        .set('Authorization', `Bearer ${hk1Token}`)
        .send({ status: 'COMPLETED' });
      expect(completeRes.status).toBe(200);
      expect(completeRes.body.data.completedAt).toBeTruthy();

      const roomEnd = await prisma.room.findUnique({ where: { id: room.id } });
      expect(roomEnd?.status).toBe('OCCUPIED');
      expect(emittedEvents).toHaveLength(0);
    } finally {
      toSpy.mockRestore();
      await new Promise<void>((resolve) => io.close(() => resolve()));
    }
  });

  it('auto-assigns open tasks across active housekeepers and strips guest names, money, and IDs from Housekeeper responses', async () => {
    const rA = await createRoom({
      hotelId,
      roomTypeId,
      floorId,
      roomNumber: 'HK-AUTO-A',
      status: 'DIRTY',
    });
    const rB = await createRoom({
      hotelId,
      roomTypeId,
      floorId,
      roomNumber: 'HK-AUTO-B',
      status: 'DIRTY',
    });

    const todayStr = todayInHotelTz('Africa/Addis_Ababa');
    await prisma.housekeepingTask.createMany({
      data: [
        {
          roomId: rA.id,
          assignedTo: null,
          taskType: 'CHECKOUT_CLEAN',
          priority: 'HIGH',
          status: 'PENDING',
          scheduledDate: new Date(`${todayStr}T00:00:00.000Z`),
        },
        {
          roomId: rB.id,
          assignedTo: null,
          taskType: 'CHECKOUT_CLEAN',
          priority: 'URGENT',
          status: 'PENDING',
          scheduledDate: new Date(`${todayStr}T00:00:00.000Z`),
        },
      ],
    });

    // Receptionist / Housekeeper cannot trigger auto-assign (403)
    const hkAutoDeny = await request(app)
      .post('/api/housekeeping/tasks/auto-assign')
      .set('Authorization', `Bearer ${hk1Token}`)
      .send({});
    expect(hkAutoDeny.status).toBe(403);

    // Manager triggers auto-assign -> unassigned tasks distributed across active housekeepers
    const autoRes = await request(app)
      .post('/api/housekeeping/tasks/auto-assign')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({});
    expect(autoRes.status).toBe(200);
    expect(autoRes.body.data.assignedCount).toBeGreaterThanOrEqual(2);

    // Verify floor is included and money (baseRate) / guest details are absent on tasks
    const tasksRes = await request(app)
      .get('/api/housekeeping/tasks')
      .set('Authorization', `Bearer ${hk1Token}`);
    expect(tasksRes.status).toBe(200);
    const sample = tasksRes.body.data[0];
    expect(sample.room.floor).toBeDefined();
    expect(sample.room.roomType.baseRate).toBeUndefined();

    // Privacy check on GET /api/maintenance: create upcoming reservation on rA, report maintenance,
    // verify Manager sees affectedReservations with guest name while Housekeeper gets []
    const upcomingGuest = await createGuest({
      firstName: 'PrivateGuest',
      lastName: 'HiddenFromHk',
      phone: '+251911889900',
      idType: 'PASSPORT',
      idNumber: 'SECRET-ID-9988',
      nationality: 'Ethiopian',
    });
    const arrRoom = await createRoom({
      hotelId,
      roomTypeId,
      floorId,
      roomNumber: 'HK-PRIV-901',
      status: 'AVAILABLE',
    });
    await prisma.reservation.create({
      data: {
        confirmationNumber: 'RES-HK-PRIV',
        hotelId,
        roomTypeId,
        roomId: arrRoom.id,
        checkInDate: new Date(`${addCalendarDays(todayStr, 2)}T00:00:00.000Z`),
        checkOutDate: new Date(`${addCalendarDays(todayStr, 4)}T00:00:00.000Z`),
        adults: 1,
        status: 'CONFIRMED',
        totalAmount: 2500,
        createdBy: managerId,
        reservationGuests: {
          create: { guestId: upcomingGuest.id, isPrimary: true },
        },
      },
    });

    const faultRes = await request(app)
      .post('/api/maintenance')
      .set('Authorization', `Bearer ${hk1Token}`)
      .send({
        roomId: arrRoom.id,
        issueType: 'PLUMBING',
        description: 'Sink leak',
        priority: 'HIGH',
      });
    expect(faultRes.status).toBe(201);
    expect(faultRes.body.data.affectedReservations).toEqual([]);
    expect(JSON.stringify(faultRes.body.data)).not.toContain('PrivateGuest');
    expect(JSON.stringify(faultRes.body.data)).not.toContain('SECRET-ID-9988');

    const hkMaintList = await request(app)
      .get('/api/maintenance')
      .set('Authorization', `Bearer ${hk1Token}`);
    expect(hkMaintList.status).toBe(200);
    expect(JSON.stringify(hkMaintList.body.data)).not.toContain('PrivateGuest');

    const mgrMaintList = await request(app)
      .get('/api/maintenance')
      .set('Authorization', `Bearer ${managerToken}`);
    expect(mgrMaintList.status).toBe(200);
    const mgrReport = mgrMaintList.body.data.find((r: any) => r.id === faultRes.body.data.id);
    expect(mgrReport.affectedReservations).toHaveLength(1);
    expect(mgrReport.affectedReservations[0].guest.fullName).toBe('PrivateGuest HiddenFromHk');
  });
});
