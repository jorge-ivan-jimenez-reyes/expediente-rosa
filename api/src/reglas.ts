// La única regla que decide si un estudio entra a seguimiento. La usan /sync y la captura de
// patología; los clientes solo sugieren. Los casos están en contrato/casos-seguimiento.json.
// Cuánto dura cada plazo lo dice la organización (`reglas.plazos`); '15-dias' y '6-meses' son los nombres
// que usan los casos. Nada de esto está validado hasta que la organización diga `reglas.validadas: true`.
//   BI-RADS 4 o 5, resultado anormal, Bethesda que no sea negativa o conducta «referencia» → 15 días
//   BI-RADS 3 o conducta «evaluacion-6-meses» → 6 meses
//   BI-RADS 0 → incompleto y sin plazo: el plazo lo tiene que definir quien responde por la parte médica
import type { Organizacion } from './organizacion';
import { clave } from './texto';

export const BETHESDA = ['Negativa', 'ASC-US', 'ASC-H', 'LSIL', 'HSIL', 'AGC', 'Carcinoma'] as const;
export type Seguimiento = { plazo: '15-dias' | '6-meses'; motivo: string };
type Datos = { tipo?: string; resultado: 'normal' | 'anormal' | 'pendiente'; clasificacion?: string; conducta?: string };

const birads = (c = '') => c.match(/bi-?rads\s*:?\s*([0-6])/i)?.[1];
export const estaIncompleto = (e: Pick<Datos, 'clasificacion'>) => birads(e.clasificacion) === '0';

/** La categoría de Bethesda si pide seguimiento, sin el prefijo; null si es negativa o no es Bethesda. */
function bethesdaAnormal(e: Datos): string | null {
  const c = e.clasificacion ?? '';
  if (birads(c)) return null;
  const categoria = c.replace(/^\s*bethesda\s*:?\s*/i, '').trim();
  if (!categoria || /^(negativ|nilm)/.test(clave(categoria))) return null;
  if (/\b(asc-?us|asc-?h|lsil|hsil|agc|carcinoma)\b/i.test(categoria)) return categoria;
  // Un texto que no conocemos en un papanicolaou ya leído («insatisfactoria») no se da por negativo.
  return e.tipo === 'papanicolaou' && e.resultado !== 'pendiente' ? categoria : null;
}

export function decidirSeguimiento(e: Datos): Seguimiento | null {
  const b = birads(e.clasificacion), bethesda = bethesdaAnormal(e);
  if (b === '4' || b === '5') return { plazo: '15-dias', motivo: `BI-RADS ${b}` };
  if (bethesda) return { plazo: '15-dias', motivo: `Bethesda ${bethesda}` };
  if (e.resultado === 'anormal') return { plazo: '15-dias', motivo: 'resultado anormal' };
  if (e.conducta === 'referencia') return { plazo: '15-dias', motivo: 'referencia' };
  if (b === '3') return { plazo: '6-meses', motivo: 'BI-RADS 3' };
  if (e.conducta === 'evaluacion-6-meses') return { plazo: '6-meses', motivo: 'evaluación a 6 meses' };
  return null;
}

/** Fecha límite en epoch ms, contada desde `base`. */
export function limiteDe(regla: Seguimiento, base: number, plazos: Organizacion['reglas']['plazos']): number {
  if (regla.plazo === '15-dias') return base + plazos.prioritarioDias * 24 * 60 * 60 * 1000;
  const d = new Date(base);
  d.setUTCMonth(d.getUTCMonth() + plazos.controlMeses);
  return d.getTime();
}
