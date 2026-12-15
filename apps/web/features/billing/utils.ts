import type { FolioChargeItem } from '@ehms/api-client';
import { PERMISSIONS } from '@ehms/config';
import { isApiClientError } from '@/lib/api-client';
import type { AuthUser } from '@/stores/auth.store';

export function formatETB(amount: number | string | undefined | null): string {
  const num = Number(amount ?? 0);
  if (!Number.isFinite(num)) return '0.00 ETB';
  return `${num.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ETB`;
}

export function formatDisplayDate(dateStr?: string | null): string {
  if (!dateStr) return '—';
  const match = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    const [, y, m, d] = match;
    const utcDate = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
    return utcDate.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    });
  }
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return parsed.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function formatDateTime(dateStr?: string | null): string {
  if (!dateStr) return '—';
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return parsed.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const PAYMENT_METHOD_OPTIONS = [
  { value: 'CASH', label: 'Cash (ETB)', requiresReference: false },
  { value: 'TELEBIRR', label: 'Telebirr', requiresReference: true },
  { value: 'CBE_BIRR', label: 'CBE Birr', requiresReference: true },
  { value: 'BANK_TRANSFER', label: 'Bank Transfer', requiresReference: true },
  { value: 'CREDIT_CARD', label: 'Credit Card', requiresReference: true },
  { value: 'DEBIT_CARD', label: 'Debit Card', requiresReference: true },
  { value: 'VOUCHER', label: 'Voucher', requiresReference: false },
] as const;

export const ELECTRONIC_PAYMENT_METHODS = new Set<string>([
  'TELEBIRR',
  'CBE_BIRR',
  'BANK_TRANSFER',
  'CREDIT_CARD',
  'DEBIT_CARD',
]);

export function formatPaymentMethodLabel(method?: string | null): string {
  if (!method) return '—';
  const found = PAYMENT_METHOD_OPTIONS.find((m) => m.value === method);
  return found ? found.label : method.replace(/_/g, ' ');
}

export const MANUAL_CHARGE_TYPE_OPTIONS = [
  { value: 'FNB', label: 'Food & Beverage' },
  { value: 'MINIBAR', label: 'Minibar' },
  { value: 'LAUNDRY', label: 'Laundry' },
  { value: 'SERVICE_CHARGE', label: 'Service Charge' },
  { value: 'MISC', label: 'Miscellaneous' },
  { value: 'ROOM_RATE', label: 'Manual Room Rate' },
] as const;

export function hasPermission(user: AuthUser | null | undefined, perm: string): boolean {
  if (!user) return false;
  if (user.role === 'Super Admin' || user.role === 'SUPER_ADMIN') return true;
  return Array.isArray(user.permissions) && user.permissions.includes(perm);
}

export function isManagerOrAdminRole(role?: string | null): boolean {
  return role === 'Hotel Manager' || role === 'Super Admin' || role === 'SUPER_ADMIN';
}

export function getBillingCapabilities(user: AuthUser | null | undefined) {
  return {
    canReadBilling: hasPermission(user, PERMISSIONS.BILLING_READ),
    canCreateBilling: hasPermission(user, PERMISSIONS.BILLING_CREATE),
    canCloseFolio: hasPermission(user, PERMISSIONS.BILLING_UPDATE),
    canReverseCharge: hasPermission(user, PERMISSIONS.BILLING_REVERSE),
    canIssueCreditNote: hasPermission(user, PERMISSIONS.BILLING_REVERSE),
    canRefundPayment: hasPermission(user, PERMISSIONS.PAYMENTS_REFUND),
    canRecordFiscal: hasPermission(user, PERMISSIONS.BILLING_UPDATE),
    canManageOverrides: isManagerOrAdminRole(user?.role),
  };
}

export interface GroupedFolioCharge {
  charge: FolioChargeItem;
  childTaxes: FolioChargeItem[];
  grossAmount: number;
  isReversed: boolean;
  isReversal: boolean;
}

/**
 * Groups parent charges with their child TAX lines (matched via parentChargeId).
 * Any orphaned tax lines without a visible parent still render cleanly at top level.
 */
export function groupFolioCharges(charges: FolioChargeItem[]): GroupedFolioCharge[] {
  const taxChildrenByParent = new Map<string, FolioChargeItem[]>();
  const reversedOriginals = new Set<string>();
  const chargeIds = new Set(charges.map((c) => c.id));

  for (const ch of charges) {
    if (ch.reversesChargeId) {
      reversedOriginals.add(ch.reversesChargeId);
    }
    if (ch.parentChargeId && chargeIds.has(ch.parentChargeId)) {
      const existing = taxChildrenByParent.get(ch.parentChargeId) ?? [];
      existing.push(ch);
      taxChildrenByParent.set(ch.parentChargeId, existing);
    }
  }

  const grouped: GroupedFolioCharge[] = [];
  for (const ch of charges) {
    if (ch.parentChargeId && chargeIds.has(ch.parentChargeId)) {
      continue;
    }
    const childTaxes = taxChildrenByParent.get(ch.id) ?? [];
    const baseNum = Number(ch.amount || 0);
    const taxesSum = childTaxes.reduce((acc, t) => acc + Number(t.amount || 0), 0);

    grouped.push({
      charge: ch,
      childTaxes,
      grossAmount: Number((baseNum + taxesSum).toFixed(2)),
      isReversed: reversedOriginals.has(ch.id),
      isReversal: Boolean(ch.reversesChargeId),
    });
  }

  return grouped;
}

export interface ParsedBillingError {
  code?: string;
  title: string;
  message: string;
  details?: Record<string, unknown>;
}

export function parseBillingError(
  err: unknown,
  fallback = 'Billing request could not be completed'
): ParsedBillingError {
  if (!isApiClientError(err)) {
    return {
      title: 'Action Failed',
      message: err instanceof Error ? err.message : fallback,
    };
  }

  const details = (err.details || {}) as Record<string, unknown>;
  const code = err.code;

  if (code === 'SHIFT_REQUIRED') {
    return {
      code,
      title: 'Open Cashier Shift Required (SHIFT_REQUIRED)',
      message:
        'An open cashier shift is required to record CASH payments or refunds. Open your cashier shift first, or use an electronic method.',
      details,
    };
  }

  if (code === 'BALANCE_DUE') {
    const bal = details.balance ?? details.remainingBalance;
    return {
      code,
      title: 'Outstanding Balance (BALANCE_DUE)',
      message:
        bal !== undefined
          ? `Folio still has an unpaid/non-zero balance of ${formatETB(
              bal as number
            )}. Settle payments or refunds to 0.00 ETB before closing.`
          : err.message,
      details,
    };
  }

  if (
    code === 'BAD_REQUEST' &&
    err.message.toLowerCase().includes('closed folio')
  ) {
    return {
      code: 'CLOSED_FOLIO',
      title: 'Closed Folio Is Immutable',
      message:
        'This folio is already closed. Closed folios cannot be modified — issue a credit note or refund workflow instead.',
      details,
    };
  }

  if (code === 'FORBIDDEN') {
    return {
      code,
      title: 'Permission Required',
      message: err.message || 'Your role does not permit this billing action.',
      details,
    };
  }

  return {
    code,
    title: code ? `Billing Error (${code})` : 'Billing Error',
    message: err.message || fallback,
    details,
  };
}
