import { prisma } from '../../config/database';
import { AppError } from '../../shared/utils/app-error';
import { ErrorCode } from '@ehms/types';
import { nightsBetween, eachNightDate, formatDateOnly, Decimal, roundMoney } from '@ehms/utils';
import { CreateRatePlanInput } from './rate-plans.schema';

export async function getRatePlans(hotelId: string) {
  return prisma.ratePlan.findMany({
    where: { hotelId },
    include: { roomType: true },
    orderBy: { startDate: 'asc' },
  });
}

export async function createRatePlan(hotelId: string, input: CreateRatePlanInput) {
  const roomType = await prisma.roomType.findFirst({
    where: { id: input.roomTypeId, hotelId },
    select: { id: true },
  });
  if (!roomType) {
    throw new AppError('Room type not found', 404, ErrorCode.NOT_FOUND);
  }

  return prisma.ratePlan.create({
    data: {
      ...input,
      hotelId,
      rate: roundMoney(new Decimal(input.rate)),
      startDate: new Date(input.startDate),
      endDate: new Date(input.endDate),
    } as any,
    include: { roomType: true },
  });
}

export async function updateRatePlan(
  id: string,
  hotelId: string,
  input: Partial<CreateRatePlanInput>
) {
  const rp = await prisma.ratePlan.findFirst({ where: { id, hotelId } });
  if (!rp) throw new AppError('Rate plan not found', 404, ErrorCode.NOT_FOUND);
  const data: any = { ...input };
  if (input.rate !== undefined) {
    data.rate = roundMoney(new Decimal(input.rate));
  }
  if (input.startDate !== undefined) {
    data.startDate = new Date(input.startDate);
  }
  if (input.endDate !== undefined) {
    data.endDate = new Date(input.endDate);
  }
  return prisma.ratePlan.update({
    where: { id },
    data,
    include: { roomType: true },
  });
}

export async function getNightlyRateForDate(
  db: any,
  opts: { hotelId?: string; roomTypeId: string; ratePlanId?: string | null },
  businessDate: string | Date,
  cachedRoomType?: any
) {
  const dateStr = formatDateOnly(businessDate);
  const targetDate = new Date(`${dateStr}T00:00:00.000Z`);

  const roomType =
    cachedRoomType ||
    (await db.roomType.findFirst({
      where: opts.hotelId ? { id: opts.roomTypeId, hotelId: opts.hotelId } : { id: opts.roomTypeId },
    }));
  if (!roomType) throw new AppError('Room type not found', 404, ErrorCode.NOT_FOUND);

  let applicablePlan: any = null;

  if (opts.ratePlanId) {
    applicablePlan = await db.ratePlan.findFirst({
      where: {
        id: opts.ratePlanId,
        hotelId: roomType.hotelId,
        roomTypeId: opts.roomTypeId,
        isActive: true,
        startDate: { lte: targetDate },
        endDate: { gte: targetDate },
      },
    });
  }

  if (!applicablePlan) {
    applicablePlan = await db.ratePlan.findFirst({
      where: {
        roomTypeId: opts.roomTypeId,
        hotelId: roomType.hotelId,
        isActive: true,
        startDate: { lte: targetDate },
        endDate: { gte: targetDate },
      },
      orderBy: { rate: 'asc' },
    });
  }

  const rateDecimal = new Decimal(
    applicablePlan ? applicablePlan.rate.toString() : roomType.baseRate.toString()
  );

  return {
    rateDecimal,
    ratePlan: applicablePlan,
    roomType,
  };
}

export async function computeRate(
  roomTypeId: string,
  checkIn: string,
  checkOut: string,
  db: any = prisma,
  hotelId?: string
) {
  const nights = nightsBetween(checkIn, checkOut);
  const roomType = await db.roomType.findFirst({
    where: hotelId ? { id: roomTypeId, hotelId } : { id: roomTypeId },
  });
  if (!roomType) throw new AppError('Room type not found', 404, ErrorCode.NOT_FOUND);

  const nightDates = eachNightDate(checkIn, checkOut);
  let totalAmountDecimal = new Decimal(0);
  let primaryPlan: any = null;

  for (let i = 0; i < nightDates.length; i += 1) {
    const { rateDecimal, ratePlan } = await getNightlyRateForDate(
      db,
      { hotelId: roomType.hotelId, roomTypeId },
      nightDates[i],
      roomType
    );
    if (i === 0) primaryPlan = ratePlan;
    totalAmountDecimal = totalAmountDecimal.plus(rateDecimal);
  }

  const ratePerNightDecimal =
    nights > 0
      ? totalAmountDecimal.dividedBy(nights)
      : new Decimal(roomType.baseRate.toString());

  return {
    nights,
    ratePerNight: roundMoney(ratePerNightDecimal),
    totalAmount: roundMoney(totalAmountDecimal),
    ratePlan: primaryPlan,
  };
}
