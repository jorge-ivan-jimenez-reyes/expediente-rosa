// Genera los esquemas de contrato/ desde zod. Uso: pnpm contrato
import { writeFileSync } from 'node:fs';
import { z } from 'zod';
import { LoteV1, Sync } from '../src/esquemas';

for (const [archivo, esquema] of [['sync.schema.json', Sync], ['sync-v1.schema.json', LoteV1]] as const) {
  writeFileSync(new URL(`../../contrato/${archivo}`, import.meta.url), JSON.stringify(z.toJSONSchema(esquema, { io: 'input' }), null, 2) + '\n');
}
