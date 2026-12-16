import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const apiRoot = path.join(repoRoot, 'apps', 'api');
const schemaPath = path.join(apiRoot, 'src', 'database', 'prisma', 'schema.prisma');

// Load root and api .env files if variables aren't already in process.env
function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadEnvFile(path.join(repoRoot, '.env'));
loadEnvFile(path.join(apiRoot, '.env'));

function getE2eDbUrl() {
  const url =
    process.env.DATABASE_URL_E2E ||
    'postgresql://hms_admin:hms_secure_pass@localhost:5432/hms_e2e?schema=public';
  const dbName = new URL(url).pathname.replace(/^\//, '').trim();
  if (!/_e2e$/i.test(dbName)) {
    throw new Error(`REFUSED: db:reset:e2e requires a database ending in "_e2e", got "${dbName}".`);
  }
  return { url, dbName };
}

async function main() {
  const { url: e2eDbUrl, dbName } = getE2eDbUrl();
  process.env.DATABASE_URL = e2eDbUrl;

  // Resolve @prisma/client and bcryptjs from apps/api
  const requireFromApi = createRequire(path.join(apiRoot, 'package.json'));
  const { PrismaClient } = requireFromApi('@prisma/client');
  const bcrypt = requireFromApi('bcryptjs');
  const { PERMISSIONS, ROLES, splitPermission } = requireFromApi('@ehms/config');

  // 1. Ensure hms_e2e database exists
  const adminUrl = new URL(e2eDbUrl);
  adminUrl.pathname = '/postgres';
  adminUrl.searchParams.delete('schema');
  const adminClient = new PrismaClient({ datasources: { db: { url: adminUrl.toString() } } });
  try {
    const existing = await adminClient.$queryRawUnsafe(
      `SELECT datname FROM pg_database WHERE datname = $1`,
      dbName
    );
    if (existing.length === 0) {
      await adminClient.$executeRawUnsafe(`CREATE DATABASE "${dbName}"`);
      console.log(`✅ Created E2E database "${dbName}"`);
    }
  } finally {
    await adminClient.$disconnect();
  }

  // 2. Run prisma migrate reset --force --skip-seed --skip-generate on hms_e2e
  console.log(`🔄 Resetting E2E database (${dbName})...`);
  execSync(`npx prisma migrate reset --force --skip-seed --skip-generate --schema="${schemaPath}"`, {
    cwd: apiRoot,
    stdio: 'inherit',
    env: {
      ...process.env,
      DATABASE_URL: e2eDbUrl,
    },
  });

  // 3. Seed E2E baseline (roles, permissions, hotel, staff users, baseline floors 1-2 & rooms 101-202)
  const prisma = new PrismaClient({ datasources: { db: { url: e2eDbUrl } } });
  try {
    console.log(`🌱 Seeding E2E baseline into "${dbName}"...`);

    const hotel = await prisma.hotel.upsert({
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
      { name: ROLES.SUPER_ADMIN, description: 'Complete system access' },
      { name: ROLES.HOTEL_MANAGER, description: 'Operations oversight and overrides' },
      { name: ROLES.RECEPTIONIST, description: 'Front desk operations and reservations' },
      { name: ROLES.HOUSEKEEPER, description: 'Housekeeping and maintenance' },
      { name: ROLES.ACCOUNTANT, description: 'Billing, reports, and night audit' },
      { name: ROLES.GENERAL_STAFF, description: 'Restricted POS operations' },
    ];

    const roles = {};
    for (const r of srsRoles) {
      roles[r.name] = await prisma.role.upsert({
        where: { name: r.name },
        update: { description: r.description },
        create: r,
      });
    }

    const allPerms = {};
    for (const permValue of Object.values(PERMISSIONS)) {
      const { resource, action } = splitPermission(permValue);
      allPerms[permValue] = await prisma.permission.upsert({
        where: { resource_action: { resource, action } },
        update: {},
        create: { resource, action },
      });
    }

    const matrix = [
      [ROLES.SUPER_ADMIN, Object.values(PERMISSIONS)],
      [
        ROLES.HOTEL_MANAGER,
        Object.values(PERMISSIONS).filter(
          (p) =>
            p !== PERMISSIONS.USERS_DELETE &&
            p !== PERMISSIONS.BILLING_DELETE &&
            p !== PERMISSIONS.AUDIT_LOG_READ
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
          PERMISSIONS.MAINTENANCE_CREATE,
        ],
      ],
    ];

    const rolePermRows = [];
    for (const [roleName, keys] of matrix) {
      for (const k of keys) {
        if (allPerms[k]) {
          rolePermRows.push({ roleId: roles[roleName].id, permissionId: allPerms[k].id });
        }
      }
    }
    await prisma.rolePermission.createMany({ data: rolePermRows, skipDuplicates: true });

    const passwordHash = await bcrypt.hash('Admin@1234', 10);
    const staffUsers = [
      { email: 'admin@grandhotel.com', firstName: 'System', lastName: 'Admin', role: ROLES.SUPER_ADMIN },
      { email: 'housekeeper@grandhotel.com', firstName: 'Almaz', lastName: 'Kebede', role: ROLES.HOUSEKEEPER },
      { email: 'receptionist@grandhotel.com', firstName: 'Tigist', lastName: 'Haile', role: ROLES.RECEPTIONIST },
      { email: 'accountant@grandhotel.com', firstName: 'Dawit', lastName: 'Tadesse', role: ROLES.ACCOUNTANT },
      { email: 'manager@grandhotel.com', firstName: 'Biniyam', lastName: 'Alemu', role: ROLES.HOTEL_MANAGER },
    ];
    for (const s of staffUsers) {
      await prisma.user.upsert({
        where: { email: s.email },
        update: { roleId: roles[s.role].id, passwordHash },
        create: {
          hotelId: hotel.id,
          firstName: s.firstName,
          lastName: s.lastName,
          email: s.email,
          passwordHash,
          roleId: roles[s.role].id,
        },
      });
    }

    const singleRt = await prisma.roomType.create({
      data: {
        hotelId: hotel.id,
        name: 'Standard Single',
        description: 'Comfortable single room',
        baseRate: 80,
        maxOccupancy: 1,
        amenities: ['WiFi', 'AC', 'TV'],
      },
    });
    const doubleRt = await prisma.roomType.create({
      data: {
        hotelId: hotel.id,
        name: 'Standard Double',
        description: 'Spacious double room',
        baseRate: 120,
        maxOccupancy: 2,
        amenities: ['WiFi', 'AC', 'TV', 'Mini Fridge'],
      },
    });

    const f1 = await prisma.floor.create({
      data: { hotelId: hotel.id, floorNumber: 1, name: 'Floor 1' },
    });
    const f2 = await prisma.floor.create({
      data: { hotelId: hotel.id, floorNumber: 2, name: 'Floor 2' },
    });

    await prisma.room.createMany({
      data: [
        { hotelId: hotel.id, roomTypeId: singleRt.id, floorId: f1.id, roomNumber: '101', status: 'AVAILABLE' },
        { hotelId: hotel.id, roomTypeId: singleRt.id, floorId: f1.id, roomNumber: '102', status: 'AVAILABLE' },
        { hotelId: hotel.id, roomTypeId: doubleRt.id, floorId: f1.id, roomNumber: '103', status: 'AVAILABLE' },
        { hotelId: hotel.id, roomTypeId: doubleRt.id, floorId: f2.id, roomNumber: '201', status: 'AVAILABLE' },
        { hotelId: hotel.id, roomTypeId: doubleRt.id, floorId: f2.id, roomNumber: '202', status: 'AVAILABLE' },
      ],
    });

    console.log('✅ E2E baseline seed complete!');

    // Flush Redis permission cache so role changes take effect immediately
    try {
      const Redis = requireFromApi('ioredis');
      const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
      const redis = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1 });
      await redis.connect();
      const keys = await redis.keys('permissions:*');
      if (keys.length > 0) {
        await redis.del(...keys);
      }
      await redis.quit();
    } catch {
      // Ignore if Redis is unreachable during offline resets
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('❌ E2E DB reset failed:', err);
  process.exit(1);
});
