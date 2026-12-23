package expedienterosa.app.pantallas

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import expedienterosa.app.R
import expedienterosa.app.datos.Contexto
import expedienterosa.app.datos.EnCola
import expedienterosa.app.datos.EstadoSync
import expedienterosa.app.datos.Telefono
import expedienterosa.nucleo.DatoInvalido
import expedienterosa.nucleo.Falla
import expedienterosa.nucleo.TipoFalla
import expedienterosa.nucleo.claveComunidad
import expedienterosa.nucleo.explicarRechazo
import expedienterosa.nucleo.nombreCompleto
import expedienterosa.nucleo.nombreEvento
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import java.time.LocalDate

/** Un registro que no entró, con el nombre de la paciente para poder avisar. */
data class Rechazado(val quien: String, val cola: EnCola, val capturo: String = "otra cuenta")

data class EstadoCola(val porMandar: Int = 0, val rechazados: List<Rechazado> = emptyList(), val conflictos: Int = 0)

data class EstadoPreparar(val bajando: Boolean = false, val bajadas: Int? = null, val error: String? = null)

class JornadaModelo(private val telefono: Telefono) : ViewModel() {
    val sync: StateFlow<EstadoSync> = telefono.sync
    val cola: StateFlow<EstadoCola> = combine(telefono.base.tablas().verCola(), telefono.fichas) { cola, fichas ->
        val pacientes = fichas.todas.associate { it.id to it.paciente }
        EstadoCola(
            cola.count { it.falta }, cola.filter { it.rechazada }.map { r ->
                pacientes[r.pacienteId]?.let { Rechazado(it.nombreCompleto, r, it.creadaPor) } ?: Rechazado("Paciente que ya no está en el teléfono", r)
            },
            cola.count { it.conflictoId != null },
        )
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), EstadoCola())
    private val _preparar = MutableStateFlow(EstadoPreparar())
    val preparar: StateFlow<EstadoPreparar> = _preparar

    fun sincronizar() { viewModelScope.launch { telefono.ponerAlDia() } }

    fun bajar(comunidad: String, entidad: String) {
        if (_preparar.value.bajando) return
        _preparar.value = EstadoPreparar(bajando = true)
        viewModelScope.launch {
            _preparar.value = try {
                EstadoPreparar(bajadas = telefono.prepararComunidad(comunidad, entidad))
            } catch (f: Falla) {
                EstadoPreparar(error = "${f.mensaje} ${if (f.tipo == TipoFalla.SESION_VENCIDA) f.tipo.queHacer else "Inténtalo otra vez."}")
            } catch (e: DatoInvalido) {
                EstadoPreparar(error = e.message)
            }
        }
    }

    /** Para nombrar a las del aviso que sí están en el teléfono. */
    val nombres: StateFlow<Map<String, String>> = telefono.fichas
        .map { f -> f.todas.associate { it.id to (f.viva(it.id) ?: it).paciente.nombreCompleto } }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyMap())
    private val _buscada = MutableStateFlow(EstadoGuardar<String>())
    val buscada: StateFlow<EstadoGuardar<String>> = _buscada

    fun buscar(paciente: String) {
        if (_buscada.value.guardando) return
        _buscada.value = EstadoGuardar(guardando = true)
        viewModelScope.launch {
            _buscada.value = try {
                telefono.traerPaciente(paciente)
                EstadoGuardar(listo = paciente)
            } catch (f: Falla) {
                EstadoGuardar(error = when (f.tipo) {
                    TipoFalla.NO_EXISTE -> "El servidor no tiene a esta paciente. Avisa a coordinación."
                    TipoFalla.SESION_VENCIDA, TipoFalla.SIN_PERMISO -> "${f.mensaje} ${f.tipo.queHacer}"
                    else -> "${f.mensaje} Inténtalo otra vez con señal."
                })
            }
        }
    }

    fun abierta() { _buscada.value = EstadoGuardar() }

    fun enterado(estudios: Set<String>) { viewModelScope.launch { intentar { telefono.enterado(estudios) } } }

    fun salir() {
        viewModelScope.launch {
            try {
                telefono.salir()
            } catch (f: Falla) {
                _preparar.value = EstadoPreparar(error = "No se pudo salir. ${f.mensaje} ${f.tipo.queHacer}")
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun JornadaPantalla(modelo: JornadaModelo, contexto: Contexto, haySenal: Boolean, sinBloqueo: Boolean, entrar: () -> Unit, abrir: (String) -> Unit) {
    val sync by modelo.sync.collectAsStateWithLifecycle()
    val cola by modelo.cola.collectAsStateWithLifecycle()
    val preparar by modelo.preparar.collectAsStateWithLifecycle()
    val nombres by modelo.nombres.collectAsStateWithLifecycle()
    val buscada by modelo.buscada.collectAsStateWithLifecycle()
    LaunchedEffect(buscada.listo) { buscada.listo?.let { modelo.abierta(); abrir(it) } }
    var saliendo by rememberSaveable { mutableStateOf(false) }
    if (saliendo) Confirmar("¿Salir?", textoSalir(cola.porMandar, haySenal), "Salir", modelo::salir) { saliendo = false }

    Scaffold(
        containerColor = rosa.fondo,
        topBar = { TopAppBar({ Text("Jornada", Modifier.semantics { heading() }) }, colors = TopAppBarDefaults.topAppBarColors(containerColor = rosa.fondo)) },
        contentWindowInsets = androidx.compose.foundation.layout.WindowInsets(0),
    ) { margen ->
        Column(Modifier.contenido(margen).verticalScroll(rememberScrollState()).padding(Espacio.l), Arrangement.spacedBy(Espacio.l), Alignment.CenterHorizontally) {
            if (contexto.vencida || sync.ultima?.falla?.tipo == TipoFalla.SESION_VENCIDA) {
                Tarjeta(Modifier.widthIn(max = ANCHO)) {
                    Seccion("Vuelve a entrar")
                    Text("La sesión ya no vale. Lo que capturaste sigue en el teléfono.", style = Letra.cuerpo)
                    if (contexto.rol.veResultados) Nota("Puedes seguir capturando. Los resultados se ven al volver a entrar.")
                    BotonPrincipal("Entrar", entrar)
                }
            }
            Pendientes(cola, contexto, sync, haySenal, abrir, modelo::sincronizar)
            if (contexto.porAvisar.isNotEmpty()) PorConfirmar(contexto.porAvisar, contexto.pacientePorConfirmar, contexto.avisosPorComprobar, nombres, buscada, modelo::buscar) { modelo.enterado(contexto.porAvisar - contexto.avisosPorComprobar) }
            Preparar(contexto, preparar, haySenal, modelo::bajar)
            Tarjeta(Modifier.widthIn(max = ANCHO)) {
                Seccion("Cuenta")
                Column {
                    Text("${contexto.cuenta?.nombre.orEmpty()} · ${contexto.rol.nombre}", style = Letra.cuerpo)
                    Nota(contexto.rol.permisos)
                }
                if (sinBloqueo) Aviso("Este teléfono no tiene bloqueo de pantalla. Ponle uno: aquí hay datos de salud.", rosa.ambar, R.drawable.ic_candado)
                BotonSecundario("Salir", { saliendo = true }, icono = R.drawable.ic_salir)
            }
        }
    }
}

fun textoSalir(porMandar: Int, haySenal: Boolean): String {
    val falta = when (porMandar) {
        0 -> ""
        1 -> "1 registro sin mandar. Se queda guardado y se manda cuando alguien vuelva a entrar. "
        else -> "$porMandar registros sin mandar. Se quedan guardados y se mandan cuando alguien vuelva a entrar. "
    }
    return falta + "Se borran de este teléfono las pacientes que ya se mandaron. Para volver a entrar necesitas señal" + if (haySenal) "." else ", y ahora no hay."
}

@Composable
private fun Pendientes(cola: EstadoCola, contexto: Contexto, sync: EstadoSync, haySenal: Boolean, abrir: (String) -> Unit, sincronizar: () -> Unit) = Tarjeta(Modifier.widthIn(max = ANCHO)) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f).semantics(mergeDescendants = true) {}) {
            Text("${cola.porMandar}", style = Letra.cifra)
            Text(if (cola.porMandar == 1) "registro por mandar" else "registros por mandar", color = rosa.secundario, style = Letra.cuerpo)
        }
        Mascota(sinSenal = !haySenal)
    }
    if (!haySenal) Aviso("Sin señal. Puedes seguir capturando.", rosa.ambar, R.drawable.ic_sin_senal)
    sync.ultima?.falla?.takeIf { it.tipo != TipoFalla.SESION_VENCIDA && haySenal }?.let { Aviso("${it.mensaje} ${it.tipo.queHacer}") }
    if (cola.rechazados.isNotEmpty()) {
        Aviso(if (cola.rechazados.size == 1) "1 registro no se pudo mandar" else "${cola.rechazados.size} registros no se pudieron mandar")
        for (r in cola.rechazados) Column(Modifier.semantics(mergeDescendants = true) {}) {
            Text("${r.quien} · ${nombreEvento(r.cola.tipo)}", style = Letra.nota.copy(fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold))
            Nota(explicarRechazo(r.cola.motivo, r.cola.tipo, r.capturo.takeIf { r.cola.esDeOtra(contexto.cuenta?.login) }, r.cola.pacienteId in contexto.noEstan))
        }
        for (r in cola.rechazados.filter { it.cola.pacienteId in contexto.noEstan }.distinctBy { it.cola.pacienteId }) {
            BotonSecundario("Ver a ${r.quien}", { abrir(r.cola.pacienteId) }, Modifier.fillMaxWidth())
        }
        Nota("Siguen guardados en este teléfono. No borres la app.")
    }
    if (cola.conflictos > 0) {
        val texto = if (cola.conflictos == 1) "1 registro espera a coordinación" else "${cola.conflictos} registros esperan a coordinación"
        Aviso("$texto: en el servidor ya había otra cosa.", rosa.ambar, R.drawable.ic_pendiente)
    }
    val ultima = sync.ultima
    if (ultima != null && ultima.falla == null && !sync.trabajando) {
        val c = ultima.cola
        val partes = listOfNotNull(
            cuantos(c.aplicados, "nuevo", "nuevos").takeIf { c.aplicados > 0 }, cuantos(c.repetidos, "ya estaba", "ya estaban").takeIf { c.repetidos > 0 },
            "${c.posiblesDuplicados.size} a revisar".takeIf { c.posiblesDuplicados.isNotEmpty() },
        )
        // Cuenta lo que hay en la cola y no lo de la última vuelta: lo apartado ya no se intenta y sigue sin mandarse.
        if (partes.isNotEmpty()) Aviso("Listo: ${partes.joinToString(", ")}", rosa.verde, R.drawable.ic_normal)
        else if (cola.porMandar == 0) Aviso("Todo al día", rosa.verde, R.drawable.ic_normal)
    }
    BotonPrincipal(if (sync.trabajando) "Sincronizando…" else "Sincronizar", sincronizar, icono = R.drawable.ic_sincronizar, activo = haySenal, trabajando = sync.trabajando)
}

