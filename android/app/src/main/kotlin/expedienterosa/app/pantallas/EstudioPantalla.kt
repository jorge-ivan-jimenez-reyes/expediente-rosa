package expedienterosa.app.pantallas

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import expedienterosa.app.R
import expedienterosa.app.datos.Contexto
import expedienterosa.app.datos.Telefono
import expedienterosa.nucleo.Clasificacion
import expedienterosa.nucleo.Conducta
import expedienterosa.nucleo.NuevoEstudio
import expedienterosa.nucleo.ResultadoEstudio
import expedienterosa.nucleo.Seguimiento
import expedienterosa.nucleo.TipoEstudio
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable

@Serializable
data class BorradorEstudio(
    /** Sin elegir: un tipo puesto por la app se guardaría como si lo hubiera dicho el médico. */
    val tipo: TipoEstudio? = null,
    val resultado: ResultadoEstudio = ResultadoEstudio.PENDIENTE,
    val clasificacion: String = "",
    val conducta: Conducta? = null,
    val nota: String = "",
)

class EstudioModelo(private val telefono: Telefono, guardado: SavedStateHandle, private val pacienteId: String) : ViewModel() {
    private val escrito = Borrador(guardado, "estudio", BorradorEstudio.serializer(), BorradorEstudio())
    val borrador get() = escrito.valor
    private val _estado = MutableStateFlow(EstadoGuardar<String>())
    val estado: StateFlow<EstadoGuardar<String>> = _estado

    fun escribir(b: BorradorEstudio) = escrito.poner(b)

    fun elegir(tipo: TipoEstudio) {
        val b = borrador
        // Una clasificación de otro tipo no pasa, ni lo que propuso.
        escribir(if (b.clasificacion.isEmpty() || b.clasificacion in Clasificacion.opciones(tipo)) b.copy(tipo = tipo) else BorradorEstudio(tipo, nota = b.nota))
    }

    /** Propone conducta y resultado; el médico los puede cambiar. */
    fun clasificar(c: String) {
        val b = borrador.copy(clasificacion = c)
        val s = Clasificacion.sugerencia(c)
        escribir(if (s == null) b else b.copy(conducta = s.conducta, resultado = s.resultado ?: b.resultado))
    }

    fun guardar() {
        val b = borrador
        val tipo = b.tipo ?: return
        if (_estado.value.guardando || _estado.value.listo != null) return
        _estado.value = EstadoGuardar(guardando = true)
        viewModelScope.launch {
            _estado.value = intentar { telefono.capturar { estudio(pacienteId, NuevoEstudio(tipo, b.resultado, b.clasificacion, b.conducta, b.nota)).id } }
        }
    }
}

@Composable
fun EstudioPantalla(modelo: EstudioModelo, contexto: Contexto, atras: () -> Unit, listo: () -> Unit) {
    val b = modelo.borrador
    val estado by modelo.estado.collectAsStateWithLifecycle()
    LaunchedEffect(estado.listo) { if (estado.listo != null) listo() }
    Scaffold(
        containerColor = rosa.fondo,
        topBar = { BarraDetalle("Estudio de hoy", atras) },
        bottomBar = {
            AccionAbajo {
                estado.error?.let { Aviso(it) }
                BotonPrincipal(if (b.tipo == null) "Falta: tipo" else "Guardar", modelo::guardar, icono = R.drawable.ic_normal, activo = b.tipo != null, trabajando = estado.guardando)
            }
        },
    ) { margen ->
        Column(Modifier.contenido(margen).verticalScroll(rememberScrollState()).padding(Espacio.l), Arrangement.spacedBy(Espacio.l), Alignment.CenterHorizontally) {
            Tarjeta(Modifier.widthIn(max = ANCHO)) {
                Lista("Tipo", b.tipo, (contexto.organizacion?.tipos ?: TipoEstudio.entries).map { it to it.nombre }, { it?.let(modelo::elegir) })
                val opciones = b.tipo?.let(Clasificacion::opciones).orEmpty()
                if (opciones.isNotEmpty()) {
                    Lista("Clasificación", b.clasificacion, listOf("" to "Sin clasificar") + opciones.map { it to Clasificacion.corta(it) }, modelo::clasificar)
                }
                Column(Modifier.selectableGroup()) {
                    Nota("Resultado")
                    for (r in ResultadoEstudio.entries) {
                        Row(
                            Modifier.fillMaxWidth().heightIn(min = TOQUE).selectable(b.resultado == r, role = Role.RadioButton) { modelo.escribir(b.copy(resultado = r)) },
                            Arrangement.spacedBy(Espacio.m), Alignment.CenterVertically,
                        ) {
                            RadioButton(b.resultado == r, null)
                            Text(r.nombre, style = Letra.cuerpo)
                        }
                    }
                }
                Lista("Conducta", b.conducta, listOf<Pair<Conducta?, String>>(null to "Sin definir") + Conducta.entries.map { it to it.nombre }, { modelo.escribir(b.copy(conducta = it)) })
                Campo("Nota", b.nota, { modelo.escribir(b.copy(nota = it.take(500))) }, mayusculas = KeyboardCapitalization.Sentences, ultimo = true, unaLinea = false)
            }
            val aviso = Seguimiento.decidir(b.tipo?.codigo, b.resultado.codigo, b.clasificacion, b.conducta?.codigo)
            if (aviso != null) Column(Modifier.widthIn(max = ANCHO).fillMaxWidth()) { Aviso("Va a entrar a seguimiento: ${aviso.motivo}.", rosa.ambar) }
        }
    }
}
