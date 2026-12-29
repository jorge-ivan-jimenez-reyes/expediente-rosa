// Llena una base con la escala de una organización grande, con datos ficticios y una semilla: tres años,
// 60,000 pacientes, 80,000 estudios, sus visitas y firmas, 1,000 pares en la cola y 500 conflictos.
//
//   VALKEY_URL=redis://127.0.0.1:6418 pnpm carga:generar [--pacientes 60000] [--semilla 1]
//   VALKEY_URL=redis://127.0.0.1:6418 pnpm carga:generar --comprobar     (las altas directas son iguales a las de la API)
//
// Visitas, firmas, estudios, avisos, separaciones y conflictos pasan por la API de verdad, en este mismo proceso.
// Las altas se escriben directo: buscarle parecidas a cada una de 60,000 tomaría horas y llenaría la cola de
// homónimas. `--comprobar` escribe las mismas pacientes por los dos caminos y compara la base completa.
// Solo escribe en una base sin ninguna llave, y lo comprueba antes de crear cuentas o cualquier otra cosa. Las
// contraseñas y la CLAVE_DATOS nacen al azar en cada corrida (ver banco.ts).
//
//   … pnpm carga:generar --bitacora-hoy    (a una base ya generada le pone toda la bitácora con fecha de hoy)
// La bitácora queda repartida en los tres años, como en una organización de verdad. El asistente lee completo lo
// del día, así que su peor caso es otro: el que deja --bitacora-hoy.
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Valkey from 'iovalkey';
import { bitacoraDe, indexarBitacora, MARCA_INDICE } from '../src/archivado';
import { apartarVacia, CUENTAS, crearCuentas, exigirDePrueba, MARCA, opcion, vistoEnLista, type Ev, type Marca } from './banco';

