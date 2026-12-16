import { Router } from 'express';
import { PERMISSIONS } from '@ehms/config';
import * as ctrl from './reports.controller';
import { authenticate } from '../../shared/middleware/authenticate';
import { authorize } from '../../shared/middleware/authorize';

const router = Router();
router.use(authenticate);

// Core Operational & Financial Reports (each supports ?format=csv or Accept: text/csv)
router.get('/occupancy', authorize(PERMISSIONS.REPORTS_READ), ctrl.getOccupancyReport);
router.get('/revenue', authorize(PERMISSIONS.REPORTS_READ), ctrl.getRevenueReport);
router.get('/tax', authorize(PERMISSIONS.REPORTS_READ), ctrl.getTaxReport);
router.get('/taxes', authorize(PERMISSIONS.REPORTS_READ), ctrl.getTaxReport);
router.get('/cashier-shifts', authorize(PERMISSIONS.REPORTS_READ), ctrl.getCashierShiftsReport);
router.get('/cash-counts', authorize(PERMISSIONS.REPORTS_READ), ctrl.getCashierShiftsReport);
router.get('/balances', authorize(PERMISSIONS.REPORTS_READ), ctrl.getBalancesReport);
router.get('/visitor-register', authorize(PERMISSIONS.REPORTS_READ), ctrl.getVisitorRegisterReport);

// Legacy endpoints preserved for backwards compatibility
router.get('/arrivals-departures', authorize(PERMISSIONS.REPORTS_READ), ctrl.getArrivalsDeparturesReport);
router.get('/housekeeping-summary', authorize(PERMISSIONS.REPORTS_READ), ctrl.getHousekeepingSummary);
router.get('/guest-ledger', authorize(PERMISSIONS.REPORTS_READ), ctrl.getGuestLedger);

export default router;
