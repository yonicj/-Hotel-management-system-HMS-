-- AlterEnum
ALTER TYPE "ServiceOrderStatus" ADD VALUE 'POSTED';

-- AlterTable
ALTER TABLE "service_orders" ADD COLUMN     "cancel_reason" TEXT,
ADD COLUMN     "cancelled_at" TIMESTAMPTZ,
ADD COLUMN     "folio_charge_id" TEXT;

-- AlterTable
ALTER TABLE "services" ADD COLUMN     "is_taxable" BOOLEAN NOT NULL DEFAULT true;

-- CreateIndex
CREATE UNIQUE INDEX "service_orders_folio_charge_id_key" ON "service_orders"("folio_charge_id");

-- AddForeignKey
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_folio_charge_id_fkey" FOREIGN KEY ("folio_charge_id") REFERENCES "folio_charges"("id") ON DELETE SET NULL ON UPDATE CASCADE;