/** El servidor no toma como definitiva la lectura de un papanicolaou si la cuenta que lo sube es de enfermería. */
@Composable
private fun PorConfirmar(
    estudios: Set<String>, pacientes: Map<String, String>, porComprobar: Set<String>, nombres: Map<String, String>, buscada: EstadoGuardar<String>, buscar: (String) -> Unit, enterado: () -> Unit,
) = Tarjeta(Modifier.widthIn(max = ANCHO)) {
    val cuantos = estudios.size
    Seccion("Resultados por confirmar")
    Aviso(
        if (cuantos == 1) "1 papanicolaou con lectura de un médico se subió con una cuenta de enfermería. Quedó pendiente hasta que patología lo confirme."
        else "$cuantos papanicolaous con lectura de un médico se subieron con una cuenta de enfermería. Quedaron pendientes hasta que patología los confirme.",
        rosa.ambar, R.drawable.ic_pendiente,
    )
    val ids = estudios.mapNotNull { pacientes[it] }.distinct()
    val sinNombre = ids.filter { it !in nombres }
    for (id in ids) {
        val texto = nombres[id]?.let { "Ver a $it" } ?: if (sinNombre.size == 1) "Buscar a la paciente" else "Buscar a la paciente ${sinNombre.indexOf(id) + 1}"
        BotonSecundario(texto, { buscar(id) }, Modifier.fillMaxWidth(), activo = !buscada.guardando)
    }
    if (sinNombre.isNotEmpty()) Nota("Sus datos se borraron de este teléfono al salir de la cuenta. Con señal se vuelven a bajar.")
    buscada.error?.let { Aviso(it) }
    val enDuda = estudios.count { it in porComprobar }
    if (enDuda > 0) Nota(
        "El servidor volvió a un respaldo. " + if (enDuda == 1) "De un papanicolaou se está comprobando de qué paciente es." else "De $enDuda papanicolaous se está comprobando de qué paciente son.",
    )
    if (estudios.any { it !in pacientes && it !in porComprobar }) Nota("De lo que se subió con una versión anterior de la app no se sabe de qué paciente es: pregunta en coordinación.")
    Text("Avisa a coordinación o a quien los capturó.", style = Letra.cuerpo)
    if (enDuda < estudios.size) BotonSecundario("Entendido", enterado, Modifier.fillMaxWidth()) // el que está en duda se queda hasta saber de quién es
}

