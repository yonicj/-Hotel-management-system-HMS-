-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ChargeType" ADD VALUE 'CANCELLATION_FEE';
ALTER TYPE "ChargeType" ADD VALUE 'NO_SHOW_FEE';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "NightAuditStatus" ADD VALUE 'FAILED';
ALTER TYPE "NightAuditStatus" ADD VALUE 'COMPLETED_WITH_ERRORS';

-- DropForeignKey
ALTER TABLE "housekeeping_tasks" DROP CONSTRAINT "housekeeping_tasks_assigned_to_fkey";

-- AlterTable
ALTER TABLE "audit_logs" ADD COLUMN     "hotel_id" TEXT,
ADD COLUMN     "ip" TEXT,
ADD COLUMN     "request_id" TEXT,
ADD COLUMN     "user_agent" TEXT;

-- AlterTable
ALTER TABLE "folio_charges" ADD COLUMN     "business_date" DATE,
ADD COLUMN     "parent_charge_id" TEXT,
ADD COLUMN     "posting_key" TEXT,
ADD COLUMN     "reverses_charge_id" TEXT;

-- AlterTable
ALTER TABLE "hotels" ADD COLUMN     "check_in_time" TEXT NOT NULL DEFAULT '14:00',
ADD COLUMN     "check_out_time" TEXT NOT NULL DEFAULT '12:00',
ADD COLUMN     "currency" TEXT NOT NULL DEFAULT 'ETB',
ADD COLUMN     "pending_hold_hours" INTEGER NOT NULL DEFAULT 24,
ADD COLUMN     "tax_inclusive_pricing" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "housekeeping_tasks" ALTER COLUMN "assigned_to" DROP NOT NULL;

-- AlterTable
ALTER TABLE "night_audit_logs" ADD COLUMN     "details" JSONB;

-- AlterTable
ALTER TABLE "reservations" ADD COLUMN     "cancel_reason" TEXT,
ADD COLUMN     "cancelled_at" TIMESTAMPTZ,
ADD COLUMN     "hold_expires_at" TIMESTAMPTZ;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "failed_login_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "locked_until" TIMESTAMPTZ,
ADD COLUMN     "must_change_password" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "audit_logs_hotel_id_created_at_idx" ON "audit_logs"("hotel_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "folio_charges_reverses_charge_id_key" ON "folio_charges"("reverses_charge_id");

-- CreateIndex
CREATE UNIQUE INDEX "folio_charges_posting_key_key" ON "folio_charges"("posting_key");

-- CreateIndex
CREATE INDEX "folio_charges_parent_charge_id_idx" ON "folio_charges"("parent_charge_id");

-- CreateIndex
CREATE UNIQUE INDEX "rooms_hotel_id_room_number_key" ON "rooms"("hotel_id", "room_number");

-- AddForeignKey
ALTER TABLE "folio_charges" ADD CONSTRAINT "folio_charges_reverses_charge_id_fkey" FOREIGN KEY ("reverses_charge_id") REFERENCES "folio_charges"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "folio_charges" ADD CONSTRAINT "folio_charges_parent_charge_id_fkey" FOREIGN KEY ("parent_charge_id") REFERENCES "folio_charges"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "housekeeping_tasks" ADD CONSTRAINT "housekeeping_tasks_assigned_to_fkey" FOREIGN KEY ("assigned_to") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ============================================================================
-- Raw SQL Patch (Items 10-13)
-- ============================================================================

-- 10. Rename reservation exclusion constraint to reservations_no_room_overlap
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'reservations'::regclass
      AND conname = 'no_overlapping_reservations'
  ) AND NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'reservations'::regclass
      AND conname = 'reservations_no_room_overlap'
  ) THEN
    ALTER TABLE "reservations"
      RENAME CONSTRAINT "no_overlapping_reservations" TO "reservations_no_room_overlap";
  END IF;
END $$;

-- 11. Financial CHECK constraints
ALTER TABLE "payments"
  ADD CONSTRAINT "payments_amount_positive" CHECK ("amount" > 0);

ALTER TABLE "refunds"
  ADD CONSTRAINT "refunds_amount_positive" CHECK ("amount" > 0);

ALTER TABLE "folio_charges"
  ADD CONSTRAINT "folio_charges_quantity_nonzero" CHECK ("quantity" <> 0);

-- 12. BEFORE UPDATE immutability triggers on payments, refunds, and folio_charges
CREATE OR REPLACE FUNCTION prevent_payment_refund_immutable_update()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.amount IS DISTINCT FROM OLD.amount
     OR NEW.folio_id IS DISTINCT FROM OLD.folio_id THEN
    RAISE EXCEPTION 'Cannot modify immutable financial columns on % table (status and metadata updates only)', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION prevent_folio_charge_immutable_update()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.amount IS DISTINCT FROM OLD.amount
     OR NEW.quantity IS DISTINCT FROM OLD.quantity
     OR NEW.unit_price IS DISTINCT FROM OLD.unit_price
     OR NEW.folio_id IS DISTINCT FROM OLD.folio_id
     OR NEW.charge_type IS DISTINCT FROM OLD.charge_type
     OR NEW.reverses_charge_id IS DISTINCT FROM OLD.reverses_charge_id
     OR NEW.posting_key IS DISTINCT FROM OLD.posting_key THEN
    RAISE EXCEPTION 'Cannot modify immutable financial columns on folio_charges table (status and metadata updates only)';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_payments_prevent_immutable_update
BEFORE UPDATE ON payments
FOR EACH ROW EXECUTE FUNCTION prevent_payment_refund_immutable_update();

CREATE TRIGGER trg_refunds_prevent_immutable_update
BEFORE UPDATE ON refunds
FOR EACH ROW EXECUTE FUNCTION prevent_payment_refund_immutable_update();

CREATE TRIGGER trg_folio_charges_prevent_immutable_update
BEFORE UPDATE ON folio_charges
FOR EACH ROW EXECUTE FUNCTION prevent_folio_charge_immutable_update();

-- 13. Partial index on reservations for active date-range lookups
CREATE INDEX "reservations_active_lookup_idx"
  ON "reservations" ("hotel_id", "room_id", "check_in_date", "check_out_date")
  WHERE "status" IN ('PENDING', 'CONFIRMED', 'CHECKED_IN');
