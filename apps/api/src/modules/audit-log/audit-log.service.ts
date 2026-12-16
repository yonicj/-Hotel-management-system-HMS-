import { addCalendarDays } from '@ehms/utils';
import { ErrorCode } from '@ehms/types';
import { prisma } from '../../config/database';
import { AppError } from '../../shared/utils/app-error';
import { getHotelToday } from '../../shared/utils/hotel-date';
import { startOfHotelDayUtc } from '../billing/fee-settlement';
import { buildCsv } from '../reports/reports.service';
import { ListAuditLogsQuery } from './audit-log.schema';

function extractBeforeAfter(changes: unknown): { before: unknown; after: unknown } {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
    return { before: null, after: changes ?? null };
  }
  const obj = changes as Record<string, unknown>;
  if ('before' in obj || 'after' in obj) {
    return {
      before: obj.before ?? null,
      after: obj.after ?? null,
    };
  }
  return { before: null, after: obj };
}

function serializeAuditEntry<T extends { changes: unknown }>(row: T) {
  const { before, after } = extractBeforeAfter(row.changes);
  return {
    ...row,
    before,
    after,
  };
}

async function buildAuditLogWhere(hotelId: string, query: Partial<ListAuditLogsQuery>) {
  const where: any = {
    OR: [{ hotelId }, { hotelId: null, user: { hotelId } }],
  };
  if (query.entityType) where.entityType = query.entityType;
  if (query.entityId) where.entityId = query.entityId;
  if (query.action) where.action = query.action;
  if (query.userId) where.userId = query.userId;

  if (query.from || query.to) {
    const { timezone } = await getHotelToday(hotelId);
    const createdAtFilter: any = {};
    if (query.from) {
      createdAtFilter.gte = startOfHotelDayUtc(query.from, timezone);
    }
    if (query.to) {
      createdAtFilter.lt = startOfHotelDayUtc(addCalendarDays(query.to, 1), timezone);
    }
    where.createdAt = createdAtFilter;
  }

  return where;
}

export async function getAuditLogs(hotelId: string, query: ListAuditLogsQuery) {
  const where = await buildAuditLogWhere(hotelId, query);
  const page = query.page ?? 1;
  const limit = query.limit ?? 50;
  const skip = (page - 1) * limit;

  const [total, rows] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({
      where,
      include: {
        user: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip,
      take: limit,
    }),
  ]);

  return {
    items: rows.map(serializeAuditEntry),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    },
  };
}

export async function exportAuditLogsCsv(hotelId: string, query: Partial<ListAuditLogsQuery>) {
  const where = await buildAuditLogWhere(hotelId, query);
  const rows = await prisma.auditLog.findMany({
    where,
    include: {
      user: {
        select: { id: true, firstName: true, lastName: true, email: true },
      },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 5000,
  });

  const headers = [
    'ID',
    'Created At',
    'Action',
    'Entity Type',
    'Entity ID',
    'User Name',
    'User Email',
    'Before JSON',
    'After JSON',
    'IP',
    'Request ID',
  ];

  const csvRows = rows.map((row) => {
    const entry = serializeAuditEntry(row);
    const fullName = entry.user
      ? `${entry.user.firstName} ${entry.user.lastName}`.trim()
      : '';
    return [
      entry.id,
      entry.createdAt.toISOString(),
      entry.action,
      entry.entityType,
      entry.entityId,
      fullName,
      entry.user?.email ?? '',
      entry.before !== null ? JSON.stringify(entry.before) : '',
      entry.after !== null ? JSON.stringify(entry.after) : '',
      entry.ip ?? '',
      entry.requestId ?? '',
    ];
  });

  return buildCsv(headers, csvRows);
}

export async function getAuditLogById(id: string, hotelId: string) {
  const log = await prisma.auditLog.findFirst({
    where: {
      id,
      OR: [{ hotelId }, { hotelId: null, user: { hotelId } }],
    },
    include: {
      user: {
        select: { id: true, firstName: true, lastName: true, email: true },
      },
    },
  });
  if (!log) {
    throw new AppError('Audit log entry not found', 404, ErrorCode.NOT_FOUND);
  }
  return serializeAuditEntry(log);
}
