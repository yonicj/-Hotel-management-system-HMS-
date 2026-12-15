import 'dotenv/config';
import express, { Express } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import morgan from 'morgan';

import { env } from './config/env';
import { errorHandler } from './shared/middleware/error-handler';
import { rateLimiter } from './shared/middleware/rate-limiter';
import { auditMiddleware } from './shared/middleware/audit';

// ─── Route Imports ───────────────────────────────────────────────────────────
import authRoutes from './modules/auth/auth.routes';
import userRoutes from './modules/users/users.routes';
import roleRoutes from './modules/roles/roles.routes';
import permissionRoutes from './modules/roles/permissions.routes';
import hotelRoutes, { singleHotelRouter } from './modules/hotels/hotels.routes';
import floorRoutes from './modules/floors/floors.routes';
import guestRoutes from './modules/guests/guests.routes';
import roomRoutes from './modules/rooms/rooms.routes';
import roomTypeRoutes from './modules/room-types/room-types.routes';
import ratePlanRoutes from './modules/rate-plans/rate-plans.routes';
import reservationRoutes from './modules/reservations/reservations.routes';
import frontDeskRoutes from './modules/front-desk/front-desk.routes';
import housekeepingRoutes from './modules/housekeeping/housekeeping.routes';
import maintenanceRoutes from './modules/maintenance/maintenance.routes';
import billingRoutes from './modules/billing/billing.routes';
import serviceRoutes from './modules/services/services.routes';
import serviceOrderRoutes from './modules/service-orders/service-orders.routes';
import taxRulesRoutes from './modules/tax-rules/tax-rules.routes';
import invoiceRoutes from './modules/invoices/invoices.routes';
import cashierShiftRoutes from './modules/cashier-shifts/cashier-shifts.routes';
import nightAuditRoutes from './modules/night-audit/night-audit.routes';
import reportRoutes from './modules/reports/reports.routes';
import auditLogRoutes from './modules/audit-log/audit-log.routes';

export function createApp(): Express {
  const app = express();

  const allowedOrigins = env.CORS_ORIGIN.split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  // ─── Global Middleware ─────────────────────────────────────────────────────
  app.use(helmet());
  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || allowedOrigins.includes(origin)) {
          callback(null, true);
        } else {
          callback(null, false);
        }
      },
      credentials: true,
    })
  );
  app.use(compression());
  app.use(cookieParser());
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use(morgan('dev'));
  app.use(rateLimiter);
  app.use(auditMiddleware);

  // ─── Health Check ──────────────────────────────────────────────────────────
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // ─── API Routes ────────────────────────────────────────────────────────────
  const API = '/api';
  app.use(`${API}/auth`, authRoutes);
  app.use(`${API}/users`, userRoutes);
  app.use(`${API}/roles`, roleRoutes);
  app.use(`${API}/permissions`, permissionRoutes);
  app.use(`${API}/hotel`, singleHotelRouter);
  app.use(`${API}/hotels`, hotelRoutes);
  app.use(`${API}/floors`, floorRoutes);
  app.use(`${API}/guests`, guestRoutes);
  app.use(`${API}/rooms`, roomRoutes);
  app.use(`${API}/room-types`, roomTypeRoutes);
  app.use(`${API}/rate-plans`, ratePlanRoutes);
  app.use(`${API}/reservations`, reservationRoutes);
  app.use(`${API}/front-desk`, frontDeskRoutes);
  app.use(`${API}/housekeeping`, housekeepingRoutes);
  app.use(`${API}/maintenance`, maintenanceRoutes);
  app.use(`${API}/billing`, billingRoutes);
  app.use(`${API}/tax-rules`, taxRulesRoutes);
  app.use(`${API}/invoices`, invoiceRoutes);
  app.use(`${API}/cashier-shifts`, cashierShiftRoutes);
  app.use(`${API}/services`, serviceRoutes);
  app.use(`${API}/service-orders`, serviceOrderRoutes);
  app.use(`${API}/night-audit`, nightAuditRoutes);
  app.use(`${API}/reports`, reportRoutes);
  app.use(`${API}/audit-log`, auditLogRoutes);
  app.use(`${API}/audit-logs`, auditLogRoutes);

  // ─── Global Error Handler ──────────────────────────────────────────────────
  app.use(errorHandler);

  return app;
}

export const app = createApp();
export default app;
