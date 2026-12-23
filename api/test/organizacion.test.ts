// Otra organización se atiende con otro archivo, sin tocar código: identidad, textos, formulario y plazos.
import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const CARPETA = fileURLToPath(new URL('../../panel/organizaciones/', import.meta.url));
process.env.VALKEY_URL = new URL('/2', process.env.VALKEY_URL_TEST ?? 'redis://localhost:6379').href; // no escribe nada
delete process.env.ORGANIZACION; // la de por defecto
const { default: raiz, cerrar } = await import('../src/index');
const { leerOrganizacion, huellaTexto, textoFirmado, pendientesDe } = await import('../src/organizacion');
const { limiteDe } = await import('../src/reglas');
afterAll(cerrar);

const archivo = (o: unknown) => { const f = join(mkdtempSync(join(tmpdir(), 'org-')), 'o.json'); writeFileSync(f, typeof o === 'string' ? o : JSON.stringify(o)); return f; };
const leerJson = (ruta: string) => JSON.parse(readFileSync(new URL(`../../${ruta}`, import.meta.url), 'utf8'));
const buena = leerJson('panel/organizaciones/ejemplo.json');
const DEL_REPO = readdirSync(CARPETA).filter((x) => x.endsWith('.json'));

it('sin configurar nada atiende una de ejemplo, y la pantalla de entrada la lee sin sesión', async () => {
  const r = await raiz.request('/api/organizacion');
  expect(r.status).toBe(200);
  const o = await r.json() as Record<string, unknown>;
  expect(o).toMatchObject({ nombre: 'Fundación Ejemplo', estados: ['Chiapas', 'Puebla'], etiquetas: { idExterno: 'Número de registro' }, consentimiento: { ficticio: true } });
  // Solo lo del contrato: ni textos anteriores, ni plazos, ni quién los firmó.
  expect(Object.keys(o).sort()).toEqual(['colores', 'consentimiento', 'estados', 'estudios', 'etiquetas', 'formulario', 'nombre', 'reglas']);
  expect(o.reglas).toEqual({ version: '2026-12-a', validadas: false });
});

it.each(DEL_REPO)('%s es válida, su texto dice que es ficticio y sus plazos son los de siempre, sin validar', (f) => {
  const o = leerOrganizacion(join(CARPETA, f));
  expect(o.consentimiento.ficticio).toBe(true);
  // Cambiar estos valores es una decisión médica, no de código.
  expect(o.reglas).toMatchObject({ validadas: false, plazos: { prioritarioDias: 15, controlMeses: 6 } });
  expect(pendientesDe(o)).toHaveLength(2);
});

it('se elige por nombre o por ruta', () => {
  expect(leerOrganizacion('eira').nombre).toBe('EIRA');
  expect(leerOrganizacion(archivo({ ...buena, nombre: 'Otra' })).nombre).toBe('Otra');
});

const reglas = (o: object) => ({ ...buena, reglas: { ...buena.reglas, ...o } });
const consentimiento = (o: object) => ({ ...buena, consentimiento: { ...buena.consentimiento, ...o } });
it.each([
  ['no existe', '/no/existe.json'],
  ['un nombre que no está', 'no-existe'],
  ['no es JSON', archivo('{')],
  ...Object.keys(buena).filter((k) => k !== 'colores').map((k) => [`sin ${k}`, archivo({ ...buena, [k]: undefined })]),
  ['sin estados', archivo({ ...buena, estados: [] })],
  ['un campo mal escrito', archivo({ ...buena, nombreLgal: 'X' })],
  ['un campo mal escrito adentro', archivo({ ...buena, formulario: { ...buena.formulario, telefono: 'opcional' } })],
  ['un logo de otro sitio, que el panel no cargaría', archivo({ ...buena, logo: 'https://ejemplo.org/logo.png' })],
  ['un logo de otro sitio, sin protocolo', archivo({ ...buena, logo: '//ejemplo.org/logo.png' })],
  ['un color con nombre', archivo({ ...buena, colores: { primario: 'red', sobrePrimario: '#FFFFFF' } })],
  ['un botón que no se lee', archivo({ ...buena, colores: { primario: '#0B5D66', sobrePrimario: '#333333' } })],
  ['un color muy claro para texto', archivo({ ...buena, colores: { primario: '#FFD400', sobrePrimario: '#000000' } })],
  ['un estudio que no existe', archivo({ ...buena, estudios: ['resonancia'] })],
  ['un estudio repetido', archivo({ ...buena, estudios: ['mastografia', 'mastografia'] })],
  ['un consentimiento vacío', archivo(consentimiento({ parrafos: [] }))],
  ['un consentimiento que no dice si es ficticio', archivo(consentimiento({ ficticio: undefined }))],
  ['un párrafo con salto de línea, que cambiaría la huella', archivo(consentimiento({ parrafos: ['a\nb'] }))],
  ['dos textos con la misma versión', archivo(consentimiento({ version: 'ejemplo-1' }))],
  ['reglas validadas sin decir por quién', archivo(reglas({ validadas: true }))],
  ['reglas firmadas y sin validar', archivo(reglas({ validacion: { medico: 'X', cedula: '1', fecha: '2026-12-23' } }))],
  ['un plazo en cero', archivo(reglas({ plazos: { prioritarioDias: 0, controlMeses: 6 } }))],
])('no arranca con un archivo malo: %s', (_, ruta) => {
  expect(() => leerOrganizacion(ruta)).toThrow('ORGANIZACION');
});

