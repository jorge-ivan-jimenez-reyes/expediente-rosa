// El índice de la bitácora por paciente y su archivado cifrado.
// No hay una base de Valkey libre para otro archivo de pruebas (config.test.ts): estas corren al final de
// reto1.test.ts, en su base, y la vacían antes de cada una.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, utimesSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { comoRol } from './ayuda';

const { default: raiz, valkey, indiceDeBitacora } = await import('../src/index');
const { apartar, archivar, borrarArchivado, bitacoraDe, indexarBitacora, MARCA_INDICE, pendientes, verificarConLlave, ArchivoNoConfiable, CANDADO, CorteDudoso, Ocupado } = await import('../src/archivado');
const app = comoRol(raiz, valkey, 'coordinacion', 'Coord Prueba');

const { ESTADO, RelojDudoso, horaDeValkey, historiaArchivada } = await import('../src/archivado');
const { preparar, indices } = await import('../src/index');
// La hora de Valkey, no la de este proceso: el CI corre la suite con el reloj de la API en otras fechas.
const DIA = 24 * 60 * 60 * 1000, AHORA = await horaDeValkey(valkey);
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

  // --- Dos corridas a la vez ---------------------------------------------------
  /** Lo que hace `pnpm bitacora archivar`, en su orden. */
  const corrida = async (mas = {}) => {
    await borrarArchivado(valkey, opciones(mas));
    if ((await pendientes(carpeta)).length) throw new Error('hay pendientes');
    const m = await archivar(valkey, 30, opciones(mas));
    return { m, ...(await borrarArchivado(valkey, opciones(mas))) };
  };
  /** Con age de verdad si está instalado; si no, con el que hace de age. Abre cada archivo que tiene manifiesto. */
  const conCifrado = () => {
    if (!hayAge) return { cifrador: FALSO, abrir: (ruta: string) => contenido(ruta) };
    const privada = join(mkdtempSync(join(tmpdir(), 'llave-bitacora-')), 'llave.txt');
    execFileSync('age-keygen', ['-o', privada], { stdio: 'ignore' });
    const publica = /public key: (age1\S+)/.exec(readFileSync(privada, 'utf8'))![1]!;
    // Si el archivo no abre, age sale con error y la prueba revienta aquí.
    const abrir = (ruta: string) => execFileSync('age', ['-d', '-i', privada, ruta], { encoding: 'utf8', maxBuffer: 1 << 28 }).trim().split('\n').map((l) => JSON.parse(l) as { id: string; campos: string[] });
    return { cifrador: ['age', '-r', publica], abrir };
  };
  /** Cada archivo con manifiesto abre, trae lo que su manifiesto dice, y entre Valkey y los archivos no falta ni un renglón. */
  const nadaSePerdio = async (antes: [string, string[]][], abrir: (ruta: string) => { id: string; campos: string[] }[]) => {
    const archivados = new Map<string, string[]>();
    const manifiestos = readdirSync(carpeta).filter((x) => x.endsWith('.jsonl.age.json'));
    for (const n of manifiestos) {
      const m = JSON.parse(readFileSync(join(carpeta, n), 'utf8'));
      const filas = abrir(join(carpeta, m.archivo));
      expect(filas).toHaveLength(m.renglones);
      for (const f of filas) archivados.set(f.id, f.campos);
    }
    const quedan = new Map(await todos());
    for (const [id, campos] of antes) expect(quedan.get(id) ?? archivados.get(id), `el renglón ${id} no está ni en Valkey ni en un archivo`).toEqual(campos);
    expect(readdirSync(carpeta).filter((x) => x.endsWith('.parcial'))).toEqual([]);
    return { manifiestos: manifiestos.length, archivados, quedan };
  };

  it('dos corridas en el mismo segundo: una se niega o espera, no se pierde ningún renglón y el archivo abre', async () => {
    await sembrar(); const antes = await todos(), { cifrador, abrir } = conCifrado();
    for (let vuelta = 0; vuelta < 3; vuelta++) {
      if (vuelta) { // otra vez desde cero, con los mismos renglones
        await valkey.flushdb();
        for (const [id, campos] of antes) await valkey.xadd('eventos', id, ...campos);
        await indexarBitacora(valkey);
        carpeta = mkdtempSync(join(tmpdir(), 'archivo-bitacora-'));
      }
      const r = await Promise.allSettled([corrida({ cifrador }), corrida({ cifrador })]);
      const fallas = r.flatMap((x) => (x.status === 'rejected' ? [x.reason as Error] : []));
      expect(fallas.length).toBeLessThan(2);
      for (const e of fallas) expect(e instanceof Ocupado || /pendientes|sin terminar/.test(e.message), e.message).toBe(true);
      // La que quedó a medias no dejó nada que estorbe: la siguiente termina.
      await corrida({ cifrador });
      const { manifiestos, archivados, quedan } = await nadaSePerdio(antes, abrir);
      expect(manifiestos).toBe(1); // con el candado, un solo archivo
      expect([...archivados.keys()]).toEqual(antes.slice(0, 35).map(([id]) => id));
      expect([...quedan.keys()]).toEqual(antes.slice(35).map(([id]) => id));
      expect(await valkey.exists(CANDADO)).toBe(0);
    }
  }, 60_000);

  it('aunque el candado no sirviera, dos corridas a la vez no pierden nada: cada una su archivo, y los dos abren', async () => {
    await sembrar(); const antes = await todos(), { cifrador, abrir } = conCifrado();
    // Cada corrida con su propio candado: ninguna detiene a la otra. Mismo segundo, misma carpeta.
    const solas = [1, 2].map(async (n) => { const mas = { cifrador, candado: `candado:prueba-${n}` }; const m = await archivar(valkey, 30, opciones(mas)); return { m, mas }; });
    const [uno, dos] = await Promise.all(solas);
    expect(uno!.m!.archivo).not.toBe(dos!.m!.archivo);
    for (const { m } of [uno!, dos!]) expect(abrir(join(carpeta, m!.archivo)).map((x) => [x.id, x.campos])).toEqual(antes.slice(0, 35));
    expect(await todos()).toEqual(antes);
    const borradas = await Promise.all([uno!, dos!].map(({ mas }) => borrarArchivado(valkey, opciones(mas))));
    expect(borradas.reduce((t, x) => t + x.borrados, 0)).toBe(35); // ningún renglón se borró dos veces ni de más
    const { manifiestos, quedan } = await nadaSePerdio(antes, abrir);
    expect(manifiestos).toBe(2);
    expect([...quedan.keys()]).toEqual(antes.slice(35).map(([id]) => id));
  }, 60_000);

  it('el candado: con otra corrida adentro no se hace nada, solo lo suelta su dueña, y si se pierde a medio borrar se detiene', async () => {
    await sembrar(); const antes = await todos();
    await valkey.set(CANDADO, 'de-otra-corrida', 'PX', 60_000);
    await expect(archivar(valkey, 30, opciones())).rejects.toThrow(Ocupado);
    await expect(borrarArchivado(valkey, opciones())).rejects.toThrow(Ocupado);
    expect(await valkey.get(CANDADO)).toBe('de-otra-corrida'); // la que se negó no lo soltó
    expect(readdirSync(carpeta)).toEqual([]);
    await valkey.del(CANDADO);

    const m = (await archivar(valkey, 30, opciones()))!;
    expect(await valkey.exists(CANDADO)).toBe(0); // al terminar lo suelta
    // A medio borrar el candado pasa a otra: esta se detiene sin borrar ese bloque y sin soltar el ajeno.
    await expect(borrarArchivado(valkey, opciones({ antesDeBloque: async (i: number) => { if (i === 1) await valkey.set(CANDADO, 'de-otra-corrida'); } }))).rejects.toThrow(/perdió su candado/);
    expect(await todos()).toEqual(antes.slice(10));
    expect(await valkey.get(CANDADO)).toBe('de-otra-corrida');
    await valkey.del(CANDADO);
    // Un candado de una corrida que murió vence solo.
    await valkey.set(CANDADO, 'murió', 'PX', 50);
    await new Promise((s) => setTimeout(s, 80));
    expect(await borrarArchivado(valkey, opciones())).toEqual({ borrados: 25, archivos: 1 });
    expect(JSON.parse(readFileSync(join(carpeta, `${m.archivo}.json`), 'utf8')).borrado).toBeTruthy();
  });

  it('con el reloj adelantado diez años se niega: no archiva ni borra la bitácora entera sin que alguien lo pida', async () => {
    await sembrar(); const antes = await todos();
    // El reloj del proceso adelantado y el de Valkey bien: no cuadran, se niega.
    const enDiezAnios = { ahora: () => AHORA + 3650 * DIA };
    await expect(archivar(valkey, 30, opciones(enDiezAnios))).rejects.toThrow(CorteDudoso);
    await expect(archivar(valkey, 30, opciones(enDiezAnios))).rejects.toThrow(/reloj/);
    await expect(archivar(valkey, 30, opciones({ ahora: () => AHORA - 2 * DIA }))).rejects.toThrow(RelojDudoso); // atrasado, igual
    expect(readdirSync(carpeta)).toEqual([]);
    expect(await borrarArchivado(valkey, opciones())).toEqual({ borrados: 0, archivos: 0 });
    expect(await todos()).toEqual(antes);
    expect(await valkey.exists(CANDADO)).toBe(0);
    // Si alguien revisó la fecha y lo pide, el corte sale del reloj de Valkey: se van los 35 de hace 100 días, no todo.
    const m = (await archivar(valkey, 30, opciones({ ...enDiezAnios, relojRevisado: true })))!;
    expect(m.renglones).toBe(35);
    expect(await todos()).toEqual(antes); // y aun así, archivar no borra
  });

  it('con los dos relojes adelantados nunca se va la bitácora entera: los días se cuentan desde el último renglón', async () => {
    await sembrar(); const antes = await todos(), avisos: string[] = [];
    const adelantados = { ahora: () => AHORA + 3650 * DIA, ahoraValkey: () => AHORA + 3650 * DIA, aviso: (t: string) => avisos.push(t) };
    const m = (await archivar(valkey, 30, opciones(adelantados)))!;
    expect(m.renglones).toBe(35); // lo de hace 10 días y lo de hoy se quedan
    expect(avisos.join()).toMatch(/no se archiva entera/);
    expect(await borrarArchivado(valkey, opciones())).toEqual({ borrados: 35, archivos: 1 });
    expect(await todos()).toEqual(antes.slice(35));
    // Entera, solo si una persona lo pide.
    await valkey.hdel(ESTADO, 'corrida');
    const todo = (await archivar(valkey, 30, opciones({ ...adelantados, bitacoraEntera: true })))!;
    expect(todo.renglones).toBe(antes.length - 35);
  });

  it('un servidor tranquilo no es un error: si nadie escribió en mucho tiempo, no hay nada que archivar y lo dice', async () => {
    const a = randomUUID(), avisos: string[] = [];
    for (let i = 0; i < 6; i++) await viejo(`${AHORA - 100 * DIA + i * DIA}-0`, { tipo: 'visita', pacienteId: a, autor: 'enf-1' });
    await indexarBitacora(valkey);
    const antes = await todos();
    // El último renglón es de hace 95 días: con 30 días el corte de reloj se llevaría todo.
    expect(await archivar(valkey, 30, opciones({ aviso: (t: string) => avisos.push(t) }))).toBeNull();
    expect(avisos.join()).toMatch(/Nadie ha escrito/);
    expect(await todos()).toEqual(antes);
    expect(readdirSync(carpeta)).toEqual([]);
  });

  it('si el reloj saltó desde la corrida anterior se niega, aunque el último renglón se haya escrito con ese reloj', async () => {
    const a = randomUUID();
    for (let i = 0; i < 20; i++) await viejo(`${AHORA - 100 * DIA + i}-0`, { tipo: 'visita', pacienteId: a, autor: 'enf-1' });
    for (let i = 0; i < 5; i++) await viejo(`${AHORA - 5 * DIA + i}-0`, { tipo: 'visita', pacienteId: a, autor: 'enf-1' });
    await indexarBitacora(valkey);
    expect((await archivar(valkey, 90, opciones()))!.renglones).toBe(20); // la corrida de hoy, con el reloj bien
    expect(await borrarArchivado(valkey, opciones())).toEqual({ borrados: 20, archivos: 1 });
    // El reloj de la máquina salta 100 días (el del proceso y el de Valkey) y se escribe un renglón con él.
    const salto = { ahora: () => AHORA + 100 * DIA, ahoraValkey: () => AHORA + 100 * DIA };
    await viejo(`${AHORA + 100 * DIA}-0`, { tipo: 'visita', pacienteId: a, autor: 'enf-1' });
    await indexarBitacora(valkey);
    const antes = await todos();
    await expect(archivar(valkey, 90, opciones(salto))).rejects.toThrow(RelojDudoso);
    await expect(archivar(valkey, 90, opciones(salto))).rejects.toThrow(/corrida anterior/); // negarse no mueve la marca
    expect(await todos()).toEqual(antes);
    expect(readdirSync(carpeta).filter((x) => x.endsWith('.json'))).toHaveLength(1);
    // Medio día después de la corrida anterior, normal.
    expect(await archivar(valkey, 90, opciones({ ahora: () => AHORA + DIA / 2, ahoraValkey: () => AHORA + DIA / 2 }))).toBeNull();
  });

  it('borrar con lista solo borra lo de esos archivos: lo que archivó otra corrida entre tanto no se toca', async () => {
    await sembrar(); const antes = await todos();
    // La corrida A preguntó qué había pendiente (nada) antes de que B archivara.
    const deA = (await pendientes(carpeta)).map((m) => m.archivo);
    const deB = (await archivar(valkey, 30, opciones()))!;
    expect(await borrarArchivado(valkey, opciones({ solo: deA }))).toEqual({ borrados: 0, archivos: 0 });
    expect(await todos()).toEqual(antes);
    expect(await pendientes(carpeta)).toHaveLength(1);
    expect(await borrarArchivado(valkey, opciones({ solo: [deB.archivo] }))).toEqual({ borrados: 35, archivos: 1 });
  });

  it('la ruta avisa cuando hay historia archivada, sin cambiar la lista que contesta', async () => {
    const { a } = await sembrar();
    const sin = await app.request(`/api/bitacora?pacienteId=${a}`);
    expect(sin.headers.get('x-bitacora-archivada-hasta')).toBeNull();
    expect(await historiaArchivada(valkey)).toBeNull();
    const m = (await archivar(valkey, 30, opciones()))!;
    expect((await app.request('/api/bitacora')).headers.get('x-bitacora-archivada-hasta')).toBeNull(); // archivado pero todavía en Valkey
    await borrarArchivado(valkey, opciones());
    for (const ruta of [`/api/bitacora?pacienteId=${a}`, '/api/bitacora']) {
      const r = await app.request(ruta);
      expect(r.headers.get('x-bitacora-archivada-hasta')).toBe(m.antesDe);
      expect(r.headers.get('x-bitacora-archivados')).toBe('35');
      expect(Array.isArray(await r.json())).toBe(true);
    }
  });

  it('un parcial huérfano de una corrida que murió se limpia en la siguiente; uno reciente no se toca', async () => {
    await sembrar();
    const nombres = { huerfano: '.bitacora-20260101T000000Z-deadbeef.jsonl.age.parcial', deManifiesto: 'bitacora-20260101T000000Z-deadbeef.jsonl.age.json.0a0a0a0a.parcial', reciente: '.bitacora-20260102T000000Z-cafecafe.jsonl.age.parcial', ajeno: 'notas.parcial' };
    for (const f of Object.values(nombres)) writeFileSync(join(carpeta, f), 'a medias');
    // El reloj de este proceso puede estar fijado en otra fecha: la hora real es la de Valkey.
    const real = new Date((await horaDeValkey(valkey)) - 10 * 60_000);
    for (const f of [nombres.huerfano, nombres.deManifiesto, nombres.ajeno]) utimesSync(join(carpeta, f), real, real);
    const m = (await archivar(valkey, 30, opciones()))!;
    expect(readdirSync(carpeta).sort()).toEqual([nombres.reciente, nombres.ajeno, m.archivo, `${m.archivo}.json`, `${m.archivo}.sha256`].sort());
  });

  it('si el índice de la bitácora no se puede armar al arrancar, lo demás se prepara y la ruta contesta recorriendo', async () => {
    const a = await alta();
    const esperado = await get(`/api/bitacora?pacienteId=${a}`);
    const errores = vi.spyOn(console, 'error').mockImplementation(() => {});
    await valkey.del(MARCA_INDICE); await valkey.rpush(MARCA_INDICE, 'no es un cursor'); // indexar revienta con WRONGTYPE
    await valkey.del(bitacoraDe(a)); // y el índice está incompleto
    indices.listos = false;
    try {
      await preparar();
      expect(indices.listos).toBe(true); // los índices de seguimiento sí quedaron
      expect(indiceDeBitacora.alDia).toBe(false);
      expect(errores.mock.calls.flat().join(' ')).toMatch(/índice de la bitácora/);
      expect(await get(`/api/bitacora?pacienteId=${a}`)).toEqual(esperado); // por el camino sin índice
      // Al arreglarse, la siguiente preparación lo pone al día.
      await valkey.del(MARCA_INDICE);
      await preparar();
      expect(indiceDeBitacora.alDia).toBe(true);
      expect(await get(`/api/bitacora?pacienteId=${a}`)).toEqual(esperado);
    } finally { errores.mockRestore(); indiceDeBitacora.alDia = true; }
  }, 30_000);

  it('dos corridas del script intercaladas: nada se borra de Valkey sin haberse subido, y con el candado la segunda ni empieza', async () => {
    await sembrar(); const antes = await todos();
    const s3 = mkdtempSync(join(tmpdir(), 's3-falso-')), age = join(s3, '..', `age-falso-${randomUUID()}`);
    writeFileSync(age, "#!/bin/sh\nprintf 'age-encryption.org/v1\\n'; cat; head -c 4096 /dev/zero | tr '\\0' '#'\n", { mode: 0o755 });
    // Lo mismo que hacen scripts/archivar-bitacora.sh y rosa.sh archivar, con un S3 de mentira. ENTRE corre una sola
    // vez, justo después de que esta corrida preguntó qué había pendiente.
    const guion = `set -euo pipefail
falla() { echo "falla: $*" >&2; exit 1; }
aws() { if [[ "$2" == cp ]]; then cp "$4" "$S3_FALSO/"; else [[ -f "$S3_FALSO/$(basename "$3")" ]]; fi; }
bitacora() {
  pnpm -s bitacora "$@"
  if [[ "$1" == pendientes && -n "\${ENTRE:-}" && ! -e "$S3_FALSO.ya" ]]; then touch "$S3_FALSO.ya"; (ENTRE_AHORA=$ENTRE; unset ENTRE; eval "$ENTRE_AHORA") >&2 || true; fi
}
BITACORA_EN_DISCO=$BITACORA_ARCHIVO_DIR; BITACORA_S3=s3://ejemplo/bitacora
source ../scripts/bitacora-corrida.sh
bitacora_corrida`;
    const archivoGuion = join(s3, '..', `guion-${randomUUID()}.sh`); writeFileSync(archivoGuion, guion);
    const correr = (entre = '') => {
      rmSync(`${s3}.ya`, { force: true });
      const env = { ...process.env, VALKEY_URL: process.env.VALKEY_URL!, BITACORA_ARCHIVAR_DIAS: '30', RESPALDO_LLAVE_PUBLICA: 'age1abc', BITACORA_ARCHIVO_DIR: carpeta, AGE: age, S3_FALSO: s3, ENTRE: entre, GUION: archivoGuion };
      try { return { codigo: 0, salida: execFileSync('bash', ['-c', 'bash "$GUION" 2>&1'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env }) }; }
      catch (e: any) { return { codigo: e.status as number, salida: String(e.stdout) + String(e.stderr) }; }
    };
    /** Todo lo que ya no está en Valkey tiene que estar en un archivo subido. */
    const nadaSinSubir = async () => {
      const quedan = new Set((await todos()).map(([id]) => id)), subidos = new Set(readdirSync(s3).filter((x) => x.endsWith('.jsonl.age')).flatMap((x) => contenido(join(s3, x)).map((r) => r.id)));
      for (const [id] of antes) expect(quedan.has(id) || subidos.has(id), `${id} se borró sin subir`).toBe(true);
    };
    try {
      // El intercalado exacto: A pregunta (nada pendiente), B archiva sin borrar, A sigue. A no borra lo de B.
      const a = correr('pnpm -s bitacora archivar --sin-borrar');
      expect(a.codigo).not.toBe(0);
      expect(await todos()).toEqual(antes);
      expect(readdirSync(s3)).toEqual([]);
      expect(await pendientes(carpeta)).toHaveLength(1);
      await nadaSinSubir();
      expect(existsSync(join(carpeta, '.candado-corrida'))).toBe(false); // aunque terminó en error, soltó el candado
      // Con el candado, una segunda corrida del script entero mientras corre la primera no hace nada.
      const c = correr('bash "$GUION"');
      expect(c.salida).toMatch(/Hay otra corrida/);
      expect(c.codigo, c.salida).toBe(0); // la primera sí termina: sube lo que quedó pendiente y solo entonces lo borra
      expect(readdirSync(s3).filter((x) => x.endsWith('.jsonl.age'))).toHaveLength(1);
      expect(readdirSync(s3)).toHaveLength(3);
      expect(await todos()).toEqual(antes.slice(35));
      await nadaSinSubir();
      // Un candado de una corrida que murió no atora a las siguientes; y sin nada que archivar, sale bien.
      mkdirSync(join(carpeta, '.candado-corrida')); writeFileSync(join(carpeta, '.candado-corrida', 'pid'), '999999\n');
      const d = correr();
      expect(d, d.salida).toMatchObject({ codigo: 0, salida: expect.stringMatching(/No había nada que archivar/) });
      expect(existsSync(join(carpeta, '.candado-corrida'))).toBe(false);
      expect(await todos()).toEqual(antes.slice(35));
    } finally { for (const f of [s3, age, archivoGuion, `${s3}.ya`]) rmSync(f, { recursive: true, force: true }); }
  }, 180_000);

  it('un pendiente que ya no coincide se aparta sin borrar nada, y la siguiente corrida archiva lo que seguía en Valkey', async () => {
    await sembrar(); const antes = await todos();
    const m = (await archivar(valkey, 30, opciones()))!;
    await valkey.xdel('eventos', antes[12]![0]); // alguien tocó la bitácora después de archivar
    await expect(borrarArchivado(valkey, opciones())).rejects.toThrow(/pnpm bitacora apartar/);
    const atorado = await todos();
    expect(atorado).toEqual([...antes.slice(10, 12), ...antes.slice(13)]);
    await expect(archivar(valkey, 30, opciones({ ahora: () => AHORA + 1000 }))).rejects.toThrow(/sin terminar/); // atorado

    await expect(apartar(valkey, opciones(), '../otro')).rejects.toThrow(/no es el nombre/);
    await expect(apartar(valkey, opciones(), m.archivo.replace(/-[0-9a-f]+\./, '-0000.'))).rejects.toThrow(/no hay manifiesto/);
    const apartado = await apartar(valkey, opciones(), m.archivo);
    expect(existsSync(apartado) && existsSync(join(carpeta, m.archivo)) && !existsSync(join(carpeta, `${m.archivo}.json`))).toBe(true);
    expect(await todos()).toEqual(atorado); // apartar no borró nada
    expect(await pendientes(carpeta)).toEqual([]);

    const otro = (await archivar(valkey, 30, opciones({ ahora: () => AHORA + 1000 })))!;
    expect(otro.renglones).toBe(24);
    expect(await borrarArchivado(valkey, opciones())).toEqual({ borrados: 24, archivos: 1 });
    expect(await todos()).toEqual(antes.slice(35));
    // Entre el apartado y el nuevo está todo lo que salió de Valkey.
    const enArchivos = new Set([m.archivo, otro.archivo].flatMap((a) => contenido(join(carpeta, a)).map((x) => x.id)));
    for (const [id] of antes.slice(0, 35)) expect(enArchivos.has(id)).toBe(true);
    // Uno ya terminado no se aparta.
    await expect(apartar(valkey, opciones(), otro.archivo)).rejects.toThrow(/no está pendiente/);
  });

  it('lo que queda en disco tiene que ser lo que entregó el cifrador: el manifiesto guarda su peso exacto y su huella', async () => {
    await sembrar(); const antes = await todos();
    const m = (await archivar(valkey, 30, opciones()))!, ruta = join(carpeta, m.archivo), bueno = readFileSync(ruta);
    expect(m.bytes).toBe(bueno.length);
    // Mismo peso, otro contenido: como dos corridas que hubieran escrito en el mismo archivo.
    const mezclado = Buffer.from(bueno); mezclado[mezclado.length - 1]! ^= 1;
    writeFileSync(ruta, mezclado);
    await expect(borrarArchivado(valkey, opciones())).rejects.toThrow(/huella cambió/);
    writeFileSync(ruta, Buffer.concat([bueno, bueno]));
    await expect(borrarArchivado(valkey, opciones())).rejects.toThrow(/no es el que se escribió/);
    expect(await todos()).toEqual(antes);
  });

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
