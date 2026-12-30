// Las herramientas de carga y desastres: no tocan una base que no es suya, y sí ven lo que se dañó.
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import Valkey from 'iovalkey';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { apartarVacia, contenedorDe, crearCuentas, exigirDePrueba, Telefono, type Ev } from '../scripts/banco';
import { crearUsuario, entrar, listarCuentas } from '../src/sesion';
import { alUnir, cambiosDeMas, diferencias, fotoBase, fotos } from '../scripts/clinico';

const URL_PRUEBA = process.env.VALKEY_URL_TEST_BANCO ?? new URL('/4', process.env.VALKEY_URL_TEST ?? 'redis://localhost:6379').href;
const db = new Valkey(URL_PRUEBA);
beforeEach(async () => { await db.flushdb(); });
afterAll(async () => { await db.flushdb(); await db.quit(); });
const script = (...args: string[]) => promisify(execFile)('node_modules/.bin/tsx', args, { env: { ...process.env, VALKEY_URL: URL_PRUEBA } });
const todo = async () => Object.fromEntries(await Promise.all((await db.keys('*')).sort().map(async (k) => [k, await db.dumpBuffer(k)] as const)));

describe('solo en una base de prueba', () => {
  it.each([
    ['con una paciente', () => db.sadd('pacientes', 'p1')],
    ['con una cuenta y nada más', () => db.hset('usuario:ana', { login: 'ana', rol: 'coordinacion', nombre: 'Ana' })],
    // Lo que dejaba el generador viejo en la base que rechazaba.
    ['con la cuenta carga-coord y sin marca', () => db.hset('usuario:carga-coord', { login: 'carga-coord', rol: 'coordinacion', nombre: 'x' })],
  ])('una base %s se queda como estaba', async (_que, llenar) => {
    await llenar();
    const antes = await todo();
    await expect(apartarVacia(db)).rejects.toThrow('no está vacía');
    await expect(crearCuentas(db)).rejects.toThrow('no se tocó nada');
    await expect(contenedorDe(db, 'el-que-sea')).rejects.toThrow('no se tocó nada');
    await expect(script('scripts/generar.ts', '--pacientes', '100')).rejects.toMatchObject({ code: 1 });
    expect(await todo()).toEqual(antes);
  }, 30_000);

  it('una marcada deja de ser de prueba si entra la cuenta de una persona', async () => {
    await apartarVacia(db);
    await crearCuentas(db);
    await expect(exigirDePrueba(db, { lista: true })).rejects.toThrow('a medio llenar');
    await db.hset('usuario:ana', { login: 'ana', rol: 'medico', nombre: 'Ana' });
    await expect(exigirDePrueba(db)).rejects.toThrow('no son de la prueba');
  });

  it('cada corrida tiene otras contraseñas y cada base otra llave', async () => {
    const una = await apartarVacia(db), a = await crearCuentas(db), b = await crearCuentas(db);
    expect(new Set([...Object.values(a), ...Object.values(b)].map((x) => x.contrasena)).size).toBe(8);
    await db.flushdb();
    expect((await apartarVacia(db)).clave).not.toBe(una.clave);
  });

  it('las cuentas de la demo no entran a la base de alguien más', async () => {
    await db.hset('usuario:ana', { login: 'ana', rol: 'coordinacion', nombre: 'Ana' });
    await expect(script('scripts/usuario.ts', 'demo')).rejects.toMatchObject({ code: 1 });
    expect(await db.keys('*')).toEqual(['usuario:ana']);
    await db.flushdb();
    await script('scripts/usuario.ts', 'demo'); await script('scripts/usuario.ts', 'demo'); // en la suya se puede repetir
    expect(await db.keys('usuario:*')).toHaveLength(4);
  }, 30_000);

  // Las cuentas de un servidor de demostración: contraseñas que se conservan, desde un archivo.
  const importar = (archivo: string, ...args: string[]) =>
    spawnSync('node_modules/.bin/tsx', ['scripts/usuario.ts', 'importar', ...args], { input: archivo, encoding: 'utf8', env: { ...process.env, VALKEY_URL: URL_PRUEBA, NODE_ENV: 'production' } });
  const ARCHIVO = '# login rol contraseña [Nombre]\nenfermera enfermeria secreto-uno-1 Rocío Hernández (ficticia)\n\nPatologia patologia secreto-dos-2\n';

  it('importar deja las cuentas del archivo con sus contraseñas, las veces que haga falta', async () => {
    for (const _ of [1, 2]) {
      const r = importar(ARCHIVO);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout + r.stderr).not.toContain('secreto');
    }
    expect((await db.keys('usuario:*')).sort()).toEqual(['usuario:enfermera', 'usuario:patologia']);
    expect(await db.hmget('usuario:enfermera', 'rol', 'nombre')).toEqual(['enfermeria', 'Rocío Hernández (ficticia)']);
    expect(await db.hget('usuario:patologia', 'cedula')).toBe('1234567'); // sin nombre en el archivo, el de la demo
    expect(await entrar(db, 'patologia', 'secreto-dos-2', '203.0.113.1')).toMatchObject({ ok: true });
    expect(await entrar(db, 'enfermera', 'secreto-dos-2', '203.0.113.1')).toMatchObject({ ok: false });
    // En una demostración todas ven a las pacientes sembradas: una cuenta sin comunidades no vería a ninguna.
    expect((await listarCuentas(db)).map((c) => c.comunidades)).toEqual(['todas', 'todas']);
  }, 30_000);

  // Una clínica de verdad que llamó a sus cuentas igual que las de la demostración.
  const mismasCuentas = async (enfermera = { rol: 'enfermeria' as const, contrasena: 'secreto-uno-1' }) => {
    await crearUsuario(db, { login: 'enfermera', nombre: 'Enfermera de verdad', ...enfermera });
    await crearUsuario(db, { login: 'patologia', rol: 'patologia', nombre: 'Patóloga de verdad', contrasena: 'secreto-dos-2' });
  };
  const marcar = () => db.set('demo:marca', '2026-12-29T00:00:00.000Z');

  it.each([
    ['con una cuenta que no está en el archivo', async () => { await marcar(); await db.hset('usuario:ana', { login: 'ana', rol: 'coordinacion', nombre: 'Ana' }); }, ARCHIVO, 'no es de demostración'],
    ['con las mismas cuentas y contraseñas pero sin la marca', () => mismasCuentas(), ARCHIVO, 'no trae la marca'],
    ['con cualquier dato y sin la marca', () => db.set('visita:1', 'x'), ARCHIVO, 'no trae la marca'],
    ['con la marca y los mismos logins, si una contraseña es otra', async () => { await marcar(); await mismasCuentas({ rol: 'enfermeria', contrasena: 'la-de-la-clinica' }); }, ARCHIVO, 'no tiene el rol o la contraseña'],
    ['con la marca y los mismos logins, si un rol es otro', async () => { await marcar(); await mismasCuentas({ rol: 'coordinacion' as never, contrasena: 'secreto-uno-1' }); }, ARCHIVO, 'no tiene el rol o la contraseña'],
    ['con pacientes, aunque traiga la marca', async () => { await marcar(); await db.sadd('pacientes', 'p1'); }, ARCHIVO, 'ya tiene pacientes'],
    ['si una contraseña es corta', async () => {}, 'enfermera enfermeria corta', 'al menos 10'],
    ['si un rol no existe', async () => {}, 'enfermera jefa secreto-uno-1', 'rol desconocido'],
    ['si el archivo viene vacío', async () => {}, '# nada\n', 'ninguna cuenta'],
  ])('importar no toca nada %s', async (_que, llenar, archivo, porque) => {
    await llenar();
    const antes = await todo();
    for (const modo of [[], ['--revisar']]) {
      if (modo.length && porque === 'ya tiene pacientes') continue; // --revisar no mira las pacientes: es lo que se va a borrar
      const r = importar(archivo, ...modo);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(porque);
      expect(r.stderr).not.toContain('secreto');
    }
    expect(await todo()).toEqual(antes);
  }, 60_000);

  it('importar deja la marca de demostración, y una base vacía pasa sin ella', async () => {
    expect(importar(ARCHIVO, '--revisar').status).toBe(0);
    expect(await db.exists('demo:marca')).toBe(0); // revisar no escribe
    await db.set('migracion:1', 'x'); await db.set('epoca', 'x'); // lo que la API escribe sola al arrancar no cuenta como datos
    expect(importar(ARCHIVO).status).toBe(0);
    expect(await db.exists('demo:marca')).toBe(1);
  }, 30_000);

  it('importar --revisar reconoce la base que sembró importar sin escribir, aunque tenga pacientes', async () => {
    expect(importar(ARCHIVO).status).toBe(0);
    await db.sadd('pacientes', 'p1');
    const antes = await todo();
    expect(importar(ARCHIVO, '--revisar').status).toBe(0);
    await db.hset('usuario:ana', { login: 'ana', rol: 'coordinacion', nombre: 'Ana' });
    expect(importar(ARCHIVO, '--revisar').status).toBe(1);
    await db.del('usuario:ana');
    expect(await todo()).toEqual(antes);
    await db.hset('usuario:patologia', 'suspendida', '2026-12-29'); // una cuenta suspendida viene de restaurar un respaldo
    expect(importar(ARCHIVO, '--revisar').status).toBe(1);
    await db.hdel('usuario:patologia', 'suspendida');
    await db.del('demo:marca');
    expect(importar(ARCHIVO, '--revisar').status).toBe(1); // sin la marca ya no es suya
  }, 60_000);
});

