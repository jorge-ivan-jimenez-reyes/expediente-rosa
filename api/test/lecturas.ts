// Bitácora de lecturas: quién abrió qué ficha.
// No es un .test.ts: ya no quedan bases de prueba libres (1 a 15), así que reto1.test.ts lo carga al
// final y corre en su base, después de sus pruebas. Aquí todo va dentro de un describe que la vacía.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { comoRol } from './ayuda';

const { default: raiz, api, valkey, SIN_LECTURA, MAX_IDS_LECTURA, comandoLectura, diasLecturas, corteLecturas } = await import('../src/index');
const coord = comoRol(raiz, valkey, 'coordinacion', 'Coordinación Ficticia');
const enfermera = comoRol(raiz, valkey, 'enfermeria', 'Enfermera Ficticia');
const medico = comoRol(raiz, valkey, 'medico', 'Médica Ficticia');
const patologa = comoRol(raiz, valkey, 'patologia', 'Patóloga Ficticia');
type Cliente = typeof coord;

const json = (body: object) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const paciente = (o: Record<string, unknown> = {}) => ({
  id: randomUUID(), folio: 'LEC-' + randomUUID().slice(0, 6), nombre: 'Ficticia', apellidoPaterno: 'Prueba' + randomUUID().slice(0, 5), edad: 50,
  consentimiento: '2026-11-21T10:00:00Z', creadaPor: 'enf-1', creada: '2026-11-21T10:00:00Z', comunidad: 'Lecturas', ...o,
});
/** 60 apellidos que no comparten ni las dos primeras letras: ninguno cae en el bloque de otro (ver llavesBloque). */
const apellidoDistinto = (i: number) => `${'BDFKLMNPRSTX'[i % 12]}${'aeiou'[Math.floor(i / 12) % 5]}ndal`;
const estudio = (pacienteId: string, o: Record<string, unknown> = {}) => ({ id: randomUUID(), pacienteId, tipo: 'mastografia', fecha: '2026-11-21', resultado: 'normal', registradoPor: 'med-1', ...o });
const alta = (p: object) => ({ llave: randomUUID(), tipo: 'alta', paciente: p });
const est = (e: object) => ({ llave: randomUUID(), tipo: 'estudio', estudio: e });
async function sync(...eventos: object[]) {
  const r = await coord.request('/api/sync', json({ protocolo: 1, dispositivo: 'tel-lecturas', eventos }));
  expect(r.status).toBe(200);
  return ((await r.json()) as any).resultados as any[];
}

type Renglon = Record<string, string> & { id: string };
/** Los renglones crudos del stream, el más viejo primero. */
async function renglones(): Promise<Renglon[]> {
  const filas = (await valkey.xrange('lecturas', '-', '+')) as [string, string[]][];
  return filas.map(([id, plano]) => { const f: Record<string, string> = { id }; for (let i = 0; i < plano.length; i += 2) f[plano[i]!] = plano[i + 1]!; return f as Renglon; });
}
/** Hace la petición y devuelve los renglones que dejó. */
async function alPedir(como: Cliente, ruta: string, init?: RequestInit) {
  const antes = await valkey.xlen('lecturas');
  const r = await como.request(ruta, init);
  const cuerpo = r.status === 304 ? null : await r.json();
  return { r, cuerpo: cuerpo as any, nuevos: (await renglones()).slice(antes) };
}

// Sembrado una vez: una ficha con seguimiento, otra incompleta, un papanicolaou en laboratorio, un par parecido y un conflicto.
const ana = paciente({ nombre: 'Anastasia', apellidoPaterno: 'Robledo', apellidoMaterno: 'Dimas', folio: 'LEC-ANA' });
const bea = paciente({ nombre: 'Beatriz', apellidoPaterno: 'Zamudio', folio: 'LEC-BEA' });
const gemela = paciente({ nombre: 'Leticia', apellidoPaterno: 'Quiroga', apellidoMaterno: 'Orta', edad: undefined, nacimiento: '1986-08-01' });
const gemela2 = paciente({ nombre: 'Leticia', apellidoPaterno: 'Quiroga', apellidoMaterno: 'Orta', edad: undefined, nacimiento: '1986-08-01' });
const anormal = estudio(ana.id, { resultado: 'anormal', clasificacion: 'BI-RADS 4' });
const incompleto = estudio(bea.id, { tipo: 'ultrasonido', resultado: 'pendiente', clasificacion: 'BI-RADS 0' });
const pap = estudio(bea.id, { tipo: 'papanicolaou', resultado: 'pendiente' });
const chocado = estudio(ana.id);

