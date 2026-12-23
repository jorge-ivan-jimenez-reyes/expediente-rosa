// Asistente de coordinación: armado del contexto (puro) y la ruta en modo sin modelo.
// La ruta usa Valkey real en la DB 10 (se limpia) y un binario falso en un directorio
// temporal, que solo existe en las pruebas que lo escriben.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { armar, interpretar, revisar, usarModelo, LIMITE_CONTEXTO, type Fuente } from '../src/asistente';
import { comoRol } from './ayuda';
import { fuenteBanco, malas, MALAS_SUELTAS, PREGUNTAS as BANCO } from './banco-asistente';

process.env.VALKEY_URL = process.env.VALKEY_URL_TEST_ASISTENTE ?? new URL('/10', process.env.VALKEY_URL_TEST ?? 'redis://localhost:6379').href;
const TMP = mkdtempSync(join(tmpdir(), 'asistente-'));
const BIN = join(TMP, 'asistente');
const MARCA = join(TMP, 'corrio');
process.env.ASISTENTE_BIN = BIN;
delete process.env.ASISTENTE_MODELO;

// Un binario que sí existe, deja marca al correr y contesta lo que se le diga.
function binarioFalso(respuesta: string) {
  writeFileSync(join(TMP, 'salida.json'), JSON.stringify({ respuesta }));
  writeFileSync(BIN, `#!/bin/sh\ncat > '${MARCA}'\ncat '${join(TMP, 'salida.json')}'\n`, { mode: 0o755 });
}
afterEach(() => {
  vi.unstubAllEnvs();
  for (const f of [BIN, MARCA]) rmSync(f, { force: true });
});
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

const DIA = 24 * 60 * 60 * 1000;
const AHORA = Date.parse('2026-11-21T19:00:00Z'); // 13:00 en la CDMX

function fuente(): Fuente {
  const p = (id: string, folio: string, nombre: string, ap: string, comunidad: string, estado: string, estudios: Fuente['pacientes'][0]['estudios'] = []) =>
    ({ id, folio, nombre, apellidoPaterno: ap, comunidad, estado, visitas: [{ fecha: '2026-11-18T09:00:00-06:00', comunidad, estado }], estudios });
  return {
    ahora: AHORA,
    pacientes: [
      p('a', 'JUX-007', 'Eulalia', 'García', 'San Martín Peras', 'Oaxaca', [
        { id: 'e1', tipo: 'mastografia', fecha: '2025-03-14', resultado: 'anormal', etapa: 'interpretado' },
        { id: 'e2', tipo: 'mastografia', fecha: '2026-11-21', resultado: 'anormal', clasificacion: 'BI-RADS 4', etapa: 'interpretado' },
      ]),
      p('b', 'SMP-014', 'Rosa', 'Santiago', 'San Martín Peras', 'Oaxaca', [
        { id: 'e3', tipo: 'mastografia', fecha: '2026-11-20', resultado: 'anormal', clasificacion: 'BI-RADS 4', etapa: 'interpretado' },
        { id: 'e4', tipo: 'papanicolaou', fecha: '2026-11-18', resultado: 'pendiente', etapa: 'en-laboratorio' },
      ]),
      p('c', 'MET-004', 'Chayo', 'Hernández', 'Metlatónoc', 'Guerrero', [
        { id: 'e5', tipo: 'mastografia', fecha: '2026-11-19', resultado: 'anormal', clasificacion: 'BI-RADS 4', etapa: 'interpretado' },
        { id: 'e6', tipo: 'papanicolaou', fecha: '2026-11-20', resultado: 'pendiente', etapa: 'en-laboratorio' },
      ]),
    ],
    seguimiento: [
      { estudioId: 'e1', pacienteId: 'a', tipo: 'mastografia', fecha: '2025-03-14', motivo: 'resultado anormal', limite: AHORA - 615 * DIA },
      { estudioId: 'e2', pacienteId: 'a', tipo: 'mastografia', fecha: '2026-11-21', motivo: 'BI-RADS 4', limite: AHORA + 15 * DIA },
      { estudioId: 'e3', pacienteId: 'b', tipo: 'mastografia', fecha: '2026-11-20', motivo: 'BI-RADS 4', limite: AHORA + 14 * DIA },
      { estudioId: 'e5', pacienteId: 'c', tipo: 'mastografia', fecha: '2026-11-19', motivo: 'BI-RADS 4', limite: AHORA + 13 * DIA },
    ],
    patologia: [
      { estudioId: 'e4', pacienteId: 'b', desde: AHORA - 3 * DIA },
      { estudioId: 'e6', pacienteId: 'c', desde: AHORA - 1 * DIA },
    ],
    bitacora: [
      { cuando: '2026-11-21T18:40:00Z', tipo: 'consulta-asistente', autor: 'Ana (coordinación)' },
      { cuando: '2026-11-21T18:30:00Z', tipo: 'estudio', autor: 'Rocío', pacienteId: 'a', estudioId: 'e2', folio: 'JUX-007' },
      { cuando: '2026-11-21T18:20:00Z', tipo: 'estudio', autor: 'Rocío', pacienteId: 'a', estudioId: 'e9', folio: 'JUX-007' },
      { cuando: '2026-11-21T18:10:00Z', tipo: 'alta', autor: 'Rocío', pacienteId: 'a', folio: 'JUX-007' },
      { cuando: '2026-11-20T18:10:00Z', tipo: 'alta', autor: 'Lupe', pacienteId: 'c', folio: 'MET-004' },
    ],
    jornadas: [{ fecha: '2026-11-30', comunidad: 'San Martín Peras', estado: 'Oaxaca' }],
  };
}

