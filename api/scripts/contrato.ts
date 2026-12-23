// Genera contrato/sync.schema.json desde zod. Uso: pnpm contrato
import { writeFileSync } from 'node:fs';
import { z } from 'zod';
import { Sync } from '../src/esquemas';

writeFileSync(new URL('../../contrato/sync.schema.json', import.meta.url), JSON.stringify(z.toJSONSchema(Sync, { io: 'input' }), null, 2) + '\n');
