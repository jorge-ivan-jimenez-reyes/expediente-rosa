package expedienterosa.app.pantallas

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import expedienterosa.app.R
import expedienterosa.app.datos.Contexto
import expedienterosa.app.datos.EnCola
import expedienterosa.app.datos.Telefono
import expedienterosa.nucleo.Conducta
import expedienterosa.nucleo.EstudioLocal
import expedienterosa.nucleo.Etapa
import expedienterosa.nucleo.Ficha
import expedienterosa.nucleo.GrupoVisita
import expedienterosa.nucleo.TipoEstudio
import expedienterosa.nucleo.agruparVisitas
import expedienterosa.nucleo.diaDe
import expedienterosa.nucleo.explicarRechazo
import expedienterosa.nucleo.hoy
import expedienterosa.nucleo.nombreCompleto
import expedienterosa.nucleo.nombreEvento
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale

data class EstadoExpediente(
    val cargando: Boolean = true,
    val ficha: Ficha? = null,
    val grupos: List<GrupoVisita> = emptyList(),
    /** De esta paciente, lo que falta mandar o espera a coordinación. */
    val cola: List<EnCola> = emptyList(),
    val hoy: LocalDate = LocalDate.MIN,
    val vinoHoy: Boolean = false,
    /** Lo que bajó antes de restaurar un respaldo y no ha vuelto: puede ser de otra paciente. */
    val porConciliar: List<String> = emptyList(),
)

class ExpedienteModelo(private val telefono: Telefono, private val id: String) : ViewModel() {
    private val t = telefono.base.tablas()

    /** Junta los estudios y visitas de las fichas que coordinación unió: cambia sola si se unen con esto abierto. */
    @OptIn(ExperimentalCoroutinesApi::class)
    val estado: StateFlow<EstadoExpediente> = telefono.fichas.flatMapLatest { fichas ->
        val juntas = fichas.juntas(id)
        combine(t.verVisitas(juntas), t.verEstudios(juntas), t.verCola(), telefono.contexto) { todasVisitas, todosEstudios, cola, contexto ->
            val (visitasEnDuda, visitas) = todasVisitas.partition { it.visita.id in contexto.porConciliar }
            val (estudiosEnDuda, estudios) = todosEstudios.partition { it.estudio.id in contexto.porConciliar }
            val hoy = telefono.reloj.hoy()
            val zona = telefono.reloj.zone
            EstadoExpediente(
                false, fichas.viva(id), agruparVisitas(visitas.map { it.visita }, estudios.map { it.estudio }, zona),
                cola.filter { it.pacienteId in juntas }, hoy, visitas.any { diaDe(it.visita.fecha, zona) == hoy },
                visitasEnDuda.map { "Visita" to it.visita.fecha }.plus(estudiosEnDuda.map { nombreTipo(it.estudio.tipo) to it.estudio.fecha })
                    .map { (que, cuando) -> "$que · ${diaDe(cuando, zona)?.larga() ?: "sin fecha"}" },
            )
        }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), EstadoExpediente())

    private val _guardar = MutableStateFlow(EstadoGuardar<String>())
    val guardar: StateFlow<EstadoGuardar<String>> = _guardar

    fun registrarVisita() {
        val ficha = estado.value.ficha ?: return
        if (_guardar.value.guardando) return
        _guardar.value = EstadoGuardar(guardando = true)
        viewModelScope.launch { _guardar.value = intentar { telefono.capturar { visita(ficha.id).id } } }
    }

    fun avisado() = _guardar.update { it.copy(listo = null) }
}

private val FECHA = DateTimeFormatter.ofPattern("d 'de' MMMM 'de' yyyy", Locale.forLanguageTag("es-MX"))
fun LocalDate.larga(): String = format(FECHA)

