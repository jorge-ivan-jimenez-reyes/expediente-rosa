// Pruebas de la API contra un Valkey real, en la DB 15 para no tocar los datos
// de la demo (DB 0). Requiere `docker compose up valkey`.
import ejemplo from '../../contrato/ejemplos/sync-respuesta.json';
import organizacion from '../../panel/organizaciones/ejemplo.json';
import protocolo1 from '../../contrato/ejemplos/protocolo-1.json';
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atender, comoRol } from './ayuda';

process.env.VALKEY_URL = process.env.VALKEY_URL_TEST ?? 'redis://localhost:6379/15';
process.env.CLAVE_DATOS = randomBytes(32).toString('base64');
// Una organización con su texto vigente, el de los ejemplos del contrato, y uno anterior.
const texto = (version: string, parrafos: string[]) => ({ version, titulo: 'Texto ficticio', parrafos, ficticio: true });
process.env.ORGANIZACION = join(mkdtempSync(join(tmpdir(), 'org-')), 'o.json');
writeFileSync(process.env.ORGANIZACION, JSON.stringify({ ...organizacion, nombre: 'Organización Ficticia', estados: ['Puebla'], consentimiento: texto('demo-1', protocolo1.textoDeEjemplo), consentimientosAnteriores: [texto('demo-0', ['Texto anterior.'])] }));

const { default: raiz, valkey, cerrar } = await import('../src/index');
const { firmaComprimida, reescribirFirmas, textoDeFirma } = await import('../src/firmas');
const { cifrar, descifrar, reiniciarLlave } = await import('../src/cifrado');
const app = comoRol(raiz, valkey, 'coordinacion');

const DIA = 24 * 60 * 60 * 1000;
const fechaHace = (dias: number) => new Date(Date.now() - dias * DIA).toISOString().slice(0, 10);
const paciente = (o: Record<string, unknown>) => ({
  id: randomUUID(), folio: 'F' + Math.floor(Math.random() * 1e5), consentimiento: '2026-11-21T10:00:00Z',
  creadaPor: 'enfermeria-1', creada: '2026-11-21T10:00:00Z', comunidad: 'Tuxpan', ...o,
});
const estudio = (pacienteId: string, o: Record<string, unknown> = {}) => ({
  id: randomUUID(), pacienteId, tipo: 'mastografia', fecha: fechaHace(0), resultado: 'normal', registradoPor: 'medico-1', ...o,
});
const alta = (p: object) => ({ llave: randomUUID(), tipo: 'alta', paciente: p });
const est = (e: object) => ({ llave: randomUUID(), tipo: 'estudio', estudio: e });

async function sync(eventos: object[]) {
  const r = await app.request('/api/sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dispositivo: 'test', eventos }) });
  expect(r.status).toBe(200);
  return r.json() as Promise<{ aplicados: number; repetidos: number; posiblesDuplicados: { pacienteId: string; con: string }[] }>;
}
const get = async (ruta: string) => (await app.request(ruta)).json() as Promise<any>;
const post = (ruta: string, body?: object) => app.request(ruta, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });

beforeAll(async () => {
  expect(process.env.VALKEY_URL).toMatch(/\/15$/); // nunca borrar la DB de la demo
  await valkey.flushdb();
});
afterAll(async () => {
  await valkey.flushdb();
  await cerrar();
});

describe('sync', () => {
  it('es idempotente: repetir el mismo envío no duplica', async () => {
    const eventos = [alta(paciente({ nombre: 'Petra', apellidoPaterno: 'Solís', edad: 40 })), alta(paciente({ nombre: 'Inés', apellidoPaterno: 'Mora', edad: 52 }))];
    const r1 = await sync(eventos);
    expect(r1).toMatchObject({ aplicados: 2, repetidos: 0 });
    const r2 = await sync(eventos);
    expect(r2).toMatchObject({ aplicados: 0, repetidos: 2 });
    expect(await valkey.scard('pacientes')).toBe(2);
  });

  it('detecta a la misma señora escrita distinto y la manda a la cola', async () => {
    const a = paciente({ nombre: 'María Guadalupe', apellidoPaterno: 'Hernández', apellidoMaterno: 'Velázquez', nacimiento: '1979-03-02' });
    const b = paciente({ nombre: 'Ma. Lupe', apellidoPaterno: 'Hdz', apellidoMaterno: 'Belasquez', edad: 47 }); // dada de alta en 2026
    await sync([alta(a)]);
    const r = await sync([alta(b)]);
    expect(r.posiblesDuplicados).toHaveLength(1);
    expect(r.posiblesDuplicados[0]).toMatchObject({ pacienteId: b.id, con: a.id });
    const { pares: cola } = await get('/api/duplicados');
    expect(cola.some((d: any) => [d.a.id, d.b.id].sort().join() === [a.id, b.id].sort().join())).toBe(true);
  });

  it('unir mueve los estudios (y su seguimiento) a la paciente que queda', async () => {
    const a = paciente({ nombre: 'Rosario', apellidoPaterno: 'Gómez', apellidoMaterno: 'Luna', edad: 61, comunidad: 'Zacualpan' });
    const b = paciente({ nombre: 'Chayo', apellidoPaterno: 'Gomez', apellidoMaterno: 'Luna', edad: 61, comunidad: 'Zacualpan' });
    const eb = estudio(b.id, { resultado: 'anormal', nota: 'nódulo 1 cm' });
    const r = await sync([alta(a), alta(b), est(estudio(a.id)), est(eb)]);
    expect(r.posiblesDuplicados).toHaveLength(1);
    expect((await post('/api/duplicados/resolver', { a: a.id, b: b.id, decision: 'unir' })).status).toBe(200);

    const pa = await get(`/api/pacientes/${a.id}`);
    expect(pa.estudios).toHaveLength(2);
    expect(pa.estudios.every((e: any) => e.pacienteId === a.id)).toBe(true);
    expect(pa.estudios.find((e: any) => e.id === eb.id).nota).toBe('nódulo 1 cm');
    expect((await get(`/api/pacientes/${b.id}`)).fusionadaEn).toBe(a.id);
    expect((await get('/api/pacientes?comunidad=zacualpan')).map((p: any) => p.id)).toEqual([a.id]);
    const seg = (await get('/api/seguimiento')).find((s: any) => s.estudioId === eb.id);
    expect(seg.paciente.id).toBe(a.id);
  });

  it('separar las marca como distintas y ya no vuelven a la cola', async () => {
    const madre = paciente({ nombre: 'Elena', apellidoPaterno: 'Ruiz', apellidoMaterno: 'Paz', edad: 50, comunidad: 'Coyutla' });
    const otra = paciente({ nombre: 'Elena', apellidoPaterno: 'Ruiz', apellidoMaterno: 'Paz', edad: 51, comunidad: 'Coyutla' });
    const r = await sync([alta(madre), alta(otra)]);
    expect(r.posiblesDuplicados).toHaveLength(1);
    await post('/api/duplicados/resolver', { a: madre.id, b: otra.id, decision: 'separar' });
    expect(await valkey.sismember(`distintas:${madre.id}`, otra.id)).toBe(1);
    expect((await get('/api/duplicados')).pares.some((d: any) => d.a.id === madre.id || d.b.id === madre.id)).toBe(false);
  });
});

