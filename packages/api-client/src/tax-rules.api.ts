import { AxiosInstance } from 'axios';

export type TaxRuleCode = 'LODGING_TAX' | 'VAT' | 'SERVICE_CHARGE' | 'TOURISM_LEVY';
export type TaxAppliesTo = 'ROOM_ONLY' | 'ALL_CHARGES';

export interface TaxRuleItem {
  id: string;
  hotelId: string;
  code: TaxRuleCode | string;
  name: string;
  rate: number | string;
  appliesTo: TaxAppliesTo | string;
  baseIncludesPriorTaxes: boolean;
  sortOrder: number;
  isActive: boolean;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
}

export interface UpdateTaxRulePayload {
  name?: string;
  rate?: number;
  appliesTo?: TaxAppliesTo | string;
  baseIncludesPriorTaxes?: boolean;
  sortOrder?: number;
  isActive?: boolean;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
}

export const createTaxRulesApi = (client: AxiosInstance) => ({
  list: async (): Promise<TaxRuleItem[]> => {
    const res = await client.get('/tax-rules');
    return res.data?.data ?? res.data;
  },
  update: async (id: string, data: UpdateTaxRulePayload): Promise<TaxRuleItem> => {
    const res = await client.patch(`/tax-rules/${id}`, data);
    return res.data?.data ?? res.data;
  },
});
