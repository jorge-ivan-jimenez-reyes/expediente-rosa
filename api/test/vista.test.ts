// Las dos reglas puras de los permisos: qué ve cada rol y qué se acepta de un teléfono. Sin Valkey.
import { describe, it, expect } from 'vitest';
import { vista } from '../src/vista';
import { ajustarEstudio, type TEstudio } from '../src/estudio';

const estudio = (o: Partial<TEstudio> = {}): TEstudio => ({ id: 'e-1', pacienteId: 'p-1', tipo: 'papanicolaou', fecha: '2026-11-21', resultado: 'pendiente', registradoPor: 'med-1', ...o });
const completo = {
  ...estudio({ resultado: 'anormal', clasificacion: 'HSIL', conducta: 'referencia', nota: 'nota', etapa: 'interpretado', visitaId: 'v-1' }),
  interpretadoPor: 'Dra. P', interpretadoEn: '2026-11-22', cedula: '123', declarado: { resultado: 'normal' }, campoNuevo: 'x',
};
const paciente = {
  id: 'p-1', folio: 'F-1', nombre: 'Ana', apellidoPaterno: 'Robles', apellidoMaterno: 'Díaz', nacimiento: '1980-06-15', comunidad: 'Tuxpan', municipio: 'Tuxpan, Jalisco',
  consentimiento: '2026-11-21', consentimientoVersion: 'demo-1', firmaGuardada: true, creadaPor: 'enf-1', creada: '2026-11-21', version: 1, campoNuevo: 'x',
  estudios: [completo, { ...completo, id: 'e-2', tipo: 'mastografia' }], visitas: [{ id: 'v-1', pacienteId: 'p-1', fecha: '2026-11-21', comunidad: 'Tuxpan', registradaPor: 'enf-1' }],
};

describe('vista por rol', () => {
  it('enfermería: la ficha y las visitas, y de cada estudio solo en qué paso va', () => {
    const { campoNuevo: _, estudios: __, ...ficha } = paciente;
    const base = { pacienteId: 'p-1', fecha: '2026-11-21', registradoPor: 'med-1', visitaId: 'v-1', etapa: 'interpretado' };
    expect(vista('enfermeria', 'paciente', paciente)).toEqual({ ...ficha, estudios: [{ id: 'e-1', tipo: 'papanicolaou', ...base }, { id: 'e-2', tipo: 'mastografia', ...base }] });
  });

  it('patología: identificación, edad calculada y solo papanicolaous, sin lo declarado ni campos nuevos', () => {
    const { declarado: _, campoNuevo: __, ...pap } = completo;
    expect(vista('patologia', 'paciente', paciente, '2026-06-14')).toEqual({
      id: 'p-1', folio: 'F-1', nombre: 'Ana', apellidoPaterno: 'Robles', apellidoMaterno: 'Díaz', edad: 45, comunidad: 'Tuxpan', estudios: [pap],
    });
    expect(vista('patologia', 'paciente', paciente, '2026-06-15')).toMatchObject({ edad: 46 });
    // La edad que se muestra es la de hoy: manda la fecha de nacimiento y, si no hay, la registrada más los años que pasaron.
    expect(vista('patologia', 'paciente', { ...paciente, edad: 50, edadEn: '2026-06-15' }, '2026-06-15')).toMatchObject({ edad: 46 });
    const { nacimiento: ___, ...sinFecha } = paciente;
    const vieja = vista('patologia', 'paciente', { ...sinFecha, edad: 50, edadEn: '2026-06-15' }, '2028-06-15');
    expect(vieja.edad).toBe(52);
    expect(vieja).not.toHaveProperty('edadEn');
    expect(vista('patologia', 'paciente', { id: 'p-1' })).toEqual({ id: 'p-1' });
  });

  it('médico y coordinación reciben todo', () => {
    for (const rol of ['medico', 'coordinacion'] as const) expect(vista(rol, 'paciente', paciente)).toEqual(paciente);
  });

  it('el aviso en vivo y el conteo no le dicen a enfermería si algo salió anormal', () => {
    const conteo = { comunidad: 'tuxpan', dia: '2026-11-21', altas: 1, estudios: 2, porTipo: { papanicolaou: 2 }, anormales: 1, duplicados: 0 };
    const aviso = { tipo: 'estudio', pacienteId: 'p-1', estudio: 'mastografia', resultado: 'anormal', conteo };
    const { anormales: _, ...sinAnormales } = conteo;
    expect(vista('enfermeria', 'aviso', aviso)).toEqual({ tipo: 'estudio', pacienteId: 'p-1', estudio: 'mastografia', conteo: sinAnormales });
    expect(vista('coordinacion', 'aviso', aviso)).toEqual(aviso);
  });
});

