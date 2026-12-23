package expedienterosa.app.pantallas

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Scaffold
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import expedienterosa.app.R
import expedienterosa.app.datos.Contexto
import expedienterosa.app.datos.Telefono
import expedienterosa.nucleo.CamposEditables
import expedienterosa.nucleo.Ficha
import expedienterosa.nucleo.NuevaPaciente
import expedienterosa.nucleo.Organizacion
import expedienterosa.nucleo.cambianQuienEs
import expedienterosa.nucleo.Paciente
import expedienterosa.nucleo.cambios
import expedienterosa.nucleo.edadHoy
import expedienterosa.nucleo.hoy
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.serialization.builtins.nullable

/** Solo viajan los campos que cambian; si otro teléfono ya los cambió, decide coordinación. */
class EditarModelo(private val telefono: Telefono, guardado: SavedStateHandle, private val id: String) : ViewModel() {
    /** La ficha como estaba al abrir. Se guarda con lo escrito: si Android cierra la app, la de la base ya puede ser otra. */
    private val vista = Borrador(guardado, "vista", Ficha.serializer().nullable, null)
    private val escrito = Borrador(guardado, "editar", NuevaPaciente.serializer(), NuevaPaciente())
    /** Lo que decía el formulario al abrir. */
    private val inicial = Borrador(guardado, "inicial", NuevaPaciente.serializer(), NuevaPaciente())
    /** Si su alta nunca entró. `null` mientras se averigua. */
    private var entroMal by mutableStateOf<Boolean?>(null)
    /** La firma se toma con las mismas reglas que en el alta nueva. */
    val firma = AltaModelo(telefono, guardado, RutaAlta("", "", "", "", ""))
    /** `null` mientras se lee la ficha. */
    val datos: NuevaPaciente? get() = escrito.valor.takeIf { vista.valor != null && entroMal != null }
    private val _estado = MutableStateFlow(EstadoGuardar<String>())
    val estado: StateFlow<EstadoGuardar<String>> = _estado

    init {
        viewModelScope.launch {
            if (vista.valor == null) {
                val f = telefono.fichas.first().todas.firstOrNull { it.id == id } ?: return@launch
                val formulario = f.paciente.formulario(telefono)
                inicial.poner(formulario)
                escrito.poner(formulario)
                firma.escribir(formulario.paraFirmar())
                vista.poner(f)
            }
            entroMal = telefono.base.tablas().verCola().first().any { it.pacienteId == id && it.tipo == "alta" && it.rechazada && !it.reintentable }
        }
    }

    fun escribir(d: NuevaPaciente) {
        escrito.poner(d)
        firma.escribir(d.paraFirmar())
    }

    fun cambios(d: NuevaPaciente): CamposEditables = vista.valor?.paciente?.let { cambios(it, inicial.valor.edad.toIntOrNull(), d) } ?: CamposEditables()

    val pideFirma: Boolean get() = entroMal == true && datos?.let(::cambios)?.cambianQuienEs == true
    val faltaFirma: Boolean get() = pideFirma && !firma.borrador.firma().sirve

    fun guardar(organizacion: Organizacion?) {
        val c = datos?.let(::cambios) ?: return
        val enfrente = vista.valor ?: return
        if (_estado.value.guardando || _estado.value.listo != null || faltaFirma) return
        if (pideFirma && firma.revisarTexto(organizacion?.consentimiento)) return
        val firmada = if (pideFirma) firma.borrador.firma() else null
        _estado.value = EstadoGuardar(guardando = true)
        viewModelScope.launch { _estado.value = intentar { telefono.capturar { corregir(enfrente, c, firmada, organizacion); id } } }
    }
}

/** Aquí se pueden cambiar la fecha y la edad a la vez: cualquiera de las dos invalida la firma. */
private fun NuevaPaciente.paraFirmar() = copy(sabeFecha = false, edad = "$edad|$nacimiento")

private fun Paciente.formulario(telefono: Telefono) = NuevaPaciente(
    nombre, apellidoPaterno, apellidoMaterno.orEmpty(), nacimiento != null, nacimiento.orEmpty(), edadHoy(telefono.reloj.hoy())?.toString().orEmpty(),
    comunidad, municipio.orEmpty(), entidadNacimiento.orEmpty(), idExterno.orEmpty(),
)

@Composable
fun EditarPantalla(modelo: EditarModelo, contexto: Contexto, atras: () -> Unit, listo: () -> Unit) {
    val estado by modelo.estado.collectAsStateWithLifecycle()
    LaunchedEffect(estado.listo) { if (estado.listo != null) listo() }
    val d = modelo.datos
    val hayCambios = d != null && modelo.cambios(d) != CamposEditables()
    Scaffold(
        containerColor = rosa.fondo,
        topBar = { BarraDetalle("Editar datos", atras) },
        bottomBar = {
            AccionAbajo {
                val firma by modelo.firma.estado.collectAsStateWithLifecycle()
                (estado.error ?: firma.error.takeIf { modelo.pideFirma })?.let { Aviso(it) }
                BotonPrincipal(
                    if (!hayCambios) "Sin cambios" else if (modelo.faltaFirma) "Falta: firma" else "Guardar", { modelo.guardar(contexto.organizacion) },
                    icono = R.drawable.ic_normal, activo = hayCambios && !modelo.faltaFirma, trabajando = estado.guardando,
                )
            }
        },
    ) { margen ->
        if (d == null) return@Scaffold
        Column(Modifier.contenido(margen).verticalScroll(rememberScrollState()).padding(Espacio.l), Arrangement.spacedBy(Espacio.l), Alignment.CenterHorizontally) {
            Tarjeta(Modifier.widthIn(max = ANCHO)) {
                Campo("Nombre", d.nombre, { modelo.escribir(d.copy(nombre = it)) })
                Campo("Apellido paterno", d.apellidoPaterno, { modelo.escribir(d.copy(apellidoPaterno = it)) })
                Campo("Apellido materno", d.apellidoMaterno, { modelo.escribir(d.copy(apellidoMaterno = it)) })
                CampoFecha("Fecha de nacimiento", d.nacimiento, { modelo.escribir(d.copy(nacimiento = it)) })
                Campo("Edad", d.edad, { modelo.escribir(d.copy(edad = it.filter(Char::isDigit).take(3))) }, teclado = KeyboardType.Number)
                Campo("Comunidad", d.comunidad, { modelo.escribir(d.copy(comunidad = it)) })
                val f = contexto.organizacion?.formulario
                if (f != null) {
                    CampoConfigurable("Municipio", f.municipio, d.municipio) { modelo.escribir(d.copy(municipio = it)) }
                    CampoConfigurable("Entidad de nacimiento", f.entidadNacimiento, d.entidadNacimiento) { modelo.escribir(d.copy(entidadNacimiento = it)) }
                    CampoConfigurable(contexto.organizacion.etiquetas.idExterno, f.idExterno, d.idExterno) { modelo.escribir(d.copy(idExterno = it)) }
                }
                Nota("Solo se mandan los campos que cambies. Un dato se puede cambiar, no borrar.")
            }
            if (modelo.pideFirma) {
                Aviso("Su alta no ha entrado al servidor. Con otros datos, la paciente tiene que volver a firmar.", rosa.ambar)
                val organizacion = contexto.organizacion
                val texto = organizacion?.consentimiento
                if (texto == null) Aviso("Falta bajar el texto de consentimiento. Conéctate y sincroniza.") else Consentir(modelo.firma, organizacion, texto)
            }
        }
    }
}