/** mulberry32: la misma semilla da los mismos datos. */
export function azar(semilla: number) {
  let s = semilla >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Los apellidos no se reparten parejo, y de eso depende el costo de buscar parecidas: pesos cercanos a
// la frecuencia real en México, en por ciento. El resto se reparte entre apellidos inventados.
const APELLIDOS: [string, number][] = [
  ['Hernández', 5.5], ['García', 4.1], ['Martínez', 4], ['López', 3.9], ['González', 3.3], ['Pérez', 3], ['Rodríguez', 2.7], ['Sánchez', 2.6], ['Ramírez', 2.3], ['Cruz', 2],
  ['Flores', 1.7], ['Gómez', 1.6], ['Morales', 1.3], ['Vázquez', 1.2], ['Reyes', 1.1], ['Jiménez', 1.1], ['Torres', 1.1], ['Díaz', 1.1], ['Gutiérrez', 1], ['Ruiz', 0.9],
  ['Mendoza', 0.9], ['Aguilar', 0.9], ['Ortiz', 0.8], ['Moreno', 0.8], ['Castillo', 0.8], ['Romero', 0.8], ['Álvarez', 0.7], ['Méndez', 0.7], ['Chávez', 0.7], ['Rivera', 0.7],
  ['Juárez', 0.7], ['Ramos', 0.7], ['Domínguez', 0.6], ['Herrera', 0.6], ['Medina', 0.6], ['Castro', 0.6], ['Vargas', 0.5], ['Guzmán', 0.5], ['Velázquez', 0.5], ['Rojas', 0.5],
  ['Salazar', 0.4], ['Santiago', 0.4], ['Ortega', 0.4], ['Contreras', 0.4], ['Luna', 0.4], ['Bautista', 0.4], ['Santos', 0.4], ['Guerrero', 0.4], ['Estrada', 0.4], ['Cortés', 0.3],
];
const NOMBRES: [string, number][] = [
  ['María', 9], ['Guadalupe', 6], ['Juana', 4], ['Margarita', 4], ['Rosa', 4], ['Francisca', 3], ['Verónica', 3], ['Leticia', 3], ['Patricia', 3], ['Josefina', 3], ['Alejandra', 2], ['Elizabeth', 2],
  ['Teresa', 3], ['Gabriela', 2], ['Yolanda', 2], ['Martha', 2], ['Alicia', 2], ['Silvia', 2], ['Araceli', 2], ['Rosario', 2], ['Carmen', 3], ['Antonia', 2], ['Catalina', 2], ['Irma', 2], ['Norma', 2],
  ['Lucía', 2], ['Elena', 2], ['Esperanza', 1], ['Dolores', 1], ['Concepción', 1], ['Graciela', 1], ['Beatriz', 1], ['Angélica', 1], ['Adriana', 1], ['Sandra', 1], ['Laura', 1], ['Claudia', 1],
  ['Isabel', 1], ['Ofelia', 1], ['Refugio', 1], ['Eva', 1], ['Virginia', 1], ['Micaela', 1], ['Petra', 1], ['Lidia', 1], ['Rocío', 1], ['Socorro', 1], ['Celia', 1], ['Amalia', 1], ['Berta', 1],
];
const ESTADOS = ['Oaxaca', 'Jalisco', 'Puebla', 'Veracruz', 'Chiapas', 'Guerrero'];

export type Ficha = Record<string, any> & { id: string; comunidad: string; creada: string };

export function fabrica(semilla: number, total: number, texto = { version: 'ejemplo-1', huellaTexto: 'a'.repeat(64) }) {
  const r = azar(semilla);
  const entero = (n: number) => Math.floor(r() * n);
  const uno = <T>(xs: readonly T[]) => xs[entero(xs.length)];
  const hex = (n: number) => Array.from({ length: n }, () => entero(16).toString(16)).join('');
  const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`;
  const silaba = () => uno([...'bcdfglmnprst']) + uno([...'aeiou']);
  const mayuscula = (s: string) => s[0].toUpperCase() + s.slice(1);
  const RAROS = Array.from({ length: 400 }, () => mayuscula(silaba() + silaba() + silaba()));
  const pesado = (xs: [string, number][]) => { let x = r() * xs.reduce((n, [, p]) => n + p, 0); return xs.find(([, p]) => (x -= p) < 0)?.[0] ?? xs[0][0]; };
  const apellido = () => (r() * 100 < APELLIDOS.reduce((n, [, p]) => n + p, 0) ? pesado(APELLIDOS) : uno(RAROS));
  // La comunidad más grande tiene unas veinte veces más pacientes que la mediana.
  const COMUNIDADES = Array.from({ length: 150 }, (_, i) => ({ nombre: `${uno(['San', 'Santa', 'Villa', 'El'])} ${mayuscula(silaba() + silaba())} ${mayuscula(silaba() + silaba() + silaba())}`, estado: ESTADOS[i % ESTADOS.length], peso: 1 / (i + 4) }));
  const PESO = COMUNIDADES.reduce((n, c) => n + c.peso, 0);
  const comunidad = () => { let x = r() * PESO; return COMUNIDADES.find((c) => (x -= c.peso) < 0) ?? COMUNIDADES[0]; };
  const INICIO = Date.parse('2024-01-08T15:00:00Z'), FIN = Date.parse('2026-12-20T20:00:00Z');
  const dia = (t: number) => new Date(t).toISOString().slice(0, 10);
  let folio = 0;

  const persona = () => ({ nombre: r() < 0.45 ? `${pesado(NOMBRES)} ${pesado(NOMBRES)}` : pesado(NOMBRES), apellidoPaterno: apellido(), ...(r() < 0.94 ? { apellidoMaterno: apellido() } : {}) });
  function ficha(avance: number, datos: object = persona(), en = comunidad()): Ficha {
    const t = INICIO + avance * (FIN - INICIO), creada = new Date(t).toISOString(), anios = 25 + entero(50), azarEdad = r();
    return {
      id: uuid(), folio: `${en.nombre.replace(/[^A-Z]/g, '').padEnd(3, 'X')}-${String(++folio).padStart(5, '0')}`, ...datos,
      ...(azarEdad < 0.6 ? { nacimiento: `${new Date(t).getUTCFullYear() - anios}-${String(1 + entero(12)).padStart(2, '0')}-${String(1 + entero(28)).padStart(2, '0')}` } : azarEdad < 0.96 ? { edad: anios, edadEn: dia(t) } : {}),
      comunidad: en.nombre, municipio: `${en.nombre}, ${en.estado}`, ...(r() < 0.5 ? { entidadNacimiento: en.estado } : {}),
      consentimiento: creada, creadaPor: `Enfermera ${1 + entero(20)}`, creada,
    };
  }
  /** La misma señora capturada otra vez: a veces con otra letra en el nombre. */
  const gemela = (p: Ficha): Ficha => ({ ...p, id: uuid(), folio: `DUP-${String(++folio).padStart(5, '0')}`, nombre: r() < 0.5 ? p.nombre : `${p.nombre.slice(0, -1)}${uno([...'aeiou'])}` });

  // Lo que manda un teléfono: puntos con 4 decimales. El iPhone quita los que no se notan (unos 120);
  // Android manda todos los que dio la pantalla (unos 260 en 4 segundos).
  function firma() {
    const puntos = r() < 0.5 ? 90 + entero(60) : 180 + entero(160), n = 2 + entero(4), trazos: number[][][] = [];
    let x = 0.1, y = 0.3;
    const dec = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 1e4) / 1e4;
    for (let t = 0; t < n; t++) {
      const f = 0.2 + r() * 0.5, alto = 0.05 + r() * 0.12, trazo: number[][] = [];
      for (let i = 0; i < puntos / n; i++) { x += (0.8 / puntos) * (0.4 + 1.2 * r()); y = 0.3 + alto * Math.sin(i * f) + (r() - 0.5) * 0.01; trazo.push([dec(x), dec(y)]); }
      trazos.push(trazo);
    }
    return { metodo: 'dedo', trazos };
  }

  const ev = (tipo: string, cuerpo: object): Ev => ({ llave: uuid(), tipo, ...cuerpo });
  const NOTAS = ['Refiere dolor en mama izquierda desde hace dos meses.', 'Antecedente de madre con cáncer de mama a los 52 años.', 'Se explica la técnica de autoexploración y se resuelven dudas.', 'Nódulo móvil de dos centímetros, se pide imagen.'];
  /** Una vuelta a la jornada: la visita, la firma si es la primera y `n` estudios. */
  function visita(p: Ficha, t: number, estudios: number, firmar: boolean): Ev[] {
    const visitaId = uuid(), fecha = new Date(t).toISOString(), reciente = t > FIN - 30 * 864e5;
    const eventos = [ev('visita', { visita: { id: visitaId, pacienteId: p.id, fecha, comunidad: p.comunidad, motivo: 'jornada de tamizaje', registradaPor: p.creadaPor, estado: p.municipio.split(', ')[1], jornada: `${p.comunidad} · ${dia(t).slice(0, 7)}` } })];
    if (firmar) eventos.push(ev('consentimiento', { consentimiento: { id: uuid(), pacienteId: p.id, ...texto, aceptado: fecha, registradoPor: p.creadaPor, firma: firma() } }));
    for (let i = 0; i < estudios; i++) {
      const x = r(), tipo = x < 0.45 ? 'mastografia' : x < 0.7 ? 'exploracion' : x < 0.9 ? 'papanicolaou' : 'ultrasonido', anormal = r() < 0.04;
      const pendiente = reciente && r() < 0.5;
      const imagen = tipo === 'mastografia' || tipo === 'ultrasonido';
      const clasificacion = pendiente ? undefined : imagen ? (anormal ? uno(['BI-RADS 4', 'BI-RADS 5']) : r() < 0.03 ? 'BI-RADS 0' : r() < 0.04 ? 'BI-RADS 3' : uno(['BI-RADS 1', 'BI-RADS 2'])) : tipo === 'papanicolaou' ? (anormal ? uno(['LSIL', 'HSIL', 'ASC-US']) : 'Negativa') : undefined;
      eventos.push(ev('estudio', { estudio: { id: uuid(), pacienteId: p.id, tipo, fecha: dia(t), resultado: pendiente ? 'pendiente' : anormal ? 'anormal' : 'normal', ...(r() < 0.3 ? { nota: uno(NOTAS) } : {}), registradoPor: 'Dr. de carga', visitaId, ...(clasificacion ? { clasificacion } : {}) } }));
    }
    return eventos;
  }
  return { r, entero, uno, uuid, ev, ficha, gemela, visita, firma, persona, COMUNIDADES, INICIO, FIN, total };
}

const sinError = (r: [Error | null, unknown][] | null) => { for (const [e] of r ?? []) if (e) throw e; };
/** Las mismas llaves que aplicarAlta en index.ts, con la búsqueda de parecidas ya hecha. Lo cuida `--comprobar`. */
async function escribirAltas(valkey: Valkey, altas: { llave: string; p: Ficha }[]) {
  const [{ Paciente }, { conEdadFechada, diaDe, hoy }, { cifrar, huellaDe }, { llavesBloque }, { camposVector, llaveVector }, { claveComunidad }] = await Promise.all([
    import('../src/esquemas'), import('../src/edad'), import('../src/cifrado'), import('../src/coincidencias'), import('../src/busqueda'), import('../src/texto')]);
  const m = valkey.pipeline();
  for (const { llave, p: cruda } of altas) {
    const recibida = Paciente.parse(cruda) as Ficha; // la huella depende del orden de los campos
    const creada = diaDe(recibida.creada), p = conEdadFechada(recibida, creada ?? hoy()) as Ficha;
    const campos = Object.fromEntries(Object.entries(p).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]));
    campos.consentimiento = cifrar(campos.consentimiento);
    campos.version = '1';
    const { idExterno, edadEn, ...resto } = recibida;
    const huella = huellaDe(JSON.stringify({ ...resto, ...(edadEn !== creada ? { edadEn } : {}), idEira: idExterno }));
    const jornada = `jornada:${claveComunidad(p.comunidad)}:${hoy()}`;
    m.sadd('pacientes', p.id).sadd(`pacientes:comunidad:${claveComunidad(p.comunidad)}`, p.id);
    for (const b of llavesBloque(p as any)) m.sadd(`bloque:${b}`, p.id);
    m.hset(llaveVector(p.id), camposVector(p as any));
    m.hset(`paciente:${p.id}`, campos).hset('huellas', `alta:${p.id}`, huella);
    m.hincrby(jornada, 'altas', 1).expire(jornada, 604800);
    m.xadd('eventos', '*', 'dispositivo', 'carga', 'sincronizo', 'carga-coord', 'llave', llave, 'tipo', 'alta', 'pacienteId', p.id, 'autor', p.creadaPor);
    m.set(`sync:envio:${llave}`, `v2:${huella}:{}`, 'EX', 2592000);
  }
  for (const [e] of (await m.exec())!) if (e) throw e;
  await indexarBitacora(valkey); // el índice por paciente que la API llena al escribir
}

/** La API de este proceso, con la base y la llave de la prueba. */
export async function abrir(url: string, { clave }: Marca) {
  Object.assign(process.env, { NODE_ENV: 'test', VALKEY_URL: url, CLAVE_DATOS: clave, ASISTENTE_BIN: '/no-existe', ORGANIZACION: 'ejemplo' });
  const api = await import('../src/index');
  const { entrar } = await import('../src/sesion');
  const tokens = {} as Record<(typeof CUENTAS)[number]['rol'], string>, cuentas = await crearCuentas(api.valkey);
  for (const { rol } of CUENTAS) {
    const r = await entrar(api.valkey, cuentas[rol].usuario, cuentas[rol].contrasena, 'carga');
    if (!r.ok) throw new Error('no se pudo entrar');
    tokens[rol] = r.token;
  }
  const pedir = async (rol: keyof typeof tokens, ruta: string, cuerpo?: unknown) => {
    const x = await api.default.request(`/api${ruta}`, { method: cuerpo ? 'POST' : 'GET', headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens[rol]}` }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
    return { status: x.status, datos: await x.json() as any };
  };
  /** Lo que aquí se manda siempre es válido: si algo no se guardó, la base no tiene lo que se anuncia. */
  const hacer = async (...a: Parameters<typeof pedir>) => {
    const { status, datos } = await pedir(...a);
    if (status !== 200 && status !== 201) throw new Error(`${a[1].replace(/[0-9a-f]{8}-[0-9a-f-]+/, ':id')} contestó ${status}: ${JSON.stringify(datos).slice(0, 300)}`);
    return datos;
  };
  const subir = async (eventos: Ev[], rol: 'medico' | 'enfermeria' | 'coordinacion' = 'medico') => {
    const { status, datos } = await pedir(rol, '/sync', { protocolo: 1, dispositivo: 'carga', eventos });
    const malos = status === 200 ? datos.resultados.filter((x: any) => x.estado === 'rechazado') : [datos];
    if (malos.length) throw new Error(`/sync ${status}: ${JSON.stringify(malos[0])}`);
    return datos.resultados as { estado: string; conflictoId?: string }[];
  };
  return { ...api, tokens, pedir, hacer, subir };
}

