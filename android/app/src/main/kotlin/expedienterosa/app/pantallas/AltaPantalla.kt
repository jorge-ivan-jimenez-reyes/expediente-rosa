package expedienterosa.app.pantallas

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.PointerType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import expedienterosa.app.R
import expedienterosa.app.datos.Contexto
import expedienterosa.app.datos.Telefono
import expedienterosa.nucleo.DatoInvalido
import expedienterosa.nucleo.Falla
import expedienterosa.nucleo.Ficha
import expedienterosa.nucleo.Firma
import expedienterosa.nucleo.NuevaPaciente
import expedienterosa.nucleo.Organizacion
import expedienterosa.nucleo.TextoConsentimiento
import expedienterosa.nucleo.hoy
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable

/** Lo escrito y lo firmado. Se guarda entero para que no se pierda si Android cierra la app a medias. */
@Serializable
data class BorradorAlta(
    val datos: NuevaPaciente = NuevaPaciente(),
    /** `dedo` o `lapiz`. */
    val metodo: String = "dedo",
    /** Cada punto, `[x, y]` entre 0 y 1. */
    val trazos: List<List<List<Float>>> = emptyList(),
    /** Con qué texto firmó: si cambia, la firma ya no vale. */
    val huella: String? = null,
    val version: String? = null,
) {
    fun firmoCon(texto: TextoConsentimiento?) = huella == texto?.huella && version == texto?.version

    fun firma() = Firma.de(metodo, trazos.map { t -> t.map { (x, y) -> x to y } })
}

data class EstadoGuardar<T>(val guardando: Boolean = false, val error: String? = null, val listo: T? = null)

class AltaModelo(private val telefono: Telefono, guardado: SavedStateHandle, inicial: RutaAlta) : ViewModel() {
    private val escrito = Borrador(
        guardado, "borrador", BorradorAlta.serializer(),
        BorradorAlta(NuevaPaciente(inicial.nombre, inicial.paterno, inicial.materno, edad = inicial.edad, comunidad = inicial.comunidad)),
    )
    val borrador get() = escrito.valor
    private val _estado = MutableStateFlow(EstadoGuardar<Ficha>())
    val estado: StateFlow<EstadoGuardar<Ficha>> = _estado
    /** La que el servidor perdió y se vuelve a registrar. */
    val deNuevo = inicial.deNuevo

    init {
        if (deNuevo != null && borrador == BorradorAlta()) viewModelScope.launch {
            telefono.fichas.first().todas.firstOrNull { it.id == deNuevo }?.let { escrito.poner(BorradorAlta(it.paciente.formulario(telefono))) }
        }
    }

    fun escribir(datos: NuevaPaciente) {
        val antes = borrador.datos
        escrito.poner(borrador.copy(datos = datos))
        if (!datos.esLaMismaQue(antes)) volverAFirmar("Cambiaron los datos de la paciente: tiene que volver a firmar.")
    }

    fun trazo(puntos: List<List<Float>>, metodo: String, organizacion: Organizacion) {
        val texto = organizacion.consentimiento
        if (revisarTexto(texto)) return
        // Lo que no cabe en el contrato no se dibuja: lo guardado tiene que ser la firma que la paciente vio.
        if (borrador.trazos.size >= Firma.MAXIMO_TRAZOS) return avisar("La firma tiene demasiados trazos. Bórrala y vuelve a firmar.")
        escrito.poner(borrador.copy(trazos = borrador.trazos + listOf(puntos), metodo = metodo, huella = texto?.huella, version = texto?.version))
        avisar(null)
    }

    fun borrarFirma() = escrito.poner(borrador.copy(trazos = emptyList(), huella = null, version = null))

    /** Una firma tomada con otro texto se borra entera. Devuelve si pasó. */
    fun revisarTexto(texto: TextoConsentimiento?): Boolean =
        !borrador.firmoCon(texto) && volverAFirmar("El texto de consentimiento cambió. Léelo otra vez y vuelve a firmar.")

    private fun volverAFirmar(porQue: String): Boolean {
        if (borrador.trazos.isEmpty()) return false
        borrarFirma()
        avisar(porQue)
        return true
    }

    private fun avisar(texto: String?) = _estado.update { if (it.guardando || it.listo != null) it else EstadoGuardar(error = texto) }

    fun faltan(b: BorradorAlta, organizacion: Organizacion): List<String> =
        b.datos.faltan(organizacion, telefono.reloj.hoy()) + listOfNotNull("firma".takeIf { !b.firma().sirve })

    fun guardar(organizacion: Organizacion) {
        if (_estado.value.guardando || _estado.value.listo != null) return
        val b = borrador
        if (faltan(b, organizacion).isNotEmpty()) return
        if (revisarTexto(organizacion.consentimiento)) return
        _estado.value = EstadoGuardar(guardando = true)
        viewModelScope.launch {
            _estado.value = intentar { telefono.capturar { alta(b.datos, organizacion, b.firma(), deNuevo) } }
        }
    }
}

