package expedienterosa.app.pantallas

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import expedienterosa.app.R
import expedienterosa.app.datos.Contexto
import expedienterosa.app.datos.Fichas
import expedienterosa.app.datos.Telefono
import expedienterosa.nucleo.Candidata
import expedienterosa.nucleo.Coincidencias
import expedienterosa.nucleo.DatosPaciente
import expedienterosa.nucleo.Ficha
import expedienterosa.nucleo.Paciente
import expedienterosa.nucleo.edadHoy
import expedienterosa.nucleo.hoy
import expedienterosa.nucleo.nombreCompleto
import expedienterosa.nucleo.yaVinieron
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.job
import kotlinx.coroutines.plus
import kotlinx.serialization.Serializable
import java.time.LocalDate

@Serializable
data class Consulta(
    val nombre: String = "", val paterno: String = "", val materno: String = "", val edad: String = "",
    /** `null`: la de la jornada. */
    val comunidad: String? = null,
) {
    val completa get() = nombre.isNotBlank() && paterno.isNotBlank()
    val vacia get() = this == Consulta()
}

data class EstadoBuscar(
    val candidatas: List<Candidata> = emptyList(),
    val yaVinieron: List<Ficha> = emptyList(),
    val enComunidad: Int = 0,
    val enTelefono: Int = 0,
)

class BuscarModelo(private val telefono: Telefono, private val guardado: SavedStateHandle) : ViewModel() {
    private val borrador = Borrador(guardado, "consulta", Consulta.serializer(), Consulta())
    val consulta get() = borrador.valor
    val hoy: LocalDate get() = telefono.reloj.hoy()

    private var alcance = alcanceNuevo()
    /** Uno por sesión: guarda lo último que calculó, y eso no lo puede ver la siguiente persona ni un instante. */
    var estado: StateFlow<EstadoBuscar> by mutableStateOf(buscando())
        private set

    private fun alcanceNuevo() = viewModelScope + SupervisorJob(viewModelScope.coroutineContext.job)
    private fun buscando(): StateFlow<EstadoBuscar> = combine(snapshotFlow { consulta }, telefono.fichas, telefono.contexto) { c, fichas, contexto -> buscar(c, fichas, contexto) }
        .flowOn(Dispatchers.Default)
        .stateIn(alcance, SharingStarted.WhileSubscribed(5_000), EstadoBuscar())

    fun escribir(c: Consulta) = borrador.poner(c)
    fun limpiar() = escribir(Consulta())

    /** [login] es quien usa la app ahora, o `null` si nadie. */
    fun para(login: String?) {
        if (guardado.get<String>("de") == login) return
        limpiar()
        guardado["de"] = login
        alcance.cancel()
        alcance = alcanceNuevo()
        estado = buscando()
    }

    private fun buscar(c: Consulta, fichas: Fichas, contexto: Contexto): EstadoBuscar {
        val comunidad = c.comunidad ?: contexto.comunidad
        val deAqui = yaVinieron(fichas.vivas, comunidad, "")
        val hoy = hoy
        val datos = DatosPaciente(
            c.nombre.trim(), c.paterno.trim(), c.materno.trim().ifEmpty { null }, edad = c.edad.trim().toIntOrNull(),
            edadEn = hoy.toString(), comunidad = comunidad.ifBlank { null },
        )
        return EstadoBuscar(
            candidatas = if (c.completa) candidatas(datos, fichas, hoy) else emptyList(),
            yaVinieron = if (c.completa) emptyList() else yaVinieron(deAqui, comunidad, "${c.nombre} ${c.paterno} ${c.materno}"),
            enComunidad = deAqui.size, enTelefono = fichas.vivas.size,
        )
    }

    /** Se busca también con el nombre que tenía una ficha antes de unirse, y se abre la que quedó. */
    private fun candidatas(datos: DatosPaciente, fichas: Fichas, hoy: LocalDate): List<Candidata> =
        Coincidencias.buscar(datos, fichas.todas, hoy.year)
            .mapNotNull { c -> fichas.viva(c.ficha.id)?.let { c.copy(ficha = it) } }
            .distinctBy { it.ficha.id }.take(5)
}

