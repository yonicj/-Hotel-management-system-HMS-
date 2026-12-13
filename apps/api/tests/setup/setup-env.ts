import path from 'path';
import dotenv from 'dotenv';
import { getTestDatabaseUrl } from '../helpers/db';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = getTestDatabaseUrl();
