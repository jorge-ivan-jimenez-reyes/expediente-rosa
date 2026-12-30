// Autorización por recurso: de qué comunidades puede leer y cambiar pacientes cada cuenta.
//
// El rol (ver `solo` en index.ts y vista.ts) dice QUÉ se puede hacer y qué campos llegan. Esto dice
// DE QUIÉN: una cuenta con comunidades asignadas solo toca a las pacientes cuya ficha dice una de ellas.
// - Coordinación ve todo, tenga o no asignación. Es el único rol con alcance total por diseño.
// - A otra cuenta se le puede dar «todas» a propósito (`asignarComunidades(…, 'todas')`).
// - Una cuenta sin asignación, o con la asignación vacía o ilegible, no entra a ninguna paciente. Las cuentas de
//   antes de este cambio quedan así hasta que se les asigne: ver «Comunidades de cada cuenta» en docs/despliegue.md.
// - Se revisa en un solo lugar, `revisarAlcance`, que corre antes de cada ruta. Cada ruta declara aquí
//   su regla; una ruta sin regla responde 403 a todos (test/alcance.casos.ts recorre las rutas).
// - Va antes que la bitácora de lecturas (`lee()` en index.ts): lo que aquí se rechaza no deja renglón de «leyó»,
//   y de una lista filtrada se anota solo lo que se entregó.
// - Manda la comunidad de la ficha (la viva, si se unió a otra), no la del lugar de la visita.
import type { Context, Next } from 'hono';
import { matchedRoutes } from 'hono/route';
import type { Cuenta } from './sesion';
import { claveComunidad } from './texto';

type Regla =
  /** No devuelve ni cambia datos de una paciente. `porque` lo explica. */
  | { tipo: 'sin-pacientes'; porque: string }
  /** Cruza comunidades: solo coordinación. */
  | { tipo: 'coordinacion' }
  /** La comunidad viene en la petición y la ruta solo devuelve lo de esa. Sin ella, a una cuenta asignada no se le contesta. */
  | { tipo: 'comunidad'; en: 'ruta' | 'consulta' }
  /** `:param` es el id de una paciente. Una ajena recibe lo que la ruta contesta cuando el id no existe. */
  | { tipo: 'paciente'; param: string }
  /** `:param` es el id de un estudio. */
  | { tipo: 'estudio'; param: string }
  /**
   * Devuelve filas de varias comunidades: se quitan las ajenas. `filas`: el campo que las trae, si no es el cuerpo entero.
   * `pacienteDe`: de qué paciente es cada fila (por omisión `fila.paciente.id`), para que la bitácora de lecturas no la cuente.
   */
  | { tipo: 'lista'; filas?: string; comunidadDe: (fila: any) => unknown; pacienteDe?: (fila: any) => unknown }
  /** La ruta misma quita lo ajeno con `c.get('alcance')`, porque filtrar la respuesta ya hecha no alcanza. `como` dice cómo. */
  | { tipo: 'la-ruta'; como: string }
  /** El lote de un teléfono: cada evento dice o toca a una paciente. Se revisa evento por evento. */
  | { tipo: 'sync' };

const COORD: Regla = { tipo: 'coordinacion' };
const deSuPaciente = (fila: any) => fila?.paciente?.comunidad;

