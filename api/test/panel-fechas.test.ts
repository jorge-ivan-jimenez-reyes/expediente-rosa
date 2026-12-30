// El panel no tiene build ni exporta nada: se toman de app.js los tramos que leen fechas.
// Una fecha ilegible que llega de la API se dice («fecha inválida») y no tumba la pantalla.
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';

const fuente = readFileSync(new URL('../../panel/app.js', import.meta.url), 'utf8');
const tramo = (desde: string, hasta: string) => {
  const a = fuente.indexOf(desde), b = fuente.indexOf(hasta, a);
  if (a < 0 || b < a) throw new Error(`panel/app.js cambió: no se encontró el tramo «${desde}»`);
  return fuente.slice(a, b);
};
type Fechas = Record<'fechaCorta' | 'hora' | 'diaDe' | 'cuando' | 'faltan' | 'fechaLarga' | 'diaLargo', (v: unknown) => string> & {
  edadDe: (v: unknown) => number | null; partesFecha: (v: unknown) => Record<string, string>; comunidadDe: (v: unknown) => string;
};
const f = new Function(`
  const n = (x) => String(x ?? 0);
  ${tramo("const TZ = 'America/Mexico_City'", 'const plural')}
  const plural = (k, uno, varios) => k + ' ' + (k === 1 ? uno : varios);
  ${tramo('const fechaDia = ', 'async function vistaJornadas')}
  ${tramo('const fechaLarga = ', '\n')}
  ${tramo('const diaLargo = ', '\n')}
  return { fechaCorta, hora, diaDe, cuando, edadDe, comunidadDe, partesFecha, faltan, fechaLarga, diaLargo };
`)() as Fechas;

const MALAS = [undefined, null, '', 'no-es-fecha', '2026-99-99', '2026-13-45T25:61:00Z', 0, 12345, {}, [], NaN];

describe('fechas del panel: un valor ilegible no truena', () => {
  it.each(['fechaCorta', 'hora', 'diaDe', 'cuando', 'faltan', 'fechaLarga', 'diaLargo'] as const)('%s dice «fecha inválida»', (nombre) => {
    for (const mala of MALAS) expect(f[nombre](mala).toLowerCase(), `${nombre}(${JSON.stringify(mala)})`).toBe('fecha inválida');
  });
  it('edadDe y partesFecha tampoco truenan', () => {
    for (const mala of MALAS) {
      expect(f.edadDe(mala)).toBeNull();
      expect(() => f.partesFecha(mala)).not.toThrow();
    }
  });
  it('las fechas buenas se siguen leyendo igual', () => {
    expect(f.fechaCorta('2026-11-17')).toBe('17 nov');
    expect(f.fechaCorta('2026-11-17T10:25:39.000Z')).toBe('17 nov');
    expect(f.hora('2026-11-17T10:25:39.000Z')).toBe('04:25');
    expect(f.diaDe('2026-11-17T03:00:00.000Z')).toBe('2026-11-16');
    expect(f.diaLargo('2026-11-17')).toBe('martes, 17 de noviembre');
    expect(f.fechaLarga('2026-11-17')).toBe('17 nov 2026');
    expect(f.edadDe('1980-01-01')).toBeGreaterThan(40);
  });
});

describe('comunidad sin nombre', () => {
  it('vacía, de espacios o ausente se dice «Sin comunidad»', () => {
    for (const c of ['', '   ', null, undefined]) expect(f.comunidadDe(c)).toBe('Sin comunidad');
    expect(f.comunidadDe(' Huejuquilla ')).toBe('Huejuquilla');
  });
});
