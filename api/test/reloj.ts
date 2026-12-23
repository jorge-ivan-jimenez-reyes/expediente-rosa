// Corre la suite con otra fecha, para cazar pruebas que caducan:
//   RELOJ=2028-01-01T12:00:00Z pnpm test
import { vi } from 'vitest';

if (process.env.RELOJ) vi.setSystemTime(new Date(process.env.RELOJ));
