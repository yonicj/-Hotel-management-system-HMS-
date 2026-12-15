-- CreateEnum
CREATE TYPE "FeeType" AS ENUM ('FIRST_NIGHT', 'PERCENT');

-- CreateEnum
CREATE TYPE "CashierShiftStatus" AS ENUM ('OPEN', 'CLOSED');

-- AlterTable
ALTER TABLE "hotels" ADD COLUMN     "cancellation_fee_taxable" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "cancellation_fee_type" "FeeType" NOT NULL DEFAULT 'FIRST_NIGHT',
ADD COLUMN     "cancellation_fee_value" DECIMAL(10,2) NOT NULL DEFAULT 100,
ADD COLUMN     "cancellation_free_hours" INTEGER NOT NULL DEFAULT 24,
ADD COLUMN     "no_show_fee_taxable" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "no_show_fee_type" "FeeType" NOT NULL DEFAULT 'FIRST_NIGHT',
ADD COLUMN     "no_show_fee_value" DECIMAL(10,2) NOT NULL DEFAULT 100;

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "cashier_shift_id" TEXT;

-- AlterTable
ALTER TABLE "refunds" ADD COLUMN     "cashier_shift_id" TEXT,
ADD COLUMN     "method" "PaymentMethod" NOT NULL DEFAULT 'CASH',
ADD COLUMN     "reference_number" TEXT;

-- CreateTable
CREATE TABLE "cashier_shifts" (
    "id" TEXT NOT NULL,
    "hotel_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "opened_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMPTZ,
    "opening_float" DECIMAL(12,2) NOT NULL,
    "expected_cash" DECIMAL(12,2),
    "actual_cash" DECIMAL(12,2),
    "variance" DECIMAL(12,2),
    "status" "CashierShiftStatus" NOT NULL DEFAULT 'OPEN',
    "notes" TEXT,

    CONSTRAINT "cashier_shifts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cashier_shifts_hotel_id_user_id_status_idx" ON "cashier_shifts"("hotel_id", "user_id", "status");

-- CreateIndex
CREATE INDEX "cashier_shifts_hotel_id_opened_at_idx" ON "cashier_shifts"("hotel_id", "opened_at");

-- CreateIndex
CREATE INDEX "payments_cashier_shift_id_idx" ON "payments"("cashier_shift_id");

-- CreateIndex
CREATE INDEX "payments_method_reference_number_idx" ON "payments"("method", "reference_number");

-- CreateIndex
CREATE INDEX "refunds_cashier_shift_id_idx" ON "refunds"("cashier_shift_id");

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_cashier_shift_id_fkey" FOREIGN KEY ("cashier_shift_id") REFERENCES "cashier_shifts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_cashier_shift_id_fkey" FOREIGN KEY ("cashier_shift_id") REFERENCES "cashier_shifts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cashier_shifts" ADD CONSTRAINT "cashier_shifts_hotel_id_fkey" FOREIGN KEY ("hotel_id") REFERENCES "hotels"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cashier_shifts" ADD CONSTRAINT "cashier_shifts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ============================================================================
-- Raw SQL Constraints & Triggers for cashier_shifts
-- ============================================================================

-- One open shift per user per hotel
CREATE UNIQUE INDEX "cashier_shifts_one_open_per_user_idx"
  ON "cashier_shifts" ("hotel_id", "user_id")
  WHERE "status" = 'OPEN';

-- Closed cashier shifts are immutable and shifts cannot be deleted
CREATE OR REPLACE FUNCTION prevent_closed_cashier_shift_modification()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Cashier shifts cannot be deleted';
  END IF;
  IF OLD.status = 'CLOSED' THEN
    RAISE EXCEPTION 'Closed cashier shifts are immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_cashier_shifts_immutable
BEFORE UPDATE OR DELETE ON "cashier_shifts"
FOR EACH ROW EXECUTE FUNCTION prevent_closed_cashier_shift_modification();
