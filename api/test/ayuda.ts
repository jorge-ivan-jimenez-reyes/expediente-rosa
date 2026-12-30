// Para las pruebas: un cliente que hace peticiones con la sesión de una cuenta real
// del rol pedido. Crea la cuenta y la sesión en la primera petición, y otra vez si un
// flushdb las borró: las pruebas vacían su DB entre bloques.
import type Valkey from 'iovalkey';
import { crearUsuario, entrar, llaveSesion, type Rol } from '../src/sesion';

type App = { request: (ruta: string, init?: RequestInit) => Response | Promise<Response> };

export function comoRol(app: App, valkey: Valkey, rol: Rol, nombre = `Prueba ${rol}`, cedula?: string) {
  const login = `${rol}-prueba`;
  let token: string | null = null;
  async function asegurar() {
    if (token && await valkey.exists(llaveSesion(token))) return token;
    await crearUsuario(valkey, { login, rol, nombre, cedula, contrasena: 'contrasena-de-prueba' });
    // El alcance por comunidad tiene sus pruebas en alcance.casos.ts: aquí la cuenta entra a todas, dicho a propósito.
    // Se escribe directo para no dejar una fila en la bitácora, que varias pruebas cuentan.
    if (rol !== 'coordinacion') await valkey.hset(`usuario:${login}`, 'comunidades', '*');
    const r = await entrar(valkey, login, 'contrasena-de-prueba', 'pruebas');
    if (!r.ok) throw new Error(`no se pudo entrar como ${rol}`);
    return (token = r.token);
  }
  return {
    async request(ruta: string, init: RequestInit = {}) {
      const headers = new Headers(init.headers);
      headers.set('authorization', `Bearer ${await asegurar()}`);
      return app.request(ruta, { ...init, headers });
    },
  };
}

/** Marca atendido un estudio, con lo que enseña GET /seguimiento en este momento. */
export async function atender(quien: ReturnType<typeof comoRol>, id: string) {
  const f = ((await (await quien.request('/api/seguimiento')).json()) as any[]).find((x) => x.estudioId === id);
  return quien.request(`/api/seguimiento/${id}/atendido`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pacienteId: f?.paciente.id ?? 'ya-no-esta', fechaLimite: f?.fechaLimite ?? '2026-01-01', resultado: f?.resultado, interpretadoEn: f?.interpretadoEn }) });
}

/** El cuerpo para aceptar un conflicto, con la ficha como la enseña GET /conflictos en este momento. */
export async function aceptar(quien: { request: (ruta: string) => Response | Promise<Response> }, id: string) {
  const cf = ((await (await quien.request('/api/conflictos')).json()) as any[]).find((x) => x.id === id);
  return { decision: 'aceptar', visto: { pacienteId: cf?.pacienteId ?? 'ya-no-esta', version: cf?.versionActual ?? 0 } };
}
