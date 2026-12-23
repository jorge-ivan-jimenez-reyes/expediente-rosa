// El contenido clínico completo, para compararlo antes y después de un desastre: la ficha, cada estudio con su
// resultado, clasificación y nota, las visitas, las firmas, el seguimiento, la cola de patología, a nombre de quién
// está cada cosa y los índices que la hacen aparecer. Sale de Valkey, no de la API: si la API leyera mal, no se vería.
import { createHash } from 'node:crypto';
import type Valkey from 'iovalkey';
import { descifrar, NO_SE_PUDO_DESCIFRAR } from '../src/cifrado';
import { llaveVector } from '../src/busqueda';
import { llavesBloque } from '../src/coincidencias';
import { claveComunidad } from '../src/texto';

export type Reg = Record<string, any>;
export type Foto = {
  ficha: Reg; estudios: Reg[]; visitas: Reg[]; firmas: Reg[];
  /** Por estudio: a nombre de quién está y, si aplica, su plazo y su lugar en la cola de patología. */
  duenas: Reg; seguimiento: Reg; patologia: Reg;
  indices: { todas: boolean; comunidad: boolean; bloques: 'todos' | 'algunos' | 'ninguno'; vector: boolean };
  distintas: string[];
};

const pares = (xs: string[]) => Array.from({ length: xs.length / 2 }, (_, i) => [xs[2 * i], Number(xs[2 * i + 1])] as const);
async function juntas<T>(db: Valkey, comandos: (string | number)[][]): Promise<T[]> {
  if (!comandos.length) return [];
  const p = db.pipeline();
  for (const [c, ...a] of comandos) p.call(c as string, ...a);
  return (await p.exec())!.map(([e, v]) => { if (e) throw e; return v as T; });
}
const ordenar = (o: Reg) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));

export async function fotos(db: Valkey, ids: string[]): Promise<Map<string, Foto>> {
  const out = new Map<string, Foto>();
  for (let i = 0; i < ids.length; i += 250) {
    const lote = ids.slice(i, i + 250), de = <T>(c: (id: string) => (string | number)[]) => juntas<T>(db, lote.map(c));
    const [fichas, listas, visitas, firmas, todas, vectores, distintas] = await Promise.all([
      de<Reg>((id) => ['hgetall', `paciente:${id}`]), de<string[]>((id) => ['LRANGE', `paciente:${id}:estudios`, 0, -1]),
      de<string[]>((id) => ['ZRANGE', `paciente:${id}:visitas`, 0, -1, 'WITHSCORES']), de<string[]>((id) => ['ZRANGE', `paciente:${id}:consentimientos`, 0, -1, 'WITHSCORES']),
      de<number>((id) => ['SISMEMBER', 'pacientes', id]), de<number>((id) => ['EXISTS', llaveVector(id)]), de<string[]>((id) => ['SMEMBERS', `distintas:${id}`]),
    ]);
    const estudios = listas.map((l) => l.map((s) => JSON.parse(s) as Reg)), deEstudio = estudios.flat().map((e) => e.id as string);
    const idsVisitas = visitas.map(pares), idsFirmas = firmas.map(pares);
    const [hVisitas, hFirmas, duenas, limites, segs, pats, comunidades, bloques] = await Promise.all([
      juntas<Reg>(db, idsVisitas.flat().map(([v]) => ['hgetall', `visita:${v}`])), juntas<Reg>(db, idsFirmas.flat().map(([v]) => ['hgetall', `consentimiento:${v}`])),
      juntas<string | null>(db, deEstudio.map((e) => ['HGET', 'estudios:paciente', e])), juntas<string | null>(db, deEstudio.map((e) => ['ZSCORE', 'seguimiento', e])),
      juntas<Reg>(db, deEstudio.map((e) => ['hgetall', `seguimiento:estudio:${e}`])), juntas<string | null>(db, deEstudio.map((e) => ['ZSCORE', 'patologia:pendientes', e])),
      juntas<number>(db, fichas.map((f, j) => ['SISMEMBER', `pacientes:comunidad:${claveComunidad(f.comunidad ?? '')}`, lote[j]])),
      Promise.all(fichas.map((f, j) => (f.id ? juntas<number>(db, llavesBloque({ ...f, edad: f.edad ? Number(f.edad) : undefined } as any).map((b) => ['SISMEMBER', `bloque:${b}`, lote[j]])) : Promise.resolve<number[]>([])))),
    ]);
    let v = 0, c = 0, e = 0;
    lote.forEach((id, j) => {
      const f: Foto = {
        ficha: ordenar({ ...fichas[j], ...(fichas[j].consentimiento ? { consentimiento: descifrar(fichas[j].consentimiento) } : {}) }),
        estudios: estudios[j].map((x) => ordenar({ ...x, ...(x.nota ? { nota: descifrar(x.nota) } : {}), ...(x.declarado ? { declarado: { ...x.declarado, ...(x.declarado.nota ? { nota: descifrar(x.declarado.nota) } : {}) } } : {}) })),
        visitas: idsVisitas[j].map(([, orden]) => ({ ...ordenar(hVisitas[v++]), orden })),
        firmas: idsFirmas[j].map(([, orden]) => { const h = hFirmas[c++]; return { ...ordenar({ ...h, ...Object.fromEntries(['version', 'huellaTexto', 'firma'].filter((k) => h[k]).map((k) => [k, descifrar(h[k])])) }), orden }; }),
        duenas: {}, seguimiento: {}, patologia: {},
        indices: { todas: todas[j] === 1, comunidad: comunidades[j] === 1, bloques: !bloques[j].includes(1) ? 'ninguno' : bloques[j].includes(0) ? 'algunos' : 'todos', vector: vectores[j] === 1 },
        distintas: distintas[j].sort(),
      };
      for (const x of estudios[j]) {
        f.duenas[x.id] = duenas[e];
        if (limites[e] !== null || Object.keys(segs[e]).length) f.seguimiento[x.id] = { ...ordenar(segs[e]), limite: limites[e] === null ? null : Number(limites[e]) };
        if (pats[e] !== null) f.patologia[x.id] = Number(pats[e]);
        e++;
      }
      out.set(id, f);
    });
  }
  return out;
}

