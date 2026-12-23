// `edad` es la que tenía el día `edadEn`, no la de hoy. Los casos están en contrato/casos-edad.json.
export type ConEdad = { nacimiento?: string; edad?: number; edadEn?: string };

// Una sola vez: crearlo cuesta cien veces más que usarlo, y comparar() pregunta por el día en cada ficha.
const formato = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' });
const enCDMX = (d: Date) => formato.format(d);
/** Las jornadas son en México: el «día» se corta a medianoche de la CDMX. */
export const hoy = () => enCDMX(new Date());
/** El día de una fecha ISO. Una que ya viene sin hora se queda igual. */
export function diaDe(iso = ''): string | undefined {
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? undefined : enCDMX(new Date(t));
}

const DIA_MS = 24 * 60 * 60 * 1000;
/** Si esa fecha pudo capturarse: un teléfono con el reloj mal puesto manda 1970 o un día que no ha llegado. */
export const esCreible = (dia: string) => dia >= '2015-01-01' && dia <= enCDMX(new Date(Date.now() + DIA_MS));

/** `edadEn` siempre acompaña a `edad`: si falta o no es creíble, es `dia` o, si tampoco lo es, hoy. Sin edad no se guarda sola. */
export function conEdadFechada<T extends ConEdad>({ edadEn, ...resto }: T, dia: string) {
  return (resto.edad == null ? resto : { ...resto, edadEn: [edadEn, dia].find((d) => d && esCreible(d)) ?? hoy() }) as Omit<T, 'edadEn'> & { edadEn?: string };
}

// «1e03» no es un año, aunque Number lo entienda.
const anio = (dia: string) => (/^\s*\d+$/.test(dia.slice(0, 4)) ? Number(dia.slice(0, 4)) : NaN);
/** Año de nacimiento, exacto o estimado. No depende de cuándo se pregunta, salvo una edad sin fecha: esa es la de hoy. */
export const anioEstimado = (p: ConEdad, dia = hoy()): number | undefined =>
  p.nacimiento ? anio(p.nacimiento) : p.edad != null ? anio(p.edadEn ?? dia) - p.edad : undefined;

const aniosCompletos = (desde: string, hasta: string) => anio(hasta) - anio(desde) - (hasta.slice(5) < desde.slice(5) ? 1 : 0);
/** La que se le muestra a una persona: la cumplida `dia`. */
export function edadMostrada(p: ConEdad, dia = hoy()): number | undefined {
  if (p.nacimiento) { const n = aniosCompletos(p.nacimiento, dia); return n >= 0 ? n : undefined; }
  return p.edad == null ? undefined : p.edad + Math.max(0, aniosCompletos(p.edadEn ?? dia, dia));
}
