// El índice de la bitácora por paciente y su archivado cifrado.
// No hay una base de Valkey libre para otro archivo de pruebas (config.test.ts): estas corren al final de
// reto1.test.ts, en su base, y la vacían antes de cada una.
import { describe, it, expect, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { comoRol } from './ayuda';

const { default: raiz, valkey, indiceDeBitacora } = await import('../src/index');
const { archivar, borrarArchivado, bitacoraDe, indexarBitacora, MARCA_INDICE, pendientes, verificarConLlave, ArchivoNoConfiable } = await import('../src/archivado');
const app = comoRol(raiz, valkey, 'coordinacion', 'Coord Prueba');

const DIA = 24 * 60 * 60 * 1000, AHORA = Date.now();
const get = async (ruta: string) => (await app.request(ruta)).json() as Promise<any[]>;
const alta = async (id = randomUUID()) => {
  const paciente = { id, folio: 'F' + Math.floor(Math.random() * 1e5), consentimiento: '2026-11-21T10:00:00Z', creadaPor: 'enf-1', creada: '2026-11-21T10:00:00Z', comunidad: 'Tuxpan', nombre: 'Ana', apellidoPaterno: 'Prueba', apellidoMaterno: 'Paz', edad: 50 };
  const r = await app.request('/api/sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dispositivo: 'tel-1', eventos: [{ llave: randomUUID(), tipo: 'alta', paciente }] }) });
  expect(r.status).toBe(200);
  return id;
};
/** Un renglón como lo dejaba una versión anterior: directo al stream, sin índice. */
const viejo = (id: string, campos: Record<string, string>) => valkey.xadd('eventos', id, ...Object.entries(campos).flat());
const todos = async () => (await valkey.xrange('eventos', '-', '+')) as [string, string[]][];
const sinIndice = async <T>(hacer: () => Promise<T>) => { indiceDeBitacora.alDia = false; try { return await hacer(); } finally { indiceDeBitacora.alDia = true; } };

// Hace de age: la misma cabecera, el contenido tal cual y relleno. Lo que se prueba aquí es el orden, no el cifrado.
const FALSO = [process.execPath, '-e', "process.stdout.write('age-encryption.org/v1\\n'); process.stdin.on('data', (d) => process.stdout.write(d)); process.stdin.on('end', () => process.stdout.write('#'.repeat(4096)));"];
const contenido = (ruta: string) => readFileSync(ruta, 'utf8').slice('age-encryption.org/v1\n'.length).replace(/#+$/, '').trim().split('\n').map((l) => JSON.parse(l) as { id: string; campos: string[] });
let carpeta: string;
const opciones = (mas = {}) => ({ carpeta, cifrador: FALSO, ahora: () => AHORA, porBloque: 10, ...mas });
/** 35 renglones de hace 100 días, 5 de hace 10 y uno de hoy, de dos pacientes. */
async function sembrar() {
  const a = randomUUID(), b = randomUUID();
  for (let i = 0; i < 35; i++) await viejo(`${AHORA - 100 * DIA + i}-0`, { tipo: 'visita', pacienteId: i % 2 ? a : b, autor: 'enf-1' });
  for (let i = 0; i < 5; i++) await viejo(`${AHORA - 10 * DIA + i}-0`, { tipo: 'estudio', pacienteId: a, autor: 'med-1' });
  await alta(a);
  await indexarBitacora(valkey);
  return { a, b };
}

describe('bitácora: índice y archivado', () => {
beforeEach(async () => {
  await valkey.flushdb();
  carpeta = mkdtempSync(join(tmpdir(), 'archivo-bitacora-'));
});

describe('índice de la bitácora por paciente', () => {
  it('lo que escribe la API entra al índice, y la ruta contesta lo mismo que recorriendo todo', async () => {
    const a = await alta(), b = await alta();
    await app.request('/api/duplicados/resolver', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ a, b, decision: 'separar' }) });
    expect(await valkey.zcard(bitacoraDe(a))).toBeGreaterThanOrEqual(1);
    for (const id of [a, b]) {
      const porIndice = await get(`/api/bitacora?pacienteId=${id}`);
      expect(porIndice.length).toBeGreaterThan(0);
      expect(porIndice).toEqual(await sinIndice(() => get(`/api/bitacora?pacienteId=${id}`)));
      expect(porIndice.map((x) => x.id)).toEqual((await valkey.zrevrange(bitacoraDe(id), 0, -1)));
    }
    expect((await get(`/api/bitacora?pacienteId=${b}`)).some((x) => x.otraPacienteId === b || x.pacienteId === b)).toBe(true);
  });

  it('la migración indexa lo que ya había, con los nombres de antes, y repetirla no duplica', async () => {
    const a = randomUUID(), b = randomUUID();
    await viejo('1000-0', { tipo: 'alta', pacienteId: a, autor: 'enf-1' });
    await viejo('2000-0', { tipo: 'duplicado-separar', a, b, autor: 'coord-1' }); // antes del Reto 1
    await viejo('3000-0', { tipo: 'cuenta-bloqueada', cuenta: 'alguien' });
    const antes = await sinIndice(() => get(`/api/bitacora?pacienteId=${a}`));
    expect(await get(`/api/bitacora?pacienteId=${a}`)).toEqual([]); // todavía sin índice

    expect(await indexarBitacora(valkey, 2)).toBe(3);
    expect(await get(`/api/bitacora?pacienteId=${a}`)).toEqual(antes);
    expect((await get(`/api/bitacora?pacienteId=${b}`)).map((x) => x.id)).toEqual(['2000-0']);
    expect(await valkey.get(MARCA_INDICE)).toBe('3000-0');

    expect(await indexarBitacora(valkey)).toBe(0);
    expect(await valkey.zcard(bitacoraDe(a))).toBe(2);
    // Se regresó a la versión anterior un rato: lo que escribió sin índice se recoge al volver.
    await viejo('4000-0', { tipo: 'visita', pacienteId: a, autor: 'enf-2' });
    expect(await indexarBitacora(valkey)).toBe(1);
    expect((await get(`/api/bitacora?pacienteId=${a}`)).map((x) => x.id)).toEqual(['4000-0', '2000-0', '1000-0']);
    // Y si se borra la marca, se repite completa sin duplicar.
    await valkey.del(MARCA_INDICE);
    expect(await indexarBitacora(valkey)).toBe(4);
    expect(await valkey.zcard(bitacoraDe(a))).toBe(3);
  });

  it('respeta el orden dentro del mismo milisegundo y el límite', async () => {
    const a = randomUUID();
    for (let i = 0; i < 12; i++) await viejo(`5000-${i}`, { tipo: 'visita', pacienteId: a, autor: `enf-${i}` });
    await viejo('6000-0', { tipo: 'visita', pacienteId: a, autor: 'enf-x' });
    await indexarBitacora(valkey);
    expect((await get(`/api/bitacora?pacienteId=${a}&limite=4`)).map((x) => x.id)).toEqual(['6000-0', '5000-11', '5000-10', '5000-9']);
    expect(await get(`/api/bitacora?pacienteId=${a}&limite=4`)).toEqual(await sinIndice(() => get(`/api/bitacora?pacienteId=${a}&limite=4`)));
  });
});

describe('archivado de la bitácora', () => {
  it('archiva lo viejo, no borra hasta que se pide, y al borrar quedan el resto y su índice', async () => {
    const { a, b } = await sembrar(), antes = await todos();
    const m = (await archivar(valkey, 30, opciones()))!;
    expect(m).toMatchObject({ renglones: 35, bloques: expect.any(Array) });
    expect(m.bloques).toHaveLength(4);
    expect(await todos()).toEqual(antes); // archivar no borra
    expect(readdirSync(carpeta).sort()).toEqual([m.archivo, `${m.archivo}.json`, `${m.archivo}.sha256`]);
    expect(contenido(join(carpeta, m.archivo)).map((x) => [x.id, x.campos])).toEqual(antes.slice(0, 35));

    expect(await borrarArchivado(valkey, opciones())).toEqual({ borrados: 35, archivos: 1 });
    expect(await todos()).toEqual(antes.slice(35));
    expect(await valkey.exists(bitacoraDe(b))).toBe(0);
    expect((await get(`/api/bitacora?pacienteId=${a}`)).map((x) => x.id)).toEqual(antes.slice(35).map(([id]) => id).reverse());
    expect(await pendientes(carpeta)).toEqual([]);
    expect(await borrarArchivado(valkey, opciones())).toEqual({ borrados: 0, archivos: 0 }); // repetir no hace nada
    expect(await archivar(valkey, 30, opciones({ ahora: () => AHORA + 1000 }))).toBeNull(); // ya no hay nada tan viejo
    expect(readdirSync(carpeta)).toHaveLength(3);
  });

  it('si el cifrado falla o deja el archivo cortado, no queda manifiesto y no se borra nada', async () => {
    await sembrar(); const antes = await todos();
    await expect(archivar(valkey, 30, opciones({ cifrador: [process.execPath, '-e', 'process.stdin.resume(); process.stdin.on("end", () => process.exit(3))'] }))).rejects.toThrow(/cifrado falló/);
    await expect(archivar(valkey, 30, opciones({ cifrador: [process.execPath, '-e', "process.stdin.resume(); process.stdout.write('age-encryption.org/v1\\n')"] }))).rejects.toThrow(/incompleto/);
    await expect(archivar(valkey, 30, opciones({ cifrador: ['/no/existe/age'] }))).rejects.toThrow();
    await expect(archivar(valkey, 30, opciones({ cifrador: [process.execPath, '-e', 'process.stdin.pipe(process.stdout)'] }))).rejects.toThrow(/no es un archivo de age|incompleto/);
    expect(readdirSync(carpeta)).toEqual([]);
    expect(await borrarArchivado(valkey, opciones())).toEqual({ borrados: 0, archivos: 0 });
    expect(await todos()).toEqual(antes);
  });

  it('una caída a medio borrar no pierde nada: lo que falta sigue en Valkey y al repetir termina', async () => {
    const { a } = await sembrar(), antes = await todos();
    const m = (await archivar(valkey, 30, opciones()))!;
    await expect(borrarArchivado(valkey, opciones({ antesDeBloque: (i: number) => { if (i === 2) throw new Error('se fue la luz'); } }))).rejects.toThrow('se fue la luz');
    const aMedias = await todos();
    expect(aMedias).toEqual(antes.slice(20)); // dos bloques de 10 borrados, completos
    const archivados = contenido(join(carpeta, m.archivo)).map((x) => x.id);
    for (const [id] of antes) expect(archivados.includes(id) || aMedias.some(([x]) => x === id)).toBe(true);
    expect(await pendientes(carpeta)).toHaveLength(1);
    // Mientras está pendiente no se empieza otro archivo.
    await expect(archivar(valkey, 30, opciones({ ahora: () => AHORA + 1000 }))).rejects.toThrow(/sin terminar/);
    // El índice no apunta a renglones que ya no están.
    expect((await get(`/api/bitacora?pacienteId=${a}&limite=500`)).map((x) => x.id)).toEqual(aMedias.filter(([, c]) => c.includes(a)).map(([id]) => id).reverse());

    expect(await borrarArchivado(valkey, opciones())).toEqual({ borrados: 15, archivos: 1 });
    expect(await todos()).toEqual(antes.slice(35));
    expect(JSON.parse(readFileSync(join(carpeta, `${m.archivo}.json`), 'utf8')).borrado).toBeTruthy();
  });

  it('una caída entre el archivo y el manifiesto deja todo en Valkey', async () => {
    await sembrar(); const antes = await todos();
    const m = (await archivar(valkey, 30, opciones()))!;
    rmSync(join(carpeta, `${m.archivo}.json`)); // el archivo quedó, el manifiesto no
    expect(await borrarArchivado(valkey, opciones())).toEqual({ borrados: 0, archivos: 0 });
    expect(await todos()).toEqual(antes);
    // La siguiente corrida hace otro archivo completo; el huérfano se queda donde está.
    const otro = (await archivar(valkey, 30, opciones({ ahora: () => AHORA + 1000 })))!;
    expect(otro.renglones).toBe(35);
    expect(readdirSync(carpeta)).toContain(m.archivo);
  });

  it('no borra si el archivo ya no es el que se escribió, falta, o la bitácora no coincide con él', async () => {
    await sembrar(); const antes = await todos();
    const m = (await archivar(valkey, 30, opciones()))!, ruta = join(carpeta, m.archivo), bueno = readFileSync(ruta);
    appendFileSync(ruta, 'x');
    await expect(borrarArchivado(valkey, opciones())).rejects.toThrow(ArchivoNoConfiable);
    writeFileSync(ruta, bueno.subarray(0, 100));
    await expect(borrarArchivado(valkey, opciones())).rejects.toThrow(/incompleto/);
    rmSync(ruta);
    await expect(borrarArchivado(valkey, opciones())).rejects.toThrow(/falta/);
    expect(await todos()).toEqual(antes);

    writeFileSync(ruta, bueno);
    await valkey.xdel('eventos', antes[12]![0]); // alguien tocó la bitácora después de archivar
    await expect(borrarArchivado(valkey, opciones())).rejects.toThrow(/no es la que está/);
    expect(await todos()).toEqual([...antes.slice(10, 12), ...antes.slice(13)]); // el primer bloque sí coincidía
  });

  it('no archiva sin el índice al día ni con días inválidos', async () => {
    await viejo(`${AHORA - 100 * DIA}-0`, { tipo: 'visita', pacienteId: 'p', autor: 'enf-1' });
    await expect(archivar(valkey, 30, opciones())).rejects.toThrow(/índice/);
    await indexarBitacora(valkey);
    for (const dias of [0, -1, 1.5, NaN]) await expect(archivar(valkey, dias, opciones())).rejects.toThrow(/días/);
    expect(await valkey.xlen('eventos')).toBe(1);
  });

  it('el comando no hace nada si no se configuró, y sin llave pública no archiva', async () => {
    await sembrar(); const antes = await todos();
    const correr = (env: Record<string, string>) => {
      try { return { codigo: 0, salida: execFileSync('pnpm', ['-s', 'bitacora', 'archivar'], { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, BITACORA_ARCHIVAR_DIAS: '', RESPALDO_LLAVE_PUBLICA: '', BITACORA_ARCHIVO_DIR: carpeta, ...env } }) }; }
      catch (e: any) { return { codigo: e.status as number, salida: String(e.stderr) }; }
    };
    expect(correr({})).toMatchObject({ codigo: 0, salida: expect.stringMatching(/No se hizo nada/) });
    expect(correr({ BITACORA_ARCHIVAR_DIAS: '30' })).toMatchObject({ codigo: 1, salida: expect.stringMatching(/RESPALDO_LLAVE_PUBLICA/) });
    expect(correr({ BITACORA_ARCHIVAR_DIAS: 'pronto', RESPALDO_LLAVE_PUBLICA: 'age1abc' })).toMatchObject({ codigo: 1 });
    expect(readdirSync(carpeta)).toEqual([]);
    expect(await todos()).toEqual(antes);
  }, 30_000);

  const hayAge = (() => { try { execFileSync('age', ['--version']); execFileSync('age-keygen', ['--version']); return true; } catch { return false; } })();
  it.skipIf(!hayAge)('con age de verdad: el archivo solo se abre con la llave privada y trae cada renglón', async () => {
    await sembrar(); const antes = await todos();
    const privada = join(carpeta, 'llave.txt');
    execFileSync('age-keygen', ['-o', privada], { stdio: 'ignore' });
    const publica = /public key: (age1\S+)/.exec(readFileSync(privada, 'utf8'))![1]!;
    carpeta = join(carpeta, 'archivo');
    const m = (await archivar(valkey, 30, opciones({ cifrador: ['age', '-r', publica] })))!;
    expect(readFileSync(join(carpeta, m.archivo)).includes('visita')).toBe(false);
    expect(await verificarConLlave(carpeta, m, ['age', '-d', '-i', privada])).toBe(35);
    const claro = execFileSync('age', ['-d', '-i', privada, join(carpeta, m.archivo)], { encoding: 'utf8' }).trim().split('\n').map((l) => JSON.parse(l));
    expect(claro.map((x: any) => [x.id, x.campos])).toEqual(antes.slice(0, 35));
    await expect(verificarConLlave(carpeta, { ...m, sha256Claro: '0'.repeat(64) }, ['age', '-d', '-i', privada])).rejects.toThrow(/no es el del manifiesto/);
    expect(await borrarArchivado(valkey, opciones())).toEqual({ borrados: 35, archivos: 1 });
    expect(await todos()).toEqual(antes.slice(35));
  });
});
});