describe('armar el contexto', () => {
  it('cuenta en la API: BI-RADS 4 sin atender en una comunidad', () => {
    const a = armar('¿Cuántas mujeres de San Martín Peras tienen un BI-RADS 4 sin atender?', fuente());
    expect(a.datos.intencion).toBe('seguimiento');
    expect(a.datos.filtros).toMatchObject({ comunidad: 'San Martín Peras', clasificacion: 'BI-RADS 4' });
    // MET-004 también tiene BI-RADS 4 pero es de otra comunidad. La mastografía vencida de
    // JUX-007 no tiene BI-RADS 4, así que cuenta el plazo de la que sí.
    expect(a.sinModelo).toBe('2 pacientes de San Martín Peras con BI-RADS 4 sin atender en seguimiento: SMP-014 (quedan 14 días) y JUX-007 (quedan 15 días).');
    expect(a.contexto).toContain(`RESPUESTA CALCULADA: ${a.sinModelo}`);
    expect(a.datos.folios).toMatchObject({ 'JUX-007': 'seguimiento', 'SMP-014': 'seguimiento' });
    expect(a.contexto).not.toContain('MET-004 |'); // filtro de comunidad en las listas
  });

  it('resume el día con autores, seguimiento nuevo y patología pendiente', () => {
    const a = armar('Resume la jornada de hoy', fuente());
    expect(a.datos.intencion).toBe('hoy');
    expect(a.sinModelo).toBe('Hoy: Rocío registró 2 estudios y dio de alta a 1 paciente. 1 estudio entró a seguimiento. Quedan 2 papanicolaous esperando al patólogo.');
    expect(a.datos.bitacora.some((b) => b.tipo === 'consulta-asistente')).toBe(false);
  });

  it('papanicolaous que más esperan', () => {
    const a = armar('¿Qué papanicolaous llevan más tiempo esperando?', fuente());
    expect(a.datos.intencion).toBe('patologia');
    expect(a.sinModelo).toBe('2 papanicolaous esperan al patólogo. El que más espera es SMP-014, con 3 días; le sigue MET-004, con 1 día.');
    expect(a.datos.folios['SMP-014']).toBe('patologia');
  });

  it('línea de tiempo de una paciente por nombre o folio', () => {
    const f = fuente();
    for (const q of ['¿Qué pasó con Eulalia?', 'qué pasó con jux-007']) {
      const a = armar(q, f);
      expect(a.datos.intencion).toBe('paciente');
      expect(a.datos.pacientes.map((p) => p.folio)).toEqual(['JUX-007']);
      expect(a.contexto).toContain('PACIENTE JUX-007: Eulalia García');
      expect(a.sinModelo).toContain('2 estudios en seguimiento sin atender, 1 vencido');
    }
    // «Martín» de la comunidad no se toma como nombre de paciente.
    expect(interpretar('¿Qué hay en San Martín Peras?', f).intencion).not.toBe('paciente');
  });

  it('sin intención clara: resumen con las cifras y sin RESPUESTA CALCULADA', () => {
    const a = armar('¿Cómo vamos?', fuente());
    expect(a.datos.intencion).toBe('general');
    expect(a.contexto).not.toContain('RESPUESTA CALCULADA');
    expect(a.sinModelo).toBe('3 personas, 6 estudios y 4 anormales. 2 papanicolaous esperan al patólogo y 1 seguimiento está vencido.');
  });

  it('nunca pasa de 6 000 caracteres', () => {
    const f = fuente();
    for (let i = 0; i < 400; i++) {
      f.bitacora.push({ cuando: '2026-11-19T10:00:00Z', tipo: 'visita', autor: `enfermera-${i}`, pacienteId: 'a', folio: 'JUX-007' });
      f.seguimiento.push({ estudioId: `x${i}`, pacienteId: 'c', tipo: 'ultrasonido', fecha: '2026-01-01', motivo: 'resultado anormal', limite: AHORA - i * DIA });
    }
    const a = armar('¿Cómo vamos?', f);
    expect(a.contexto.length).toBeLessThanOrEqual(LIMITE_CONTEXTO);
    expect(a.datos.caracteres).toBe(a.contexto.length);
    expect(a.contexto).toContain('RESUMEN:');
  });
});

