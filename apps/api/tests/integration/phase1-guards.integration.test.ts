import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { ROLES } from '@ehms/config';
import { prisma } from '../../src/config/database';
import {
  resetTestData,
  seedTestBaseline,
  createUser,
  createRoom,
  createGuest,
} from '../helpers';

describe('Phase 1 Database Guarantees (PostgreSQL Enforced)', () => {
  let hotelId: string;
  let room101Id: string;
  let userId: string;
  let roomTypeId: string;

  beforeAll(async () => {
    await resetTestData();
    const { hotel } = await seedTestBaseline();
    const user = await createUser(ROLES.SUPER_ADMIN, { hotelId: hotel.id });
    const room101 = await createRoom({ hotelId: hotel.id, roomNumber: '101' });

    hotelId = hotel.id;
    room101Id = room101.id;
    userId = user.id;
    roomTypeId = room101.roomTypeId;
  });

  afterAll(async () => {
    await resetTestData();
    await prisma.$disconnect();
  });

  describe('1. Double-Booking Rejection', () => {
    const baseResId = 'int-res-101-base';
    const overlapResId = 'int-res-101-overlap';
    const b2bResId = 'int-res-101-b2b';

    it('should insert an active CONFIRMED reservation for Room 101 from 2027-12-10 to 2027-12-15', async () => {
      await prisma.$executeRawUnsafe(`
        INSERT INTO reservations (
          id, hotel_id, room_type_id, room_id, confirmation_number,
          check_in_date, check_out_date, adults, children,
          total_amount, status, source, created_by
        ) VALUES (
          '${baseResId}', '${hotelId}', '${roomTypeId}', '${room101Id}', 'CONF-INT-101-BASE',
          '2027-12-10', '2027-12-15', 1, 0,
          500.00, 'CONFIRMED', 'WALK_IN', '${userId}'
        );
      `);

      const res = await prisma.reservation.findUnique({ where: { id: baseResId } });
      expect(res).not.toBeNull();
      expect(res?.status).toBe('CONFIRMED');
    });

    it('should throw exclusion constraint violation (23P01) on overlapping booking from 2027-12-12 to 2027-12-14', async () => {
      let thrownError: any = null;
      try {
        await prisma.$executeRawUnsafe(`
          INSERT INTO reservations (
            id, hotel_id, room_type_id, room_id, confirmation_number,
            check_in_date, check_out_date, adults, children,
            total_amount, status, source, created_by
          ) VALUES (
            '${overlapResId}', '${hotelId}', '${roomTypeId}', '${room101Id}', 'CONF-INT-101-OVERLAP',
            '2027-12-12', '2027-12-14', 1, 0,
            200.00, 'CONFIRMED', 'WALK_IN', '${userId}'
          );
        `);
      } catch (err: any) {
        thrownError = err;
      }

      expect(thrownError).not.toBeNull();
      const isExclusionViolation =
        thrownError?.meta?.code === '23P01' ||
        thrownError.message.includes('23P01') ||
        thrownError.message.includes('reservations_no_room_overlap');
      expect(isExclusionViolation).toBe(true);
    });

    it('should allow back-to-back booking from 2027-12-15 to 2027-12-18 without conflict', async () => {
      await expect(
        prisma.$executeRawUnsafe(`
          INSERT INTO reservations (
            id, hotel_id, room_type_id, room_id, confirmation_number,
            check_in_date, check_out_date, adults, children,
            total_amount, status, source, created_by
          ) VALUES (
            '${b2bResId}', '${hotelId}', '${roomTypeId}', '${room101Id}', 'CONF-INT-101-B2B',
            '2027-12-15', '2027-12-18', 1, 0,
            300.00, 'CONFIRMED', 'WALK_IN', '${userId}'
          );
        `)
      ).resolves.not.toThrow();
    });
  });

  describe('2. Date Check Rejection', () => {
    it('should reject check_out_date <= check_in_date with check constraint violation (23514)', async () => {
      let thrownError: any = null;
      try {
        await prisma.$executeRawUnsafe(`
          INSERT INTO reservations (
            id, hotel_id, room_type_id, room_id, confirmation_number,
            check_in_date, check_out_date, adults, children,
            total_amount, status, source, created_by
          ) VALUES (
            'int-res-invalid-dates', '${hotelId}', '${roomTypeId}', '${room101Id}', 'CONF-INT-INV-DATES',
            '2027-12-25', '2027-12-25', 1, 0,
            100.00, 'CONFIRMED', 'WALK_IN', '${userId}'
          );
        `);
      } catch (err: any) {
        thrownError = err;
      }

      expect(thrownError).not.toBeNull();
      const isCheckViolation =
        thrownError?.meta?.code === '23514' ||
        thrownError.message.includes('23514') ||
        thrownError.message.includes('check_out_after_check_in');
      expect(isCheckViolation).toBe(true);
    });
  });

  describe('3. Audit Log Immutability', () => {
    let auditLogId: string;

    beforeAll(async () => {
      const audit = await prisma.auditLog.create({
        data: {
          userId,
          action: 'INT_TEST_AUDIT',
          entityType: 'User',
          entityId: userId,
        },
      });
      auditLogId = audit.id;
    });

    it('should reject raw SQL UPDATE on audit_logs', async () => {
      let thrownError: any = null;
      try {
        await prisma.$executeRawUnsafe(`
          UPDATE audit_logs SET action = 'TAMPERED' WHERE id = '${auditLogId}';
        `);
      } catch (err: any) {
        thrownError = err;
      }

      expect(thrownError).not.toBeNull();
      expect(thrownError.message).toContain('audit_logs is append-only; updates and deletes are forbidden');
    });

    it('should reject raw SQL DELETE on audit_logs', async () => {
      let thrownError: any = null;
      try {
        await prisma.$executeRawUnsafe(`
          DELETE FROM audit_logs WHERE id = '${auditLogId}';
        `);
      } catch (err: any) {
        thrownError = err;
      }

      expect(thrownError).not.toBeNull();
      expect(thrownError.message).toContain('audit_logs is append-only; updates and deletes are forbidden');
    });
  });

  describe('4. Financial Row Protection', () => {
    let folioChargeId: string;
    let paymentId: string;

    beforeAll(async () => {
      await createGuest();
      const folio = await prisma.folio.create({
        data: {
          reservationId: 'int-res-101-base',
          folioNumber: 'FOL-INT-FINANCIAL-001',
        },
      });

      const charge = await prisma.folioCharge.create({
        data: {
          folioId: folio.id,
          chargeType: 'ROOM_RATE',
          description: 'Integration test room charge',
          amount: 150.0,
          quantity: 1,
          unitPrice: 150.0,
          postedBy: userId,
        },
      });
      folioChargeId = charge.id;

      const payment = await prisma.payment.create({
        data: {
          folioId: folio.id,
          reservationId: 'int-res-101-base',
          amount: 150.0,
          method: 'CASH',
          status: 'COMPLETED',
          processedBy: userId,
        },
      });
      paymentId = payment.id;
    });

    it('should block DELETE from folio_charges', async () => {
      let thrownError: any = null;
      try {
        await prisma.$executeRawUnsafe(`
          DELETE FROM folio_charges WHERE id = '${folioChargeId}';
        `);
      } catch (err: any) {
        thrownError = err;
      }

      expect(thrownError).not.toBeNull();
      expect(thrownError.message).toContain('Financial records cannot be deleted');
    });

    it('should block DELETE from payments', async () => {
      let thrownError: any = null;
      try {
        await prisma.$executeRawUnsafe(`
          DELETE FROM payments WHERE id = '${paymentId}';
        `);
      } catch (err: any) {
        thrownError = err;
      }

      expect(thrownError).not.toBeNull();
      expect(thrownError.message).toContain('Financial records cannot be deleted');
    });
  });

  describe('5. Phase 1b Schema Patch Guarantees', () => {
    it('should enforce unique (hotelId, roomNumber) on rooms', async () => {
      await expect(
        createRoom({ hotelId, roomNumber: '101', roomTypeId })
      ).rejects.toThrow();
    });

    it('should allow creating HousekeepingTask with assignedTo: null', async () => {
      const task = await prisma.housekeepingTask.create({
        data: {
          roomId: room101Id,
          assignedTo: null,
          taskType: 'CHECKOUT_CLEAN',
          scheduledDate: new Date('2027-12-15'),
        },
      });
      expect(task.assignedTo).toBeNull();
    });

    it('should enforce CHECK constraints on payments.amount > 0, refunds.amount > 0, and folio_charges.quantity <> 0', async () => {
      const folio = await prisma.folio.findFirstOrThrow({
        where: { reservationId: 'int-res-101-base' },
      });
      const payment = await prisma.payment.findFirstOrThrow({
        where: { folioId: folio.id },
      });

      await expect(
        prisma.payment.create({
          data: {
            folioId: folio.id,
            reservationId: 'int-res-101-base',
            amount: 0,
            method: 'CASH',
            processedBy: userId,
          },
        })
      ).rejects.toThrow(/payments_amount_positive|23514/);

      await expect(
        prisma.refund.create({
          data: {
            paymentId: payment.id,
            folioId: folio.id,
            amount: -10,
            reason: 'Negative test',
            processedBy: userId,
          },
        })
      ).rejects.toThrow(/refunds_amount_positive|23514/);

      await expect(
        prisma.folioCharge.create({
          data: {
            folioId: folio.id,
            chargeType: 'MISC',
            description: 'Zero qty',
            quantity: 0,
            unitPrice: 50,
            amount: 0,
            postedBy: userId,
          },
        })
      ).rejects.toThrow(/folio_charges_quantity_nonzero|23514/);
    });

    it('should block immutable financial updates on payments, refunds, and folio_charges while allowing status/metadata updates', async () => {
      const folio = await prisma.folio.findFirstOrThrow({
        where: { reservationId: 'int-res-101-base' },
      });
      const payment = await prisma.payment.findFirstOrThrow({
        where: { folioId: folio.id },
      });
      const charge = await prisma.folioCharge.findFirstOrThrow({
        where: { folioId: folio.id },
      });
      const refund = await prisma.refund.create({
        data: {
          paymentId: payment.id,
          folioId: folio.id,
          amount: 25,
          reason: 'Initial refund',
          status: 'PENDING',
          processedBy: userId,
        },
      });

      await expect(
        prisma.folioCharge.update({ where: { id: charge.id }, data: { amount: 999 } })
      ).rejects.toThrow(/Cannot modify immutable financial columns/);
      await expect(
        prisma.folioCharge.update({ where: { id: charge.id }, data: { quantity: 2 } })
      ).rejects.toThrow(/Cannot modify immutable financial columns/);
      await expect(
        prisma.folioCharge.update({ where: { id: charge.id }, data: { postingKey: 'tampered-key' } })
      ).rejects.toThrow(/Cannot modify immutable financial columns/);

      const updatedCharge = await prisma.folioCharge.update({
        where: { id: charge.id },
        data: { description: 'Updated description metadata' },
      });
      expect(updatedCharge.description).toBe('Updated description metadata');

      await expect(
        prisma.payment.update({ where: { id: payment.id }, data: { amount: 200 } })
      ).rejects.toThrow(/Cannot modify immutable financial columns/);
      const updatedPayment = await prisma.payment.update({
        where: { id: payment.id },
        data: { referenceNumber: 'REF-UPDATED' },
      });
      expect(updatedPayment.referenceNumber).toBe('REF-UPDATED');

      await expect(
        prisma.refund.update({ where: { id: refund.id }, data: { amount: 50 } })
      ).rejects.toThrow(/Cannot modify immutable financial columns/);
      const updatedRefund = await prisma.refund.update({
        where: { id: refund.id },
        data: { status: 'COMPLETED', reason: 'Approved' },
      });
      expect(updatedRefund.status).toBe('COMPLETED');
    });

    it('should have reservations_active_lookup_idx partial index and reservations_no_room_overlap constraint', async () => {
      const idx = await prisma.$queryRawUnsafe<Array<{ indexname: string }>>(
        `SELECT indexname FROM pg_indexes WHERE tablename = 'reservations' AND indexname = 'reservations_active_lookup_idx'`
      );
      expect(idx.length).toBe(1);

      const con = await prisma.$queryRawUnsafe<Array<{ conname: string }>>(
        `SELECT conname FROM pg_constraint WHERE conrelid = 'reservations'::regclass AND conname = 'reservations_no_room_overlap'`
      );
      expect(con.length).toBe(1);
    });
  });
});
