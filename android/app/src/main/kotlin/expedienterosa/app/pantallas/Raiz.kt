package expedienterosa.app.pantallas

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.createSavedStateHandle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.toRoute
import expedienterosa.app.R
import expedienterosa.app.datos.Contexto
import expedienterosa.app.datos.Telefono
import expedienterosa.nucleo.Falla
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable

@Serializable object RutaBuscar
@Serializable object RutaJornada
@Serializable object RutaRevision
@Serializable object RutaEntrar
/** [deNuevo] es el id de una ficha que el servidor perdió: sus datos salen de ahí. */
@Serializable data class RutaAlta(
    val nombre: String = "", val paterno: String = "", val materno: String = "", val edad: String = "", val comunidad: String = "", val deNuevo: String? = null,
)
@Serializable data class RutaExpediente(val id: String)
@Serializable data class RutaEstudio(val id: String)
@Serializable data class RutaEditar(val id: String)

sealed interface Arranque {
    data object Abriendo : Arranque
    /** Lo guardado no abrió. Ocupa toda la pantalla para que nadie capture donde no se va a guardar. */
    data class Cerrado(val falla: String) : Arranque
    data class Listo(val contexto: Contexto) : Arranque
}

class RaizModelo(private val telefono: Telefono, senal: Flow<Boolean>) : ViewModel() {
    private val _arranque = MutableStateFlow<Arranque>(Arranque.Abriendo)
    val arranque: StateFlow<Arranque> = _arranque
    val senal: StateFlow<Boolean> = senal.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), true)
    /** Lo que falta mandar; una corrección que ya espera a coordinación no cuenta. */
    val porMandar: StateFlow<Int> = telefono.base.tablas().verCola().map { cola -> cola.count { it.falta } }.catch { }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), 0)

    init { abrir() }

    fun abrir() {
        _arranque.value = Arranque.Abriendo
        viewModelScope.launch {
            try {
                telefono.abrir()
                telefono.contexto.collect { _arranque.value = Arranque.Listo(it) }
            } catch (e: android.database.SQLException) {
                _arranque.value = Arranque.Cerrado("${e.javaClass.simpleName}: ${e.message}")
            } catch (e: IllegalStateException) {
                _arranque.value = Arranque.Cerrado("${e.javaClass.simpleName}: ${e.message}")
            }
        }
    }

    /** Al abrir la app y al volver la señal, sin esperar a WorkManager. */
    fun ponerAlDia() {
        viewModelScope.launch {
            try {
                if (telefono.haySesion()) telefono.ponerAlDia()
            } catch (_: Falla) {
                // Sin espacio para terminar de salir: se intenta otra vez al abrir.
            }
        }
    }
}

@Composable
fun Raiz(telefono: Telefono, senal: Flow<Boolean>, sinBloqueo: Boolean = false) {
    val modelo = viewModel { RaizModelo(telefono, senal) }
    val arranque by modelo.arranque.collectAsStateWithLifecycle()
    val haySenal by modelo.senal.collectAsStateWithLifecycle()
    val contexto = (arranque as? Arranque.Listo)?.contexto
    val buscar = viewModel(key = "buscar") { BuscarModelo(telefono, createSavedStateHandle()) }
    // Lo que alguien buscó es de su sesión: al salir o entrar con otra cuenta se borra, antes de dibujar nada y no en un efecto.
    if (contexto != null) buscar.para(contexto.cuenta?.login)
    Tema(contexto?.organizacion?.colores) {
        Box(Modifier.fillMaxSize().background(rosa.fondo)) {
            when (val a = arranque) {
                Arranque.Abriendo -> CircularProgressIndicator(Modifier.align(Alignment.Center).semantics { contentDescription = "Abriendo" })
                is Arranque.Cerrado -> AlmacenCerrado(a.falla, modelo::abrir)
                is Arranque.Listo ->
                    if (a.contexto.cuenta == null) {
                        EntrarPantalla(viewModel { EntrarModelo(telefono) }, a.contexto, haySenal)
                    } else {
                        LaunchedEffect(haySenal, a.contexto.cuenta) { if (haySenal) modelo.ponerAlDia() }
                        val porMandar by modelo.porMandar.collectAsStateWithLifecycle()
                        Dentro(telefono, buscar, a.contexto, haySenal, porMandar, sinBloqueo, modelo::ponerAlDia)
                    }
            }
        }
    }
}

