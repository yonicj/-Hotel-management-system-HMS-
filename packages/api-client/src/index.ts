export * from './client';
export * from './auth.api';
export * from './reservations.api';
export * from './rooms.api';
export * from './room-types.api';
export * from './floors.api';
export * from './rate-plans.api';
export * from './guests.api';
export * from './folios.api';
export * from './payments.api';
export * from './billing.api';
export * from './front-desk.api';
export * from './services.api';
export * from './invoices.api';
export * from './cashier-shifts.api';
export * from './hotels.api';
export * from './tax-rules.api';
export * from './users.api';
export * from './roles.api';
export * from './housekeeping.api';
export * from './maintenance.api';
export * from './night-audit.api';
export * from './reports.api';
export * from './audit-logs.api';

import { AxiosInstance } from 'axios';
import { createAuthApi } from './auth.api';
import { createReservationsApi } from './reservations.api';
import { createRoomsApi } from './rooms.api';
import { createRoomTypesApi } from './room-types.api';
import { createFloorsApi } from './floors.api';
import { createRatePlansApi } from './rate-plans.api';
import { createGuestsApi } from './guests.api';
import { createFoliosApi } from './folios.api';
import { createPaymentsApi } from './payments.api';
import { createBillingApi } from './billing.api';
import { createFrontDeskApi } from './front-desk.api';
import { createServicesApi, createServiceOrdersApi } from './services.api';
import { createInvoicesApi } from './invoices.api';
import { createCashierShiftsApi } from './cashier-shifts.api';
import { createHotelsApi } from './hotels.api';
import { createTaxRulesApi } from './tax-rules.api';
import { createUsersApi } from './users.api';
import { createRolesApi } from './roles.api';
import { createHousekeepingApi } from './housekeeping.api';
import { createMaintenanceApi } from './maintenance.api';
import { createNightAuditApi } from './night-audit.api';
import { createReportsApi } from './reports.api';
import { createAuditLogsApi } from './audit-logs.api';

export function createEhmsApi(client: AxiosInstance) {
  return {
    auth: createAuthApi(client),
    reservations: createReservationsApi(client),
    rooms: createRoomsApi(client),
    roomTypes: createRoomTypesApi(client),
    floors: createFloorsApi(client),
    ratePlans: createRatePlansApi(client),
    guests: createGuestsApi(client),
    folios: createFoliosApi(client),
    payments: createPaymentsApi(client),
    billing: createBillingApi(client),
    frontDesk: createFrontDeskApi(client),
    services: createServicesApi(client),
    serviceOrders: createServiceOrdersApi(client),
    invoices: createInvoicesApi(client),
    cashierShifts: createCashierShiftsApi(client),
    hotel: createHotelsApi(client),
    taxRules: createTaxRulesApi(client),
    users: createUsersApi(client),
    roles: createRolesApi(client),
    housekeeping: createHousekeepingApi(client),
    maintenance: createMaintenanceApi(client),
    nightAudit: createNightAuditApi(client),
    reports: createReportsApi(client),
    auditLogs: createAuditLogsApi(client),
  };
}

export type EhmsApi = ReturnType<typeof createEhmsApi>;