export const ALCANCE: Record<string, Regla> = {
  'GET /api/organizacion': { tipo: 'sin-pacientes', porque: 'datos públicos de la organización' },
  'GET /api/salud': { tipo: 'sin-pacientes', porque: 'estado del servidor' },
  'POST /api/sesion': { tipo: 'sin-pacientes', porque: 'entrar' },
  'GET /api/sesion': { tipo: 'sin-pacientes', porque: 'la cuenta propia' },
  'DELETE /api/sesion': { tipo: 'sin-pacientes', porque: 'salir' },
  'GET /api/decisiones': { tipo: 'la-ruta', como: 'solo entrega las decisiones cuyas dos fichas son de comunidades de la cuenta; el cursor avanza igual' },

  'POST /api/sync': { tipo: 'sync' },
  'GET /api/pacientes': { tipo: 'comunidad', en: 'consulta' },
  'GET /api/pacientes/:id': { tipo: 'paciente', param: 'id' },
  'GET /api/seguimiento': { tipo: 'lista', comunidadDe: deSuPaciente },
  'GET /api/seguimiento/incompletos': { tipo: 'lista', comunidadDe: deSuPaciente },
  'POST /api/seguimiento/:estudioId/atendido': { tipo: 'estudio', param: 'estudioId' },
  'GET /api/jornada/:comunidad': { tipo: 'comunidad', en: 'ruta' },
  'GET /api/jornada/:comunidad/en-vivo': { tipo: 'comunidad', en: 'ruta' },
  'GET /api/buscar': { tipo: 'lista', filas: 'resultados', comunidadDe: deSuPaciente },
  'GET /api/patologia': { tipo: 'lista', comunidadDe: deSuPaciente },
  'POST /api/estudios/:id/interpretacion': { tipo: 'estudio', param: 'id' },
  'POST /api/estudios/:id/avisado': { tipo: 'estudio', param: 'id' },
  // Conteos por comunidad, sin nombres: cada cuenta ve las jornadas de las suyas.
  'GET /api/jornadas': { tipo: 'lista', comunidadDe: (fila) => fila?.comunidad },

  'GET /api/pacientes/:id/consentimientos': COORD,
  'GET /api/duplicados': COORD,
  'POST /api/duplicados/resolver': COORD,
  'GET /api/conflictos': COORD,
  'POST /api/conflictos/:id/resolver': COORD,
  'GET /api/bitacora': COORD,
  'GET /api/bitacora/lecturas': COORD, // quién leyó qué, de todas las comunidades
  'GET /api/resumen': COORD,
  'GET /api/estadisticas': COORD,
  'POST /api/jornadas': COORD,
  'DELETE /api/jornadas/:id': COORD,
  'POST /api/asistente': COORD,
};

/** Coordinación, y la cuenta a la que se le dio «todas» a propósito, no tienen límite por comunidad. Sin asignación no es «todas». */
export const sinLimite = (cuenta: Cuenta) => cuenta.rol === 'coordinacion' || cuenta.comunidades === 'todas';
/** La lista de una cuenta con límite; vacía si no tiene asignación. */
const lista = (cuenta: Cuenta): string[] => (Array.isArray(cuenta.comunidades) ? cuenta.comunidades : []);
/** Si la cuenta entra a las pacientes de esa comunidad. Sin mayúsculas ni acentos, como todo lo que busca por comunidad. */
export const entraA = (cuenta: Cuenta, comunidad: unknown) => sinLimite(cuenta)
  || (typeof comunidad === 'string' && lista(cuenta).some((c) => claveComunidad(c) === claveComunidad(comunidad)));

/** Lo que la revisión necesita leer de la base. */
/** La misma ruta con otro valor en `:param`. */
export function conOtroId(patron: string, ruta: string, param: string, valor: string): string {
  const partes = ruta.split('/'), i = patron.split('/').indexOf(`:${param}`);
  if (i >= 0) partes[i] = encodeURIComponent(valor);
  return partes.join('/');
}

export type Lecturas = {
  /**
   * La respuesta de esta misma petición si el id de `:param` no existiera. La da la propia ruta, con un id que
   * no es de nadie: así un id ajeno y uno inexistente contestan igual en todo (estado, cuerpo, cabeceras y orden
   * de las validaciones), sin que esta revisión tenga que saber qué hace cada ruta.
   */
  comoSiNoExistiera(c: Context, patron: string, param: string): Promise<Response>;
  /**
   * Si esta petición es la que `comoSiNoExistiera` volvió a meter. Esa ya trae un id inventado y sigue de largo;
   * sin esto, un id que no existe volvería a entrar sin fin.
   */
  esReentrada?(c: Context): boolean;
  /** La comunidad de la ficha viva de esa paciente; null si no existe. */
  comunidadDePaciente(id: string): Promise<string | null>;
  /** De qué paciente es ese estudio; null si no se encuentra. */
  pacienteDeEstudio(id: string): Promise<string | null>;
};

/** El valor de `:param` en la ruta, o null si no se puede leer. */
function parametro(patron: string, camino: string, param: string): string | null {
  const i = patron.split('/').indexOf(`:${param}`), parte = camino.split('/')[i];
  if (i < 0 || !parte) return null;
  try { return decodeURIComponent(parte); } catch { return null; }
}

/**
 * Lo que la revisión le deja a la ruta, en `c.get('alcance')`. La decisión se toma aquí; la ruta solo la aplica
 * donde filtrar la respuesta ya sería tarde (antes de cortar una lista, o evento por evento en /sync).
 */
