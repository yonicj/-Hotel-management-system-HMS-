/**
 * Format a Date or YYYY-MM-DD string as a calendar YYYY-MM-DD string (UTC).
 */
export function formatDateOnly(date: string | Date): string {
  if (typeof date === 'string') {
    const match = date.match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) return match[1];
  }
  const d = new Date(date);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
    d.getUTCDate()
  ).padStart(2, '0')}`;
}

/**
 * Get today's calendar date (YYYY-MM-DD) in the given IANA timezone (via Intl).
 * Defaults to 'Africa/Addis_Ababa'.
 */
export function todayInHotelTz(
  timezone: string = 'Africa/Addis_Ababa',
  referenceDate: Date = new Date()
): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(referenceDate);

  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;

  return `${year}-${month}-${day}`;
}

/**
 * Calculate the exact number of calendar nights between two dates (b - a).
 */
export function nightsBetween(a: string | Date, b: string | Date): number {
  const aStr = formatDateOnly(a);
  const bStr = formatDateOnly(b);
  const [ay, am, ad] = aStr.split('-').map(Number);
  const [by, bm, bd] = bStr.split('-').map(Number);
  const startUtc = Date.UTC(ay, am - 1, ad);
  const endUtc = Date.UTC(by, bm - 1, bd);
  return Math.round((endUtc - startUtc) / (1000 * 60 * 60 * 24));
}

/**
 * Add (or subtract) integer calendar days to a YYYY-MM-DD string or Date.
 */
export function addCalendarDays(date: string | Date, days: number): string {
  const dateStr = formatDateOnly(date);
  const [y, m, d] = dateStr.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d + days));
  return formatDateOnly(utc);
}

/**
 * Enumerate every night's calendar date (YYYY-MM-DD) from checkIn (inclusive)
 * up to checkOut (exclusive): [checkIn, checkOut).
 */
export function eachNightDate(checkIn: string | Date, checkOut: string | Date): string[] {
  const total = nightsBetween(checkIn, checkOut);
  if (total <= 0) return [];
  const startStr = formatDateOnly(checkIn);
  const dates: string[] = [];
  for (let i = 0; i < total; i += 1) {
    dates.push(addCalendarDays(startStr, i));
  }
  return dates;
}

/**
 * Calculate number of nights between two date strings (YYYY-MM-DD).
 */
export function calculateNights(checkIn: string | Date, checkOut: string | Date): number {
  return nightsBetween(checkIn, checkOut);
}

/**
 * Get today's date as a YYYY-MM-DD string in hotel timezone (defaults to Africa/Addis_Ababa).
 */
export function today(timezone: string = 'Africa/Addis_Ababa'): string {
  return todayInHotelTz(timezone);
}

/**
 * Format a date for display: "Mon, 07 Oct 2026"
 */
export function formatDisplayDate(date: string | Date): string {
  return new Date(date).toLocaleDateString('en-GB', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

/**
 * Format a datetime for display including time.
 */
export function formatDisplayDateTime(date: string | Date): string {
  return new Date(date).toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

