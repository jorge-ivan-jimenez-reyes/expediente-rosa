// Lo que comparten las pruebas de sesión (sesion.test.ts) y las de sus límites (limites.test.ts).
import { randomUUID } from 'node:crypto';
import type Valkey from 'iovalkey';
import { expect } from 'vitest';
import { crearUsuario } from '../src/sesion';

type App = { request: (ruta: string, init?: RequestInit, env?: object) => Response | Promise<Response> };

export const json = (body: object) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
export const conToken = (token: string, init: RequestInit = {}) => ({ ...init, headers: { ...(init.headers as object), authorization: `Bearer ${token}` } });
export const CLAVE = 'una-contrasena-larga';

export function clienteDe(raiz: App, valkey: Valkey) {
  const entrar = (usuario: string, contrasena: string) => raiz.request('/api/sesion', json({ usuario, contrasena }));
  /** Entrar desde una IP concreta, como lo ve el servidor de Node. */
  const entrarDesde = (ip: string, usuario: string, contrasena: string, headers: Record<string, string> = {}) => {
    const p = json({ usuario, contrasena });
    return raiz.request('/api/sesion', { ...p, headers: { ...p.headers, ...headers } }, { incoming: { socket: { remoteAddress: ip } } });
  };
  const limpiarLimites = async () => {
    const llaves = [...await valkey.keys('limite:*'), ...await valkey.keys('curso:*')];
    if (llaves.length) await valkey.del(...llaves);
  };

  async function cuenta(rol: 'enfermeria' | 'medico' | 'coordinacion' | 'patologia', nombre = `Prueba ${rol}`) {
    const login = `${rol}-${randomUUID().slice(0, 6)}`;
    await crearUsuario(valkey, { login, rol, nombre, contrasena: 'una-contrasena-larga' });
    if (rol !== 'coordinacion') await valkey.hset(`usuario:${login}`, 'comunidades', '*'); // entra a todas; el alcance se prueba en alcance.casos.ts
    const r = await entrar(login, 'una-contrasena-larga');
    expect(r.status).toBe(200);
    const d = await r.json() as { token: string; cuenta: { rol: string; nombre: string } };
    return { login, token: d.token, cuenta: d.cuenta, cookie: r.headers.get('set-cookie') ?? '' };
  }

  return { entrar, entrarDesde, limpiarLimites, cuenta };
}
