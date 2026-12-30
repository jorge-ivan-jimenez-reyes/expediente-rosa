// Alta, baja y cierre de sesiones de las cuentas. Se corre en el servidor (o donde esté el Valkey):
//
//   pnpm usuario alta <login> <rol> "<Nombre completo>" [cédula]
//       rol: enfermeria | medico | coordinacion | patologia
//       Genera la contraseña y la imprime UNA vez: dásela a la persona en mano.
//       Si la cuenta ya existe, le cambia la contraseña y cierra sus sesiones.
//   pnpm usuario baja <login>          (sus sesiones dejan de valer al instante)
//   pnpm usuario cerrar-sesiones <login>   (teléfono perdido: saca todos los aparatos; la contraseña
//                                           no cambia, así que si pudo verse, haz también un alta)
//   pnpm usuario comunidades <login> "<Comunidad>" ["<Otra>" …]   (solo entra a las pacientes de esas;
//                                           aplica en su siguiente petición. Coordinación siempre ve todo)
//   pnpm usuario comunidades <login> --todas   (le da todas a propósito)
//   pnpm usuario comunidades <login> --ninguna (quita la asignación: no ve a ninguna paciente)
//       Una cuenta nueva que no es de coordinación nace sin comunidades y no ve nada hasta que se le asignan.
//   pnpm usuario lista                 (las cuentas y cuáles están suspendidas)
//   pnpm usuario reactivar <login>     (después de restaurar un respaldo; imprime una contraseña nueva y
//                                       el rol que tenía ese día. Si ya no es su rol, haz un alta)
//   pnpm usuario reactivar --todas <código>   (el código sale en la lista: hay que verla primero, porque
//                                              ahí vuelven las bajas posteriores al respaldo)
//   pnpm usuario demo                  (cuentas de la demo local, con contraseña pública: solo en una base
//                                       vacía o que ya es de la demo; nunca en producción)
//   pnpm usuario importar [--revisar] < archivo
//                                      (cuentas de un servidor de demostración con contraseñas que se
//                                       conservan: una por línea, «login rol contraseña [Nombre completo]».
//                                       Solo en una base de demostración: vacía, o con la marca que deja
//                                       este mismo comando (demo:marca) y sin una sola cuenta que no esté
//                                       en el archivo con ese rol y esa contraseña. Y sin pacientes.
//                                       No imprime contraseñas. --revisar revisa lo mismo, menos las
//                                       pacientes, y no escribe nada)
//
// VALKEY_URL dice a qué Valkey (por defecto redis://localhost:6379).
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Valkey from 'iovalkey';
import { asignarComunidades, cerrarSesiones, crearUsuario, darDeBaja, listarCuentas, normalizarLogin, reactivar, ROLES, tieneContrasena, type CuentaGuardada, type Rol } from '../src/sesion';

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
/** La deja `importar` al sembrar un servidor de demostración; scripts/demo-prod-reset.sh no borra una base con datos que no la traiga. */
const MARCA_DEMO = 'demo:marca';
/** Como con_datos de scripts/respaldo-comun.sh: las marcas migracion:* y la época no cuentan, la API las escribe sola. */
const conDatos = async () => {
  let cursor = '0';
  do {
    const [sigue, lote] = await valkey.scan(cursor, 'COUNT', 1000);
    if (lote.some((k) => !k.startsWith('migracion:') && k !== 'epoca')) return true;
    cursor = sigue;
  } while (cursor !== '0');
  return false;
};
const SIN_COMUNIDADES = 'SIN COMUNIDADES: no ve pacientes';
const alcanceDe = (c: CuentaGuardada) => c.rol === 'coordinacion' ? 'comunidades: todas (coordinación)'
  : c.comunidades === 'todas' ? 'comunidades: todas' : c.comunidades?.length ? `comunidades: ${c.comunidades.join(', ')}` : SIN_COMUNIDADES;