/** En qué difieren, por su ruta. Vacío si son iguales, hasta la última letra. */
export function diferencias(esperada: unknown, real: unknown, ruta = ''): string[] {
  if (typeof real === 'string' && real.includes(NO_SE_PUDO_DESCIFRAR)) return [`${ruta}: no se puede descifrar`];
  if (Object.is(esperada, real)) return [];
  if (esperada && real && typeof esperada === 'object' && typeof real === 'object' && Array.isArray(esperada) === Array.isArray(real)) {
    return [...new Set([...Object.keys(esperada), ...Object.keys(real)])].flatMap((k) => diferencias((esperada as Reg)[k], (real as Reg)[k], ruta ? `${ruta}.${k}` : k));
  }
  const corto = (x: unknown) => (JSON.stringify(x) ?? 'nada').slice(0, 80);
  return [`${ruta}: se esperaba ${corto(esperada)} y hay ${corto(real)}`];
}

/** Cómo tienen que quedar las dos fichas si `b` se unió en `a` (SPEC.md, «Unir dos fichas»). */
export function alUnir(a: string, A: Foto, b: string, B: Foto): [Foto, Foto] {
  const mover = (x: Reg) => ordenar({ ...x, pacienteId: a, fichaOriginal: x.fichaOriginal ?? b }), conOrden = ({ orden, ...x }: Reg) => ({ ...mover(x), orden });
  const junto = (xs: Reg[]) => [...xs].sort((x, y) => x.orden - y.orden || (x.id < y.id ? -1 : 1));
  return [{
    ...A, estudios: [...A.estudios, ...B.estudios.map(mover)], visitas: junto([...A.visitas, ...B.visitas.map(conOrden)]), firmas: junto([...A.firmas, ...B.firmas.map(conOrden)]),
    duenas: { ...A.duenas, ...Object.fromEntries(Object.keys(B.duenas).map((e) => [e, a])) },
    seguimiento: { ...A.seguimiento, ...Object.fromEntries(Object.entries(B.seguimiento).map(([e, s]) => [e, { ...s, pacienteId: a }])) },
    patologia: { ...A.patologia, ...B.patologia }, distintas: [...new Set([...A.distintas, ...B.distintas.filter((x) => x !== a)])].sort(),
  }, {
    ficha: ordenar({ ...B.ficha, fusionadaEn: a }), estudios: [], visitas: [], firmas: [], duenas: {}, seguimiento: {}, patologia: {},
    indices: { todas: false, comunidad: false, bloques: 'ninguno', vector: false }, distintas: B.distintas,
  }];
}