describe('seguimiento de anormales (C1)', () => {
  it('lista vencidos primero con fecha límite a +15 días y se cierra con atendido', async () => {
    const p = paciente({ nombre: 'Lucía', apellidoPaterno: 'Cano', edad: 44, comunidad: 'Huehuetla' });
    const viejo = estudio(p.id, { resultado: 'anormal', fecha: fechaHace(20), tipo: 'papanicolaou' });
    const nuevo = estudio(p.id, { resultado: 'anormal', fecha: fechaHace(1) });
    const normal = estudio(p.id, { resultado: 'normal' });
    await sync([alta(p), est(nuevo), est(viejo), est(normal)]);

    const lista = await get('/api/seguimiento?comunidad=huehuetla');
    expect(lista.map((s: any) => s.estudioId)).toEqual([viejo.id, nuevo.id]);
    expect(lista[0]).toMatchObject({ vencido: true, tipo: 'papanicolaou', paciente: { id: p.id, folio: p.folio } });
    expect(lista[1].vencido).toBe(false);
    expect(Date.parse(lista[1].fechaLimite) - Date.parse(nuevo.fecha)).toBe(15 * DIA);

    expect((await atender(app, viejo.id)).status).toBe(200);
    expect((await get('/api/seguimiento?comunidad=huehuetla')).map((s: any) => s.estudioId)).toEqual([nuevo.id]);
    expect((await atender(app, viejo.id)).status).toBe(404);
  });
});

describe('cifrado en reposo (C3)', () => {
  it('nota y consentimiento quedan cifrados en Valkey y la API los devuelve en claro', async () => {
    const p = paciente({ nombre: 'Sara', apellidoPaterno: 'Vela', edad: 38, comunidad: 'Olintla' });
    const e = estudio(p.id, { nota: 'BI-RADS 2' });
    await sync([alta(p), est(e)]);

    const crudo = await valkey.hget(`paciente:${p.id}`, 'consentimiento');
    expect(crudo).toMatch(/^enc:v1:/);
    const notaCruda = JSON.parse((await valkey.lindex(`paciente:${p.id}:estudios`, 0))!).nota;
    expect(notaCruda).toMatch(/^enc:v1:/);
    expect(notaCruda).not.toContain('BI-RADS');

    const api = await get(`/api/pacientes/${p.id}`);
    expect(api.consentimiento).toBe(p.consentimiento);
    expect(api.estudios[0].nota).toBe('BI-RADS 2');
  });
});

describe('tablero en vivo (C2)', () => {
  it('cuenta altas, estudios por tipo y duplicados del día', async () => {
    const c = 'Tlaola';
    const a = paciente({ nombre: 'Josefina', apellidoPaterno: 'Báez', apellidoMaterno: 'Ortiz', edad: 55, comunidad: c });
    const b = paciente({ nombre: 'Josefina', apellidoPaterno: 'Vaez', apellidoMaterno: 'Ortiz', edad: 55, comunidad: c });
    await sync([alta(a), alta(b), est(estudio(a.id, { tipo: 'ultrasonido', resultado: 'anormal' })), est(estudio(a.id))]);
    const t = await get(`/api/jornada/${c}`);
    expect(t).toMatchObject({ comunidad: 'tlaola', altas: 2, estudios: 2, anormales: 1, duplicados: 1, porTipo: { ultrasonido: 1, mastografia: 1 } });
  });

  it('manda por SSE el estado y después cada alta en cuanto llega', async () => {
    const c = `Pantepec ${randomUUID()}`; // los avisos no distinguen bases: otra suite podría estar usando la misma
    const ctrl = new AbortController();
    const r = await app.request(`/api/jornada/${encodeURIComponent(c)}/en-vivo`, { signal: ctrl.signal });
    expect(r.headers.get('content-type')).toContain('text/event-stream');
    const lector = r.body!.getReader();
    const dec = new TextDecoder();
    let texto = '';
    const leerHasta = async (patron: RegExp) => {
      while (!patron.test(texto)) {
        const { value, done } = await lector.read();
        if (done) break;
        texto += dec.decode(value);
      }
    };
    await leerHasta(/event: estado/);
    await new Promise((res) => setTimeout(res, 50)); // que la suscripción quede activa
    const p = paciente({ nombre: 'Aurora', apellidoPaterno: 'Nava', edad: 33, comunidad: c });
    await sync([alta(p)]);
    await leerHasta(/event: alta[\s\S]*\n\n/);
    const datos = JSON.parse(texto.split('event: alta')[1].match(/data: (.*)/)![1]);
    expect(datos).toMatchObject({ tipo: 'alta', pacienteId: p.id, conteo: { comunidad: c.toLowerCase(), altas: 1 } });
    ctrl.abort();
    await lector.cancel().catch(() => {});
  });
});

describe('buscar (C4, motor sin valkey-search)', () => {
  it('encuentra a la paciente escrita distinto usando los sets de bloque', async () => {
    const p = paciente({ nombre: 'Concepción', apellidoPaterno: 'Villegas', apellidoMaterno: 'Soto', nacimiento: '1970-05-05', comunidad: 'Xicotepec' });
    await sync([alta(p)]);
    const r = await get(`/api/buscar?nombre=Concha&apellidoPaterno=Billegas&apellidoMaterno=Zoto&edad=${new Date().getFullYear() - 1970}&comunidad=Xicotepec`);
    if (r.motor === 'valkey-search') return; // con valkey-bundle el motor es otro y lo cubre busqueda.test.ts
    expect(r.resultados[0]).toMatchObject({ paciente: { id: p.id }, posible: true });
    expect((await app.request('/api/buscar?nombre=Ana')).status).toBe(400);
  });
});

