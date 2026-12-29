// Starts ONE service. Usage: node src/services/main.ts flight|hotel|payment
import { listen } from '../shared/server.ts';
import { createInventoryApp } from './inventory.ts';
import { createPaymentApp } from './payment.ts';
import { FLIGHT_STOCK, HOTEL_STOCK } from './stock.ts';

const name = process.argv[2];
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is not set');

const starters = {
  flight: () => createInventoryApp({ tag: 'FLIGHT', databaseUrl, canReleaseConfirmed: false, stock: FLIGHT_STOCK }),
  hotel: () => createInventoryApp({ tag: 'HOTEL', databaseUrl, canReleaseConfirmed: true, stock: HOTEL_STOCK }),
  payment: () => createPaymentApp(databaseUrl),
};
if (name !== 'flight' && name !== 'hotel' && name !== 'payment') {
  throw new Error('Usage: node src/services/main.ts flight|hotel|payment');
}
await listen(await starters[name](), name.toUpperCase(), Number(process.env.PORT ?? 4000));