const uso = () => { console.error('Uso: pnpm usuario alta <login> <rol> "<Nombre>" [cédula] | baja <login> | cerrar-sesiones <login> | comunidades <login> <Comunidad…|--todas|--ninguna> | lista | reactivar <login> | reactivar --todas <código> | demo | importar [--revisar] < archivo'); process.exit(2); };
const [accion, ...resto] = process.argv.slice(2);
const valkey = new Valkey(process.env.VALKEY_URL ?? 'redis://localhost:6379');
try {
  if (accion === 'alta') {
    const [login, rol, nombre, cedula] = resto;
    if (!login || !nombre || !ROLES.includes(rol as Rol)) uso();
    const contrasena = nuevaContrasena();
    await crearUsuario(valkey, { login, rol: rol as Rol, nombre, cedula, contrasena });
    const guardada = (await listarCuentas(valkey)).find((c) => c.login === normalizarLogin(login));
    // Una sola línea que termina en la contraseña: hay guiones que la leen de ahí.
    const aviso = guardada && alcanceDe(guardada) === SIN_COMUNIDADES ? ` Todavía no ve a ninguna paciente: asígnale sus comunidades con «comunidades ${login} …».` : '';
    console.log(`Cuenta ${login} (${rol}) lista.${aviso} Contraseña, solo se muestra esta vez: ${contrasena}`);
  } else if (accion === 'baja') {
    if (!resto[0]) uso();
    await darDeBaja(valkey, resto[0]);
    console.log(`Cuenta ${resto[0]} dada de baja.`);
  } else if (accion === 'cerrar-sesiones') {
    if (!resto[0]) uso();
    if (await cerrarSesiones(valkey, resto[0])) console.log(`Sesiones de ${resto[0]} cerradas en todos los aparatos.`);
    else { console.error(`No existe la cuenta ${resto[0]}.`); process.exitCode = 1; }
  } else if (accion === 'comunidades') {
    const [login, ...comunidades] = resto;
    if (!login || !comunidades.length) uso();
    const sola = comunidades.length === 1 ? comunidades[0] : '', todas = sola === '--todas', ninguna = sola === '--ninguna';
    if (!todas && !ninguna && comunidades.some((c) => c.startsWith('--'))) uso();
    if (await asignarComunidades(valkey, login, todas ? 'todas' : ninguna ? null : comunidades)) console.log(todas ? `La cuenta ${login} entra a todas las comunidades.` : ninguna ? `La cuenta ${login} ya no entra a ninguna comunidad.` : `La cuenta ${login} solo entra a: ${comunidades.join(', ')}.`);
    else { console.error(`No existe la cuenta ${login}.`); process.exitCode = 1; }
  } else if (accion === 'lista') {
    const cuentas = await listarCuentas(valkey), suspendidas = cuentas.filter((c) => c.suspendida);
    for (const c of cuentas) console.log([c.login, c.rol, c.nombre, c.suspendida ? `SUSPENDIDA al restaurar (${c.suspendida})` : 'activa', alcanceDe(c)].join('\t'));
    const sin = cuentas.filter((c) => alcanceDe(c) === SIN_COMUNIDADES);
    if (sin.length) console.log(`\n${sin.length} sin comunidades: no ven a ninguna paciente. Asígnales las suyas: comunidades <login> "<Comunidad>" … (o --todas).`);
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
    for (const c of CUENTAS_DEMO) {
      await crearUsuario(valkey, { ...c, contrasena: DEMO_CONTRASENA });
      // La demo es de una sola brigada que recorre todas las comunidades del sembrado: se le da a propósito.
      if (c.rol !== 'coordinacion') await asignarComunidades(valkey, c.login, 'todas', 'demo');
    }
    console.log(`Cuentas de la demo: ${CUENTAS_DEMO.map((c) => c.login).join(', ')} · contraseña ${DEMO_CONTRASENA}`);
  } else if (accion === 'importar') {
    const revisar = resto[0] === '--revisar';
    const lineas = readFileSync(0, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    const nuevas = lineas.map((l) => {
      const [login, rol, contrasena, ...nombre] = l.split(/\s+/), conocida = CUENTAS_DEMO.find((d) => d.login === normalizarLogin(login));
      // El mensaje no repite la línea: trae la contraseña.
      if (!ROLES.includes(rol as Rol)) throw new Error(`la cuenta ${login} trae un rol desconocido; cada línea es «login rol contraseña [Nombre]»`);
      if ((contrasena ?? '').length < 10) throw new Error(`la contraseña de ${login} necesita al menos 10 caracteres`);
      return { login: normalizarLogin(login), rol: rol as Rol, contrasena, nombre: nombre.join(' ') || conocida?.nombre || `Cuenta de demostración (${rol})`, cedula: conocida?.rol === rol ? conocida.cedula : undefined };
    });
    if (!nuevas.length) throw new Error('el archivo no trae ninguna cuenta');
    if (new Set(nuevas.map((n) => n.login)).size !== nuevas.length) throw new Error('el archivo repite una cuenta');
    // Con una base equivocada, estas contraseñas abrirían los expedientes de alguien más, y el reinicio la borraría.
    // Que los logins coincidan no basta: una clínica de verdad puede llamar a sus cuentas igual. Se exige
    // lo que una base real no tiene por accidente: la marca que deja este comando al sembrar y, en cada
    // cuenta que ya existe, el rol y la contraseña del archivo. Sin marca solo pasa una base vacía.
    const cuentas = await listarCuentas(valkey);
    const ajenas = cuentas.filter((c) => !nuevas.some((n) => n.login === c.login));
    if (ajenas.length) throw new Error(`esa base tiene cuentas que no están en el archivo (${ajenas.map((c) => c.login).join(', ')}): no es de demostración. No se tocó nada`);
    if (!await valkey.exists(MARCA_DEMO) && await conDatos()) throw new Error(`esa base tiene datos y no trae la marca de demostración (${MARCA_DEMO}): no la sembró el reinicio. No se tocó nada`);
    for (const c of cuentas) {
      const n = nuevas.find((x) => x.login === c.login)!;
      if (c.rol !== n.rol || c.suspendida || !await tieneContrasena(valkey, c.login, n.contrasena)) throw new Error(`la cuenta ${c.login} de esa base no tiene el rol o la contraseña del archivo: no es de demostración. No se tocó nada`);
    }
    if (revisar) console.log(`${nuevas.length} cuentas bien escritas; la base es de demostración.`);
    else {
      if (await valkey.exists('pacientes')) throw new Error('esa base ya tiene pacientes. No se tocó nada');
      // La marca va antes: si esto se corta a la mitad, la siguiente corrida todavía reconoce la base.
      await valkey.set(MARCA_DEMO, new Date().toISOString());
      for (const n of nuevas) {
        await crearUsuario(valkey, n);
        // Como en `demo`: datos ficticios que cualquiera prueba. Sin esto solo coordinación vería a las pacientes sembradas.
        if (n.rol !== 'coordinacion') await asignarComunidades(valkey, n.login, 'todas', 'demo');
      }
      console.log(`Cuentas: ${nuevas.map((n) => n.login).join(', ')}`);
    }
  } else uso();
} finally {
  await valkey.quit();
}