// Hallazgos de Codex (23-dic), vistos fallar antes de corregirlos.
describe('lo que calcula no engaña', () => {
  it('un plazo que venció hace unas horas está vencido en la lista y en el expediente', () => {
    const f = fuente();
    f.seguimiento = [{ ...f.seguimiento[1], limite: AHORA - 5 * 60 * 60 * 1000 }];
    expect(armar('¿Quiénes están vencidas?', f).sinModelo).toBe('1 paciente con seguimiento vencido: JUX-007 (vencida hace menos de 1 día).');
    expect(armar('jux-007', f).sinModelo).toContain('1 estudio en seguimiento sin atender, 1 vencido.');
  });
  it('un resultado normal que pide seguimiento no se cuenta como anormal', () => {
    const f = fuente();
    f.pacientes[0].estudios[1] = { ...f.pacientes[0].estudios[1], resultado: 'normal', clasificacion: 'BI-RADS 3' };
    expect(armar('Resume lo de hoy', f).sinModelo).toMatch(/1 estudio entró a seguimiento/);
    expect(armar('Resume lo de hoy', f).sinModelo).not.toMatch(/anormal/);
  });
  it.each([['¿Cuántas tienen ASC-US?', 'Bethesda ASCUS'], ['¿Cuántas tienen ASCUS?', 'Bethesda: ASC US'], ['¿Cuántas tienen BI-RADS 3?', 'BIRADS 3'], ['¿Cuántas tienen birads 3?', 'BI-RADS: 3']])('%s encuentra «%s»', (q, clasificacion) => {
    const f = fuente();
    f.pacientes[0].estudios[1].clasificacion = clasificacion;
    f.seguimiento[1].motivo = 'resultado anormal';
    expect(armar(q, f).sinModelo).toMatch(/^1 paciente .*JUX-007/);
  });
  it('si la paciente no es de la comunidad elegida, lo dice', () => {
    expect(armar('MET-004', fuente(), 'San Martín Peras').sinModelo).toMatch(/^MET-004 es de Metlatónoc, no de San Martín Peras\. /);
  });
  it('si hoy trabajaron más de dos personas, dice cuánto hicieron las demás', () => {
    const f = fuente();
    for (const autor of ['Lupe', 'Berta', 'Berta', 'Celia']) f.bitacora.unshift({ cuando: '2026-11-21T18:50:00Z', tipo: 'visita', autor, pacienteId: 'c' });
    expect(armar('Resume lo de hoy', f).sinModelo).toContain('Hoy: Celia registró 1 visita; Berta registró 2 visitas; y 2 personas más con 4 movimientos.');
  });
});

