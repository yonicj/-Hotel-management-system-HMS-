import dotenv from 'dotenv';
dotenv.config();

const isVitest = Boolean(process.env.VITEST);
const isExplicitE2e =
  Boolean(process.env.DATABASE_URL_E2E) &&
  process.env.DATABASE_URL === process.env.DATABASE_URL_E2E;

if (isVitest && !isExplicitE2e && process.env.DATABASE_URL_TEST) {
  // Ensure PrismaClient always connects to the dedicated test database under Vitest
  process.env.DATABASE_URL = process.env.DATABASE_URL_TEST;
}

function requireEnv(key: string): string {
  const value = process.env[key];
  if (!value) throw new Error(`Missing required environment variable: ${key}`);
  return value;
}

const resolvedCorsOrigin =
  process.env.CORS_ORIGIN || process.env.CLIENT_URL || 'http://localhost:3000';

export const env = {
  NODE_ENV: process.env.NODE_ENV || 'development',
  PORT: parseInt(process.env.PORT || '4000', 10),

  DATABASE_URL: requireEnv('DATABASE_URL'),
  DATABASE_URL_TEST: process.env.DATABASE_URL_TEST,
  DATABASE_URL_E2E: process.env.DATABASE_URL_E2E,
  REDIS_URL: process.env.REDIS_URL || 'redis://localhost:6379',

  JWT_ACCESS_SECRET: requireEnv('JWT_ACCESS_SECRET'),
  JWT_REFRESH_SECRET: requireEnv('JWT_REFRESH_SECRET'),
  JWT_ACCESS_EXPIRES_IN: process.env.JWT_ACCESS_EXPIRES_IN || '15m',
  JWT_REFRESH_EXPIRES_IN: process.env.JWT_REFRESH_EXPIRES_IN || '7d',

  CORS_ORIGIN: resolvedCorsOrigin,
  CLIENT_URL: process.env.CLIENT_URL || resolvedCorsOrigin,
} as const;
