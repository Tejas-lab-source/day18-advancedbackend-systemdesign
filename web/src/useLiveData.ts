import { useEffect, useState } from 'react';
import { get, type Booking, type BookingDetail, type Money, type Stock } from './api';

export type LiveData = {
  orchestratorUp: boolean;
  bookings: Booking[];
  detail?: BookingDetail;
  flights: Stock[];
  hotels: Stock[];
  money?: Money;
};

/**
 * Asks for new data every 400 ms. Simple polling also works while the orchestrator is dead:
 * its last known data stays on screen, and the other services still answer.
 */
export function useLiveData(selectedId: string | undefined): LiveData {
  const [data, setData] = useState<LiveData>({ orchestratorUp: true, bookings: [], flights: [], hotels: [] });

  useEffect(() => {
    let stopped = false;
    let timer: number;
    const refresh = async () => {
      const keepOld = () => undefined;
      const [bookings, detail, flights, hotels, money] = await Promise.all([
        get<Booking[]>('/api/bookings').catch(keepOld),
        selectedId ? get<BookingDetail>(`/api/bookings/${selectedId}`).catch(keepOld) : undefined,
        get<Stock[]>('/stats/flight').catch(keepOld),
        get<Stock[]>('/stats/hotel').catch(keepOld),
        get<Money>('/stats/payment').catch(keepOld),
      ]);
      if (stopped) return;
      setData((old) => ({
        orchestratorUp: bookings !== undefined,
        bookings: bookings ?? old.bookings,
        detail: detail ?? (old.detail?.id === selectedId ? old.detail : undefined),
        flights: flights ?? old.flights,
        hotels: hotels ?? old.hotels,
        money: money ?? old.money,
      }));
      timer = window.setTimeout(refresh, 400);
    };
    void refresh();
    return () => { stopped = true; clearTimeout(timer); };
  }, [selectedId]);

  return data;
}