@Composable
fun ExpedientePantalla(
    modelo: ExpedienteModelo, contexto: Contexto, avisos: SnackbarHostState, atras: () -> Unit,
    editar: (String) -> Unit, agregarEstudio: (String) -> Unit, volverARegistrar: (String) -> Unit, avisar: (String) -> Unit,
) {
    val e by modelo.estado.collectAsStateWithLifecycle()
    val guardar by modelo.guardar.collectAsStateWithLifecycle()
    LaunchedEffect(guardar.listo) { if (guardar.listo != null) { modelo.avisado(); avisar("Visita guardada. Se manda cuando haya señal.") } }
    val ficha = e.ficha
    val rol = contexto.rol
    // Un alta que el servidor no aceptó la arregla quien la capturó, sea del rol que sea: todavía no es una corrección.
    val noEsta = ficha?.id in contexto.noEstan
    val altaMala = e.cola.firstOrNull { it.altaMala }
    val corrige = if (altaMala == null) rol.corrigeDatos else !altaMala.esDeOtra(contexto.cuenta?.login)
    Scaffold(
        containerColor = rosa.fondo,
        snackbarHost = { SnackbarHost(avisos) }, // aquí y no en la raíz: así no tapa el botón de abajo
        topBar = {
            BarraDetalle("Expediente", atras) {
                if (ficha != null && !noEsta && corrige) TextButton({ editar(ficha.id) }) { Text("Editar datos") }
            }
        },
        bottomBar = {
            if (ficha != null && noEsta) AccionAbajo { BotonPrincipal("Volver a registrarla", { volverARegistrar(ficha.id) }, icono = R.drawable.ic_nueva) }
            if (ficha != null && !noEsta && (rol.registraVisitas || rol.agregaEstudios)) AccionAbajo {
                guardar.error?.let { Aviso(it) }
                if (rol.registraVisitas) BotonPrincipal(
                    if (e.vinoHoy) "Visita de hoy registrada" else "Registrar visita", modelo::registrarVisita,
                    icono = R.drawable.ic_visita, activo = !e.vinoHoy, trabajando = guardar.guardando,
                )
                if (rol.agregaEstudios) BotonPrincipal("Agregar estudio", { agregarEstudio(ficha.id) }, icono = R.drawable.ic_agregar)
            }
        },
    ) { margen ->
        Column(Modifier.contenido(margen).verticalScroll(rememberScrollState()).padding(Espacio.l), Arrangement.spacedBy(Espacio.l), Alignment.CenterHorizontally) {
            when {
                ficha != null -> {
                    Encabezado(ficha, contexto, e.hoy)
                    if (noEsta) Perdida(ficha.paciente.nombreCompleto, e.cola.count { it.falta })
                    else if (ficha.id in contexto.fichasPorConciliar) Aviso("El servidor volvió a un respaldo y no ha vuelto a mandar a esta paciente. Confirma con ella que son sus datos.", rosa.ambar, R.drawable.ic_pendiente)
                    if (e.cola.isNotEmpty()) SinMandar(e.cola, ficha.paciente.creadaPor, contexto.cuenta?.login, noEsta)
                    if (e.porConciliar.isNotEmpty()) PorConciliar(e.porConciliar)
                    Visitas(e, contexto)
                }
                !e.cargando -> Nota("Esta paciente ya no está en el teléfono. Búscala otra vez.")
            }
        }
    }
}

@Composable
private fun Encabezado(f: Ficha, contexto: Contexto, hoy: LocalDate) = Column(Modifier.widthIn(max = ANCHO).fillMaxWidth(), Arrangement.spacedBy(Espacio.xs)) {
    val p = f.paciente
    Text(p.nombreCompleto, Modifier.semantics { heading() }, color = rosa.texto, style = Letra.titulo)
    Text(p.subtitulo(hoy), color = rosa.texto, style = Letra.cuerpo)
    val etiqueta = contexto.organizacion?.etiquetas?.idExterno ?: "Identificador"
    val extra = listOfNotNull(p.idExterno?.let { "$etiqueta: $it" }, p.entidadNacimiento?.let { "Nació en $it" }, p.municipio?.let { "Municipio: $it" })
    if (extra.isNotEmpty()) Nota(extra.joinToString(" · "))
    val firmo = diaDe(p.consentimiento, java.time.ZoneId.systemDefault())?.let { "Aceptó el ${it.larga()}" }
    Nota(listOfNotNull(p.folio, firmo).joinToString(" · "))
}

/** No se borra ni se le captura encima: la salida es volver a registrarla, y lo que esperaba entra con esa alta. */
@Composable
private fun Perdida(nombre: String, sinMandar: Int) = Column(Modifier.widthIn(max = ANCHO).fillMaxWidth(), Arrangement.spacedBy(Espacio.s)) {
    Aviso("El servidor volvió a un respaldo y ya no tiene a esta paciente.")
    val falta = when (sinMandar) {
        0 -> "Para capturarle algo"
        1 -> "1 registro suyo no se puede mandar todavía. Para que llegue"
        else -> "$sinMandar registros suyos no se pueden mandar todavía. Para que lleguen"
    }
    Text("$falta, vuelve a registrar a $nombre: confirma con ella sus datos y pídele su firma.", color = rosa.texto, style = Letra.cuerpo)
}

