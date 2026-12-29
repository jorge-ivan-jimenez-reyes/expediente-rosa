// PROCESOS: varios trabajadores de la API en la misma máquina, contra el mismo Valkey.
// El proceso principal no atiende peticiones: prepara la base una sola vez (la llave, las migraciones
// y lo que quedó a medias), reparte las conexiones y vuelve a levantar al trabajador que se caiga.
// Con PROCESOS=1, o sin el ajuste, nada de esto corre: un solo proceso hace todo, como siempre.
import cluster, { type Worker } from 'node:cluster';

export const MAX_PROCESOS = 16;

/** Cuántos trabajadores pide el ambiente. Un valor que no se entiende es un error, no un 1 silencioso. */
export function procesosDe(env: NodeJS.ProcessEnv): number {
  const crudo = env.PROCESOS?.trim();
  if (!crudo) return 1;
  const n = Number(crudo);
  if (!/^\d+$/.test(crudo) || n < 1 || n > MAX_PROCESOS) throw new Error(`PROCESOS tiene que ser un entero de 1 a ${MAX_PROCESOS}, y es «${crudo}»`);
  // El modelo del sistema rechaza llamadas simultáneas y la fila que las ordena vive en cada proceso.
  if (n > 1 && env.ASISTENTE_MODELO === '1') throw new Error('PROCESOS mayor que 1 no se puede usar con ASISTENTE_MODELO=1: el modelo atiende una llamada a la vez');
  return n;
}

export const esTrabajador = () => cluster.isWorker;

const LLAVE_LISTA = 'llave-lista', HAY_LLAVE = 'hay-llave?';

/**
 * En un trabajador: avisa cuando el principal confirmó la llave y los índices. Hasta entonces el
 * trabajador contesta 503, igual que un proceso solo mientras arranca. Pregunta al nacer, por si
 * nació después de que el principal avisó a los demás.
 */
export function alConfirmarPrincipal(confirmar: () => void) {
  process.on('message', (m) => { if (m === LLAVE_LISTA) confirmar(); });
  process.send?.(HAY_LLAVE);
}

/**
 * En el principal: levanta `n` trabajadores y les avisa cuando `lista` se cumple. Uno que se cae se
 * repone; al apagar se espera a que terminen sus peticiones y luego corre `alCerrar`.
 */
export function repartir(n: number, lista: Promise<void>, alCerrar: () => Promise<unknown>, registro: Pick<Console, 'log' | 'error'> = console) {
  let confirmada = false, apagando = false;
  const avisar = (w: Worker) => { if (w.isConnected()) w.send(LLAVE_LISTA); };
  const levantar = () => {
    const w = cluster.fork();
    w.on('message', (m) => { if (m === HAY_LLAVE && confirmada) avisar(w); });
  };
  void lista.then(() => { confirmada = true; for (const w of Object.values(cluster.workers ?? {})) if (w) avisar(w); });

  // Si uno muere al nacer (el puerto ocupado, por ejemplo) no se repone en círculo sin pausa.
  let caidas = 0;
  cluster.on('exit', (w, codigo, senal) => {
    if (apagando) {
      if (!Object.keys(cluster.workers ?? {}).length) void alCerrar().finally(() => process.exit(0));
      return;
    }
    caidas++;
    setTimeout(() => { caidas--; }, 60_000).unref();
    const pausa = Math.min(30_000, 500 * 2 ** Math.min(caidas - 1, 6));
    registro.error(`[procesos] el trabajador ${w.process.pid} terminó (${senal ?? `código ${codigo}`}): se levanta otro en ${pausa} ms`);
    setTimeout(() => { if (!apagando) levantar(); }, pausa);
  });

  for (let i = 0; i < n; i++) levantar();
  registro.log(`[procesos] ${n} trabajadores`);

  // `docker stop` manda SIGTERM solo al principal: él se lo pasa a cada trabajador, que termina lo que
  // tiene en curso. Con tope, por las conexiones del tablero en vivo, que nunca se cierran solas.
  const apagar = () => {
    if (apagando) return;
    apagando = true;
    const vivos = Object.values(cluster.workers ?? {});
    if (!vivos.length) { void alCerrar().finally(() => process.exit(0)); return; }
    for (const w of vivos) w?.process.kill('SIGTERM');
    setTimeout(() => { for (const w of Object.values(cluster.workers ?? {})) w?.process.kill('SIGKILL'); }, 8000).unref();
  };
  process.once('SIGTERM', apagar);
  process.once('SIGINT', apagar);
}
