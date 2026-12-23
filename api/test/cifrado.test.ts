// Cifrado de campos: en producción sin llave la API no arranca, y un registro que no se
// puede descifrar (llave equivocada) no tumba la respuesta entera.
import { describe, it, expect, afterEach } from 'vitest';
import { randomBytes } from 'node:crypto';
import { cifrar, descifrar, cifradoActivo, reiniciarLlave, NO_SE_PUDO_DESCIFRAR } from '../src/cifrado';

const antes = { ...process.env };
afterEach(() => { process.env = { ...antes }; reiniciarLlave(); });

describe('cifrado', () => {
  it('en producción, sin CLAVE_DATOS se niega a arrancar', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.CLAVE_DATOS;
    reiniciarLlave();
    expect(() => cifradoActivo()).toThrow(/CLAVE_DATOS/);
  });

  it('fuera de producción, sin llave guarda en claro como antes', () => {
    process.env.NODE_ENV = 'development';
    delete process.env.CLAVE_DATOS;
    reiniciarLlave();
    expect(cifradoActivo()).toBe(false);
    expect(cifrar('hola')).toBe('hola');
  });

  it('con llave cifra, y con otra llave devuelve un aviso en vez de tronar', () => {
    process.env.CLAVE_DATOS = randomBytes(32).toString('base64');
    reiniciarLlave();
    const c = cifrar('nota sensible');
    expect(c).toMatch(/^enc:v1:/);
    expect(descifrar(c)).toBe('nota sensible');
    process.env.CLAVE_DATOS = randomBytes(32).toString('base64');
    reiniciarLlave();
    expect(descifrar(c)).toBe(NO_SE_PUDO_DESCIFRAR);
  });
});
