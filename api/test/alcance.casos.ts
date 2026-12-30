// Autorización por recurso (src/alcance.ts): una cuenta con comunidades asignadas no lee ni cambia a las
// pacientes de otra. Por la API completa, con Valkey real.
// No es una suite aparte: las 15 bases de prueba ya tienen dueña, así que permisos.test.ts carga este archivo
// al final y corre en la suya. Esa suite borra los datos (no las cuentas) antes de cada prueba; por eso aquí
// las cuentas se crean una vez y los expedientes se siembran antes de cada una.
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { comoRol } from './ayuda';
import { ALCANCE, entraA, revisarAlcance } from '../src/alcance';
import { asignarComunidades, crearUsuario, entrar, leerCuenta, listarCuentas, type Rol } from '../src/sesion';

if (!process.env.VALKEY_URL) throw new Error('este archivo lo carga permisos.test.ts, que ya eligió su base de prueba');
const { default: raiz, valkey, contarSinComunidades, avisoSinComunidades } = await import('../src/index');
type Cliente = { login: string; request: (ruta: string, init?: RequestInit) => Promise<Response> };
const CLAVE = 'contrasena-de-prueba';
/** Una cuenta nueva con su sesión. `comunidades` sin definir: sin asignación, como las de antes de este cambio. */
async function cuenta(rol: Rol, comunidades?: string[] | 'todas'): Promise<Cliente> {
  const login = `${rol}-${randomUUID().slice(0, 8)}`;
  await crearUsuario(valkey, { login, rol, nombre: `Prueba ${rol}`, contrasena: CLAVE, ...(rol === 'patologia' ? { cedula: '0000000' } : {}) });
  if (comunidades) expect(await asignarComunidades(valkey, login, comunidades)).toBe(true);
  const r = await entrar(valkey, login, CLAVE, 'pruebas');
  if (!r.ok) throw new Error(`no se pudo entrar como ${rol}`);
  return { login, request: async (ruta, init = {}) => raiz.request(ruta, { ...init, headers: { ...(init.headers as object), authorization: `Bearer ${r.token}` } }) };
}

const json = (body: object = {}) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const paciente = (comunidad: string, o: Record<string, unknown> = {}) => ({
  id: randomUUID(), folio: 'F-' + randomUUID().slice(0, 4), nombre: 'Elvira', apellidoPaterno: 'Montes', apellidoMaterno: 'Lara', nacimiento: '1980-01-01', comunidad,
  municipio: `${comunidad}, Jalisco`, consentimiento: '2026-11-21T10:00:00Z', creadaPor: 'enf-1', creada: '2026-11-21T10:00:00Z', ...o,
});
const estudio = (pacienteId: string, o: Record<string, unknown> = {}) => ({ id: randomUUID(), pacienteId, tipo: 'papanicolaou', fecha: '2026-11-21', resultado: 'pendiente', registradoPor: 'med-1', ...o });
const alta = (p: object) => ({ llave: randomUUID(), tipo: 'alta', paciente: p });
const est = (e: object) => ({ llave: randomUUID(), tipo: 'estudio', estudio: e });
const lote = (...eventos: object[]) => json({ dispositivo: 'tel-1', eventos });
const manana = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date(Date.now() + 86_400_000));

// Dos comunidades. Las cuentas con asignación son de Tuxpan; «ajena» vive en Zozocolco.
const SUYA = 'Tuxpan', OTRA = 'Zozocolco';
function expediente(comunidad: string) {
  const p = paciente(comunidad);
  return {
    p,
    anormal: estudio(p.id, { tipo: 'mastografia', resultado: 'anormal' }), // entra a seguimiento
    incompleto: estudio(p.id, { tipo: 'ultrasonido', clasificacion: 'BI-RADS 0' }), // sale en /seguimiento/incompletos
    enLaboratorio: estudio(p.id), // en la cola de patología
    interpretado: estudio(p.id), // patología lo lee: enfermería lo tiene por avisar
  };
}
const propia = expediente(SUYA), ajena = expediente(OTRA);
const coord = comoRol(raiz, valkey, 'coordinacion');
let enfermera: Cliente, medico: Cliente, patologa: Cliente;
const quien = (rol: Rol) => ({ enfermeria: enfermera, medico, patologia: patologa, coordinacion: coord } as Record<Rol, Pick<Cliente, 'request'>>)[rol];