@Composable
private fun Dentro(telefono: Telefono, buscar: BuscarModelo, contexto: Contexto, haySenal: Boolean, porMandar: Int, sinBloqueo: Boolean, ponerAlDia: () -> Unit) {
    val nav = rememberNavController()
    val avisos = remember { SnackbarHostState() }
    val alcance = rememberCoroutineScope()
    val aqui by nav.currentBackStackEntryAsState()
    fun avisar(texto: String) { alcance.launch { avisos.showSnackbar(texto) } }
    val enSeccion = aqui?.destination?.let { d -> d.hasRoute<RutaBuscar>() || d.hasRoute<RutaJornada>() || d.hasRoute<RutaRevision>() } != false

    Scaffold(
        containerColor = rosa.fondo,
        bottomBar = { if (enSeccion) Barra(nav, contexto, porMandar) },
    ) { margen ->
        NavHost(nav, RutaBuscar, Modifier.fillMaxSize().padding(PaddingValues(bottom = margen.calculateBottomPadding())).consumeWindowInsets(PaddingValues(bottom = margen.calculateBottomPadding()))) {
            composable<RutaBuscar> {
                BuscarPantalla(
                    buscar, contexto, haySenal,
                    abrir = { nav.navigate(RutaExpediente(it)) },
                    nueva = { nav.navigate(it) },
                    irAJornada = { nav.irASeccion(RutaJornada) },
                )
            }
            composable<RutaJornada> {
                JornadaPantalla(viewModel { JornadaModelo(telefono) }, contexto, haySenal, sinBloqueo, entrar = { nav.navigate(RutaEntrar) }, abrir = { nav.navigate(RutaExpediente(it)) })
            }
            composable<RutaRevision> { RevisionPantalla(viewModel { RevisionModelo(telefono) }, haySenal) }
            composable<RutaEntrar> {
                EntrarPantalla(viewModel { EntrarModelo(telefono) }, contexto, haySenal, atras = { nav.popBackStack() }, listo = { nav.popBackStack(); ponerAlDia() })
            }
            composable<RutaAlta> {
                val r = it.toRoute<RutaAlta>()
                AltaPantalla(viewModel { AltaModelo(telefono, createSavedStateHandle(), r) }, contexto, atras = { nav.popBackStack() }) { ficha ->
                    buscar.limpiar()
                    nav.navigate(RutaExpediente(ficha.id)) { popUpTo<RutaBuscar>() }
                    avisar("Guardada. Se manda cuando haya señal.")
                }
            }
            composable<RutaExpediente> {
                val id = it.toRoute<RutaExpediente>().id
                ExpedientePantalla(
                    viewModel { ExpedienteModelo(telefono, id) }, contexto, avisos, atras = { nav.popBackStack() },
                    editar = { cual -> nav.navigate(RutaEditar(cual)) }, agregarEstudio = { cual -> nav.navigate(RutaEstudio(cual)) },
                    volverARegistrar = { cual -> nav.navigate(RutaAlta(deNuevo = cual)) }, avisar = ::avisar,
                )
            }
            composable<RutaEstudio> {
                val id = it.toRoute<RutaEstudio>().id
                EstudioPantalla(viewModel { EstudioModelo(telefono, createSavedStateHandle(), id) }, contexto, atras = { nav.popBackStack() }) {
                    nav.popBackStack()
                    avisar("Guardado. Se manda cuando haya señal.")
                }
            }
            composable<RutaEditar> {
                val id = it.toRoute<RutaEditar>().id
                EditarPantalla(viewModel { EditarModelo(telefono, createSavedStateHandle(), id) }, contexto, atras = { nav.popBackStack() }) {
                    nav.popBackStack()
                    avisar("Guardado. Se manda cuando haya señal.")
                }
            }
        }
    }
}

private fun NavHostController.irASeccion(ruta: Any) = navigate(ruta) {
    popUpTo<RutaBuscar> { saveState = true }
    launchSingleTop = true
    restoreState = true
}

@Composable
private fun Barra(nav: NavHostController, contexto: Contexto, porMandar: Int) {
    val aqui = nav.currentBackStackEntryAsState().value?.destination
    NavigationBar(containerColor = rosa.superficie) {
        NavigationBarItem(aqui?.hasRoute<RutaBuscar>() != false, { nav.irASeccion(RutaBuscar) }, { Icono(R.drawable.ic_buscar) }, label = { Text("Buscar") })
        NavigationBarItem(
            aqui?.hasRoute<RutaJornada>() == true, { nav.irASeccion(RutaJornada) },
            icon = {
                BadgedBox({ if (porMandar > 0) Badge(containerColor = rosa.relleno, contentColor = rosa.sobreRelleno) {
                    Text(if (porMandar > 99) "99+" else "$porMandar", Modifier.semantics { contentDescription = "$porMandar por mandar" })
                } }) { Icono(R.drawable.ic_sincronizar) }
            },
            label = { Text("Jornada") },
        )
        if (contexto.rol.revisaDuplicados) {
            NavigationBarItem(aqui?.hasRoute<RutaRevision>() == true, { nav.irASeccion(RutaRevision) }, { Icono(R.drawable.ic_revision) }, label = { Text("Revisión") })
        }
    }
}

@Composable
private fun AlmacenCerrado(falla: String, intentar: () -> Unit) = Column(
    Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(Espacio.l),
    Arrangement.spacedBy(Espacio.l), Alignment.CenterHorizontally,
) {
    Column(Modifier.widthIn(max = ANCHO), Arrangement.spacedBy(Espacio.l)) {
        Text("No se pudo abrir lo guardado", Modifier.semantics { heading() }, color = rosa.texto, style = Letra.titulo)
        Text("Lo que capturaste sigue en este teléfono, pero la app no lo puede leer.", color = rosa.texto, style = Letra.cuerpo)
        Tarjeta {
            Text("No borres la app: se borraría lo que falta mandar.", style = Letra.cuerpo)
            Text("Captura en papel o en otro teléfono.", style = Letra.cuerpo)
            Text("Libera espacio, reinicia el teléfono e inténtalo otra vez.", style = Letra.cuerpo)
            Text("Si sigue igual, avisa a coordinación.", style = Letra.cuerpo)
        }
        BotonPrincipal("Intentar otra vez", intentar)
        SelectionContainer { Text("Para soporte: $falla", color = rosa.secundario, style = Letra.nota.copy(fontFamily = FontFamily.Monospace)) }
    }
}
