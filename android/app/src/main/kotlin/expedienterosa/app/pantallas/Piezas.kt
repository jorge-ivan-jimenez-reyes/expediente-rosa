package expedienterosa.app.pantallas

import androidx.annotation.DrawableRes
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenu
import androidx.compose.material3.ExposedDropdownMenuAnchorType
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.SavedStateHandle
import expedienterosa.app.R
import expedienterosa.nucleo.FechaEscrita
import expedienterosa.nucleo.JsonContrato
import kotlinx.serialization.KSerializer

@Composable
fun Icono(@DrawableRes cual: Int, color: Color = Color.Unspecified, descripcion: String? = null, modifier: Modifier = Modifier.size(24.dp)) =
    Icon(painterResource(cual), descripcion, modifier, if (color == Color.Unspecified) rosa.secundario else color)

/** Plana, sin sombra y nunca una dentro de otra. */
@Composable
fun Tarjeta(modifier: Modifier = Modifier, contenido: @Composable ColumnScope.() -> Unit) =
    Surface(modifier.fillMaxWidth(), shape = androidx.compose.material3.MaterialTheme.shapes.medium, color = rosa.superficie) {
        Column(Modifier.padding(Espacio.l), verticalArrangement = Arrangement.spacedBy(Espacio.m), content = contenido)
    }

@Composable
fun Seccion(texto: String, modifier: Modifier = Modifier) =
    Text(texto, modifier.semantics { heading() }, style = Letra.seccion)

@Composable
fun Nota(texto: String, modifier: Modifier = Modifier, color: Color = rosa.secundario) = Text(texto, modifier, color = color, style = Letra.nota)

/** TalkBack lo lee en cuanto aparece. */
@Composable
fun Aviso(texto: String, color: Color = rosa.rojo, @DrawableRes icono: Int = R.drawable.ic_anormal) =
    Row(Modifier.semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }, horizontalArrangement = Arrangement.spacedBy(Espacio.s)) {
        Icono(icono, color, modifier = Modifier.size(20.dp))
        Text(texto, color = color, style = Letra.nota)
    }

@Composable
fun BotonPrincipal(
    texto: String, alTocar: () -> Unit, modifier: Modifier = Modifier, @DrawableRes icono: Int? = null,
    activo: Boolean = true, trabajando: Boolean = false,
) = Button(
    alTocar, modifier.fillMaxWidth().heightIn(min = 52.dp), enabled = activo && !trabajando,
    colors = ButtonDefaults.buttonColors(containerColor = rosa.relleno, contentColor = rosa.sobreRelleno),
) {
    if (trabajando) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = rosa.secundario)
    else icono?.let { Icon(painterResource(it), null, Modifier.size(20.dp)) }
    Text(texto, Modifier.padding(start = if (icono != null || trabajando) Espacio.s else 0.dp), style = Letra.seccion)
}

@Composable
fun BotonSecundario(texto: String, alTocar: () -> Unit, modifier: Modifier = Modifier, @DrawableRes icono: Int? = null, activo: Boolean = true) =
    OutlinedButton(
        alTocar, modifier.heightIn(min = 52.dp), enabled = activo, colors = ButtonDefaults.outlinedButtonColors(contentColor = rosa.rosa),
    ) {
        icono?.let { Icon(painterResource(it), null, Modifier.size(20.dp)) }
        Text(texto, Modifier.padding(start = if (icono != null) Espacio.s else 0.dp), style = Letra.seccion)
    }

/** La acción grande, abajo, al alcance del pulgar. */
@Composable
fun AccionAbajo(contenido: @Composable ColumnScope.() -> Unit) = Surface(color = rosa.fondo) {
    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        Column(
            Modifier.widthIn(max = ANCHO).navigationBarsPadding().padding(horizontal = Espacio.l, vertical = Espacio.s),
            verticalArrangement = Arrangement.spacedBy(Espacio.s), content = contenido,
        )
    }
}

/** El contenido de una pantalla: no cuenta dos veces la barra de abajo cuando sale el teclado. */
fun Modifier.contenido(margen: PaddingValues) = fillMaxSize().padding(margen).consumeWindowInsets(margen).imePadding()

/** «1 paciente», «2 pacientes». */
fun cuantos(n: Int, uno: String, varios: String) = "$n ${if (n == 1) uno else varios}"

/** En tableta las líneas no se estiran de lado a lado. */
val ANCHO = 640.dp
val MARGEN = PaddingValues(Espacio.l)

@Composable
fun Etiqueta(texto: String, color: Color = rosa.secundario, @DrawableRes icono: Int? = null, modifier: Modifier = Modifier) =
    Surface(modifier, shape = CircleShape, color = color.copy(alpha = 0.12f)) {
        Row(Modifier.padding(horizontal = 10.dp, vertical = 5.dp), Arrangement.spacedBy(6.dp), Alignment.CenterVertically) {
            icono?.let { Icono(it, color, modifier = Modifier.size(16.dp)) }
            Text(texto, color = color, style = Letra.nota.copy(fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold))
        }
    }

@Composable
fun Mascota(sinSenal: Boolean = false, modifier: Modifier = Modifier) =
    Image(painterResource(if (sinSenal) R.drawable.mascota_sin_senal else R.drawable.mascota), null, modifier.size(56.dp))

