package expedienterosa.app.pantallas

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import expedienterosa.app.R
import expedienterosa.app.datos.Telefono
import expedienterosa.nucleo.Edad
import expedienterosa.nucleo.Falla
import expedienterosa.nucleo.PacienteRemota
import expedienterosa.nucleo.ParDuplicado
import expedienterosa.nucleo.TipoFalla
import expedienterosa.nucleo.claveComunidad
import expedienterosa.nucleo.hoy
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.LocalDate

data class EstadoRevision(
    val cargando: Boolean = false,
    /** `null` si todavía no se ha podido leer: no es lo mismo que «nada por revisar». */
    val pares: List<ParDuplicado>? = null,
    val total: Int = 0,
    val siguiente: String? = null,
    val decidiendo: String? = null,
    val error: String? = null,
)

class RevisionModelo(private val telefono: Telefono) : ViewModel() {
    private val _estado = MutableStateFlow(EstadoRevision())
    val estado: StateFlow<EstadoRevision> = _estado
    val hoy: LocalDate get() = telefono.reloj.hoy()

    /** [aviso] se queda a la vista mientras carga: si no, nadie alcanza a leer por qué no valió su decisión. */
    fun cargar(mas: Boolean = false, aviso: String? = null) {
        val e = _estado.value
        if (e.cargando || (mas && e.siguiente == null)) return
        _estado.value = e.copy(cargando = true, error = aviso)
        viewModelScope.launch {
            try {
                val pagina = telefono.duplicados(if (mas) e.siguiente else null)
                _estado.update {
                    val pares = (if (mas) it.pares.orEmpty() else emptyList()) + pagina.pares
                    it.copy(cargando = false, pares = pares.distinctBy(ParDuplicado::llave), total = pagina.total, siguiente = pagina.siguiente)
                }
            } catch (f: Falla) {
                _estado.update { it.copy(cargando = false, error = f.mensaje) }
            }
        }
    }

    fun decidir(par: ParDuplicado, unir: Boolean) {
        val a = par.a ?: return
        val b = par.b ?: return
        if (_estado.value.decidiendo != null) return
        _estado.update { it.copy(decidiendo = par.llave, error = null) }
        viewModelScope.launch {
            try {
                telefono.resolver(a, b, unir)
                quitar(par, null)
                telefono.ponerAlDia() // este teléfono también tiene que ver la unión
            } catch (f: Falla) {
                if (f.tipo == TipoFalla.CHOCA) volverAVer(par, f)
                else _estado.update { it.copy(decidiendo = null, error = f.mensaje) }
            }
        }
    }

    /** O alguien decidió antes y vale lo suyo, o una de las dos cambió y hay que compararlas como están hoy. */
    private suspend fun volverAVer(par: ParDuplicado, f: Falla) {
        val pagina = try {
            telefono.duplicados(null)
        } catch (_: Falla) {
            return quitar(par, f.mensaje) // lo que se ve de este par ya no sirve para decidir
        }
        val sigue = pagina.pares.any { it.llave == par.llave }
        val aviso = if (sigue) f.mensaje else "${f.mensaje} ${f.tipo.queHacer}"
        _estado.update { it.copy(cargando = false, decidiendo = null, error = aviso, pares = pagina.pares, total = pagina.total, siguiente = pagina.siguiente) }
    }

