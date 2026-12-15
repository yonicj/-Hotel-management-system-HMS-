import { ErrorCode } from '@ehms/types';
import { AppError } from '../../shared/utils/app-error';

export interface FiscalizeInput {
  invoiceId: string;
  fiscalReceiptNumber?: string | null;
  fiscalMachineId?: string | null;
  eInvoiceIrn?: string | null;
}

export interface FiscalizeResult {
  fiscalReceiptNumber: string | null;
  fiscalMachineId: string | null;
  eInvoiceIrn: string | null;
  provider: string;
}

export interface FiscalProvider {
  readonly name: string;
  recordFiscalReceipt(input: FiscalizeInput): Promise<FiscalizeResult>;
}

/**
 * ManualFiscalProvider: staff enter the fiscal machine receipt number manually.
 * E-invoicing external API integration is intentionally out of scope.
 */
export class ManualFiscalProvider implements FiscalProvider {
  readonly name = 'manual';

  async recordFiscalReceipt(input: FiscalizeInput): Promise<FiscalizeResult> {
    const fiscalReceiptNumber = input.fiscalReceiptNumber?.trim() || null;
    const fiscalMachineId = input.fiscalMachineId?.trim() || null;
    const eInvoiceIrn = input.eInvoiceIrn?.trim() || null;

    if (!fiscalReceiptNumber && !fiscalMachineId && !eInvoiceIrn) {
      throw new AppError(
        'At least one fiscal field (fiscalReceiptNumber, fiscalMachineId, or eInvoiceIrn) is required',
        400,
        ErrorCode.VALIDATION_ERROR
      );
    }

    return {
      fiscalReceiptNumber,
      fiscalMachineId,
      eInvoiceIrn,
      provider: this.name,
    };
  }
}

export const defaultFiscalProvider: FiscalProvider = new ManualFiscalProvider();
