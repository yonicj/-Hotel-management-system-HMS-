import { PrismaClient, Prisma } from '@prisma/client';
import { prisma } from '../../config/database';

export interface RecordAuditLogParams {
  hotelId?: string | null;
  userId: string;
  action: string;
  entityType: string;
  entityId: string;
  changes?: Record<string, any> | null;
  ip?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
  tx?: Prisma.TransactionClient | PrismaClient;
}

export const AUDIT_ACTIONS = {
  // Authentication
  LOGIN_SUCCESS: 'LOGIN_SUCCESS',
  LOGIN_FAILED: 'LOGIN_FAILED',
  TOKEN_REFRESH: 'TOKEN_REFRESH',
  TOKEN_REUSE_DETECTED: 'TOKEN_REUSE_DETECTED',
  PASSWORD_CHANGED: 'PASSWORD_CHANGED',
  LOGOUT: 'LOGOUT',

  // Reservations
  RESERVATION_CREATED: 'RESERVATION_CREATED',
  RESERVATION_CONFIRMED: 'RESERVATION_CONFIRMED',
  RESERVATION_CANCELLED: 'RESERVATION_CANCELLED',
  RESERVATION_NO_SHOW: 'RESERVATION_NO_SHOW',
  RESERVATION_COMPLETED: 'RESERVATION_COMPLETED',
  RESERVATION_UPDATED: 'RESERVATION_UPDATED',
  ROOM_ASSIGNED: 'ROOM_ASSIGNED',

  // Front Desk
  CHECK_IN: 'CHECK_IN',
  CHECK_OUT: 'CHECK_OUT',
  WALK_IN_CHECK_IN: 'WALK_IN_CHECK_IN',
  CHECKOUT_BALANCE_OVERRIDE: 'CHECKOUT_BALANCE_OVERRIDE',
  EARLY_CHECK_IN_OVERRIDE: 'EARLY_CHECK_IN_OVERRIDE',
  STAY_EXTENDED: 'STAY_EXTENDED',
  STAY_SHORTENED: 'STAY_SHORTENED',
  ROOM_MOVED: 'ROOM_MOVED',
  ROOM_MOVE_RATE_OVERRIDE: 'ROOM_MOVE_RATE_OVERRIDE',
  CHECK_IN_UNDONE: 'CHECK_IN_UNDONE',

  // Rooms
  ROOM_STATUS_UPDATED: 'ROOM_STATUS_UPDATED',
  ROOM_CREATED: 'ROOM_CREATED',

  // Housekeeping
  HOUSEKEEPING_TASK_CREATED: 'HOUSEKEEPING_TASK_CREATED',
  HOUSEKEEPING_TASK_UPDATED: 'HOUSEKEEPING_TASK_UPDATED',
  HOUSEKEEPING_TASK_ASSIGNED: 'HOUSEKEEPING_TASK_ASSIGNED',
  HOUSEKEEPING_TASK_CLAIMED: 'HOUSEKEEPING_TASK_CLAIMED',

  // Maintenance
  MAINTENANCE_REPORT_CREATED: 'MAINTENANCE_REPORT_CREATED',
  MAINTENANCE_STATUS_UPDATED: 'MAINTENANCE_STATUS_UPDATED',
  MAINTENANCE_REPORT_RESOLVED: 'MAINTENANCE_REPORT_RESOLVED',

  // Financial & Billing
  FOLIO_CHARGE_POSTED: 'FOLIO_CHARGE_POSTED',
  CHARGE_REVERSED: 'CHARGE_REVERSED',
  FOLIO_CHARGE_REVERSED: 'FOLIO_CHARGE_REVERSED',
  PAYMENT_RECORDED: 'PAYMENT_RECORDED',
  REFUND_RECORDED: 'REFUND_RECORDED',
  FOLIO_CLOSED: 'FOLIO_CLOSED',
  MANAGER_OVERRIDE: 'MANAGER_OVERRIDE',
  INVOICE_ISSUED: 'INVOICE_ISSUED',
  CREDIT_NOTE_ISSUED: 'CREDIT_NOTE_ISSUED',
  INVOICE_FISCAL_RECORDED: 'INVOICE_FISCAL_RECORDED',
  CASHIER_SHIFT_OPENED: 'CASHIER_SHIFT_OPENED',
  CASHIER_SHIFT_CLOSED: 'CASHIER_SHIFT_CLOSED',

  // Services & Service Orders
  SERVICE_CREATED: 'SERVICE_CREATED',
  SERVICE_UPDATED: 'SERVICE_UPDATED',
  SERVICE_DEACTIVATED: 'SERVICE_DEACTIVATED',
  SERVICE_ORDER_CREATED: 'SERVICE_ORDER_CREATED',
  SERVICE_ORDER_CANCELLED: 'SERVICE_ORDER_CANCELLED',

  // Night Audit
  NIGHT_AUDIT_COMPLETED: 'NIGHT_AUDIT_COMPLETED',
  NIGHT_AUDIT_COMPLETED_WITH_ERRORS: 'NIGHT_AUDIT_COMPLETED_WITH_ERRORS',
  NIGHT_AUDIT_FAILED: 'NIGHT_AUDIT_FAILED',

  // Hotel & Floors
  HOTEL_UPDATED: 'HOTEL_UPDATED',
  TAX_RULE_UPDATED: 'TAX_RULE_UPDATED',
  FLOOR_CREATED: 'FLOOR_CREATED',
  FLOOR_UPDATED: 'FLOOR_UPDATED',
  FLOOR_DELETED: 'FLOOR_DELETED',

  // Roles & Staff Users
  ROLE_PERMISSIONS_UPDATED: 'ROLE_PERMISSIONS_UPDATED',
  USER_CREATED: 'USER_CREATED',
  USER_UPDATED: 'USER_UPDATED',
  USER_DEACTIVATED: 'USER_DEACTIVATED',
  USER_ROLE_ASSIGNED: 'USER_ROLE_ASSIGNED',
  USER_PASSWORD_RESET: 'USER_PASSWORD_RESET',

  // Compliance Reports & Personal Data Access
  VISITOR_REGISTER_UNMASKED_VIEW: 'VISITOR_REGISTER_UNMASKED_VIEW',
  VISITOR_REGISTER_EXPORTED: 'VISITOR_REGISTER_EXPORTED',
  AUDIT_LOGS_EXPORTED: 'AUDIT_LOGS_EXPORTED',
} as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS] | string;

