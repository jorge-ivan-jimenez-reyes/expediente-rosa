import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { problemasDeConfig } from '../src/config';

const buena = {
  NODE_ENV: 'production',
  VALKEY_URL: `redis://api:${randomBytes(24).toString('hex')}@valkey:6379`,
  CLAVE_DATOS: randomBytes(32).toString('base64'),
  ORGANIZACION: 'ejemplo',
};

describe('configuración de producción', () => {
  it('acepta una configuración completa', () => expect(problemasDeConfig(buena)).toEqual([]));
  it('en desarrollo no exige nada', () => expect(problemasDeConfig({ NODE_ENV: 'development' })).toEqual([]));
  it.each([
    ['sin CLAVE_DATOS', { CLAVE_DATOS: undefined }, 'CLAVE_DATOS'],
    ['CLAVE_DATOS vacía', { CLAVE_DATOS: '' }, 'CLAVE_DATOS'],
    ['CLAVE_DATOS corta', { CLAVE_DATOS: 'Y29ydGE=' }, 'CLAVE_DATOS'],
    ['sin ORGANIZACION', { ORGANIZACION: undefined }, 'ORGANIZACION'],
    ['ORGANIZACION vacía, como la deja compose', { ORGANIZACION: '' }, 'ORGANIZACION'],
    ['sin VALKEY_URL', { VALKEY_URL: undefined }, 'VALKEY_URL'],
    ['Valkey sin contraseña', { VALKEY_URL: 'redis://valkey:6379' }, 'VALKEY_URL'],
    ['Valkey sin usuario', { VALKEY_URL: 'redis://:una-contrasena-bien-larga@valkey:6379' }, 'VALKEY_URL'],
    ['contraseña corta escrita con %', { VALKEY_URL: 'redis://api:%21%21%21%21%21%21@valkey:6379' }, 'VALKEY_URL'],
    ['Valkey con contraseña corta', { VALKEY_URL: 'redis://api:corta@valkey:6379' }, 'VALKEY_URL'],
  ])('rechaza %s', (_n, cambio, campo) => {
    const p = problemasDeConfig({ ...buena, ...cambio } as NodeJS.ProcessEnv);
    expect(p).toHaveLength(1);
    expect(p[0]).toMatch(new RegExp(`^${campo}:`));
  });
  it('no repite el valor en el mensaje', () => {
    expect(problemasDeConfig({ ...buena, VALKEY_URL: 'redis://api:secreta@valkey:6379' }).join()).not.toContain('secreta');
  });
});