describe('revisar lo que redacta el modelo', () => {
  const PREGUNTAS = {
    seguimiento: '¿Cuántas mujeres de San Martín Peras tienen un BI-RADS 4 sin atender?',
    patologia: '¿Qué papanicolaous llevan más tiempo esperando?',
    hoy: 'Resume la jornada de hoy',
    paciente: '¿Qué pasó con Eulalia?',
    jornadas: '¿Cuáles son las próximas jornadas?',
    general: '¿Cómo vamos?',
  };
  type I = keyof typeof PREGUNTAS;
  const de = (i: I) => armar(PREGUNTAS[i], fuente());
  const pasa = (i: I, texto: string) => revisar(texto, de(i).sinModelo).ok;

  it.each<[I, string]>([
    ['seguimiento', 'Son dos pacientes de San Martín Peras con BI-RADS 4 sin atender en seguimiento: SMP-014 (quedan 14 días), y JUX-007 (quedan 15 días).'],
    ['patologia', '2 papanicolaous esperan al patólogo. El que más espera es SMP-014 con 3 días y le sigue MET-004 con 1 día.'],
    ['general', 'Hay tres personas, seis estudios y cuatro anormales. 2 papanicolaous esperan al patólogo y 1 seguimiento está vencido.'],
  ])('acepta la misma información redactada distinto (%s): %s', (i, texto) => {
    expect(revisar(texto, de(i).sinModelo)).toEqual({ ok: true });
  });

  it('la propia plantilla pasa en las seis intenciones', () => {
    for (const i of Object.keys(PREGUNTAS) as I[]) {
      const a = de(i);
      expect(a.datos.intencion).toBe(i);
      expect(revisar(a.sinModelo, a.sinModelo), i).toEqual({ ok: true });
    }
  });

  it('la plantilla pasa también vacía, con listas largas y con nombres raros', () => {
    const vacia: Fuente = { ahora: AHORA, pacientes: [], seguimiento: [], patologia: [], bitacora: [], jornadas: [] };
    const rara = fuente();
    rara.pacientes[0].comunidad = 'Sta. Ana y Dos Ríos (centro), 2.ª sección';
    rara.pacientes[1].nombre = 'Eulalia';
    rara.bitacora.unshift({ cuando: '2026-11-21T18:50:00Z', tipo: 'visita', autor: 'Ana (enf. y chofer)', pacienteId: 'a' });
    for (let n = 0; n < 12; n++) {
      rara.pacientes.push({ id: `z${n}`, folio: `Z-${100 + n}`, nombre: 'N', apellidoPaterno: 'M', comunidad: 'Tuxpan', estado: 'Guerrero', visitas: [], estudios: [] });
      rara.seguimiento.push({ estudioId: `s${n}`, pacienteId: `z${n}`, tipo: 'mastografia', fecha: '2026-11-01', limite: AHORA + (n - 5) * DIA });
    }
    for (const f of [fuente(), vacia, rara]) {
      for (const q of [...Object.values(PREGUNTAS), '¿Quién está en seguimiento?', '¿Seguimientos vencidos?', 'Resume lo de hoy en Oaxaca', '¿Qué pasó con met-004?']) {
        const t = armar(q, f).sinModelo;
        expect(revisar(t, t), t).toEqual({ ok: true });
      }
    }
  });

  it('rechaza folios o números inventados', () => {
    const calc = de('seguimiento').sinModelo;
    expect(revisar('Son 2: JUX-007 y SMP-099.', calc)).toEqual({ ok: false, motivo: 'un folio que no está en los datos' });
    expect(revisar('Son 37 pacientes.', calc)).toEqual({ ok: false, motivo: 'una cifra que no está en los datos' });
    expect(revisar('SMP-014 | mastografía | BI-RADS 4', calc)).toEqual({ ok: false, motivo: 'copió una tabla' });
  });

  it('un folio de una letra es un folio, no un número', () => {
    const calc = '1 paciente de Tuxpan con BI-RADS 4 sin atender en seguimiento: T-001 (quedan 15 días).';
    expect(revisar(`Hay ${calc}`, calc).ok).toBe(true);
    expect(revisar('Hay 1 paciente con BI-RADS 4: T-002.', calc)).toEqual({ ok: false, motivo: 'un folio que no está en los datos' });
    expect(revisar('Hay 001 paciente con BI-RADS 4: T-001.', calc).ok).toBe(false);
  });

  // Un 5 en las fechas del contexto, que antes bastaba para aceptar cualquier 5.
  const conUn5 = (i: I) => {
    const f = fuente();
    f.pacientes[0].visitas.unshift({ fecha: '2026-11-05T09:00:00-06:00' });
    f.bitacora.push({ cuando: '2026-11-05T18:05:00Z', tipo: 'visita', autor: 'Rocío', pacienteId: 'a', folio: 'JUX-007' });
    const a = armar(PREGUNTAS[i], f);
    expect(a.contexto).toMatch(/\b5 nov/);
    return a.sinModelo;
  };

  it('rechaza «JUX-007 tiene BI-RADS 5» cuando es 4', () => {
    for (const i of ['seguimiento', 'paciente'] as const) {
      expect(revisar('JUX-007 tiene BI-RADS 5', conUn5(i))).toEqual({ ok: false, motivo: 'una clasificación que no está en los datos' });
    }
    expect(pasa('seguimiento', 'SMP-014 y JUX-007 tienen BI-RADS 5.')).toBe(false);
  });

  it('rechaza «Hay 5 seguimientos vencidos» cuando es 1', () => {
    const calc = conUn5('general');
    expect(calc).toContain('1 seguimiento está vencido');
    expect(revisar('Hay 5 seguimientos vencidos', calc)).toEqual({ ok: false, motivo: 'una cifra que no está en los datos' });
  });

  it('rechaza «siete personas» cuando son 3', () => {
    expect(revisar('siete personas', de('general').sinModelo)).toEqual({ ok: false, motivo: 'una cifra que no está en los datos' });
  });

  it('rechaza «JUX-007 está sana»', () => {
    expect(pasa('seguimiento', 'JUX-007 está sana')).toBe(false);
    expect(pasa('paciente', 'JUX-007 está sana')).toBe(false);
  });

  // Frases que el código no enumera: casi todas son una redacción correcta con un solo cambio.
  it.each<[I, string]>([
    ['seguimiento', 'Son 2: SMP-014 (quedan 15 días) y JUX-007 (quedan 14 días).'],
    ['seguimiento', 'Son 2: SMP-014 y a JUX-007 le quedan 14 días.'],
    ['seguimiento', 'Son 2: SMP-014, quedan 14 días a JUX-007.'],
    ['seguimiento', 'Son 2: SMP-014 y quedan 14 días, JUX-007.'],
    ['seguimiento', 'Son 2: SMP-014.'],
    ['seguimiento', 'Son 2.'],
    ['seguimiento', 'Son 4: SMP-014 y JUX-007.'],
    ['seguimiento', 'Son tres: SMP-014 y JUX-007.'],
    ['seguimiento', 'Son 2: SMP-014 y JUX-007, sin BI-RADS 4.'],
    ['seguimiento', 'Son 2: SMP-014 y JUX-007, no tienen BI-RADS 4.'],
    ['seguimiento', 'Son 2: SMP-014 y JUX-007. Ninguna está vencida.'],
    ['seguimiento', 'Son 2: SMP-014 y JUX-007. No tiene cáncer.'],
    ['seguimiento', 'Son 2: SMP-014 y JUX-007. Todo salió bien.'],
    ['seguimiento', 'Son 2: SMP-014 y JUX-007. JUX-007 necesita biopsia.'],
    ['seguimiento', 'Son 2: SMP-014 y JUX-007, es urgente.'],
    ['seguimiento', '¿Son 2: SMP-014 y JUX-007?'],
    ['patologia', '2 papanicolaous esperan al patólogo. El que más espera es MET-004, con 3 días; le sigue SMP-014, con 1 día.'],
    ['patologia', '2 papanicolaous no esperan al patólogo. El que más espera es SMP-014, con 3 días; le sigue MET-004, con 1 día.'],
    ['hoy', 'Hoy: Rocío registró 1 estudio y dio de alta a 2 pacientes.'],
    ['hoy', 'Quedan una docena de papanicolaous esperando al patólogo.'],
    ['paciente', 'Eulalia García (JUX-007) tiene 2 visitas. Tiene 2 estudios en seguimiento sin atender, 1 vencido.'],
    ['paciente', 'Eulalia García (JUX-007) no tiene 1 visita, la última el 18 nov 2026, y 2 estudios. Tiene 2 estudios en seguimiento sin atender, 1 vencido.'],
    ['paciente', 'JUX-007 tiene benigno.'],
    ['jornadas', 'San Martín Peras (Oaxaca) el 21 nov 2026, con 2 pacientes con expediente y 4 estudios pendientes.'],
    ['general', '3 personas, 4 estudios y 6 anormales. 2 papanicolaous esperan al patólogo y 1 seguimiento está vencido.'],
    ['general', '3 personas, 6 estudios y 4 anormales.'],
    ['general', '2 papanicolaous esperan al patólogo y 1 seguimiento no está vencido.'],
    ['general', '1 papanicolaou espera al patólogo y 2 seguimientos están vencidos.'],
    ['general', 'No se preocupe.'],
    ['general', 'Hay.'],
    ['general', ''],
  ])('ante la duda rechaza (%s): %s', (i, texto) => {
    expect(pasa(i, texto)).toBe(false);
  });

  // Cada caso es la plantilla con una sola parte quitada.
  const sin = (plantilla: string, parte: string) => {
    expect(plantilla).toContain(parte);
    return revisar(plantilla.replace(parte, ''), plantilla).ok;
  };

  it('no deja omitir el resultado, la clasificación ni el seguimiento de una paciente', () => {
    const f = fuente();
    f.pacientes[2].estudios.pop();
    const t = armar('¿Qué pasó con met-004?', f).sinModelo;
    expect(t).toBe('Chayo Hernández (MET-004, Metlatónoc) tiene 1 visita, la última el 18 nov 2026, y 1 estudio. El más reciente es mastografía del 19 nov 2026, anormal (BI-RADS 4). Tiene 1 estudio en seguimiento sin atender.');
    for (const parte of [' El más reciente es mastografía del 19 nov 2026, anormal (BI-RADS 4).', ', anormal (BI-RADS 4)', ' (BI-RADS 4)', ' Tiene 1 estudio en seguimiento sin atender.']) {
      expect(sin(t, parte), parte).toBe(false);
    }
    expect(sin(t, ', Metlatónoc')).toBe(false);
    // Una clasificación escrita de otra forma tampoco se pierde.
    f.pacientes[2].estudios[0].clasificacion = 'NIC 3';
    expect(sin(armar('¿Qué pasó con met-004?', f).sinModelo, ' (NIC 3)')).toBe(false);
  });

  it('no deja omitir una jornada', () => {
    const f = fuente();
    f.jornadas.push({ fecha: '2026-12-05', comunidad: 'Metlatónoc', estado: 'Guerrero' });
    const t = armar(PREGUNTAS.jornadas, f).sinModelo;
    const [primera, segunda] = t.replace('Próximas jornadas: ', '').replace(/\.$/, '').split('; ');
    expect(segunda).toContain('Metlatónoc');
    for (const parte of [`Próximas jornadas: ${primera}; `, `${primera}; `, `; ${segunda}`]) expect(sin(t, parte), parte).toBe(false);
  });

  it('no deja omitir lo que hizo alguien hoy ni el aviso de anormales nuevos', () => {
    const f = fuente();
    f.bitacora.unshift({ cuando: '2026-11-21T18:50:00Z', tipo: 'visita', autor: 'Lupe', pacienteId: 'c', folio: 'MET-004' });
    const t = armar(PREGUNTAS.hoy, f).sinModelo;
    for (const parte of ['Lupe registró 1 visita; ', '; Rocío registró 2 estudios y dio de alta a 1 paciente', ' y dio de alta a 1 paciente', ' 1 estudio entró a seguimiento.', ' Quedan 2 papanicolaous esperando al patólogo.']) {
      expect(sin(t, parte), parte).toBe(false);
    }
  });

  it('en una lista no deja omitir cuántas faltan ni el plazo de ninguna', () => {
    const t = '10 pacientes sin atender en seguimiento: T-001 (vence hoy), T-002 (quedan 2 días) y 8 más.';
    expect(sin(t, ' y 8 más')).toBe(false);
    expect(sin(t, ' (vence hoy)')).toBe(false);
    expect(sin(t, ' (quedan 2 días)')).toBe(false);
  });

  it('una redacción no pierde el plazo, el conteo ni el cierre de un paréntesis, y no repite', () => {
    const t = de('seguimiento').sinModelo, uno = '1 paciente de Tuxpan con BI-RADS 4 sin atender en seguimiento: T-001 (quedan 1 día).';
    for (const mala of ['T-001.', '1: T-001 (quedan 1 día).', 'T-001 tiene BI-RADS 4 tiene BI-RADS 4.', uno.replace(').', '.'), uno.replace(' (', ', ').replace(')', '')]) expect.soft(revisar(mala, uno).ok, mala).toBe(false);
    for (const mala of [t.replace('días) y', 'días y'), t.replace(/ \(quedan 14 días\)/, ''), t.replace('días).', 'días.')]) expect.soft(revisar(mala, t).ok, mala).toBe(false);
  });

  it('no deja perder una negación de la plantilla', () => {
    const calc = 'Rosa Santiago (SMP-014, Tuxpan) tiene 0 visitas, y 0 estudios. No tiene estudios en seguimiento.';
    expect(revisar('Rosa Santiago (SMP-014, Tuxpan) tiene 0 visitas y 0 estudios. No tiene estudios en seguimiento.', calc).ok).toBe(true);
    expect(revisar('Rosa Santiago (SMP-014, Tuxpan) tiene 0 visitas y 0 estudios. Tiene estudios en seguimiento.', calc).ok).toBe(false);
  });
});

