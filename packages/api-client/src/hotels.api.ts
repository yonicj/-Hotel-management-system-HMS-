import { AxiosInstance } from 'axios';

export type CancellationOrNoShowFeeType = 'FIRST_NIGHT' | 'PERCENT';

export interface HotelProfile {
  id: string;
  name: string;
  address: string;
  city: string;
  country: string;
  phone: string;
  email: string;
  timezone: string;
  currency: string;
  taxInclusivePricing: boolean;
  requireFiscalReceiptBeforeCheckout: boolean;
  cancellationFreeHours: number;
  cancellationFeeType: CancellationOrNoShowFeeType | string;
  cancellationFeeValue: number | string;
  cancellationFeeTaxable: boolean;
  noShowFeeType: CancellationOrNoShowFeeType | string;
  noShowFeeValue: number | string;
  noShowFeeTaxable: boolean;
  checkInTime: string;
  checkOutTime: string;
  pendingHoldHours: number;
  goLiveDate?: string | null;
}

export type UpdateHotelPayload = Partial<{
  name: string;
  address: string;
  city: string;
  country: string;
  phone: string;
  email: string;
  timezone: string;
  currency: string;
  taxInclusivePricing: boolean;
  requireFiscalReceiptBeforeCheckout: boolean;
  cancellationFreeHours: number;
  cancellationFeeType: CancellationOrNoShowFeeType | string;
  cancellationFeeValue: number;
  cancellationFeeTaxable: boolean;
  noShowFeeType: CancellationOrNoShowFeeType | string;
  noShowFeeValue: number;
  noShowFeeTaxable: boolean;
  checkInTime: string;
  checkOutTime: string;
  pendingHoldHours: number;
  goLiveDate: string | null;
}>;

export const createHotelsApi = (client: AxiosInstance) => ({
  getMyHotel: async (): Promise<HotelProfile> => {
    const res = await client.get('/hotel');
    return res.data?.data ?? res.data;
  },
  updateMyHotel: async (data: UpdateHotelPayload): Promise<HotelProfile> => {
    const res = await client.patch('/hotel', data);
    return res.data?.data ?? res.data;
  },
});
