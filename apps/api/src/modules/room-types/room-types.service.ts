import { prisma } from '../../config/database';
import { AppError } from '../../shared/utils/app-error';
import { CreateRoomTypeInput, UpdateRoomTypeInput } from './room-types.schema';

export async function getRoomTypes(hotelId: string) {
  return prisma.roomType.findMany({ where: { hotelId }, orderBy: { name: 'asc' } });
}

export async function getRoomTypeById(id: string, hotelId: string) {
  const rt = await prisma.roomType.findFirst({ where: { id, hotelId } });
  if (!rt) throw new AppError('Room type not found', 404);
  return rt;
}

export async function createRoomType(hotelId: string, input: CreateRoomTypeInput) {
  return prisma.roomType.create({
    data: { ...input, hotelId, amenities: input.amenities ?? [] } as any,
  });
}

export async function updateRoomType(id: string, hotelId: string, input: UpdateRoomTypeInput) {
  await getRoomTypeById(id, hotelId);
  return prisma.roomType.update({ where: { id }, data: input as any });
}

export async function deleteRoomType(id: string, hotelId: string) {
  await getRoomTypeById(id, hotelId);
  await prisma.roomType.delete({ where: { id } });
}
