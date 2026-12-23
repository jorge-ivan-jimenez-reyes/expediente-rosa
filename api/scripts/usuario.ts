// Alta, baja y cierre de sesiones de las cuentas. Se corre en el servidor (o donde esté el Valkey):
//
//   pnpm usuario alta <login> <rol> "<Nombre completo>" [cédula]
//       rol: enfermeria | medico | coordinacion | patologia
//       Genera la contraseña y la imprime UNA vez: dásela a la persona en mano.
//       Si la cuenta ya existe, le cambia la contraseña y cierra sus sesiones.
//   pnpm usuario baja <login>          (sus sesiones dejan de valer al instante)
//   pnpm usuario cerrar-sesiones <login>   (teléfono perdido: saca todos los aparatos; la contraseña
//                                           no cambia, así que si pudo verse, haz también un alta)
//   pnpm usuario demo                  (cuentas de la demo local; nunca en producción)
//
// VALKEY_URL dice a qué Valkey (por defecto redis://localhost:6379).
import { randomBytes } from 'node:crypto';
import Valkey from 'iovalkey';
import { cerrarSesiones, crearUsuario, darDeBaja, ROLES, type Rol } from '../src/sesion';

export const DEMO_CONTRASENA = 'demo-eira-2026';
export const CUENTAS_DEMO: { login: string; rol: Rol; nombre: string; cedula?: string }[] = [
  { login: 'enfermera', rol: 'enfermeria', nombre: 'Rocío Hernández' },
  { login: 'medico', rol: 'medico', nombre: 'Dr. Martín Cruz' },
  { login: 'coordinacion', rol: 'coordinacion', nombre: 'Ana López' },
  { login: 'patologia', rol: 'patologia', nombre: 'Dra. Patricia Ruiz', cedula: '1234567' },
];

const uso = () => { console.error('Uso: pnpm usuario alta <login> <rol> "<Nombre>" [cédula] | baja <login> | cerrar-sesiones <login> | demo'); process.exit(2); };
const [accion, ...resto] = process.argv.slice(2);
const valkey = new Valkey(process.env.VALKEY_URL ?? 'redis://localhost:6379');
try {
  if (accion === 'alta') {
    const [login, rol, nombre, cedula] = resto;
    if (!login || !nombre || !ROLES.includes(rol as Rol)) uso();
    const contrasena = randomBytes(12).toString('base64url');
    await crearUsuario(valkey, { login, rol: rol as Rol, nombre, cedula, contrasena });
    console.log(`Cuenta ${login} (${rol}) lista. Contraseña, solo se muestra esta vez: ${contrasena}`);
  } else if (accion === 'baja') {
    if (!resto[0]) uso();
    await darDeBaja(valkey, resto[0]);
    console.log(`Cuenta ${resto[0]} dada de baja.`);
  } else if (accion === 'cerrar-sesiones') {
    if (!resto[0]) uso();
    if (await cerrarSesiones(valkey, resto[0])) console.log(`Sesiones de ${resto[0]} cerradas en todos los aparatos.`);
    else { console.error(`No existe la cuenta ${resto[0]}.`); process.exitCode = 1; }
  } else if (accion === 'demo') {
    if (process.env.NODE_ENV === 'production') throw new Error('las cuentas de la demo no se crean en producción');
    for (const c of CUENTAS_DEMO) await crearUsuario(valkey, { ...c, contrasena: DEMO_CONTRASENA });
    console.log(`Cuentas de la demo: ${CUENTAS_DEMO.map((c) => c.login).join(', ')} · contraseña ${DEMO_CONTRASENA}`);
  } else uso();
} finally {
  await valkey.quit();
}
