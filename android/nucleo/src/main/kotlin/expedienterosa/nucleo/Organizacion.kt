package expedienterosa.nucleo

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import java.security.MessageDigest
import kotlin.math.pow

/** Lo que cambia de una organización a otra: `GET /organizacion`. Se guarda para usarlo sin señal. */
@Serializable
data class Organizacion(
    val nombre: String,
    val nombreLegal: String? = null,
    /** Ruta del mismo servidor o `data:image/…`. */
    val logo: String? = null,
    val colores: Colores? = null,
    val estados: List<String> = emptyList(),
    val etiquetas: Etiquetas = Etiquetas(),
    /** Sin este texto no se puede dar de alta: la app no trae uno propio. */
    val consentimiento: TextoConsentimiento? = null,
    val formulario: Formulario = Formulario(),
    /** Los tipos que esta organización captura. */
    val estudios: List<String> = TipoEstudio.entries.map { it.codigo },
    val reglas: Reglas = Reglas(),
) {
    /** Un tipo que esta versión no conoce no se ofrece, pero no impide leer lo demás. */
    val tipos: List<TipoEstudio> get() = TipoEstudio.entries.filter { it.codigo in estudios }
}

@Serializable data class Etiquetas(val idExterno: String = "Identificador externo")

@Serializable data class Reglas(val version: String = "", val validadas: Boolean = false)

@Serializable
data class Formulario(
    val municipio: Campo = Campo.OPCIONAL,
    val entidadNacimiento: Campo = Campo.OPCIONAL,
    val idExterno: Campo = Campo.OPCIONAL,
)

@Serializable
enum class Campo {
    @SerialName("oculto") OCULTO,
    @SerialName("opcional") OPCIONAL,
    @SerialName("obligatorio") OBLIGATORIO,
}

@Serializable
data class TextoConsentimiento(val version: String, val titulo: String, val parrafos: List<String>, val ficticio: Boolean = false) {
    /** SHA-256 de los párrafos unidos con un salto de línea: dice qué texto se mostró, aunque cambie la versión. */
    val huella: String get() = MessageDigest.getInstance("SHA-256").digest(parrafos.joinToString("\n").toByteArray())
        .joinToString("") { "%02x".format(it) }
}

/** `#RRGGBB`. */
@Serializable
data class Colores(val primario: String, val sobrePrimario: String) {
    /** El color de la organización se usa solo si se lee: 4.5:1 con su texto y con el fondo donde va. */
    fun seLeenSobre(fondo: String): Boolean {
        val (p, s, f) = listOf(primario, sobrePrimario, fondo).map { luminancia(it) ?: return false }
        return contraste(p, s) >= MINIMO && contraste(p, f) >= MINIMO
    }

    private companion object {
        const val MINIMO = 4.5
        val HEX = Regex("#[0-9a-fA-F]{6}")

        fun luminancia(hex: String): Double? {
            if (!HEX.matches(hex)) return null
            val (r, g, b) = listOf(1, 3, 5).map {
                val c = hex.substring(it, it + 2).toInt(16) / 255.0
                if (c <= 0.04045) c / 12.92 else ((c + 0.055) / 1.055).pow(2.4)
            }
            return 0.2126 * r + 0.7152 * g + 0.0722 * b
        }

        fun contraste(a: Double, b: Double) = (maxOf(a, b) + 0.05) / (minOf(a, b) + 0.05)
    }
}