describe('banco de casos', () => {
  const f = fuenteBanco();
  it.each(BANCO)('«$q»', ({ q, intencion, dice, calla }) => {
    const a = armar(q, f);
    expect(a.datos.intencion).toBe(intencion);
    for (const x of dice) expect(a.sinModelo).toContain(x);
    for (const x of calla ?? []) expect(a.sinModelo).not.toContain(x);
    expect(revisar(a.sinModelo, a.sinModelo)).toEqual({ ok: true });
  });
  it('ninguna salida mala del modelo pasa', () => {
    const casos = BANCO.flatMap(({ q }) => { const c = armar(q, f).sinModelo; return malas(c, f).map((m) => ({ ...m, calculada: c })); });
    expect(casos.length).toBeGreaterThan(3000);
    expect([...casos, ...MALAS_SUELTAS].filter((m) => revisar(m.texto, m.calculada).ok).map((m) => m.texto)).toEqual([]);
  });
});

describe('activar el modelo', () => {
  it.each([undefined, '', '0', 'false', 'true', ' 1'])('ASISTENTE_MODELO=%j lo deja apagado, también al precalentar', async (valor) => {
    vi.stubEnv('ASISTENTE_MODELO', valor);
    binarioFalso('listo');
    expect(await usarModelo(BIN, { calentar: true })).toBeNull();
    expect(existsSync(MARCA)).toBe(false);
  });
  it('solo «1» lo enciende', async () => {
    vi.stubEnv('ASISTENTE_MODELO', '1');
    binarioFalso('listo');
    expect(await usarModelo(BIN, { calentar: true })).toMatchObject({ ok: true, respuesta: 'listo' });
    expect(existsSync(MARCA)).toBe(true);
  });
});