describe('contrato', () => {
  it('responde lo que dice el contrato', async () => {
    const { peticion, respuesta } = ejemplo;
    expect(await sync(peticion.eventos)).toEqual(respuesta);
  });
});

// Protocolo 1: un resultado por evento. Un evento malo no detiene a los demás y el teléfono sabe
// cuál fue y por qué. Sin `protocolo` se contesta como siempre.
describe('protocolo 1', () => {
  const paciente = (o: object = {}) => ({ id: randomUUID(), folio: 'P-1', nombre: 'Zoila', apellidoPaterno: 'Prueba' + randomUUID().slice(0, 4), edad: 50, comunidad: 'Atlixco', consentimiento: '2026-12-23', creadaPor: 'e', creada: '2026-12-23', ...o });
  const alta = (p: object, o: object = {}) => ({ llave: randomUUID(), tipo: 'alta', paciente: p, ...o });
  const est = (pacienteId: string, o: object = {}) => ({ llave: randomUUID(), tipo: 'estudio', estudio: { id: randomUUID(), pacienteId, tipo: 'mastografia', fecha: '2026-12-23', resultado: 'normal', registradoPor: 'm', ...o } });
  const vis = (pacienteId: string) => ({ llave: randomUUID(), tipo: 'visita', visita: { id: randomUUID(), pacienteId, fecha: '2026-12-23', comunidad: 'Atlixco', registradaPor: 'e' } });
  const act = (pacienteId: string, campos: object, versionBase = 1) => ({ llave: randomUUID(), tipo: 'actualizacion', actualizacion: { pacienteId, campos, versionBase, autor: 'e' } });
  const mandar = (eventos: unknown[], protocolo: unknown = 1) => post('/api/sync', { protocolo, dispositivo: 'tel', eventos });
  async function sync(...eventos: unknown[]) {
    const r = await mandar(eventos);
    expect(r.status).toBe(200);
    return (await r.json()) as { protocolo: number; resultados: Record<string, any>[]; posiblesDuplicados: unknown[] };
  }

  it('contesta uno por evento, en orden, y reenviar dice repetido', async () => {
    const p = paciente(), eventos = [alta(p), est(p.id), vis(p.id), act(p.id, { edad: 51 })];
    const r = await sync(...eventos);
    expect(r.protocolo).toBe(1);
    expect(r.resultados).toEqual(eventos.map((e) => ({ llave: e.llave, estado: 'aplicado' })));
    expect((await sync(...eventos)).resultados).toEqual(eventos.map((e) => ({ llave: e.llave, estado: 'repetido' })));
  });

  it('uno inválido se rechaza con su motivo, sin el dato, y los demás entran', async () => {
    const p = paciente(), malo = alta(paciente({ edad: 470 }));
    const r = await sync(malo, alta(p), { llave: 'x1', tipo: 'receta' }, est(p.id));
    expect(r.resultados[0]).toEqual({ llave: malo.llave, estado: 'rechazado', motivo: 'dato-invalido:paciente.edad', reintentable: false });
    expect(r.resultados.map((x) => x.estado)).toEqual(['rechazado', 'aplicado', 'rechazado', 'aplicado']);
    expect(r.resultados[2]).toMatchObject({ llave: 'x1', motivo: 'dato-invalido:tipo' });
    expect((await app.request(`/api/pacientes/${(malo.paciente as { id: string }).id}`)).status).toBe(404);
  });

  it.each([
    ['en el estudio', (id: string) => est(id, { lateralidad: 'izquierda' }), 'lateralidad'],
    ['en el evento', (id: string) => ({ ...est(id), urgente: true }), 'urgente'],
    ['en una corrección', (id: string) => act(id, { edad: 51, telefono: '555' }), 'telefono'],
  ])('un campo que el servidor no conoce %s se rechaza en vez de perderse', async (_, evento, campo) => {
    const p = paciente(); await sync(alta(p));
    expect((await sync(evento(p.id))).resultados).toMatchObject([{ estado: 'rechazado', motivo: `campo-desconocido:${campo}`, reintentable: false }]);
    expect(await (await app.request(`/api/pacientes/${p.id}`)).json()).toMatchObject({ edad: 50, estudios: [] });
  });

  it('un evento sin llave o que no es un objeto no tumba el lote', async () => {
    const p = paciente(), { llave: _, ...sinLlave } = est(p.id);
    const r = await sync(alta(p), sinLlave, null);
    expect(r.resultados.map((x) => [x.llave, x.estado])).toEqual([[expect.any(String), 'aplicado'], [null, 'rechazado'], [null, 'rechazado']]);
  });

  it('lo de una paciente que no ha llegado espera, y entra cuando llega su alta', async () => {
    const p = paciente(), sueltos = [est(p.id), vis(p.id), act(p.id, { edad: 51 })];
    expect((await sync(...sueltos)).resultados).toEqual(sueltos.map((e) => ({ llave: e.llave, estado: 'rechazado', motivo: 'paciente-pendiente', reintentable: true })));
    expect((await get('/api/conflictos')).filter((x: any) => x.pacienteId === p.id)).toEqual([]);
    expect((await sync(alta(p), ...sueltos)).resultados.map((x) => x.estado)).toEqual(['aplicado', 'aplicado', 'aplicado', 'aplicado']);
  });

  it('un choque trae su conflicto, y el mismo al reenviar', async () => {
    const p = paciente(); await sync(alta(p), act(p.id, { edad: 51 }));
    const choca = act(p.id, { edad: 60 });
    const [r] = (await sync(choca)).resultados;
    expect(r).toEqual({ llave: choca.llave, estado: 'conflicto', conflictoId: expect.any(String) });
    expect((await sync(choca)).resultados).toEqual([r]);
    expect((await get('/api/conflictos')).filter((x: any) => x.pacienteId === p.id).map((x: any) => x.id)).toEqual([r!.conflictoId]);
  });

  it('lo que va a una ficha unida dice a cuál llegó', async () => {
    const a = paciente(), b = paciente(); await sync(alta(a), alta(b));
    expect((await post('/api/duplicados/resolver', { a: a.id, b: b.id, decision: 'unir' })).status).toBe(200);
    const e = est(b.id);
    expect((await sync(e)).resultados).toEqual([{ llave: e.llave, estado: 'aplicado', redirigidoA: a.id }]);
    expect((await sync(e)).resultados).toEqual([{ llave: e.llave, estado: 'repetido', redirigidoA: a.id }]);
    const otraVez = alta(b);
    expect((await sync(otraVez)).resultados).toEqual([{ llave: otraVez.llave, estado: 'repetido', redirigidoA: a.id }]);
  });

  it('si uno falla por dentro, los demás entran y ese se puede reintentar', async () => {
    const errores = vi.spyOn(console, 'error').mockImplementation(() => {});
    const p = paciente(), q = paciente(), falla = est(p.id); await sync(alta(p));
    // Una llave de otro tipo: el script comprueba antes de escribir y no deja nada a medias.
    await valkey.set(`paciente:${p.id}:estudios`, 'no es una lista');
    expect((await sync(falla, alta(q))).resultados).toEqual([
      { llave: falla.llave, estado: 'rechazado', motivo: 'error-interno', reintentable: true }, { llave: expect.any(String), estado: 'aplicado' },
    ]);
    errores.mockRestore();
    await valkey.del(`paciente:${p.id}:estudios`);
    expect((await sync(falla)).resultados).toMatchObject([{ estado: 'aplicado' }]);
  });

  it('otro protocolo contesta 426 con lo que entiende, y no guarda nada', async () => {
    const nadie = paciente();
    for (const p of [2, 0, '1', null]) {
      const r = await mandar([alta(nadie)], p);
      expect(r.status).toBe(426);
      expect(await r.json()).toMatchObject({ minimo: 1, maximo: 1 });
    }
    expect((await app.request(`/api/pacientes/${nadie.id}`)).status).toBe(404);
  });

  it('más de 500 eventos, o un cuerpo que no es un lote, sigue siendo 400', async () => {
    expect((await mandar(Array.from({ length: 501 }, () => ({})))).status).toBe(400);
    expect((await post('/api/sync', { protocolo: 1 })).status).toBe(400);
  });

  it('sin protocolo nada cambia para la app instalada', async () => {
    const p = paciente(), lote = [alta(p), est(p.id, { lateralidad: 'izquierda' })];
    const r = await post('/api/sync', { dispositivo: 'tel', eventos: lote });
    expect(await r.json()).toEqual({ aplicados: 2, repetidos: 0, posiblesDuplicados: expect.any(Array), conflictos: [] });
    expect((await post('/api/sync', { dispositivo: 'tel', eventos: [alta(paciente({ edad: 470 }))] })).status).toBe(400);
  });
});