@Composable
private fun SinMandar(cola: List<EnCola>, capturo: String, login: String?, perdida: Boolean) = Tarjeta(Modifier.widthIn(max = ANCHO)) {
    Seccion("Sin mandar")
    val esperan = cola.count { it.falta && !it.rechazada }
    if (esperan > 0) Aviso(if (esperan == 1) "1 registro se manda cuando haya señal." else "$esperan registros se mandan cuando haya señal.", rosa.ambar, R.drawable.ic_pendiente)
    for (r in cola.filter { it.rechazada }) Aviso("${nombreEvento(r.tipo)}: ${explicarRechazo(r.motivo, r.tipo, capturo.takeIf { r.esDeOtra(login) }, perdida)}")
    if (cola.any { it.conflictoId != null }) Aviso("Algo de esta paciente espera a coordinación: en el servidor ya había otra cosa.", rosa.ambar, R.drawable.ic_pendiente)
}

@Composable
private fun PorConciliar(registros: List<String>) = Tarjeta(Modifier.widthIn(max = ANCHO)) {
    Seccion("Por conciliar")
    Aviso("El servidor volvió a un respaldo y esto no ha vuelto a bajar. Puede ser de otra paciente: avisa a coordinación antes de usarlo.", rosa.ambar, R.drawable.ic_pendiente)
    for (r in registros) Text(r, style = Letra.cuerpo)
}

@Composable
private fun Visitas(e: EstadoExpediente, contexto: Contexto) = Tarjeta(Modifier.widthIn(max = ANCHO)) {
    Seccion("Visitas")
    if (!contexto.veResultados && e.grupos.any { it.estudios.isNotEmpty() }) {
        Etiqueta(if (contexto.rol.veResultados) "Vuelve a entrar para ver los resultados" else "Resultados: solo médico", icono = R.drawable.ic_candado)
    }
    if (e.grupos.isEmpty()) Text("Primera visita", color = rosa.secundario, style = Letra.cuerpo)
    e.grupos.forEachIndexed { i, g ->
        if (i > 0) HorizontalDivider()
        Column(verticalArrangement = Arrangement.spacedBy(Espacio.m)) {
            Column(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}) {
                Text((g.dia?.larga() ?: "Sin fecha") + if (g.dia == e.hoy) " · hoy" else "", style = Letra.seccion)
                g.comunidad?.let { Nota(it) }
            }
            if (g.estudios.isEmpty()) Nota("Sin estudios todavía")
            for (estudio in g.estudios) FilaEstudio(estudio, contexto.veResultados, estudio.id in contexto.porConfirmar)
        }
    }
}

/** La etapa la ven todos; el resultado, solo quien tiene permiso. Un dato que no bajó se dice, no se supone. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FilaEstudio(e: EstudioLocal, veResultado: Boolean, porConfirmar: Boolean) = Column(
    Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}, Arrangement.spacedBy(Espacio.xs),
) {
    Text(nombreTipo(e.tipo), style = Letra.cuerpo)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(Espacio.s), verticalArrangement = Arrangement.spacedBy(Espacio.xs)) {
        if (veResultado) {
            val (texto, color, icono) = when (e.resultado) {
                "normal" -> Resultado("Normal", rosa.verde, R.drawable.ic_normal)
                "anormal" -> Resultado("Anormal", rosa.rojo, R.drawable.ic_anormal)
                "pendiente" -> Resultado("Pendiente", rosa.ambar, R.drawable.ic_pendiente)
                null -> Resultado("Resultado sin bajar", rosa.ambar, R.drawable.ic_sin_senal)
                else -> Resultado(e.resultado!!, rosa.secundario, R.drawable.ic_pendiente)
            }
            Etiqueta(texto, color, icono)
        }
        e.etapa?.let { etapa -> Etiqueta(Etapa.entries.firstOrNull { it.codigo == etapa }?.nombre ?: etapa) }
        if (porConfirmar) Etiqueta("Por confirmar", rosa.ambar, R.drawable.ic_pendiente)
    }
    if (veResultado) {
        val conducta = e.conducta?.let { c -> Conducta.entries.firstOrNull { it.codigo == c }?.nombre ?: c }
        val detalle = listOfNotNull(e.clasificacion, conducta).joinToString(" · ")
        if (detalle.isNotEmpty()) Text(detalle, style = Letra.nota, color = rosa.texto)
        e.nota?.let { Nota(it) }
    }
}

private fun nombreTipo(codigo: String) = TipoEstudio.entries.firstOrNull { it.codigo == codigo }?.nombre ?: codigo

private data class Resultado(val texto: String, val color: Color, val icono: Int)
