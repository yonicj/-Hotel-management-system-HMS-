-- CreateEnum
CREATE TYPE "TaxCode" AS ENUM ('LODGING_TAX', 'VAT', 'SERVICE_CHARGE', 'TOURISM_LEVY');

-- CreateEnum
CREATE TYPE "TaxAppliesTo" AS ENUM ('ROOM_ONLY', 'ALL_CHARGES');

-- AlterTable
ALTER TABLE "folio_charges" ADD COLUMN     "taxable" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "tax_rules" (
    "id" TEXT NOT NULL,
    "hotel_id" TEXT NOT NULL,
    "code" "TaxCode" NOT NULL,
    "name" TEXT NOT NULL,
    "rate" DECIMAL(6,4) NOT NULL,
    "applies_to" "TaxAppliesTo" NOT NULL,
    "base_includes_prior_taxes" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "effective_from" DATE,
    "effective_to" DATE,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "tax_rules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "tax_rules_hotel_id_is_active_sort_order_idx" ON "tax_rules"("hotel_id", "is_active", "sort_order");

-- CreateIndex
CREATE INDEX "tax_rules_hotel_id_code_idx" ON "tax_rules"("hotel_id", "code");

-- AddForeignKey
ALTER TABLE "tax_rules" ADD CONSTRAINT "tax_rules_hotel_id_fkey" FOREIGN KEY ("hotel_id") REFERENCES "hotels"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

