// Panel web de Expediente Rosa. HTML + CSS + JS sin build ni dependencias.
// Habla con /api/... (mismo origen). Los datos de panel/datos-ejemplo.js solo salen con ?demo=1;
// si la API falla, el panel lo dice y nunca los usa de respaldo.
(function () {
  'use strict';

  // ---------- Utilidades ----------
  const $ = (s, r = document) => r.querySelector(s);
  function h(tag, attrs, ...hijos) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'html') el.innerHTML = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of hijos.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : String(c));
    return el;
  }
  const SVGNS = 'http://www.w3.org/2000/svg';
  function s(tag, attrs, ...hijos) {
    const el = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v);
    }
    for (const c of hijos.flat()) if (c != null) el.append(c.nodeType ? c : document.createTextNode(String(c)));
    return el;
  }
  const ICONOS = {
    normal: '<circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M4.8 8.2l2.1 2.1 4.3-4.6" fill="none" stroke="var(--superficie)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
    anormal: '<path d="M8 1.2l7.2 12.6H.8z" fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/><path d="M8 6v3.6" stroke="var(--superficie)" stroke-width="1.6" stroke-linecap="round"/><circle cx="8" cy="11.8" r="0.95" fill="var(--superficie)"/>',
    pendiente: '<circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M8 4.4V8l2.4 1.6" fill="none" stroke="var(--superficie)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  };
  const icono = (tipo, extra = '') => {
    const el = document.createElementNS(SVGNS, 'svg');
    el.setAttribute('viewBox', '0 0 16 16');
    el.setAttribute('class', `icono estado-${tipo} ${extra}`);
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = ICONOS[tipo];
    return el;
  };
  const fmt = new Intl.NumberFormat('es-MX');
  const n = (x) => fmt.format(x ?? 0);
  const TZ = 'America/Mexico_City';
  // Una fecha que no se puede leer (vacía, mal escrita, de otro tipo) se dice; nunca tumba la vista.
  const FECHA_MALA = 'fecha inválida';
  const cadena = (v) => (typeof v === 'string' ? v : '');
  const soloDia = (v) => /^\d{4}-\d{2}-\d{2}$/.test(cadena(v));
  const fechaDe = (v) => {
    const d = v instanceof Date ? v : cadena(v) ? new Date(soloDia(v) ? v + 'T12:00:00-06:00' : v) : null;
    return d && !Number.isNaN(d.getTime()) ? d : null;
  };
  const conFecha = (v, opciones, local = 'es-MX') => {
    const d = fechaDe(v);
    return d ? new Intl.DateTimeFormat(local, { ...opciones, timeZone: TZ }).format(d) : FECHA_MALA;
  };
  const fechaCorta = (iso) => conFecha(iso, { day: 'numeric', month: 'short' }).replace('.', '');
  const hora = (iso) => conFecha(iso, { hour: '2-digit', minute: '2-digit', hour12: false });
  const diaDe = (iso) => conFecha(iso, {}, 'en-CA');
  function cuando(iso) {
    if (!fechaDe(iso)) return FECHA_MALA;
    const d = diaDe(iso), hoy = diaDe(new Date().toISOString());
    const ayer = diaDe(new Date(Date.now() - 86400000).toISOString());
    if (d === hoy) return `hoy, ${hora(iso)}`;
    if (d === ayer) return `ayer, ${hora(iso)}`;
    return `${fechaCorta(iso)}, ${hora(iso)}`;
  }
  const nombreCompleto = (p) => [p.nombre, p.apellidoPaterno, p.apellidoMaterno].filter(Boolean).join(' ') || p.apellidos || '';
  const edadDe = (nac) => {
    if (!fechaDe(cadena(nac).slice(0, 10))) return null;
    const [a, m, d] = nac.slice(0, 10).split('-').map(Number), hoy = new Date();
    return hoy.getFullYear() - a - ((hoy.getMonth() + 1 < m || (hoy.getMonth() + 1 === m && hoy.getDate() < d)) ? 1 : 0);
  };
  const comunidadDe = (c) => cadena(c).trim() || 'Sin comunidad';
  const plural = (k, uno, varios) => `${n(k)} ${k === 1 ? uno : varios}`;
  const ABREVIADO = { mastografia: 'mast.', ultrasonido: 'ultr.', papanicolaou: 'pap.', exploracion: 'expl.' };
  const TIPO_ESTUDIO = { mastografia: 'Mastografía', ultrasonido: 'Ultrasonido', papanicolaou: 'Papanicolaou', exploracion: 'Exploración' };
  // Identidad, etiquetas, formulario, estudios y reglas de la organización: GET /api/organizacion.
  // Mientras no se sepa, las reglas cuentan como sin validar.
  let org = { nombre: '', estados: [], etiquetas: { idExterno: 'Número externo' }, formulario: {}, estudios: Object.keys(TIPO_ESTUDIO), consentimiento: null, reglas: { validadas: false } };
  function usarOrganizacion(o) {
    org = { ...org, ...o };
    // En medio de una frase va con minúscula, salvo que empiece con siglas («NSS»).
    const nombre = org.etiquetas.idExterno;
    CAMPOS.idExterno = CAMPOS.idEira = /^\p{Lu}(?!\p{Lu})/u.test(nombre) ? nombre[0].toLowerCase() + nombre.slice(1) : nombre;
    if (org.colores) {
      const raiz = document.documentElement;
      raiz.dataset.colores = '';
      raiz.style.setProperty('--org-primario', org.colores.primario);
      raiz.style.setProperty('--org-sobre', org.colores.sobrePrimario);
    }
  }
  const captura = (tipo) => org.estudios.includes(tipo);
  const logoOrg = (alto, alt) => (org.logo ? h('img', { src: org.logo, alt, height: String(alto) }) : null);
  const reducido = matchMedia('(prefers-reduced-motion: reduce)');
  // Mascota (panel/mascota.js). Decorativa; si el archivo no cargó, el panel sigue igual.
  const mascota = (estado, opciones) => (window.Mascota ? window.Mascota.crear(estado, opciones) : null);
  const vacioConMascota = (titulo, texto, ...extra) => h('div', { class: 'vacio-vista' },
    mascota('reposo', { tamano: 64 }), h('b', {}, titulo), h('p', {}, texto), ...extra);

  // ---------- Cuenta ----------
  // La sesión vive en una cookie HttpOnly que pone la API al entrar; aquí solo se guarda en
  // memoria quién es (nombre, rol y cédula salen de la cuenta, no de lo que se escriba).
  // `undefined` = todavía no se sabe; `null` = hay que entrar.
  let usuario;
  const PANEL_ROLES = ['coordinacion', 'patologia'];

  // ---------- API ----------
  const DEMO = new URLSearchParams(location.search).get('demo') === '1';
  let ejemploListo = null;
  function cargarEjemplo() {
    return (ejemploListo ??= new Promise((ok, mal) => {
      if (window.DatosEjemplo) return ok(window.DatosEjemplo);
      const sc = h('script', { src: '/panel/datos-ejemplo.js' });
      sc.onload = () => ok(window.DatosEjemplo);
      sc.onerror = () => mal(new Error('No se pudieron cargar los datos de ejemplo.'));
      document.head.append(sc);
    }));
  }
  // 404 "de ruta" (Hono responde texto plano) vs. 404 de recurso (JSON con error).
  const esRutaFaltante = (res) => res.status === 404 && !(res.headers.get('content-type') || '').includes('json');

  const llamar = (ruta, metodo, cuerpo) => fetch(ruta, {
    method: metodo,
    // La cookie es de todo el navegador: así el servidor rechaza lo de una pestaña abierta con otra cuenta.
    headers: { ...(cuerpo ? { 'content-type': 'application/json' } : {}), ...(usuario ? { 'x-cuenta': usuario.login } : {}) },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  async function pedir(ruta, { metodo = 'GET', cuerpo } = {}) {
    if (DEMO) {
      const r = (await cargarEjemplo()).responder(metodo, ruta, cuerpo);
      return { ok: r.status < 300, status: r.status, datos: r.datos };
    }
    try {
      let res = await llamar(ruta, metodo, cuerpo);
      // La sesión venció a medio trabajo: pide la contraseña sin perder la pantalla y reintenta una vez.
      if (res.status === 401 && usuario && await volverAEntrar()) res = await llamar(ruta, metodo, cuerpo);
      // Una ruta que no existe no es lo mismo que un registro que ya no está (404 con JSON).
      if (esRutaFaltante(res)) return { ok: false, status: 501, datos: null };
      let datos = null;
      try { datos = await res.json(); } catch { /* sin cuerpo */ }
      return { ok: res.ok, status: res.status, datos };
    } catch {
      return { ok: false, status: 0, datos: null };
    }
  }
  const porque = (r) => (r.status === 0 ? 'no hay conexión con el servidor' : r.status === 501 ? 'el servidor no tiene esta función' : `el servidor respondió ${r.status}`);
  const conQuery = (base, q) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v) p.set(k, v);
    const t = p.toString();
    return t ? `${base}?${t}` : base;
  };

  // ---------- Avisos ----------
  function avisar(texto, { tipo = 'normal', detalle, largo = false } = {}) {
    const caja = $('#avisos');
    const el = h('div', { class: `aviso ${tipo}` }, icono(tipo === 'error' ? 'anormal' : tipo), h('p', {}, texto, detalle ? h('small', {}, detalle) : null));
    caja.append(el);
    setTimeout(() => { el.classList.add('fuera'); setTimeout(() => el.remove(), 220); }, largo ? 15000 : 5200);
  }

  // Quita un elemento de una lista con una salida corta.
  function sacar(el) {
    return new Promise((listo) => {
      if (!el || reducido.matches) { el?.remove(); return listo(); }
      const alto = el.getBoundingClientRect().height;
      el.style.height = alto + 'px';
      el.classList.add('saliendo');
      setTimeout(() => {
        el.style.transition = 'height 180ms cubic-bezier(0.25,1,0.5,1)';
        el.style.height = '0px';
        setTimeout(() => { el.remove(); listo(); }, 190);
      }, 200);
    });
  }

  // ---------- Rutas ----------
  const VISTAS_COORD = [
    { id: 'tablero', titulo: 'Tablero' },
    { id: 'jornadas', titulo: 'Jornadas' },
    { id: 'seguimiento', titulo: 'Seguimiento' },
    { id: 'conflictos', titulo: 'Conflictos' },
    { id: 'bitacora', titulo: 'Bitácora' },
    { id: 'asistente', titulo: 'Asistente' },
  ];
  const VISTAS_PATO = [{ id: 'patologia', titulo: 'Por interpretar' }];
  const vistasDe = (u) => (u?.rol === 'patologia' ? VISTAS_PATO : VISTAS_COORD);

  function rutaActual() {
    const [ruta, query] = location.hash.replace(/^#\/?/, '').split('?');
    return { ruta: ruta || '', q: Object.fromEntries(new URLSearchParams(query || '')) };
  }
  // `reemplazar`: una redirección no deja entrada en el historial (si no, «atrás» regresa a ella y rebota).
  function ir(ruta, q = {}, { reemplazar = false } = {}) {
    const destino = '#/' + conQuery(ruta, q);
    if (location.hash === destino) mostrar(); else if (reemplazar) location.replace(destino); else location.hash = destino;
  }

  // Al cambiar de pantalla el foco pasa al título (o al contenido), salvo que la vista ya lo haya puesto en un campo.
  function enfocarVista(vista) {
    const actual = document.activeElement;
    if (actual && actual !== document.body && actual.isConnected && !actual.classList.contains('saltar')) return;
    const titulo = vista.querySelector('h1');
    if (titulo) titulo.setAttribute('tabindex', '-1');
    (titulo || vista).focus({ preventScroll: true });
  }

  let limpiar = () => {}, turno = 0, rutaVista = null;
  async function mostrar() {
    limpiar(); limpiar = () => {};
    const yo = ++turno;
    const { ruta, q } = rutaActual();
    const vista = $('#vista');
    vista.removeAttribute('aria-busy');
    if (usuario === undefined && !await leerSesion()) { pintarBarra(null); limpiar = vistaSinServidor(vista); return; }
    if (!usuario) { pintarBarra(null); return vistaEntrada(vista); }
    const permitidas = vistasDe(usuario).map((v) => v.id);
    // Coordinación llega a Patología solo desde un folio del asistente, en solo lectura.
    // A un expediente se llega desde un conflicto, el seguimiento o la bitácora.
    if (usuario.rol !== 'patologia') permitidas.push('patologia', 'expediente');
    if (!permitidas.includes(ruta)) return ir(permitidas[0], {}, { reemplazar: true });
    pintarBarra(ruta);
    vista.replaceChildren();
    const VISTAS = { tablero: vistaTablero, jornadas: vistaJornadas, patologia: vistaPatologia, seguimiento: vistaSeguimiento, bitacora: vistaBitacora, conflictos: vistaConflictos, expediente: vistaExpediente, asistente: vistaAsistente };
    vista.setAttribute('aria-busy', 'true');
    try {
      // La vista pone su título antes de pedir datos: el foco pasa ahí sin esperar a la API.
      const pendiente = VISTAS[ruta](vista, q);
      if (ruta !== rutaVista) enfocarVista(vista);
      rutaVista = ruta;
      const fin = await pendiente;
      if (yo !== turno) { fin?.(); return; }
      limpiar = fin || limpiar;
    } catch (e) {
      // Un dato que nadie esperaba no deja la pantalla en «Cargando…»: se dice y se puede reintentar.
      console.error(e);
      if (yo !== turno) return;
      vista.querySelectorAll('.cargando, .hueso').forEach((x) => x.remove());
      vista.append(h('section', { class: 'panel' }, h('p', { class: 'error', role: 'alert' }, 'Esta pantalla no se pudo mostrar completa: llegó un dato que el panel no supo leer. '),
        h('button', { class: 'boton secundario chico', type: 'button', onclick: mostrar }, 'Reintentar')));
    } finally {
      if (yo === turno) vista.removeAttribute('aria-busy');
    }
    if (yo === turno && (ruta === 'tablero' || ruta === 'bitacora')) vista.append(botonPreguntar(q));
  }

  function pintarBarra(ruta) {
    const barra = $('#barra'), reglas = $('#reglas');
    reglas.hidden = org.reglas.validadas || !['medico', 'coordinacion'].includes(usuario?.rol);
    reglas.textContent = `Los plazos de seguimiento no los ha validado un médico de ${org.nombre || 'la organización'}. No los uses para decidir sobre una paciente.`;
    if (!usuario) { barra.hidden = true; return; }
    barra.hidden = false;
    $('#demo').hidden = !DEMO;
    const rol = usuario.rol === 'patologia' ? 'Patología' : 'Coordinación';
    barra.replaceChildren(
      h('a', { class: 'marca', href: '#/' + vistasDe(usuario)[0].id, 'aria-label': 'Expediente Rosa' }, h('img', { src: '/panel/logo.svg', alt: '' }), h('b', {}, 'Expediente Rosa')),
      h('nav', { class: 'nav', 'aria-label': 'Secciones' },
        vistasDe(usuario).map((v) => h('a', { href: '#/' + v.id, 'aria-current': v.id === ruta ? 'page' : null, 'data-vista': v.id }, v.titulo))),
      h('div', { class: 'quien' },
        cliente(),
        h('span', { class: 'usuario' }, h('b', {}, usuario.nombre), rol),
        h('button', { class: 'boton quieto', type: 'button', onclick: salir }, 'Salir')),
    );
    // En teléfono la navegación se desliza: deja visible la sección actual.
    const actual = barra.querySelector('.nav [aria-current="page"]');
    if (actual) actual.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  // Logo del cliente, aparte del logo propio.
  const cliente = () => h('div', { class: 'cliente' },
    logoOrg(28, org.nombre) || h('b', {}, org.nombre),
    org.nombreLegal ? h('span', {}, org.nombreLegal) : null);

  function marcarCuenta(vista, k) {
    const a = $(`.nav a[data-vista="${vista}"]`);
    if (!a) return;
    a.querySelector('.cuenta')?.remove();
    if (k != null) a.append(h('span', { class: 'cuenta' }, n(k)));
  }

  // ---------- 1. Entrada ----------
  const MSJ_ROL = 'Este panel es para coordinación y patología. Enfermería y medicina usan la app del teléfono.';
  /** false: no se supo. La sesión puede seguir abierta, así que no se enseña la entrada como si ya no la hubiera. */
  async function leerSesion() {
    if (DEMO) { usuario = { login: 'demo', rol: 'coordinacion', nombre: 'Coordinación (demo)' }; return true; }
    try {
      const res = await fetch('/api/sesion');
      if (!res.ok && res.status !== 401) return false;
      const c = res.ok ? await res.json() : null;
      usuario = PANEL_ROLES.includes(c?.rol) ? c : null;
      return true;
    } catch {
      return false;
    }
  }
  function vistaSinServidor(vista) {
    document.title = 'Sin servidor · Expediente Rosa';
    vista.replaceChildren(h('section', { class: 'panel' },
      h('h1', {}, 'El servidor no contesta'),
      h('p', { role: 'status' }, 'Puede estar arrancando. Se vuelve a intentar solo cada 5 segundos.'),
      h('p', {}, 'Si ya habías entrado, tu sesión sigue abierta: no dejes este equipo solo.'),
      h('button', { class: 'boton secundario', type: 'button', onclick: mostrar }, 'Reintentar')));
    const otraVez = setTimeout(mostrar, 5000);
    return () => clearTimeout(otraVez);
  }

  async function entrarCon(login, contrasena) {
    let res;
    try {
      res = await fetch('/api/sesion', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ usuario: login, contrasena }) });
    } catch {
      return { error: 'No hay conexión con el servidor. Revisa tu internet e inténtalo otra vez.' };
    }
    let d = null; try { d = await res.json(); } catch { /* nada */ }
    if (!res.ok) return { error: d?.error || 'No se pudo entrar. Inténtalo otra vez.' };
    if (!PANEL_ROLES.includes(d.cuenta.rol)) { await fetch('/api/sesion', { method: 'DELETE' }).catch(() => {}); return { error: MSJ_ROL }; }
    return { cuenta: d.cuenta };
  }

  async function salir() {
    if (DEMO) { location.href = '/panel/'; return; }
    const res = await llamar('/api/sesion', 'DELETE').catch(() => null);
    if (!res?.ok && res?.status !== 401) { avisar('La sesión sigue abierta en este equipo.', { tipo: 'error', detalle: 'No se pudo cerrar en el servidor. Intenta otra vez antes de irte.' }); return; }
    usuario = null; borradores.clear(); enviando.clear(); formularios.clear(); rutaVista = null;
    ir('');
  }

  // Diálogo para volver a entrar sin perder lo que había en pantalla. Resuelve true si entró.
  let reentrada = null;
  function volverAEntrar() {
    return (reentrada ??= new Promise((listo) => {
      const contrasena = h('input', { type: 'password', name: 'contrasena', autocomplete: 'current-password', required: true });
      const errorEl = h('p', { class: 'error', role: 'alert', hidden: true });
      const boton = h('button', { class: 'boton principal', type: 'submit' }, 'Entrar');
      const dlg = h('dialog', { class: 'reentrar', 'aria-labelledby': 'reentrar-titulo' },
        h('form', {
          onsubmit: async (ev) => {
            ev.preventDefault();
            boton.disabled = true; boton.textContent = 'Entrando…'; errorEl.hidden = true;
            const r = await entrarCon(usuario.login, contrasena.value);
            boton.disabled = false; boton.textContent = 'Entrar';
            if (r.error) { errorEl.textContent = r.error; errorEl.hidden = false; contrasena.select(); return; }
            usuario = r.cuenta; terminar(true);
          },
        },
          h('h2', { id: 'reentrar-titulo' }, 'Vuelve a entrar'),
          h('p', {}, `La sesión venció, o entró otra cuenta en este navegador. Escribe tu contraseña para seguir como ${usuario.nombre}; lo que tienes en pantalla se queda.`),
          h('label', { class: 'campo' }, h('span', {}, 'Contraseña'), contrasena),
          errorEl,
          h('div', { class: 'acciones' },
            h('button', { class: 'boton quieto', type: 'button', onclick: () => terminar(false) }, 'Salir'),
            boton)));
      let hecho = false;
      function terminar(ok) {
        if (hecho) return; hecho = true;
        dlg.close(); dlg.remove(); reentrada = null; listo(ok);
        if (!ok) { usuario = null; borradores.clear(); enviando.clear(); formularios.clear(); rutaVista = null; ir(''); }
      }
      dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); terminar(false); });
      document.body.append(dlg);
      dlg.showModal();
      contrasena.focus();
    }));
  }

  function vistaEntrada(vista) {
    document.title = 'Entrar · Expediente Rosa';
    // Saluda cuando ya se fue el arranque (si no, el primer saludo queda tapado).
    const saluda = mascota('reposo', { tamano: 48 });
    if (saluda) arranqueListo.then(() => { if (saluda.isConnected) Mascota.cambiar(saluda, 'saluda'); });
    const login = h('input', { name: 'usuario', required: true, autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false' });
    const contrasena = h('input', { type: 'password', name: 'contrasena', required: true, autocomplete: 'current-password' });
    const errorEl = h('p', { class: 'error', role: 'alert', hidden: true });
    const boton = h('button', { class: 'boton principal', type: 'submit' }, 'Entrar');
    const form = h('form', {
      onsubmit: async (ev) => {
        ev.preventDefault();
        if (!login.value.trim()) { login.focus(); return; }
        boton.disabled = true; boton.setAttribute('aria-busy', 'true'); boton.textContent = 'Entrando…'; errorEl.hidden = true;
        const r = await entrarCon(login.value.trim(), contrasena.value);
        boton.disabled = false; boton.removeAttribute('aria-busy'); boton.textContent = 'Entrar';
        if (r.error) { errorEl.textContent = r.error; errorEl.hidden = false; contrasena.value = ''; contrasena.focus(); return; }
        usuario = r.cuenta;
        ir(vistasDe(usuario)[0].id, {}, { reemplazar: true });
      },
    },
      h('label', { class: 'campo' }, h('span', {}, 'Usuario'), login),
      h('label', { class: 'campo' }, h('span', {}, 'Contraseña'), contrasena),
      errorEl,
      boton,
    );
    const local = ['localhost', '127.0.0.1'].includes(location.hostname);
    vista.replaceChildren(h('div', { class: 'entrada' }, h('div', { class: 'panel' },
      h('div', { class: 'cabeza-entrada' }, h('div', { class: 'marca' }, h('img', { src: '/panel/logo.svg', alt: '' }), h('b', {}, 'Expediente Rosa')), cliente()),
      h('div', { class: 'titulo-entrada' }, saluda, h('h1', {}, 'Entrar')),
      form,
      h('p', { class: 'demo' }, '¿No puedes entrar? Pídele a coordinación que te cambie la contraseña.'),
      local ? h('p', { class: 'demo' }, 'Demo local: usuario coordinacion o patologia, contraseña demo-rosa-2026.') : null,
    )));
    login.focus();
  }

  // ---------- 2. Tablero ----------
  let comunidadesConocidas = []; // [{comunidad, estado}] para el selector

  async function vistaTablero(vista, q) {
    document.title = 'Tablero · Expediente Rosa';
    const filtros = { estado: q.estado || '', comunidad: q.comunidad || '' };
    let resumen = null, cerrado = false, fuentes = [], sondeo = null, recarga = null;

    const selEstado = h('select', { 'aria-label': 'Estado' }, h('option', { value: '' }, 'Todos'),
      // El filtro puede ser un estado que no está en la lista de la organización (llegó de una barra o de una comunidad).
      [...new Set([...org.estados, ...(filtros.estado ? [filtros.estado] : [])])].map((e) => h('option', { value: e, selected: e === filtros.estado }, e)));
    const selComunidad = h('select', { 'aria-label': 'Comunidad' });
    const quitar = h('button', { class: 'boton quieto', type: 'button', onclick: () => ir('tablero') }, 'Quitar filtros');
    selEstado.addEventListener('change', () => ir('tablero', { estado: selEstado.value }));
    selComunidad.addEventListener('change', () => {
      const c = comunidadesConocidas.find((x) => x.comunidad === selComunidad.value);
      ir('tablero', { estado: c ? c.estado : selEstado.value, comunidad: selComunidad.value });
    });

    const corte = h('span', {}, 'Cargando…');
    const vivo = h('span', { class: 'pildora', hidden: true });
    // Guiño: la mascota aparece contenta un momento junto a «En vivo» cuando llega trabajo de campo.
    const guino = h('span', { class: 'guino', hidden: true });
    const carita = mascota('reposo', { tamano: 28 });
    if (carita) guino.append(carita);
    let finGuino = null;
    function guinar() {
      if (!carita) return;
      clearTimeout(finGuino);
      guino.hidden = false;
      requestAnimationFrame(() => guino.classList.add('ve'));
      Mascota.cambiar(carita, 'contenta');
      finGuino = setTimeout(() => {
        guino.classList.remove('ve');
        finGuino = setTimeout(() => { guino.hidden = true; carita.dataset.estado = 'reposo'; }, 220);
      }, 1800);
    }
    const cuerpo = h('div', { 'aria-busy': 'true' }, esqueletoTablero());

    vista.append(
      h('div', { class: 'encabezado' },
        h('div', {}, h('h1', {}, 'Tablero'), h('p', { class: 'meta' }, corte, vivo, guino)),
        h('div', { class: 'derecha filtros' },
          h('label', { class: 'campo' }, h('span', {}, 'Estado'), selEstado),
          h('label', { class: 'campo' }, h('span', {}, 'Comunidad'), selComunidad),
          (filtros.estado || filtros.comunidad) ? quitar : null)),
      cuerpo,
    );

    function llenarComunidades() {
      const lista = comunidadesConocidas.filter((c) => !filtros.estado || c.estado === filtros.estado);
      // La elegida sale aunque todavía no se conozca (se entró directo con el filtro puesto).
      if (filtros.comunidad && !lista.some((c) => c.comunidad === filtros.comunidad)) lista.push({ comunidad: filtros.comunidad, estado: filtros.estado });
      selComunidad.replaceChildren(h('option', { value: '' }, 'Todas'),
        ...lista.map((c) => h('option', { value: c.comunidad, selected: c.comunidad === filtros.comunidad }, c.comunidad)));
    }

    async function cargar() {
      const r = await pedir(conQuery('/api/resumen', filtros));
      if (cerrado) return;
      cuerpo.removeAttribute('aria-busy');
      if (!r.ok) {
        corte.textContent = '';
        cuerpo.replaceChildren(h('div', { class: 'panel' }, h('p', { class: 'error' }, `No se pudo leer el resumen (${porque(r)}). `), h('button', { class: 'boton secundario chico', onclick: cargar }, 'Reintentar')));
        return;
      }
      resumen = r.datos;
      // Las comunidades del selector salen de la primera carga sin filtro de comunidad.
      if (!filtros.comunidad || !comunidadesConocidas.length) {
        for (const c of resumen.porComunidad || []) {
          // Una comunidad sin nombre no se puede elegir como filtro: no entra al selector.
          if (cadena(c.comunidad).trim() && !comunidadesConocidas.some((x) => x.comunidad === c.comunidad)) comunidadesConocidas.push({ comunidad: c.comunidad, estado: c.estado });
        }
        comunidadesConocidas.sort((a, b) => a.comunidad.localeCompare(b.comunidad, 'es'));
      }
      llenarComunidades();
      corte.textContent = `Corte: ${cuando(resumen.corte || new Date().toISOString())}`;
      cuerpo.replaceChildren(...pintarTablero(resumen, filtros));
      if (!DEMO && !fuentes.length && !sondeo) conectarVivo();
    }

    // En vivo: SSE por comunidad (máximo 3 para no agotar conexiones); si no, sondeo cada 60 s.
    function conectarVivo() {
      const comunidades = filtros.comunidad ? [filtros.comunidad]
        : (resumen.porComunidad || []).map((c) => c.comunidad);
      const pedirRecarga = () => { clearTimeout(recarga); recarga = setTimeout(cargar, 700); };
      if (!window.EventSource || comunidades.length === 0 || comunidades.length > 3) {
        sondeo = setInterval(cargar, 60000);
        return;
      }
      let abiertas = 0;
      const marcar = () => {
        vivo.hidden = false;
        vivo.className = abiertas > 0 ? 'pildora vivo' : 'pildora';
        vivo.replaceChildren(h('span', { class: 'punto' }), abiertas > 0 ? 'En vivo' : 'Sin conexión en vivo');
      };
      const escuchar = (c) => {
        const es = new EventSource(`/api/jornada/${encodeURIComponent(c)}/en-vivo`);
        let abierta = false;
        es.onopen = () => { if (!abierta) { abierta = true; abiertas++; marcar(); } };
        es.onerror = () => {
          if (abierta) { abierta = false; abiertas--; marcar(); }
          // El navegador reintenta un corte, pero no un 503 (el servidor arrancando).
          if (es.readyState === EventSource.CLOSED) setTimeout(() => { if (!cerrado) escuchar(c); }, 15000);
        };
        for (const ev of ['alta', 'estudio', 'visita', 'interpretacion', 'avisado', 'duplicado']) es.addEventListener(ev, pedirRecarga);
        // Solo altas, estudios y visitas: una interpretación puede ser un resultado anormal.
        for (const ev of ['alta', 'estudio', 'visita']) es.addEventListener(ev, guinar);
        fuentes.push(es);
      };
      comunidades.forEach(escuchar);
    }

    llenarComunidades();
    cargar();
    return () => { cerrado = true; fuentes.forEach((f) => f.close()); clearInterval(sondeo); clearTimeout(recarga); clearTimeout(finGuino); };
  }

  function esqueletoTablero() {
    return [
      h('div', { class: 'cifras', 'aria-hidden': 'true' }, [1, 2, 3, 4, 5].map(() => h('div', { class: 'cifra' }, h('div', { class: 'hueso', style: 'height:14px;width:60%' }), h('div', { class: 'hueso', style: 'height:34px;width:40%;margin-top:6px' })))),
      h('div', { class: 'rejilla', 'aria-hidden': 'true' }, h('div', { class: 'panel' }, h('div', { class: 'hueso', style: 'height:180px' })), h('div', { class: 'panel' }, h('div', { class: 'hueso', style: 'height:180px' }))),
    ];
  }

  function pintarTablero(r, filtros) {
    const e = r.estudios || { total: 0, porEtapa: {} };
    // Dentro de un <dl> solo caben dt y dd: la nota de abajo es otro dd.
    const cifra = (titulo, valor, sub, ico) => h('div', { class: 'cifra' },
      h('dt', {}, ico ? icono(ico) : null, titulo), h('dd', {}, n(valor)), sub ? h('dd', { class: 'sub' }, sub) : null);
    const cifras = h('dl', { class: 'cifras' },
      cifra('Personas únicas', r.personasUnicas, plural(r.visitas ?? 0, 'visita', 'visitas')),
      cifra('Estudios', e.total, org.estudios.map((t) => `${n(e.porTipo?.[t])} ${ABREVIADO[t]}`).join(' · ')),
      cifra('Anormales', r.anormales, e.total ? `${Math.round((r.anormales / e.total) * 1000) / 10} % de los estudios` : null, r.anormales ? 'anormal' : null),
      captura('papanicolaou') || r.pendientesPatologia ? cifra('Pendientes de patología', r.pendientesPatologia, 'papanicolaous sin leer', r.pendientesPatologia ? 'pendiente' : null) : null,
      cifra('Seguimiento vencido', r.seguimientoVencido, h('a', { href: '#/' + conQuery('seguimiento', { comunidad: filtros.comunidad }) }, 'Ver seguimiento'), r.seguimientoVencido ? 'anormal' : null),
    );

    // Gráfica: por estado, o por comunidad si ya hay un estado elegido.
    const porComunidad = !!filtros.estado;
    const filas = porComunidad
      ? (r.porComunidad || []).map((c) => ({ id: c.comunidad, etiqueta: comunidadDe(c.comunidad), valor: c.personas, extra: c, elegida: c.comunidad === filtros.comunidad, ir: () => ir('tablero', { estado: c.estado, comunidad: c.comunidad }) }))
      : [...new Set([...org.estados, ...(r.porEstado || []).map((x) => x.estado).filter((e) => e !== 'Sin estado')])].map((nombre) => {
          const c = (r.porEstado || []).find((x) => x.estado === nombre) || { estado: nombre, personas: 0, estudios: 0, anormales: 0, pendientesPatologia: 0 };
          return { id: nombre, etiqueta: nombre, valor: c.personas, extra: c, elegida: false, ir: () => ir('tablero', { estado: nombre }) };
        });
    const titulo = porComunidad ? `Personas atendidas en ${filtros.estado}` : 'Personas atendidas por estado';
    const grafica = h('section', { class: 'panel', 'aria-labelledby': 't-grafica' },
      h('div', { class: 'panel-cabeza' }, h('h2', { class: 'panel-titulo', id: 't-grafica' }, titulo), h('p', {}, porComunidad ? 'Elige una comunidad para filtrar' : 'Elige un estado para ver sus comunidades')),
      barras(filas, titulo));

    // Embudo por etapa.
    const etapas = [['tomado', 'Tomado'], ['en-laboratorio', 'En laboratorio'], ['interpretado', 'Interpretado'], ['avisado', 'Avisado']];
    const pe = e.porEtapa || {};
    const valores = etapas.map(([k]) => pe[k] || 0);
    const suma = valores.reduce((a, b) => a + b, 0);
    // Si la API manda cuántos hay en cada etapa (suman el total), se acumula:
    // «llegaron a esta etapa» = los de esta etapa y las siguientes.
    const acumulado = suma === e.total || suma === 0
      ? valores.map((_, i) => valores.slice(i).reduce((a, b) => a + b, 0))
      : valores;
    const tope = Math.max(acumulado[0], 1);
    const embudo = h('section', { class: 'panel', 'aria-labelledby': 't-embudo' },
      h('div', { class: 'panel-cabeza' }, h('h2', { class: 'panel-titulo', id: 't-embudo' }, 'Avance de los estudios'), h('p', {}, 'Cuántos llegaron a cada etapa')),
      h('ol', { class: 'embudo' }, etapas.map(([k, nombre], i) => h('li', { 'aria-label': `${nombre}: ${n(acumulado[i])} de ${n(acumulado[0])}. ${n(valores[i])} siguen aquí.` },
        h('span', { class: 'nombre', 'aria-hidden': 'true' }, nombre),
        h('span', { class: 'riel', 'aria-hidden': 'true' }, h('span', { class: 'lleno', style: `display:block;width:${(acumulado[i] / tope) * 100}%` })),
        h('span', { class: 'cuanto', 'aria-hidden': 'true' }, n(acumulado[i])),
        h('span', { class: 'aqui', 'aria-hidden': 'true' }, i === etapas.length - 1 ? 'Ya se les avisó' : `${n(valores[i])} siguen aquí`)))));

    // Tabla por comunidad.
    const comunidades = (r.porComunidad || []).slice().sort((a, b) => b.personas - a.personas);
    const celdaN = (v, ico) => h('td', { class: 'n' }, v ? (ico ? h('span', { class: 'con-icono' }, icono(ico), n(v)) : n(v)) : h('span', { class: 'cero' }, '0'));
    const tabla = h('section', { class: 'panel', 'aria-labelledby': 't-tabla' },
      h('div', { class: 'panel-cabeza' }, h('h2', { class: 'panel-titulo', id: 't-tabla' }, 'Por comunidad'), h('p', {}, plural(comunidades.length, 'comunidad', 'comunidades'))),
      comunidades.length ? h('div', { class: 'tabla-caja' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Comunidad'), h('th', { scope: 'col' }, 'Estado'), h('th', { class: 'n', scope: 'col' }, 'Personas'), h('th', { class: 'n', scope: 'col' }, 'Estudios'), h('th', { class: 'n', scope: 'col' }, 'Anormales'), h('th', { class: 'n', scope: 'col' }, 'Pend. patología'))),
        h('tbody', {}, comunidades.map((c) => h('tr', { class: c.comunidad === filtros.comunidad ? 'elegida' : null },
          h('th', { scope: 'row' }, h('button', {
            class: 'enlace-fila', type: 'button', 'aria-pressed': c.comunidad === filtros.comunidad ? 'true' : 'false',
            onclick: () => (c.comunidad === filtros.comunidad ? ir('tablero', { estado: c.estado }) : ir('tablero', { estado: c.estado, comunidad: c.comunidad })),
          }, comunidadDe(c.comunidad))),
          h('td', { class: 'tenue' }, c.estado),
          celdaN(c.personas), celdaN(c.estudios), celdaN(c.anormales, 'anormal'), celdaN(c.pendientesPatologia, 'pendiente'))))))
        : vacioConMascota('Sin jornadas con este filtro', 'Prueba con otro estado o comunidad, o quita los filtros.'));

    return [cifras, h('div', { class: 'rejilla' }, grafica, embudo), tabla];
  }

  // Barras horizontales en SVG: una serie, valor en la punta, tooltip y teclado.
  function barras(filas, titulo) {
    const caja = h('div', { class: 'grafica' });
    const tip = h('div', { class: 'tooltip', hidden: true, role: 'presentation' });
    const dibujar = () => {
      const ancho = Math.max(caja.clientWidth, 280);
      const alto = filas.length <= 4 ? 56 : 40, grosor = 20;
      const etiquetaW = Math.min(180, Math.max(96, ...filas.map((f) => f.etiqueta.length * 7.6 + 12)));
      const valorW = 48;
      const tope = Math.max(...filas.map((f) => f.valor), 1);
      const usable = ancho - etiquetaW - valorW;
      const hayElegida = filas.some((f) => f.elegida);
      const svg = s('svg', { viewBox: `0 0 ${ancho} ${filas.length * alto}`, height: filas.length * alto, role: 'group', 'aria-label': `${titulo}. ${filas.map((f) => `${f.etiqueta}: ${f.valor}`).join('; ')}` });
      filas.forEach((f, i) => {
        const y = i * alto;
        const w = Math.max((f.valor / tope) * usable, f.valor ? 3 : 0);
        const r = Math.min(4, w);
        const x0 = etiquetaW, yb = y + (alto - grosor) / 2;
        // Extremo de dato redondeado, base recta.
        const d = w > 0 ? `M${x0} ${yb} H${x0 + w - r} Q${x0 + w} ${yb} ${x0 + w} ${yb + r} V${yb + grosor - r} Q${x0 + w} ${yb + grosor} ${x0 + w - r} ${yb + grosor} H${x0} Z` : '';
        const g = s('g', {
          class: 'fila', tabindex: '0', role: 'button',
          'aria-label': `${f.etiqueta}: ${f.valor} personas, ${f.extra.estudios ?? 0} estudios, ${f.extra.anormales ?? 0} anormales. ${f.elegida ? 'Elegida.' : 'Filtrar.'}`,
          onclick: f.ir,
          onkeydown: (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); f.ir(); } },
          onmouseenter: () => mostrarTip(f, x0 + w / 2, yb + grosor),
          onmouseleave: () => { tip.hidden = true; },
          onfocus: () => mostrarTip(f, x0 + w / 2, yb + grosor),
          onblur: () => { tip.hidden = true; },
        },
          s('rect', { class: 'zona', x: 0, y: y + 2, width: ancho, height: alto - 4, rx: 8 }),
          s('text', { class: 'etiqueta', x: 8, y: y + alto / 2, 'dominant-baseline': 'central' }, f.etiqueta),
          d ? s('path', { class: 'barra-dato' + (hayElegida && !f.elegida ? ' apagada' : ''), d }) : null,
          s('text', { class: 'valor', x: x0 + w + 8, y: y + alto / 2, 'dominant-baseline': 'central' }, n(f.valor)));
        svg.append(g);
      });
      svg.append(s('line', { class: 'base', x1: etiquetaW, x2: etiquetaW, y1: 4, y2: filas.length * alto - 4 }));
      caja.replaceChildren(svg, tip);
    };
    function mostrarTip(f, x, y) {
      tip.replaceChildren(h('b', {}, f.etiqueta),
        h('div', {}, h('span', {}, 'Personas'), h('span', {}, n(f.valor))),
        h('div', {}, h('span', {}, 'Estudios'), h('span', {}, n(f.extra.estudios))),
        h('div', {}, h('span', {}, 'Anormales'), h('span', {}, n(f.extra.anormales))),
        h('div', {}, h('span', {}, 'Pend. patología'), h('span', {}, n(f.extra.pendientesPatologia))));
      tip.style.left = Math.min(Math.max(x, 90), caja.clientWidth - 90) + 'px';
      tip.style.top = y + 'px';
      tip.hidden = false;
    }
    if (!filas.length) { caja.append(h('p', { class: 'tenue' }, 'Sin datos con este filtro.')); return caja; }
    const ro = new ResizeObserver(() => { if (caja.isConnected) dibujar(); });
    ro.observe(caja);
    requestAnimationFrame(dibujar);
    return caja;
  }

  // ---------- 3. Patología ----------
  const BETHESDA = ['Negativa', 'ASC-US', 'ASC-H', 'LSIL', 'HSIL', 'AGC', 'Carcinoma'];
  // Lo capturado y todavía sin guardar, por muestra (id del estudio → { clasificacion, nota }). Vive en memoria:
  // tocar otra muestra no lo borra, y antes de recargar o cerrar la pestaña el navegador pregunta.
  const borradores = new Map();
  // Muestras con un guardado en camino (id del estudio): mientras esté aquí no sale otro POST, aunque la vista
  // se vuelva a pintar. Y el formulario que hoy está en pantalla para cada muestra, para avisarle si el guardado falló.
  const enviando = new Set(), formularios = new Map();
  window.addEventListener('beforeunload', (ev) => {
    if (!borradores.size) return;
    ev.preventDefault();
    ev.returnValue = '';
  });

  async function vistaPatologia(vista, q = {}) {
    const soloLectura = usuario.rol !== 'patologia';
    document.title = 'Por interpretar · Expediente Rosa';
    let muestras = [], elegida = null;
    const cuenta = h('p', {}, '');
    const ul = h('ul', { 'aria-label': 'Muestras por interpretar' });
    const lista = h('section', { class: 'panel lista', 'aria-labelledby': 't-lista' },
      h('div', { class: 'panel-cabeza' }, h('h2', { class: 'panel-titulo', id: 't-lista' }, 'Papanicolaous'), cuenta),
      ul);
    const detalle = h('section', { class: 'panel detalle', 'aria-live': 'polite', 'aria-busy': 'true' }, h('p', { class: 'cargando' }, 'Cargando…'));
    vista.append(
      h('div', { class: 'encabezado' }, h('div', {}, h('h1', {}, 'Por interpretar'), h('p', { class: 'meta' }, 'La que más espera va primero.'))),
      h('div', { class: 'patologia' }, lista, detalle));

    async function cargar() {
      const r = await pedir('/api/patologia');
      detalle.removeAttribute('aria-busy');
      if (!r.ok) { detalle.replaceChildren(h('p', { class: 'error' }, `No se pudo leer la lista (${porque(r)}).`)); return; }
      muestras = (r.datos || []).slice().sort((a, b) => b.diasEsperando - a.diasEsperando);
      pintarLista();
      const pedida = q.folio && muestras.find((m) => m.paciente.folio === q.folio);
      elegir(pedida || muestras[0] || null, !!pedida);
    }

    function pintarLista() {
      cuenta.textContent = plural(muestras.length, 'muestra', 'muestras');
      marcarCuenta('patologia', muestras.length);
      ul.replaceChildren(...muestras.map((m) => h('li', { 'data-id': m.estudio.id },
        h('button', {
          class: 'muestra', type: 'button', 'aria-current': elegida?.estudio.id === m.estudio.id ? 'true' : 'false',
          onclick: () => elegir(m, true),
        },
          h('span', { class: 'quien-es' }, h('span', { class: 'mono' }, m.paciente.folio), ' · ', nombreCompleto(m.paciente)),
          h('span', { class: 'donde' }, `${comunidadDe(m.paciente.comunidad)} · tomada el ${fechaCorta(m.estudio.fecha)}`,
            h('b', { class: 'sin-guardar', hidden: !borradores.has(m.estudio.id) }, ' · Sin guardar')),
          h('span', { class: 'espera' + (m.diasEsperando >= 10 ? ' larga' : '') }, h('b', {}, n(m.diasEsperando)), m.diasEsperando === 1 ? 'día' : 'días')))));
      if (!muestras.length) ul.replaceChildren();
    }

    function elegir(m, enfocar) {
      elegida = m;
      ul.querySelectorAll('.muestra').forEach((b) => b.setAttribute('aria-current', b.closest('li').dataset.id === m?.estudio.id ? 'true' : 'false'));
      if (!m) {
        detalle.replaceChildren(vacioConMascota('No hay muestras por interpretar', 'Cuando una brigada regrese con papanicolaous, aparecen aquí.'));
        return;
      }
      pintarFormulario(m);
      // Si la lista no trae la edad, se calcula de la fecha de nacimiento del expediente.
      if (m.paciente.edad == null && !m.edadBuscada) {
        m.edadBuscada = true;
        pedir(`/api/pacientes/${encodeURIComponent(m.paciente.id)}`).then((r) => {
          const nac = r.ok && r.datos?.nacimiento;
          const edad = r.ok && (r.datos?.edad ?? (nac ? edadDe(nac) : null));
          if (edad == null || elegida !== m) return;
          m.paciente.edad = edad;
          const dd = detalle.querySelector('[data-campo="edad"]');
          if (dd) dd.textContent = `${edad} años`;
        });
      }
      if (enfocar) {
        if (matchMedia('(max-width: 900px)').matches) detalle.scrollIntoView({ behavior: reducido.matches ? 'auto' : 'smooth', block: 'start' });
        detalle.querySelector('input[name="bethesda"]')?.focus({ preventScroll: true });
        if (soloLectura) ul.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
      }
    }

    // Muestras que ya salen de la lista
    // (guardadas, interpretadas por otra sesión o de una ficha que cambió): de esas no se vuelve a recordar nada.
    const cerradas = new Set();
    const cerrar = (id) => { cerradas.add(id); borradores.delete(id); marcarBorrador(id); };

    // Marca en la lista las muestras con captura a medias.
    const marcarBorrador = (id) => {
      const marca = ul.querySelector(`li[data-id="${CSS.escape(id)}"] .sin-guardar`);
      if (marca) marca.hidden = !borradores.has(id);
    };

    // Con 409: qué lectura dejó guardada la otra sesión, leída del expediente. null si no se pudo saber.
    async function lecturaGuardada(m) {
      const r = await pedir(`/api/pacientes/${encodeURIComponent(m.paciente.id)}`);
      const e = r.ok && (r.datos?.estudios || []).find((x) => x.id === m.estudio.id);
      if (!e || !(e.clasificacion || e.resultado)) return null;
      return {
        clasificacion: e.clasificacion || null,
        texto: [e.clasificacion, e.resultado ? (VALOR[e.resultado] || e.resultado).toLowerCase() : null].filter(Boolean).join(', ')
          + (e.interpretadoPor ? `, por ${e.interpretadoPor}` : '') + (fechaDe(e.interpretadoEn) ? ` (${cuando(e.interpretadoEn)})` : ''),
      };
    }

    function pintarFormulario(m) {
      const id = m.estudio.id, previo = borradores.get(id);
      let clasificacion = previo?.clasificacion || null, guardando = false;
      const resultado = h('p', { class: 'resultado vacio', id: 'resultado' }, 'El resultado sale de la clasificación.');
      const falta = h('span', { class: 'falta' }, 'Falta: clasificación');
      const nota = h('textarea', { name: 'nota', maxlength: '500', placeholder: 'Ej. muestra con escasa celularidad' });
      nota.value = previo?.nota || '';
      const recordar = () => {
        if (cerradas.has(id)) return;
        if (clasificacion || nota.value.trim()) borradores.set(id, { clasificacion, nota: nota.value }); else borradores.delete(id);
        marcarBorrador(id);
      };
      nota.addEventListener('input', recordar);
      const boton = h('button', { class: 'boton principal', type: 'submit', disabled: true }, 'Guardar interpretación');
      const errorEl = h('p', { class: 'error', hidden: true, role: 'alert' });

      const pintarResultado = () => {
        boton.disabled = !clasificacion || enviando.has(id) || cerradas.has(id);
        falta.hidden = !!clasificacion;
        if (!clasificacion) return;
        const anormal = clasificacion !== 'Negativa';
        resultado.className = 'resultado';
        resultado.replaceChildren(icono(anormal ? 'anormal' : 'normal'),
          anormal ? 'Anormal: entra a seguimiento al guardar' : 'Normal');
      };

      const form = h('form', {
        class: 'detalle-form', style: 'display:grid;gap:24px',
        onsubmit: async (ev) => {
          ev.preventDefault();
          if (!clasificacion || guardando || enviando.has(id) || cerradas.has(id)) return;
          // Desde aquí y hasta que la muestra sale de la lista (o falla el guardado) no se puede volver a mandar.
          guardando = true; enviando.add(id);
          boton.disabled = true;
          boton.setAttribute('aria-busy', 'true'); boton.textContent = 'Guardando…';
          errorEl.hidden = true;
          const folio = m.paciente.folio;
          const anormal = clasificacion !== 'Negativa';
          const cuerpo = { pacienteId: m.paciente.id, resultado: anormal ? 'anormal' : 'normal', clasificacion };
          if (nota.value.trim()) cuerpo.nota = nota.value.trim();
          const elegido = clasificacion; // lo que se mandó; el radio puede cambiar mientras llega la respuesta
          const r = await pedir(`/api/estudios/${encodeURIComponent(m.estudio.id)}/interpretacion`, { metodo: 'POST', cuerpo });
          if (r.datos?.motivo === 'cambio') { // se unió a otra ficha: hay que ver de quién es antes de firmar
            // La lectura capturada era para otra paciente: no se conserva.
            cerrar(id); enviando.delete(id);
            avisar(`${m.paciente.folio} cambió y no se guardó.`, { tipo: 'pendiente', detalle: 'La ficha se unió a otra. Revisa de quién es antes de firmar.' });
            return mostrar();
          }
          if (r.ok || r.status === 409) {
            cerrar(id);
            if (r.status === 409) {
              const otra = await lecturaGuardada(m);
              const distinta = otra?.clasificacion && otra.clasificacion !== elegido;
              avisar(`${m.paciente.folio} ya estaba interpretada.`, {
                tipo: 'pendiente',
                detalle: otra ? `Quedó guardada la otra lectura: ${otra.texto}. ${distinta ? `La tuya (${elegido}) no se guardó. ` : ''}Sale de la lista.`
                  : `Alguien más la guardó antes y la tuya (${elegido}) no se guardó. Sale de la lista.`,
                largo: true,
              });
            } else if (anormal) avisar(`${m.paciente.folio} guardada como anormal (${elegido}).`, { tipo: 'anormal', detalle: 'Entró a seguimiento: coordinación la ve para avisarle.' });
            else avisar(`${m.paciente.folio} guardada como normal.`, { tipo: 'normal' });
            enviando.delete(id);
            // La vista se volvió a pintar mientras se guardaba: la que está en pantalla se pone al día.
            if (!ul.isConnected) { borradores.delete(id); if (rutaActual().ruta === 'patologia') mostrar(); return; }
            const i = muestras.indexOf(m);
            if (i < 0) return; // ya no está en la lista: no se saca otra en su lugar
            muestras.splice(i, 1);
            const siguiente = muestras[i] || muestras[i - 1] || null;
            await sacar(ul.querySelector(`li[data-id="${CSS.escape(m.estudio.id)}"]`));
            cuenta.textContent = plural(muestras.length, 'muestra', 'muestras');
            marcarCuenta('patologia', muestras.length);
            // Si mientras tanto se abrió otra muestra, esa se queda como está: ni se cambia ni se le mueve el foco.
            if (elegida !== m) return;
            elegir(siguiente, false);
            if (siguiente) detalle.querySelector('input[name="bethesda"]')?.focus({ preventScroll: true });
            return;
          }
          enviando.delete(id);
          const motivo = `No se guardó (${porque(r)}). ${r.datos?.error ? (typeof r.datos.error === 'string' ? r.datos.error : 'Revisa los datos.') : 'Intenta otra vez.'}`;
          falla(motivo); // este formulario, por si sigue o vuelve a la pantalla
          // El error se dice donde se vea: en el formulario de esa muestra que hoy está en pantalla (este u otro
          // que se pintó después) o, si está abierta otra muestra, en un aviso con el folio.
          const actual = formularios.get(id);
          if (actual && actual.falla !== falla && actual.form.isConnected) actual.falla(motivo);
          else if (!form.isConnected) avisar(`${folio} no se guardó.`, { tipo: 'pendiente', detalle: `${motivo} Lo capturado sigue en la muestra: ábrela para reintentar.`, largo: true });
        },
      },
        h('fieldset', { class: 'bethesda', 'aria-describedby': 'resultado' },
          h('legend', {}, 'Clasificación Bethesda'),
          h('div', { class: 'opciones' }, BETHESDA.map((b) => h('div', { class: 'opcion' },
            h('input', { type: 'radio', name: 'bethesda', id: 'b-' + b, value: b, checked: b === clasificacion, onchange: () => { clasificacion = b; recordar(); pintarResultado(); } }),
            h('label', { for: 'b-' + b }, b)))),
          resultado),
        h('label', { class: 'campo' }, h('span', {}, 'Nota (opcional)'), nota),
        h('div', { class: 'acciones' }, boton, falta,
          h('span', { class: 'firma', style: 'margin-left:auto' }, `Firma: ${usuario.nombre}${usuario.cedula ? ` · Cédula ${usuario.cedula}` : ''}`)),
        errorEl,
      );

      // El guardado falló: se suelta el botón, se dice por qué y el foco vuelve al botón para reintentar con teclado.
      function falla(motivo) {
        guardando = false;
        const teniaFoco = document.activeElement === boton || document.activeElement === document.body;
        boton.removeAttribute('aria-busy'); boton.textContent = 'Guardar interpretación';
        pintarResultado();
        errorEl.textContent = motivo;
        errorEl.hidden = false;
        if (teniaFoco && form.isConnected) boton.focus({ preventScroll: true });
      }
      formularios.set(id, { form, falla });

      const p = m.paciente;
      detalle.replaceChildren(
        h('div', { style: 'display:grid;gap:16px' },
          h('div', {}, h('p', { class: 'nota' }, `Papanicolaou tomado el ${fechaCorta(m.estudio.fecha)} · espera ${plural(m.diasEsperando, 'día', 'días')}`), h('h2', {}, nombreCompleto(p))),
          h('dl', { class: 'ficha' },
            h('div', {}, h('dt', {}, 'Folio'), h('dd', { class: 'mono' }, p.folio)),
            h('div', {}, h('dt', {}, 'Edad'), h('dd', { 'data-campo': 'edad' }, p.edad != null ? `${p.edad} años` : 'Sin dato')),
            h('div', {}, h('dt', {}, 'Comunidad'), h('dd', {}, comunidadDe(p.comunidad))),
            m.estado ? h('div', {}, h('dt', {}, 'Estado'), h('dd', {}, m.estado)) : null)),
        h('hr', { class: 'separa' }),
        soloLectura ? h('p', { class: 'tenue' }, 'Solo Patología captura el resultado.') : form);
      pintarResultado();
    }

    await cargar();
  }

  // ---------- Jornadas programadas ----------
  // Coordinación dice a qué comunidad va la brigada y cuándo. Los teléfonos
  // bajan solos a las pacientes de esa comunidad antes de salir.
  const DIAS_JORNADAS = 60;
  const fechaDia = (dia) => fechaDe(cadena(dia).slice(0, 10)) || new Date(NaN);
  const partesFecha = (dia) => {
    const d = fechaDia(dia);
    const f = (o) => conFecha(d, o).replace('.', '');
    return { semana: f({ weekday: 'short' }), dia: f({ day: 'numeric' }), mes: f({ month: 'short' }), largo: f({ weekday: 'long', day: 'numeric', month: 'long' }) };
  };
  const hoyDia = () => diaDe(new Date().toISOString());
  const diasHasta = (dia) => Math.round((fechaDia(dia) - fechaDia(hoyDia())) / 86400000);
  const faltan = (dia) => {
    const k = diasHasta(dia);
    if (Number.isNaN(k)) return 'Fecha inválida';
    if (k === 0) return 'Hoy';
    if (k === 1) return 'Mañana';
    if (k < 0) return `Hace ${plural(-k, 'día', 'días')}`;
    return `En ${plural(k, 'día', 'días')}`;
  };

  async function vistaJornadas(vista) {
    document.title = 'Jornadas · Expediente Rosa';
    let jornadas = [], comunidades = [], cerrado = false;

    const meta = h('span', {}, 'Cargando…');
    const programar = h('button', { class: 'boton principal', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'form-jornada', onclick: () => abrirForm() },
      'Programar jornada');
    const formCaja = h('div', { id: 'form-jornada', class: 'form-jornada-caja', hidden: true });
    const ul = h('ol', { class: 'jornadas', 'aria-label': 'Próximas jornadas, por fecha' });
    const cuerpo = h('section', { class: 'panel lista-jornadas', 'aria-live': 'polite' }, esqueletoJornadas());

    vista.append(
      h('div', { class: 'encabezado' },
        h('div', {}, h('h1', {}, 'Jornadas'), h('p', { class: 'meta' }, meta)),
        h('div', { class: 'derecha' }, programar)),
      formCaja,
      cuerpo,
    );

    async function cargar() {
      const [rj, rr] = await Promise.all([
        pedir(conQuery('/api/jornadas', { dias: String(DIAS_JORNADAS) })),
        pedir('/api/resumen'),
      ]);
      if (cerrado) return;
      if (rr.ok) comunidades = (rr.datos?.porComunidad || []).filter((c) => c.estado !== 'Sin estado');
      if (!rj.ok) {
        cuerpo.replaceChildren(h('p', { class: 'error' }, `No se pudieron leer las jornadas (${porque(rj)}). `), h('button', { class: 'boton secundario chico', type: 'button', onclick: cargar }, 'Reintentar'));
        meta.textContent = '';
        return;
      }
      jornadas = (rj.datos || []).slice().sort((a, b) => cadena(a.fecha).localeCompare(cadena(b.fecha)));
      pintar();
    }

    function contar() {
      meta.textContent = jornadas.length
        ? `${plural(jornadas.length, 'jornada', 'jornadas')} en los próximos ${DIAS_JORNADAS} días. Los teléfonos de la brigada bajan solos a las pacientes de cada comunidad antes de salir.`
        : `Próximos ${DIAS_JORNADAS} días.`;
      marcarCuenta('jornadas', jornadas.length || null);
    }

    function pintar() {
      contar();
      if (!jornadas.length) { cuerpo.replaceChildren(vacio()); return; }
      ul.replaceChildren(...jornadas.map((j, i) => fila(j, i === 0)));
      cuerpo.replaceChildren(ul);
    }

    const vacio = () => vacioConMascota('Sin jornadas programadas',
      'Programa la siguiente. Los teléfonos de la brigada bajan a las pacientes de esa comunidad antes de salir.',
      h('button', { class: 'boton secundario', type: 'button', onclick: () => abrirForm() }, 'Programar jornada'));

    function fila(j, siguiente) {
      const f = partesFecha(j.fecha);
      const li = h('li', { class: 'jornada' + (siguiente ? ' siguiente' : ''), 'data-id': j.id, tabindex: '-1' });
      const mostrarMunicipio = j.municipio && clave(j.municipio) !== clave(`${j.comunidad}, ${j.estado}`) && clave(j.municipio) !== clave(j.comunidad);
      const pend = j.estudiosPendientes ?? 0;
      const accion = h('div', { class: 'accion' });
      const pintarAccion = () => accion.replaceChildren(h('button', {
        class: 'boton quieto', type: 'button', 'aria-label': `Cancelar la jornada en ${j.comunidad} del ${f.largo}`,
        onclick: () => confirmar(),
      }, 'Cancelar'));
      function confirmar() {
        let reloj;
        const no = h('button', { class: 'boton quieto', type: 'button', onclick: () => { clearTimeout(reloj); pintarAccion(); accion.querySelector('button').focus(); } }, 'No');
        const si = h('button', { class: 'boton peligro chico', type: 'button', onclick: async () => {
          clearTimeout(reloj);
          si.disabled = true; no.disabled = true; si.setAttribute('aria-busy', 'true'); si.textContent = 'Cancelando…';
          const r = await pedir(`/api/jornadas/${encodeURIComponent(j.id)}`, { metodo: 'DELETE' });
          if (r.ok || r.status === 404) {
            avisar(`Jornada en ${j.comunidad} cancelada.`, { tipo: 'normal', detalle: r.ok ? 'Queda en la bitácora.' : 'Ya estaba cancelada.' });
            jornadas.splice(jornadas.indexOf(j), 1);
            await sacar(li);
            if (jornadas.length) ul.querySelectorAll('.jornada').forEach((x, i) => x.classList.toggle('siguiente', i === 0));
            pintarSiHaceFalta();
          } else {
            avisar('No se canceló la jornada.', { tipo: 'error', detalle: `Falló porque ${porque(r)}. Intenta otra vez.` });
            pintarAccion();
          }
        } }, 'Sí, cancelar');
        accion.replaceChildren(h('div', { class: 'confirmar', role: 'group', 'aria-label': `Confirmar cancelación de ${j.comunidad}` },
          h('span', { class: 'pregunta' }, `¿Cancelar ${j.comunidad}?`), si, no));
        no.focus();
        accion.onkeydown = (ev) => { if (ev.key === 'Escape') no.click(); };
        reloj = setTimeout(() => { if (accion.contains(no) && !si.disabled) pintarAccion(); }, 6000);
      }
      pintarAccion();

      li.append(
        h('div', { class: 'fecha-bloque', 'aria-hidden': 'true' },
          h('span', { class: 'semana' }, f.semana), h('b', {}, f.dia), h('span', { class: 'mes' }, f.mes)),
        h('div', { class: 'que' },
          h('div', { class: 'linea-1' },
            h('h2', {}, h('span', { class: 'solo-lector' }, `${f.largo}: `), j.comunidad),
            h('span', { class: 'pildora faltan' }, faltan(j.fecha))),
          h('p', { class: 'donde' }, [j.estado, mostrarMunicipio ? j.municipio : null].filter(Boolean).join(' · ')),
          j.equipo?.length ? h('p', { class: 'equipo' }, h('span', { class: 'tenue' }, 'Equipo: '), j.equipo.join(', ')) : null,
          j.nota ? h('p', { class: 'nota-jornada' }, j.nota) : null),
        h('dl', { class: 'conteos' },
          h('div', {}, h('dt', {}, 'Pacientes con expediente'), h('dd', { 'data-conteo': 'previas' }, n(j.pacientesPrevias ?? 0))),
          h('div', { class: 'pendientes' + (pend ? ' hay' : ''), 'data-caja': 'pendientes', title: 'Papanicolaous en laboratorio y resultados anormales sin avisar' }, h('dt', {}, icono('pendiente'), 'Estudios pendientes'), h('dd', { 'data-conteo': 'pendientes' }, n(pend)))),
        accion,
      );
      return li;
    }
    function pintarSiHaceFalta() { contar(); if (!jornadas.length) cuerpo.replaceChildren(vacio()); }

    // ----- Formulario corto, en línea arriba de la lista -----
    function abrirForm() {
      if (!formCaja.hidden) { formCaja.querySelector('select, input')?.focus(); return; }
      programar.setAttribute('aria-expanded', 'true');
      formCaja.replaceChildren(formulario());
      formCaja.hidden = false;
      formCaja.querySelector('select').focus();
    }
    function cerrarForm() {
      formCaja.hidden = true;
      formCaja.replaceChildren();
      programar.setAttribute('aria-expanded', 'false');
      programar.focus();
    }

    function formulario() {
      const estados = [...new Set([...org.estados, ...comunidades.map((c) => c.estado)])].sort((a, b) => a.localeCompare(b, 'es'));
      const selEstado = h('select', { name: 'estado', required: true },
        h('option', { value: '' }, 'Elige un estado'), estados.map((e) => h('option', { value: e }, e)));
      const lista = h('datalist', { id: 'comunidades-sugeridas' });
      const comunidad = h('input', { name: 'comunidad', list: 'comunidades-sugeridas', required: true, autocomplete: 'off', maxlength: '80', placeholder: 'Escribe o elige' });
      const pista = h('small', { class: 'pista', id: 'pista-comunidad' }, ' ');
      comunidad.setAttribute('aria-describedby', 'pista-comunidad');
      const fecha = h('input', { name: 'fecha', type: 'date', required: true, min: hoyDia() });
      const equipo = h('input', { name: 'equipo', autocomplete: 'off', maxlength: '400', placeholder: 'Ej. Dra. Laura Méndez, Enf. Rosa Ortiz' });
      const nota = h('input', { name: 'nota', autocomplete: 'off', maxlength: '300', placeholder: 'Ej. Salida de Ciudad Guzmán a las 6:00' });
      const guardar = h('button', { class: 'boton principal', type: 'submit', disabled: true }, 'Guardar jornada');
      const falta = h('span', { class: 'falta' });
      const errorEl = h('p', { class: 'error', role: 'alert', hidden: true });
      let guardando = false;

      const conocida = () => comunidades.find((c) => clave(c.comunidad) === clave(comunidad.value));
      const llenarLista = () => lista.replaceChildren(...comunidades
        .filter((c) => !selEstado.value || c.estado === selEstado.value)
        .sort((a, b) => a.comunidad.localeCompare(b.comunidad, 'es'))
        .map((c) => h('option', { value: c.comunidad }, `${c.estado} · ${plural(c.personas, 'paciente', 'pacientes')}`)));
      const revisar = () => {
        const c = conocida();
        if (c && !selEstado.value) { selEstado.value = c.estado; llenarLista(); }
        pista.textContent = !comunidad.value.trim() ? ' '
          : c ? `${plural(c.personas, 'paciente tiene', 'pacientes tienen')} expediente en ${c.comunidad}.`
          : 'Comunidad nueva: todavía no hay pacientes registradas.';
        const faltantes = [!selEstado.value && 'estado', !comunidad.value.trim() && 'comunidad', !fecha.value && 'fecha'].filter(Boolean);
        const pasada = fecha.value && fecha.value < hoyDia();
        guardar.disabled = guardando || faltantes.length > 0 || pasada;
        falta.textContent = pasada ? 'La fecha ya pasó' : faltantes.length ? `Falta: ${faltantes.join(', ')}` : '';
      };
      selEstado.addEventListener('change', () => { llenarLista(); revisar(); });
      for (const el of [comunidad, fecha]) { el.addEventListener('input', revisar); el.addEventListener('change', revisar); }
      llenarLista(); revisar();

      const form = h('form', {
        class: 'panel form-jornada', 'aria-labelledby': 't-form-jornada',
        onkeydown: (ev) => { if (ev.key === 'Escape') cerrarForm(); },
        onsubmit: async (ev) => {
          ev.preventDefault();
          revisar();
          if (guardar.disabled) return;
          guardando = true; guardar.setAttribute('aria-busy', 'true'); guardar.textContent = 'Guardando…'; errorEl.hidden = true;
          const c = conocida();
          const cuerpoJ = {
            comunidad: c ? c.comunidad : comunidad.value.trim(),
            estado: selEstado.value,
            fecha: fecha.value,
            equipo: equipo.value.split(',').map((x) => x.trim()).filter(Boolean),
          };
          if (nota.value.trim()) cuerpoJ.nota = nota.value.trim();
          const r = await pedir('/api/jornadas', { metodo: 'POST', cuerpo: cuerpoJ });
          guardando = false; guardar.removeAttribute('aria-busy'); guardar.textContent = 'Guardar jornada';
          if (!r.ok) {
            errorEl.textContent = `No se guardó (${porque(r)}). ${typeof r.datos?.error === 'string' ? r.datos.error : 'Revisa los datos e intenta otra vez.'}`;
            errorEl.hidden = false; revisar();
            return;
          }
          // La lista trae los conteos; si el POST no los trae, se toman del resumen.
          const j = { pacientesPrevias: c ? c.personas : 0, estudiosPendientes: 0, ...r.datos };
          cerrarForm();
          agregar(j);
          const largo = partesFecha(j.fecha).largo;
          avisar(`Jornada en ${j.comunidad} programada.`, { tipo: 'normal', detalle: largo[0].toUpperCase() + largo.slice(1) + '.' });
          // Conteos reales de pendientes desde la lista.
          refrescarConteos(j.id);
        },
      },
        h('div', { class: 'panel-cabeza' }, h('h2', { class: 'panel-titulo', id: 't-form-jornada' }, 'Nueva jornada')),
        h('div', { class: 'campos-jornada' },
          h('label', { class: 'campo' }, h('span', {}, 'Estado'), selEstado),
          h('label', { class: 'campo' }, h('span', {}, 'Comunidad'), comunidad, pista),
          h('label', { class: 'campo' }, h('span', {}, 'Fecha'), fecha),
          h('label', { class: 'campo ancho' }, h('span', {}, 'Equipo (opcional, separado por comas)'), equipo),
          h('label', { class: 'campo ancho' }, h('span', {}, 'Nota (opcional)'), nota)),
        lista,
        h('div', { class: 'acciones' }, guardar, h('button', { class: 'boton quieto', type: 'button', onclick: cerrarForm }, 'Cerrar'), falta),
        errorEl,
      );
      return form;
    }

    function agregar(j) {
      jornadas.push(j);
      jornadas.sort((a, b) => cadena(a.fecha).localeCompare(cadena(b.fecha)));
      if (!ul.isConnected) cuerpo.replaceChildren(ul);
      const i = jornadas.indexOf(j);
      const li = fila(j, i === 0);
      li.classList.add('nueva');
      const antes = ul.children[i];
      ul.insertBefore(li, antes || null);
      ul.querySelectorAll('.jornada').forEach((x, k) => x.classList.toggle('siguiente', k === 0));
      contar();
      li.scrollIntoView({ behavior: reducido.matches ? 'auto' : 'smooth', block: 'nearest' });
      li.focus({ preventScroll: true });
      setTimeout(() => li.classList.remove('nueva'), 2000);
    }

    async function refrescarConteos(id) {
      const r = await pedir(conQuery('/api/jornadas', { dias: String(DIAS_JORNADAS) }));
      if (cerrado || !r.ok) return;
      const x = (r.datos || []).find((y) => y.id === id);
      const j = jornadas.find((y) => y.id === id);
      if (!x || !j) return;
      j.pacientesPrevias = x.pacientesPrevias; j.estudiosPendientes = x.estudiosPendientes;
      const li = ul.querySelector(`li[data-id="${CSS.escape(id)}"]`);
      if (!li) return;
      li.querySelector('[data-conteo="previas"]').textContent = n(j.pacientesPrevias);
      li.querySelector('[data-conteo="pendientes"]').textContent = n(j.estudiosPendientes);
      li.querySelector('[data-caja="pendientes"]').classList.toggle('hay', j.estudiosPendientes > 0);
    }

    await cargar();
    return () => { cerrado = true; };
  }
  const clave = (s) => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  function esqueletoJornadas() {
    return h('div', { 'aria-hidden': 'true', style: 'display:grid;gap:16px' }, [1, 2, 3].map(() => h('div', { style: 'display:grid;grid-template-columns:64px 1fr;gap:24px;align-items:center' },
      h('div', { class: 'hueso', style: 'height:64px' }), h('div', { style: 'display:grid;gap:8px' }, h('div', { class: 'hueso', style: 'height:20px;width:40%' }), h('div', { class: 'hueso', style: 'height:14px;width:25%' })))));
  }

  // ---------- 4. Seguimiento ----------
  async function vistaSeguimiento(vista, q) {
    document.title = 'Seguimiento · Expediente Rosa';
    const comunidad = q.comunidad || '';
    const sel = h('select', { 'aria-label': 'Comunidad', onchange: (ev) => ir('seguimiento', { comunidad: ev.target.value }) }, h('option', { value: '' }, 'Todas'));
    const resumenEl = h('span', {}, 'Cargando…');
    const cuerpo = h('section', { class: 'panel' }, h('p', { class: 'cargando', role: 'status' }, 'Cargando…'));
    const incompletos = h('section', { class: 'panel', 'aria-labelledby': 't-incompletos', hidden: true });
    vista.append(
      h('div', { class: 'encabezado' },
        h('div', {}, h('h1', {}, 'Seguimiento'), h('p', { class: 'meta' }, resumenEl)),
        h('div', { class: 'derecha' }, h('label', { class: 'campo' }, h('span', {}, 'Comunidad'), sel))),
      cuerpo, incompletos);
    listaIncompletos(incompletos, comunidad);

    // Opciones de comunidad: de lo que ya conoce el tablero o de la lista sin filtro.
    const r = await pedir(conQuery('/api/seguimiento', { comunidad }));
    if (!r.ok) {
      resumenEl.textContent = '';
      cuerpo.replaceChildren(h('p', { class: 'error' }, `No se pudo leer el seguimiento (${porque(r)}). `), h('button', { class: 'boton secundario chico', type: 'button', onclick: mostrar }, 'Reintentar'));
      return;
    }
    const filas = (r.datos || []).slice().sort((a, b) => (b.vencido - a.vencido) || (a.diasRestantes - b.diasRestantes));
    const nombres = new Set(comunidadesConocidas.map((c) => c.comunidad));
    filas.forEach((f) => nombres.add(f.paciente.comunidad));
    if (comunidad) nombres.add(comunidad);
    sel.append(...[...nombres].filter((c) => cadena(c).trim()).sort((a, b) => a.localeCompare(b, 'es')).map((c) => h('option', { value: c, selected: c === comunidad }, c)));

    const contar = () => {
      const vencidos = filas.filter((f) => f.vencido).length, sinAvisar = filas.filter((f) => !f.avisadoEn).length;
      resumenEl.textContent = filas.length ? `${plural(filas.length, 'estudio', 'estudios')} en seguimiento · ${n(sinAvisar)} sin avisar · ${n(vencidos)} ${vencidos === 1 ? 'vencido' : 'vencidos'}` : 'Nadie pendiente';
      marcarCuenta('seguimiento', filas.length || null);
    };
    contar();

    if (!filas.length) {
      vistaSeguimientoVacia(cuerpo);
      return;
    }

    const tbody = h('tbody', {}, filas.map((f) => {
      const tr = h('tr', { 'data-id': f.estudioId, class: q.folio && f.paciente.folio === q.folio ? 'elegida' : null });
      const dias = Math.abs(f.diasRestantes);
      // Son dos pasos: avisarle no la saca de la lista; la saca que alguien confirme que ya la atendieron.
      const paso = () => (f.avisadoEn ? 'Marcar atendida' : 'Marcar avisada');
      const avisadaEl = h('small', {}, f.avisadoEn ? `Avisada el ${fechaCorta(f.avisadoEn)}` : 'Sin avisar');
      const boton = h('button', {
        class: 'boton secundario chico', type: 'button',
        'aria-label': `${paso()} a ${nombreCompleto(f.paciente)}`,
        onclick: async () => {
          boton.disabled = true; boton.setAttribute('aria-busy', 'true'); boton.textContent = 'Guardando…';
          const id = encodeURIComponent(f.estudioId);
          const res = await pedir(f.avisadoEn ? `/api/seguimiento/${id}/atendido` : `/api/estudios/${id}/avisado`, { metodo: 'POST', cuerpo: { pacienteId: f.paciente.id, ...(f.avisadoEn ? { fechaLimite: f.fechaLimite, resultado: f.resultado, interpretadoEn: f.interpretadoEn } : {}) } });
          if (res.ok && !f.avisadoEn) {
            f.avisadoEn = res.datos?.estudio?.avisadoEn || new Date().toISOString();
            avisar(`${nombreCompleto(f.paciente)} marcada como avisada.`, { tipo: 'normal', detalle: 'Sigue en la lista hasta que la marques como atendida.' });
            avisadaEl.textContent = `Avisada el ${fechaCorta(f.avisadoEn)}`;
            boton.disabled = false; boton.removeAttribute('aria-busy'); boton.textContent = paso(); boton.setAttribute('aria-label', `${paso()} a ${nombreCompleto(f.paciente)}`);
            contar();
          } else if (res.ok || (res.status === 404 && f.avisadoEn)) {
            avisar(`${nombreCompleto(f.paciente)} marcada como atendida.`, { tipo: 'normal', detalle: res.ok ? 'Sale de la lista y queda en la bitácora.' : 'Ya no estaba en seguimiento.' });
            filas.splice(filas.indexOf(f), 1);
            await sacar(tr);
            contar();
            if (!filas.length) vistaSeguimientoVacia(cuerpo);
          } else {
            boton.disabled = false; boton.removeAttribute('aria-busy'); boton.textContent = paso();
            avisar('No se guardó.', { tipo: 'error', detalle: res.datos?.motivo === 'cambio' ? 'Llegó otro resultado o la ficha se unió a otra. Vuelve a abrir la lista y revísalo.' : `Falló porque ${porque(res)}. Intenta otra vez.` });
          }
        },
      }, paso());
      tr.append(
        h('td', {}, h('div', { class: 'limite' },
          h('b', { class: f.vencido ? 'estado-anormal' : null }, f.vencido ? icono('anormal') : null, f.vencido ? (dias ? `Venció hace ${plural(dias, 'día', 'días')}` : 'Venció hace menos de 1 día') : (f.diasRestantes === 0 ? 'Vence hoy' : `Quedan ${plural(dias, 'día', 'días')}`)),
          h('small', {}, `Límite: ${fechaCorta(f.fechaLimite)}`))),
        h('td', {}, h('div', { class: 'persona' }, enlaceExpediente(f.paciente), h('small', { class: 'mono' }, f.paciente.folio))),
        h('td', {}, comunidadDe(f.paciente.comunidad)),
        h('td', {}, h('div', { class: 'persona' }, h('b', { style: 'font-weight:500' }, TIPO_ESTUDIO[f.tipo] || f.tipo), h('small', {}, `del ${fechaCorta(f.fecha)}`))),
        h('td', { class: 'tenue' }, f.motivo ? f.motivo[0].toUpperCase() + f.motivo.slice(1) : 'Resultado anormal'),
        h('td', { class: 'n' }, h('div', { class: 'persona' }, boton, avisadaEl)));
      return tr;
    }));
    cuerpo.replaceChildren(h('div', { class: 'tabla-caja' }, h('table', {},
      h('caption', { class: 'solo-lector' }, 'Estudios que piden seguimiento. Vencidos primero.'),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Plazo'), h('th', { scope: 'col' }, 'Paciente'), h('th', { scope: 'col' }, 'Comunidad'), h('th', { scope: 'col' }, 'Estudio'), h('th', { scope: 'col' }, 'Motivo'), h('th', { scope: 'col' }, h('span', { class: 'solo-lector' }, 'Acción')))),
      tbody)));
    tbody.querySelector('tr.elegida')?.scrollIntoView({ block: 'center', behavior: reducido.matches ? 'auto' : 'smooth' });
  }
  // BI-RADS 0: falta otra imagen. No lleva plazo porque nadie del equipo médico lo ha definido.
  async function listaIncompletos(caja, comunidad) {
    const r = await pedir(conQuery('/api/seguimiento/incompletos', { comunidad }));
    const titulo = h('div', { class: 'panel-cabeza' }, h('h2', { class: 'panel-titulo', id: 't-incompletos' }, 'Estudios incompletos'), h('p', {}, 'Todavía no tienen fecha límite.'));
    caja.hidden = false;
    if (!r.ok) {
      caja.replaceChildren(titulo, h('p', { class: 'error' }, `No se pudieron leer los estudios incompletos (${porque(r)}). `), h('button', { class: 'boton secundario chico', type: 'button', onclick: () => listaIncompletos(caja, comunidad) }, 'Reintentar'));
      return;
    }
    const filas = r.datos || [];
    if (!filas.length) { caja.hidden = true; return; }
    caja.replaceChildren(titulo, h('div', { class: 'tabla-caja' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Paciente', 'Comunidad', 'Estudio', 'Por qué', 'Fecha'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, filas.map((f) => h('tr', {},
        h('td', {}, h('div', { class: 'persona' }, enlaceExpediente(f.paciente), h('small', { class: 'mono' }, f.paciente.folio))),
        h('td', {}, f.paciente.comunidad), h('td', {}, TIPO_ESTUDIO[f.tipo] || f.tipo),
        h('td', {}, INCOMPLETO[f.motivo] || f.motivo), h('td', {}, fechaCorta(f.fecha))))))));
  }
  const INCOMPLETO = {
    'birads-0': 'BI-RADS 0 sin otra imagen después', 'por-confirmar': 'Llegó como anormal y patología no lo ha leído',
    'en-conflicto': 'Llegó con otro contenido y espera en Conflictos',
  };
  function vistaSeguimientoVacia(cuerpo) {
    cuerpo.replaceChildren(vacioConMascota('Nadie en seguimiento', 'Cuando un estudio pida seguimiento, la paciente aparece aquí con su fecha límite.'));
  }
  // ---------- Conflictos ----------
  // Lo que llegó y chocó con lo que ya había. Se ven las dos versiones completas y decide una persona.
  const hrefExpediente = (id) => '#/' + conQuery('expediente', { id });
  const enlaceExpediente = (p) => h('a', { class: 'enlace-persona', href: hrefExpediente(p.id) }, nombreCompleto(p));
  const TIPO_CONFLICTO = {
    correccion: { titulo: 'Corrección de datos', aceptar: 'Aplicar lo que llegó', pregunta: '¿Cambiar la ficha por lo que llegó?', listo: 'Se aplicó lo que llegó.' },
    alta: { titulo: 'Alta repetida', aceptar: 'Aplicar lo que llegó', pregunta: '¿Cambiar la ficha por lo que llegó?', listo: 'Se aplicó lo que llegó.' },
    estudio: { titulo: 'Estudio', aceptar: 'Agregar como otro estudio', pregunta: '¿Agregarlo como otro estudio? El que ya estaba se queda.', listo: 'Se agregó como otro estudio.' },
    visita: { titulo: 'Visita', aceptar: 'Agregar como otra visita', pregunta: '¿Agregarla como otra visita? La que ya estaba se queda.', listo: 'Se agregó como otra visita.' },
    consentimiento: { titulo: 'Consentimiento', aceptar: 'Agregar como otro consentimiento', pregunta: '¿Agregarlo como otro consentimiento? El que ya estaba se queda.', listo: 'Se agregó como otro consentimiento.' },
  };
  const MOTIVO_CONFLICTO = {
    'version-distinta': 'Alguien cambió la ficha antes de que llegara esta corrección.',
    'paciente-no-existe': 'La paciente no está en el servidor.',
    'contenido-distinto': 'Ya había un registro con la misma clave y otros datos.',
    'ficha-unida': 'La ficha se unió a otra y sus datos no eran iguales.',
  };
  const ETIQUETA_CAMPO = {
    folio: 'folio', consentimiento: 'consentimiento', creadaPor: 'la dio de alta', creada: 'fecha del alta',
    tipo: 'estudio', fecha: 'fecha', resultado: 'resultado', clasificacion: 'clasificación', conducta: 'conducta', etapa: 'etapa', nota: 'nota',
    registradoPor: 'lo registró', registradaPor: 'la registró', visitaId: 'visita', motivo: 'motivo', estado: 'estado', jornada: 'jornada',
    interpretadoPor: 'lo interpretó', interpretadoEn: 'interpretado el', cedula: 'cédula', avisadoPor: 'avisó', avisadoEn: 'avisada el',
    version: 'versión del texto', huellaTexto: 'huella del texto', aceptado: 'aceptó el', 'firma.metodo': 'firmó con', textoDesconocido: 'texto no reconocido',
    'declarado.resultado': 'resultado según el teléfono', 'declarado.clasificacion': 'clasificación según el teléfono', 'declarado.conducta': 'conducta según el teléfono',
    'declarado.etapa': 'etapa según el teléfono', 'declarado.nota': 'nota según el teléfono',
  };
  const VALOR = {
    ...TIPO_ESTUDIO, pendiente: 'Pendiente', normal: 'Normal', anormal: 'Anormal',
    tomado: 'Tomado', 'en-laboratorio': 'En laboratorio', interpretado: 'Interpretado', avisado: 'Avisada',
    'rutina-1-anio': 'Rutina en 1 año', 'mastografia-tamizaje': 'Mastografía de tamizaje', 'imagen-complementaria': 'Imagen complementaria', 'evaluacion-6-meses': 'Evaluación en 6 meses', referencia: 'Referencia',
    dedo: 'Dedo', lapiz: 'Lápiz', mouse: 'Mouse',
  };
  const CON_VALOR = new Set(['tipo', 'resultado', 'etapa', 'conducta', 'firma.metodo', 'declarado.resultado', 'declarado.etapa', 'declarado.conducta']);
  const fechaLarga = (iso) => conFecha(iso, { day: 'numeric', month: 'short', year: 'numeric', ...(cadena(iso).length > 10 ? { hour: '2-digit', minute: '2-digit', hour12: false } : {}) });
  const mayuscula = (t) => t[0].toUpperCase() + t.slice(1);
  const nombreCampo = (campo) => mayuscula(ETIQUETA_CAMPO[campo] || CAMPOS[campo] || campo); // uno que no conocemos se ve con su nombre, no se esconde
  function valorDe(campo, v) {
    if (v == null || v === '') return h('span', { class: 'tenue' }, campo === 'resultado' ? 'El servidor no lo mandó' : 'Sin dato');
    if (typeof v === 'boolean') return v ? 'Sí' : 'No';
    if (CON_VALOR.has(campo)) return VALOR[v] || String(v);
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}(T|$)/.test(v) && !Number.isNaN(Date.parse(v))) return fechaLarga(v);
    if (campo === 'huellaTexto') return h('span', { class: 'mono' }, `${String(v).slice(0, 12)}…`);
    return typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
  // { firma: { metodo } } → { 'firma.metodo': … }: cada dato en su renglón.
  const plano = (o, prefijo = '') => Object.entries(o || {}).reduce((t, [k, v]) => (
    v && typeof v === 'object' && !Array.isArray(v) ? { ...t, ...plano(v, `${prefijo}${k}.`) } : { ...t, [prefijo + k]: v }), {});
  const SIN_MOSTRAR = new Set(['id', 'pacienteId', 'firma.trazos', 'fichaOriginal']);
  // Los que acepta una corrección. Aceptar un alta repetida no toca los demás.
  const CORREGIBLES = new Set(['nombre', 'apellidoPaterno', 'apellidoMaterno', 'nacimiento', 'edad', 'edadEn', 'comunidad', 'municipio', 'entidadNacimiento', 'idExterno', 'idEira']);

  function filasConflicto(c) {
    // En corrección y alta se compara contra la ficha; en lo demás, un registro completo contra el otro.
    const p = plano(c.propuesto), a = plano(c.actual);
    if (!['estudio', 'visita', 'consentimiento'].includes(c.tipo)) {
      const filas = (c.campos || []).map((f) => ({ ...f, fijo: f.propuesto == null || !CORREGIBLES.has(f.campo) }));
      if (c.tipo !== 'alta' || !c.propuesto || !c.actual) return filas;
      // El folio y lo demás que no se corrige: aceptar no lo cambia, pero hay que verlo antes de cerrar.
      const fijos = Object.keys(p).filter((k) => !SIN_MOSTRAR.has(k) && !CORREGIBLES.has(k) && JSON.stringify(p[k]) !== JSON.stringify(a[k]));
      return [...filas, ...fijos.map((campo) => ({ campo, propuesto: p[campo], actual: a[campo] ?? null, fijo: true }))];
    }
    if (c.tipo === 'estudio') { p.resultado ??= null; a.resultado ??= null; }
    if (p.visitaId === a.visitaId) { delete p.visitaId; delete a.visitaId; } // un identificador solo dice algo si cambia
    return [...new Set([...Object.keys(p), ...Object.keys(a)])].filter((k) => !SIN_MOSTRAR.has(k)).map((campo) => ({ campo, propuesto: p[campo] ?? null, actual: a[campo] ?? null }));
  }

  async function vistaConflictos(vista) {
    document.title = 'Conflictos · Expediente Rosa';
    let pendientes = [], cerrado = false;
    const meta = h('p', { class: 'meta' }, 'Cargando…');
    const cuerpo = h('div', {}, h('section', { class: 'panel' }, h('p', { class: 'cargando' }, 'Cargando…')));
    vista.append(h('div', { class: 'encabezado' }, h('div', {}, h('h1', {}, 'Conflictos'), meta)), cuerpo);

    const contar = () => {
      meta.textContent = pendientes.length ? `${pendientes.length > 100 ? 'Más de 100 pendientes' : plural(pendientes.length, 'pendiente', 'pendientes')}, del más viejo al más nuevo. Nada se borra: lo que no aceptes queda guardado.` : 'Nada por decidir';
      marcarCuenta('conflictos', pendientes.length || null);
    };
    const vacio = () => cuerpo.replaceChildren(h('section', { class: 'panel' }, vacioConMascota('Sin conflictos', 'Cuando dos aparatos manden datos distintos de lo mismo, aparecen aquí.')));

    async function cargar() {
      const r = await pedir('/api/conflictos');
      if (cerrado) return;
      if (!r.ok) {
        meta.textContent = '';
        cuerpo.replaceChildren(h('section', { class: 'panel' }, h('p', { class: 'error' }, `No se pudieron leer los conflictos (${porque(r)}). `), h('button', { class: 'boton secundario chico', type: 'button', onclick: cargar }, 'Reintentar')));
        return;
      }
      pendientes = r.datos || [];
      contar();
      if (!pendientes.length) return vacio();
      cuerpo.replaceChildren(h('ol', { class: 'conflictos', 'aria-label': 'Conflictos pendientes' }, pendientes.map(tarjeta)));
    }

    function tarjeta(c) {
      const tipo = TIPO_CONFLICTO[c.tipo] || TIPO_CONFLICTO.correccion;
      const idTitulo = `conflicto-${c.id}`;
      const acciones = h('div', { class: 'acciones' });
      const li = h('li', { class: 'panel conflicto', 'aria-labelledby': idTitulo, tabindex: '-1' },
        h('div', { class: 'conflicto-cabeza' },
          h('h2', { id: idTitulo }, c.paciente ? enlaceExpediente(c.paciente) : 'Paciente sin ficha', c.paciente ? h('span', { class: 'mono' }, c.paciente.folio) : null),
          h('p', {}, h('b', {}, tipo.titulo), ` · ${MOTIVO_CONFLICTO[c.motivo] || c.motivo}`),
          c.pacienteActual ? h('p', { class: 'otra-paciente' }, 'Son de dos pacientes. Lo de hoy es de ', enlaceExpediente(c.pacienteActual), ' ', h('span', { class: 'mono' }, c.pacienteActual.folio), c.paciente ? `; lo que llegó, de ${nombreCompleto(c.paciente)}.` : '.') : null,
          c.firmaDistinta ? h('p', {}, 'La firma también es distinta. Aquí no se muestra ninguna de las dos.') : null,
          h('p', { class: 'nota' }, `Lo mandó ${autorTexto(c.autor || c.dispositivo)} · ${cuando(c.creado)}`)),
        h('div', { class: 'tabla-caja' }, h('table', { class: 'comparar' },
          h('caption', { class: 'solo-lector' }, 'Lo que hay hoy junto a lo que llegó'),
          h('thead', {}, h('tr', {}, ['Dato', 'Hoy', 'Lo que llegó'].map((t) => h('th', { scope: 'col' }, t)))),
          h('tbody', {}, filasConflicto(c).map((f) => {
            const distinto = JSON.stringify(f.propuesto ?? null) !== JSON.stringify(f.actual ?? null);
            const cambio = f.alRecibir !== undefined && JSON.stringify(f.alRecibir ?? null) !== JSON.stringify(f.actual ?? null);
            return h('tr', { class: distinto ? 'distinto' : null },
              h('th', { scope: 'row' }, nombreCampo(f.campo), distinto ? h('span', { class: 'marca-distinto' }, 'Distinto') : null),
              h('td', { 'data-lado': 'Hoy' }, valorDe(f.campo, f.actual), cambio ? h('small', {}, 'Cuando llegó decía: ', valorDe(f.campo, f.alRecibir)) : null),
              h('td', { 'data-lado': 'Lo que llegó' }, valorDe(f.campo, f.propuesto), f.fijo && distinto ? h('small', {}, f.propuesto == null ? 'No venía. No se borra aunque lo aceptes' : 'No cambia aunque lo aceptes') : null));
          })))),
        acciones);

      function preguntar(decision) {
        const acepta = decision === 'aceptar';
        const si = h('button', { class: 'boton principal', type: 'button', onclick: () => resolver(decision, si, no) }, acepta ? 'Sí, ' + tipo.aceptar[0].toLowerCase() + tipo.aceptar.slice(1) : 'Sí, dejar como está');
        const no = h('button', { class: 'boton quieto', type: 'button', onclick: () => pintarAcciones(decision) }, 'Regresar');
        acciones.replaceChildren(h('div', { class: 'decidir', role: 'group', 'aria-label': 'Confirmar', onkeydown: (ev) => { if (ev.key === 'Escape') no.click(); } },
          h('p', {}, acepta ? tipo.pregunta : '¿Dejar el expediente como está? Lo que llegó no entra al expediente, pero queda guardado.'), si, no));
        no.focus();
      }
      async function resolver(decision, si, no) {
        si.disabled = no.disabled = true; si.setAttribute('aria-busy', 'true'); si.textContent = 'Guardando…';
        const r = await pedir(`/api/conflictos/${encodeURIComponent(c.id)}/resolver`, { metodo: 'POST', cuerpo: decision === 'aceptar' ? { decision, visto: { pacienteId: c.pacienteId, version: c.versionActual } } : { decision } });
        if (cerrado) return;
        if (r.status === 409 && r.datos?.motivo === 'cambio') {
          avisar('La ficha cambió mientras la revisabas.', { tipo: 'error', detalle: 'No se guardó nada. Aquí están los datos de ahora.' });
          await cargar();
          return document.getElementById(idTitulo)?.closest('li').focus();
        }
        if (!r.ok && r.status !== 404) {
          avisar('No se guardó tu decisión.', { tipo: 'error', detalle: r.status === 409 && typeof r.datos?.error === 'string' ? mayuscula(r.datos.error) + '.' : `Falló porque ${porque(r)}. Intenta otra vez.` });
          return pintarAcciones(decision);
        }
        avisar(r.ok ? (decision === 'aceptar' ? tipo.listo : 'El expediente quedó como estaba.') : 'Alguien más ya lo había resuelto.', { detalle: r.ok ? 'Queda en la bitácora.' : null });
        const i = pendientes.indexOf(c);
        pendientes.splice(i, 1);
        await sacar(li);
        contar();
        // El servidor manda los primeros 100: antes de decir que no queda nada, se pregunta otra vez.
        if (!pendientes.length) { await cargar(); $('#vista').focus(); } else cuerpo.querySelectorAll('.conflicto')[Math.min(i, pendientes.length - 1)]?.focus();
      }
      function pintarAcciones(enfocar) {
        const aceptar = h('button', { class: 'boton secundario', type: 'button', disabled: !c.paciente, onclick: () => preguntar('aceptar') }, tipo.aceptar);
        const rechazar = h('button', { class: 'boton secundario', type: 'button', onclick: () => preguntar('rechazar') }, 'Dejar como está');
        acciones.replaceChildren(aceptar, rechazar, c.paciente ? '' : h('span', { class: 'falta' }, 'Falta: la ficha de la paciente'));
        if (enfocar) (enfocar === 'aceptar' ? aceptar : rechazar).focus();
      }
      pintarAcciones();
      return li;
    }

    await cargar();
    return () => { cerrado = true; };
  }

  // ---------- Expediente ----------
  // La edad que cumplió hoy: por su nacimiento o, si no se sabe, la que tenía más los años que han pasado.
  const edadHoy = (p) => (p.nacimiento ? edadDe(p.nacimiento) : p.edad == null ? null : p.edad + (p.edadEn ? edadDe(p.edadEn) : 0));

  async function vistaExpediente(vista, q) {
    document.title = 'Expediente · Expediente Rosa';
    let cerrado = false;
    const cuerpo = h('div', { class: 'expediente' }, h('section', { class: 'panel' }, h('p', { class: 'cargando' }, 'Cargando…')));
    vista.append(cuerpo);
    if (!cadena(q.id).trim()) {
      cuerpo.replaceChildren(h('section', { class: 'panel' }, h('h1', {}, 'Expediente'), h('p', { class: 'error' }, 'Falta decir de qué paciente. Abre el expediente desde Seguimiento, Conflictos o la Bitácora.')));
      return;
    }
    const r = await pedir(`/api/pacientes/${encodeURIComponent(q.id)}`);
    if (cerrado) return;
    if (!r.ok) {
      cuerpo.replaceChildren(h('section', { class: 'panel' }, h('p', { class: 'error' }, r.status === 404 ? 'No hay una paciente con ese expediente.' : `No se pudo leer el expediente (${porque(r)}).`)));
      return;
    }
    const p = r.datos, edad = edadHoy(p);
    const dato = (titulo, valor, clase) => h('div', {}, h('dt', {}, titulo), h('dd', { class: clase || null }, valor));
    // Lo que la organización no usa no sale, salvo que ya traiga algo escrito.
    const configurable = (campo, valor) => {
      const uso = org.formulario[campo] || 'opcional';
      if (uso === 'oculto' && !valor) return null;
      return dato(campo === 'idExterno' ? org.etiquetas.idExterno : nombreCampo(campo), valor || (uso === 'obligatorio' ? h('span', { class: 'falta' }, 'Falta') : 'Sin dato'));
    };
    const estudios = (p.estudios || []).slice().sort((a, b) => cadena(b.fecha).localeCompare(cadena(a.fecha)));
    const visitas = (p.visitas || []).slice().sort((a, b) => cadena(b.fecha).localeCompare(cadena(a.fecha)));
    const seccion = (id, titulo, sub, ...hijos) => h('section', { class: 'panel', 'aria-labelledby': id },
      h('div', { class: 'panel-cabeza' }, h('h2', { class: 'panel-titulo', id }, titulo), sub ? h('p', {}, sub) : null), ...hijos);
    const tabla = (cabezas, filas) => h('div', { class: 'tabla-caja' }, h('table', {},
      h('thead', {}, h('tr', {}, cabezas.map((t) => h('th', { scope: 'col' }, t)))), h('tbody', {}, filas.map((f) => h('tr', {}, f.map((x) => h('td', {}, x)))))));
    const resultado = (e) => (e.resultado
      ? h('span', { class: 'con-icono' }, icono(ICONOS[e.resultado] ? e.resultado : 'pendiente'), VALOR[e.resultado] || e.resultado)
      : 'El servidor no lo mandó');

    cuerpo.replaceChildren(
      h('div', { class: 'encabezado' }, h('div', {}, h('h1', {}, nombreCompleto(p)), h('p', { class: 'meta' }, h('span', { class: 'mono' }, p.folio), p.comunidad))),
      p.fusionadaEn ? h('section', { class: 'panel' }, h('p', {}, 'Esta ficha se unió a otra. ', h('a', { class: 'enlace-persona', href: hrefExpediente(p.fusionadaEn) }, 'Abrir la que quedó'))) : '',
      seccion('t-datos', 'Datos', null, h('dl', { class: 'ficha' },
        dato('Edad', edad == null ? 'Sin dato' : `${edad} años`),
        p.nacimiento ? dato('Nacimiento', fechaLarga(p.nacimiento)) : null,
        configurable('municipio', p.municipio), configurable('entidadNacimiento', p.entidadNacimiento), configurable('idExterno', p.idExterno ?? p.idEira))),
      seccionConsentimiento(p, seccion),
      seccion('t-estudios', 'Estudios', plural(estudios.length, 'estudio', 'estudios'), estudios.length ? tabla(['Fecha', 'Estudio', 'Resultado', 'Clasificación', 'Etapa', 'Nota'], estudios.map((e) => [
        fechaLarga(cadena(e.fecha).slice(0, 10)), TIPO_ESTUDIO[e.tipo] || e.tipo,
        h('div', { class: 'persona' }, resultado(e), e.declarado?.resultado ? h('small', {}, `El teléfono decía: ${VALOR[e.declarado.resultado] || e.declarado.resultado}`) : null),
        h('div', { class: 'persona' }, e.clasificacion || 'Sin dato', e.conducta ? h('small', {}, VALOR[e.conducta] || e.conducta) : null), VALOR[e.etapa] || e.etapa || 'Sin dato', e.nota || '',
      ])) : h('p', { class: 'tenue' }, 'Sin estudios.')),
      seccion('t-visitas', 'Visitas', plural(visitas.length, 'visita', 'visitas'), visitas.length ? tabla(['Fecha', 'Comunidad', 'Jornada', 'Motivo'],
        visitas.map((v) => [fechaLarga(v.fecha), v.comunidad, v.jornada || 'Sin dato', v.motivo || 'Sin dato'])) : h('p', { class: 'tenue' }, 'Sin visitas.')),
    );
    return () => { cerrado = true; };
  }

  // Los trazos vienen entre 0 y 1. Un trazo de un solo punto es un punto, no una línea.
  function dibujarFirma(firma, descripcion) {
    const LADO = 500; // la misma escala en los dos ejes; el alto, hasta donde llegó la firma
    const alto = Math.max(0.3, ...(firma.trazos || []).flat().map(([, y]) => y + 0.02)) * LADO;
    const xy = ([x, y]) => `${(x * LADO).toFixed(1)} ${(y * LADO).toFixed(1)}`;
    return s('svg', { viewBox: `0 0 ${LADO} ${alto.toFixed(1)}`, class: 'firma-trazos', role: 'img', 'aria-label': descripcion },
      (firma.trazos || []).map((t) => (t.length > 1
        ? s('path', { d: 'M' + t.map(xy).join('L') })
        : s('circle', { cx: t[0][0] * LADO, cy: t[0][1] * LADO, r: 1.5 }))));
  }

  function seccionConsentimiento(p, seccion) {
    const cuerpo = h('div', { class: 'consentimientos', 'aria-live': 'polite' });
    const ver = h('button', { class: 'boton secundario chico', type: 'button', onclick: abrir }, 'Ver consentimiento firmado');
    // No se pide solo: cada consulta queda en la bitácora con el nombre de quien la hizo.
    cuerpo.append(p.firmaGuardada
      ? h('div', { class: 'acciones' }, ver, h('span', { class: 'nota' }, 'Consultarlo queda en la bitácora con tu nombre.'))
      : h('p', { class: 'tenue' }, 'El servidor no tiene la firma. Puede seguir en el teléfono donde se tomó.'));
    async function abrir() {
      ver.disabled = true; ver.setAttribute('aria-busy', 'true');
      const r = await pedir(`/api/pacientes/${encodeURIComponent(p.id)}/consentimientos`);
      ver.disabled = false; ver.removeAttribute('aria-busy');
      if (!r.ok) { avisar('No se pudo leer el consentimiento.', { tipo: 'error', detalle: `Falló porque ${porque(r)}.` }); return; }
      const lista = (Array.isArray(r.datos) ? r.datos : r.datos?.consentimientos || []).slice().sort((a, b) => b.aceptado.localeCompare(a.aceptado));
      const vista = h('ol', { class: 'lista-consentimientos', tabindex: '-1' }, lista.map(uno));
      cuerpo.replaceChildren(lista.length ? vista : h('p', { class: 'tenue' }, 'El servidor no tiene ninguno.'));
      vista.focus();
    }
    function uno(c) {
      const vigente = org.consentimiento?.version === c.version && !c.textoDesconocido ? org.consentimiento : null;
      return h('li', {},
        h('figure', {}, c.firma?.trazos?.length ? dibujarFirma(c.firma, `Firma de ${nombreCompleto(p)}`) : h('p', { class: 'tenue' }, 'Llegó sin trazos.'),
          h('figcaption', {}, `Aceptó el ${fechaLarga(c.aceptado)} · la registró ${c.registradoPor}${c.firma?.metodo ? ` · ${(VALOR[c.firma.metodo] || c.firma.metodo).toLowerCase()}` : ''}`)),
        h('div', { class: 'texto-firmado' },
          h('p', {}, h('b', {}, `Versión ${c.version}`)),
          c.textoDesconocido ? h('p', { class: 'estado-pendiente' }, 'El texto que firmó no es ninguno de los de esta organización. Revísalo antes de darlo por bueno.')
            : !vigente ? h('p', { class: 'tenue' }, 'Firmó una versión anterior a la vigente.') : null,
          vigente?.ficticio ? h('p', { class: 'estado-pendiente' }, 'Es un texto de prueba, no un consentimiento válido.') : null,
          vigente ? h('details', {}, h('summary', {}, 'Leer lo que firmó'), h('h3', {}, vigente.titulo), vigente.parrafos.map((t) => h('p', {}, t))) : null));
    }
    return seccion('t-consentimiento', 'Consentimiento', p.consentimiento ? `Lo aceptó el ${fechaLarga(p.consentimiento)}${p.consentimientoVersion ? ` · versión ${p.consentimientoVersion}` : ''}` : 'Sin fecha', cuerpo);
  }

  // ---------- 5. Bitácora ----------
  const QUE = {
    alta: 'Dio de alta a una paciente',
    estudio: 'Registró un estudio',
    visita: 'Registró una visita',
    actualizacion: 'Corrigió datos de una paciente',
    conflicto: 'Envió un cambio que chocó con otro',
    'conflicto-aceptar': 'Aceptó un cambio en conflicto',
    'conflicto-rechazar': 'Rechazó un cambio en conflicto',
    'duplicado-unir': 'Unió dos fichas de la misma paciente',
    'duplicado-separar': 'Marcó dos fichas como distintas',
    'seguimiento-atendido': 'Marcó a una paciente como atendida',
    avisado: 'Marcó a una paciente como avisada',
    'estudio-avisado': 'Marcó a una paciente como avisada',
    interpretacion: 'Interpretó un papanicolaou',
    'estudio-interpretado': 'Interpretó un papanicolaou',
    'jornada-programada': 'Programó una jornada',
    'jornada-cancelada': 'Canceló una jornada',
    'consulta-asistente': 'Consultó al asistente',
    'cuenta-bloqueada': 'Frenó los intentos de entrar a una cuenta',
    'reenvio-distinto': 'Mandó otra vez un registro, con otros datos',
    consentimiento: 'Registró un consentimiento',
    'consentimiento-consultado': 'Consultó un consentimiento firmado',
  };
  // Cada tipo cae en un grupo: el grupo da el ícono, la cifra del resumen y el filtro.
  // `siempre`: aparece en el resumen aunque vaya en cero (las cifras que coordinación revisa).
  const GRUPOS = [
    { id: 'alta', nombre: 'Altas', uno: 'alta', varios: 'altas', tipos: ['alta'], siempre: true },
    { id: 'visita', nombre: 'Visitas', uno: 'visita', varios: 'visitas', tipos: ['visita'], siempre: true },
    { id: 'estudio', nombre: 'Estudios', uno: 'estudio', varios: 'estudios', tipos: ['estudio'], siempre: true },
    { id: 'interpretacion', nombre: 'Interpretaciones', uno: 'interpretación', varios: 'interpretaciones', tipos: ['interpretacion', 'estudio-interpretado'], siempre: true },
    { id: 'avisado', nombre: 'Avisos', uno: 'aviso', varios: 'avisos', tipos: ['avisado', 'estudio-avisado', 'seguimiento-atendido'], siempre: true },
    { id: 'duplicado', nombre: 'Duplicados resueltos', uno: 'duplicado resuelto', varios: 'duplicados resueltos', tipos: ['duplicado-unir', 'duplicado-separar'], siempre: true },
    { id: 'conflicto', nombre: 'Conflictos', uno: 'conflicto', varios: 'conflictos', tipos: ['conflicto', 'conflicto-aceptar', 'conflicto-rechazar'], siempre: true },
    { id: 'jornada', nombre: 'Jornadas programadas', uno: 'jornada programada', varios: 'jornadas programadas', tipos: ['jornada-programada'], siempre: true },
    { id: 'jornada-cancelada', nombre: 'Jornadas canceladas', uno: 'jornada cancelada', varios: 'jornadas canceladas', tipos: ['jornada-cancelada'] },
    { id: 'actualizacion', nombre: 'Correcciones', uno: 'corrección', varios: 'correcciones', tipos: ['actualizacion'] },
    { id: 'consentimiento', nombre: 'Consentimientos', uno: 'consentimiento', varios: 'consentimientos', tipos: ['consentimiento'] },
    { id: 'consentimiento-consultado', nombre: 'Consentimientos consultados', uno: 'consentimiento consultado', varios: 'consentimientos consultados', tipos: ['consentimiento-consultado'] },
    { id: 'asistente', nombre: 'Consultas al asistente', uno: 'consulta al asistente', varios: 'consultas al asistente', tipos: ['consulta-asistente'] },
    { id: 'cuenta', nombre: 'Cuentas frenadas', uno: 'cuenta frenada', varios: 'cuentas frenadas', tipos: ['cuenta-bloqueada'] },
    { id: 'otro', nombre: 'Otros', uno: 'otro movimiento', varios: 'otros movimientos', tipos: [] },
  ];
  const GRUPO_DE = Object.fromEntries(GRUPOS.flatMap((g) => g.tipos.map((t) => [t, g])));
  const grupoDe = (tipo) => GRUPO_DE[tipo] || GRUPOS[GRUPOS.length - 1];

  // Íconos de línea, 16×16, en gris: el color queda para los estados clínicos.
  const ICONOS_MOV = {
    alta: '<circle cx="6.5" cy="5" r="2.5"/><path d="M1.75 13.75c.4-2.7 2.3-4.25 4.75-4.25s4.35 1.55 4.75 4.25"/><path d="M12.75 4.5v4.5M10.5 6.75H15"/>',
    visita: '<path d="M8 14.5S3.5 10.4 3.5 6.75a4.5 4.5 0 0 1 9 0c0 3.65-4.5 7.75-4.5 7.75z"/><circle cx="8" cy="6.75" r="1.6"/>',
    estudio: '<path d="M5.25 1.75h5.5"/><path d="M6.25 1.75v9.75a1.75 1.75 0 0 0 3.5 0V1.75"/><path d="M6.25 7.25h3.5"/>',
    interpretacion: '<circle cx="8" cy="8" r="6.25"/><path d="M5.4 8.2l1.8 1.8 3.5-3.7"/>',
    avisado: '<path d="M3.75 11.5V7.25a4.25 4.25 0 0 1 8.5 0v4.25l1.25 1.25h-11z"/><path d="M6.5 14.5h3"/>',
    duplicado: '<circle cx="5.75" cy="8" r="4"/><circle cx="10.25" cy="8" r="4"/>',
    conflicto: '<path d="M2.25 5h10l-2.25-2.25M13.75 11h-10l2.25 2.25"/>',
    jornada: '<rect x="2.25" y="3.25" width="11.5" height="10.5" rx="2"/><path d="M2.25 6.75h11.5M5.5 1.75v3M10.5 1.75v3"/>',
    'jornada-cancelada': '<rect x="2.25" y="3.25" width="11.5" height="10.5" rx="2"/><path d="M2.25 6.75h11.5M5.5 1.75v3M10.5 1.75v3M6.25 9l3.5 3.25M9.75 9l-3.5 3.25"/>',
    actualizacion: '<path d="M10.75 2.25l3 3-8.25 8.25H2.5v-3z"/><path d="M9.25 3.75l3 3"/>',
    consentimiento: '<path d="M3.25 1.75h6.5l3 3v9.5h-9.5z"/><path d="M5.25 11.25c1-2.5 1.75-2.5 1.75-1s.75 1.25 1.5 0 1.25-.5 2.25.5"/>',
    'consentimiento-consultado': '<path d="M1.5 8S4 3.75 8 3.75 14.5 8 14.5 8 12 12.25 8 12.25 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="1.75"/>',
    asistente: '<path d="M2.5 3.25h11v7.25h-6l-3 2.5v-2.5h-2z"/>',
    cuenta: '<rect x="3.25" y="7" width="9.5" height="6.75" rx="1.75"/><path d="M5.25 7V5a2.75 2.75 0 0 1 5.5 0v2"/>',
    otro: '<circle cx="8" cy="8" r="6.25"/><circle cx="8" cy="8" r="1" fill="currentColor"/>',
    lote: '<path d="M8 1.75v7.5M5 6.5l3 3 3-3"/><path d="M2.25 9.75v2.75a1.25 1.25 0 0 0 1.25 1.25h9a1.25 1.25 0 0 0 1.25-1.25V9.75"/>',
  };
  const iconoMov = (clave) => {
    const el = document.createElementNS(SVGNS, 'svg');
    el.setAttribute('viewBox', '0 0 16 16');
    el.setAttribute('class', 'icono icono-mov');
    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('fill', 'none');
    el.setAttribute('stroke', 'currentColor');
    el.setAttribute('stroke-width', '1.5');
    el.setAttribute('stroke-linecap', 'round');
    el.setAttribute('stroke-linejoin', 'round');
    el.innerHTML = ICONOS_MOV[clave] || ICONOS_MOV.otro;
    return el;
  };

  // El autor tal cual llega. Si es un teléfono sin nombre (ios-xxxx), se dice que es un teléfono.
  const esTelefono = (a) => /^ios-/i.test(a || '');
  const quienDe = (f) => f.autor || f.dispositivo || (f.tipo === 'cuenta-bloqueada' ? 'El servidor' : null);
  // Si dos cuentas tienen el mismo nombre, se agrega el login a cada una; si no, basta el nombre.
  const loginsDe = new Map();
  function distinguirHomonimos(filas) {
    for (const f of filas) if (f.login) loginsDe.set(f.autor, (loginsDe.get(f.autor) || new Set()).add(f.login));
    return filas.map((f) => (f.login && loginsDe.get(f.autor).size > 1 ? { ...f, autor: `${f.autor} · ${f.login}` } : f));
  }
  const autorTexto = (a) => (!a ? 'Sin registro' : esTelefono(a) ? `Teléfono ${a}` : a);
  function autorEl(f) {
    const a = quienDe(f);
    if (!a) return h('span', { class: 'autor sin' }, 'Sin registro');
    if (esTelefono(a)) return h('span', { class: 'autor telefono' }, `Teléfono ${a}`);
    return h('b', { class: 'autor', title: f.dispositivo && f.dispositivo !== a ? `Desde ${f.dispositivo}` : null }, a);
  }
  const CAMPOS = { nombre: 'nombre', apellidoPaterno: 'apellido paterno', apellidoMaterno: 'apellido materno', nacimiento: 'fecha de nacimiento', edad: 'edad', edadEn: 'fecha de la edad', comunidad: 'comunidad', municipio: 'municipio', entidadNacimiento: 'entidad de nacimiento', idExterno: 'folio de la organización', idEira: 'folio de la organización', telefono: 'teléfono', curp: 'CURP' };
  const enLista = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`);

  // La frase de una fila. `ctx.folio(f)` pinta el folio de la paciente; `ctx.otra(f)` el de la otra ficha;
  // con `ctx.ella` (panel de una paciente) la paciente ya se sabe y la frase no la repite.
  function frase(f, ctx) {
    const F = () => ctx.folio(f), O = () => ctx.otra(f) || 'otra ficha', ella = ctx.ella;
    const de = () => (ella ? '' : [' de ', F()]);
    const campos = f.campos?.length ? enLista(f.campos.map((c) => CAMPOS[c] || c)) : null;
    const lugar = f.comunidad ? [' en ', h('b', { class: 'lugar' }, f.comunidad)] : '';
    switch (f.tipo) {
      case 'alta': return ella ? 'la dio de alta' : ['dio de alta a ', F()];
      case 'visita': return ['registró una visita', de()];
      case 'estudio': return ['registró un estudio', de()];
      case 'actualizacion': return ['corrigió ', campos || 'datos', de()];
      case 'conflicto': return ['mandó un cambio', ella ? '' : [' a ', F()], ' que chocó con otro', campos ? ` (${campos})` : ''];
      case 'consentimiento': return ['registró el consentimiento', de()];
      case 'consentimiento-consultado': return ['consultó el consentimiento firmado', de()];
      case 'conflicto-aceptar': return ['aceptó el cambio en conflicto', de()];
      case 'conflicto-rechazar': return ['rechazó el cambio en conflicto', de()];
      case 'duplicado-unir': return ella ? ['la unió con ', O()] : ['unió ', F(), ' con ', O()];
      case 'duplicado-separar': return ella ? ['marcó que es distinta de ', O()] : ['marcó ', F(), ' y ', O(), ' como distintas'];
      case 'interpretacion': case 'estudio-interpretado': return ella ? 'interpretó su papanicolaou' : ['interpretó el papanicolaou de ', F()];
      case 'avisado': case 'estudio-avisado': return ella ? 'la marcó como avisada' : ['marcó a ', F(), ' como avisada'];
      case 'seguimiento-atendido': return ella ? 'la marcó como atendida' : ['marcó a ', F(), ' como atendida'];
      case 'jornada-programada': return ['programó una jornada', lugar];
      case 'jornada-cancelada': return ['canceló la jornada', lugar];
      case 'consulta-asistente': return 'consultó al asistente';
      case 'cuenta-bloqueada': return ['frenó los intentos de entrar a la cuenta ', h('b', { class: 'lugar' }, f.cuenta), ' por demasiadas contraseñas malas'];
      default: {
        const t = QUE[f.tipo] || f.tipo;
        return [t[0].toLowerCase() + t.slice(1), f.pacienteId && !ella ? [' · ', F()] : ''];
      }
    }
  }

  const diaLargo = (iso) => conFecha(iso, { weekday: 'long', day: 'numeric', month: 'long' });
  function nombreDia(iso) {
    const d = diaDe(iso);
    if (d === diaDe(new Date().toISOString())) return { corto: 'Hoy', largo: diaLargo(iso) };
    if (d === diaDe(new Date(Date.now() - 86400000).toISOString())) return { corto: 'Ayer', largo: diaLargo(iso) };
    const l = diaLargo(iso);
    return { corto: l[0].toUpperCase() + l.slice(1), largo: null };
  }
  // Agrupa filas (más nuevas primero) por día, conservando el orden.
  function porDia(filas) {
    const dias = [];
    for (const f of filas) {
      const d = diaDe(f.cuando);
      if (!dias.length || dias[dias.length - 1].dia !== d) dias.push({ dia: d, cuando: f.cuando, filas: [] });
      dias[dias.length - 1].filas.push(f);
    }
    return dias;
  }
  const cabezaDia = (d, total) => {
    const nom = nombreDia(d.cuando);
    return h('h2', { class: 'dia' }, h('span', {}, h('b', {}, nom.corto), nom.largo ? h('span', { class: 'tenue' }, ` · ${nom.largo}`) : null),
      h('span', { class: 'tenue num' }, plural(total, 'movimiento', 'movimientos')));
  };

  // Un teléfono que sincroniza manda muchos movimientos en el mismo minuto: se juntan en un lote.
  const MIN_LOTE = 8;
  // Con búsqueda por folio no se junta nada: se quiere ver cada fila.
  function enLotes(filas) {
    const items = [];
    for (let i = 0; i < filas.length;) {
      const f = filas[i], disp = f.dispositivo, minuto = cadena(f.cuando).slice(0, 16);
      let j = i + 1;
      if (disp) while (j < filas.length && filas[j].dispositivo === disp && cadena(filas[j].cuando).slice(0, 16) === minuto) j++;
      if (j - i >= MIN_LOTE) { items.push({ lote: filas.slice(i, j) }); i = j; } else { items.push({ fila: f }); i++; }
    }
    return items;
  }
  function contarPorGrupo(filas) {
    const c = new Map();
    for (const f of filas) { const g = grupoDe(f.tipo); c.set(g, (c.get(g) || 0) + 1); }
    return c;
  }
  const resumenGrupos = (filas) => enLista(GRUPOS.filter((g) => contarPorGrupo(filas).get(g))
    .map((g) => { const k = contarPorGrupo(filas).get(g); return `${n(k)} ${k === 1 ? g.uno : g.varios}`; }));

  async function vistaBitacora(vista, q = {}) {
    document.title = 'Bitácora · Expediente Rosa';
    let limite = 200, todas = [], ids = new Set(), recientes = new Set(), primera = true, cerrado = false;
    let fuentes = [], sondeo = null, recarga = null, abiertas = 0;
    const abiertosLotes = new Set();
    const folios = new Map(); // pacienteId → folio (de la misma bitácora o de /api/pacientes/:id)
    const pedidos = new Set();
    const filtros = { tipo: q.tipo || '', autor: q.autor || '', folio: (q.folio || '').toUpperCase() };

    // ----- Encabezado y filtros -----
    const periodo = h('span', {}, 'Cargando…');
    const vivo = h('span', { class: 'pildora', hidden: true });
    const anuncio = h('span', { class: 'solo-lector', role: 'status', 'aria-live': 'polite' });
    const buscaFolio = h('input', { type: 'search', name: 'folio', autocomplete: 'off', spellcheck: 'false', placeholder: 'Ej. HUE-004', value: filtros.folio, class: 'mono-campo' });
    const selAutor = h('select', { name: 'autor' });
    const verTodo = h('button', { class: 'boton quieto', type: 'button', onclick: () => { filtros.tipo = ''; filtros.autor = ''; filtros.folio = ''; buscaFolio.value = ''; cambio(); buscaFolio.focus(); } }, 'Ver todo');
    buscaFolio.addEventListener('input', () => { filtros.folio = buscaFolio.value.trim().toUpperCase(); cambio(); });
    buscaFolio.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && buscaFolio.value) { ev.preventDefault(); buscaFolio.value = ''; filtros.folio = ''; cambio(); } });
    selAutor.addEventListener('change', () => { filtros.autor = selAutor.value; cambio(); });

    const filtrosCaja = h('div', { class: 'derecha filtros' },
      h('label', { class: 'campo' }, h('span', {}, 'Folio'), buscaFolio),
      h('label', { class: 'campo' }, h('span', {}, 'Quién'), selAutor),
      verTodo);
    const chips = h('div', { class: 'tipos', role: 'group', 'aria-label': 'Movimientos por tipo. Elige uno para filtrar.' });
    const lista = h('div', { class: 'linea-tiempo' }, esqueletoBitacora());
    const cuerpo = h('section', { class: 'panel bitacora', 'aria-label': 'Movimientos, el más nuevo primero' }, lista);
    const cajon = cajonFolio();

    vista.append(
      h('div', { class: 'encabezado' },
        h('div', {}, h('h1', {}, 'Bitácora'), h('p', { class: 'meta' }, periodo, vivo, anuncio)),
        filtrosCaja),
      chips, cuerpo, cajon.el);

    // ----- Filtros -----
    const activos = () => !!(filtros.tipo || filtros.autor || filtros.folio);
    const pasaAutor = (f) => !filtros.autor || quienDe(f) === filtros.autor;
    const pasaFolio = (f) => !filtros.folio || [f.folio, folios.get(f.otraPacienteId)].some((x) => x && x.toUpperCase().includes(filtros.folio));
    const pasaTipo = (f) => !filtros.tipo || grupoDe(f.tipo).id === filtros.tipo;

    function cambio() {
      history.replaceState(null, '', '#/' + conQuery('bitacora', { tipo: filtros.tipo, autor: filtros.autor, folio: filtros.folio }));
      pintar();
    }

    function pintarAutores() {
      const cuenta = new Map();
      for (const f of todas) { const a = quienDe(f) || ''; cuenta.set(a, (cuenta.get(a) || 0) + 1); }
      if (filtros.autor && !cuenta.has(filtros.autor)) cuenta.set(filtros.autor, 0);
      const orden = [...cuenta].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'es'));
      selAutor.replaceChildren(h('option', { value: '' }, 'Todas'),
        ...orden.filter(([a]) => a).map(([a, k]) => h('option', { value: a, selected: a === filtros.autor }, `${autorTexto(a)} (${n(k)})`)));
    }

    function pintarChips(base) {
      const cuenta = contarPorGrupo(base);
      chips.replaceChildren(...GRUPOS.filter((g) => g.siempre || cuenta.get(g) || filtros.tipo === g.id).map((g) => {
        const k = cuenta.get(g) || 0, activo = filtros.tipo === g.id;
        return h('button', {
          class: 'tipo' + (k ? '' : ' cero-tipo'), type: 'button', 'aria-pressed': activo ? 'true' : 'false',
          disabled: !k && !activo, 'aria-label': `${g.nombre}: ${n(k)}${activo ? '. Filtro activo; toca para quitarlo.' : ''}`,
          onclick: () => { filtros.tipo = activo ? '' : g.id; cambio(); },
        }, iconoMov(g.id), h('b', { class: 'num' }, n(k)), h('span', {}, g.nombre));
      }));
    }

    // ----- Línea de tiempo -----
    const ctxLista = {
      folio: (f) => botonFolio(f.folio, f.pacienteId),
      otra: (f) => (f.otraPacienteId ? botonFolio(folios.get(f.otraPacienteId), f.otraPacienteId) : null),
    };
    function botonFolio(folio, pacienteId) {
      if (!pacienteId && !folio) return h('span', { class: 'cero' }, 'sin folio');
      const texto = folio || pacienteId.slice(0, 8).toLowerCase();
      if (!pacienteId) return h('span', { class: 'mono folio' }, texto);
      return h('button', { class: 'folio-boton mono', type: 'button', 'aria-haspopup': 'dialog', title: 'Ver la bitácora de esta paciente', onclick: (ev) => cajon.abrir(folio, pacienteId, ev.currentTarget) }, texto);
    }
    const filaMov = (f, ctx) => h('li', { class: 'mov' + (recientes.has(f.id) ? ' nueva' : ''), 'data-id': f.id },
      h('time', { class: 'hora num', datetime: f.cuando }, hora(f.cuando)),
      h('span', { class: 'ico' }, iconoMov(grupoDe(f.tipo).id)),
      h('p', { class: 'texto' }, autorEl(f), ' ', [frase(f, ctx)].flat(Infinity)));

    function filaLote(filas) {
      const clave = filas[filas.length - 1].id; // el más viejo no cambia aunque lleguen más
      const abierto = abiertosLotes.has(clave);
      const autores = [...new Set(filas.map(quienDe).filter(Boolean))];
      const pacientes = new Set(filas.map((f) => f.pacienteId).filter(Boolean)).size;
      const disp = filas[0].dispositivo;
      const detalle = h('ol', { class: 'lote-filas', id: 'lote-' + clave.replace(/[^\w-]/g, ''), hidden: !abierto }, abierto ? filas.map((f) => filaMov(f, ctxLista)) : null);
      const boton = h('button', {
        class: 'boton quieto chico ver-lote', type: 'button', 'aria-expanded': abierto ? 'true' : 'false', 'aria-controls': detalle.id,
        onclick: () => {
          const abrir = !abiertosLotes.has(clave);
          if (abrir) { abiertosLotes.add(clave); detalle.replaceChildren(...filas.map((f) => filaMov(f, ctxLista))); } else abiertosLotes.delete(clave);
          detalle.hidden = !abrir;
          boton.setAttribute('aria-expanded', String(abrir));
          boton.textContent = abrir ? 'Ocultar' : `Ver los ${n(filas.length)}`;
        },
      }, abierto ? 'Ocultar' : `Ver los ${n(filas.length)}`);
      const nueva = filas.some((f) => recientes.has(f.id));
      return h('li', { class: 'mov lote' + (nueva ? ' nueva' : ''), 'data-id': clave },
        h('time', { class: 'hora num', datetime: filas[0].cuando }, hora(filas[0].cuando)),
        h('span', { class: 'ico' }, iconoMov('lote')),
        h('div', { class: 'texto' },
          h('p', {}, enLista(autores.map(autorTexto)).length ? h('b', { class: 'autor' }, enLista(autores.map(autorTexto))) : null,
            autores.length > 1 ? ' sincronizaron ' : ' sincronizó ', resumenGrupos(filas)),
          h('p', { class: 'lote-sub' }, `${plural(pacientes, 'paciente', 'pacientes')} · llegaron juntos de ${autorTexto(disp)}`)),
        boton, detalle);
    }

    function pintar() {
      verTodo.hidden = !activos();
      pintarAutores();
      const base = todas.filter((f) => pasaAutor(f) && pasaFolio(f));
      pintarChips(base);
      const filas = base.filter(pasaTipo);
      chips.hidden = filtrosCaja.hidden = !todas.length && !activos();
      if (!todas.length) {
        periodo.textContent = 'Quién hizo qué y cuándo, sin datos clínicos.';
        lista.replaceChildren(vacioConMascota('Sin movimientos todavía', 'Cada alta, visita, estudio y aviso aparece aquí en cuanto llega de las brigadas.'));
        return;
      }
      const viejo = todas[todas.length - 1].cuando;
      periodo.textContent = `${plural(todas.length, 'movimiento', 'movimientos')} desde ${cuando(viejo)} · sin datos clínicos`;
      if (!filas.length) {
        lista.replaceChildren(h('div', { class: 'sin-resultados' }, h('b', {}, 'Nada con estos filtros'),
          h('p', { class: 'tenue' }, filtros.folio ? `Ningún folio contiene «${filtros.folio}» en este periodo.` : 'Prueba con otro tipo o con otra persona.'),
          h('button', { class: 'boton secundario chico', type: 'button', onclick: () => verTodo.click() }, 'Ver todo')));
        return;
      }
      lista.replaceChildren(...porDia(filas).map((d) => h('section', { class: 'dia-bloque' },
        cabezaDia(d, d.filas.length),
        h('ol', { class: 'movs' }, (filtros.folio ? d.filas.map((fila) => ({ fila })) : enLotes(d.filas)).map((it) => (it.lote ? filaLote(it.lote) : filaMov(it.fila, ctxLista)))))),
        ...(todas.length >= limite && limite < 500 ? [h('div', { class: 'mas' }, h('button', { class: 'boton secundario chico', type: 'button', onclick: () => { limite = 500; cargar(); } }, 'Cargar anteriores'))] : []));
      // Con «Reducir movimiento» la fila nueva solo se marca un momento, sin moverse.
      if (recientes.size) {
        recientes = new Set();
        setTimeout(() => lista.querySelectorAll('.nueva').forEach((x) => x.classList.remove('nueva')), 2400);
      }
    }

    // ----- Datos -----
    async function cargar() {
      const r = await pedir(conQuery('/api/bitacora', { limite: String(limite) }));
      if (cerrado) return;
      if (!r.ok) {
        if (primera) periodo.textContent = 'Quién hizo qué y cuándo, sin datos clínicos.';
        if (primera) lista.replaceChildren(h('div', { class: 'sin-resultados' }, h('p', { class: 'error' }, `No se pudo leer la bitácora (${porque(r)}).`), h('button', { class: 'boton secundario chico', type: 'button', onclick: cargar }, 'Reintentar')));
        return;
      }
      const filas = distinguirHomonimos(r.datos || []).sort((a, b) => cadena(b.cuando).localeCompare(cadena(a.cuando)));
      const nuevos = primera ? [] : filas.filter((f) => !ids.has(f.id));
      if (!primera && !nuevos.length && filas.length === todas.length) return; // nada cambió: no se repinta
      for (const f of filas) if (f.pacienteId && f.folio) folios.set(f.pacienteId, f.folio);
      todas = filas; ids = new Set(filas.map((f) => f.id)); recientes = new Set(nuevos.map((f) => f.id));
      if (nuevos.length) anuncio.textContent = nuevos.length === 1 ? 'Llegó un movimiento nuevo.' : `Llegaron ${n(nuevos.length)} movimientos nuevos.`;
      pintar();
      buscarOtras();
      if (primera) { primera = false; if (!DEMO) conectarVivo(); }
    }

    // El folio de la «otra ficha» de un duplicado: de la bitácora o, si no está, del expediente (solo el folio).
    async function buscarOtras() {
      const faltan = [...new Set(todas.map((f) => f.otraPacienteId).filter((id) => id && !folios.has(id) && !pedidos.has(id)))];
      if (!faltan.length) return;
      faltan.forEach((id) => pedidos.add(id));
      const rs = await Promise.all(faltan.map((id) => pedir(`/api/pacientes/${encodeURIComponent(id)}`)));
      if (cerrado) return;
      let algo = false;
      rs.forEach((r, i) => { if (r.ok && r.datos?.folio) { folios.set(faltan[i], r.datos.folio); algo = true; } });
      if (algo) pintar();
    }

    // En vivo: el SSE de la jornada (hasta 3 comunidades, como el tablero); si no, refresco cada 15 s.
    async function conectarVivo() {
      const pedirRecarga = () => { clearTimeout(recarga); recarga = setTimeout(cargar, 500); };
      const marcar = () => {
        vivo.hidden = false;
        vivo.className = abiertas > 0 ? 'pildora vivo' : 'pildora';
        vivo.replaceChildren(...(abiertas > 0 ? [h('span', { class: 'punto' }), 'En vivo'] : ['Se actualiza cada 15 s']));
        clearInterval(sondeo);
        sondeo = setInterval(() => { if (!document.hidden) cargar(); }, abiertas > 0 ? 60000 : 15000);
      };
      marcar();
      const r = await pedir('/api/resumen');
      if (cerrado || !r.ok || !window.EventSource) return;
      const comunidades = [...new Set((r.datos?.porComunidad || []).map((c) => c.comunidad).filter(Boolean))];
      if (!comunidades.length || comunidades.length > 3) return;
      const escuchar = (c) => {
        const es = new EventSource(`/api/jornada/${encodeURIComponent(c)}/en-vivo`);
        let abierta = false;
        es.onopen = () => { if (!abierta) { abierta = true; abiertas++; marcar(); } };
        es.onerror = () => {
          if (abierta) { abierta = false; abiertas--; marcar(); }
          // El navegador reintenta un corte, pero no un 503 (el servidor arrancando).
          if (es.readyState === EventSource.CLOSED) setTimeout(() => { if (!cerrado) escuchar(c); }, 15000);
        };
        for (const ev of ['alta', 'estudio', 'visita', 'interpretacion', 'avisado', 'duplicado', 'actualizacion', 'conflicto']) es.addEventListener(ev, pedirRecarga);
        fuentes.push(es);
      };
      comunidades.forEach(escuchar);
    }
    const alVolver = () => { if (!document.hidden && !primera) cargar(); };
    document.addEventListener('visibilitychange', alVolver);

    pintarAutores();
    await cargar();
    return () => {
      cerrado = true; fuentes.forEach((f) => f.close()); clearInterval(sondeo); clearTimeout(recarga);
      document.removeEventListener('visibilitychange', alVolver); cajon.cerrar();
    };

    // ----- Panel lateral: la bitácora de una paciente (sin datos clínicos) -----
    function cajonFolio() {
      const titulo = h('h2', { class: 'mono', id: 'cajon-titulo' });
      const meta = h('p', { class: 'nota' });
      const contenido = h('div', { class: 'cajon-cuerpo' });
      const filtrar = h('button', { class: 'boton secundario chico', type: 'button' }, 'Filtrar la lista por este folio');
      const expediente = h('a', { class: 'boton secundario chico' }, 'Abrir expediente');
      const el = h('dialog', { class: 'cajon', 'aria-labelledby': 'cajon-titulo' },
        h('div', { class: 'cajon-cabeza' },
          h('div', {}, h('p', { class: 'nota' }, 'Bitácora de la paciente'), titulo),
          h('button', { class: 'boton quieto cerrar', type: 'button', 'aria-label': 'Cerrar', onclick: () => cerrar() },
            s('svg', { viewBox: '0 0 16 16', class: 'icono', 'aria-hidden': 'true' }, s('path', { d: 'M3.5 3.5l9 9M12.5 3.5l-9 9', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round' })))),
        meta, contenido,
        h('div', { class: 'cajon-pie' }, filtrar, expediente, h('p', { class: 'nota' }, 'Aquí solo va quién, qué y cuándo. Los resultados están en el expediente.')));
      let origen = null, pedido = 0;
      el.addEventListener('click', (ev) => { if (ev.target === el) cerrar(); }); // clic en el fondo
      el.addEventListener('close', () => { origen?.focus?.(); });
      function cerrar() { if (el.open) el.close(); }

      async function abrir(folio, pacienteId, desde) {
        origen = desde;
        const yo = ++pedido;
        titulo.textContent = folio || pacienteId.slice(0, 8).toLowerCase();
        meta.textContent = 'Cargando…';
        contenido.replaceChildren(esqueletoBitacora(3));
        filtrar.hidden = !folio;
        expediente.href = hrefExpediente(pacienteId);
        filtrar.onclick = () => { filtros.folio = folio.toUpperCase(); buscaFolio.value = filtros.folio; filtros.tipo = ''; cerrar(); cambio(); };
        if (!el.open) el.showModal();
        const r = await pedir(conQuery('/api/bitacora', { limite: '200', pacienteId }));
        if (yo !== pedido || cerrado) return;
        if (!r.ok) { meta.textContent = ''; contenido.replaceChildren(h('p', { class: 'error' }, `No se pudo leer (${porque(r)}).`)); return; }
        const filas = distinguirHomonimos(r.datos || []).filter((f) => f.pacienteId === pacienteId || f.otraPacienteId === pacienteId)
          .sort((a, b) => cadena(b.cuando).localeCompare(cadena(a.cuando)));
        if (!filas.length) { meta.textContent = 'Sin movimientos.'; contenido.replaceChildren(); return; }
        const primero = filas[filas.length - 1].cuando;
        meta.textContent = `${resumenGrupos(filas)} · desde ${cuando(primero)}`;
        const ctx = {
          ella: true,
          folio: () => null,
          // Si esta paciente es la «otra» del duplicado, la otra ficha es la de la fila.
          otra: (f) => (f.otraPacienteId === pacienteId ? h('span', { class: 'mono folio' }, f.folio || 'otra ficha')
            : f.otraPacienteId ? h('span', { class: 'mono folio' }, folios.get(f.otraPacienteId) || 'otra ficha') : null),
        };
        contenido.replaceChildren(...porDia(filas).map((d) => h('section', { class: 'dia-bloque' },
          cabezaDia(d, d.filas.length),
          h('ol', { class: 'movs' }, d.filas.map((f) => filaMov(f, ctx))))));
      }
      return { el, abrir, cerrar };
    }
  }
  function esqueletoBitacora(k = 6) {
    return h('div', { 'aria-hidden': 'true', class: 'esqueleto-mov' }, Array.from({ length: k }, (_, i) => h('div', {},
      h('div', { class: 'hueso', style: 'height:14px;width:40px' }), h('div', { class: 'hueso', style: 'height:28px;width:28px;border-radius:50%' }),
      h('div', { class: 'hueso', style: `height:16px;width:${[62, 48, 70, 54, 40, 66][i % 6]}%` }))));
  }

  // ---------- 6. Asistente ----------
  // Las cifras las calcula la API. El modelo de Apple viene apagado; encendido, solo redacta.
  const sugeridas = (comunidad) => [
    `¿Cuántas mujeres${cadena(comunidad).trim() ? ` de ${comunidad.trim()}` : ''} tienen un BI-RADS 4 sin atender?`,
    'Resume la jornada de hoy',
    ...(captura('papanicolaou') ? ['¿Qué papanicolaous llevan más tiempo esperando?'] : []),
  ];
  const turnos = []; // la conversación sigue ahí si cambias de vista y regresas
  let modeloCaliente = false;

  function botonPreguntar(q) {
    // La mascota es la cara del asistente; sin mascota.js queda el globo de antes.
    const cara = mascota('reposo', { tamano: 26, sobreRosa: true }) || s('svg', { viewBox: '0 0 16 16', class: 'icono', 'aria-hidden': 'true' },
      s('path', { d: 'M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linejoin': 'round' }));
    return h('a', { class: 'boton principal flotante', href: '#/' + conQuery('asistente', { comunidad: q.comunidad }) }, cara, 'Preguntar');
  }

  async function vistaAsistente(vista, q) {
    document.title = 'Asistente · Expediente Rosa';
    let cerrado = false;
    const comunidad = q.comunidad || '';
    const sel = h('select', { 'aria-label': 'Comunidad', onchange: (ev) => ir('asistente', { comunidad: ev.target.value }) }, h('option', { value: '' }, 'Todas'));
    const llenarSel = () => {
      const nombres = new Set(comunidadesConocidas.map((c) => c.comunidad));
      if (comunidad) nombres.add(comunidad);
      sel.replaceChildren(h('option', { value: '' }, 'Todas'), ...[...nombres].sort((a, b) => a.localeCompare(b, 'es')).map((c) => h('option', { value: c, selected: c === comunidad }, c)));
    };
    llenarSel();
    if (!comunidadesConocidas.length) pedir('/api/resumen').then((r) => {
      if (cerrado || !r.ok) return;
      for (const c of r.datos?.porComunidad || []) if (c.estado !== 'Sin estado' && !comunidadesConocidas.some((x) => x.comunidad === c.comunidad)) comunidadesConocidas.push({ comunidad: c.comunidad, estado: c.estado });
      llenarSel();
    });

    // La cara del asistente, junto a donde se le pregunta: busca mientras el modelo redacta.
    const avatar = avatarAsistente = mascota(turnos.some((t) => t.estado === 'pensando') ? 'buscando' : 'reposo', { tamano: 44 });
    const campo = h('input', { id: 'pregunta', name: 'pregunta', autocomplete: 'off', maxlength: '500', required: true, placeholder: 'Escribe una pregunta' });
    const boton = h('button', { class: 'boton principal', type: 'submit' }, 'Preguntar');
    const lista = h('ol', { class: 'turnos', 'aria-label': 'Respuestas, la más nueva primero', 'aria-live': 'polite' });
    const form = h('form', {
      class: 'preguntar', role: 'search',
      onsubmit: (ev) => { ev.preventDefault(); enviar(campo.value); },
    },
      h('label', { class: 'solo-lector', for: 'pregunta' }, 'Pregunta'),
      h('div', { class: 'fila-pregunta' }, campo, boton),
      h('div', { class: 'chips', role: 'group', 'aria-label': 'Preguntas sugeridas' },
        sugeridas(comunidad || comunidadesConocidas[0]?.comunidad).map((t) => h('button', { class: 'chip', type: 'button', onclick: () => { campo.value = t; enviar(t); } }, t))));

    vista.append(
      h('div', { class: 'encabezado' },
        h('div', {}, h('h1', {}, 'Asistente'), h('p', { class: 'meta' }, 'Las cifras salen de la base y las calcula la API, sin nube.')),
        h('div', { class: 'derecha' }, h('label', { class: 'campo' }, h('span', {}, 'Comunidad'), sel))),
      h('section', { class: 'panel asistente' + (avatar ? ' con-avatar' : '') }, avatar, form),
      lista);

    function enviar(texto) {
      const pregunta = texto.trim();
      if (!pregunta) { campo.focus(); return; }
      if (turnos.some((t) => t.estado === 'pensando')) return; // una a la vez: el modelo responde en fila
      const t = { pregunta, comunidad, estado: 'pensando', inicio: Date.now(), r: null, el: null };
      turnos.unshift(t);
      campo.value = '';
      pintarLista();
      preguntarTurno(t);
    }
    alCambiar = actualizarBoton;

    function actualizarBoton() {
      const ocupado = turnos.some((t) => t.estado === 'pensando');
      boton.disabled = ocupado;
      boton.textContent = ocupado ? 'Pensando…' : 'Preguntar';
      form.querySelectorAll('.chip').forEach((c) => { c.disabled = ocupado; });
    }

    function pintarLista() {
      lista.replaceChildren(...turnos.map((t) => { t.el = h('li', { class: 'turno' }); pintarTurno(t); return t.el; }));
      actualizarBoton();
    }

    // Reloj de la espera: solo mientras hay una respuesta en camino y la vista está abierta.
    const reloj = setInterval(() => { for (const t of turnos) if (t.estado === 'pensando') pintarTurno(t); }, 1000);

    pintarLista();
    if (!turnos.length) campo.focus();
    return () => { cerrado = true; clearInterval(reloj); alCambiar = () => {}; avatarAsistente = null; };
  }

  // La vista abierta avisa aquí cuándo cambia el estado (para el botón y los chips).
  let alCambiar = () => {};
  let avatarAsistente = null;
  async function preguntarTurno(t) {
    t.estado = 'pensando'; t.inicio = Date.now();
    pintarTurno(t); alCambiar();
    if (avatarAsistente) Mascota.cambiar(avatarAsistente, 'buscando');
    const r = await pedir('/api/asistente', { metodo: 'POST', cuerpo: { pregunta: t.pregunta, comunidad: t.comunidad || undefined } });
    if (r.ok && r.datos?.respuesta) { t.estado = 'listo'; t.r = r.datos; if (r.datos.motor === 'apple') modeloCaliente = true; }
    else {
      t.estado = 'error';
      t.error = `No se pudo responder (${porque(r)}). Intenta otra vez.`;
    }
    pintarTurno(t); alCambiar();
    // Contenta 2 s cuando llega la respuesta; si falló, de vuelta a reposo.
    if (avatarAsistente) {
      if (t.estado === 'listo') Mascota.cambiar(avatarAsistente, 'contenta', { volver: 'reposo', tras: 2000 });
      else Mascota.cambiar(avatarAsistente, 'reposo');
    }
  }

  function pintarTurno(t) {
    if (!t.el) return;
    const preguntaEl = h('p', { class: 'turno-pregunta' }, t.pregunta, t.comunidad ? h('span', { class: 'tenue' }, ` · ${t.comunidad}`) : null);
    let tarjeta;
    if (t.estado === 'pensando') {
      const s = Math.floor((Date.now() - t.inicio) / 1000);
      tarjeta = h('div', { class: 'respuesta pensando', role: 'status' },
        h('div', { class: 'pensando-linea' }, h('span', { class: 'puntos', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), h('b', {}, 'Pensando en esta Mac…'), h('span', { class: 'tenue num' }, `${s} s`)),
        !modeloCaliente && s >= 5 ? h('p', { class: 'nota' }, 'La primera respuesta tarda hasta 30 s mientras el modelo carga. Las siguientes, unos segundos.') : null);
    } else if (t.estado === 'error') {
      tarjeta = h('div', { class: 'respuesta' }, h('p', { class: 'error' }, t.error),
        h('button', { class: 'boton secundario chico', type: 'button', onclick: () => reintentar(t) }, 'Reintentar'));
    } else {
      const r = t.r;
      const apple = r.motor === 'apple';
      tarjeta = h('div', { class: 'respuesta' },
        h('p', { class: 'respuesta-texto' }, conFolios(r.respuesta, r.datosUsados?.folios || {})),
        h('div', { class: 'respuesta-pie' },
          h('span', { class: 'sello ' + (apple ? 'apple' : 'cifras'), title: apple ? 'Redactado por Foundation Models en la Mac donde corre la API. Las cifras las calculó la API.' : (r.motivo ? `Sin modelo: ${r.motivo}` : 'Sin modelo') },
            h('span', { class: 'punto' }), apple ? 'Modelo de Apple · en esta Mac · sin nube' : 'Sin modelo: cifras directas'),
          !apple && r.motivo ? h('span', { class: 'nota' }, r.motivo[0].toUpperCase() + r.motivo.slice(1)) : null,
          r.ms ? h('span', { class: 'nota num' }, `${(r.ms / 1000).toLocaleString('es-MX', { maximumFractionDigits: 1 })} s`) : null),
        datosUsados(r.datosUsados));
    }
    t.el.replaceChildren(preguntaEl, tarjeta);
  }

  function reintentar(t) {
    if (turnos.some((x) => x.estado === 'pensando')) return; // una a la vez
    preguntarTurno(t);
  }

  // Folios clicables: llevan a Seguimiento o a Patología con la fila elegida.
  function conFolios(texto, folios) {
    const llaves = Object.keys(folios).sort((a, b) => b.length - a.length).map((f) => f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (!llaves.length) return texto;
    const partes = texto.split(new RegExp(`\\b(${llaves.join('|')})\\b`, 'g'));
    return partes.map((x, i) => {
      if (i % 2 === 0) return x;
      const destino = folios[x];
      if (!destino) return h('span', { class: 'mono folio' }, x);
      return h('a', { class: 'mono folio', href: '#/' + conQuery(destino, { folio: x }), title: destino === 'patologia' ? 'Ver en Patología' : 'Ver en Seguimiento' }, x);
    });
  }

  const ETIQUETA_INTENCION = { seguimiento: 'Seguimiento', patologia: 'Patología pendiente', hoy: 'Movimientos de hoy', paciente: 'Paciente', jornadas: 'Jornadas', general: 'Resumen' };
  function datosUsados(d) {
    if (!d) return null;
    const MAX = 10;
    const tabla = (titulo, cabezas, filas, celdas) => filas.length ? h('div', { class: 'du-bloque' },
      h('h3', {}, titulo, h('span', { class: 'tenue' }, ` · ${n(filas.length)}`)),
      h('div', { class: 'tabla-caja' }, h('table', {},
        h('thead', {}, h('tr', {}, cabezas.map((c) => h('th', { scope: 'col', class: c.n ? 'n' : null }, c.t || c)))),
        h('tbody', {}, filas.slice(0, MAX).map((f) => h('tr', {}, celdas(f).map((c, i) => h('td', { class: cabezas[i].n ? 'n' : null }, c))))))),
      filas.length > MAX ? h('p', { class: 'nota' }, `y ${n(filas.length - MAX)} más`) : null) : null;
    const plazo = (dias) => (dias < 0 ? `Vencido hace ${plural(-dias, 'día', 'días')}` : dias === 0 ? 'Vence hoy' : `Quedan ${plural(dias, 'día', 'días')}`);
    const filtros = [d.filtros?.comunidad, d.filtros?.estado, d.filtros?.clasificacion, d.filtros?.tipo && TIPO_ESTUDIO[d.filtros.tipo], d.filtros?.soloVencidos && 'solo vencidos'].filter(Boolean);
    const r = d.resumen || {};
    const bloques = {
      seguimiento: () => tabla('Seguimiento sin atender', ['Folio', 'Estudio', 'Clasificación', 'Plazo', 'Comunidad'], d.seguimiento || [],
        (f) => [h('span', { class: 'mono' }, f.folio), TIPO_ESTUDIO[f.tipo] || f.tipo, f.clasificacion || f.motivo, plazo(f.diasRestantes), f.comunidad]),
      patologia: () => tabla('Papanicolaous esperando', ['Folio', { t: 'Días esperando', n: true }, 'Comunidad'], d.patologia || [],
        (f) => [h('span', { class: 'mono' }, f.folio), n(f.diasEsperando), f.comunidad]),
      jornadas: () => tabla('Jornadas programadas', ['Fecha', 'Comunidad', { t: 'Pacientes', n: true }, { t: 'Pendientes', n: true }], d.jornadas || [],
        (j) => [fechaCorta(j.fecha), `${j.comunidad} · ${j.estado}`, n(j.pacientesPrevias), n(j.estudiosPendientes)]),
      hoy: () => tabla('Bitácora', ['Cuándo', 'Qué', 'Quién', 'Folio'], d.bitacora || [],
        (b) => [cuando(b.cuando), QUE[b.tipo] || b.tipo, b.autor, b.folio ? h('span', { class: 'mono' }, b.folio) : '—']),
      paciente: () => (d.pacientes || []).map((p) => h('div', { class: 'du-bloque' },
        h('h3', {}, `${p.nombre} `, h('span', { class: 'mono tenue' }, p.folio), h('span', { class: 'tenue' }, ` · ${p.comunidad}`)),
        tabla('Estudios', ['Fecha', 'Estudio', 'Resultado', 'Clasificación'], p.estudios || [],
          (e) => [fechaCorta(e.fecha), TIPO_ESTUDIO[e.tipo] || e.tipo, e.etapa === 'en-laboratorio' ? 'En laboratorio' : e.resultado, e.clasificacion || '—']),
        tabla('Visitas', ['Fecha', 'Comunidad', 'Jornada'], p.visitas || [], (v) => [fechaCorta(v.fecha), v.comunidad, v.jornada || '—']))),
    };
    const orden = { seguimiento: ['seguimiento'], patologia: ['patologia'], hoy: ['hoy', 'patologia'], paciente: ['paciente'], jornadas: ['jornadas'], general: ['seguimiento', 'patologia', 'jornadas'] }[d.intencion] || [];
    const resto = ['seguimiento', 'patologia', 'jornadas', 'hoy'].filter((k) => !orden.includes(k));
    return h('details', { class: 'datos-usados' },
      h('summary', {}, h('b', {}, 'Datos usados'), h('span', { class: 'tenue' }, ` · ${ETIQUETA_INTENCION[d.intencion] || d.intencion}${filtros.length ? ' · ' + filtros.join(', ') : ''}`)),
      h('div', { class: 'du-cuerpo' },
        d.calculada ? h('div', { class: 'du-bloque' }, h('h3', {}, 'Cifras calculadas por la API'), h('p', { class: 'du-calculada' }, d.calculada)) : null,
        h('dl', { class: 'du-resumen' },
          [['Personas', r.personas], ['Estudios', r.estudios], ['Anormales', r.anormales], ['Esperan patólogo', r.pendientesPatologia], ['En seguimiento', r.enSeguimiento], ['Vencidos', r.seguimientoVencido]]
            .map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, n(v))))),
        orden.flatMap((k) => bloques[k]()),
        h('details', { class: 'du-mas' }, h('summary', {}, 'Todo lo demás que recibió el modelo'), resto.flatMap((k) => bloques[k]())),
        h('p', { class: 'nota' }, `${n(d.caracteres)} caracteres de contexto. Nada sale de este servidor.`)));
  }

  // ---------- Arranque ----------
  // Igual al de la app (ios/.../Arranque.swift): fondo rosa, la mascota salta y saluda,
  // «Para» y la organización abajo, y a 1 s se desvanece (0.35 s) hacia lo que hay debajo.
  // Todo con animaciones CSS; al terminar se quita. Decorativo: el contenido de abajo ya está listo.
  const arrancar = () => new Promise((listo) => {
    const cara = mascota('saluda', { tamano: 160, sobreRosa: true });
    if (!cara) return listo();
    const capa = h('div', { class: 'arranque', 'aria-hidden': 'true' },
      cara,
      h('div', { class: 'para' }, h('b', {}, 'Para'), logoOrg(34, '') || h('b', {}, org.nombre), org.nombreLegal ? h('small', {}, org.nombreLegal) : null));
    let quitada = false;
    const quitar = () => { if (quitada) return; quitada = true; capa.remove(); listo(); };
    capa.addEventListener('animationend', (ev) => { if (ev.target === capa) quitar(); });
    capa.addEventListener('click', quitar);
    setTimeout(quitar, 4000); // por si la pestaña estaba oculta y la animación no corrió
    document.body.append(capa);
  });

  // Alto real de la barra (en teléfono la navegación baja a otra fila): los encabezados fijos se pegan debajo.
  const barraEl = $('#barra');
  if (window.ResizeObserver) new ResizeObserver(() => document.documentElement.style.setProperty('--alto-barra', `${barraEl.offsetHeight}px`)).observe(barraEl);

  // «Ir al contenido» mueve el foco sin tocar el hash: el hash es la ruta, y #vista mandaba al tablero.
  $('.saltar')?.addEventListener('click', (ev) => {
    ev.preventDefault();
    const vista = $('#vista');
    (vista.querySelector('h1[tabindex]') || vista).focus();
    ev.currentTarget.blur?.();
  });

  // La organización se pide con límite de tiempo: si el servidor no contesta, se dice y se reintenta
  // (solo cada 5 s o con el botón). Una respuesta que no es 200 sigue con los valores de fábrica, como antes.
  const ESPERA_ORG = 10000;
  let arranqueListo;
  async function arrancarPanel() {
    const vista = $('#vista');
    vista.setAttribute('aria-busy', 'true');
    vista.replaceChildren(h('p', { class: 'cargando', role: 'status' }, 'Cargando…'));
    const corte = new AbortController();
    const reloj = setTimeout(() => corte.abort(), ESPERA_ORG);
    let o = null, sinRespuesta = false;
    try {
      const r = await fetch('/api/organizacion', { signal: corte.signal });
      o = r.ok ? await r.json() : null;
    } catch {
      sinRespuesta = true;
    }
    clearTimeout(reloj);
    if (sinRespuesta && !DEMO) {
      vista.removeAttribute('aria-busy');
      document.title = 'Sin servidor · Expediente Rosa';
      const otraVez = setTimeout(arrancarPanel, 5000);
      vista.replaceChildren(h('section', { class: 'panel' },
        h('h1', {}, 'El servidor no contesta'),
        h('p', { role: 'status' }, 'Puede estar arrancando o tardar más de lo normal. Se vuelve a intentar solo cada 5 segundos.'),
        h('p', {}, 'Si ya habías entrado, tu sesión sigue abierta: no dejes este equipo solo.'),
        h('button', { class: 'boton secundario', type: 'button', onclick: () => { clearTimeout(otraVez); arrancarPanel(); } }, 'Reintentar')));
      return;
    }
    if (o) usarOrganizacion(o);
    arranqueListo = org.nombre ? arrancar() : Promise.resolve();
    window.addEventListener('hashchange', mostrar);
    mostrar();
  }
  arrancarPanel();
})();