describe('consentimiento', () => {
  const huella = (...parrafos: string[]) => createHash('sha256').update(parrafos.join('\n')).digest('hex');
  const HUELLA = huella(...protocolo1.textoDeEjemplo);
  const v1 = async (...eventos: object[]) => ((await (await post('/api/sync', { protocolo: 1, dispositivo: 'tel', eventos })).json()) as any).resultados as any[];
  const firmado = (pacienteId: string, o: object = {}) => ({ llave: randomUUID(), tipo: 'consentimiento', consentimiento: {
    id: randomUUID(), pacienteId, version: 'demo-1', huellaTexto: HUELLA, aceptado: '2026-12-20T10:00:00Z', registradoPor: 'Rocío Ficticia',
    firma: { metodo: 'dedo', trazos: [[[0.123456, 0.2], [0.5, 0.654321]]] }, ...o } });
  const persona = () => paciente({ nombre: 'Firma', apellidoPaterno: 'Ficticia' + randomUUID().slice(0, 5), edad: 50, comunidad: 'Firmas' });

  it('los ejemplos del contrato: los válidos entran y los rechazados dan exactamente su motivo', async () => {
    expect(await v1(...protocolo1.validos.map((x) => x.evento))).toEqual(protocolo1.validos.map((x) => ({ llave: x.evento.llave, estado: 'aplicado' })));
    expect(await v1(...protocolo1.rechazados.map((x) => x.evento))).toEqual(protocolo1.rechazados.map((x) => ({ llave: x.evento.llave, estado: 'rechazado', motivo: x.motivo, reintentable: false })));
    const [guardado] = await get('/api/pacientes/paciente-0001/consentimientos');
    const { evento } = protocolo1.validos.find((x) => x.id === 'consentimiento')!;
    expect(guardado).toEqual({ ...(evento as any).consentimiento, sincronizo: 'coordinacion-prueba' }); // completo, y es un texto conocido
  });

  it('firma, versión y huella quedan cifradas, y la bitácora no las nombra', async () => {
    const p = persona(), c = firmado(p.id);
    expect((await v1(alta(p), c, c)).map((r) => r.estado)).toEqual(['aplicado', 'aplicado', 'repetido']);
    const crudo = await valkey.hgetall(`consentimiento:${c.consentimiento.id}`);
    for (const campo of ['version', 'huellaTexto', 'firma']) expect(crudo[campo], campo).toMatch(/^enc:v1:/);
    const todo = JSON.stringify([crudo, await valkey.xrange('eventos', '-', '+')]);
    for (const secreto of ['0.123456', 'demo-1', HUELLA]) expect(todo).not.toContain(secreto);
    expect((await get(`/api/bitacora?pacienteId=${p.id}`))[0]).toMatchObject({ tipo: 'consentimiento', autor: 'Rocío Ficticia', sincronizo: 'coordinacion-prueba', consentimientoId: c.consentimiento.id });
  });

  it('la ficha dice qué versión firmó al final y si hay firma, sin la firma', async () => {
    const p = persona(), sin = persona();
    // Llegan al revés: vale la que se aceptó después.
    await v1(alta(p), alta(sin), firmado(p.id, { aceptado: '2026-11-20T10:00:00Z' }), firmado(p.id, { version: 'demo-0', huellaTexto: huella('Texto anterior.'), aceptado: '2025-01-05' }));
    const enfermera = comoRol(raiz, valkey, 'enfermeria');
    const lista = await (await enfermera.request('/api/pacientes?comunidad=Firmas')).json() as any[];
    expect(lista.find((x) => x.id === p.id)).toMatchObject({ consentimientoVersion: 'demo-1', firmaGuardada: true });
    expect(lista.find((x) => x.id === sin.id)).toMatchObject({ firmaGuardada: false });
    expect(lista.find((x) => x.id === sin.id)).not.toHaveProperty('consentimientoVersion');
    expect(JSON.stringify(lista)).not.toMatch(/trazos|huellaTexto/);
    expect(await get(`/api/pacientes/${p.id}`)).toMatchObject({ consentimientoVersion: 'demo-1', firmaGuardada: true });
    expect(await (await comoRol(raiz, valkey, 'patologia').request(`/api/pacientes/${p.id}`)).json()).not.toHaveProperty('firmaGuardada');
  });

  it('las firmas solo las ve coordinación, y queda anotado', async () => {
    const p = persona(); await v1(alta(p), firmado(p.id));
    const ruta = `/api/pacientes/${p.id}/consentimientos`;
    for (const rol of ['enfermeria', 'medico', 'patologia'] as const) expect((await comoRol(raiz, valkey, rol).request(ruta)).status, rol).toBe(403);
    const consultas = async () => (await get(`/api/bitacora?pacienteId=${p.id}`)).filter((x: any) => x.tipo === 'consentimiento-consultado');
    expect(await consultas()).toEqual([]);
    expect((await get(ruta))[0].firma).toEqual({ metodo: 'dedo', trazos: [[[0.123456, 0.2], [0.5, 0.654321]]] });
    expect(await consultas()).toMatchObject([{ autor: 'Prueba coordinacion', login: 'coordinacion-prueba' }]);
    expect((await app.request('/api/pacientes/nadie-con-ese-id/consentimientos')).status).toBe(404);
  });

  it.each([
    ['una versión que no es de la organización', { version: 'otra-9' }, true],
    ['la versión vigente con otro texto', { huellaTexto: huella('Otro texto.') }, true],
    ['el texto vigente con el nombre de otra versión', { version: 'demo-0' }, true],
    ['una versión anterior de la organización', { version: 'demo-0', huellaTexto: huella('Texto anterior.') }, undefined],
  ])('con %s se guarda igual', async (_, o, desconocido) => {
    const p = persona();
    expect((await v1(alta(p), firmado(p.id, o))).map((r) => r.estado)).toEqual(['aplicado', 'aplicado']);
    const [c] = await get(`/api/pacientes/${p.id}/consentimientos`);
    expect(c).toMatchObject(o);
    expect(c.textoDesconocido).toBe(desconocido);
  });

  it('espera a que llegue el alta, y sin protocolo no se acepta', async () => {
    const p = persona(), c = firmado(p.id);
    expect(await v1(c)).toEqual([{ llave: c.llave, estado: 'rechazado', motivo: 'paciente-pendiente', reintentable: true }]);
    expect((await v1(alta(p), c)).map((r) => r.estado)).toEqual(['aplicado', 'aplicado']);
    expect((await post('/api/sync', { dispositivo: 'tel', eventos: [firmado(p.id)] })).status).toBe(400);
  });

  // La API lee los dos formatos, escribe comprimido solo con FIRMAS_COMPRIMIDAS=1 y hay camino de regreso.
  describe('firmas comprimidas', () => {
    const trazada = (semilla: number) => ({ metodo: 'dedo', trazos: [Array.from({ length: 200 }, (_, i) => [Math.round(1000 + i * 37) / 1e4, Math.round(3000 + 900 * Math.sin((i + semilla) * 0.37)) / 1e4])] });
    // Así la leía la API antes de este cambio.
    const comoAntes = (guardado: string) => JSON.parse(descifrar(guardado));
    const cruda = async (ev: { consentimiento: { id: string } }) => (await valkey.hget(`consentimiento:${ev.consentimiento.id}`, 'firma'))!;
    const deUna = async (pacienteId: string, ev: { consentimiento: { id: string } }) => (await get(`/api/pacientes/${pacienteId}/consentimientos`)).find((x: any) => x.id === ev.consentimiento.id).firma;
    const comprimiendo = async <T>(fn: () => Promise<T>) => { process.env.FIRMAS_COMPRIMIDAS = '1'; try { return await fn(); } finally { delete process.env.FIRMAS_COMPRIMIDAS; } };
    /** Una paciente con una firma sin comprimir y dos comprimidas. */
    async function mezcla() {
      const p = persona(), vieja = firmado(p.id, { firma: trazada(1) }), nuevas = [firmado(p.id, { firma: trazada(2) }), firmado(p.id, { firma: trazada(3) })];
      expect((await v1(alta(p), vieja)).map((r) => r.estado)).toEqual(['aplicado', 'aplicado']);
      expect((await comprimiendo(() => v1(...nuevas))).map((r) => r.estado)).toEqual(['aplicado', 'aplicado']);
      return { p, vieja, nuevas };
    }
    // Las demás pruebas de este archivo dejaron firmas sin comprimir: se cuenta contra lo que había.
    afterEach(async () => { delete process.env.FIRMAS_COMPRIMIDAS; await reescribirFirmas(valkey, 'sin-comprimir'); });

    it('apagado por omisión: lo que guarda lo lee una versión anterior', async () => {
      const p = persona(), c = firmado(p.id, { firma: trazada(1) });
      await v1(alta(p), c);
      expect(firmaComprimida(await cruda(c))).toBe(false);
      expect(comoAntes(await cruda(c))).toEqual(trazada(1));
    });

    it('con FIRMAS_COMPRIMIDAS=1 guarda comprimida, ocupa menos de la mitad y la devuelve igual', async () => {
      const p = persona(), c = firmado(p.id, { firma: trazada(1) }), sin = firmado(p.id, { firma: trazada(1) });
      await v1(alta(p), sin);
      expect((await comprimiendo(() => v1(c))).map((r) => r.estado)).toEqual(['aplicado']);
      const guardada = await cruda(c);
      expect(guardada).toMatch(/^enc:v1:/);
      expect(firmaComprimida(guardada)).toBe(true);
      expect(guardada.length).toBeLessThan((await cruda(sin)).length / 2);
      expect(await deUna(p.id, c)).toEqual(trazada(1));
      expect((await get(`/api/pacientes/${p.id}`)).firmaGuardada).toBe(true);
      // Repetir el envío no la cambia.
      expect((await comprimiendo(() => v1(c))).map((r) => r.estado)).toEqual(['repetido']);
      expect(await cruda(c)).toBe(guardada);
    });

    it('lectura mezclada: una paciente con firmas de los dos formatos', async () => {
      const { p, vieja, nuevas } = await mezcla();
      expect(await Promise.all([vieja, ...nuevas].map(async (c) => firmaComprimida(await cruda(c))))).toEqual([false, true, true]);
      expect(await deUna(p.id, vieja)).toEqual(trazada(1));
      expect(await deUna(p.id, nuevas[0])).toEqual(trazada(2));
      expect(await deUna(p.id, nuevas[1])).toEqual(trazada(3));
    });

    it('el regreso: una versión anterior no lee las comprimidas, y después de descomprimir las lee todas', async () => {
      const habia = await reescribirFirmas(valkey);
      expect(habia).toMatchObject({ comprimidas: 0, sinAbrir: 0 });
      const { p, vieja, nuevas } = await mezcla(), intacta = await cruda(vieja);
      for (const c of nuevas) { const guardada = await cruda(c); expect(() => comoAntes(guardada)).toThrow(); }

      const cuenta = { comprimidas: 2, sinComprimir: habia.sinComprimir + 1, sinAbrir: 0, movidas: 0 };
      expect(await reescribirFirmas(valkey)).toMatchObject({ ...cuenta, cambiadas: 0 }); // sin destino solo cuenta
      expect(await reescribirFirmas(valkey, 'sin-comprimir')).toMatchObject({ ...cuenta, cambiadas: 2 });

      expect(comoAntes(await cruda(nuevas[0]))).toEqual(trazada(2));
      expect(comoAntes(await cruda(nuevas[1]))).toEqual(trazada(3));
      expect(await cruda(vieja)).toBe(intacta); // la que ya estaba sin comprimir no se reescribe
      expect(await deUna(p.id, nuevas[0])).toEqual(trazada(2));
      // Repetirlo no hace nada.
      expect(await reescribirFirmas(valkey, 'sin-comprimir')).toMatchObject({ comprimidas: 0, sinComprimir: habia.sinComprimir + 3, cambiadas: 0 });
    });

    it('comprimir las ya guardadas ahorra más de la mitad y no toca nada más del consentimiento', async () => {
      const p = persona(), c = firmado(p.id, { firma: trazada(4) });
      await v1(alta(p), c);
      const antes = await valkey.hgetall(`consentimiento:${c.consentimiento.id}`);
      const cuenta = await reescribirFirmas(valkey, 'comprimida');
      expect(cuenta).toMatchObject({ comprimidas: 0, cambiadas: cuenta.sinComprimir, sinAbrir: 0, movidas: 0 });
      const despues = await valkey.hgetall(`consentimiento:${c.consentimiento.id}`);
      expect(despues.firma.length).toBeLessThan(antes.firma.length / 2);
      expect({ ...despues, firma: '' }).toEqual({ ...antes, firma: '' });
      expect(await deUna(p.id, c)).toEqual(trazada(4));
      expect(await reescribirFirmas(valkey)).toMatchObject({ comprimidas: cuenta.sinComprimir, sinComprimir: 0 });
    });

    // La firma es evidencia: migrar no la interpreta. Lo que escribió otra versión puede no ser el JSON que escribe esta.
    it.each([
      ['un JSON escrito de otra forma', '[[0.10,1.0],[5e-1,0.2]]'],
      ['un texto que no es JSON', 'esto no es JSON: {"metodo": '],
      ['espacios y acentos', ' {"metodo" : "dedo",\n "nota": "ñandú €" } '],
    ])('ida y vuelta byte por byte con %s', async (_, texto) => {
      const llave = `consentimiento:${randomUUID()}`, original = cifrar(texto);
      await valkey.hset(llave, 'id', llave, 'firma', original);
      expect(await reescribirFirmas(valkey, 'comprimida')).toMatchObject({ sinAbrir: 0, movidas: 0 });
      const comprimida = (await valkey.hget(llave, 'firma'))!;
      expect(firmaComprimida(comprimida)).toBe(true);
      expect(textoDeFirma(comprimida)).toBe(texto);
      expect(await reescribirFirmas(valkey, 'sin-comprimir')).toMatchObject({ sinAbrir: 0, movidas: 0 });
      const devuelta = (await valkey.hget(llave, 'firma'))!;
      expect(firmaComprimida(devuelta)).toBe(false);
      expect(descifrar(devuelta)).toBe(texto); // como la lee una versión anterior
      expect(Buffer.from(descifrar(devuelta)).equals(Buffer.from(texto))).toBe(true);
      await valkey.del(llave);
    });

    it('una firma ilegible en medio no impide migrar las demás, y se reporta por su llave', async () => {
      const { nuevas } = await mezcla(), buena = process.env.CLAVE_DATOS!;
      const ajena = `consentimiento:${randomUUID()}`, danada = `consentimiento:${randomUUID()}`, otraCosa = `consentimiento:${randomUUID()}`;
      try {
        process.env.CLAVE_DATOS = randomBytes(32).toString('base64'); reiniciarLlave();
        await valkey.hset(ajena, 'id', ajena, 'firma', cifrar('{"metodo":"dedo"}')); // cifrada con otra llave
      } finally { process.env.CLAVE_DATOS = buena; reiniciarLlave(); }
      const cruda = { ajena: (await valkey.hget(ajena, 'firma'))!, danada: cifrar('z1:esto no está comprimido') };
      await valkey.hset(danada, 'id', danada, 'firma', cruda.danada);
      await valkey.set(otraCosa, 'no es un hash');
      try {
        const c = await reescribirFirmas(valkey, 'sin-comprimir');
        expect(c).toMatchObject({ comprimidas: 2, cambiadas: 2, sinAbrir: 3, movidas: 0 });
        expect([...c.llavesSinAbrir].sort()).toEqual([ajena, danada, otraCosa].sort());
        for (const n of nuevas) expect(firmaComprimida((await valkey.hget(`consentimiento:${n.consentimiento.id}`, 'firma'))!)).toBe(false);
        expect(await valkey.hget(ajena, 'firma')).toBe(cruda.ajena);
        expect(await valkey.hget(danada, 'firma')).toBe(cruda.danada);
        expect(await valkey.get(otraCosa)).toBe('no es un hash');
      } finally { await valkey.del(ajena, danada, otraCosa); }
    });

    it('una API anterior falla en /sync al reenviar un consentimiento comprimido, y deja de fallar al descomprimir', async () => {
      const { nuevas } = await mezcla(), guardada = (await valkey.hget(`consentimiento:${nuevas[0].consentimiento.id}`, 'firma'))!;
      // Lo que hacía la versión anterior para saber si el reenvío era el mismo: abrir la firma como JSON.
      expect(() => JSON.parse(descifrar(guardada))).toThrow();
      // Esta versión lo reconoce como repetido, con el ajuste apagado.
      expect((await v1(nuevas[0])).map((r) => r.estado)).toEqual(['repetido']);
      await reescribirFirmas(valkey, 'sin-comprimir');
      expect(JSON.parse(descifrar((await valkey.hget(`consentimiento:${nuevas[0].consentimiento.id}`, 'firma'))!))).toEqual(nuevas[0].consentimiento.firma);
      expect((await v1(nuevas[0])).map((r) => r.estado)).toEqual(['repetido']);
    });

    it('las que no abre con esta CLAVE_DATOS las cuenta y las deja como están', async () => {
      const { nuevas } = await mezcla(), antes = await cruda(nuevas[0]), total = await reescribirFirmas(valkey), buena = process.env.CLAVE_DATOS!;
      try {
        process.env.CLAVE_DATOS = randomBytes(32).toString('base64'); reiniciarLlave();
        expect(await reescribirFirmas(valkey, 'sin-comprimir')).toMatchObject({ comprimidas: 0, sinComprimir: 0, cambiadas: 0, sinAbrir: total.comprimidas + total.sinComprimir });
      } finally { process.env.CLAVE_DATOS = buena; reiniciarLlave(); }
      expect(await cruda(nuevas[0])).toBe(antes);
    });
  });
});