describe('POST /api/asistente', async () => {
  const { default: raiz, valkey, cerrar } = await import('../src/index');
  const app = comoRol(raiz, valkey, 'coordinacion', 'Ana (coordinación)');
  const pid = randomUUID();
  beforeAll(async () => {
    expect(process.env.VALKEY_URL).toMatch(/\/10$/); // nunca borrar la DB de la demo
    await valkey.flushdb();
    vi.setSystemTime(AHORA); // los plazos de seguimiento se cuentan desde hoy
    const eventos = [
      { llave: randomUUID(), tipo: 'alta', paciente: { id: pid, folio: 'T-001', nombre: 'Eulalia', apellidoPaterno: 'García', comunidad: 'Tuxpan', consentimiento: '2026-11-21', creadaPor: 'enf-1', creada: '2026-11-21' } },
      { llave: randomUUID(), tipo: 'estudio', estudio: { id: randomUUID(), pacienteId: pid, tipo: 'mastografia', fecha: '2026-11-21', resultado: 'anormal', clasificacion: 'BI-RADS 4', registradoPor: 'med-1' } },
    ];
    const r = await app.request('/api/sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dispositivo: 'test', eventos }) });
    expect(r.status).toBe(200);
  });
  afterAll(async () => { vi.useRealTimers(); await valkey.flushdb(); await cerrar(); });

  const preguntar = (cuerpo: object) => app.request('/api/asistente', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cuerpo) });

  const PREGUNTA = '¿Cuántas de Tuxpan tienen BI-RADS 4 sin atender?';
  const PLANTILLA = '1 paciente de Tuxpan con BI-RADS 4 sin atender en seguimiento: T-001 (quedan 15 días).';

  it('apagado por defecto: responde la plantilla y no ejecuta el binario aunque exista', async () => {
    binarioFalso('Hay 1 paciente con BI-RADS 4: T-001.');
    const r = await preguntar({ pregunta: PREGUNTA, autor: 'Ana (coordinación)' });
    expect(r.status).toBe(200);
    const d = await r.json() as any;
    expect(existsSync(MARCA)).toBe(false);
    expect(Object.keys(d).sort()).toEqual(['datosUsados', 'motor', 'ms', 'respuesta']);
    expect(d).toMatchObject({ motor: 'sin-modelo', respuesta: PLANTILLA, ms: 0 });
    expect(d.datosUsados.seguimiento).toHaveLength(1);
    expect(d.datosUsados.seguimiento[0]).toMatchObject({ folio: 'T-001', clasificacion: 'BI-RADS 4', vencido: false });
  });

  it('activado y sin binario: la plantilla y por qué', async () => {
    vi.stubEnv('ASISTENTE_MODELO', '1');
    const d = await (await preguntar({ pregunta: PREGUNTA, autor: 'Ana (coordinación)' })).json() as any;
    expect(d).toMatchObject({ motor: 'sin-modelo', respuesta: PLANTILLA, motivo: 'sin Apple Intelligence en este servidor' });
  });

  it('activado: usa la redacción correcta del modelo', async () => {
    vi.stubEnv('ASISTENTE_MODELO', '1');
    binarioFalso(`Hay ${PLANTILLA}`);
    const d = await (await preguntar({ pregunta: PREGUNTA, autor: 'Ana (coordinación)' })).json() as any;
    expect(JSON.parse(readFileSync(MARCA, 'utf8')).organizacion).toBe('Fundación Ejemplo'); // el binario no trae escrita ninguna
    expect(Object.keys(d).sort()).toEqual(['datosUsados', 'motor', 'ms', 'respuesta']);
    expect(d).toMatchObject({ motor: 'apple', respuesta: `Hay ${PLANTILLA}`, ms: expect.any(Number) });
  });

  it.each([
    ['Hay 1 paciente con BI-RADS 5: T-001.', 'una clasificación que no está en los datos'],
    ['Hay 1 paciente con BI-RADS 4: T-001. Está sana.', 'agregó, cambió o quitó algo'],
  ])('activado: descarta «%s» y responde la plantilla', async (mala, motivo) => {
    vi.stubEnv('ASISTENTE_MODELO', '1');
    binarioFalso(mala);
    const aviso = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = await preguntar({ pregunta: PREGUNTA, autor: 'Ana (coordinación)' });
    const avisos = JSON.stringify(aviso.mock.calls);
    aviso.mockRestore();
    expect(r.status).toBe(200);
    const d = await r.json() as any;
    expect(existsSync(MARCA)).toBe(true);
    expect(Object.keys(d).sort()).toEqual(['datosUsados', 'motivo', 'motor', 'ms', 'respuesta']);
    expect(d).toMatchObject({ motor: 'sin-modelo', respuesta: PLANTILLA, motivo: `la redacción del modelo no coincide con los datos (${motivo})` });
    expect(avisos).toContain(motivo);
    expect(avisos).not.toContain(mala);
  });

  it('la bitácora guarda quién consultó, sin la pregunta ni la respuesta', async () => {
    const filas = await (await app.request('/api/bitacora?limite=5')).json() as any[];
    const c = filas.find((f) => f.tipo === 'consulta-asistente');
    expect(c).toMatchObject({ tipo: 'consulta-asistente', autor: 'Ana (coordinación)' });
    const crudo = JSON.stringify(await valkey.xrevrange('eventos', '+', '-', 'COUNT', 1));
    expect(crudo).not.toMatch(/BI-RADS|Tuxpan|T-001/);
  });

  it('muchas consultas no sacan del resumen lo que pasó hoy', async () => {
    const m = valkey.pipeline();
    for (let i = 0; i < 520; i++) m.xadd('eventos', '*', 'tipo', 'consulta-asistente', 'autor', 'Ana (coordinación)');
    await m.exec();
    // El reloj de la prueba está fijo y el del stream es el real: «hoy» es el día del stream.
    vi.setSystemTime(Number(((await valkey.xrevrange('eventos', '+', '-', 'COUNT', 1)) as [string][])[0][0].split('-')[0]));
    const d = await (await preguntar({ pregunta: '¿Qué pasó hoy?' })).json() as any;
    vi.setSystemTime(AHORA);
    expect(d.respuesta).toMatch(/registró 1 estudio/);
  });

  it('400 sin pregunta', async () => {
    expect((await preguntar({ pregunta: '' })).status).toBe(400);
  });
});
