// Los casos viven en contrato/casos-coincidencias.json y los leen también Swift y Kotlin.
import { describe, it, expect, afterAll, vi } from 'vitest';
import { comparar, fonetica, jaroWinkler, llavesBloque, normalizar, UMBRAL_POSIBLE } from '../src/coincidencias';
import casos from '../../contrato/casos-coincidencias.json';

// La edad se compara contra el año en curso, así que cada caso trae el suyo.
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

describe('coincidencias: comparar', () => {
  it.each(casos.comparar)('$id', ({ hoy, a, b, puntaje, posible, razones }) => {
    enElAnio(hoy);
    expect(comparar(a, b)).toEqual({ puntaje, razones });
    expect(comparar(b, a)).toEqual({ puntaje, razones });
    expect(puntaje >= UMBRAL_POSIBLE).toBe(posible);
  });
  it('un nombre que coincide con algo interno de JavaScript no truena', () => {
    for (const nombre of ['Constructor', 'Valueof Ana', 'Tostring']) {
      const p = { nombre, apellidoPaterno: 'Ramírez', apellidoMaterno: 'Ortiz', edad: 40, comunidad: 'Tuxpan' };
      expect(comparar(p, p).puntaje).toBeCloseTo(1, 3);
    }
  });
});
