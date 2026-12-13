import bcrypt from 'bcryptjs';
import request from 'supertest';
import {
  FolioStatus,
  GuestIdType,
  ReservationSource,
  ReservationStatus,
  RoomStatus,
  VipLevel,
} from '@prisma/client';
import { Role, ROLES } from '@ehms/config';
import { generateConfirmationNumber } from '@ehms/utils';
import { prisma } from '../../src/config/database';
import { createApp } from '../../src/app';

let factorySeq = 0;

function nextId(prefix = 't'): string {
  factorySeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${factorySeq}`;
}

export interface CreateUserOverrides {
  hotelId?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  password?: string;
  isActive?: boolean;
}

export async function createUser(role: Role | string, overrides: CreateUserOverrides = {}) {
  const hotel =
    overrides.hotelId
      ? await prisma.hotel.findUniqueOrThrow({ where: { id: overrides.hotelId } })
      : await prisma.hotel.findFirstOrThrow();

  const roleRecord = await prisma.role.findUnique({ where: { name: role } });
  if (!roleRecord) {
    throw new Error(`Role "${role}" not found. Did you call seedTestBaseline()?`);
  }

  const slug = role.toLowerCase().replace(/[^a-z0-9]/g, '');
  const unique = nextId('usr');
  const password = overrides.password ?? 'Test@1234';
  const passwordHash = await bcrypt.hash(password, 6);

  const user = await prisma.user.create({
    data: {
      hotelId: hotel.id,
      roleId: roleRecord.id,
      firstName: overrides.firstName ?? 'Test',
      lastName: overrides.lastName ?? role,
      email: overrides.email ?? `${slug}.${unique}@hms-test.local`,
      passwordHash,
      isActive: overrides.isActive ?? true,
    },
    include: { role: true },
  });

  return { ...user, plainPassword: password };
}

export interface LoginAsOptions {
  email?: string;
  password?: string;
  hotelId?: string;
  firstName?: string;
  lastName?: string;
}

/**
 * Ensures a user exists for `role`, authenticates via POST /api/auth/login,
 * and returns a valid JWT bearer token string.
 */
export async function loginAs(role: Role | string, options: LoginAsOptions = {}): Promise<string> {
  const password = options.password ?? 'Test@1234';
  let email = options.email;

  if (email) {
    const existing = await prisma.user.findUnique({ where: { email } });
    if (!existing) {
      const created = await createUser(role, {
        email,
        password,
        hotelId: options.hotelId,
        firstName: options.firstName,
        lastName: options.lastName,
      });
      email = created.email;
    }
  } else {
    const created = await createUser(role, {
      password,
      hotelId: options.hotelId,
      firstName: options.firstName,
      lastName: options.lastName,
    });
    email = created.email;
  }

  const app = createApp();
  const res = await request(app).post('/api/auth/login').send({ email, password });
  if (res.status !== 200 || !res.body?.data?.accessToken) {
    throw new Error(`loginAs("${role}") failed (${res.status}): ${JSON.stringify(res.body)}`);
  }

  return res.body.data.accessToken as string;
}

export interface CreateRoomOverrides {
  hotelId?: string;
  roomTypeId?: string;
  floorId?: string;
  roomNumber?: string;
  status?: RoomStatus;
  isSmoking?: boolean;
  notes?: string | null;
}

export async function createRoom(overrides: CreateRoomOverrides = {}) {
  const hotel =
    overrides.hotelId
      ? await prisma.hotel.findUniqueOrThrow({ where: { id: overrides.hotelId } })
      : await prisma.hotel.findFirstOrThrow();

  let floorId = overrides.floorId;
  if (!floorId) {
    let floor = await prisma.floor.findFirst({ where: { hotelId: hotel.id } });
    if (!floor) {
      floor = await prisma.floor.create({
        data: { hotelId: hotel.id, floorNumber: 1, name: 'Floor 1' },
      });
    }
    floorId = floor.id;
  }

  let roomTypeId = overrides.roomTypeId;
  if (!roomTypeId) {
    let roomType = await prisma.roomType.findFirst({ where: { hotelId: hotel.id } });
    if (!roomType) {
      roomType = await prisma.roomType.create({
        data: {
          hotelId: hotel.id,
          name: 'Standard Single',
          description: 'Default test room type',
          baseRate: 100,
          maxOccupancy: 2,
          amenities: ['WiFi'],
        },
      });
    }
    roomTypeId = roomType.id;
  }

  factorySeq += 1;
  const roomNumber = overrides.roomNumber ?? `T${100 + factorySeq}`;

  return prisma.room.create({
    data: {
      hotelId: hotel.id,
      roomTypeId,
      floorId,
      roomNumber,
      status: overrides.status ?? 'AVAILABLE',
      isSmoking: overrides.isSmoking ?? false,
      notes: overrides.notes ?? null,
    },
    include: { roomType: true, floor: true },
  });
}

export interface CreateGuestOverrides {
  firstName?: string;
  lastName?: string;
  phone?: string;
  email?: string | null;
  nationality?: string | null;
  idType?: GuestIdType | null;
  idNumber?: string | null;
  vipLevel?: VipLevel;
  notes?: string | null;
}

export async function createGuest(overrides: CreateGuestOverrides = {}) {
  const unique = nextId('gst');
  const phoneSeq = String(10000000 + factorySeq).slice(-8);

  return prisma.guest.create({
    data: {
      firstName: overrides.firstName ?? 'Abebe',
      lastName: overrides.lastName ?? `Bikila-${unique}`,
      phone: overrides.phone ?? `+2519${phoneSeq}`,
      email: 'email' in overrides ? overrides.email : `${unique}@guest-test.local`,
      nationality: overrides.nationality ?? 'Ethiopian',
      idType: 'idType' in overrides ? overrides.idType : 'PASSPORT',
      idNumber: 'idNumber' in overrides ? overrides.idNumber : `P-${unique.toUpperCase()}`,
      vipLevel: overrides.vipLevel ?? 'STANDARD',
      notes: overrides.notes ?? null,
    },
  });
}

export interface CreateReservationOverrides {
  hotelId?: string;
  roomTypeId?: string;
  roomId?: string | null;
  ratePlanId?: string | null;
  guestId?: string;
  createdBy?: string;
  checkInDate?: Date | string;
  checkOutDate?: Date | string;
  actualCheckIn?: Date | null;
  actualCheckOut?: Date | null;
  adults?: number;
  children?: number;
  status?: ReservationStatus;
  source?: ReservationSource;
  specialRequests?: string | null;
  totalAmount?: number;
  confirmationNumber?: string;
  withFolio?: boolean;
  folioStatus?: FolioStatus;
}

export async function createReservation(overrides: CreateReservationOverrides = {}) {
  const hotel =
    overrides.hotelId
      ? await prisma.hotel.findUniqueOrThrow({ where: { id: overrides.hotelId } })
      : await prisma.hotel.findFirstOrThrow();

  let roomId = 'roomId' in overrides ? overrides.roomId : undefined;
  let roomTypeId = overrides.roomTypeId;

  if (roomId && !roomTypeId) {
    const room = await prisma.room.findUniqueOrThrow({ where: { id: roomId } });
    roomTypeId = room.roomTypeId;
  }

  if (!roomTypeId) {
    if (roomId === undefined) {
      const room = await createRoom({ hotelId: hotel.id });
      roomId = room.id;
      roomTypeId = room.roomTypeId;
    } else {
      let rt = await prisma.roomType.findFirst({ where: { hotelId: hotel.id } });
      if (!rt) {
        rt = await prisma.roomType.create({
          data: {
            hotelId: hotel.id,
            name: 'Standard Single',
            description: 'Default test room type',
            baseRate: 100,
            maxOccupancy: 2,
          },
        });
      }
      roomTypeId = rt.id;
    }
  }

  let guestId = overrides.guestId;
  if (!guestId) {
    const guest = await createGuest();
    guestId = guest.id;
  }

  let createdBy = overrides.createdBy;
  if (!createdBy) {
    const existingUser = await prisma.user.findFirst({ where: { hotelId: hotel.id } });
    createdBy = existingUser ? existingUser.id : (await createUser(ROLES.RECEPTIONIST, { hotelId: hotel.id })).id;
  }

  const defaultCheckIn = new Date();
  defaultCheckIn.setUTCDate(defaultCheckIn.getUTCDate() + 10 + factorySeq * 4);
  const checkInStr = defaultCheckIn.toISOString().split('T')[0];

  const defaultCheckOut = new Date(defaultCheckIn);
  defaultCheckOut.setUTCDate(defaultCheckOut.getUTCDate() + 2);
  const checkOutStr = defaultCheckOut.toISOString().split('T')[0];

  const checkInDate =
    typeof overrides.checkInDate === 'string'
      ? new Date(overrides.checkInDate)
      : overrides.checkInDate ?? new Date(checkInStr);
  const checkOutDate =
    typeof overrides.checkOutDate === 'string'
      ? new Date(overrides.checkOutDate)
      : overrides.checkOutDate ?? new Date(checkOutStr);

  const confirmationNumber = overrides.confirmationNumber ?? generateConfirmationNumber();

  const reservation = await prisma.reservation.create({
    data: {
      hotelId: hotel.id,
      roomTypeId,
      roomId: roomId ?? null,
      ratePlanId: overrides.ratePlanId ?? null,
      confirmationNumber,
      checkInDate,
      checkOutDate,
      actualCheckIn: overrides.actualCheckIn ?? null,
      actualCheckOut: overrides.actualCheckOut ?? null,
      adults: overrides.adults ?? 1,
      children: overrides.children ?? 0,
      status: overrides.status ?? 'CONFIRMED',
      source: overrides.source ?? 'WALK_IN',
      specialRequests: overrides.specialRequests ?? null,
      totalAmount: overrides.totalAmount ?? 200,
      createdBy,
    },
  });

  await prisma.reservationGuest.create({
    data: {
      reservationId: reservation.id,
      guestId,
      isPrimary: true,
    },
  });

  if (overrides.withFolio !== false) {
    await prisma.folio.create({
      data: {
        reservationId: reservation.id,
        folioNumber: `FOL-${confirmationNumber}`,
        status: overrides.folioStatus ?? 'OPEN',
      },
    });
  }

  return prisma.reservation.findUniqueOrThrow({
    where: { id: reservation.id },
    include: {
      room: true,
      roomType: true,
      folios: true,
      reservationGuests: { include: { guest: true } },
    },
  });
}
