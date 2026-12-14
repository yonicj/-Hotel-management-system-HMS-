import { z } from 'zod';

export const companionGuestInputSchema = z
  .object({
    guestId: z.string().uuid().optional(),
    firstName: z.string().min(1).optional(),
    lastName: z.string().min(1).optional(),
    phone: z.string().min(1).optional(),
    email: z.string().email().nullable().optional().or(z.literal('')),
    nationality: z.string().optional(),
    idType: z.enum(['PASSPORT', 'NATIONAL_ID', 'DRIVING_LICENSE']).optional(),
    idNumber: z.string().optional(),
    address: z.string().optional(),
    vipLevel: z.enum(['STANDARD', 'SILVER', 'GOLD', 'PLATINUM']).optional(),
  })
  .refine(
    (data) => Boolean(data.guestId) || Boolean(data.firstName && data.lastName && data.phone),
    {
      message: 'Companion guest requires either guestId or firstName, lastName, and phone',
    }
  );

export const checkInSchema = z.object({
  roomId: z.string().uuid().optional(),
  overrideEarlyCheckIn: z.boolean().optional().default(false),
  overrideReason: z.string().optional(),
  companions: z.array(companionGuestInputSchema).optional(),
  companionGuestIds: z.array(z.string().uuid()).optional(),
});

export const walkInCheckInSchema = z
  .object({
    guestId: z.string().uuid().optional(),
    guest: z
      .object({
        firstName: z.string().min(1, 'First name is required'),
        lastName: z.string().min(1, 'Last name is required'),
        phone: z.string().min(1, 'Phone is required'),
        email: z.string().email().nullable().optional().or(z.literal('')),
        nationality: z.string().optional(),
        idType: z.enum(['PASSPORT', 'NATIONAL_ID', 'DRIVING_LICENSE']).optional(),
        idNumber: z.string().optional(),
        address: z.string().optional(),
        vipLevel: z.enum(['STANDARD', 'SILVER', 'GOLD', 'PLATINUM']).optional(),
      })
      .optional(),
    companions: z.array(companionGuestInputSchema).optional(),
    companionGuestIds: z.array(z.string().uuid()).optional(),
    roomTypeId: z.string().uuid('Room type ID is required'),
    roomId: z.string().uuid('Room ID is required'),
    checkOutDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Valid check-out date (YYYY-MM-DD) is required'),
    ratePlanId: z.string().uuid().nullable().optional(),
    adults: z.number().int().min(1).default(1),
    children: z.number().int().min(0).default(0),
    specialRequests: z.string().nullable().optional(),
  })
  .refine((data) => Boolean(data.guestId || data.guest), {
    message: 'Either guestId or guest details must be provided',
    path: ['guest'],
  });

export const checkOutSchema = z.object({
  overrideBalance: z.boolean().optional().default(false),
  overrideReason: z.string().optional(),
});

export const frontDeskListQuerySchema = z.object({
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Valid date (YYYY-MM-DD) is required')
    .optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const extendStaySchema = z.object({
  newCheckOutDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Valid new check-out date (YYYY-MM-DD) is required'),
});

export const shortenStaySchema = z.object({
  newCheckOutDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Valid new check-out date (YYYY-MM-DD) is required'),
  reason: z.string().optional(),
});

export const moveRoomSchema = z.object({
  toRoomId: z.string().uuid('Valid target room ID is required'),
  reason: z.string().trim().min(1, 'Reason for room move is required'),
  keepOldRate: z.boolean().optional().default(false),
  keepOldRateReason: z.string().optional(),
  overrideReason: z.string().optional(),
});

export const undoCheckInSchema = z.object({
  reason: z.string().optional(),
});

export type CompanionGuestInput = z.infer<typeof companionGuestInputSchema>;
export type CheckInInput = z.infer<typeof checkInSchema>;
export type WalkInCheckInInput = z.infer<typeof walkInCheckInSchema>;
export type CheckOutInput = z.infer<typeof checkOutSchema>;
export type ExtendStayInput = z.infer<typeof extendStaySchema>;
export type ShortenStayInput = z.infer<typeof shortenStaySchema>;
export type MoveRoomInput = z.infer<typeof moveRoomSchema>;
export type UndoCheckInInput = z.infer<typeof undoCheckInSchema>;
