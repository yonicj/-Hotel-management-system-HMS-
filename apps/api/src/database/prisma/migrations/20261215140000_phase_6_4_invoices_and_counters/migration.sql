-- CreateEnum
CREATE TYPE "InvoiceType" AS ENUM ('INVOICE', 'CREDIT_NOTE');

-- AlterTable
ALTER TABLE "folio_charges" ADD COLUMN     "tax_code" "TaxCode";

-- AlterTable
ALTER TABLE "hotels" ADD COLUMN     "require_fiscal_receipt_before_checkout" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "invoices" (
    "id" TEXT NOT NULL,
    "hotel_id" TEXT NOT NULL,
    "folio_id" TEXT NOT NULL,
    "reservation_id" TEXT NOT NULL,
    "guest_id" TEXT NOT NULL,
    "invoice_number" TEXT NOT NULL,
    "type" "InvoiceType" NOT NULL,
    "related_invoice_id" TEXT,
    "reason" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'ETB',
    "subtotal" DECIMAL(12,2) NOT NULL,
    "lodging_tax_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "vat_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "other_tax_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "total_amount" DECIMAL(12,2) NOT NULL,
    "buyer_name" TEXT NOT NULL,
    "buyer_tin" TEXT,
    "fiscal_receipt_number" TEXT,
    "fiscal_machine_id" TEXT,
    "e_invoice_irn" TEXT,
    "issued_by" TEXT NOT NULL,
    "issued_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_lines" (
    "id" TEXT NOT NULL,
    "invoice_id" TEXT NOT NULL,
    "source_charge_id" TEXT,
    "credited_line_id" TEXT,
    "description" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "unit_price" DECIMAL(10,2) NOT NULL,
    "net_amount" DECIMAL(12,2) NOT NULL,
    "tax_code" TEXT,
    "tax_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "business_date" DATE,

    CONSTRAINT "invoice_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_counters" (
    "id" TEXT NOT NULL,
    "hotel_id" TEXT NOT NULL,
    "series" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "last_number" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "invoice_counters_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "invoices_invoice_number_key" ON "invoices"("invoice_number");

-- CreateIndex
CREATE INDEX "invoices_hotel_id_issued_at_idx" ON "invoices"("hotel_id", "issued_at");

-- CreateIndex
CREATE INDEX "invoices_folio_id_idx" ON "invoices"("folio_id");

-- CreateIndex
CREATE INDEX "invoices_guest_id_idx" ON "invoices"("guest_id");

-- CreateIndex
CREATE INDEX "invoices_related_invoice_id_idx" ON "invoices"("related_invoice_id");

-- CreateIndex
CREATE INDEX "invoice_lines_invoice_id_idx" ON "invoice_lines"("invoice_id");

-- CreateIndex
CREATE INDEX "invoice_lines_credited_line_id_idx" ON "invoice_lines"("credited_line_id");

-- CreateIndex
CREATE UNIQUE INDEX "invoice_counters_hotel_id_series_year_key" ON "invoice_counters"("hotel_id", "series", "year");

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_hotel_id_fkey" FOREIGN KEY ("hotel_id") REFERENCES "hotels"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_folio_id_fkey" FOREIGN KEY ("folio_id") REFERENCES "folios"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "reservations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_guest_id_fkey" FOREIGN KEY ("guest_id") REFERENCES "guests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_issued_by_fkey" FOREIGN KEY ("issued_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_related_invoice_id_fkey" FOREIGN KEY ("related_invoice_id") REFERENCES "invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_counters" ADD CONSTRAINT "invoice_counters_hotel_id_fkey" FOREIGN KEY ("hotel_id") REFERENCES "hotels"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ============================================================================
-- Raw SQL Immutability Triggers for invoices and invoice_lines
-- ============================================================================

CREATE OR REPLACE FUNCTION prevent_invoice_lines_modification()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Invoice lines are immutable; updates and deletes are forbidden';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_invoice_lines_immutable
BEFORE UPDATE OR DELETE ON "invoice_lines"
FOR EACH ROW EXECUTE FUNCTION prevent_invoice_lines_modification();

CREATE OR REPLACE FUNCTION prevent_invoice_delete()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Invoices cannot be deleted. Issue a credit note instead.';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_invoices_prevent_delete
BEFORE DELETE ON "invoices"
FOR EACH ROW EXECUTE FUNCTION prevent_invoice_delete();

CREATE OR REPLACE FUNCTION prevent_invoice_immutable_update()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.hotel_id IS DISTINCT FROM OLD.hotel_id
     OR NEW.folio_id IS DISTINCT FROM OLD.folio_id
     OR NEW.reservation_id IS DISTINCT FROM OLD.reservation_id
     OR NEW.guest_id IS DISTINCT FROM OLD.guest_id
     OR NEW.invoice_number IS DISTINCT FROM OLD.invoice_number
     OR NEW.type IS DISTINCT FROM OLD.type
     OR NEW.related_invoice_id IS DISTINCT FROM OLD.related_invoice_id
     OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.currency IS DISTINCT FROM OLD.currency
     OR NEW.subtotal IS DISTINCT FROM OLD.subtotal
     OR NEW.lodging_tax_amount IS DISTINCT FROM OLD.lodging_tax_amount
     OR NEW.vat_amount IS DISTINCT FROM OLD.vat_amount
     OR NEW.other_tax_amount IS DISTINCT FROM OLD.other_tax_amount
     OR NEW.total_amount IS DISTINCT FROM OLD.total_amount
     OR NEW.buyer_name IS DISTINCT FROM OLD.buyer_name
     OR NEW.buyer_tin IS DISTINCT FROM OLD.buyer_tin
     OR NEW.issued_by IS DISTINCT FROM OLD.issued_by
     OR NEW.issued_at IS DISTINCT FROM OLD.issued_at THEN
    RAISE EXCEPTION 'Invoices are immutable; non-fiscal columns cannot be modified';
  END IF;

  IF OLD.fiscal_receipt_number IS NOT NULL AND NEW.fiscal_receipt_number IS DISTINCT FROM OLD.fiscal_receipt_number THEN
    RAISE EXCEPTION 'Fiscal field fiscal_receipt_number can only be set once';
  END IF;

  IF OLD.fiscal_machine_id IS NOT NULL AND NEW.fiscal_machine_id IS DISTINCT FROM OLD.fiscal_machine_id THEN
    RAISE EXCEPTION 'Fiscal field fiscal_machine_id can only be set once';
  END IF;

  IF OLD.e_invoice_irn IS NOT NULL AND NEW.e_invoice_irn IS DISTINCT FROM OLD.e_invoice_irn THEN
    RAISE EXCEPTION 'Fiscal field e_invoice_irn can only be set once';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_invoices_prevent_immutable_update
BEFORE UPDATE ON "invoices"
FOR EACH ROW EXECUTE FUNCTION prevent_invoice_immutable_update();