    private fun quitar(par: ParDuplicado, aviso: String?) {
        _estado.update { e -> e.copy(decidiendo = null, error = aviso, pares = e.pares.orEmpty().filter { it.llave != par.llave }, total = (e.total - 1).coerceAtLeast(0)) }
        if (_estado.value.pares.isNullOrEmpty()) cargar(aviso = aviso)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RevisionPantalla(modelo: RevisionModelo, haySenal: Boolean) {
    val e by modelo.estado.collectAsStateWithLifecycle()
    LaunchedEffect(haySenal) { if (haySenal && e.pares == null) modelo.cargar() }
    Scaffold(
        containerColor = rosa.fondo,
        topBar = {
            TopAppBar(
                { Text("Revisión", Modifier.semantics { heading() }) }, colors = TopAppBarDefaults.topAppBarColors(containerColor = rosa.fondo),
                actions = { androidx.compose.material3.IconButton({ modelo.cargar() }, enabled = haySenal && !e.cargando) { Icono(R.drawable.ic_sincronizar, rosa.rosa, "Actualizar") } },
            )
        },
        contentWindowInsets = androidx.compose.foundation.layout.WindowInsets(0),
    ) { margen ->
        LazyColumn(Modifier.contenido(margen), contentPadding = MARGEN, verticalArrangement = Arrangement.spacedBy(Espacio.l), horizontalAlignment = Alignment.CenterHorizontally) {
            if (!haySenal) item { Aviso("Sin señal. Para revisar duplicados necesitas conexión.", rosa.ambar, R.drawable.ic_sin_senal) }
            e.error?.let { item { Aviso(it) } }
            val pares = e.pares
            if (pares != null && pares.isNotEmpty()) item { Nota("${pares.size} de ${e.total} por revisar") }
            items(pares.orEmpty(), key = { it.llave }) { TarjetaPar(it, modelo.hoy, haySenal && e.decidiendo == null) { unir -> modelo.decidir(it, unir) } }
            if (e.cargando) item { CircularProgressIndicator(Modifier.semantics { contentDescription = "Cargando" }) }
            else if (e.siguiente != null) item { BotonSecundario("Ver más", { modelo.cargar(mas = true) }, activo = haySenal) }
            if (pares != null && pares.isEmpty() && !e.cargando) item {
                Column(Modifier.widthIn(max = ANCHO).fillMaxWidth(), Arrangement.spacedBy(Espacio.s), Alignment.CenterHorizontally) {
                    Mascota()
                    Seccion("Nada por revisar")
                    Nota("Aquí aparecen las pacientes que dos teléfonos registraron por separado.")
                }
            }
        }
    }
}

@Composable
private fun TarjetaPar(par: ParDuplicado, hoy: LocalDate, activo: Boolean, decidir: (Boolean) -> Unit) = Tarjeta(Modifier.widthIn(max = ANCHO)) {
    var confirmar by rememberSaveable { mutableStateOf(false) }
    Column {
        Seccion("¿Es la misma persona?")
        Nota("Se parecen ${(par.puntaje * 100).toInt()} de 100. " + par.razones.replaceFirstChar { it.uppercase() })
    }
    Row(horizontalArrangement = Arrangement.spacedBy(Espacio.l)) {
        FichaDelPar(par.a, par.b, hoy, Modifier.weight(1f))
        FichaDelPar(par.b, par.a, hoy, Modifier.weight(1f))
    }
    if (par.a == null || par.b == null) Aviso("Falta una de las dos fichas: revísalo en el panel.", rosa.ambar)
    else {
        BotonPrincipal("Unir", { confirmar = true }, activo = activo)
        BotonSecundario("Son distintas", { decidir(false) }, Modifier.fillMaxWidth(), activo = activo)
    }
    if (confirmar) Confirmar(
        "¿Unir estos dos expedientes?", "${quien(par.b)} pasa al expediente de ${quien(par.a)}. No se puede deshacer desde aquí.", "Unir",
        { decidir(true) }, { confirmar = false },
    )
}

private fun quien(p: PacienteRemota?) = p?.let { listOfNotNull(it.nombre, it.apellidoPaterno, it.apellidoMaterno).joinToString(" ") + " (${it.folio})" } ?: "la otra ficha"

/** Lo que difiere de la otra va en negritas y con el color de la marca. */
@Composable
private fun FichaDelPar(p: PacienteRemota?, otra: PacienteRemota?, hoy: LocalDate, modifier: Modifier) = Column(modifier.semantics(mergeDescendants = true) {}, Arrangement.spacedBy(Espacio.xs)) {
    if (p == null) { Nota("Ficha no encontrada"); return@Column }
    fun edad(x: PacienteRemota) = x.nacimiento ?: Edad.mostrada(null, x.edad, x.edadEn, hoy)?.let { "$it años" } ?: "Sin edad"
    val filas: List<(PacienteRemota) -> String> = listOf({ it.nombre }, { it.apellidoPaterno }, { it.apellidoMaterno ?: "—" }, ::edad, { it.comunidad })
    for (f in filas) {
        val distinto = otra != null && claveComunidad(f(p)) != claveComunidad(f(otra))
        Text(f(p), color = if (distinto) rosa.rosa else rosa.texto, style = Letra.cuerpo.copy(fontWeight = if (distinto) FontWeight.SemiBold else FontWeight.Normal))
    }
    Nota(p.folio)
}
