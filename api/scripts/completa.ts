// La medición completa, de un solo golpe: genera la base, la mide sola y con teléfonos con cada límite de memoria,
// prueba los desastres, mide el peor caso del asistente, escribe un resumen y borra sus contenedores.
//
//   pnpm carga:completa [--pacientes 60000] [--memorias 512,1024] [--telefonos 20] [--segundos 12] [--caidas 20]
//        [--maxmemory 1024] [--memoria-valkey 2048] [--appendfsync always] [--api otra/src/index.ts] [--salida carpeta] [--ya]
//
// Todo pasa en un Valkey que crea este comando, con nombre propio y sin tocar otro. No descarga imágenes. Antes de
// empezar revisa el disco y espera a que la máquina se desocupe (hasta 30 minutos; --ya no espera). Sale con 1 si algo falló.
import { execFileSync, spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, statfsSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Valkey from 'iovalkey';
import { docker, dormir, esperar, opcion, puertoLibre } from './banco';

const AQUI = dirname(fileURLToPath(import.meta.url)), RAIZ = resolve(AQUI, '../..');
const PACIENTES = Number(opcion('pacientes') ?? 60000), MEMORIAS = (opcion('memorias') ?? '512,1024').split(',').map(Number), MAXMEMORY = Number(opcion('maxmemory') ?? 1024), MEMORIA_VALKEY = Number(opcion('memoria-valkey') ?? 2048);
const SALIDA = resolve(opcion('salida') ?? join(tmpdir(), `rosa-carga-${new Date().toISOString().slice(0, 16).replace(/\D/g, '')}`)), NOMBRE = `rosa-carga-${process.pid}`;
const imagenValkey = /image: (valkey\/valkey:\S+)/.exec(readFileSync(join(RAIZ, 'compose.prod.yml'), 'utf8'))![1], imagenNode = /^FROM (node:\S+) AS base/m.exec(readFileSync(join(RAIZ, 'Dockerfile'), 'utf8'))![1];
/** Medido: ver la sección «Capacidad» de docs/despliegue.md. */
const DISCO_GB = 1 + (PACIENTES / 60000) * Number(process.env.DISCO_POR_60000 ?? 3);

const pasos: { nombre: string; salida: number; minutos: number; archivo: string }[] = [];
let actual: ReturnType<typeof spawn> | undefined;
/** Corre un script de esta carpeta. Lo que imprime queda completo en un archivo y se ve aquí. */
async function paso(nombre: string, archivo: string, script: string, args: string[], url: string) {
  console.log(`\n### ${nombre}`);
  const t0 = performance.now(), a = createWriteStream(join(SALIDA, archivo));
  const salida = await new Promise<number>((ok) => {
    const p = actual = spawn(process.execPath, ['--import', 'tsx', join(AQUI, script), ...args], { cwd: resolve(AQUI, '..'), env: { ...process.env, VALKEY_URL: url, NODE_OPTIONS: '', PORT: String(puertoApi) }, stdio: ['ignore', 'pipe', 'pipe'] });
    p.stdout!.on('data', (d) => { a.write(d); process.stdout.write(d); });
    p.stderr!.on('data', (d) => { a.write(d); process.stderr.write(d); });
    p.on('error', () => ok(1)).on('close', (x) => ok(x ?? 1));
  });
  a.end();
  pasos.push({ nombre, salida, minutos: Math.round((performance.now() - t0) / 6000) / 10, archivo });
  return salida === 0;
}
/** Lo que un paso imprimió como JSON, desde la primera llave que abre renglón. */
const json = (archivo: string) => { try { const t = readFileSync(join(SALIDA, archivo), 'utf8'); return JSON.parse(t.slice(t.search(/^\{$/m), t.search(/^\}$/m) + 1)); } catch { return null; } };
const leer = (archivo: string) => { try { return JSON.parse(readFileSync(join(SALIDA, archivo), 'utf8')); } catch { return null; } };

let id = '', creado = false, puertoApi = 0;
function limpiar() {
  actual?.kill('SIGTERM');
  if (!creado) return; // no alcanzó a crear nada
  // Los que ayudan (la API y la copia restaurada) llevan el nombre de este. Un paso que se cortó pudo dejarlos.
  for (const x of docker('ps', '-aq', '--no-trunc', '--filter', `name=^/${NOMBRE}(-api|-restaurada-.*)?$`).split('\n').filter(Boolean)) docker('rm', '-f', '-v', x);
  id = '';
}
for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => { console.error('\nSe interrumpió: borro mis contenedores.'); limpiar(); process.exit(130); });