describe('la comparación del contenido clínico', () => {
  const ficha = async (id: string, nota = 'dolor') => {
    await db.hset(`paciente:${id}`, { id, nombre: 'Rosa', apellidoPaterno: 'Cruz', comunidad: 'Uno', nacimiento: '1970-01-01', version: '1' });
    await db.sadd('pacientes', id);
    await db.rpush(`paciente:${id}:estudios`, JSON.stringify({ id: `e-${id}`, pacienteId: id, tipo: 'mastografia', resultado: 'anormal', clasificacion: 'BI-RADS 4', nota }));
    await db.hset('estudios:paciente', `e-${id}`, id);
    await db.zadd('seguimiento', 5, `e-${id}`); await db.hset(`seguimiento:estudio:e-${id}`, 'pacienteId', id);
    await db.zadd(`paciente:${id}:visitas`, 1, `v-${id}`); await db.hset(`visita:v-${id}`, { id: `v-${id}`, pacienteId: id });
    await db.zadd(`paciente:${id}:consentimientos`, 1, `c-${id}`); await db.hset(`consentimiento:c-${id}`, { id: `c-${id}`, pacienteId: id, firma: '[]' });
    await db.xadd('eventos', '*', 'tipo', 'alta', 'pacienteId', id);
  };
  const estudio = async (id: string, cambio: object) => { const k = `paciente:${id}:estudios`; await db.lset(k, 0, JSON.stringify({ ...JSON.parse((await db.lindex(k, 0))!), ...cambio })); };

  it.each<[string, () => Promise<unknown>]>([
    ['un resultado', () => estudio('a', { resultado: 'normal' })], ['una clasificación', () => estudio('a', { clasificacion: 'BI-RADS 2' })], ['una nota', () => estudio('a', { nota: 'otra' })],
    ['una visita que ya no está', () => db.del('visita:v-a')], ['la firma', () => db.hset('consentimiento:c-a', 'firma', '[1]')], ['la dueña de un estudio', () => db.hset('estudios:paciente', 'e-a', 'b')],
    ['un seguimiento a nombre de otra', () => db.hset('seguimiento:estudio:e-a', 'pacienteId', 'b')], ['un índice', () => db.srem('pacientes', 'a')], ['un renglón de la bitácora', () => db.xtrim('eventos', 'MAXLEN', 1)],
    ['una ficha que se unió a otra', () => db.del('paciente:unida')], ['a quién se unió', () => db.hdel('paciente:unida', 'fusionadaEn')], ['que dos son distintas', () => db.srem('distintas:a', 'b')],
  ])('ve que cambió %s', async (_que, danar) => {
    await ficha('a'); await ficha('b');
    await ficha('unida'); await db.srem('pacientes', 'unida'); await db.hset('paciente:unida', 'fusionadaEn', 'a'); await db.xadd('decisiones', '*', 'tipo', 'unir', 'a', 'a', 'b', 'unida');
    await db.sadd('distintas:a', 'b');
    const antes = await fotoBase(db);
    await db.sadd('distintas:a', 'c');
    expect(cambiosDeMas(antes, await fotoBase(db, antes))).toEqual([]);
    await db.xadd('eventos', '*', 'tipo', 'alta'); // lo nuevo no cuenta como cambio
    expect(cambiosDeMas(antes, await fotoBase(db, antes))).toEqual([]);
    await danar();
    expect(cambiosDeMas(antes, await fotoBase(db, antes))).toHaveLength(1);
  });

  it('una unión a medias, con los estudios movidos y la ficha sin marcar, no pasa por completa ni por no hecha', async () => {
    await ficha('a'); await ficha('b');
    const previas = await fotos(db, ['a', 'b']), [A, B] = alUnir('a', previas.get('a')!, 'b', previas.get('b')!);
    await db.rpush('paciente:a:estudios', (await db.lpop('paciente:b:estudios'))!);
    const ahora = await fotos(db, ['a', 'b']);
    expect(diferencias(previas.get('b'), ahora.get('b')).length).toBeGreaterThan(0);
    expect(diferencias(A, ahora.get('a')).length + diferencias(B, ahora.get('b')).length).toBeGreaterThan(0);
  });
});

