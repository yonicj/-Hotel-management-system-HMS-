import { PrismaClient } from '@prisma/client';
import { PERMISSIONS, ROLES, splitPermission } from '@ehms/config';
import { prisma as defaultPrisma } from '../../src/config/database';
import { deleteCachePattern } from '../../src/config/redis';

export function extractDatabaseName(dbUrl: string): string {
  const parsed = new URL(dbUrl);
  const name = parsed.pathname.replace(/^\//, '').trim();
  if (!name) {
    throw new Error(`Could not determine database name from URL: ${dbUrl}`);
  }
  return name;
}

export function assertSafeTestDatabase(dbName: string): void {
  if (!/(_test|_e2e)$/i.test(dbName)) {
    throw new Error(
      `REFUSED: resetTestData() only runs against databases ending in "_test" or "_e2e". Active database: "${dbName}".`
    );
  }
}

export function getTestDatabaseUrl(): string {
  if (process.env.DATABASE_URL_TEST) {
    const name = extractDatabaseName(process.env.DATABASE_URL_TEST);
    assertSafeTestDatabase(name);
    return process.env.DATABASE_URL_TEST;
  }

  if (process.env.DATABASE_URL) {
    const currentName = extractDatabaseName(process.env.DATABASE_URL);
    if (/(_test|_e2e)$/i.test(currentName)) {
      return process.env.DATABASE_URL;
    }
    const parsed = new URL(process.env.DATABASE_URL);
    parsed.pathname = '/hms_test';
    if (!parsed.searchParams.has('schema')) {
      parsed.searchParams.set('schema', 'public');
    }
    return parsed.toString();
  }

  throw new Error('DATABASE_URL_TEST (or DATABASE_URL) must be configured for tests.');
}

export async function ensureDatabaseExists(targetDbUrl: string): Promise<void> {
  const targetName = extractDatabaseName(targetDbUrl);
  assertSafeTestDatabase(targetName);

  const adminUrl = new URL(targetDbUrl);
  adminUrl.pathname = '/postgres';
  adminUrl.searchParams.delete('schema');

  const adminClient = new PrismaClient({
    datasources: { db: { url: adminUrl.toString() } },
  });

  try {
    const existing = await adminClient.$queryRawUnsafe<Array<{ datname: string }>>(
      `SELECT datname FROM pg_database WHERE datname = $1`,
      targetName
    );
    if (existing.length === 0) {
      await adminClient.$executeRawUnsafe(`CREATE DATABASE "${targetName}"`);
    }
  } finally {
    await adminClient.$disconnect();
  }
}

/**
 * Truncates every application table in the public schema (excluding _prisma_migrations).
 * TRUNCATE ... RESTART IDENTITY CASCADE is not blocked by row-level DELETE triggers.
 * Strictly refuses to run unless the connected database name ends with `_test` or `_e2e`.
 */
export async function resetTestData(client: PrismaClient = defaultPrisma): Promise<void> {
  if (process.env.DATABASE_URL) {
    assertSafeTestDatabase(extractDatabaseName(process.env.DATABASE_URL));
  }

  const dbRows = await client.$queryRawUnsafe<Array<{ db: string }>>(
    `SELECT current_database() AS db`
  );
  const currentDb = dbRows[0]?.db;
  if (!currentDb) {
    throw new Error('Unable to verify active PostgreSQL database name.');
  }
  assertSafeTestDatabase(currentDb);

  const tables = await client.$queryRawUnsafe<Array<{ tablename: string }>>(
    `SELECT tablename
     FROM pg_tables
     WHERE schemaname = 'public'
       AND tablename <> '_prisma_migrations'
     ORDER BY tablename`
  );

  if (tables.length === 0) return;

  const quotedTables = tables.map((t) => `"public"."${t.tablename}"`).join(', ');
  await client.$executeRawUnsafe(`TRUNCATE TABLE ${quotedTables} RESTART IDENTITY CASCADE;`);
}

/**
 * Seeds the deterministic baseline required by all backend tests:
 * the 6 SRS roles, all 64 canonical permissions + role_permissions matrix, and one hotel.
 */
export async function seedTestBaseline(client: PrismaClient = defaultPrisma) {
  const hotel = await client.hotel.upsert({
    where: { id: 'seed-hotel-001' },
    update: {},
    create: {
      id: 'seed-hotel-001',
      name: 'Grand HMS Hotel',
      address: '123 Main Street',
      city: 'Addis Ababa',
      country: 'Ethiopia',
      phone: '+251911000000',
      email: 'info@grandhotel.com',
      timezone: 'Africa/Addis_Ababa',
      currency: 'ETB',
      taxInclusivePricing: false,
      checkInTime: '14:00',
      checkOutTime: '12:00',
      pendingHoldHours: 24,
    },
  });

  const srsRoles = [
    {
      name: ROLES.SUPER_ADMIN,
      description: 'Complete system access, tenant management, user lifecycle, and role assignment',
    },
    {
      name: ROLES.HOTEL_MANAGER,
      description: 'Operations oversight, manager overrides, financial approvals, voiding/cancellations, report generation',
    },
    {
      name: ROLES.RECEPTIONIST,
      description: 'Front desk operations, reservation lifecycle, guest profiles, check-in, check-out, and folio posting',
    },
    {
      name: ROLES.HOUSEKEEPER,
      description: 'Housekeeping room rack, task status updates, and maintenance requests',
    },
    {
      name: ROLES.ACCOUNTANT,
      description: 'Full billing and folio access, payment reconciliation, night audit review, and tax/fiscal reporting',
    },
    {
      name: ROLES.GENERAL_STAFF,
      description: 'Restricted operations, POS cashiering, and room service order posting',
    },
  ];

  const roles: Record<string, { id: string; name: string; description: string }> = {};
  for (const r of srsRoles) {
    const role = await client.role.upsert({
      where: { name: r.name },
      update: { description: r.description },
      create: { name: r.name, description: r.description },
    });
    roles[r.name] = role;
  }

  const allPermissions: Record<string, { id: string; resource: string; action: string }> = {};
  for (const permValue of Object.values(PERMISSIONS)) {
    const { resource, action } = splitPermission(permValue);
    const perm = await client.permission.upsert({
      where: { resource_action: { resource, action } },
      update: {},
      create: { resource, action },
    });
    allPermissions[permValue] = perm;
  }

  const rolePermMatrix: Array<[string, string[]]> = [
    [ROLES.SUPER_ADMIN, Object.values(PERMISSIONS)],
    [
      ROLES.HOTEL_MANAGER,
      Object.values(PERMISSIONS).filter(
        (p) => p !== PERMISSIONS.USERS_DELETE && p !== PERMISSIONS.BILLING_DELETE
      ),
    ],
    [
      ROLES.RECEPTIONIST,
      [
        PERMISSIONS.GUESTS_READ,
        PERMISSIONS.GUESTS_CREATE,
        PERMISSIONS.GUESTS_UPDATE,
        PERMISSIONS.ROOMS_READ,
        PERMISSIONS.ROOM_TYPES_READ,
        PERMISSIONS.RATE_PLANS_READ,
        PERMISSIONS.FLOORS_READ,
        PERMISSIONS.HOTELS_READ,
        PERMISSIONS.RESERVATIONS_READ,
        PERMISSIONS.RESERVATIONS_CREATE,
        PERMISSIONS.RESERVATIONS_UPDATE,
        PERMISSIONS.FRONT_DESK_READ,
        PERMISSIONS.FRONT_DESK_UPDATE,
        PERMISSIONS.BILLING_READ,
        PERMISSIONS.BILLING_CREATE,
        PERMISSIONS.BILLING_UPDATE,
        PERMISSIONS.SERVICES_READ,
        PERMISSIONS.SERVICE_ORDERS_READ,
        PERMISSIONS.SERVICE_ORDERS_CREATE,
        PERMISSIONS.MAINTENANCE_READ,
        PERMISSIONS.MAINTENANCE_CREATE,
      ],
    ],
    [
      ROLES.HOUSEKEEPER,
      [
        PERMISSIONS.ROOMS_READ,
        PERMISSIONS.HOUSEKEEPING_READ,
        PERMISSIONS.HOUSEKEEPING_CREATE,
        PERMISSIONS.HOUSEKEEPING_UPDATE,
        PERMISSIONS.MAINTENANCE_READ,
        PERMISSIONS.MAINTENANCE_CREATE,
        PERMISSIONS.MAINTENANCE_UPDATE,
      ],
    ],
    [
      ROLES.ACCOUNTANT,
      [
        PERMISSIONS.BILLING_READ,
        PERMISSIONS.BILLING_CREATE,
        PERMISSIONS.BILLING_UPDATE,
        PERMISSIONS.BILLING_REVERSE,
        PERMISSIONS.PAYMENTS_REFUND,
        PERMISSIONS.SERVICES_READ,
        PERMISSIONS.SERVICE_ORDERS_READ,
        PERMISSIONS.REPORTS_READ,
        PERMISSIONS.NIGHT_AUDIT_READ,
        PERMISSIONS.NIGHT_AUDIT_CREATE,
        PERMISSIONS.RESERVATIONS_READ,
        PERMISSIONS.GUESTS_READ,
        PERMISSIONS.AUDIT_LOG_READ,
        PERMISSIONS.MAINTENANCE_READ,
        PERMISSIONS.MAINTENANCE_CREATE,
      ],
    ],
    [
      ROLES.GENERAL_STAFF,
      [
        PERMISSIONS.ROOMS_READ,
        PERMISSIONS.ROOM_TYPES_READ,
        PERMISSIONS.BILLING_READ,
        PERMISSIONS.BILLING_CREATE,
        PERMISSIONS.MAINTENANCE_READ,
        PERMISSIONS.MAINTENANCE_CREATE,
      ],
    ],
  ];

  const rolePermRows: Array<{ roleId: string; permissionId: string }> = [];
  for (const [roleName, permKeys] of rolePermMatrix) {
    const roleId = roles[roleName].id;
    for (const key of permKeys) {
      const perm = allPermissions[key];
      if (perm) {
        rolePermRows.push({ roleId, permissionId: perm.id });
      }
    }
  }

  await client.rolePermission.createMany({
    data: rolePermRows,
    skipDuplicates: true,
  });

  await deleteCachePattern('permissions:role:*').catch(() => {});

  return { hotel, roles, permissions: allPermissions };
}