/** Guardar en el teléfono también puede fallar, por ejemplo sin espacio. Nunca se dice «Guardada» si no quedó. */
suspend fun <T : Any> intentar(bloque: suspend () -> T): EstadoGuardar<T> = try {
    EstadoGuardar(listo = bloque())
} catch (e: DatoInvalido) {
    EstadoGuardar(error = e.message)
} catch (f: Falla) {
    EstadoGuardar(error = "${f.mensaje} ${f.tipo.queHacer}")
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BarraDetalle(titulo: String, atras: () -> Unit, acciones: @Composable () -> Unit = {}) = TopAppBar(
    { Text(titulo, Modifier.semantics { heading() }) }, navigationIcon = { BotonAtras(atras) }, actions = { acciones() },
    colors = TopAppBarDefaults.topAppBarColors(containerColor = rosa.fondo),
)

@Composable
fun AltaPantalla(modelo: AltaModelo, contexto: Contexto, atras: () -> Unit, guardada: (Ficha) -> Unit) {
    val b = modelo.borrador
    val estado by modelo.estado.collectAsStateWithLifecycle()
    LaunchedEffect(estado.listo) { estado.listo?.let(guardada) }
    var preguntar by rememberSaveable { mutableStateOf(false) }
    // Salir a medio llenar pregunta. Sin nada escrito aquí, atrás sigue siendo el gesto predictivo del sistema.
    val salir = { if (b.trazos.isEmpty()) atras() else preguntar = true }
    androidx.activity.compose.BackHandler(b.trazos.isNotEmpty() && estado.listo == null) { preguntar = true }
    if (preguntar) Confirmar("¿Salir sin guardar?", "Se borra lo escrito y la firma.", "Salir", atras) { preguntar = false }

    val organizacion = contexto.organizacion
    val scroll = rememberScrollState()
    val alcance = rememberCoroutineScope()
    val foco = LocalFocusManager.current
    Scaffold(
        containerColor = rosa.fondo,
        topBar = { BarraDetalle(if (modelo.deNuevo == null) "Nueva paciente" else "Volver a registrar", salir) },
        bottomBar = {
            if (organizacion?.consentimiento != null) AccionAbajo {
                estado.error?.let { Aviso(it) }
                val faltan = modelo.faltan(b, organizacion)
                if (faltan.isEmpty()) {
                    BotonPrincipal("Guardar", { modelo.guardar(organizacion) }, icono = R.drawable.ic_normal, trabajando = estado.guardando)
                } else {
                    BotonSecundario("Falta: ${faltan.joinToString(", ")}", {
                        foco.clearFocus()
                        alcance.launch { scroll.animateScrollTo(if (faltan == listOf("firma")) scroll.maxValue else 0) }
                    }, Modifier.fillMaxWidth())
                }
            }
        },
    ) { margen ->
        Column(Modifier.contenido(margen).verticalScroll(scroll).padding(Espacio.l), Arrangement.spacedBy(Espacio.l), Alignment.CenterHorizontally) {
            if (organizacion?.consentimiento == null) {
                Tarjeta(Modifier.widthIn(max = ANCHO)) {
                    Seccion("Falta el consentimiento")
                    Text("Este teléfono todavía no tiene el texto que la paciente firma. Conéctate y toca «Sincronizar» en Jornada.", style = Letra.cuerpo)
                }
            } else {
                if (modelo.deNuevo != null) Aviso("Confirma con ella que estos son sus datos y pídele que firme otra vez.", rosa.ambar, R.drawable.ic_pendiente)
                Tarjeta(Modifier.widthIn(max = ANCHO)) { DatosAlta(b.datos, organizacion, modelo::escribir) }
                Consentir(modelo, organizacion, organizacion.consentimiento!!)
            }
        }
    }
}

/** El texto y el recuadro para firmar. También sale al corregir un alta que nunca entró. */
@Composable
fun Consentir(modelo: AltaModelo, organizacion: Organizacion, texto: TextoConsentimiento) = Tarjeta(Modifier.widthIn(max = ANCHO)) {
    Seccion(texto.titulo)
    if (texto.ficticio) Aviso("Texto de prueba: no sirve como consentimiento real.", rosa.ambar)
    for (p in texto.parrafos) Text(p, style = Letra.cuerpo)
    LaunchedEffect(texto) { modelo.revisarTexto(texto) }
    CuadroFirma(modelo.borrador, texto, { puntos, metodo -> modelo.trazo(puntos, metodo, organizacion) }, modelo::borrarFirma)
}

@Composable
private fun DatosAlta(d: NuevaPaciente, organizacion: Organizacion, cambiar: (NuevaPaciente) -> Unit) {
    val f = organizacion.formulario
    Campo("Nombre", d.nombre, { cambiar(d.copy(nombre = it)) })
    Campo("Apellido paterno", d.apellidoPaterno, { cambiar(d.copy(apellidoPaterno = it)) })
    Campo("Apellido materno", d.apellidoMaterno, { cambiar(d.copy(apellidoMaterno = it)) })
    Row(
        Modifier.fillMaxWidth().heightIn(min = TOQUE).toggleable(d.sabeFecha, role = Role.Switch) { cambiar(d.copy(sabeFecha = it)) },
        Arrangement.spacedBy(Espacio.m), Alignment.CenterVertically,
    ) {
        Text("Sabe su fecha de nacimiento", Modifier.weight(1f), style = Letra.cuerpo)
        Switch(d.sabeFecha, null)
    }
    if (d.sabeFecha) CampoFecha("Fecha de nacimiento", d.nacimiento, { cambiar(d.copy(nacimiento = it)) })
    else Campo("Edad", d.edad, { cambiar(d.copy(edad = it.filter(Char::isDigit).take(3))) }, teclado = KeyboardType.Number)
    Campo("Comunidad", d.comunidad, { cambiar(d.copy(comunidad = it)) })
    CampoConfigurable("Municipio", f.municipio, d.municipio) { cambiar(d.copy(municipio = it)) }
    CampoConfigurable("Entidad de nacimiento", f.entidadNacimiento, d.entidadNacimiento) { cambiar(d.copy(entidadNacimiento = it)) }
    CampoConfigurable(organizacion.etiquetas.idExterno, f.idExterno, d.idExterno) { cambiar(d.copy(idExterno = it)) }
}

@Composable
fun CampoConfigurable(titulo: String, uso: expedienterosa.nucleo.Campo, valor: String, cambiar: (String) -> Unit) {
    if (uso == expedienterosa.nucleo.Campo.OCULTO) return
    Campo(if (uso == expedienterosa.nucleo.Campo.OPCIONAL) "$titulo (opcional)" else titulo, valor, cambiar)
}

@Composable
private fun CuadroFirma(b: BorradorAlta, texto: TextoConsentimiento, trazo: (List<List<Float>>, String) -> Unit, borrar: () -> Unit) {
    val tinta = rosa.texto
    val forma = RoundedCornerShape(12.dp)
    var vivo by remember { mutableStateOf<List<List<Float>>>(emptyList()) }
    val hay = b.trazos.isNotEmpty() || vivo.isNotEmpty()
    // El gesto vive más que una recomposición: sin esto firmaría con el texto de consentimiento anterior.
    val alTerminar by rememberUpdatedState(trazo)
    Box(
        Modifier.fillMaxWidth().height(180.dp).clip(forma).background(rosa.campo).border(1.5.dp, if (hay) rosa.rosa else rosa.secundario, forma)
            .semantics { contentDescription = if (b.firma().sirve) "Firma capturada" else "Espacio para la firma de la paciente" },
    ) {
        Canvas(
            // Si el texto cambia a medio trazo, ese trazo se tira.
            Modifier.fillMaxSize().pointerInput(texto) {
                vivo = emptyList()
                // Los dos ejes con la misma escala, como pide el contrato: así la firma no se estira al verla en otro lado.
                val lado = maxOf(size.width, size.height).toFloat()
                fun punto(o: Offset) = listOf(o.x.coerceIn(0f, size.width.toFloat()) / lado, o.y.coerceIn(0f, size.height.toFloat()) / lado)
                awaitEachGesture {
                    val abajo = awaitFirstDown()
                    abajo.consume() // que la pantalla no se deslice mientras firma
                    val puntos = mutableListOf(punto(abajo.position))
                    vivo = puntos.toList()
                    while (true) {
                        val cambio = awaitPointerEvent().changes.firstOrNull { it.id == abajo.id } ?: break
                        cambio.historical.forEach { puntos += punto(it.position) }
                        puntos += punto(cambio.position)
                        cambio.consume()
                        vivo = puntos.toList()
                        if (!cambio.pressed) break
                    }
                    alTerminar(puntos.toList(), if (abajo.type == PointerType.Stylus) "lapiz" else "dedo")
                    vivo = emptyList()
                }
            },
        ) {
            val lado = maxOf(size.width, size.height)
            for (t in b.trazos + listOf(vivo)) {
                if (t.isEmpty()) continue
                val camino = Path().apply {
                    moveTo(t[0][0] * lado, t[0][1] * lado)
                    t.drop(1).forEach { (x, y) -> lineTo(x * lado, y * lado) }
                }
                drawPath(camino, tinta, style = Stroke(3.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
            }
        }
        if (!hay) Nota("Firma de la paciente", Modifier.align(Alignment.BottomStart).padding(Espacio.m))
    }
    if (hay) TextButton(borrar) { Text("Borrar firma") }
}