describe('el teléfono de la prueba', () => {
  const ev = (llave: string): Ev => ({ llave, tipo: 'alta' });
  it('un 200 con rechazos no es trabajo hecho: lo reintentable se queda en la cola', async () => {
    const t = new Telefono('t', async (_m, _r, c: any) => ({ status: 200, datos: { epoca: 'x', resultados: c.eventos.map((e: Ev, i: number) => ({ llave: e.llave, estado: i ? 'rechazado' : 'aplicado', reintentable: true })) } }));
    t.cola.push(ev('1'), ev('2'), ev('3'));
    await t.subir();
    expect(t.cola.map((e) => e.llave)).toEqual(['2', '3']);
    expect(t.cuenta).toMatchObject({ aplicado: 1, rechazado: 2 });
  });
  it('si cambia la época vuelve a mandar lo de los últimos siete días y olvida el cursor', async () => {
    let epoca = 'vieja';
    const t = new Telefono('t', async (metodo, ruta, c: any) => (metodo === 'GET'
      ? { status: 200, datos: { epoca, decisiones: ruta.includes('desde') ? [] : [{ tipo: 'unir', a: epoca, b: 'b' }], cursor: `c-${epoca}`, hayMas: false } }
      : { status: 200, datos: { epoca, resultados: c.eventos.map((e: Ev) => ({ llave: e.llave, estado: 'aplicado' })) } }));
    t.cola.push(ev('1'), ev('2'));
    await t.sincronizar();
    t.confirmados[0].cuando -= 8 * 864e5;
    epoca = 'nueva';
    const otra = t.reabrir(t.pedir);
    await otra.bajarDecisiones();
    expect(otra.cola.map((e) => e.llave)).toEqual(['2']);
    expect(otra.decisiones).toEqual([{ tipo: 'unir', a: 'nueva', b: 'b' }]);
  });
  it('si la base es otra no se aplicó nada: vuelve a mandar, primero lo que se había confirmado', async () => {
    let epoca = 'vieja';
    const llegaron: string[] = [];
    const t = new Telefono('t', async (_m, _r, c: any) => {
      if (c.epoca && c.epoca !== epoca) return { status: 409, datos: { error: '', epoca } };
      llegaron.push(...c.eventos.map((e: Ev) => e.llave));
      return { status: 200, datos: { epoca, resultados: c.eventos.map((e: Ev) => ({ llave: e.llave, estado: 'aplicado' })) } };
    });
    t.cola.push(ev('1'));
    await t.subir();
    epoca = 'nueva'; t.cola.push(ev('2'));
    expect(await t.subir()).toBeNull();
    await t.subir();
    expect(llegaron).toEqual(['1', '1', '2']);
    expect(t.cola).toEqual([]);
  });
});