// Lo que una ronda de pruebas encontró: un id con «:» pisaba las llaves de otra ficha, una fecha que no es fecha
// tumbaba el resumen, y un cuerpo roto o en text/plain llegaba hasta la ruta.
describe('validación de lo que entra', () => {
  const crudo = (ruta: string, body: string, tipo = 'application/json') => app.request(ruta, { method: 'POST', headers: { 'content-type': tipo }, body });
  const viejo = (...eventos: object[]) => post('/api/sync', { dispositivo: 'test', eventos });
  const v1 = async (evento: object) => (await (await post('/api/sync', { protocolo: 1, dispositivo: 'test', eventos: [evento] })).json() as any).resultados[0];
  const senora = paciente({ nombre: 'Olga', apellidoPaterno: 'Paz', edad: 44 });
  const visitaDe = (pacienteId: string, o: object = {}) => ({ llave: randomUUID(), tipo: 'visita', visita: { id: randomUUID(), pacienteId, fecha: fechaHace(0), comunidad: 'Tuxpan', registradaPor: 'enfermeria-1', ...o } });
  beforeAll(async () => { await sync([alta(senora), est(estudio(senora.id)), visitaDe(senora.id)]); });

  it('un id con «:», reservado, con salto de línea o larguísimo no entra, y la ficha de al lado sigue igual', async () => {
    for (const id of [`${senora.id}:visitas`, `${senora.id}:estudios`, '__proto__', 'constructor', `${senora.id}\nx`, 'a'.repeat(65), 'con espacio 1']) {
      const mala = paciente({ id, nombre: 'Mala', apellidoPaterno: 'Llave', edad: 30 });
      expect((await viejo(alta(mala))).status, JSON.stringify(id)).toBe(400);
      expect(await v1(alta(mala)), JSON.stringify(id)).toMatchObject({ estado: 'rechazado', motivo: 'dato-invalido:paciente.id', reintentable: false });
    }
    for (const o of [{ id: 'e:1' }, { visitaId: 'v:1' }, { pacienteId: `${senora.id}:estudios` }, { id: '__proto__' }]) expect((await viejo(est(estudio(senora.id, o)))).status, JSON.stringify(o)).toBe(400);
    expect((await viejo(visitaDe(senora.id, { id: 'v:1' }))).status).toBe(400);
    expect((await post('/api/duplicados/resolver', { a: `${senora.id}:visitas`, b: senora.id, decision: 'unir' })).status).toBe(400);
    expect(await valkey.type(`paciente:${senora.id}:visitas`)).toBe('zset');
    expect(await valkey.type(`paciente:${senora.id}:estudios`)).toBe('list');
    const ficha = await app.request(`/api/pacientes/${senora.id}`);
    expect(ficha.status).toBe(200);
    expect((await ficha.json() as any).visitas).toHaveLength(1);
    expect((await app.request('/api/resumen')).status).toBe(200);
    // Los formatos que ya existen siguen entrando: UUID en mayúsculas (iOS) y los ids de contrato/ejemplos.
    for (const id of [randomUUID().toUpperCase(), `paciente-${Date.now()}`]) expect((await viejo(alta(paciente({ id, nombre: 'Buena', apellidoPaterno: id.slice(-6), edad: 30 })))).status, id).toBe(200);
  });

  it('una ruta con «:» en el id contesta 404, no 500', async () => {
    for (const ruta of [`/api/pacientes/${senora.id}:estudios`, `/api/pacientes/${senora.id}:visitas`, `/api/pacientes/${senora.id}%3Aestudios`, `/api/pacientes/${senora.id}:visitas/consentimientos`]) {
      const r = await app.request(ruta);
      expect(r.status, ruta).toBe(404);
      expect(await r.json(), ruta).toEqual({ error: 'no existe' });
    }
    expect((await post(`/api/estudios/x:y/avisado`, {})).status).toBe(404);
  });

  it('un estudio con una fecha que no es fecha no entra por ninguno de los dos protocolos', async () => {
    for (const fecha of ['no-fecha', '2026', '2026-02-30', '', '2026-13-01T10:00:00Z']) {
      const malo = estudio(senora.id, { fecha });
      expect((await viejo(est(malo))).status, fecha).toBe(400);
      expect(await v1(est(malo)), fecha).toMatchObject({ estado: 'rechazado', motivo: 'dato-invalido:estudio.fecha' });
    }
    // Lo que mandan los teléfonos: iOS con Z, Android con zona.
    for (const fecha of ['2026-11-21T19:31:00Z', '2026-11-21T13:31:00-06:00', '2026-11-21']) expect((await viejo(est(estudio(senora.id, { fecha })))).status, fecha).toBe(200);
  });

  it('el resumen y el seguimiento toleran un estudio viejo guardado con una fecha ilegible', async () => {
    const aviso = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const llave = `paciente:${senora.id}:estudios`;
    await valkey.rpush(llave, JSON.stringify(estudio(senora.id, { fecha: 'no-fecha', resultado: 'anormal', etapa: 'interpretado' })));
    try {
      for (const ruta of ['/api/resumen', '/api/seguimiento', '/api/seguimiento/incompletos']) expect((await app.request(ruta)).status, ruta).toBe(200);
    } finally { await valkey.rpop(llave); aviso.mockRestore(); }
  });

  it('un anormal con plazo ilegible sigue en seguimiento, vencido y marcado para revisar', async () => {
    const aviso = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const id = randomUUID();
    await valkey.multi().zadd('seguimiento', 'inf', id).hset(`seguimiento:estudio:${id}`, { pacienteId: senora.id, tipo: 'mastografia', fecha: fechaHace(30) }).exec();
    try {
      const r = await app.request('/api/seguimiento');
      expect(r.status).toBe(200);
      const lista = await r.json() as any[], fila = lista.find((f) => f.estudioId === id);
      expect(fila).toMatchObject({ vencido: true, revisar: 'plazo-ilegible', paciente: { id: senora.id } });
      expect(lista[0].estudioId, 'va al principio: el teléfono no reordena').toBe(id);
      expect(aviso).toHaveBeenCalled();
      // Y se puede cerrar: sin esto se quedaría en la lista para siempre.
      expect((await post(`/api/seguimiento/${id}/atendido`, { pacienteId: senora.id, fechaLimite: fila.fechaLimite })).status).toBe(200);
      expect((await (await app.request('/api/seguimiento')).json() as any[]).some((f) => f.estudioId === id)).toBe(false);
    } finally { await valkey.multi().zrem('seguimiento', id).del(`seguimiento:estudio:${id}`).exec(); aviso.mockRestore(); }
  });

  it('ningún protocolo guarda un estudio sin autor', async () => {
    const otra = paciente({ nombre: 'Nadia', apellidoPaterno: 'Quiroz', edad: 51 });
    expect(await sync([alta(otra), est(estudio(otra.id)), visitaDe(otra.id)])).toMatchObject({ aplicados: 3 });
    for (const registradoPor of ['', '   ']) expect((await viejo(est(estudio(otra.id, { registradoPor })))).status).toBe(400);
    expect(await v1(est(estudio(otra.id, { registradoPor: '' })))).toMatchObject({ estado: 'rechazado', motivo: 'dato-invalido:estudio.registradoPor' });
  });

  it('un cuerpo roto o vacío contesta 400 en JSON, no 500', async () => {
    for (const ruta of ['/api/sync', '/api/duplicados/resolver']) for (const cuerpo of ['{roto', '', 'null', '[]']) {
      const r = await crudo(ruta, cuerpo);
      expect(r.status, `${ruta} ${cuerpo}`).toBe(400);
      expect(r.headers.get('content-type'), ruta).toMatch(/^application\/json/);
      expect(await r.json()).toHaveProperty('error');
    }
  });

  it('una escritura que no viene como application/json contesta 415 y no guarda nada', async () => {
    const nueva = paciente({ nombre: 'Tomasa', apellidoPaterno: 'Urbina', edad: 39 });
    const cuerpo = JSON.stringify({ dispositivo: 'test', eventos: [alta(nueva)] });
    for (const tipo of ['text/plain', 'text/plain;charset=UTF-8', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) expect((await crudo('/api/sync', cuerpo, tipo)).status, tipo).toBe(415);
    expect((await crudo('/api/duplicados/resolver', '{}', 'text/plain')).status).toBe(415);
    expect((await crudo('/api/jornadas', '{}', 'text/plain')).status).toBe(415);
    expect(await valkey.exists(`paciente:${nueva.id}`)).toBe(0);
    expect((await crudo('/api/sync', cuerpo, 'application/json; charset=utf-8')).status).toBe(200);
    expect(await valkey.exists(`paciente:${nueva.id}`)).toBe(1);
  });

  it('la ficha no entra con textos de puros espacios, larguísimos, ni con un nacimiento imposible', async () => {
    const base = { nombre: 'Jacinta', apellidoPaterno: 'Olmos', edad: 40 };
    const malas: Record<string, unknown>[] = [
      { nombre: '   ' }, { apellidoPaterno: ' ' }, { comunidad: '  ' }, { nombre: 'x'.repeat(121) }, { apellidoMaterno: 'x'.repeat(121) },
      { comunidad: 'x'.repeat(121) }, { municipio: 'x'.repeat(121) }, { folio: 'x'.repeat(61) }, { creadaPor: 'x'.repeat(121) }, { nombre: 'Ja\ncinta' },
      { nacimiento: '1899-12-31', edad: undefined }, { nacimiento: '2999-01-01', edad: undefined },
    ];
    for (const o of malas) expect((await viejo(alta(paciente({ ...base, ...o })))).status, JSON.stringify(o).slice(0, 40)).toBe(400);
    expect(await v1(alta(paciente({ ...base, nacimiento: '1899-12-31', edad: undefined })))).toMatchObject({ estado: 'rechazado', motivo: 'dato-invalido:paciente.nacimiento' });
    for (const o of [{ nacimiento: '1900-01-01', edad: undefined }, { nombre: 'María de los Ángeles Guadalupe', apellidoPaterno: 'De la Cruz y Hernández' }])
      expect((await viejo(alta(paciente({ ...base, ...o })))).status, JSON.stringify(o)).toBe(200);
  });
});