export type Alcance = {
  /** Si la cuenta entra a las pacientes de esa comunidad. */
  entra(comunidad: unknown): boolean;
  /** Si la cuenta entra a esa paciente, por id. Una que no existe no es de nadie: entra. */
  entraAPaciente(id: string): Promise<boolean>;
  /** Las comunidades de la cuenta, o null si entra a todas. Para buscar solo entre las suyas. */
  comunidades: string[] | null;
  /** En /sync: la posición de los eventos que tocan a una paciente ajena. */
  ajenas: Set<number>;
  /**
   * En una ruta de lista: quita de la respuesta las filas ajenas y dice de qué pacientes eran. Corre una sola vez.
   * La llama `lee()` antes de anotar la lectura, para que el renglón diga solo lo que se entregó; si la ruta no
   * lleva `lee()`, la llama esta revisión al final. En las demás rutas no hace nada.
   */
  soloLoSuyo(c: Context): Promise<Set<string>>;
};
/** Con lo que /sync rechaza un evento ajeno, en el protocolo que rechaza por evento. No reintentable: el teléfono deja
 * de mandarlo solo y ofrece reintentarlo a mano (cuando coordinación asigne la comunidad) o descartarlo. Reintentable
 * lo reenviaría en cada sincronización, sin fin y sin forma de quitarlo de la cola. */
export const RECHAZO_AJENO = { estado: 'rechazado', motivo: 'otra-comunidad', reintentable: false } as const;

/** La posición de los eventos de un lote de /sync a los que esta cuenta no entra. Lee el cuerpo como venga: todavía no está validado. */
async function ajenasDelLote(cuenta: Cuenta, cuerpo: any, leer: Lecturas): Promise<Set<number>> {
  const eventos: any[] = Array.isArray(cuerpo?.eventos) ? cuerpo.eventos : [];
  const deAlta = new Map<string, unknown>(); // las que nacen en este mismo lote
  for (const ev of eventos) if (ev?.tipo === 'alta' && typeof ev.paciente?.id === 'string') deAlta.set(ev.paciente.id, ev.paciente.comunidad);
  const ajenas = new Set<number>();
  const yaLeidas = new Map<string, string | null>();
  const guardada = async (id: string) => { if (!yaLeidas.has(id)) yaLeidas.set(id, await leer.comunidadDePaciente(id)); return yaLeidas.get(id)!; };
  for (const [i, ev] of eventos.entries()) {
    const dato = ev?.tipo === 'alta' ? ev.paciente : ev?.[ev?.tipo];
    const id = ev?.tipo === 'alta' ? dato?.id : dato?.pacienteId;
    if (typeof id !== 'string') continue; // mal formado: la ruta lo rechaza
    const existente = await guardada(id);
    // Lo que dice la ficha guardada; si todavía no existe, lo que dice su alta en este lote. Si no hay ninguna, la ruta lo rechaza.
    const comunidades = [existente ?? (deAlta.has(id) ? deAlta.get(id) : null)];
    if (ev.tipo === 'alta') comunidades.push(dato.comunidad);
    // Cambiarla de comunidad: hay que entrar a las dos, o se la podría llevar a una propia.
    if (ev.tipo === 'actualizacion' && dato?.campos?.comunidad !== undefined) comunidades.push(dato.campos.comunidad);
    if (comunidades.some((c) => c !== null && !entraA(cuenta, c))) ajenas.add(i);
  }
  return ajenas;
}

const NO = { error: 'Tu cuenta no tiene acceso a esto.' };
const OTRA = { error: 'Esa paciente es de una comunidad que tu cuenta no tiene asignada. Pídele a coordinación que te la asigne.', motivo: 'otra-comunidad' };

/**
 * El único lugar donde se decide de qué comunidades entra cada cuenta. Va después de pedir sesión y antes de
 * cualquier ruta.
 */