function resumen(cargaInicial: number[], disco: number) {
  const g = json('1-generar.txt'), d = json('desastres.txt'), out: string[] = [], di = (...x: string[]) => out.push(...x);
  const medidas = [...MEMORIAS.map((m) => leer(`medir-${m}.json`)), ...MEMORIAS.map((m) => leer(`asistente-${m}.json`))].filter(Boolean);
  const mal = pasos.filter((p) => p.salida);
  di(`# Medición de carga, ${new Date().toISOString().slice(0, 16)}Z`, '', mal.length ? `**${mal.length} de ${pasos.length} pasos no salieron bien:** ${mal.map((p) => p.nombre).join('; ')}.` : `Los ${pasos.length} pasos salieron bien.`, '',
    `Commit ${execFileSync('git', ['-C', RAIZ, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim()}${opcion('api') ? `, API de ${opcion('api')}` : ''}. Datos ficticios. ${cpus().length} núcleos; carga al empezar ${cargaInicial.map((x) => x.toFixed(1)).join(' ')}. Valkey con AOF \`${opcion('appendfsync') ?? 'always'}\`, maxmemory ${MAXMEMORY} MB y ${MEMORIA_VALKEY} MB de contenedor.`, '');
  if (Math.max(...medidas.flatMap((m) => m.corridas.map((c: any) => c.espera)), 0) > 1.5 || cargaInicial[0] > 2 * cpus().length) di('**La máquina estaba ocupada:** las latencias no sirven como evidencia. La memoria, las muertes y los desastres sí.', '');
  if (g) di('## La base', '', `${g.pacientes} pacientes, ${g.estudios} estudios, ${g.pares} pares, ${g.conflictos} conflictos, ${g.seguimiento} en seguimiento, ${g.bitacora} renglones de bitácora repartidos en tres años.`, '', '```', ...((() => { try { return readFileSync(join(SALIDA, '2-memoria.txt'), 'utf8').trim().split('\n').slice(-3); } catch { return []; } })()), '```', '', `Disco que ocupó Valkey al final: ${disco} MB.`, '');
  for (const m of medidas) for (const c of m.corridas) {
    di(`## ${c.titulo}, API en ${m.memoriaMB} MB${m.corridas.length === 1 && c.filas.length === 1 ? ', con toda la bitácora fechada hoy' : ''}`, '', `Arrancó en ${m.arranque.listaMs} ms. Carga ${c.carga.join(' ')}, espera ${c.espera}.`, '', '| Ruta | n | p50 ms | p95 ms | CPU API ms | RSS máx MB | Fallas |', '|---|---|---|---|---|---|---|',
      ...c.filas.map((f: any) => `| ${f.ruta} | ${f.n} | ${f.p50 ?? '—'} | ${f.p95 ?? '—'} | ${f.cpuApi ?? '—'} | ${f.rssMB ?? '—'} | ${[f.murio && `murió: ${f.murio}`, Object.keys(f.fallas).length && JSON.stringify(f.fallas)].filter(Boolean).join('; ')} |`), '');
    if (c.telefonos) di(`Teléfonos: ${c.telefonos.aplicados} eventos aplicados, ${c.telefonos.porSegundo} por segundo; ${c.telefonos.rechazados} rechazados, ${c.telefonos.lotesSinRespuesta} lotes sin respuesta; lote de 200, p50 ${c.telefonos.loteP50} ms y p95 ${c.telefonos.loteP95} ms.`, '');
    if (c.aof?.procesosMaxMB) di(`Al reescribir el AOF con los teléfonos encima, Valkey pasó de ${c.aof.rssAntesMB} MB a ${c.aof.procesosMaxMB} MB (${c.aof.conCacheMaxMB} con la caché de disco), en ${c.aof.segundos} s y hasta ${c.aof.discoMaxMB} MB de disco.`, '');
    if (c.lentos?.length) di(`Lo que más detuvo a Valkey: ${c.lentos.slice(0, 3).map((x: any) => `${x.que.trim()} ${x.max} ms`).join(', ')}.`, '');
  }
  di('## Desastres', '');
  if (d) {
    di(`${d.caidas.api} muertes de la API y ${d.caidas.valkey} de Valkey con ${d.pacientes} pacientes: ${d.caidas.eventos} eventos, ${d.caidas.uniones} uniones, ${d.caidas.separaciones} separaciones, ${d.caidas.conflictosAceptados} conflictos aceptados y ${d.caidas.conflictosRechazados} rechazados, ${d.caidas.cortesDeRed} respuestas cortadas. Se comparó el contenido completo de ${d.caidas.fichasComparadas} fichas.`, '',
      `Memoria agotada a mitad de un lote. Protocolo 1: contestó ${d.memoriaLlena.protocolo1.estado}, ${d.memoriaLlena.protocolo1.aplicados} aplicados y ${d.memoriaLlena.protocolo1.rechazados} rechazados. Sin protocolo: contestó ${d.memoriaLlena.sinProtocolo.estado} y ${d.memoriaLlena.sinProtocolo.yaHabianEntrado} de ${d.memoriaLlena.sinProtocolo.de} ya habían entrado.`, '',
      `Respaldo de ${d.respaldo.mb} MB en ${d.respaldo.segundos} s; restaurar y arrancar, ${d.respaldo.restaurarYArrancarS} s. No vuelven: ${d.respaldo.noVuelven.altasConfirmadasHaceMasDe7Dias} altas confirmadas hace más de 7 días y ${d.respaldo.noVuelven.unionDecididaDespuesDelRespaldo ? 'la unión decidida' : 'ninguna unión decidida'} después del respaldo.`, '',
      d.problemas.length ? `**${d.problemas.length} problemas:**\n\n${d.problemas.slice(0, 30).map((x: string) => `- ${x}`).join('\n')}` : 'Ningún problema.', '');
  } else di('No terminó: ver `desastres.txt`.', '');
  const otros = [...new Set(medidas.flatMap((m) => m.problemas.map((x: string) => `${m.memoriaMB} MB · ${x}`)))];
  if (otros.length) di('## Problemas al medir', '', ...otros.slice(0, 30).map((x) => `- ${x}`), '');
  di('## Pasos', '', '| Paso | Minutos | Salida | Archivo |', '|---|---|---|---|', ...pasos.map((p) => `| ${p.nombre} | ${p.minutos} | ${p.salida} | ${p.archivo} |`), '');
  writeFileSync(join(SALIDA, 'resumen.md'), out.join('\n'));
}