// --- La base completa ------------------------------------------------------------
const sha = (x: unknown) => createHash('sha1').update(JSON.stringify(x)).digest('base64url');
type Tramo = { hasta: string; cuantos: number; huella: string };
export type Base = { pacientes: Map<string, string>; distintas: Map<string, string[]>; conflictos: Map<string, string>; bitacora: Tramo; decisiones: Tramo };
/** Un stream completo, o hasta un renglón: lo de antes de un desastre no puede cambiar ni faltar. */
async function tramo(db: Valkey, llave: string, hasta?: string): Promise<Tramo> {
  const h = createHash('sha1'); let cuantos = 0, ultimo = '0-0';
  for (let desde = '-'; hasta !== '0-0';) {
    const filas = await db.xrange(llave, desde, hasta ?? '+', 'COUNT', 2000) as [string, string[]][];
    for (const f of filas) { h.update(JSON.stringify(f)); cuantos++; ultimo = f[0]; }
    if (filas.length < 2000) break;
    desde = `(${ultimo}`;
  }
  return { hasta: ultimo, cuantos, huella: h.digest('base64url') };
}
/** Una huella por ficha, también las que se unieron a otra, y por conflicto pendiente. `distintas` va aparte: unir a otras dos le puede agregar una. */
export async function fotoBase(db: Valkey, hasta?: Base): Promise<Base> {
  const unidas = (await db.xrange('decisiones', '-', '+') as [string, string[]][]).map(([, c]) => Object.fromEntries(Array.from({ length: c.length / 2 }, (_, i) => [c[2 * i], c[2 * i + 1]]))).filter((d) => d.tipo === 'unir').map((d) => d.b);
  const ids = [...new Set([...await db.smembers('pacientes'), ...unidas])], pacientes = new Map<string, string>(), distintas = new Map<string, string[]>(), conflictos = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 1000) for (const [id, { distintas: d, ...f }] of await fotos(db, ids.slice(i, i + 1000))) { pacientes.set(id, sha(f)); if (d.length) distintas.set(id, d); }
  const pendientes = await db.zrange('conflictos', 0, -1);
  (await juntas<Reg>(db, pendientes.map((c) => ['hgetall', `conflicto:${c}`]))).forEach((h, i) => conflictos.set(pendientes[i], sha(ordenar(h))));
  return { pacientes, distintas, conflictos, bitacora: await tramo(db, 'eventos', hasta?.bitacora.hasta), decisiones: await tramo(db, 'decisiones', hasta?.decisiones.hasta) };
}
/** Lo que ya estaba y cambió o falta, sin contar lo que la prueba tocó a propósito (`salvo`). */
export function cambiosDeMas(antes: Base, despues: Base, salvo = new Set<string>()): string[] {
  const out: string[] = [];
  for (const cual of ['pacientes', 'conflictos'] as const) for (const [id, h] of antes[cual]) {
    if (salvo.has(id) || despues[cual].get(id) === h) continue;
    out.push(`${cual}: ${id} ${despues[cual].has(id) ? 'cambió' : 'falta'}`);
  }
  for (const [id, d] of antes.distintas) { // agregar sí; que se olvide una, no, ni en las que la prueba tocó
    const faltan = d.filter((x) => !despues.distintas.get(id)?.includes(x));
    if (faltan.length && despues.pacientes.has(id)) out.push(`distintas: ${id} ya no recuerda a ${faltan}`);
  }
  for (const cual of ['bitacora', 'decisiones'] as const) if (sha(antes[cual]) !== sha(despues[cual])) out.push(`${cual}: tenía ${antes[cual].cuantos} renglones y ahora no son los mismos (${despues[cual].cuantos})`);
  return out;
}
