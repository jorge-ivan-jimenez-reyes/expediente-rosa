// `edad` es la que tenía el día `edadEn`, no la de hoy. Los casos están en contrato/casos-edad.json.
export type ConEdad = { nacimiento?: string; edad?: number; edadEn?: string };

const enCDMX = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(d);
/** Las jornadas son en México: el «día» se corta a medianoche de la CDMX. */
export const hoy = () => enCDMX(new Date());
/** El día de una fecha ISO. Una que ya viene sin hora se queda igual. */
export function diaDe(iso = ''): string | undefined {
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? undefined : enCDMX(new Date(t));
}

/** `edadEn` siempre acompaña a `edad`: si falta, es `dia`; y sin edad no se guarda sola. */
export function conEdadFechada<T extends ConEdad>({ edadEn, ...resto }: T, dia: string) {
  return (resto.edad == null ? resto : { ...resto, edadEn: edadEn ?? dia }) as Omit<T, 'edadEn'> & { edadEn?: string };
}

const anio = (dia: string) => Number(dia.slice(0, 4));
/** Año de nacimiento, exacto o estimado. No depende de cuándo se pregunta, salvo una edad sin fecha: esa es la de hoy. */
export const anioEstimado = (p: ConEdad, dia = hoy()): number | undefined =>
  p.nacimiento ? anio(p.nacimiento) : p.edad != null ? anio(p.edadEn ?? dia) - p.edad : undefined;

const aniosCompletos = (desde: string, hasta: string) => anio(hasta) - anio(desde) - (hasta.slice(5) < desde.slice(5) ? 1 : 0);
/** La que se le muestra a una persona: la cumplida `dia`. */
export function edadMostrada(p: ConEdad, dia = hoy()): number | undefined {
  if (p.nacimiento) { const n = aniosCompletos(p.nacimiento, dia); return n >= 0 ? n : undefined; }
  return p.edad == null ? undefined : p.edad + Math.max(0, aniosCompletos(p.edadEn ?? dia, dia));
}
