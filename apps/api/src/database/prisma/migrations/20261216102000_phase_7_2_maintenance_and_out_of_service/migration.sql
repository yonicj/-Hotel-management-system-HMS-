-- AlterTable
ALTER TABLE "maintenance_reports" ADD COLUMN     "blocks_room" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "previous_room_status" "RoomStatus",
ADD COLUMN     "resolution_notes" TEXT;

-- AlterTable
ALTER TABLE "rooms" ADD COLUMN     "expected_back_date" DATE,
ADD COLUMN     "out_of_service_reason" TEXT;
