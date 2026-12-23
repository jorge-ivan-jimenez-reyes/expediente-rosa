// El panel no tiene build ni exporta nada: se toma de app.js el tramo que arma la frase de la bitácora.
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { CamposEditables } from '../src/esquemas';

const fuente = readFileSync(new URL('../../panel/app.js', import.meta.url), 'utf8');
const desde = fuente.indexOf('const CAMPOS = {'), hasta = fuente.indexOf('const diaLargo');
if (desde < 0 || hasta < desde) throw new Error('panel/app.js cambió: no se encontró la frase de la bitácora');
const frase = new Function(`${fuente.slice(desde, hasta)}; return frase;`)() as (f: object, ctx: object) => unknown[];
const texto = (tipo: string, campos: string[]) => frase({ tipo, campos }, { ella: true }).flat().join('');

describe('bitácora del panel: nombres de los datos corregidos', () => {
  it.each(Object.keys(CamposEditables.shape))('«%s» se lee como lo diría una persona', (campo) => {
    for (const tipo of ['actualizacion', 'conflicto']) expect(texto(tipo, [campo])).not.toMatch(/\p{Ll}\p{Lu}|undefined/u);
  });
  it('dice entidad de nacimiento y folio de la organización', () => {
    // `idEira` sigue en las entradas de antes: la bitácora no se reescribe.
    for (const campo of ['idExterno', 'idEira']) expect(texto('actualizacion', ['entidadNacimiento', campo])).toBe('corrigió entidad de nacimiento y folio de la organización');
  });
});
