import { todayInHotelTz } from './date';

/**
 * Generate a human-readable confirmation number.
 * Format: HMS-YYYYMMDD-XXXXX  e.g. HMS-20261007-A3F9K
 */
export function generateConfirmationNumber(timezone: string = 'Africa/Addis_Ababa'): string {
  const datePart = todayInHotelTz(timezone).replace(/-/g, '');
  const randomPart = Math.random().toString(36).toUpperCase().slice(2, 7);
  return `HMS-${datePart}-${randomPart}`;
}

/**
 * Generate a folio number.  Format: FOL-XXXXXXXX
 */
export function generateFolioNumber(): string {
  const randomPart = Math.random().toString(36).toUpperCase().slice(2, 10);
  return `FOL-${randomPart}`;
}

