// Firmas comprimidas, el formato: se lee con y sin comprimir, y solo se escribe comprimido con
// FIRMAS_COMPRIMIDAS=1. No necesita Valkey. Lo que pasa por la API y el regreso están en sync.test.ts.
import { describe, it, expect, afterEach } from 'vitest';
import { randomBytes } from 'node:crypto';

process.env.CLAVE_DATOS = randomBytes(32).toString('base64');
delete process.env.FIRMAS_COMPRIMIDAS;

const { cifrar, descifrar, reiniciarLlave } = await import('../src/cifrado');
const { abrirFirma, firmaComprimida, sellarFirma } = await import('../src/firmas');

// Como la manda un teléfono: unos 200 puntos con 4 decimales.
function trazada(semilla = 1) {
  const dec = (v: number) => Math.round(v * 1e4) / 1e4, trazos: number[][][] = [];
  for (let t = 0; t < 3; t++) trazos.push(Array.from({ length: 70 }, (_, i) => [dec(0.1 + (t * 70 + i) * 0.0037), dec(0.3 + 0.1 * Math.sin((i + semilla) * 0.37) + ((i * 7919 * semilla) % 97) / 1e4)]));
  return { metodo: 'dedo', trazos };
}
// Así la escribía y la leía la API antes de este cambio.
const comoAntes = { escribir: (firma: unknown) => cifrar(JSON.stringify(firma)), leer: (guardado: string) => JSON.parse(descifrar(guardado)) };

afterEach(() => { delete process.env.FIRMAS_COMPRIMIDAS; });

describe('el formato', () => {
  it('ida y vuelta: comprimida vuelve idéntica, sigue cifrada y ocupa menos de la mitad', () => {
    const firma = trazada(), comprimida = sellarFirma(firma, true), entera = sellarFirma(firma, false);
    expect(comprimida).toMatch(/^enc:v1:/);
    expect(abrirFirma(comprimida)).toEqual(firma);
    expect(firmaComprimida(comprimida)).toBe(true);
    expect(firmaComprimida(entera)).toBe(false);
    expect(comprimida.length).toBeLessThan(entera.length / 2);
  });

  it('sin el ajuste escribe como antes, y con cualquier valor que no sea 1 también', () => {
    for (const valor of [undefined, '0', 'true', '']) {
      if (valor === undefined) delete process.env.FIRMAS_COMPRIMIDAS; else process.env.FIRMAS_COMPRIMIDAS = valor;
      const guardada = sellarFirma(trazada());
      expect(firmaComprimida(guardada), String(valor)).toBe(false);
      expect(comoAntes.leer(guardada), String(valor)).toEqual(trazada());
    }
    process.env.FIRMAS_COMPRIMIDAS = '1';
    expect(firmaComprimida(sellarFirma(trazada()))).toBe(true);
  });

  it('lee lo que escribió una versión anterior, cifrado o en claro', () => {
    expect(abrirFirma(comoAntes.escribir(trazada(2)))).toEqual(trazada(2));
    expect(abrirFirma(JSON.stringify(trazada(3)))).toEqual(trazada(3));
  });

  it('con otra CLAVE_DATOS, o con lo comprimido dañado, da null en vez de tronar', () => {
    const comprimida = sellarFirma(trazada(), true), buena = process.env.CLAVE_DATOS!;
    try {
      process.env.CLAVE_DATOS = randomBytes(32).toString('base64'); reiniciarLlave();
      expect(abrirFirma(comprimida)).toBeNull();
    } finally { process.env.CLAVE_DATOS = buena; reiniciarLlave(); }
    // La marca de comprimida, seguida de bytes que no son deflate.
    expect(abrirFirma(cifrar('z1:esto no está comprimido'))).toBeNull();
  });

  it('sin CLAVE_DATOS guarda en claro y sin comprimir aunque el ajuste esté encendido', () => {
    const buena = process.env.CLAVE_DATOS!;
    try {
      delete process.env.CLAVE_DATOS; reiniciarLlave();
      process.env.FIRMAS_COMPRIMIDAS = '1';
      expect(sellarFirma(trazada())).toBe(JSON.stringify(trazada()));
    } finally { process.env.CLAVE_DATOS = buena; reiniciarLlave(); }
  });
});