export async function resolveSystemUserId(
  client: Prisma.TransactionClient | PrismaClient
): Promise<string> {
  try {
    const admin = await client.user.findFirst({
      where: { role: { name: 'Super Admin' } },
      select: { id: true },
    });
    if (admin) return admin.id;

    const anyUser = await client.user.findFirst({ select: { id: true } });
    if (anyUser) return anyUser.id;
  } catch {
    // If DB is disconnected or mocked without findFirst
  }
  return '00000000-0000-0000-0000-000000000000';
}

export async function recordAuditLog(params: RecordAuditLogParams) {
  const client = params.tx ?? prisma;
  let userId = params.userId;

  if (!userId || userId.toLowerCase() === 'system' || userId === 'SYSTEM_FALLBACK') {
    userId = await resolveSystemUserId(client);
  }

  const optionalAuditFields = {
    ...(params.hotelId !== undefined ? { hotelId: params.hotelId } : {}),
    ...(params.ip !== undefined ? { ip: params.ip } : {}),
    ...(params.userAgent !== undefined ? { userAgent: params.userAgent } : {}),
    ...(params.requestId !== undefined ? { requestId: params.requestId } : {}),
  };

  try {
    return await client.auditLog.create({
      data: {
        ...optionalAuditFields,
        userId,
        action: params.action,
        entityType: params.entityType,
        entityId: params.entityId,
        changes: params.changes !== undefined ? (params.changes as any) : undefined,
      },
    });
  } catch (error: any) {
    // If foreign key constraint failed on user_id, fallback to system admin
    if (error?.code === 'P2003' || error?.message?.includes('foreign key constraint')) {
      const systemUserId = await resolveSystemUserId(client);
      return client.auditLog.create({
        data: {
          ...optionalAuditFields,
          userId: systemUserId,
          action: params.action,
          entityType: params.entityType,
          entityId: params.entityId,
          changes: {
            attemptedUserId: params.userId,
            ...(params.changes || {}),
          },
        },
      });
    }
    throw error;
  }
}

export async function recordManagerOverride(params: {
  userId: string;
  reason: string;
  entityType: string;
  entityId: string;
  changes: Record<string, any>;
  tx?: Prisma.TransactionClient | PrismaClient;
}) {
  return recordAuditLog({
    userId: params.userId,
    action: AUDIT_ACTIONS.MANAGER_OVERRIDE,
    entityType: params.entityType,
    entityId: params.entityId,
    changes: {
      overrideReason: params.reason,
      ...params.changes,
    },
    tx: params.tx,
  });
}
