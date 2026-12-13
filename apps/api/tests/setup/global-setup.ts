import path from 'path';
import { execSync } from 'child_process';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import {
  ensureDatabaseExists,
  getTestDatabaseUrl,
  resetTestData,
  seedTestBaseline,
} from '../helpers/db';

export async function setup() {
  const apiRoot = path.resolve(__dirname, '../..');
  dotenv.config({ path: path.join(apiRoot, '.env') });

  const testDbUrl = getTestDatabaseUrl();
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = testDbUrl;

  await ensureDatabaseExists(testDbUrl);

  execSync('npx prisma migrate deploy --schema=src/database/prisma/schema.prisma', {
    cwd: apiRoot,
    stdio: 'inherit',
    env: {
      ...process.env,
      DATABASE_URL: testDbUrl,
    },
  });

  const client = new PrismaClient({
    datasources: { db: { url: testDbUrl } },
  });

  try {
    await resetTestData(client);
    await seedTestBaseline(client);
  } finally {
    await client.$disconnect();
  }
}

export async function teardown() {
  const apiRoot = path.resolve(__dirname, '../..');
  dotenv.config({ path: path.join(apiRoot, '.env') });

  const testDbUrl = getTestDatabaseUrl();
  const client = new PrismaClient({
    datasources: { db: { url: testDbUrl } },
  });

  try {
    await resetTestData(client);
  } finally {
    await client.$disconnect();
  }
}