@Composable
fun BotonAtras(alTocar: () -> Unit) = IconButton(alTocar) { Icono(R.drawable.ic_atras, rosa.texto, "Atrás") }

@Composable
fun Campo(
    titulo: String, valor: String, alCambiar: (String) -> Unit, modifier: Modifier = Modifier,
    teclado: KeyboardType = KeyboardType.Text, mayusculas: KeyboardCapitalization = KeyboardCapitalization.Words,
    ultimo: Boolean = false, alTerminar: (() -> Unit)? = null, ayuda: String? = null, unaLinea: Boolean = true,
) = OutlinedTextField(
    valor, alCambiar, modifier.fillMaxWidth(), label = { Text(titulo) }, singleLine = unaLinea,
    supportingText = ayuda?.let { { Text(it, style = Letra.nota) } },
    // Los nombres no se le enseñan al diccionario del teclado ni se corrigen solos.
    keyboardOptions = KeyboardOptions(mayusculas, autoCorrectEnabled = false, keyboardType = teclado, imeAction = if (ultimo) ImeAction.Done else ImeAction.Next),
    keyboardActions = if (alTerminar != null) KeyboardActions(onDone = { alTerminar() }) else KeyboardActions.Default,
    shape = androidx.compose.material3.MaterialTheme.shapes.small,
)

/** DD/MM/AAAA con teclado de números. [valor] es AAAA-MM-DD o lo que se lleve escrito. */
@Composable
fun CampoFecha(titulo: String, valor: String, alCambiar: (String) -> Unit, modifier: Modifier = Modifier) {
    var digitos by rememberSaveable { mutableStateOf(FechaEscrita.aDigitos(valor)) }
    OutlinedTextField(
        digitos,
        { texto -> digitos = texto.filter { it.isDigit() }.take(8); alCambiar(FechaEscrita.aIso(digitos)) },
        modifier.fillMaxWidth(), label = { Text(titulo) }, singleLine = true,
        supportingText = { Text("Día, mes y año: 12/03/1974", style = Letra.nota) },
        isError = digitos.length == 8 && FechaEscrita.aIso(digitos) == digitos,
        visualTransformation = ConDiagonales,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Next),
        shape = androidx.compose.material3.MaterialTheme.shapes.small,
    )
}

private object ConDiagonales : VisualTransformation {
    override fun filter(text: AnnotatedString): TransformedText {
        val d = text.text
        val visto = d.take(2) + (if (d.length > 2) "/" + d.substring(2, minOf(4, d.length)) else "") + (if (d.length > 4) "/" + d.substring(4) else "")
        return TransformedText(AnnotatedString(visto), object : OffsetMapping {
            override fun originalToTransformed(offset: Int) = offset + (if (offset > 2) 1 else 0) + (if (offset > 4) 1 else 0)
            override fun transformedToOriginal(offset: Int) = (offset - (if (offset > 2) 1 else 0) - (if (offset > 5) 1 else 0)).coerceIn(0, d.length)
        })
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun <T> Lista(titulo: String, elegido: T, opciones: List<Pair<T, String>>, alElegir: (T) -> Unit, modifier: Modifier = Modifier) {
    var abierta by remember { mutableStateOf(false) }
    ExposedDropdownMenuBox(abierta, { abierta = it }, modifier) {
        OutlinedTextField(
            opciones.firstOrNull { it.first == elegido }?.second ?: elegido?.toString().orEmpty(), {},
            Modifier.fillMaxWidth().menuAnchor(ExposedDropdownMenuAnchorType.PrimaryNotEditable),
            readOnly = true, label = { Text(titulo) }, trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(abierta) },
            shape = androidx.compose.material3.MaterialTheme.shapes.small,
        )
        ExposedDropdownMenu(abierta, { abierta = false }) {
            for ((valor, texto) in opciones) DropdownMenuItem({ Text(texto) }, { alElegir(valor); abierta = false })
        }
    }
}

@Composable
fun Confirmar(titulo: String, texto: String, si: String, alAceptar: () -> Unit, alCancelar: () -> Unit) = AlertDialog(
    onDismissRequest = alCancelar, title = { Text(titulo) }, text = { Text(texto, style = Letra.cuerpo) },
    confirmButton = { TextButton({ alCancelar(); alAceptar() }) { Text(si) } },
    dismissButton = { TextButton(alCancelar) { Text("Cancelar") } },
)


/**
 * Lo que se lleva escrito en una pantalla. Es estado de Compose y no un Flow: un Flow llega un cuadro tarde y el
 * teclado pierde letras. Se guarda aparte para que vuelva si Android cierra la app en segundo plano.
 */
class Borrador<T>(private val guardado: SavedStateHandle, private val llave: String, private val tipo: KSerializer<T>, inicial: T) {
    var valor: T by mutableStateOf(guardado.get<String>(llave)?.let { JsonContrato.decodeFromString(tipo, it) } ?: inicial)
        private set
    val escrito get() = guardado.contains(llave)

    fun poner(nuevo: T) {
        valor = nuevo
        guardado[llave] = JsonContrato.encodeToString(tipo, nuevo)
    }
}
