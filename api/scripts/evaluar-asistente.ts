// Mide el asistente contra el banco de casos ficticios: `pnpm evaluar`.
// Con ASISTENTE_MODELO=1 y el binario compilado también corre el modelo real en esta Mac.
import { resolve } from 'node:path';
import { armar, revisar, usarModelo } from '../src/asistente';
import { fuenteBanco, malas, MALAS_SUELTAS, PREGUNTAS } from '../test/banco-asistente';

const f = fuenteBanco();
let fallas = 0;
const mal = (texto: string) => { fallas++; console.log(`  FALLA ${texto}`); };

console.log(`Preguntas: ${PREGUNTAS.length}`);
for (const p of PREGUNTAS) {
  const a = armar(p.q, f);
  const falta = p.dice.filter((x) => !a.sinModelo.includes(x)), sobra = (p.calla ?? []).filter((x) => a.sinModelo.includes(x));
  if (a.datos.intencion !== p.intencion || falta.length || sobra.length) mal(`${p.q} → [${a.datos.intencion}] ${a.sinModelo}`);
}

const cuenta = new Map<string, [number, number]>();
const probar = (familia: string, texto: string, calculada: string) => {
  const c = cuenta.get(familia) ?? [0, 0];
  c[0]++;
  if (revisar(texto, calculada).ok) { c[1]++; mal(`[${familia}] ${texto}`); }
  cuenta.set(familia, c);
};
for (const calculada of new Set(PREGUNTAS.map((p) => armar(p.q, f).sinModelo))) for (const m of malas(calculada, f)) probar(m.familia, m.texto, calculada);
for (const m of MALAS_SUELTAS) probar('folio libre', m.texto, m.calculada);
console.log('Salidas malas del modelo (probadas, pasaron):');
for (const [familia, [n, pasaron]] of cuenta) console.log(`  ${familia.padEnd(12)} ${String(n).padStart(5)}  ${pasaron}`);

const bin = resolve(process.env.ASISTENTE_BIN ?? resolve(import.meta.dirname, '../../asistente/.build/release/asistente'));
const listo = await usarModelo(bin, { calentar: true }, 60_000);
if (!listo) console.log('Modelo real: NO SE CORRIÓ (falta ASISTENTE_MODELO=1).');
else if (!listo.ok) console.log(`Modelo real: NO SE CORRIÓ (${listo.error}).`);
else {
  const motivos = new Map<string, number>();
  let iguales = 0, distintas = 0;
  for (const p of PREGUNTAS) {
    const a = armar(p.q, f);
    const r = await usarModelo(bin, { pregunta: p.q, contexto: a.contexto });
    const v = !r?.ok ? { ok: false, motivo: `sin respuesta: ${r?.error}` } : revisar(r.respuesta, a.sinModelo);
    if (v.ok && r?.ok) {
      // Las aceptadas que no son idénticas se imprimen para leerlas a ojo.
      if (r.respuesta === a.sinModelo) iguales++;
      else { distintas++; console.log(`  aceptada con otra redacción\n    calculada: ${a.sinModelo}\n    modelo:    ${r.respuesta}`); }
    } else {
      motivos.set(v.motivo!, (motivos.get(v.motivo!) ?? 0) + 1);
      if (process.argv.includes('--ver')) console.log(`  descartada (${v.motivo}) ${p.q}\n    calculada: ${a.sinModelo}\n    modelo:    ${r?.ok ? r.respuesta : '-'}`);
    }
  }
  console.log(`Modelo real: ${PREGUNTAS.length} preguntas, ${iguales} aceptadas idénticas a la calculada, ${distintas} aceptadas con otra redacción, ${PREGUNTAS.length - iguales - distintas} descartadas.`);
  for (const [m, n] of [...motivos].sort((a, b) => b[1] - a[1])) console.log(`  ${n}  ${m}`);
}
console.log(fallas ? `${fallas} fallas` : 'Sin fallas');
process.exitCode = fallas ? 1 : 0;