describe('autorización por recurso', () => {
let conTodas: Cliente;
beforeAll(async () => {
  conTodas = await cuenta('patologia', 'todas');
  enfermera = await cuenta('enfermeria', [SUYA]);
  medico = await cuenta('medico', [SUYA]);
  patologa = await cuenta('patologia', [SUYA]);
});
beforeEach(async () => {
  for (const x of [propia, ajena]) {
    const r = await coord.request('/api/sync', lote(alta(x.p), est(x.anormal), est(x.incompleto), est(x.enLaboratorio), est(x.interpretado)));
    expect(r.status).toBe(200);
    expect((await r.json() as any).aplicados).toBe(5);
    expect((await conTodas.request(`/api/estudios/${x.interpretado.id}/interpretacion`, json({ pacienteId: x.p.id, resultado: 'normal', clasificacion: 'Negativa' }))).status).toBe(200);
    expect((await coord.request('/api/jornadas', json({ comunidad: x.p.comunidad, estado: 'Jalisco', fecha: manana }))).status).toBe(201);
    await valkey.xadd('decisiones', '*', 'tipo', 'separar', 'a', x.p.id, 'b', x.p.id); // una decisión de coordinación sobre cada una
  }
});

// Una por cada ruta que toca pacientes. `ajena`: lo que pide una cuenta de Tuxpan sobre Zozocolco.
// - `rechaza`: la petición entera se rechaza: 403 si pidió una comunidad ajena, o el mismo 404 que si el id no existiera.
// El /sync de aquí es el formato de antes; el protocolo 1, que rechaza por evento, tiene sus pruebas abajo.
// - `quita`: es una lista de varias comunidades; responde 200 sin la fila ajena (y con la propia, para que valga).
type Caso = { como: Rol; ajena: () => [string, RequestInit?]; propia: () => [string, RequestInit?] } & ({ rechaza: true } | { quita: true });
const de = (x: typeof propia) => ({
  paciente: [`/api/pacientes/${x.p.id}`] as [string],
  atendido: [`/api/seguimiento/${x.anormal.id}/atendido`, json({ pacienteId: x.p.id, fechaLimite: '2026-01-01' })] as [string, RequestInit],
  interpretacion: [`/api/estudios/${x.enLaboratorio.id}/interpretacion`, json({ pacienteId: x.p.id, resultado: 'normal', clasificacion: 'Negativa' })] as [string, RequestInit],
  avisado: [`/api/estudios/${x.interpretado.id}/avisado`, json({ pacienteId: x.p.id })] as [string, RequestInit],
});
const lista = (como: Rol, ruta: string): Caso => ({ como, quita: true, ajena: () => [ruta], propia: () => [ruta] });
const CASOS: Record<string, Caso[]> = {
  'POST /api/sync': [
    { como: 'enfermeria', rechaza: true, ajena: () => ['/api/sync', lote(est(estudio(ajena.p.id)))], propia: () => ['/api/sync', lote(est(estudio(propia.p.id)))] },
    { como: 'enfermeria', rechaza: true, ajena: () => ['/api/sync', lote(alta(paciente(OTRA)))], propia: () => ['/api/sync', lote(alta(paciente('tuxpán')))] },
  ],
  'GET /api/pacientes': [{ como: 'enfermeria', rechaza: true, ajena: () => [`/api/pacientes?comunidad=${OTRA}`], propia: () => [`/api/pacientes?comunidad=${SUYA}`] }],
  'GET /api/pacientes/:id': [
    { como: 'enfermeria', rechaza: true, ajena: () => de(ajena).paciente, propia: () => de(propia).paciente },
    { como: 'patologia', rechaza: true, ajena: () => de(ajena).paciente, propia: () => de(propia).paciente },
  ],
  'GET /api/seguimiento': [lista('medico', '/api/seguimiento'), lista('enfermeria', '/api/seguimiento'), lista('medico', `/api/seguimiento?comunidad=${OTRA}`)],
  'GET /api/seguimiento/incompletos': [lista('medico', '/api/seguimiento/incompletos')],
  'POST /api/seguimiento/:estudioId/atendido': [{ como: 'medico', rechaza: true, ajena: () => de(ajena).atendido, propia: () => de(propia).atendido }],
  'GET /api/jornada/:comunidad': [{ como: 'enfermeria', rechaza: true, ajena: () => [`/api/jornada/${OTRA}`], propia: () => [`/api/jornada/${SUYA}`] }],
  'GET /api/jornada/:comunidad/en-vivo': [{ como: 'enfermeria', rechaza: true, ajena: () => [`/api/jornada/${OTRA}/en-vivo`], propia: () => [`/api/jornada/${SUYA}`] }],
  'GET /api/buscar': [lista('enfermeria', '/api/buscar?nombre=Elvira&apellidoPaterno=Montes&apellidoMaterno=Lara'), lista('enfermeria', `/api/buscar?nombre=Elvira&apellidoPaterno=Montes&comunidad=${OTRA}`)],
  'GET /api/patologia': [lista('patologia', '/api/patologia'), lista('patologia', `/api/patologia?comunidad=${OTRA}`)],
  'POST /api/estudios/:id/interpretacion': [{ como: 'patologia', rechaza: true, ajena: () => de(ajena).interpretacion, propia: () => de(propia).interpretacion }],
  'POST /api/estudios/:id/avisado': [{ como: 'enfermeria', rechaza: true, ajena: () => de(ajena).avisado, propia: () => de(propia).avisado }],
  'GET /api/jornadas': [lista('enfermeria', '/api/jornadas')],
  'GET /api/decisiones': [lista('enfermeria', '/api/decisiones')],
};
/** Lo que identifica a cada una en una respuesta: su id o, en la lista de jornadas, su comunidad. */
const trae = (texto: string, x: typeof propia) => texto.includes(x.p.id) || texto.includes(`"comunidad":"${x.p.comunidad}"`);
const todo = async (como: Pick<Cliente, 'request'>) => {
  const p = await como.request(`/api/pacientes/${ajena.p.id}`);
  return p.status === 200 ? JSON.stringify(await p.json()) : `${p.status}`;
};

describe('toda ruta declara su alcance', () => {
  const rutas = [...new Set(raiz.routes.filter((r) => r.method !== 'ALL' && r.path.startsWith('/api/')).map((r) => `${r.method} ${r.path}`))].sort();

  it('las rutas de la API y las reglas de alcance.ts son las mismas: una ruta nueva sin regla hace fallar esto', () => {
    expect(rutas.length).toBeGreaterThan(20);
    expect(rutas).toEqual(Object.keys(ALCANCE).sort());
  });

  it('cada ruta que toca pacientes tiene aquí su caso con una cuenta de otra comunidad', () => {
    const tocan = Object.entries(ALCANCE).filter(([, r]) => r.tipo !== 'sin-pacientes' && r.tipo !== 'coordinacion').map(([firma]) => firma);
    expect(Object.keys(CASOS).sort()).toEqual(tocan.sort());
  });

  it('la bitácora de lecturas es de coordinación y de nadie más, ni de una cuenta con «todas»', async () => {
    expect(ALCANCE['GET /api/bitacora/lecturas']).toEqual({ tipo: 'coordinacion' });
    expect((await coord.request('/api/bitacora/lecturas')).status).toBe(200);
    for (const otra of [medico, enfermera, patologa, conTodas]) expect((await otra.request('/api/bitacora/lecturas')).status).toBe(403);
  });

  it('una ruta sin regla no le contesta a nadie, ni a coordinación', async () => {
    const app = new Hono<{ Variables: { cuenta: unknown } }>();
    app.use('*', async (c, next) => { c.set('cuenta', { login: 'c', rol: 'coordinacion', nombre: 'C' }); await next(); });
    app.use('*', revisarAlcance({ comunidadDePaciente: async () => null, pacienteDeEstudio: async () => null }));
    app.get('/api/nueva', (c) => c.json({ pacientes: ['dato'] }));
    app.get('/api/salud', (c) => c.json({ ok: true }));
    expect((await app.request('/api/nueva')).status).toBe(403);
    expect((await app.request('/api/salud')).status).toBe(200);
  });

  it('lo que cruza comunidades es solo de coordinación, también para la revisión de alcance', async () => {
    for (const [firma, regla] of Object.entries(ALCANCE)) {
      if (regla.tipo !== 'coordinacion') continue;
      const [method, ruta] = firma.split(' ');
      expect((await medico.request(ruta!.replace(/:[^/]+/g, 'x'), { method })).status, firma).toBe(403);
    }
  });
});

describe('una cuenta de otra comunidad', () => {
  for (const [firma, casos] of Object.entries(CASOS)) for (const [i, caso] of casos.entries()) {
    it(`${firma} (${caso.como}${casos.length > 1 ? `, caso ${i + 1}` : ''}): ${'rechaza' in caso ? 'rechazo' : 'sin la fila ajena'}`, async () => {
      const antes = await todo(coord);
      const lecturas = await valkey.xlen('lecturas'), cambios = await valkey.xlen('eventos');
      const r = await quien(caso.como).request(...caso.ajena());
      if ('rechaza' in caso) {
        // No leyó nada: no queda renglón de «leyó». En la bitácora de cambios los rechazos nunca se anotaron, y sigue igual.
        expect(await valkey.xlen('lecturas'), 'un rechazo por alcance no deja renglón de lectura').toBe(lecturas);
        expect(await valkey.xlen('eventos'), 'ni cambia nada').toBe(cambios);
        if (ALCANCE[firma]!.tipo === 'paciente' || ALCANCE[firma]!.tipo === 'estudio') {
          // Igual, byte por byte, que pedir un id que no existe: probar ids no dice cuáles hay.
          const [ruta, init] = caso.ajena(), nadie = randomUUID();
          const todo = async (x: Response) => [x.status, await x.text(), [...x.headers].sort()];
          const noExiste = await quien(caso.como).request(ruta.replace(/[0-9a-f-]{36}/, nadie), init);
          expect(r.status).toBe(404);
          expect(await todo(noExiste)).toEqual(await todo(r));
          if (init?.body) {
            // Con el cuerpo mal también: el orden de las validaciones no delata nada.
            const mal = json({});
            const [a, b] = [await quien(caso.como).request(ruta, mal), await quien(caso.como).request(ruta.replace(/[0-9a-f-]{36}/, nadie), mal)];
            expect(a.status).toBe(400);
            expect(await todo(b)).toEqual(await todo(a));
          }
        } else {
          expect(r.status).toBe(403);
          expect(await r.json()).toMatchObject({ motivo: 'otra-comunidad' });
        }
        expect(await todo(coord), 'la ficha ajena no cambió').toBe(antes);
        // La misma petición sobre una paciente de su comunidad sí pasa la revisión.
        const suya = await quien(caso.como).request(...caso.propia());
        expect(suya.status, 'con una paciente de su comunidad').not.toBe(403);
        expect(suya.status, 'con una paciente de su comunidad').not.toBe(404);
        expect(suya.status).toBeLessThan(500);
      } else {
        expect(r.status).toBe(200);
        const texto = await r.text();
        expect(trae(texto, ajena), 'trae a la paciente ajena').toBe(false);
        // Para que la prueba valga: a coordinación la misma lista sí le trae la ajena, y a esta cuenta, la suya.
        const completa = await (await coord.request(...(firma === 'GET /api/patologia' || caso.como !== 'enfermeria' ? caso.ajena() : ['/api/pacientes/' + ajena.p.id] as [string]))).text();
        expect(trae(completa, ajena), 'coordinación sí la ve').toBe(true);
        if (!caso.ajena()[0].includes(`comunidad=${OTRA}`)) expect(trae(texto, propia), 'trae a la suya').toBe(true);
      }
    });
  }

  it('en /sync con el formato de antes, que no sabe rechazar un evento, no se guarda nada del lote', async () => {
    const nueva = paciente(SUYA), r = await enfermera.request('/api/sync', lote(alta(nueva), est(estudio(ajena.p.id))));
    expect(r.status).toBe(403);
    expect((await r.json() as any).ajenas).toBe(1);
    expect((await coord.request(`/api/pacientes/${nueva.id}`)).status).toBe(404);
    // Sin el registro ajeno, el mismo lote entra.
    expect((await enfermera.request('/api/sync', lote(alta(nueva), est(estudio(nueva.id))))).status).toBe(200);
  });

  const v1 = (...eventos: object[]) => json({ protocolo: 1, dispositivo: 'tel-1', eventos });
  it('en /sync, protocolo 1: lo propio del lote entra y lo ajeno se rechaza evento por evento, no reintentable', async () => {
    const nueva = paciente(SUYA), suyo = estudio(nueva.id), ajeno = estudio(ajena.p.id), deOtra = paciente(OTRA);
    const eventos = [est(ajeno), alta(nueva), alta(deOtra), est(suyo), est(estudio(deOtra.id))];
    const r = await enfermera.request('/api/sync', v1(...eventos));
    expect(r.status).toBe(200); // la cola del teléfono no se atora
    const { resultados } = await r.json() as any, rechazo = { estado: 'rechazado', motivo: 'otra-comunidad', reintentable: false };
    expect(resultados).toEqual([
      { llave: (eventos[0] as any).llave, ...rechazo }, expect.objectContaining({ llave: (eventos[1] as any).llave, estado: 'aplicado' }),
      { llave: (eventos[2] as any).llave, ...rechazo }, expect.objectContaining({ llave: (eventos[3] as any).llave, estado: 'aplicado' }),
      { llave: (eventos[4] as any).llave, ...rechazo },
    ]);
    const guardada = await (await coord.request(`/api/pacientes/${nueva.id}`)).json() as any;
    expect(guardada.estudios.map((e: any) => e.id)).toEqual([suyo.id]);
    expect((await coord.request(`/api/pacientes/${deOtra.id}`)).status).toBe(404);
    expect(JSON.stringify(await (await coord.request(`/api/pacientes/${ajena.p.id}`)).json())).not.toContain(ajeno.id);
    // El teléfono no lo repite solo. Si la persona lo reintenta cuando coordinación ya le asignó la comunidad, el mismo evento entra.
    await asignarComunidades(valkey, enfermera.login, [SUYA, OTRA]);
    try {
      expect((await (await enfermera.request('/api/sync', v1(eventos[0]!))).json() as any).resultados[0].estado).toBe('aplicado');
    } finally { await asignarComunidades(valkey, enfermera.login, [SUYA]); }
  });

  it('en /sync, el rechazo por otra comunidad solo dice el hecho: ni la comunidad ni datos de la paciente', async () => {
    for (const cuerpo of [v1(est(estudio(ajena.p.id))), lote(est(estudio(ajena.p.id)))]) {
      const texto = await (await enfermera.request('/api/sync', cuerpo)).text();
      expect(texto).toContain('otra-comunidad');
      for (const dato of [OTRA, ajena.p.id, ajena.p.nombre, ajena.p.apellidoPaterno, ajena.p.folio, ajena.p.nacimiento]) expect(texto).not.toContain(dato);
    }
    // El compromiso documentado: una que no existe contesta distinto, y se puede reintentar.
    const r = await (await enfermera.request('/api/sync', v1(est(estudio(randomUUID()))))).json() as any;
    expect(r.resultados[0]).toMatchObject({ estado: 'rechazado', motivo: 'paciente-pendiente', reintentable: true });
  });

  it('en /sync, protocolo 1: tampoco se lleva a una ajena a su comunidad ni entra un alta con el id de una ajena', async () => {
    const mudar = { llave: randomUUID(), tipo: 'actualizacion', actualizacion: { pacienteId: ajena.p.id, versionBase: 1, campos: { comunidad: SUYA }, autor: 'enf-1', fecha: '2026-11-22T10:00:00Z' } };
    const r = await (await enfermera.request('/api/sync', v1(mudar, alta({ ...ajena.p, comunidad: SUYA })))).json() as any;
    expect(r.resultados.map((x: any) => x.motivo)).toEqual(['otra-comunidad', 'otra-comunidad']);
    expect((await (await coord.request(`/api/pacientes/${ajena.p.id}`)).json() as any).comunidad).toBe(OTRA);
  });

  it('la búsqueda no pierde a las propias cuando hay más ajenas que `k` por delante', async () => {
    const r0 = await coord.request('/api/sync', lote(...[1, 2, 3, 4].map(() => alta(paciente(OTRA)))));
    expect(r0.status).toBe(200);
    const buscar = async (como: Pick<Cliente, 'request'>) => (await (await como.request(`/api/buscar?nombre=Elvira&apellidoPaterno=Montes&apellidoMaterno=Lara&comunidad=${OTRA}&k=2`)).json() as any).resultados.map((x: any) => x.paciente);
    // Para que valga: sin límite, las dos primeras son de la otra comunidad.
    expect((await buscar(coord)).map((p: any) => p.comunidad)).toEqual([OTRA, OTRA]);
    expect((await buscar(enfermera)).map((p: any) => p.id)).toEqual([propia.p.id]);
  });

  it('un posible duplicado de otra comunidad: el teléfono solo sabe que existe; el par queda para coordinación', async () => {
    const gemela = paciente(SUYA); // mismo nombre y nacimiento que la ajena y que la propia
    for (const cuerpo of [v1(alta(gemela)), lote(alta(paciente(SUYA)))]) {
      const r = await enfermera.request('/api/sync', cuerpo), texto = await r.text(), d = JSON.parse(texto);
      expect(r.status).toBe(200);
      expect(texto).not.toContain(ajena.p.id);
      expect(d.posiblesDuplicados.map((x: any) => x.con)).toContain(propia.p.id);
      expect(d.duplicadosFuera).toBe(1);
    }
    expect(JSON.stringify(await (await coord.request('/api/duplicados')).json())).toContain(ajena.p.id);
    // A coordinación le llega como antes.
    const completo = await (await coord.request('/api/sync', v1(alta(paciente(SUYA))))).json() as any;
    expect(completo.posiblesDuplicados.map((x: any) => x.con)).toContain(ajena.p.id);
    expect(completo.duplicadosFuera).toBeUndefined();
  });

  it('no puede llevarse a una paciente ajena a su comunidad, ni mandar una suya a otra', async () => {
    const cambio = (pacienteId: string, comunidad: string) => lote({ llave: randomUUID(), tipo: 'actualizacion', actualizacion: { pacienteId, versionBase: 1, campos: { comunidad }, autor: 'enf-1', fecha: '2026-11-22T10:00:00Z' } });
    expect((await enfermera.request('/api/sync', cambio(ajena.p.id, SUYA))).status).toBe(403);
    expect((await enfermera.request('/api/sync', cambio(propia.p.id, OTRA))).status).toBe(403);
    expect((await (await coord.request(`/api/pacientes/${ajena.p.id}`)).json() as any).comunidad).toBe(OTRA);
  });

  it('un alta con el id de una paciente ajena tampoco entra, aunque diga su comunidad', async () => {
    expect((await enfermera.request('/api/sync', lote(alta({ ...ajena.p, comunidad: SUYA })))).status).toBe(403);
  });

  it('sin decir comunidad no baja pacientes', async () => {
    expect((await enfermera.request('/api/pacientes')).status).toBe(403);
  });

  it('la comunidad se compara sin mayúsculas ni acentos', async () => {
    expect((await enfermera.request('/api/pacientes?comunidad=TUXPÁN')).status).toBe(200);
    expect(entraA({ login: 'x', rol: 'medico', nombre: 'X', comunidades: ['San Martín Peras'] }, 'san  martin peras')).toBe(true);
  });
});

describe('el alcance y la bitácora de lecturas', () => {
  const renglones = async () => ((await valkey.xrange('lecturas', '-', '+')) as [string, string[]][]).map(([, plano]) => {
    const f: Record<string, string> = {};
    for (let i = 0; i < plano.length; i += 2) f[plano[i]!] = plano[i + 1]!;
    return f;
  });
  const alPedir = async (como: Pick<Cliente, 'request'>, ruta: string) => {
    const antes = await valkey.xlen('lecturas'), r = await como.request(ruta);
    return { r, nuevos: (await renglones()).slice(antes) };
  };
  const LISTAS: [Rol, string][] = [['medico', '/api/seguimiento'], ['enfermeria', '/api/seguimiento'], ['medico', '/api/seguimiento/incompletos'], ['patologia', '/api/patologia'],
    ['enfermeria', '/api/buscar?nombre=Elvira&apellidoPaterno=Montes&apellidoMaterno=Lara']];

  it.each(LISTAS)('de una lista filtrada (%s, %s) se anota solo lo que se entregó', async (rol, ruta) => {
    const { r, nuevos } = await alPedir(quien(rol), ruta);
    expect(r.status).toBe(200);
    expect(trae(await r.text(), propia)).toBe(true);
    expect(nuevos).toHaveLength(1);
    expect(nuevos[0]).toMatchObject({ n: '1', pacienteId: propia.p.id }); // la ajena estaba en la lista completa y no se cuenta
    expect(JSON.stringify(nuevos)).not.toContain(ajena.p.id);
    // Para que valga: a coordinación la misma lista le anota las dos.
    const completa = await alPedir(coord, ruta);
    expect(completa.nuevos).toHaveLength(1);
    expect(completa.nuevos[0]).toMatchObject({ n: '2' });
    expect(completa.nuevos[0]!.pacientes!.split(',').sort()).toEqual([propia.p.id, ajena.p.id].sort());
  });

  it('una lista que se quedó vacía al quitar lo ajeno no deja renglón', async () => {
    for (const [rol, ruta] of [['medico', `/api/seguimiento?comunidad=${OTRA}`], ['medico', `/api/seguimiento/incompletos?comunidad=${OTRA}`], ['patologia', `/api/patologia?comunidad=${OTRA}`]] as [Rol, string][]) {
      const { r, nuevos } = await alPedir(quien(rol), ruta);
      expect(r.status, ruta).toBe(200);
      expect(await r.json(), ruta).toEqual([]);
      expect(nuevos, ruta).toEqual([]);
    }
  });

  it('una cuenta sin comunidades no deja renglones: no leyó a nadie', async () => {
    const sin = await cuenta('medico');
    for (const ruta of ['/api/seguimiento', '/api/seguimiento/incompletos', `/api/pacientes/${propia.p.id}`, `/api/pacientes?comunidad=${SUYA}`]) {
      const { r, nuevos } = await alPedir(sin, ruta);
      expect(r.status, ruta).not.toBe(500);
      expect(nuevos, ruta).toEqual([]);
    }
  });

  it('si la lectura no se puede anotar, la lista filtrada tampoco se entrega', async () => {
    const original = valkey.call.bind(valkey);
    const espia = vi.spyOn(valkey, 'call').mockImplementation(((comando: string, ...args: unknown[]) => (comando === 'xadd' && args[0] === 'lecturas' ? Promise.reject(new Error('OOM de prueba')) : original(comando, ...(args as string[])))) as typeof valkey.call);
    try {
      const r = await medico.request('/api/seguimiento');
      expect(r.status).toBe(503);
      expect(JSON.stringify(await r.json())).not.toContain(propia.p.id);
    } finally { espia.mockRestore(); }
    expect((await medico.request('/api/seguimiento')).status).toBe(200); // y vuelve sola
  });
});

describe('una paciente ajena no se distingue de una que no existe', () => {
  /** Los comandos que la API le manda a Valkey para contestar una petición. */
  async function comandos(como: Pick<Cliente, 'request'>, ruta: string, init?: RequestInit) {
    const espia = vi.spyOn(valkey, 'sendCommand');
    try {
      const r = await como.request(ruta, init);
      await r.text();
      return { estado: r.status, n: espia.mock.calls.length };
    } finally { espia.mockRestore(); }
  }

  it('la ficha: la misma respuesta y el mismo trabajo, no el doble', async () => {
    await enfermera.request(`/api/pacientes/${randomUUID()}`); // la primera petición a una base nueva además le pone su época
    const ajenaR = await comandos(enfermera, `/api/pacientes/${ajena.p.id}`), nadie = await comandos(enfermera, `/api/pacientes/${randomUUID()}`);
    expect(ajenaR.n).toBeGreaterThan(0);
    expect([ajenaR.estado, nadie.estado]).toEqual([404, 404]);
    expect(nadie.n).toBe(ajenaR.n);
  });

  it('las rutas por estudio: a lo más cambia lo que cuesta buscar de quién es', async () => {
    for (const [rol, x] of [['medico', de(ajena).atendido], ['patologia', de(ajena).interpretacion], ['enfermeria', de(ajena).avisado]] as [Rol, [string, RequestInit]][]) {
      const [ruta, init] = x;
      const ajenaR = await comandos(quien(rol), ruta, init), nadie = await comandos(quien(rol), ruta.replace(/[0-9a-f-]{36}/, randomUUID()), init);
      expect(nadie.estado, ruta).toBe(ajenaR.estado);
      expect(Math.abs(nadie.n - ajenaR.n), `${ruta}: ${ajenaR.n} con la ajena, ${nadie.n} con una que no existe`).toBeLessThanOrEqual(3);
      // Antes la ajena daba la vuelta entera otra vez y la que no existía no: casi el doble.
      expect(Math.max(nadie.n, ajenaR.n) / Math.min(nadie.n, ajenaR.n), ruta).toBeLessThan(1.5);
    }
  });

  it('a quien no tiene límite no le cuesta la vuelta de más', async () => {
    const [limitada, total] = [await comandos(enfermera, `/api/pacientes/${randomUUID()}`), await comandos(coord, `/api/pacientes/${randomUUID()}`)];
    expect(total.estado).toBe(404);
    expect(total.n).toBeLessThan(limitada.n);
  });
});

describe('el tablero en vivo', () => {
  it('si a la cuenta le quitan la comunidad con el tablero abierto, ya no recibe el siguiente aviso', async () => {
    const enf = await cuenta('enfermeria', [SUYA]);
    const ctrl = new AbortController(), r = await enf.request(`/api/jornada/${SUYA}/en-vivo`, { signal: ctrl.signal });
    expect(r.status).toBe(200);
    const lector = r.body!.getReader(), texto = new TextDecoder();
    let recibido = texto.decode((await lector.read()).value);
    expect(recibido).toContain('event: estado');
    // Mientras la tiene, los avisos llegan.
    const primera = paciente(SUYA), segunda = paciente(SUYA);
    expect((await coord.request('/api/sync', lote(alta(primera)))).status).toBe(200);
    while (!recibido.includes(primera.id)) { const { value, done } = await lector.read(); if (done) break; recibido += texto.decode(value); }
    expect(recibido).toContain(primera.id);
    expect(await asignarComunidades(valkey, enf.login, [OTRA])).toBe(true);
    expect((await coord.request('/api/sync', lote(alta(segunda)))).status).toBe(200);
    for (;;) { const { value, done } = await lector.read(); if (done) break; recibido += texto.decode(value); } // la API cierra
    ctrl.abort();
    expect(recibido).not.toContain(segunda.id);
  }, 20_000);
});

describe('las cuentas que no ven a nadie', () => {
  it('/api/salud dice cuántas cuentas activas no tienen comunidades ni alcance total: solo el número', async () => {
    const antes = await contarSinComunidades();
    const sin = await cuenta('enfermeria'), vacia = await cuenta('medico');
    await valkey.hset(`usuario:${vacia.login}`, 'comunidades', '[]');
    await cuenta('medico', [SUYA]); await cuenta('patologia', 'todas'); await cuenta('coordinacion'); // estas no cuentan
    const suspendida = await cuenta('enfermeria');
    await valkey.hset(`usuario:${suspendida.login}`, 'suspendida', '2026-11-21T10:00:00Z'); // no está activa
    expect(await contarSinComunidades()).toBe(antes + 2);
    const salud = await raiz.request('/api/salud'), cuerpo = await salud.json() as any;
    expect(cuerpo.cuentasSinComunidades).toBe(antes + 2);
    expect(JSON.stringify(cuerpo)).not.toContain(sin.login);
    expect(await asignarComunidades(valkey, sin.login, [SUYA])).toBe(true);
    expect(await contarSinComunidades()).toBe(antes + 1);
  });

  it('el aviso del arranque dice cuántas y cómo arreglarlo; con cero no hay aviso', () => {
    expect(avisoSinComunidades(0)).toBeNull();
    expect(avisoSinComunidades(3)).toMatch(/^\[alcance\] 3 cuenta\(s\) activa\(s\) sin comunidades asignadas.*usuario comunidades/);
  });
});

describe('quién no tiene límite', () => {
  // Las cuentas de antes de este cambio no traen el campo. Solo coordinación ve todo sin que se le asigne.
  const nadaDeNadie = async (c: Cliente) => {
    for (const x of [propia, ajena]) {
      expect((await c.request(`/api/pacientes/${x.p.id}`)).status).toBe(404);
      expect((await c.request(`/api/pacientes?comunidad=${x.p.comunidad}`)).status).toBe(403);
      expect((await c.request('/api/sync', lote(est(estudio(x.p.id))))).status).toBe(403);
      for (const ruta of ['/api/jornadas', '/api/seguimiento', '/api/decisiones', '/api/buscar?nombre=Elvira&apellidoPaterno=Montes']) {
        const r = await c.request(ruta);
        expect(r.status).toBe(200);
        expect(trae(await r.text(), x)).toBe(false);
      }
    }
  };
  it.each(['enfermeria', 'medico', 'patologia'] as const)('una cuenta de %s sin asignación no entra a ninguna paciente', async (rol) => {
    const vieja = await cuenta(rol);
    expect((await leerCuenta(valkey, vieja.login))!.comunidades).toBeUndefined();
    if (rol !== 'patologia') return nadaDeNadie(vieja);
    expect((await vieja.request(`/api/pacientes/${ajena.p.id}`)).status).toBe(404);
    expect(trae(await (await vieja.request('/api/patologia')).text(), propia)).toBe(false);
  });

  it('con la asignación guardada como cadena vacía tampoco entra a ninguna', async () => {
    const e = await cuenta('enfermeria', [SUYA]);
    await valkey.hset(`usuario:${e.login}`, 'comunidades', '');
    expect((await leerCuenta(valkey, e.login))!.comunidades).toBeUndefined();
    await nadaDeNadie(e);
  });

  it('coordinación sin asignación ve todo', async () => {
    const c = await cuenta('coordinacion');
    expect((await leerCuenta(valkey, c.login))!.comunidades).toBeUndefined();
    expect((await c.request(`/api/pacientes/${ajena.p.id}`)).status).toBe(200);
    expect(trae(await (await c.request('/api/decisiones')).text(), ajena)).toBe(true);
  });

  it('una cuenta a la que se le dio «todas» a propósito entra a todo', async () => {
    const e = await cuenta('enfermeria', 'todas');
    expect((await leerCuenta(valkey, e.login))!.comunidades).toBe('todas');
    expect((await listarCuentas(valkey)).find((c) => c.login === e.login)!.comunidades).toBe('todas');
    expect((await e.request(`/api/pacientes/${ajena.p.id}`)).status).toBe(200);
    expect((await e.request(`/api/pacientes?comunidad=${OTRA}`)).status).toBe(200);
    expect(trae(await (await e.request('/api/jornadas')).text(), ajena)).toBe(true);
    expect(trae(await (await e.request('/api/decisiones')).text(), ajena)).toBe(true);
    expect((await e.request('/api/sync', lote(est(estudio(ajena.p.id))))).status).toBe(200);
  });

  it('coordinación ve todo aunque tenga comunidades asignadas', async () => {
    const c = await cuenta('coordinacion', [SUYA]);
    expect((await c.request(`/api/pacientes/${ajena.p.id}`)).status).toBe(200);
    expect(trae(await (await c.request('/api/seguimiento')).text(), ajena)).toBe(true);
  });
});

describe('la asignación en la cuenta', () => {
  it('aplica en la siguiente petición, sin volver a entrar, y se puede quitar', async () => {
    const e = await cuenta('enfermeria');
    const ver = async () => (await e.request(`/api/pacientes/${ajena.p.id}`)).status;
    expect(await ver()).toBe(404); // nace sin ninguna
    await asignarComunidades(valkey, e.login, [SUYA]);
    expect(await ver()).toBe(404);
    await asignarComunidades(valkey, e.login, [SUYA, OTRA]);
    expect(await ver()).toBe(200);
    await asignarComunidades(valkey, e.login, []); // ninguna
    expect(await ver()).toBe(404);
    await asignarComunidades(valkey, e.login, 'todas');
    expect(await ver()).toBe(200);
    await asignarComunidades(valkey, e.login, null); // sin asignación: ninguna
    expect(await ver()).toBe(404);
  });

  it('cambiar la contraseña no la borra', async () => {
    const e = await cuenta('enfermeria', [SUYA]);
    await crearUsuario(valkey, { login: e.login, rol: 'enfermeria', nombre: 'Otra vez', contrasena: CLAVE });
    expect((await leerCuenta(valkey, e.login))!.comunidades).toEqual([SUYA]);
    expect((await listarCuentas(valkey)).find((c) => c.login === e.login)!.comunidades).toEqual([SUYA]);
  });

  it('un dato que no se puede leer deja a la cuenta sin ninguna comunidad, no con todas', async () => {
    const e = await cuenta('enfermeria', [SUYA]);
    await valkey.hset(`usuario:${e.login}`, 'comunidades', 'no-es-json');
    expect((await leerCuenta(valkey, e.login))!.comunidades).toEqual([]);
    expect((await e.request(`/api/pacientes/${propia.p.id}`)).status).toBe(404);
  });

  it('asignar y quitar comunidades queda en la bitácora', async () => {
    const e = await cuenta('enfermeria');
    await asignarComunidades(valkey, e.login, [SUYA, OTRA]);
    await asignarComunidades(valkey, e.login, 'todas');
    await asignarComunidades(valkey, e.login, null);
    const filas = (await valkey.xrange('eventos', '-', '+')).map(([, plano]) => Object.fromEntries(plano.flatMap((_, i) => (i % 2 ? [] : [[plano[i], plano[i + 1]]]))));
    expect(filas.filter((f) => f.cuenta === e.login)).toEqual([
      { tipo: 'comunidades-asignadas', autor: 'consola', cuenta: e.login, comunidades: JSON.stringify([SUYA, OTRA]) },
      { tipo: 'comunidades-asignadas', autor: 'consola', cuenta: e.login, comunidades: 'todas' },
      { tipo: 'comunidades-asignadas', autor: 'consola', cuenta: e.login, comunidades: 'ninguna' },
    ]);
    const visibles = await (await coord.request('/api/bitacora')).json() as any[];
    expect(visibles.filter((f) => f.tipo === 'comunidades-asignadas' && f.cuenta === e.login)).toHaveLength(3);
    const antes = await valkey.xlen('eventos');
    await asignarComunidades(valkey, 'nadie', [SUYA]);
    expect(await valkey.xlen('eventos')).toBe(antes); // una cuenta que no existe no deja rastro
  });

  it('una cuenta que no existe no se puede asignar', async () => {
    expect(await asignarComunidades(valkey, 'nadie', [SUYA])).toBe(false);
    expect(await valkey.exists('usuario:nadie')).toBe(0);
  });
});
});
