package expedienterosa.app.pantallas

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.graphics.toColorInt
import expedienterosa.nucleo.Colores

// Los mismos tokens que docs/diseno/sistema.md, con los componentes de Material 3.

@Immutable
data class ColoresRosa(
    val rosa: Color, val relleno: Color, val sobreRelleno: Color, val suave: Color,
    val verde: Color, val ambar: Color, val rojo: Color,
    val fondo: Color, val superficie: Color, val campo: Color, val texto: Color, val secundario: Color, val linea: Color,
)

private val CLARO = ColoresRosa(
    rosa = Color(0xFFC4006A), relleno = Color(0xFFC4006A), sobreRelleno = Color.White, suave = Color(0xFFFCE4EF),
    verde = Color(0xFF1B7A43), ambar = Color(0xFF9A5700), rojo = Color(0xFFC42B2B),
    fondo = Color(0xFFF2F2F7), superficie = Color.White, campo = Color(0xFFF2F2F7),
    texto = Color(0xFF1C1C1E), secundario = Color(0xFF5C5C61), linea = Color(0xFFD1D1D6),
)
private val OSCURO = ColoresRosa(
    rosa = Color(0xFFFF5FA8), relleno = Color(0xFFD61F7E), sobreRelleno = Color.White, suave = Color(0xFF3D1029),
    verde = Color(0xFF4CD787), ambar = Color(0xFFFFB340), rojo = Color(0xFFFF7070),
    fondo = Color.Black, superficie = Color(0xFF1C1C1E), campo = Color(0xFF2C2C2E),
    texto = Color(0xFFF2F2F7), secundario = Color(0xFFAEAEB2), linea = Color(0xFF48484A),
)

val LocalRosa = staticCompositionLocalOf { CLARO }
val rosa: ColoresRosa @Composable get() = LocalRosa.current

object Espacio {
    val xs = 4.dp
    val s = 8.dp
    val m = 12.dp
    val l = 16.dp
    val xl = 24.dp
    val xxl = 32.dp
}

/** Material pide 48 dp, no los 44 pt de iOS. */
val TOQUE = 48.dp

object Letra {
    val cifra = TextStyle(fontSize = 36.sp, lineHeight = 44.sp, fontWeight = FontWeight.Bold, fontFeatureSettings = "tnum")
    val titulo = TextStyle(fontSize = 24.sp, lineHeight = 30.sp, fontWeight = FontWeight.Bold)
    val seccion = TextStyle(fontSize = 17.sp, lineHeight = 24.sp, fontWeight = FontWeight.SemiBold)
    val cuerpo = TextStyle(fontSize = 16.sp, lineHeight = 24.sp)
    val nota = TextStyle(fontSize = 14.sp, lineHeight = 20.sp)
}

/** El color de la organización se usa solo si se lee sobre las tarjetas; si no, el rosa del producto. */
@Composable
fun Tema(deLaOrganizacion: Colores? = null, contenido: @Composable () -> Unit) {
    val oscuro = isSystemInDarkTheme()
    val base = if (oscuro) OSCURO else CLARO
    val colores = deLaOrganizacion?.takeIf { it.seLeenSobre(if (oscuro) "#1C1C1E" else "#FFFFFF") }?.let {
        val primario = Color(it.primario.toColorInt())
        base.copy(rosa = primario, relleno = primario, sobreRelleno = Color(it.sobrePrimario.toColorInt()), suave = primario.copy(alpha = 0.14f))
    } ?: base
    val esquema = (if (oscuro) darkColorScheme() else lightColorScheme()).copy(
        primary = colores.rosa, onPrimary = if (oscuro) Color.Black else colores.sobreRelleno,
        primaryContainer = colores.suave, onPrimaryContainer = colores.rosa,
        secondaryContainer = colores.suave, onSecondaryContainer = colores.rosa,
        background = colores.fondo, onBackground = colores.texto,
        surface = colores.fondo, onSurface = colores.texto, onSurfaceVariant = colores.secundario,
        surfaceContainer = colores.superficie, surfaceContainerHigh = colores.superficie, surfaceContainerHighest = colores.campo,
        surfaceContainerLow = colores.superficie, surfaceContainerLowest = colores.superficie,
        outline = colores.secundario, outlineVariant = colores.linea, error = colores.rojo,
    )
    CompositionLocalProvider(LocalRosa provides colores) {
        MaterialTheme(
            colorScheme = esquema,
            shapes = Shapes(small = RoundedCornerShape(12.dp), medium = RoundedCornerShape(20.dp), large = RoundedCornerShape(20.dp)),
            typography = Typography(
                headlineSmall = Letra.titulo, titleLarge = Letra.titulo.copy(fontSize = 22.sp), titleMedium = Letra.seccion,
                bodyLarge = Letra.cuerpo, bodyMedium = Letra.nota, labelLarge = Letra.seccion.copy(fontSize = 16.sp),
            ),
            content = contenido,
        )
    }
}