export function revisarAlcance(leer: Lecturas) {
  return async (c: Context, next: Next): Promise<Response | void> => {
    const ruta = matchedRoutes(c).filter((r) => r.method !== 'ALL').at(-1);
    if (!ruta) return next(); // no existe: 404
    const regla = ALCANCE[`${ruta.method} ${ruta.path}`];
    if (!regla) return c.json({ error: 'Esta ruta todavía no declara su alcance (api/src/alcance.ts).' }, 403);
    if (regla.tipo === 'sin-pacientes') return next();
    const cuenta = c.get('cuenta') as Cuenta | undefined;
    if (!cuenta) return c.json({ error: 'Necesitas entrar de nuevo.' }, 401);
    const alcance: Alcance = {
      entra: (comunidad) => entraA(cuenta, comunidad),
      entraAPaciente: async (id) => { if (sinLimite(cuenta)) return true; const comunidad = await leer.comunidadDePaciente(id); return comunidad === null || entraA(cuenta, comunidad); },
      comunidades: sinLimite(cuenta) ? null : lista(cuenta),
      ajenas: new Set(),
      soloLoSuyo: async () => new Set(),
    };
    c.set('alcance', alcance);
    if (regla.tipo === 'coordinacion') return cuenta.rol === 'coordinacion' ? next() : c.json(NO, 403);
    if (sinLimite(cuenta) || regla.tipo === 'la-ruta') return next();

    if (regla.tipo === 'comunidad') {
      const pedida = regla.en === 'ruta' ? parametro(ruta.path, c.req.path, 'comunidad') : c.req.query('comunidad');
      return pedida?.trim() && entraA(cuenta, pedida) ? next() : c.json(OTRA, 403);
    }
    if (regla.tipo === 'paciente' || regla.tipo === 'estudio') {
      const id = parametro(ruta.path, c.req.path, regla.param);
      if (id === null) return c.json(NO, 403);
      const pacienteId = regla.tipo === 'paciente' ? id : await leer.pacienteDeEstudio(id);
      const comunidad = pacienteId === null ? null : await leer.comunidadDePaciente(pacienteId);
      if (comunidad !== null && entraA(cuenta, comunidad)) return next();
      // Una ajena recibe lo que la ruta contesta cuando el id no existe: con otra respuesta, probar ids diría cuáles
      // existen. Y la que de verdad no existe da la misma vuelta (la petición entra otra vez con un id inventado):
      // si solo la ajena la diera, tardaría el doble y el tiempo diría lo que la respuesta calla.
      return leer.esReentrada?.(c) ? next() : leer.comoSiNoExistiera(c, ruta.path, regla.param);
    }
    if (regla.tipo === 'sync') {
      // Con el protocolo que contesta evento por evento, la ruta rechaza solo los ajenos (RECHAZO_AJENO) y lo
      // propio del mismo lote entra: un 403 al lote entero dejaba atorada la cola del teléfono.
      // El formato de antes solo sabe contar aplicados y repetidos: ahí no hay cómo decir «este no», y callarlo
      // haría que el teléfono lo diera por guardado. Ese sí se rechaza entero.
      const cuerpo: any = await c.req.json().catch(() => null);
      alcance.ajenas = await ajenasDelLote(cuenta, cuerpo, leer);
      if (alcance.ajenas.size && cuerpo?.protocolo === undefined) return c.json({ ...OTRA, error: `El envío trae ${alcance.ajenas.size} registro(s) de pacientes de una comunidad que tu cuenta no tiene asignada. No se guardó nada: pídele a coordinación que te la asigne y vuelve a sincronizar.`, ajenas: alcance.ajenas.size }, 403);
      return next();
    }

    // Lista: la ruta la arma completa y aquí se quitan las filas ajenas. Una fila sin comunidad no pasa.
    let hecho = false;
    alcance.soloLoSuyo = async () => {
      const quitadas = new Set<string>();
      if (hecho || c.res.status !== 200) return quitadas;
      hecho = true;
      const cuerpo: any = await c.res.json().catch(() => undefined);
      const filas = regla.filas ? cuerpo?.[regla.filas] : cuerpo;
      const cabeceras = new Headers(c.res.headers);
      cabeceras.delete('content-length');
      cabeceras.delete('etag');
      c.res = undefined;
      if (!Array.isArray(filas)) { c.res = Response.json({ error: 'No se pudo revisar el alcance de esta respuesta.' }, { status: 500 }); return quitadas; }
      const pacienteDe = regla.pacienteDe ?? ((fila: any) => fila?.paciente?.id);
      const suyas = filas.filter((fila) => entraA(cuenta, regla.comunidadDe(fila)));
      const entregadas = new Set(suyas.map(pacienteDe));
      for (const fila of filas) { const id = pacienteDe(fila); if (typeof id === 'string' && !entregadas.has(id)) quitadas.add(id); }
      c.res = new Response(JSON.stringify(regla.filas ? { ...cuerpo, [regla.filas]: suyas } : suyas), { status: 200, headers: cabeceras });
      return quitadas;
    };
    await next();
    await alcance.soloLoSuyo(c);
  };
}
