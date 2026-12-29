// PROCESOS: cuántos trabajadores atienden. Aquí, solo lo que no necesita Valkey ni procesos de verdad;
// dos trabajadores contra la misma base se prueban en e2e/procesos.e2e.ts.
import { describe, it, expect } from 'vitest';
import { esTrabajador, memoriaPara, procesosDe, MAX_PROCESOS } from '../src/procesos';
import { crearIndice } from '../src/busqueda';

describe('PROCESOS', () => {
  it('sin el ajuste es uno, como siempre', () => {
    expect(procesosDe({})).toBe(1);
    expect(procesosDe({ PROCESOS: '' })).toBe(1);
    expect(procesosDe({ PROCESOS: '1' })).toBe(1);
  });

  it('acepta un entero hasta el tope', () => {
    expect(procesosDe({ PROCESOS: '2' })).toBe(2);
    expect(procesosDe({ PROCESOS: ` ${MAX_PROCESOS} ` })).toBe(MAX_PROCESOS);
  });

  it.each(['0', '-1', '1.5', 'dos', '2x', String(MAX_PROCESOS + 1)])('rechaza «%s» en vez de adivinar', (valor) => {
    expect(() => procesosDe({ PROCESOS: valor })).toThrow(/PROCESOS/);
  });

  it('con el modelo del asistente no deja más de uno: su fila de una llamada a la vez es de cada proceso', () => {
    expect(() => procesosDe({ PROCESOS: '2', ASISTENTE_MODELO: '1' })).toThrow(/ASISTENTE_MODELO/);
    expect(procesosDe({ PROCESOS: '1', ASISTENTE_MODELO: '1' })).toBe(1);
  });
});

describe('PROCESOS y la memoria del contenedor', () => {
  const MB = 1024 * 1024;
  it('con más de uno se niega a arrancar si el límite no alcanza, y dice cuánto hace falta', () => {
    expect(() => procesosDe({ PROCESOS: '2' }, 512 * MB)).toThrow(/PROCESOS=2 pide al menos 800 MB.*512 MB.*MEMORIA_API/);
    expect(() => procesosDe({ PROCESOS: '2' }, memoriaPara(2) - 1)).toThrow(/PROCESOS/);
  });
  it('con el límite suficiente, o sin límite, arranca', () => {
    expect(procesosDe({ PROCESOS: '2' }, memoriaPara(2))).toBe(2);
    expect(procesosDe({ PROCESOS: '2' }, 0)).toBe(2); // sin contenedor: no hay límite que leer
    expect(procesosDe({ PROCESOS: '2' }, undefined)).toBe(2);
  });
  it('con uno solo el límite no se mira: un servidor ya instalado arranca igual que antes', () => {
    expect(procesosDe({}, 64 * MB)).toBe(1);
    expect(procesosDe({ PROCESOS: '1' }, 64 * MB)).toBe(1);
  });
});

describe('quién es trabajador', () => {
  it('con un solo proceso nadie lo es, aunque el ambiente heredado diga que nació de un cluster (NODE_UNIQUE_ID)', () => {
    expect(esTrabajador(1, true)).toBe(false);
  });
  it('con varios, el que nació del principal', () => {
    expect(esTrabajador(2, true)).toBe(true);
    expect(esTrabajador(2, false)).toBe(false);
  });
});

describe('crear el índice de búsqueda desde dos procesos', () => {
  // Los dos preguntan, ninguno lo ve, los dos lo crean: al segundo el servidor le contesta que ya existe.
  it('si otro lo creó en medio, no es un error', async () => {
    const indices: string[] = [], llamadas: string[] = [];
    const servidor = {
      call: async (comando: string, ...resto: unknown[]) => {
        llamadas.push(comando);
        if (comando === 'FT._LIST') return [...indices];
        indices.push(String(resto[0])); // el otro proceso llegó primero, con el mismo nombre
        throw new Error('Index already exists');
      },
    };
    await expect(crearIndice(servidor as never)).resolves.toBeUndefined();
    expect(llamadas).toEqual(['FT._LIST', 'FT.CREATE', 'FT._LIST']);
  });

  it('cualquier otro error al crearlo sí sale', async () => {
    const servidor = { call: async (comando: string) => { if (comando === 'FT._LIST') return []; throw new Error('sin memoria'); } };
    await expect(crearIndice(servidor as never)).rejects.toThrow('sin memoria');
  });
});