it('acepta un logo propio o incrustado', () => {
  for (const logo of ['/panel/eira-logo.png', 'data:image/png;base64,AAAA']) expect(leerOrganizacion(archivo({ ...buena, logo })).logo).toBe(logo);
});

it('reconoce el texto firmado, vigente o anterior, por versión y huella', () => {
  const o = leerOrganizacion('ejemplo'), [anterior] = o.consentimientosAnteriores;
  const { textoDeEjemplo, validos } = leerJson('contrato/ejemplos/protocolo-1.json');
  expect(huellaTexto(textoDeEjemplo)).toBe(validos.find((v: { id: string }) => v.id === 'consentimiento').evento.consentimiento.huellaTexto);
  for (const c of [o.consentimiento, anterior]) expect(textoFirmado(o, c.version, huellaTexto(c.parrafos))).toEqual(c);
  expect(textoFirmado(o, o.consentimiento.version, huellaTexto(anterior.parrafos))).toBeNull(); // la versión de uno con el texto de otro
  expect(textoFirmado(o, 'otra', huellaTexto(anterior.parrafos))).toBeNull();
});

it('los plazos salen de la organización; firmadas las reglas, ya no hay aviso', () => {
  const o = leerOrganizacion(archivo({ ...reglas({ validadas: true, validacion: { medico: 'Dra. Ficticia', cedula: '0000000', fecha: '2026-12-23' }, plazos: { prioritarioDias: 10, controlMeses: 3 } }), consentimiento: { ...buena.consentimiento, ficticio: false } }));
  const base = Date.parse('2026-11-01T00:00:00Z');
  const limite = (plazo: '15-dias' | '6-meses') => new Date(limiteDe({ plazo, motivo: 'x' }, base, o.reglas.plazos)).toISOString().slice(0, 10);
  expect([limite('15-dias'), limite('6-meses')]).toEqual(['2026-11-11', '2027-02-01']);
  expect(pendientesDe(o)).toEqual([]);
});

describe('ninguna organización está escrita en el código', () => {
  const RAIZ = fileURLToPath(new URL('../../', import.meta.url));
  const todos = (dir: string): string[] => readdirSync(join(RAIZ, dir), { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile()).map((f) => relative(RAIZ, join(f.parentPath, f.name)));
  const archivos = [
    ...todos('api/src'), ...todos('despliegue'), ...todos('asistente/Sources'), 'asistente/Package.swift',
    ...readdirSync(join(RAIZ, 'panel')).filter((f) => /\.(js|html|css)$/.test(f)).map((f) => `panel/${f}`),
    'api/scripts/usuario.ts', ...readdirSync(join(RAIZ, 'scripts')).filter((f) => f !== 'demo-reset.sh').map((f) => `scripts/${f}`),
    'Dockerfile', 'compose.prod.yml',
  ];
  it.each(archivos)('%s', (f) => {
    // `idEira` es el nombre viejo de un campo del contrato con los teléfonos.
    const lineas = readFileSync(join(RAIZ, f), 'utf8').replaceAll('idEira', '').split('\n');
    expect(lineas.filter((l) => /eira|movimiento rosa/i.test(l))).toEqual([]);
  });
  it('tampoco sus estados en el panel', () => {
    expect(readFileSync(join(RAIZ, 'panel/app.js'), 'utf8').match(/jalisco|oaxaca|guerrero|san martín peras/gi)).toBeNull();
  });
});