/** `n` a la vez; con más, las latencias se suman en vez de ganar tiempo. */
export async function enParalelo<T>(n: number, xs: T[], fn: (x: T, i: number) => Promise<unknown>) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < xs.length) { const j = i++; await fn(xs[j], j); } }));
}
export const trozos = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, (i + 1) * n));

/** Vuelve a escribir la bitácora con otra fecha en cada renglón, en orden. Ninguno se pierde ni cambia de contenido. */
export async function fecharBitacora(valkey: Valkey, cuando: (campos: Record<string, string>) => number) {
  const filas: [cuando: number, id: string][] = [];
  for (let desde = '-'; ;) {
    const lote = (await valkey.xrange('eventos', desde, '+', 'COUNT', 5000)) as [string, string[]][];
    for (const [id, c] of lote) filas.push([Math.floor(cuando(Object.fromEntries(Array.from({ length: c.length / 2 }, (_, i) => [c[2 * i], c[2 * i + 1]])))), id]);
    if (lote.length < 5000) break;
    desde = `(${lote[lote.length - 1][0]}`;
  }
  filas.sort((a, b) => a[0] - b[0]);
  await valkey.del('eventos:otra-fecha');
  let ms = 0, n = 0;
  for (const lote of trozos(filas, 1000)) {
    const leer = valkey.pipeline(), escribir = valkey.pipeline();
    for (const [, id] of lote) leer.xrange('eventos', id, id);
    const leidas = await leer.exec(); sinError(leidas);
    lote.forEach(([t], i) => { n = t === ms ? n + 1 : 0; ms = t; escribir.xadd('eventos:otra-fecha', `${t}-${n}`, ...(leidas![i][1] as [string, string[]][])[0][1]); });
    sinError(await escribir.exec());
  }
  if (await valkey.xlen('eventos:otra-fecha') !== filas.length) throw new Error('la bitácora no quedó completa');
  await valkey.rename('eventos:otra-fecha', 'eventos');
  // Los ids cambiaron: el índice por paciente se tira y se vuelve a armar.
  for (let cursor = '0'; ;) {
    const [sigue, llaves] = await valkey.scan(cursor, 'MATCH', bitacoraDe('*'), 'COUNT', 1000);
    if (llaves.length) await valkey.del(...llaves);
    if ((cursor = sigue) === '0') break;
  }
  await valkey.del(MARCA_INDICE);
  await indexarBitacora(valkey);
  return filas.length;
}

