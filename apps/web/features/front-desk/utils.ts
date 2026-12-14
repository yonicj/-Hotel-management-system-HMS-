import { isApiClientError } from '@/lib/api-client';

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

export function addDaysToDateStr(dateStr: string, days: number): string {
  const match = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return dateStr;
  const [, y, m, d] = match;
  const utc = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d) + days));
  return utc.toISOString().slice(0, 10);
}

export function calculateNightsBetween(checkIn?: string, checkOut?: string): number {
  if (!checkIn || !checkOut) return 0;
  const start = new Date(checkIn.slice(0, 10)).getTime();
  const end = new Date(checkOut.slice(0, 10)).getTime();
  if (Number.isNaN(start) || Number.isNaN(end)) return 0;
  return Math.max(0, Math.round((end - start) / (1000 * 60 * 60 * 24)));
}

export function isManagerOrAdminRole(role?: string | null): boolean {
  return role === 'Hotel Manager' || role === 'Super Admin' || role === 'SUPER_ADMIN';
}

export function getSocketServerOrigin(): string {
  const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api';
  return apiUrl.replace(/\/api\/?$/, '');
}

const MISSING_FIELD_LABELS: Record<string, string> = {
  idType: 'ID Type',
  idNumber: 'ID Number',
  nationality: 'Nationality',
};

export function formatFrontDeskError(
  err: unknown,
  fallbackMessage = 'Operation could not be completed'
): { title: string; message: string; code?: string } {
  if (!isApiClientError(err)) {
    return {
      title: 'Request Failed',
      message: err instanceof Error ? err.message : fallbackMessage,
    };
  }

  const code = err.code;
  const details = (err.details || {}) as Record<string, any>;

  if (code === 'ROOM_UNAVAILABLE') {
    if (details.conflictingArrivalDate) {
      return {
        code,
        title: 'Room Unavailable (ROOM_UNAVAILABLE)',
        message: `${err.message}. Choose a check-out date on or before ${formatDisplayDate(
          details.conflictingArrivalDate
        )} (${details.conflictingArrivalDate}), or move the guest to another available room.`,
      };
    }
    if (details.status && details.status !== 'AVAILABLE') {
      return {
        code,
        title: `Room Unavailable — ${details.status} (ROOM_UNAVAILABLE)`,
        message: `${err.message}. Select another AVAILABLE room or ask Housekeeping/Maintenance to clear room ${
          details.roomNumber || ''
        }.`,
      };
    }
    return {
      code,
      title: 'Room Unavailable (ROOM_UNAVAILABLE)',
      message: `${err.message}. Pick another clean AVAILABLE room or verify overlapping reservations.`,
    };
  }

  if (code === 'VALIDATION_ERROR') {
    if (Array.isArray(details.missingFields) && details.missingFields.length > 0) {
      const labels = details.missingFields.map((f: string) => MISSING_FIELD_LABELS[f] || f);
      return {
        code,
        title: 'Visitor Register Incomplete',
        message: `Please enter ${labels.join(', ')} for the primary guest before checking in.`,
      };
    }
    if (details.hotelToday && details.arrivalDate) {
      return {
        code,
        title: 'Early Check-In Approval Needed',
        message: `Scheduled arrival is ${formatDisplayDate(details.arrivalDate)} (today is ${formatDisplayDate(
          details.hotelToday
        )}). Request a Hotel Manager override with a written reason, or update the reservation arrival date.`,
      };
    }
    if (details.maxOccupancy) {
      return {
        code,
        title: 'Room Occupancy Exceeded',
        message: `${err.message}. Reduce guest count or upgrade to a larger room type.`,
      };
    }
    return {
      code,
      title: 'Validation Error',
      message: `${err.message}. Review the highlighted fields and try again.`,
    };
  }

  if (code === 'BALANCE_DUE') {
    const balanceFormatted = formatETB(details.balance ?? 0);
    return {
      code,
      title: 'Outstanding Folio Balance',
      message: `Remaining balance is ${balanceFormatted}. Record payment/refund across all open folios, or obtain a Hotel Manager override with a reason.`,
    };
  }

  if (code === 'FORBIDDEN') {
    return {
      code,
      title: 'Manager Approval Required',
      message: err.message || 'You do not have permission for this override action.',
    };
  }

  return {
    code,
    title: code ? code.replace(/_/g, ' ') : 'Front Desk Error',
    message: err.message || fallbackMessage,
  };
}