private fun faltaron(cuantas: Int) = "${cuantos(cuantas, "paciente no se pudo bajar y no está", "pacientes no se pudieron bajar y no están")} en este teléfono"

@Composable
private fun Preparar(contexto: Contexto, estado: EstadoPreparar, haySenal: Boolean, bajar: (String, String) -> Unit) = Tarjeta(Modifier.widthIn(max = ANCHO)) {
    Seccion("Preparar jornada")
    Nota("Baja al teléfono las pacientes de la comunidad antes de salir.")
    // Las programadas se bajan solas al sincronizar; aquí se elige en cuál se está.
    for (j in contexto.jornadas) {
        val lista = contexto.preparadas[claveComunidad(j.comunidad)]
        val esta = claveComunidad(j.comunidad) == claveComunidad(contexto.comunidad)
        Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(Espacio.xs)) {
            Column(Modifier.semantics(mergeDescendants = true) {}) {
                Text(j.comunidad, style = Letra.seccion)
                Nota(listOfNotNull(runCatching { LocalDate.parse(j.fecha).larga() }.getOrDefault(j.fecha), j.municipio, j.estado.ifBlank { null }).joinToString(" · "))
                Nota(lista?.let { "${cuantos(it.pacientes, "paciente", "pacientes")} en el teléfono" } ?: "Sin bajar", color = if (lista != null && lista.faltan == 0) rosa.verde else rosa.ambar)
            }
            if (esta) Etiqueta("Jornada de hoy", rosa.rosa) else BotonSecundario("Elegir", { bajar(j.comunidad, j.estado) }, activo = haySenal && !estado.bajando)
        }
        HorizontalDivider()
    }
    var comunidad by rememberSaveable(contexto.comunidad) { mutableStateOf(contexto.comunidad) }
    var entidad by rememberSaveable(contexto.entidad) { mutableStateOf(contexto.entidad) }
    val estados = contexto.organizacion?.estados.orEmpty()
    if (estados.isNotEmpty()) Lista("Estado", entidad, listOf("" to "Sin elegir") + estados.map { it to it }, { entidad = it })
    Campo(if (contexto.jornadas.isEmpty()) "Comunidad" else "Otra comunidad", comunidad, { comunidad = it }, ultimo = true)
    estado.error?.let { Aviso(it) }
    val incompletas = contexto.preparadas.values.filter { it.faltan > 0 }
    estado.bajadas?.let { if (incompletas.isEmpty()) Aviso("${cuantos(it, "paciente", "pacientes")} en el teléfono", rosa.verde, R.drawable.ic_normal) }
    for (p in incompletas) Aviso("${p.comunidad}: ${faltaron(p.faltan)}. Antes de salir, actualiza la app o avisa a coordinación.")
    BotonSecundario(if (estado.bajando) "Bajando…" else "Bajar", { bajar(comunidad, entidad) }, Modifier.fillMaxWidth(), activo = haySenal && !estado.bajando && comunidad.isNotBlank())
}