export async function generar(o: { url: string; pacientes?: number; semilla?: number; avisar?: (texto: string) => void }) {
  const { pacientes: total = 60000, semilla = 1, avisar = () => {} } = o, escala = total / 60000;
  const previa = new Valkey(o.url), marca = await apartarVacia(previa).finally(() => previa.disconnect());
  const api = await abrir(o.url, marca), { valkey } = api, { version, parrafos } = api.ORGANIZACION.consentimiento;
  const f = fabrica(semilla, total, { version, huellaTexto: createHash('sha256').update(parrafos.join('\n')).digest('hex') });
  // Cuándo se habría mandado cada evento, por su llave: de ahí salen las marcas que siguen vivas y la fecha de la bitácora.
  const enviado = new Map<string, number>();
  const t0 = performance.now(), paso = (texto: string) => avisar(`${((performance.now() - t0) / 1000).toFixed(0).padStart(5)} s  ${texto}`);

  // De más viejas a más nuevas, y al final las gemelas: cada una hace un par con la suya.
  const gemelas = Math.round(1000 * escala), fichas = Array.from({ length: total - gemelas }, (_, i) => f.ficha(i / total));
  const pares = Array.from({ length: gemelas }, () => { const a = f.uno(fichas); return { a, b: f.gemela(a) }; });
  const todas = [...fichas, ...pares.map((x) => x.b)];
  await enParalelo(4, trozos(todas, 500), (lote) => escribirAltas(valkey, lote.map((p) => { const llave = f.uuid(); enviado.set(llave, Date.parse(p.creada)); return { llave, p }; })));
  const { comparar } = await import('../src/coincidencias');
  await enParalelo(20, pares, async ({ a, b }) => {
    const c = comparar(b as any, a as any), llave = `duplicado:${[a.id, b.id].sort().join('|')}`;
    await valkey.multi().hset(llave, { a: b.id, b: a.id, puntaje: c.puntaje.toFixed(3), razones: c.razones.join(', ') }).zadd('duplicados', c.puntaje, llave).exec();
  });
  paso(`${todas.length} pacientes y ${pares.length} pares`);

  // 70,000 visitas y 80,000 estudios: una de cada seis pacientes regresa.
  const lotes = trozos(todas.map((p, i) => {
    const t = Date.parse(p.creada), vuelve = i % 6 === 0;
    return [...f.visita(p, t, i % 6 === 1 ? 2 : 1, true), ...(vuelve ? f.visita(p, Math.min(f.FIN, t + 380 * 864e5), 1, false) : [])];
  }), 60).map((x) => x.flat());
  await enParalelo(24, lotes, (lote) => api.subir(lote));
  const eventos = lotes.flat(), fechaDe = (e: Ev) => Date.parse(e.visita?.fecha ?? e.consentimiento?.aceptado ?? e.estudio?.fecha);
  const deEstudio = new Map<string, number>();
  for (const e of eventos) { enviado.set(e.llave, fechaDe(e)); if (e.estudio) deEstudio.set(e.estudio.id, fechaDe(e)); }
  paso(`${eventos.length} eventos por /sync`);

  // Lo de hace más de un mes ya se avisó o se atendió; de cada cien, dos se quedaron olvidados.
  const viejo = new Date(f.FIN - 30 * 864e5).toISOString().slice(0, 10);
  const viejos = eventos.filter((e) => e.tipo === 'estudio' && e.estudio.fecha < viejo && f.r() < 0.98).map((e) => ({ id: e.estudio.id as string, pacienteId: e.estudio.pacienteId as string }));
  await enParalelo(48, viejos, ({ id, pacienteId }) => api.hacer('enfermeria', `/estudios/${id}/avisado`, { pacienteId }));
  // Se atiende como en el panel: con lo que se vio en la lista.
  const enLista = new Map((await api.hacer('medico', '/seguimiento') as any[]).map((x) => [x.estudioId as string, vistoEnLista(x)]));
  const porAtender = viejos.map((e) => e.id).filter((id) => enLista.has(id));
  await enParalelo(48, porAtender, (id) => api.hacer('medico', `/seguimiento/${id}/atendido`, enLista.get(id)));
  paso(`${viejos.length} estudios avisados y ${porAtender.length} atendidos`);

  // Tres mil separaciones ya decididas y los 500 conflictos: mitad correcciones, mitad registros.
  await enParalelo(24, Array.from({ length: Math.round(3000 * escala) }), async () => {
    const a = f.uno(fichas), b = f.uno(fichas);
    if (a !== b) await api.hacer('coordinacion', '/duplicados/resolver', { a: a.id, b: b.id, decision: 'separar' });
  });
  const estudios = eventos.filter((e) => e.tipo === 'estudio' || e.tipo === 'consentimiento');
  const choques = Array.from({ length: Math.round(500 * escala) }, (_, i): Ev => {
    if (i % 2) return f.ev('actualizacion', { actualizacion: { pacienteId: f.uno(fichas).id, campos: { municipio: 'Otro, Oaxaca' }, versionBase: 7, autor: 'Enfermera 1' } });
    const e = f.uno(estudios);
    return e.tipo === 'estudio' ? f.ev('estudio', { estudio: { ...e.estudio, nota: 'otra nota' } }) : f.ev('consentimiento', { consentimiento: { ...e.consentimiento, firma: f.firma() } });
  });
  for (const lote of trozos(choques, 50)) await api.subir(lote);
  for (let i = 0; i < 20; i++) await api.hacer('coordinacion', '/jornadas', { comunidad: f.COMUNIDADES[i].nombre, estado: f.COMUNIDADES[i].estado, fecha: new Date(Date.now() + (i + 1) * 864e5).toISOString().slice(0, 10) });

  // Las marcas de envío duran 30 días desde que se mandó cada evento: en una base de tres años quedan las del último mes,
  // cada una con lo que le falta. Las de `choques` se acaban de mandar.
  const MES = 30 * 864e5;
  let marcas = 0;
  for (const t of trozos([...enviado], 2000)) {
    const p = valkey.pipeline();
    for (const [llave, cuando] of t) { const queda = cuando + MES - f.FIN; if (queda <= 0) p.unlink(`sync:envio:${llave}`); else { marcas++; p.expire(`sync:envio:${llave}`, Math.max(3600, Math.round(queda / 1000))); } }
    sinError(await p.exec());
  }
  paso(`${marcas} marcas de los últimos 30 días`);
  // Todo se acaba de escribir, pero no es el trabajo de hoy: cada renglón toma la fecha de lo que cuenta.
  await fecharBitacora(valkey, (c) => {
    const cuando = enviado.get(c.llave) ?? (deEstudio.has(c.estudioId) ? deEstudio.get(c.estudioId)! + (c.tipo === 'avisado' ? 5 : 8) * 864e5 : f.INICIO + f.r() * (f.FIN - f.INICIO));
    return Math.min(f.FIN, cuando);
  });
  paso('bitácora repartida en los tres años');
  const res = { pacientes: todas.length, eventos: eventos.length, estudios: eventos.filter((e) => e.tipo === 'estudio').length, pares: await valkey.zcard('duplicados'), conflictos: await valkey.zcard('conflictos'), seguimiento: await valkey.zcard('seguimiento'), patologia: await valkey.zcard('patologia:pendientes'), decisiones: await valkey.xlen('decisiones'), bitacora: await valkey.xlen('eventos'), marcas, llaves: await valkey.dbsize() };
  await valkey.hset(MARCA, { lista: '1', pacientes: todas.length, semilla }); // hasta aquí, nadie mide ni tumba esta base
  await api.cerrar();
  return res;
}

