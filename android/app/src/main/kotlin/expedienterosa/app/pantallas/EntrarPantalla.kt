package expedienterosa.app.pantallas

import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import expedienterosa.app.R
import expedienterosa.app.datos.Contexto
import expedienterosa.app.datos.Telefono
import expedienterosa.nucleo.Falla
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class EstadoEntrar(val entrando: Boolean = false, val error: String? = null, val entro: Boolean = false)

class EntrarModelo(private val telefono: Telefono) : ViewModel() {
    private val _estado = MutableStateFlow(EstadoEntrar())
    val estado: StateFlow<EstadoEntrar> = _estado

    init { viewModelScope.launch { telefono.conocerOrganizacion() } }

    fun entrar(usuario: String, contrasena: String) {
        if (_estado.value.entrando || usuario.isBlank() || contrasena.isEmpty()) return
        _estado.value = EstadoEntrar(entrando = true)
        viewModelScope.launch {
            _estado.value = try {
                telefono.entrar(usuario, contrasena)
                EstadoEntrar(entro = true)
            } catch (f: Falla) {
                EstadoEntrar(error = f.mensaje)
            }
        }
    }

    /** Ya se usó para salir de esta pantalla. */
    fun visto() = _estado.update { it.copy(entro = false) }
}

/** Con [atras] es la que sale cuando la sesión venció: lo guardado sigue ahí y se puede seguir capturando. */
@Composable
fun EntrarPantalla(modelo: EntrarModelo, contexto: Contexto, haySenal: Boolean, atras: (() -> Unit)? = null, listo: () -> Unit = {}) {
    val estado by modelo.estado.collectAsStateWithLifecycle()
    androidx.compose.runtime.LaunchedEffect(estado.entro) { if (estado.entro) { modelo.visto(); listo() } }
    var usuario by rememberSaveable { mutableStateOf(if (atras != null) contexto.cuenta?.login.orEmpty() else "") }
    // La contraseña no se guarda en el estado de la pantalla: Android lo escribe fuera de la app.
    var contrasena by remember { mutableStateOf("") }
    var visible by remember { mutableStateOf(false) }
    val falta = listOfNotNull("usuario".takeIf { usuario.isBlank() }, "contraseña".takeIf { contrasena.isEmpty() })
    val entrar = { modelo.entrar(usuario, contrasena) }

    Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding()) {
        atras?.let { BotonAtras(it) }
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(Espacio.l), Arrangement.spacedBy(Espacio.l), Alignment.CenterHorizontally) {
            Logo(contexto, Modifier.padding(top = if (atras == null) Espacio.xxl else 0.dp))
            Text(
                if (atras == null) "Expediente Rosa" else "Vuelve a entrar", Modifier.semantics { heading() },
                color = rosa.texto, style = Letra.titulo,
            )
            contexto.organizacion?.let { Text(it.nombre, color = rosa.secundario, style = Letra.cuerpo) }
            Column(Modifier.widthIn(max = 420.dp), Arrangement.spacedBy(Espacio.m)) {
                OutlinedTextField(
                    usuario, { usuario = it }, Modifier.fillMaxWidth().semantics { contentType = ContentType.Username },
                    label = { Text("Usuario") }, singleLine = true,
                    keyboardOptions = KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = KeyboardType.Email, imeAction = ImeAction.Next),
                )
                OutlinedTextField(
                    contrasena, { contrasena = it }, Modifier.fillMaxWidth().semantics { contentType = ContentType.Password },
                    label = { Text("Contraseña") }, singleLine = true,
                    visualTransformation = if (visible) VisualTransformation.None else PasswordVisualTransformation(),
                    trailingIcon = {
                        IconButton({ visible = !visible }) {
                            Icono(if (visible) R.drawable.ic_ocultar else R.drawable.ic_ver, descripcion = if (visible) "Ocultar contraseña" else "Mostrar contraseña")
                        }
                    },
                    keyboardOptions = KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { entrar() }),
                )
                estado.error?.let { Aviso(it) }
                if (!haySenal) {
                    Aviso(
                        if (atras == null) "Para entrar la primera vez necesitas señal. Hazlo antes de salir a la comunidad."
                        else "Sin señal. Puedes seguir capturando y entrar cuando vuelva.",
                        rosa.ambar, R.drawable.ic_sin_senal,
                    )
                }
                BotonPrincipal(
                    when { estado.entrando -> "Entrando…"; falta.isNotEmpty() -> "Falta: ${falta.joinToString(", ")}"; else -> "Entrar" },
                    entrar, activo = falta.isEmpty(), trabajando = estado.entrando,
                )
                Nota("¿No puedes entrar? Pídele a coordinación que te cambie la contraseña.")
            }
        }
    }
}

/** El de la organización si ya bajó; si no, la mascota. */
@Composable
fun Logo(contexto: Contexto, modifier: Modifier = Modifier) {
    val mapa = remember(contexto.logo) { contexto.logo?.let { runCatching { BitmapFactory.decodeByteArray(it, 0, it.size) }.getOrNull() } }
    if (mapa != null) Image(mapa.asImageBitmap(), contexto.organizacion?.nombre, modifier.size(96.dp)) else Mascota(modifier = modifier.size(96.dp))
}