describe('lo que se acepta de un teléfono', () => {
  const afirmado = { resultado: 'anormal', clasificacion: 'HSIL', conducta: 'referencia', nota: 'nota' } as const;

  it.each(['interpretado', 'avisado'] as const)('papanicolaou %s subido por enfermería: a la cola, y lo que decía queda en declarado', (etapa) => {
    expect(ajustarEstudio('enfermeria', estudio({ ...afirmado, etapa }))).toEqual({ ...estudio(), etapa: 'en-laboratorio', declarado: { ...afirmado, etapa } });
  });

  it('basta con uno de esos datos para que cuente como declarado', () => {
    for (const uno of [{ resultado: 'normal' }, { clasificacion: 'NILM' }, { conducta: 'referencia' }, { etapa: 'interpretado' }] as const) {
      expect(ajustarEstudio('enfermeria', estudio({ ...uno, nota: 'n' }))).toEqual({ ...estudio(), etapa: 'en-laboratorio', declarado: { ...uno, nota: 'n' } });
    }
  });

  it('una nota sola se queda donde está, y la etapa siempre es en laboratorio', () => {
    expect(ajustarEstudio('enfermeria', estudio({ nota: 'n' }))).toEqual({ ...estudio({ nota: 'n' }), etapa: 'en-laboratorio' });
    expect(ajustarEstudio('enfermeria', estudio({ etapa: 'tomado' }))).toEqual({ ...estudio(), etapa: 'en-laboratorio' });
  });

  it('nadie guarda «avisado»: la etapa se deduce y lo declarado queda aparte', () => {
    for (const rol of ['enfermeria', 'medico', 'coordinacion'] as const) for (const tipo of ['mastografia', 'ultrasonido', 'exploracion', 'papanicolaou'] as const) for (const resultado of ['pendiente', 'normal', 'anormal'] as const) {
      const r = ajustarEstudio(rol, estudio({ tipo, resultado, etapa: 'avisado' }));
      const enfermeriaPap = rol === 'enfermeria' && tipo === 'papanicolaou';
      expect(r.etapa, `${rol} ${tipo} ${resultado}`).toBe(resultado !== 'pendiente' && !enfermeriaPap ? 'interpretado' : tipo === 'papanicolaou' ? 'en-laboratorio' : 'tomado');
      expect(r.declarado?.etapa).toBe('avisado');
    }
  });

  it('papanicolaou de médico: con resultado se acepta; interpretado sin resultado va a la cola', () => {
    const papel = estudio({ resultado: 'anormal', clasificacion: 'HSIL' });
    expect(ajustarEstudio('medico', papel)).toEqual({ ...papel, etapa: 'interpretado' });
    expect(ajustarEstudio('medico', estudio({ etapa: 'interpretado' }))).toMatchObject({ resultado: 'pendiente', etapa: 'en-laboratorio' });
  });

  it('una mastografía con resultado subida por enfermería se acepta igual que hoy', () => {
    const masto = estudio({ tipo: 'mastografia', resultado: 'anormal', clasificacion: 'BI-RADS 4', conducta: 'referencia', nota: 'n' });
    expect(ajustarEstudio('enfermeria', masto)).toEqual({ ...masto, etapa: 'interpretado' });
  });
});