/** Las mismas altas, directo y por la API, en dos bases vacías; se comparan completas. */
async function comprobar(url: string, cuantas = 300) {
  const base = new URL(url), [directa, porApi] = ['14', '15'].map((n) => { base.pathname = n; return base.href; });
  const uno = new Valkey(directa), otro = new Valkey(porApi);
  let mias = false;
  try {
    if (await uno.dbsize() || await otro.dbsize()) throw new Error('--comprobar usa las bases 14 y 15, y alguna no está vacía');
    const marca = await apartarVacia(uno); await apartarVacia(otro, marca.clave); mias = true;
    const api = await abrir(porApi, marca), f = fabrica(9, cuantas), altas = Array.from({ length: cuantas }, (_, i) => ({ llave: f.uuid(), p: f.ficha(i / cuantas) }));
    await escribirAltas(uno, altas);
    for (const lote of trozos(altas, 100)) await api.subir(lote.map(({ llave, p }) => ({ llave, tipo: 'alta', paciente: p })), 'coordinacion');
    const { descifrar } = await import('../src/cifrado');
    const foto = async (v: Valkey) => {
      const out: Record<string, string> = {};
      for (const k of (await v.keys('*')).sort()) {
        if (/^(banco|usuario|sesion|dispositivo|limite|curso|duplicado|duplicados|resumen)(:|$)|^epoca$/.test(k) || k === MARCA_INDICE) continue;
        const t = await v.type(k);
        if (t === 'zset') { out[k] = String(await v.zcard(k)); continue; } // el índice de la bitácora: cuántos renglones tiene cada paciente
        out[k] = JSON.stringify(t === 'string' ? await v.get(k) : t === 'set' ? (await v.smembers(k)).sort()
          : t === 'stream' ? ((await v.xrange(k, '-', '+')) as [string, string[]][]).map(([, c]) => Array.from({ length: c.length / 2 }, (_, i) => `${c[2 * i]}=${c[2 * i + 1]}`).sort().join(' ')).sort()
            : Object.entries(await v.hgetallBuffer(k)).map(([c, x]) => [c, c === 'v' ? x.toString('hex') : descifrar(x.toString())]).filter(([c]) => c !== 'duplicados').sort());
      }
      return out;
    };
    const [a, b] = [await foto(uno), await foto(otro)];
    const distintas = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]);
    console.log(JSON.stringify({ altas: cuantas, llaves: Object.keys(b).length, distintas: distintas.length }));
    for (const k of distintas.slice(0, 3)) console.log(k, '\n  directa', a[k]?.slice(0, 400), '\n  API    ', b[k]?.slice(0, 400));
    process.exitCode = distintas.length ? 1 : 0;
    await api.cerrar();
  } finally { if (mias) { await uno.flushdb(); await otro.flushdb(); } await uno.quit(); await otro.quit(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const url = process.env.VALKEY_URL;
  if (!url) { console.error('Falta VALKEY_URL: la base que se va a llenar.'); process.exit(2); }
  try {
    if (process.argv.includes('--comprobar')) await comprobar(url);
    else if (process.argv.includes('--bitacora-hoy')) {
      const db = new Valkey(url);
      try { await exigirDePrueba(db, { lista: true }); const ahora = Date.now(); console.log(JSON.stringify({ bitacoraConFechaDeHoy: await fecharBitacora(db, () => ahora) })); } finally { db.disconnect(); }
    } else console.log(JSON.stringify(await generar({ url, pacientes: Number(opcion('pacientes') ?? 60000), semilla: Number(opcion('semilla') ?? 1), avisar: console.error }), null, 2));
  } catch (e) { console.error(`NO TERMINÓ: ${(e as Error).message}`); process.exit(1); }
  process.exit();
}