let bien = false;
try {
  if (!(PACIENTES >= 1000)) throw new Error('--pacientes tiene que ser de 1000 o más: con menos no alcanzan los pares ni los conflictos');
  for (const i of [imagenValkey, imagenNode]) try { docker('image', 'inspect', i); } catch { throw new Error(`falta la imagen ${i}: bájala tú, este comando no descarga nada`); }
  const { bavail, bsize } = statfsSync(RAIZ), libre = (bavail * bsize) / 1e9, enDocker = Number(docker('run', '--rm', '--pull', 'never', '--entrypoint', 'sh', imagenValkey, '-c', 'df -k /data | tail -1').split(/\s+/)[3]) / 1e6;
  console.log(`Pide ${DISCO_GB.toFixed(1)} GB de disco; hay ${libre.toFixed(1)} en la máquina y ${enDocker.toFixed(1)} dentro de Docker.`);
  if (Math.min(libre, enDocker) < DISCO_GB) throw new Error('no hay disco suficiente: no se empezó nada');
  if (!process.argv.includes('--ya')) for (const fin = Date.now() + 30 * 60_000; loadavg()[0] > 2 * cpus().length && Date.now() < fin;) { console.log(`carga ${loadavg()[0].toFixed(0)} en ${cpus().length} núcleos: espero un minuto`); await dormir(60_000); }
  const carga = loadavg();
  mkdirSync(SALIDA, { recursive: true });
  if (existsSync(join(SALIDA, 'resumen.md'))) throw new Error(`${SALIDA} ya tiene una medición: usa otra carpeta`);
  const puerto = await puertoLibre(), url = `redis://127.0.0.1:${puerto}`;
  puertoApi = await puertoLibre();
  creado = true; // antes de crearlo: si Docker contesta tarde, el contenedor pudo quedar
  id = docker('run', '-d', '--pull', 'never', '--name', NOMBRE, '--memory', `${MEMORIA_VALKEY}m`, '--memory-swap', `${MEMORIA_VALKEY}m`, '-p', `127.0.0.1:${puerto}:6379`, imagenValkey,
    'valkey-server', '--appendonly', 'yes', '--appendfsync', opcion('appendfsync') ?? 'always', '--maxmemory', `${MAXMEMORY}mb`, '--maxmemory-policy', 'noeviction', '--repl-diskless-sync-delay', '0');
  await esperar('Valkey no arrancó', async () => { const db = new Valkey(url, { retryStrategy: () => null, lazyConnect: true }); db.on('error', () => {}); try { await db.connect(); return await db.ping() === 'PONG'; } finally { db.disconnect(); } });

  const api = opcion('api') ? ['--api', resolve(opcion('api')!)] : [], medir = (m: number, extra: string[]) => ['--contenedor', NOMBRE, '--memoria', String(m), '--segundos', opcion('segundos') ?? '12', ...extra, ...api];
  if (await paso('Generar la base', '1-generar.txt', 'generar.ts', ['--pacientes', String(PACIENTES), ...(opcion('semilla') ? ['--semilla', opcion('semilla')!] : [])], url)) {
    await paso('Memoria de Valkey por tipo de dato', '2-memoria.txt', 'memoria.ts', [], url);
    for (const m of MEMORIAS) await paso(`Medir con la API en ${m} MB`, `medir-${m}.txt`, 'medir.ts', medir(m, ['--telefonos', opcion('telefonos') ?? '20', '--json', join(SALIDA, `medir-${m}.json`)]), url);
    await paso('Desastres', 'desastres.txt', 'caidas.ts', ['--llena', '--contenedor', NOMBRE, '--caidas', opcion('caidas') ?? '20', '--semilla', opcion('semilla') ?? '1', ...api], url);
    // El peor caso del asistente: toda la bitácora de tres años con fecha de hoy. Va al final porque cambia la base.
    if (await paso('Poner toda la bitácora con fecha de hoy', 'bitacora-hoy.txt', 'generar.ts', ['--bitacora-hoy'], url))
      for (const m of MEMORIAS) await paso(`Asistente, bitácora de hoy, API en ${m} MB`, `asistente-${m}.txt`, 'medir.ts', medir(m, ['--solo', '--rutas', 'asistente', '--json', join(SALIDA, `asistente-${m}.json`)]), url);
  }
  resumen(carga, Math.round(Number(docker('exec', id, 'du', '-sk', '/data').split(/\s/)[0]) / 1024));
  bien = pasos.every((p) => !p.salida);
  console.log(`\nResumen: ${join(SALIDA, 'resumen.md')}`);
} catch (e) { console.error(`NO TERMINÓ: ${(e as Error).message}`); } finally { limpiar(); }
process.exit(bien ? 0 : 1);
