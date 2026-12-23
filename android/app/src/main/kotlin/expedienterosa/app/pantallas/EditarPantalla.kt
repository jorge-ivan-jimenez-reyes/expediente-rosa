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
    /** `null` mientras se lee la ficha. */
    val datos: NuevaPaciente? get() = escrito.valor.takeIf { vista.valor != null }
    private val _estado = MutableStateFlow(EstadoGuardar<String>())
    val estado: StateFlow<EstadoGuardar<String>> = _estado

    init {
        if (vista.valor == null) viewModelScope.launch {
            val f = telefono.fichas.first().todas.firstOrNull { it.id == id } ?: return@launch
            escrito.poner(f.paciente.formulario(telefono))
            vista.poner(f)
        }
    }

    fun escribir(d: NuevaPaciente) = escrito.poner(d)

    fun cambios(d: NuevaPaciente): CamposEditables = vista.valor?.paciente?.let { cambios(it, it.edadHoy(telefono.reloj.hoy()), d) } ?: CamposEditables()

    fun guardar() {
        val c = datos?.let(::cambios) ?: return
        val enfrente = vista.valor ?: return
        if (_estado.value.guardando || _estado.value.listo != null) return
        _estado.value = EstadoGuardar(guardando = true)
        viewModelScope.launch { _estado.value = intentar { telefono.capturar { corregir(enfrente, c); id } } }
    }
}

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
                estado.error?.let { Aviso(it) }
                BotonPrincipal(if (hayCambios) "Guardar" else "Sin cambios", modelo::guardar, icono = R.drawable.ic_normal, activo = hayCambios, trabajando = estado.guardando)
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
        }
    }
}