describe('bitácora de lecturas', () => {
  beforeAll(async () => {
    await valkey.flushdb();
    await sync(alta(ana), alta(bea), alta(gemela), alta(gemela2), est(anormal), est(incompleto), est(pap), est(chocado));
    expect((await sync(est({ ...chocado, pacienteId: bea.id })))[0].estado).toBe('conflicto');
    await valkey.del('lecturas');
  });
  afterAll(async () => { await valkey.del('lecturas'); }); // lo demás lo borra quien lo carga

  // Un `use()` queda registrado como ALL con comodín y no es una ruta. Un `all('/algo')` sí lo es, y cuenta como las demás.
  const firmas = (rutas: { method: string; path: string }[]) => [...new Set(rutas.filter((r) => r.method !== 'ALL' || !r.path.includes('*')).map((r) => `${r.method} ${r.path}`))];
  const conLee = firmas(api.routes.filter((r) => (r.handler as { lectura?: boolean }).lectura));

  describe('ninguna ruta entrega fichas sin dejar renglón', () => {
    it('cada ruta de /api lleva lee() o está en SIN_LECTURA con su porqué', () => {
      const todas = firmas(api.routes);
      expect(todas.length).toBeGreaterThan(20);
      // Si alguien registra una ruta de /api fuera de `app`, esta prueba no la vería.
      expect(firmas(raiz.routes.filter((r) => r.path.startsWith('/api/'))).sort()).toEqual(todas.slice().sort());
      for (const firma of todas) {
        const lee = conLee.includes(firma), exenta = firma in SIN_LECTURA;
        expect(lee || exenta, `${firma}: si entrega datos de pacientes ponle lee(); si no, agrégala a SIN_LECTURA diciendo por qué`).toBe(true);
        expect(lee && exenta, `${firma}: lleva lee() y también está en SIN_LECTURA`).toBe(false);
      }
      expect(Object.keys(SIN_LECTURA).filter((f) => !todas.includes(f)), 'rutas de SIN_LECTURA que ya no existen').toEqual([]);
      for (const porque of Object.values(SIN_LECTURA)) expect(porque.length).toBeGreaterThan(3);
    });

    it('una ruta con lee() que contesta sin decir de quién eran los datos no entrega nada', async () => {
      const { Hono } = await import('hono');
      const lee = api.routes.find((r) => (r.handler as { lectura?: boolean }).lectura)!.handler;
      const suelta = new Hono().get('/x', async (c, next) => { c.set('cuenta' as never, { nombre: 'x', login: 'x', rol: 'medico' } as never); await next(); }, lee as never, (c) => c.json({ nombre: 'dato de una paciente' }));
      const silencio = vi.spyOn(console, 'error').mockImplementation(() => {});
      const r = await suelta.request('/x');
      silencio.mockRestore();
      expect(r.status).toBe(500);
      expect(await r.text()).not.toContain('dato de una paciente');
    });
  });

  describe('cada ruta que lee pacientes deja un renglón', () => {
    // Una por ruta con lee(): quién pide, qué pide y qué tiene que decir el renglón.
    const CASOS: Record<string, { como: Cliente; ruta: () => string; init?: RequestInit; renglon: (cuerpo: any) => Record<string, unknown> }> = {
      'GET /api/pacientes': { como: enfermera, ruta: () => '/api/pacientes?comunidad=LECTURAS', renglon: () => ({ n: '4', comunidad: 'lecturas', rol: 'enfermeria' }) },
      'GET /api/pacientes/:id': { como: medico, ruta: () => `/api/pacientes/${ana.id}`, renglon: () => ({ n: '1', pacienteId: ana.id, rol: 'medico', autor: 'Médica Ficticia', login: 'medico-prueba' }) },
      'GET /api/pacientes/:id/consentimientos': { como: coord, ruta: () => `/api/pacientes/${ana.id}/consentimientos`, renglon: () => ({ n: '1', pacienteId: ana.id }) },
      'GET /api/duplicados': { como: coord, ruta: () => '/api/duplicados', renglon: (d) => { expect(d.pares).toHaveLength(1); return { n: '2', pacientes: expect.stringContaining(gemela.id) }; } },
      'GET /api/seguimiento': { como: medico, ruta: () => '/api/seguimiento', renglon: () => ({ n: '1', pacienteId: ana.id }) },
      'GET /api/seguimiento/incompletos': { como: medico, ruta: () => '/api/seguimiento/incompletos?comunidad=Lecturas', renglon: (d) => ({ n: String(new Set(d.map((f: any) => f.paciente.id)).size), comunidad: 'lecturas' }) },
      'GET /api/jornada/:comunidad/en-vivo': { como: enfermera, ruta: () => '/api/jornada/Lecturas/en-vivo', renglon: () => ({ enVivo: '1', comunidad: 'lecturas', rol: 'enfermeria' }) }, // al primer aviso, no al abrir
      'GET /api/buscar': { como: enfermera, ruta: () => '/api/buscar?nombre=Anastasia&apellidoPaterno=Robledo&apellidoMaterno=Dimas', renglon: (d) => { expect(d.resultados.map((x: any) => x.paciente.id)).toContain(ana.id); return d.resultados.length === 1 ? { n: '1', pacienteId: ana.id } : { n: String(d.resultados.length), pacientes: expect.stringContaining(ana.id) }; } },
      'GET /api/conflictos': { como: coord, ruta: () => '/api/conflictos', renglon: (d) => { expect(d).toHaveLength(1); return { n: '2', pacientes: expect.stringContaining(bea.id) }; } },
      'GET /api/bitacora': { como: coord, ruta: () => `/api/bitacora?pacienteId=${ana.id}`, renglon: (d) => { expect(d.length).toBeGreaterThan(0); return { n: '1', pacienteId: ana.id }; } },
      'GET /api/bitacora/lecturas': { como: coord, ruta: () => `/api/bitacora/lecturas?pacienteId=${ana.id}`, renglon: (d) => { expect(d.length).toBeGreaterThan(0); return { ruta: 'GET /bitacora/lecturas', pacientes: expect.stringContaining(ana.id) }; } }, // los renglones que enseñó nombran a más de una
      'GET /api/patologia': { como: patologa, ruta: () => '/api/patologia', renglon: () => ({ n: '1', pacienteId: bea.id, rol: 'patologia' }) },
      'POST /api/asistente': { como: coord, ruta: () => '/api/asistente', init: json({ pregunta: '¿Cuántas de Lecturas tienen BI-RADS 4 sin atender?' }), renglon: (d) => { expect(Object.keys(d.datosUsados.folios)).toContain('LEC-ANA'); return { pacientes: expect.stringContaining(ana.id) }; } },
    };

    it('hay un caso por cada ruta con lee()', () => {
      expect(conLee.length).toBeGreaterThan(10);
      expect(Object.keys(CASOS).sort()).toEqual(conLee.slice().sort());
    });

    it.each(Object.keys(CASOS))('%s', async (firma) => {
      const { como, ruta, init, renglon } = CASOS[firma]!;
      const antes = await valkey.xlen('lecturas'), eventos = await valkey.xlen('eventos');
      let cuerpo: unknown = null;
      if (firma.endsWith('/en-vivo')) {
        const ctrl = new AbortController(), r = await como.request(ruta(), { signal: ctrl.signal });
        expect(r.status).toBe(200);
        const lector = r.body!.getReader(), texto = new TextDecoder();
        let recibido = texto.decode((await lector.read()).value);
        // Abrir el tablero trae conteos: todavía no hay renglón. Llega con el primer aviso, y los demás ya no escriben.
        expect(recibido).toContain('event: estado');
        expect(await valkey.xlen('lecturas')).toBe(antes);
        await sync(est(estudio(ana.id, { tipo: 'ultrasonido' })), est(estudio(bea.id, { tipo: 'ultrasonido' })));
        while ((recibido.match(/event: estudio\n/g) ?? []).length < 2) recibido += texto.decode((await lector.read()).value);
        ctrl.abort();
      } else {
        const r = await como.request(ruta(), init);
        expect(r.status, firma).toBe(200);
        cuerpo = await r.json();
      }
      const nuevos = (await renglones()).slice(antes);
      expect(nuevos, `${firma}: una escritura por petición`).toHaveLength(1);
      expect(nuevos[0]).toMatchObject({ ruta: firma.replace(' /api', ' '), login: expect.any(String), autor: expect.any(String), rol: expect.any(String), ...renglon(cuerpo) });
      // La bitácora de cambios no se toca, salvo en las dos rutas que ya anotaban ahí antes.
      const yaAnotaban = ['GET /api/pacientes/:id/consentimientos', 'POST /api/asistente'].includes(firma);
      expect(await valkey.xlen('eventos') - eventos).toBe(firma.endsWith('/en-vivo') ? 2 : yaAnotaban ? 1 : 0); // en vivo: los dos estudios que mandó la prueba
    });
  });

  describe('qué guarda y qué no', () => {
    it('ni nombres, ni folios, ni lo que se tecleó para buscar, ni resultados', async () => {
      await enfermera.request('/api/buscar?nombre=Anastasia&apellidoPaterno=Robledo');
      await medico.request(`/api/pacientes/${ana.id}`);
      const todo = JSON.stringify(await renglones());
      for (const dato of ['Anastasia', 'Robledo', 'Dimas', 'LEC-ANA', 'BI-RADS', 'anormal', 'mastografia']) expect(todo).not.toContain(dato);
    });

    it('una lista de más de MAX_IDS_LECTURA fichas deja un solo renglón con cuántas eran y de qué comunidad', async () => {
      // Cada una con un apellido que empieza distinto: no comparten bloque, así que no se comparan ni entran a la cola de
      // parecidas. Con el apellido al azar de paciente() («Prueba» más cinco hexadecimales, y los dígitos no cuentan) las 60
      // daban 1,770 pares, muchos con puntaje 1 como el de las gemelas: 1 de cada 12 veces ese par no salía en la primera página.
      const muchas = Array.from({ length: MAX_IDS_LECTURA + 10 }, (_, i) => paciente({ comunidad: 'Grande', apellidoPaterno: apellidoDistinto(i) }));
      expect(new Set(muchas.map((p) => p.apellidoPaterno.slice(0, 2))).size).toBe(muchas.length);
      await sync(...muchas.map(alta));
      const { r, nuevos } = await alPedir(enfermera, '/api/pacientes?comunidad=Grande');
      expect(r.status).toBe(200);
      expect(nuevos).toHaveLength(1);
      expect(nuevos[0]).toMatchObject({ n: String(muchas.length), comunidad: 'grande' });
      expect(nuevos[0]!.pacientes).toBeUndefined();
      expect(nuevos[0]!.pacienteId).toBeUndefined();
    });

    it('lo que no entregó fichas no deja renglón: 404, 403, 400 y listas vacías', async () => {
      for (const [como, ruta] of [[medico, `/api/pacientes/${randomUUID()}`], [enfermera, '/api/bitacora'], [enfermera, '/api/pacientes'], [enfermera, '/api/pacientes?comunidad=Nadie']] as const) {
        const { nuevos } = await alPedir(como, ruta);
        expect(nuevos, ruta).toEqual([]);
      }
    });

    it('una búsqueda deja renglón solo si enseñó fichas', async () => {
      // Por bloques no sale nadie. Con valkey-search salen las más cercanas aunque no se parezcan, y eso sí es haberlas visto.
      const { cuerpo, nuevos } = await alPedir(enfermera, '/api/buscar?nombre=Xochitl&apellidoPaterno=Wwww');
      const ids = cuerpo.resultados.map((x: any) => x.paciente.id) as string[];
      if (cuerpo.motor === 'bloques') expect(ids).toEqual([]);
      if (!ids.length) expect(nuevos).toEqual([]);
      else {
        expect(nuevos).toMatchObject([{ ruta: 'GET /buscar', n: String(ids.length) }]);
        expect((nuevos[0]!.pacienteId ?? nuevos[0]!.pacientes)!.split(',').sort()).toEqual(ids.slice().sort());
      }
    });

    it('abrir o reconectar el tablero en vivo sin que llegue un aviso no deja renglón, aunque la comunidad no exista', async () => {
      const antes = await valkey.xlen('lecturas');
      for (const comunidad of ['Lecturas', 'Lecturas', 'Texto%20libre%20de%20la%20URL']) {
        const ctrl = new AbortController(), r = await enfermera.request(`/api/jornada/${comunidad}/en-vivo`, { signal: ctrl.signal });
        expect(new TextDecoder().decode((await r.body!.getReader().read()).value)).toContain('event: estado');
        ctrl.abort();
      }
      expect(await valkey.xlen('lecturas')).toBe(antes);
    });

    it('lo viejo se recorta al anotar, a los LECTURAS_DIAS (365 si no se dice), contados con el reloj de Valkey', async () => {
      // Los ids los pone Valkey con su reloj: lo viejo y lo reciente se miden contra él, no contra el de la prueba.
      const ya = Number((await valkey.time())[0]) * 1000, DIA = 86_400_000;
      expect(diasLecturas()).toBe(365);
      expect(corteLecturas(`${ya}-0`)).toBe(ya - 365 * DIA);
      process.env.LECTURAS_DIAS = '30';
      try {
        expect(corteLecturas(`${ya}-3`)).toBe(ya - 30 * DIA);
        await valkey.del('lecturas');
        // El recorte es aproximado: suelta bloques enteros. Con 500 renglones vencidos se van casi todos.
        for (let i = 0; i < 500; i++) await valkey.xadd('lecturas', `${ya - 40 * DIA + i}-0`, 'ruta', 'vieja');
        await valkey.xadd('lecturas', `${ya - 10 * DIA}-0`, 'ruta', 'reciente');
        await medico.request(`/api/pacientes/${ana.id}`);
        const quedan = await renglones();
        expect(quedan.filter((f) => f.ruta === 'vieja').length).toBeLessThan(200);
        expect(quedan.slice(-2).map((f) => f.ruta)).toEqual(['reciente', 'GET /pacientes/:id']);
      } finally { delete process.env.LECTURAS_DIAS; await valkey.del('lecturas'); }
      for (const mala of ['0', '-3', 'abc', '1.5']) { process.env.LECTURAS_DIAS = mala; expect(diasLecturas(), mala).toBe(365); }
      delete process.env.LECTURAS_DIAS;
    });

    it('un plazo más largo que el tiempo que existe no da un corte negativo: se lee y queda renglón', async () => {
      process.env.LECTURAS_DIAS = '36500';
      try {
        expect(corteLecturas(`${Date.now()}-0`)).toBe(0);
        const { r, nuevos } = await alPedir(medico, `/api/pacientes/${ana.id}`);
        expect(r.status).toBe(200);
        expect(nuevos).toMatchObject([{ ruta: 'GET /pacientes/:id', pacienteId: ana.id }]);
      } finally { delete process.env.LECTURAS_DIAS; }
    });

    it('con el reloj de la API dos años adelantado el renglón recién anotado se queda, y los de antes también', async () => {
      const antes = await alPedir(medico, `/api/pacientes/${ana.id}`);
      expect(antes.nuevos).toHaveLength(1);
      const total = await valkey.xlen('lecturas'), reloj = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * 365 * 86_400_000);
      try {
        const { r, nuevos } = await alPedir(medico, `/api/pacientes/${bea.id}`);
        expect(r.status).toBe(200);
        expect(nuevos).toMatchObject([{ ruta: 'GET /pacientes/:id', pacienteId: bea.id }]);
        expect(await valkey.xlen('lecturas')).toBe(total + 1);
      } finally { reloj.mockRestore(); }
    });

    it('un 304 no deja renglón: no lleva fichas, y bajarlas la primera vez ya quedó anotado', async () => {
      const primera = await alPedir(enfermera, '/api/pacientes?comunidad=Lecturas');
      expect(primera.nuevos).toMatchObject([{ ruta: 'GET /pacientes', n: '4' }]);
      const { r, nuevos } = await alPedir(enfermera, '/api/pacientes?comunidad=Lecturas', { headers: { 'if-none-match': primera.r.headers.get('etag')! } });
      expect(r.status).toBe(304);
      expect(nuevos).toEqual([]);
    });

    it('si el renglón no se puede escribir, la ficha no se entrega, /api/salud lo dice y al volver se entrega otra vez', async () => {
      const salud = async () => ((await (await raiz.request('/api/salud')).json()) as any).lecturas;
      expect(await salud()).toEqual({ ok: true });
      const real = valkey.call.bind(valkey), eventos = await valkey.xlen('eventos');
      // Lo que contesta Valkey con la memoria llena y `noeviction`.
      const falla = vi.spyOn(valkey, 'call').mockImplementation(((cmd: string, ...args: unknown[]) => (cmd === 'xadd' && args[0] === 'lecturas' ? Promise.reject(new Error("OOM command not allowed when used memory > 'maxmemory'.")) : real(cmd, ...(args as string[])))) as never);
      const silencio = vi.spyOn(console, 'error').mockImplementation(() => {}), aviso = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        for (const [como, ruta] of [[medico, `/api/pacientes/${ana.id}`], [enfermera, '/api/pacientes?comunidad=Lecturas'], [coord, `/api/pacientes/${ana.id}/consentimientos`]] as const) {
          const r = await como.request(ruta), texto = await r.text();
          expect(r.status, ruta).toBe(503);
          expect(JSON.parse(texto)).toMatchObject({ motivo: 'lectura-sin-anotar' });
          expect(texto).not.toMatch(/Anastasia|Robledo|LEC-ANA|trazos/);
        }
        expect(await valkey.xlen('eventos'), 'no queda dicho que vio las firmas si no las vio').toBe(eventos);
        expect(silencio.mock.calls.join()).toContain('[lecturas] no se pudo anotar GET /pacientes/:id');
        expect(await salud()).toMatchObject({ ok: false, desde: expect.stringMatching(/^20\d\d-/) });
        // Lo que no entrega fichas sigue contestando.
        expect((await coord.request('/api/estadisticas')).status).toBe(200);
      } finally { falla.mockRestore(); }
      expect((await medico.request(`/api/pacientes/${ana.id}`)).status).toBe(200);
      expect(await salud()).toEqual({ ok: true });
      expect(aviso.mock.calls.join()).toContain('[lecturas] ya se pueden anotar otra vez');
      silencio.mockRestore(); aviso.mockRestore();
    });
  });

  describe('GET /api/bitacora/lecturas', () => {
    it('solo coordinación la puede ver', async () => {
      for (const otro of [enfermera, medico, patologa]) expect((await otro.request('/api/bitacora/lecturas')).status).toBe(403);
      expect((await raiz.request('/api/bitacora/lecturas')).status).toBe(401);
      expect((await coord.request('/api/bitacora/lecturas')).status).toBe(200);
    });

    it('dice quién abrió la ficha de una paciente, lo más nuevo primero, y filtra por cuenta', async () => {
      await medico.request(`/api/pacientes/${bea.id}`);
      await patologa.request('/api/patologia');
      await enfermera.request(`/api/pacientes/${ana.id}`);
      const deBea = await (await coord.request(`/api/bitacora/lecturas?pacienteId=${bea.id}&limite=2`)).json() as any[];
      expect(deBea).toHaveLength(2);
      expect(deBea[0]).toMatchObject({ ruta: 'GET /patologia', login: 'patologia-prueba', autor: 'Patóloga Ficticia', rol: 'patologia', pacienteId: bea.id, n: 1 });
      expect(deBea[1]).toMatchObject({ ruta: 'GET /pacientes/:id', login: 'medico-prueba', pacienteId: bea.id });
      expect(Date.parse(deBea[0].cuando)).toBeGreaterThan(Number((await valkey.time())[0]) * 1000 - 60_000); // la hora es la de Valkey
      const delMedico = await (await coord.request('/api/bitacora/lecturas?login=medico-prueba&limite=500')).json() as any[];
      expect(delMedico.length).toBeGreaterThan(0);
      expect(new Set(delMedico.map((f) => f.login))).toEqual(new Set(['medico-prueba']));
      // En una lista corta también aparece: el par de parecidas trae a las dos.
      // El renglón nombra a quienes venían en la página: el par de las gemelas tiene que ser el único de la cola.
      const cola = await (await coord.request('/api/duplicados')).json() as any;
      expect(cola.pares.map((p: any) => [p.a.id, p.b.id].sort()), 'otra prueba dejó pares de parecidas en la cola').toEqual([[gemela.id, gemela2.id].sort()]);
      const deGemela = await (await coord.request(`/api/bitacora/lecturas?pacienteId=${gemela.id}`)).json() as any[];
      expect(deGemela.find((f) => f.ruta === 'GET /duplicados')).toMatchObject({ n: expect.any(Number), pacienteId: null, pacientes: expect.arrayContaining([gemela.id, gemela2.id]) });
    });
  });

  describe('cuánto cuesta', () => {
    it('un renglón por lectura: tiempo y memoria', { timeout: 30_000 }, async () => {
      const N = 500, cuenta = { nombre: 'Enfermera Ficticia', login: 'enfermeria-prueba', rol: 'enfermeria' as const };
      const [xadd, ...args] = comandoLectura('GET /pacientes/:id', cuenta, { pacientes: [randomUUID()] });
      await valkey.del('lecturas');
      const t0 = performance.now();
      for (let i = 0; i < N; i++) await valkey.call(xadd as string, ...(args as string[]));
      const msRenglon = (performance.now() - t0) / N;
      const bytes = Number(await valkey.call('memory', 'usage', 'lecturas', 'samples', '0')) / N;
      // El renglón más grande: una lista de MAX_IDS_LECTURA fichas.
      const [x50, ...a50] = comandoLectura('GET /seguimiento', cuenta, { pacientes: Array.from({ length: MAX_IDS_LECTURA }, () => randomUUID()) });
      await valkey.del('lecturas');
      for (let i = 0; i < 200; i++) await valkey.call(x50 as string, ...(a50 as string[]));
      const bytesLista = Number(await valkey.call('memory', 'usage', 'lecturas', 'samples', '0')) / 200;
      await valkey.del('lecturas');
      for (let i = 0; i < N; i++) await valkey.call(xadd as string, ...(args as string[]));

      // La misma ficha, de punta a punta, con su renglón.
      const tiempos: number[] = [];
      for (let i = 0; i < 200; i++) { const t = performance.now(); await medico.request(`/api/pacientes/${ana.id}`); tiempos.push(performance.now() - t); }
      tiempos.sort((a, b) => a - b);
      const aof = (await valkey.config('GET', 'appendfsync') as string[])[1], enc = (await valkey.config('GET', 'appendonly') as string[])[1];
      console.log(`[lecturas] renglón: ${msRenglon.toFixed(3)} ms y ${bytes.toFixed(0)} bytes (N=${N}), con lista de ${MAX_IDS_LECTURA} fichas ${bytesLista.toFixed(0)} bytes; abrir una ficha con su renglón: p50 ${tiempos[100]!.toFixed(2)} ms, p95 ${tiempos[190]!.toFixed(2)} ms; appendonly=${enc} appendfsync=${aof}`);
      expect(await valkey.xlen('lecturas')).toBe(N + 200);
      expect(bytes).toBeLessThan(400);
      expect(bytesLista).toBeLessThan(4000);
      expect(msRenglon).toBeLessThan(50); // holgado: con AOF `always` manda el disco
    });
  });
});
