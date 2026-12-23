// El contrato que leen los clientes que no son TypeScript: contrato/sync.schema.json y contrato/ejemplos/.
import { describe, it, expect } from 'vitest';
import { Ajv2020 } from 'ajv/dist/2020';
import { z } from 'zod';
import { Sync } from '../src/esquemas';
import esquema from '../../contrato/sync.schema.json';
import validos from '../../contrato/ejemplos/sync-validos.json';
import invalidos from '../../contrato/ejemplos/sync-invalidos.json';

const segunEsquema = new Ajv2020().compile(esquema);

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