/** «52 años · San Martín Peras». */
fun Paciente.subtitulo(hoy: LocalDate) = listOfNotNull(edadHoy(hoy)?.let { "$it años" }, comunidad).joinToString(" · ")

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BuscarPantalla(
    modelo: BuscarModelo, contexto: Contexto, haySenal: Boolean,
    abrir: (String) -> Unit, nueva: (RutaAlta) -> Unit, irAJornada: () -> Unit,
) {
    val c = modelo.consulta
    val estado by modelo.estado.collectAsStateWithLifecycle()
    val comunidad = c.comunidad ?: contexto.comunidad
    Scaffold(
        containerColor = rosa.fondo,
        topBar = {
            TopAppBar(
                { Column { Text("Buscar", Modifier.semantics { heading() }); contexto.organizacion?.let { Nota(it.nombre) } } },
                actions = { if (!c.vacia) TextButton(modelo::limpiar) { Text("Borrar") } },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = rosa.fondo),
            )
        },
        bottomBar = {
            if (c.completa) AccionAbajo {
                val tocar = { nueva(RutaAlta(c.nombre, c.paterno, c.materno, c.edad, comunidad)) }
                // Si hay parecidas, lo probable es «Es ella» y este botón baja de peso.
                if (estado.candidatas.isEmpty()) BotonPrincipal("Es nueva", tocar, icono = R.drawable.ic_nueva)
                else BotonSecundario("Es nueva", tocar, Modifier.fillMaxWidth(), R.drawable.ic_nueva)
            }
        },
        contentWindowInsets = androidx.compose.foundation.layout.WindowInsets(0),
    ) { margen ->
        LazyColumn(
            Modifier.contenido(margen), contentPadding = MARGEN,
            verticalArrangement = Arrangement.spacedBy(Espacio.m), horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            if (!haySenal) item { Column(Modifier.widthIn(max = ANCHO).fillMaxWidth()) { Aviso("Sin señal. Todo se guarda en este teléfono.", rosa.ambar, R.drawable.ic_sin_senal) } }
            item {
                Tarjeta(Modifier.widthIn(max = ANCHO)) {
                    Campo("Nombre", c.nombre, { modelo.escribir(c.copy(nombre = it)) })
                    Campo("Apellido paterno", c.paterno, { modelo.escribir(c.copy(paterno = it)) })
                    Campo("Apellido materno", c.materno, { modelo.escribir(c.copy(materno = it)) })
                    Row(horizontalArrangement = Arrangement.spacedBy(Espacio.m)) {
                        Campo("Edad", c.edad, { modelo.escribir(c.copy(edad = it.filter(Char::isDigit).take(3))) }, Modifier.weight(0.38f), KeyboardType.Number)
                        Campo("Comunidad", comunidad, { modelo.escribir(c.copy(comunidad = it)) }, Modifier.weight(0.62f), ultimo = true)
                    }
                }
            }
            if (c.completa) {
                if (estado.candidatas.isEmpty()) item { Nota("Sin coincidencias en el teléfono", Modifier.padding(Espacio.s)) }
                items(estado.candidatas, key = { it.ficha.id }) { TarjetaCandidata(it, modelo.hoy, abrir) }
            } else {
                item { Encabezado(comunidad, estado, irAJornada) }
                items(estado.yaVinieron, key = { it.id }) { f ->
                    Column(
                        Modifier.widthIn(max = ANCHO).fillMaxWidth().clickable(onClickLabel = "Abrir su expediente") { abrir(f.id) }
                            .heightIn(min = TOQUE).padding(horizontal = Espacio.s),
                    ) {
                        Text(f.paciente.let { "${it.apellidoPaterno} ${it.apellidoMaterno.orEmpty()}".trim() + ", ${it.nombre}" }, color = rosa.texto, style = Letra.seccion)
                        Nota(listOfNotNull(f.paciente.edadHoy(modelo.hoy)?.let { "$it años" }, f.paciente.folio).joinToString(" · "))
                        HorizontalDivider(Modifier.padding(top = Espacio.m))
                    }
                }
            }
        }
    }
}

@Composable
private fun Encabezado(comunidad: String, estado: EstadoBuscar, irAJornada: () -> Unit) = Column(
    Modifier.widthIn(max = ANCHO).fillMaxWidth().padding(horizontal = Espacio.s), Arrangement.spacedBy(Espacio.s),
) {
    val vacio = when {
        comunidad.isBlank() -> "Elige la comunidad de la jornada para ver aquí a sus pacientes."
        estado.enComunidad == 0 -> "No hay pacientes de $comunidad en el teléfono. Bájalas en Jornada antes de salir."
        else -> null
    }
    if (vacio != null) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Espacio.m)) {
            Mascota()
            Nota(vacio, Modifier.weight(1f))
        }
        TextButton(irAJornada) { Text("Ir a Jornada") }
    } else {
        Row(Modifier.semantics(mergeDescendants = true) { heading() }, verticalAlignment = Alignment.CenterVertically) {
            Text("Ya vinieron", Modifier.weight(1f), color = rosa.texto, style = Letra.seccion)
            Nota(if (estado.yaVinieron.size == estado.enComunidad) "${estado.enComunidad}" else "${estado.yaVinieron.size} de ${estado.enComunidad}")
        }
        if (estado.yaVinieron.isEmpty()) Nota("Nadie con ese nombre en $comunidad.")
    }
}

/** Una posible: quién es, por qué se parece y «Es ella». */
@Composable
private fun TarjetaCandidata(c: Candidata, hoy: LocalDate, abrir: (String) -> Unit) = Tarjeta(Modifier.widthIn(max = ANCHO)) {
    Column(Modifier.semantics(mergeDescendants = true) {}) {
        Text(c.ficha.paciente.nombreCompleto, style = Letra.seccion)
        Text(c.ficha.paciente.subtitulo(hoy), style = Letra.cuerpo)
        Nota(c.ficha.paciente.folio)
        Nota(c.razones.joinToString(", ").replaceFirstChar { it.uppercase() }, Modifier.padding(top = Espacio.s), rosa.texto)
    }
    BotonPrincipal("Es ella", { abrir(c.ficha.id) }, icono = R.drawable.ic_normal)
}
