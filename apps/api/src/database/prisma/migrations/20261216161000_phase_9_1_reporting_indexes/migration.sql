-- CreateIndex
CREATE INDEX "folio_charges_business_date_charge_type_idx" ON "folio_charges"("business_date", "charge_type");

-- CreateIndex
CREATE INDEX "payments_status_processed_at_idx" ON "payments"("status", "processed_at");
