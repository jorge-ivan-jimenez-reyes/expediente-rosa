// PROCESOS: varios trabajadores de la API en la misma máquina, contra el mismo Valkey.
// El proceso principal no atiende peticiones: prepara la base una sola vez (la llave, las migraciones
// y lo que quedó a medias), reparte las conexiones y vuelve a levantar al trabajador que se caiga.
// Con PROCESOS=1, o sin el ajuste, nada de esto corre: un solo proceso hace todo, como siempre.
import cluster, { type Worker } from 'node:cluster';
import { totalmem } from 'node:os';

export const MAX_PROCESOS = 16;

/** Cuántos trabajadores pide el ambiente. Un valor que no se entiende es un error, no un 1 silencioso. */
export function procesosDe(env: NodeJS.ProcessEnv, leerLimite: () => number | undefined = limiteDeMemoria, registro: Pick<Console, 'warn'> = console): number {
  const crudo = env.PROCESOS?.trim();
  if (!crudo) return 1;
  const n = Number(crudo);
  if (!/^\d+$/.test(crudo) || n < 1 || n > MAX_PROCESOS) throw new Error(`PROCESOS tiene que ser un entero de 1 a ${MAX_PROCESOS}, y es «${crudo}»`);
  // El modelo del sistema rechaza llamadas simultáneas y la fila que las ordena vive en cada proceso.
  if (n > 1 && env.ASISTENTE_MODELO === '1') throw new Error('PROCESOS mayor que 1 no se puede usar con ASISTENTE_MODELO=1: el modelo atiende una llamada a la vez');
  if (n === 1) return 1; // con uno solo no se mira la memoria: nada del contenedor puede impedir el arranque de siempre
  // Si no caben, el sistema mata a un trabajador a media petición.
  const limite = leerLimite(), falta = memoriaPara(n) / MB;
  if (limite && limite < memoriaPara(n)) throw new Error(`PROCESOS=${n} pide al menos ${falta} MB de memoria y el contenedor tiene ${Math.floor(limite / MB)} MB: sube API_MEM_LIMIT en .env (por ejemplo API_MEM_LIMIT=${falta}m) o quita PROCESOS`);
  // Sin contenedor, o con API_MEM_LIMIT=0, no hay límite que leer: arranca, porque fuera de Docker es lo normal, pero lo dice.
  if (!limite || limite >= totalmem()) registro.warn(`[config] PROCESOS=${n} sin límite de memoria: no se puede comprobar que quepan. Hacen falta unos ${falta} MB libres en la máquina.`);
  return n;
}

const MB = 1024 * 1024;
/** Lo medido en «Capacidad»: hasta 326 MB por trabajador con 20 teléfonos, y el principal, que no atiende. */
export const memoriaPara = (n: number) => (100 + 350 * n) * MB;
/** El límite del contenedor en bytes; 0, nada o la memoria entera de la máquina si no lo hay. */
const limiteDeMemoria = () => (process as { constrainedMemory?: () => number }).constrainedMemory?.();

/** Con un solo proceso nadie es trabajador, aunque el ambiente heredado (NODE_UNIQUE_ID) diga que nació de un cluster: él prepara y atiende. */
export const esTrabajador = (procesos: number, enCluster = cluster.isWorker) => enCluster && procesos > 1;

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

/** Trabajadores seguidos que mueren sin haber llegado a atender antes de darse por vencido. */
const INTENTOS_AL_NACER = 5;

/**
 * En el principal: levanta `n` trabajadores y les avisa cuando `lista` se cumple. Uno que se cae se
 * repone; al apagar se espera a que terminen sus peticiones y luego corre `alCerrar`. Si ninguno logra
 * atender (el puerto ocupado, por ejemplo), sale con error: un principal vivo sin trabajadores pasaría
 * por sano ante `restart: unless-stopped` y nadie lo reiniciaría.
 */
export function repartir(n: number, lista: Promise<void>, alCerrar: () => Promise<unknown>, registro: Pick<Console, 'log' | 'error'> = console) {
  let confirmada = false, apagando = false, codigoSalida = 0;
  // Con tope: cerrar Valkey no termina si nunca se conectó.
  const salir = () => { void Promise.race([alCerrar().catch(() => {}), new Promise((r) => setTimeout(r, 2000))]).then(() => process.exit(codigoSalida)); };
  const avisar = (w: Worker) => { if (w.isConnected()) w.send(LLAVE_LISTA); };
  const levantar = () => {
    const w = cluster.fork();
    w.on('message', (m) => { if (m === HAY_LLAVE && confirmada) avisar(w); });
  };
  void lista.then(() => { confirmada = true; for (const w of Object.values(cluster.workers ?? {})) if (w) avisar(w); });

  // Si uno muere al nacer (el puerto ocupado, por ejemplo) no se repone en círculo sin pausa.
  let caidas = 0, sinAtender = 0;
  const atendieron = new Set<number>();
  cluster.on('listening', (w) => { atendieron.add(w.id); sinAtender = 0; });
  cluster.on('exit', (w, codigo, senal) => {
    if (apagando) {
      if (!Object.keys(cluster.workers ?? {}).length) salir();
      return;
    }
    // Solo se rinde si nadie atiende: con uno sano, apagarlo por culpa del que no nace tiraría el servicio.
    if (!atendieron.delete(w.id) && atendieron.size === 0 && ++sinAtender >= INTENTOS_AL_NACER) {
      registro.error(`[procesos] ningún trabajador logró atender en ${INTENTOS_AL_NACER} intentos (el último: ${senal ?? `código ${codigo}`}). La API se detiene.`);
      codigoSalida = 1;
      return apagar();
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
  function apagar() {
    if (apagando) return;
    apagando = true;
    const vivos = Object.values(cluster.workers ?? {});
    if (!vivos.length) return salir();
    for (const w of vivos) w?.process.kill('SIGTERM');
    setTimeout(() => { for (const w of Object.values(cluster.workers ?? {})) w?.process.kill('SIGKILL'); }, 8000).unref();
  }
  process.once('SIGTERM', apagar);
  process.once('SIGINT', apagar);
}
