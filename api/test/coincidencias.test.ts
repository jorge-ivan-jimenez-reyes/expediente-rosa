// Los casos viven en contrato/casos-coincidencias.json y los leen también Swift y Kotlin.
import { describe, it, expect, afterAll, vi } from 'vitest';
import { comparar, fonetica, jaroWinkler, llavesBloque, llavesBusqueda, normalizar, UMBRAL_POSIBLE } from '../src/coincidencias';
import { anioEstimado, diaDe, edadMostrada } from '../src/edad';
import casos from '../../contrato/casos-coincidencias.json';
import edades from '../../contrato/casos-edad.json';

// Una edad sin fecha es la de hoy, así que cada caso trae su año.
const enElAnio = (hoy: number) => vi.setSystemTime(new Date(hoy, 5, 15));
afterAll(() => { vi.useRealTimers(); });

describe('coincidencias: piezas', () => {
  it('el umbral es el del contrato', () => expect(UMBRAL_POSIBLE).toBe(casos.umbral));
  it.each(casos.normalizar)('normaliza «$texto»', ({ texto, esperado }) => expect(normalizar(texto)).toBe(esperado));
  it.each(casos.fonetica)('fonética de «$palabra»', ({ palabra, esperado }) => expect(fonetica(palabra)).toBe(esperado));
  it.each(casos.jaroWinkler)('jaro-winkler «$a» / «$b»', ({ a, b, esperado }) => expect(jaroWinkler(a, b)).toBe(esperado));
  it.each(casos.llavesBloque)('llaves de bloque: $paciente.apellidoPaterno en $hoy', ({ hoy, paciente, esperado }) => {
    enElAnio(hoy);
    expect(llavesBloque(paciente)).toEqual(esperado);
  });
});

describe('coincidencias: a quién se compara', () => {
  it.each(casos.llavesBusqueda)('llaves con que se busca: $paciente.apellidoPaterno $paciente.apellidoMaterno', ({ hoy, paciente, esperado }) => {
    enElAnio(hoy);
    expect(llavesBusqueda(paciente)).toEqual(esperado);
  });
  it('con más de un año de diferencia nunca llega al umbral: la API no compara esos nombres', () => {
    enElAnio(2026);
    const igual = { nombre: 'Guadalupe', apellidoPaterno: 'Hernández', apellidoMaterno: 'Cruz', comunidad: 'Tuxpan' };
    expect(comparar({ ...igual, nacimiento: '1980-05-05' }, { ...igual, nacimiento: '1982-05-05' }).puntaje).toBeLessThan(UMBRAL_POSIBLE);
    expect(comparar({ ...igual, nacimiento: '1980-05-05' }, { ...igual, nacimiento: '1981-05-05' }).puntaje).toBeGreaterThanOrEqual(UMBRAL_POSIBLE);
  });
  it('una pareja que el contrato da por posible siempre llega a compararse, desde cualquiera de las dos', () => {
    for (const { id, hoy, a, b } of casos.comparar.filter((c) => c.posible)) {
      enElAnio(hoy);
      for (const [x, y] of [[a, b], [b, a]]) expect(llavesBusqueda(x).some((l) => llavesBloque(y).includes(l)), id).toBe(true);
    }
  });
});

describe('coincidencias: comparar', () => {
  it.each(casos.comparar)('$id', ({ hoy, a, b, puntaje, posible, razones }) => {
    enElAnio(hoy);
    expect(comparar(a, b)).toEqual({ puntaje, razones });
    expect(comparar(b, a)).toEqual({ puntaje, razones });
    expect(puntaje >= UMBRAL_POSIBLE).toBe(posible);
  });
  it('un dato en null cuenta como vacío', () => {
    const p = { nombre: 'Rosa', apellidoPaterno: 'Ramírez', edad: 40 }, nula = { ...p, nombre: null as unknown as string };
    expect(comparar(nula, p)).toEqual(comparar({ ...p, nombre: '' }, p));
    expect(comparar(p, nula)).toEqual(comparar(p, { ...p, nombre: '' }));
  });
  it('un nombre que coincide con algo interno de JavaScript no truena', () => {
    for (const nombre of ['Constructor', 'Valueof Ana', 'Tostring']) {
      const p = { nombre, apellidoPaterno: 'Ramírez', apellidoMaterno: 'Ortiz', edad: 40, comunidad: 'Tuxpan' };
      expect(comparar(p, p).puntaje).toBeCloseTo(1, 3);
    }
  });
});

describe('edad con fecha (contrato/casos-edad.json)', () => {
  it.each(edades.anioEstimado)('año estimado: $id', ({ paciente, hoy, esperado }) => expect(anioEstimado(paciente, hoy) ?? null).toBe(esperado));
  it.each(edades.edadMostrada)('edad que se muestra: $id', ({ paciente, hoy, esperado }) => expect(edadMostrada(paciente, hoy) ?? null).toBe(esperado));
  it('el día de una fecha es el de México, y una sin hora no se recorre', () => {
    expect(['2027-01-01T05:59:59Z', '2027-01-01T06:00:00Z', '2026-12-31', 'ayer', ''].map((d) => diaDe(d))).toEqual(['2026-12-31', '2027-01-01', '2026-12-31', undefined, undefined]);
  });
});
