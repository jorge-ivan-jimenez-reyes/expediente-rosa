// Alta, baja y cierre de sesiones de las cuentas. Se corre en el servidor (o donde esté el Valkey):
//
//   pnpm usuario alta <login> <rol> "<Nombre completo>" [cédula]
//       rol: enfermeria | medico | coordinacion | patologia
//       Genera la contraseña y la imprime UNA vez: dásela a la persona en mano.
//       Si la cuenta ya existe, le cambia la contraseña y cierra sus sesiones.
//   pnpm usuario baja <login>          (sus sesiones dejan de valer al instante)
//   pnpm usuario cerrar-sesiones <login>   (teléfono perdido: saca todos los aparatos; la contraseña
//                                           no cambia, así que si pudo verse, haz también un alta)
//   pnpm usuario lista                 (las cuentas y cuáles están suspendidas)
//   pnpm usuario reactivar <login>     (después de restaurar un respaldo; imprime una contraseña nueva y
//                                       el rol que tenía ese día. Si ya no es su rol, haz un alta)
//   pnpm usuario reactivar --todas <código>   (el código sale en la lista: hay que verla primero, porque
//                                              ahí vuelven las bajas posteriores al respaldo)
//   pnpm usuario demo                  (cuentas de la demo local, con contraseña pública: solo en una base
//                                       vacía o que ya es de la demo; nunca en producción)
//
// VALKEY_URL dice a qué Valkey (por defecto redis://localhost:6379).
import { createHash, randomBytes } from 'node:crypto';
import Valkey from 'iovalkey';
import { cerrarSesiones, crearUsuario, darDeBaja, listarCuentas, normalizarLogin, reactivar, ROLES, type CuentaGuardada, type Rol } from '../src/sesion';

export const DEMO_CONTRASENA = 'demo-rosa-2026';
export const CUENTAS_DEMO: { login: string; rol: Rol; nombre: string; cedula?: string }[] = [
  { login: 'enfermera', rol: 'enfermeria', nombre: 'Rocío Hernández' },
  { login: 'medico', rol: 'medico', nombre: 'Dr. Martín Cruz' },
  { login: 'coordinacion', rol: 'coordinacion', nombre: 'Ana López' },
  { login: 'patologia', rol: 'patologia', nombre: 'Dra. Patricia Ruiz', cedula: '1234567' },
];

/** Cambia si cambia la lista de suspendidas: reactivar todas vale solo para la lista que se vio. */
const codigoDe = (suspendidas: CuentaGuardada[]) => createHash('sha256').update(JSON.stringify(suspendidas)).digest('hex').slice(0, 8);
const nuevaContrasena = () => randomBytes(12).toString('base64url');
const uso = () => { console.error('Uso: pnpm usuario alta <login> <rol> "<Nombre>" [cédula] | baja <login> | cerrar-sesiones <login> | lista | reactivar <login> | reactivar --todas <código> | demo'); process.exit(2); };
const [accion, ...resto] = process.argv.slice(2);
const valkey = new Valkey(process.env.VALKEY_URL ?? 'redis://localhost:6379');
try {
  if (accion === 'alta') {
    const [login, rol, nombre, cedula] = resto;
    if (!login || !nombre || !ROLES.includes(rol as Rol)) uso();
    const contrasena = nuevaContrasena();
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
  } else if (accion === 'lista') {
    const cuentas = await listarCuentas(valkey), suspendidas = cuentas.filter((c) => c.suspendida);
    for (const c of cuentas) console.log([c.login, c.rol, c.nombre, c.suspendida ? `SUSPENDIDA al restaurar (${c.suspendida})` : 'activa'].join('\t'));
    if (suspendidas.length) console.log(`\n${suspendidas.length} suspendidas. Antes de reactivar, da de baja a quien ya no deba entrar.\nUna: reactivar <login>\nTodas las de esta lista: reactivar --todas ${codigoDe(suspendidas)}`);
  } else if (accion === 'reactivar') {
    const [login, codigo] = resto;
    if (!login) uso();
    let logins = [login];
    if (login === '--todas') {
      const suspendidas = (await listarCuentas(valkey)).filter((c) => c.suspendida);
      if (codigo !== codigoDe(suspendidas)) throw new Error('primero mira la lista y usa el código que sale ahí; si la lista cambió, el código también');
      logins = suspendidas.map((c) => c.login);
    }
    const rol = new Map((await listarCuentas(valkey)).map((c) => [c.login, c.rol]));
    for (const l of logins) {
      const contrasena = nuevaContrasena();
      if (await reactivar(valkey, l, contrasena)) console.log(`Cuenta ${l} (${rol.get(normalizarLogin(l))}) reactivada. Contraseña, solo se muestra esta vez: ${contrasena}`);
      else { console.error(`La cuenta ${l} no existe o no está suspendida.`); process.exitCode = 1; }
    }
  } else if (accion === 'demo') {
    if (process.env.NODE_ENV === 'production') throw new Error('las cuentas de la demo no se crean en producción');
    // Una VALKEY_URL equivocada dejaría entrar a cualquiera a los expedientes de otra base.
    const cuentas = await listarCuentas(valkey), ajenas = cuentas.filter((c) => !CUENTAS_DEMO.some((d) => d.login === c.login && d.nombre === c.nombre));
    if (ajenas.length || (!cuentas.length && await valkey.exists('pacientes'))) throw new Error('esa base no es de la demo: ya tiene otras cuentas o pacientes. No se tocó nada');
    for (const c of CUENTAS_DEMO) await crearUsuario(valkey, { ...c, contrasena: DEMO_CONTRASENA });
    console.log(`Cuentas de la demo: ${CUENTAS_DEMO.map((c) => c.login).join(', ')} · contraseña ${DEMO_CONTRASENA}`);
  } else uso();
} finally {
  await valkey.quit();
}
