// El contrato que leen los clientes que no son TypeScript: contrato/sync.schema.json y contrato/ejemplos/.
import { describe, it, expect } from 'vitest';
import { Ajv2020 } from 'ajv/dist/2020';
import { z } from 'zod';
import { EventoV1, LoteV1, motivoDe, Sync } from '../src/esquemas';
import esquema from '../../contrato/sync.schema.json';
import esquemaV1 from '../../contrato/sync-v1.schema.json';
import v1 from '../../contrato/ejemplos/protocolo-1.json';
import validos from '../../contrato/ejemplos/sync-validos.json';
import invalidos from '../../contrato/ejemplos/sync-invalidos.json';

const segunEsquema = new Ajv2020().compile(esquema), segunEsquemaV1 = new Ajv2020().compile(esquemaV1);

describe('contrato de POST /api/sync', () => {
  it('sync.schema.json está al día (si falla: pnpm contrato)', () => {
    expect(esquema).toEqual(z.toJSONSchema(Sync, { io: 'input' }));
  });
  it.each(validos)('acepta: $id', ({ peticion, leida }) => {
    expect(Sync.parse(peticion)).toEqual(leida ?? peticion);
    expect(segunEsquema(peticion), JSON.stringify(segunEsquema.errors)).toBe(true);
  });
  it.each(invalidos)('rechaza: $id', ({ peticion }) => {
    expect(Sync.safeParse(peticion).success, 'zod').toBe(false);
    expect(segunEsquema(peticion), 'JSON Schema').toBe(false);
  });
});

describe('protocolo 1', () => {
  const lote = (evento: unknown) => ({ protocolo: 1, dispositivo: 'telefono-1', eventos: [evento] });
  const firmado = v1.validos.find((x) => x.id === 'consentimiento')!.evento as any;
  const conTrazos = (trazos: unknown) => ({ ...firmado, consentimiento: { ...firmado.consentimiento, firma: { metodo: 'dedo', trazos } } });
  const punto = [0.5, 0.5];

  it('sync-v1.schema.json está al día (si falla: pnpm contrato)', () => {
    expect(esquemaV1).toEqual(z.toJSONSchema(LoteV1, { io: 'input' }));
  });
  it.each(v1.validos)('acepta: $id', ({ evento }) => {
    expect(EventoV1.parse(evento)).toEqual(evento);
    expect(segunEsquemaV1(lote(evento)), JSON.stringify(segunEsquemaV1.errors)).toBe(true);
  });
  it.each(v1.rechazados)('rechaza: $id', ({ evento, motivo }) => {
    expect(motivoDe(EventoV1.safeParse(evento).error!)).toBe(motivo);
    expect(segunEsquemaV1(lote(evento)), 'JSON Schema').toBe(false);
  });
  const lejos = [punto[0] + 0.02, punto[1]];
  it.each([
    ['200 trazos y 5,000 puntos', [...Array.from({ length: 199 }, () => Array(25).fill(punto)), [...Array(24).fill(punto), lejos]], true, true],
    ['201 trazos', Array.from({ length: 201 }, () => [punto, lejos]), false, false],
    ['5,001 puntos', [[...Array(5000).fill(punto), lejos]], false, true], // JSON Schema no sabe sumar: lo dice en la descripción
    ['un punto de tres números', [[punto, [0.1, 0.2, 0.3]]], false, false],
    ['un punto de un número', [[punto, [0.1]]], false, false],
    ['un punto suelto además del trazo, como el de una «i»', [[punto], [punto, lejos]], true, true],
    ['puros toques', [[punto, [punto[0] + 0.01, punto[1] + 0.01]], [lejos]], false, true], // tampoco sabe medir
  ])('firma con %s', (_, trazos, zod, json) => {
    expect(EventoV1.safeParse(conTrazos(trazos)).success).toBe(zod);
    expect(segunEsquemaV1(lote(conTrazos(trazos)))).toBe(json);
  });
});
