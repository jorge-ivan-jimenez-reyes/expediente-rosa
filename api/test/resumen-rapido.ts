// El resumen rápido (sumas por lugar, mantenidas al escribir) contra el completo (recorre a todas).
// Tienen que dar lo mismo después de cada cosa que pasa en campo. No hay base libre para otro archivo de
// pruebas (test/config.test.ts): corre dentro de brigada.test.ts, en su base, que se vacía antes de cada prueba.
import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { aceptar, comoRol } from './ayuda';
import { paciente, estudio, visita, alta, est, vis, act, inyectar, type Ev } from './fallas';
import { clave, claveComunidad } from '../src/texto';

type Api = typeof import('../src/index');
export function pruebasDelResumenRapido({ default: raiz, valkey, preparar, reconstruirResumen, sumasResumen, indices }: Api) {
const app = comoRol(raiz, valkey, 'coordinacion');
const patologa = comoRol(raiz, valkey, 'patologia', 'Dra. Patóloga', '1234567');
const enfermera = comoRol(raiz, valkey, 'enfermeria', 'enf-1');

const get = async (ruta: string) => {
  const r = await app.request(ruta);
  expect(r.status).toBe(200);
  return r.json() as Promise<any>;
};
const post = (ruta: string, body: object, como: { request: typeof app.request } = app) => como.request(ruta, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
async function sync(...eventos: Ev[]) {
  const r = await post('/api/sync', { dispositivo: 'tel-1', eventos });
  expect(r.status, r.status === 200 ? '' : await r.clone().text()).toBe(200);
  return r.json() as Promise<any>;
}

// Un mismo lugar puede estar escrito de dos formas («Metlatónoc», «metlatonoc») y cada cálculo enseña una;
// y dos filas con las mismas cuentas pueden salir en cualquier orden. Para comparar: por llave y ordenadas.
function comparable(r: any) {
  const filas = (xs: any[], llave: (x: any) => string) => xs.map((x) => ({ ...x, estado: clave(x.estado), ...(x.comunidad == null ? {} : { comunidad: claveComunidad(x.comunidad) }), k: llave(x) })).sort((a, b) => (a.k < b.k ? -1 : 1));
  return { ...r, corte: undefined, porEstado: filas(r.porEstado, (x) => clave(x.estado)), porComunidad: filas(r.porComunidad, (x) => `${claveComunidad(x.comunidad)}|${clave(x.estado)}`) };
}
const FILTROS = ['', 'estado=Jalisco', 'estado=guerrero', 'comunidad=metlatonoc', 'comunidad=Huejuquilla', 'estado=Oaxaca&comunidad=San%20Mart%C3%ADn%20Peras', 'estado=Nayarit', `estado=${encodeURIComponent('Sin estado')}`];
/** Con cada filtro, el rápido da lo que el completo. Regresa el resumen sin filtro. */
async function iguales(paso: string) {
  let todo: any;
  for (const f of FILTROS) {
    const rapido = await get(`/api/resumen${f ? `?${f}` : ''}`), completo = await get(`/api/resumen?completo=1${f ? `&${f}` : ''}`);
    expect(comparable(rapido), `${paso} · ${f || 'sin filtro'}`).toEqual(comparable(completo));
    if (!f) todo = { ...rapido, corte: undefined };
  }
  return todo;
}
const sumas = async () => ({ lugares: await valkey.hgetall('resumen:lugares'), aporte: await valkey.hgetall('resumen:aporte'), sucias: await valkey.hlen('resumen:sucias') });

describe('resumen rápido', () => {
  beforeEach(async () => {
    await valkey.flushdb();
    await preparar();
  });

  it('da lo mismo que el completo después de altas, estudios, visitas, correcciones, conflictos, uniones y reintentos', async () => {
    expect((await iguales('vacía')).personasUnicas).toBe(0);

    const jal = { comunidad: 'Huejuquilla', municipio: 'Huejuquilla el Alto, Jalisco' };
    const a = paciente({ nombre: 'Yolanda', apellidoPaterno: 'Sánchez', apellidoMaterno: 'Mora', nacimiento: '1981-02-14', ...jal });
    const b = paciente({ nombre: 'Yola', apellidoPaterno: 'Sanches', apellidoMaterno: 'Mora', nacimiento: '1981-02-14', ...jal });
    const c = paciente({ nombre: 'Rosario', apellidoPaterno: 'Gómez', apellidoMaterno: 'Luna', edad: 61, comunidad: 'Metlatónoc' });
    const d = paciente({ nombre: 'Chayo', apellidoPaterno: 'Gomez', apellidoMaterno: 'Luna', edad: 61, comunidad: 'metlatonoc' });
    const e = paciente({ nombre: 'Teodora', apellidoPaterno: 'Bautista', edad: 63, comunidad: 'San Martín Peras', municipio: 'San Martín Peras, Oaxaca' });
    const f = paciente({ nombre: 'Felícitas', apellidoPaterno: 'Ramos', edad: 44, comunidad: 'El Naranjo' });
    const primeras = [alta(a), alta(b), alta(c), alta(d), alta(e), alta(f)];
    await sync(...primeras);
    expect((await iguales('altas')).personasUnicas).toBe(6);

    // Visitas con y sin estado, estudios con y sin visita, de todos los tipos y resultados.
    const vc = visita(c.id, { comunidad: 'Metlatónoc', estado: 'Guerrero' }), ve = visita(e.id, { comunidad: 'San  martín peras' }), vf = visita(f.id, { comunidad: 'Tepic', estado: 'Nayarit' });
    const papA = estudio(a.id, { tipo: 'papanicolaou', resultado: 'pendiente' }), papC = estudio(c.id, { tipo: 'papanicolaou', resultado: 'pendiente', visitaId: vc.id });
    const mastoB = estudio(b.id, { tipo: 'mastografia', resultado: 'pendiente' }), anormalD = estudio(d.id, { tipo: 'ultrasonido', resultado: 'anormal', fecha: '2026-01-10' });
    const segundas = [vis(vc), vis(ve), vis(vf), est(papA), est(papC), est(mastoB), est(anormalD), est(estudio(e.id, { tipo: 'exploracion', visitaId: ve.id })), est(estudio(f.id, { visitaId: vf.id, resultado: 'anormal', fecha: '2026-02-01' })), est(estudio(f.id, { tipo: 'exploracion' }))];
    await sync(...segundas);
    const conEstudios = await iguales('visitas y estudios');
    expect(conEstudios.estudios.total).toBe(7);
    expect(conEstudios.visitas).toBe(3);

    // El teléfono no supo si llegó y manda todo otra vez, tres veces: nada se cuenta doble.
    for (let i = 0; i < 3; i++) await sync(...primeras, ...segundas);
    expect(await iguales('reintentos')).toEqual(conEstudios);

    // Interpretación y aviso: cambian el resultado y la etapa de un estudio ya contado.
    expect((await post(`/api/estudios/${papA.id}/interpretacion`, { pacienteId: a.id, resultado: 'anormal', clasificacion: 'LSIL', patologo: 'Dra. Patóloga', cedula: '1234567' }, patologa)).status).toBe(200);
    expect((await post(`/api/estudios/${papC.id}/interpretacion`, { pacienteId: c.id, resultado: 'normal', patologo: 'Dra. Patóloga' }, patologa)).status).toBe(200);
    expect((await post(`/api/estudios/${papC.id}/avisado`, { pacienteId: c.id }, enfermera)).status).toBe(200);
    const interpretado = await iguales('interpretación y aviso');
    expect(interpretado.pendientesPatologia).toBe(0);
    expect(interpretado.estudios.porEtapa.avisado).toBe(1);

    // Corrección que mueve a la paciente de lugar, y con ella a sus estudios sin visita.
    await sync(act(f.id, { comunidad: 'Huejuquilla', municipio: 'Huejuquilla el Alto, Jalisco' }));
    await iguales('corrección');

    // Dos teléfonos corrigen lo mismo desde la misma versión: el segundo queda en conflicto y no cuenta hasta aceptarse.
    await sync(act(e.id, { comunidad: 'Coicoyán' }));
    await sync(act(e.id, { comunidad: 'Metlatónoc', municipio: 'Metlatónoc, Guerrero' }));
    await iguales('conflicto pendiente');
    const conflicto = (await get('/api/conflictos')).find((x: any) => x.pacienteId === e.id);
    expect(conflicto).toBeTruthy();
    expect((await post(`/api/conflictos/${conflicto.id}/resolver`, await aceptar(app, conflicto.id))).status).toBe(200);
    await iguales('conflicto aceptado');
    // Y uno que se rechaza.
    await sync(act(a.id, { comunidad: 'Tuxpan' }));
    await sync(act(a.id, { comunidad: 'Mezquitic' }));
    const otro = (await get('/api/conflictos')).find((x: any) => x.pacienteId === a.id);
    expect((await post(`/api/conflictos/${otro.id}/resolver`, { decision: 'rechazar' })).status).toBe(200);
    await iguales('conflicto rechazado');

    // Uniones: la que se queda suma lo de la otra; repetir la unión no cambia nada.
    expect((await post('/api/duplicados/resolver', { a: c.id, b: d.id, decision: 'unir' })).status).toBe(200);
    const unidas = await iguales('unión');
    expect(unidas.personasUnicas).toBe(5);
    await post('/api/duplicados/resolver', { a: c.id, b: d.id, decision: 'unir' });
    await post('/api/duplicados/resolver', { a: d.id, b: c.id, decision: 'unir' });
    expect(await iguales('unión repetida')).toEqual(unidas);
    // Lo que llega para la ficha que ya se unió cuenta en la que quedó.
    await sync(est(estudio(d.id, { tipo: 'mastografia', resultado: 'pendiente' })), vis(visita(d.id, { comunidad: 'Metlatónoc', estado: 'Guerrero' })));
    expect((await iguales('después de unir')).estudios.total).toBe(8);
    // Una unión en cadena y un par que se declara distinto.
    expect((await post('/api/duplicados/resolver', { a: e.id, b: c.id, decision: 'unir' })).status).toBe(200);
    await post('/api/duplicados/resolver', { a: a.id, b: b.id, decision: 'separar' });
    const final = await iguales('cadena y separación');
    expect(final.personasUnicas).toBe(4);

    // Reconstruir desde cero deja exactamente las mismas sumas que se fueron llevando.
    const llevadas = await sumas();
    expect(llevadas.sucias).toBe(0);
    expect(Object.keys(llevadas.lugares).length).toBeGreaterThan(5);
    expect(await reconstruirResumen()).toBeGreaterThan(0);
    expect(await sumas()).toEqual(llevadas);
    await reconstruirResumen(); // repetible
    expect(await sumas()).toEqual(llevadas);
    expect(await iguales('reconstruido')).toEqual(final);
  });

  it('una base de antes, o escrita por una versión que no anota, queda bien al arrancar', async () => {
    const a = paciente({ nombre: 'Ofelia', apellidoPaterno: 'Rentería', edad: 50, comunidad: 'Huejuquilla', municipio: 'Huejuquilla el Alto, Jalisco' }), b = paciente({ nombre: 'Marta', apellidoPaterno: 'Cisneros', edad: 39, comunidad: 'Metlatónoc' });
    await sync(alta(a), alta(b), est(estudio(a.id, { resultado: 'anormal', fecha: '2026-01-10' })), est(estudio(b.id, { tipo: 'papanicolaou', resultado: 'pendiente' })));
    const antes = await iguales('con sumas');
    const llevadas = await sumas();
    // Como la dejaría una versión anterior: sin sumas…
    await valkey.del('resumen:lugares', 'resumen:aporte', 'resumen:sucias', 'resumen:reloj');
    await preparar();
    expect(await sumas()).toEqual(llevadas);
    // …o con sumas viejas y una escritura que nadie anotó.
    await valkey.hset(`paciente:${b.id}`, 'comunidad', 'Huejuquilla');
    await valkey.hset('resumen:lugares', JSON.stringify(['Sin estado', 'Fantasma', 'p']), 7);
    await preparar();
    const despues = await iguales('rearrancada');
    expect(despues.personasUnicas).toBe(antes.personasUnicas);
    expect([...new Set(despues.porComunidad.map((x: any) => x.comunidad))]).toEqual(['Huejuquilla']); // en Jalisco y sin estado; la fantasma se fue
  });

  it('con muchas pacientes y escrituras a la vez, sigue dando lo mismo', async () => {
    const lugares = [{ comunidad: 'Huejuquilla', municipio: 'Huejuquilla el Alto, Jalisco' }, { comunidad: 'Metlatónoc' }, { comunidad: 'metlatonoc', municipio: 'Metlatónoc, Guerrero' }, { comunidad: 'San Martín Peras', municipio: 'San Martín Peras, Oaxaca' }, { comunidad: 'Tuxpan' }];
    const tipos = ['mastografia', 'ultrasonido', 'papanicolaou', 'exploracion'], resultados = ['normal', 'anormal', 'pendiente'];
    const fichas = Array.from({ length: 600 }, (_, i) => paciente({ folio: `F-${i}`, nombre: `Persona${i}`, apellidoPaterno: `Apellido${randomUUID().slice(0, 8)}`, edad: 30 + (i % 40), ...lugares[i % lugares.length] }));
    const eventos = fichas.flatMap((p, i) => {
      const v = visita(p.id, { comunidad: lugares[(i + 1) % lugares.length]!.comunidad, ...(i % 3 ? {} : { estado: 'Nayarit' }) });
      return [alta(p), ...(i % 2 ? [vis(v)] : []), ...Array.from({ length: i % 4 }, (_, j) => est(estudio(p.id, { tipo: tipos[(i + j) % 4], resultado: resultados[(i + j) % 3], fecha: '2026-11-21', ...(i % 2 && j === 0 ? { visitaId: v.id } : {}) })))];
    });
    const tandas = Array.from({ length: Math.ceil(eventos.length / 200) }, (_, i) => eventos.slice(i * 200, (i + 1) * 200));
    // Las tandas entran a la vez que se pide el resumen: lo que se sume a medias se termina de sumar después.
    await get('/api/resumen'); // entra una vez, antes de pedir a la vez
    await Promise.all([...tandas.map((t) => sync(...t)), get('/api/resumen'), get('/api/resumen?estado=Jalisco')]);
    const r = await iguales('carga');
    expect(r.personasUnicas).toBe(600);
    expect(r.estudios.total).toBe(900);
    const llevadas = await sumas();
    await reconstruirResumen();
    expect(await sumas()).toEqual(llevadas);
  }, 60_000);

  // Sola, sin nada después que vuelva a anotar a la paciente: en la prueba de las caídas la unión que sigue
  // la anota de todos modos y taparía que interpretar no lo hiciera.
  it('interpretar un estudio deja anotada a la paciente, sin esperar a otra escritura', async () => {
    const p = paciente({ nombre: 'Ofelia', apellidoPaterno: 'Rentería', edad: 50, comunidad: 'Huejuquilla', municipio: 'Huejuquilla el Alto, Jalisco' });
    const pap = estudio(p.id, { tipo: 'papanicolaou', resultado: 'pendiente' });
    await sync(alta(p), est(pap));
    const antes = await iguales('antes'); // deja las sumas al día
    expect(await valkey.hexists('resumen:sucias', p.id)).toBe(0);
    expect((await post(`/api/estudios/${pap.id}/interpretacion`, { pacienteId: p.id, resultado: 'anormal', patologo: 'Dra. Patóloga' }, patologa)).status).toBe(200);
    expect(await valkey.hexists('resumen:sucias', p.id)).toBe(1);
    const despues = await iguales('interpretado');
    expect(despues.estudios.porResultado).not.toEqual(antes.estudios.porResultado);
  });

  // La anotación va en el mismo script que el dato. Se corta la conexión en cada escritura posible y, sin
  // reintentar nada, se compara: si un dato hubiera entrado sin su anotación, el rápido daría otra cosa.
  it('una caída en cualquier escritura no deja un dato sin anotar', async () => {
    const otro = valkey.duplicate();
    const { caerEn } = inyectar(valkey, otro);
    try {
      let n = 1, cortes = 0;
      for (; ; n++) {
        await valkey.flushdb();
        await preparar();
        const p = paciente({ nombre: 'Ofelia', apellidoPaterno: 'Rentería', edad: 50, comunidad: 'Huejuquilla', municipio: 'Huejuquilla el Alto, Jalisco' });
        const q = paciente({ nombre: 'Marta', apellidoPaterno: 'Cisneros', edad: 39, comunidad: 'Metlatónoc' }), pap = estudio(p.id, { tipo: 'papanicolaou', resultado: 'pendiente' });
        await sync(alta(p), est(pap));
        await iguales('antes'); // deja abiertas las sesiones y las sumas al día
        const revivir = caerEn(n);
        const pasos = [
          () => post('/api/sync', { dispositivo: 'tel-1', eventos: [alta(q), vis(visita(p.id, { comunidad: 'Tepic', estado: 'Nayarit' })), est(estudio(q.id, { resultado: 'anormal', fecha: '2026-01-10' }))] }),
          () => post('/api/sync', { dispositivo: 'tel-1', eventos: [act(p.id, { comunidad: 'Metlatónoc', municipio: 'Metlatónoc, Guerrero' })] }),
          () => post(`/api/estudios/${pap.id}/interpretacion`, { pacienteId: p.id, resultado: 'anormal', patologo: 'Dra. Patóloga' }, patologa),
          () => post('/api/duplicados/resolver', { a: p.id, b: q.id, decision: 'unir' }),
        ];
        for (const paso of pasos) await Promise.resolve().then(paso).catch(() => null);
        const cayo = revivir();
        await iguales(`caída en la escritura ${n}`);
        if (!cayo) break;
        cortes++;
      }
      expect(cortes).toBeGreaterThan(8);
    } finally {
      otro.disconnect();
    }
  }, 120_000);

  // Una escritura cortada, o una versión anterior de la API, puede dejar un renglón de estudio que no se lee.
  it('un renglón de estudio ilegible no tumba el arranque: no cuenta, ni en el rápido ni en el completo', async () => {
    const p = paciente({ nombre: 'Ofelia', apellidoPaterno: 'Rentería', edad: 50, comunidad: 'Huejuquilla', municipio: 'Huejuquilla el Alto, Jalisco' });
    await sync(alta(p), est(estudio(p.id, { tipo: 'papanicolaou', resultado: 'pendiente' })));
    await valkey.rpush(`paciente:${p.id}:estudios`, '{"id":"renglón cort');
    await preparar();
    expect(sumasResumen.listas).toBe(true);
    expect(indices.listos).toBe(true);
    expect(await valkey.hlen('resumen:sucias')).toBe(0);
    const r = await iguales('renglón ilegible');
    expect(r.personasUnicas).toBe(1);
    expect(r.estudios.total).toBe(1);
  });

  it('si las sumas no se pueden rehacer, la API arranca igual y el resumen sale del cálculo completo', async () => {
    const p = paciente({ nombre: 'Ofelia', apellidoPaterno: 'Rentería', edad: 50, comunidad: 'Huejuquilla' });
    await sync(alta(p));
    await valkey.del('resumen:sucias');
    await valkey.set('resumen:sucias', 'esto no es un hash'); // rehacer truena al ver el tipo
    const avisos: unknown[][] = [], original = console.error;
    console.error = (...a: unknown[]) => void avisos.push(a);
    try {
      indices.listos = false;
      await preparar();
    } finally {
      console.error = original;
    }
    expect(avisos.map((a) => String(a[0])).join()).toContain('[resumen]');
    expect(sumasResumen.listas).toBe(false);
    expect(indices.listos).toBe(true); // los índices de seguimiento no dependen del resumen
    expect((await get('/api/resumen')).personasUnicas).toBe(1);
    await valkey.del('resumen:sucias');
    await preparar();
    expect(sumasResumen.listas).toBe(true);
    expect((await iguales('rehechas')).personasUnicas).toBe(1);
  });

  it('si no dejan de escribir, contesta con el cálculo completo en vez de cuentas atrasadas', async () => {
    const p = paciente({ nombre: 'Ofelia', apellidoPaterno: 'Rentería', edad: 50, comunidad: 'Huejuquilla' });
    await sync(alta(p));
    expect((await iguales('antes')).porComunidad.map((x: any) => x.comunidad)).toEqual(['Huejuquilla']);
    // Otra escritura a la misma paciente cada vez que el resumen va a sumar: nunca la alcanza.
    const evalOriginal = valkey.eval.bind(valkey);
    let escrituras = 0;
    const escribir = async () => {
      await valkey.hset(`paciente:${p.id}`, 'comunidad', `Otra ${escrituras}`);
      await valkey.hset('resumen:sucias', p.id, await valkey.incr('resumen:reloj'));
    };
    await escribir();
    (valkey as any).eval = async (...a: any[]) => {
      if (a[2] === 'resumen:sucias' && a[3] === 'resumen:aporte') {
        escrituras++;
        await escribir();
      }
      return (evalOriginal as any)(...a);
    };
    try {
      const r = await get('/api/resumen');
      expect(escrituras).toBe(3);
      expect(r.porComunidad.map((x: any) => x.comunidad)).toEqual(['Otra 3']);
    } finally {
      (valkey as any).eval = evalOriginal;
    }
    expect((await iguales('después')).porComunidad.map((x: any) => x.comunidad)).toEqual(['Otra 3']);
  });
});
}
