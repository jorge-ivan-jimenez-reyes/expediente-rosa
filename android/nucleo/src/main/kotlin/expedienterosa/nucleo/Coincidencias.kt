package expedienterosa.nucleo

import kotlinx.serialization.Serializable
import java.text.Normalizer
import kotlin.math.abs

// Reconocer a una paciente que regresa aunque su nombre venga escrito distinto.
// Puerto de api/src/coincidencias.ts. Los tres motores (TypeScript, Swift y este) pasan
// contrato/casos-coincidencias.json: si cambias uno, cambian los tres.

/** Datos mínimos para comparar, igual que `DatosPaciente` en TypeScript. */
@Serializable
data class DatosPaciente(
    val nombre: String,
    val apellidoPaterno: String,
    val apellidoMaterno: String? = null,
    /** AAAA-MM-DD */
    val nacimiento: String? = null,
    val edad: Int? = null,
    /** Día en que tenía esa [edad]. Sin él se toma como la de hoy. */
    val edadEn: String? = null,
    val comunidad: String? = null,
)

/** Puntaje de 0 a 1 y por qué. */
data class ResultadoCoincidencia(val puntaje: Double, val razones: List<String>)

object Coincidencias {
    const val UMBRAL_POSIBLE = 0.82

    private val APODOS = mapOf(
        "ma" to "maria", "ma." to "maria", "mari" to "maria", "lupe" to "guadalupe", "lupita" to "guadalupe",
        "chuy" to "jesus", "chuya" to "jesus", "lucha" to "luz", "concha" to "concepcion", "conchita" to "concepcion",
        "chela" to "graciela", "lola" to "dolores", "paty" to "patricia", "pati" to "patricia", "vero" to "veronica",
        "rosy" to "rosa", "chayo" to "rosario", "meche" to "mercedes", "nena" to "", "tona" to "antonia",
        "cuca" to "refugio", "cata" to "catalina", "yola" to "yolanda", "mague" to "margarita",
    )
    private val ABREVIATURAS = mapOf("hdz" to "hernandez", "glz" to "gonzalez", "mtz" to "martinez", "rdz" to "rodriguez")
    private val PARTICULAS = setOf("de", "del", "la", "las", "los", "y")

    private val ACENTOS = Regex("[\\u0300-\\u036f]")
    private val SEPARADORES = Regex("[^a-z.]+")

    fun normalizar(texto: String): String =
        Normalizer.normalize(texto.lowercase(), Normalizer.Form.NFD)
            .replace(ACENTOS, "")
            .split(SEPARADORES)
            .map { APODOS[it] ?: it.removeSuffix(".") }
            .map { ABREVIATURAS[it] ?: it }
            .filter { it.isNotEmpty() && it !in PARTICULAS }
            .joinToString(" ")

    private val C_SUAVE = Regex("c([ei])")
    private val G_SUAVE = Regex("g([ei])")
    private val REPETIDA = Regex("(.)\\1+")

    /** Errores comunes de captura en español: b/v, s/z/c, y/ll, h muda, j/g. El orden importa. */
    fun fonetica(palabra: String): String =
        palabra.removePrefix("h").replace("ll", "y").replace('v', 'b').replace('z', 's')
            .replace(C_SUAVE, "s$1").replace(G_SUAVE, "j$1").replace("qu", "k").replace('c', 'k')
            .replace(REPETIDA, "$1")

    fun jaroWinkler(a: String, b: String): Double {
        if (a == b) return 1.0
        if (a.isEmpty() || b.isEmpty()) return 0.0
        val rango = maxOf(0, maxOf(a.length, b.length) / 2 - 1)
        val enA = BooleanArray(a.length)
        val enB = BooleanArray(b.length)
        var iguales = 0
        for (i in a.indices) {
            for (j in maxOf(0, i - rango) until minOf(b.length, i + rango + 1)) {
                if (!enB[j] && a[i] == b[j]) {
                    enA[i] = true
                    enB[j] = true
                    iguales++
                    break
                }
            }
        }
        if (iguales == 0) return 0.0
        var movidas = 0
        var k = 0
        for (i in a.indices) {
            if (!enA[i]) continue
            while (!enB[k]) k++
            if (a[i] != b[k]) movidas++
            k++
        }
        val m = iguales.toDouble()
        val jaro = (m / a.length + m / b.length + (m - movidas / 2.0) / m) / 3
        val prefijo = a.commonPrefixWith(b).length.coerceAtMost(4)
        return jaro + prefijo * 0.1 * (1 - jaro)
    }

    /** `null` si no hay fecha ni edad, o si la fecha no empieza con un año. «0000-00-00» tampoco cuenta. */
    private fun anio(p: DatosPaciente, anioActual: Int): Int? =
        if (!p.nacimiento.isNullOrEmpty()) p.nacimiento.take(4).trim().toIntOrNull()?.takeIf { it != 0 }
        else p.edad?.let { (p.edadEn?.take(4)?.toIntOrNull() ?: anioActual) - it }

    /** Solo se compara contra pacientes que comparten alguna llave. */
    fun llavesBloque(p: DatosPaciente, anioActual: Int): List<String> {
        val paterno = fonetica(normalizar(p.apellidoPaterno).substringBefore(' '))
        val materno = fonetica(normalizar(p.apellidoMaterno.orEmpty()).substringBefore(' '))
        return listOfNotNull(
            "ap:${paterno.take(4)}",
            if (materno.isEmpty()) null else "am:${materno.take(4)}",
            anio(p, anioActual)?.let { "ap-anio:${paterno.take(3)}:$it" },
        )
    }

    /** Con las que se busca: también con los apellidos volteados, que es como los escribe quien los oye al revés. */
    fun llavesBusqueda(p: DatosPaciente, anioActual: Int): List<String> {
        val materno = p.apellidoMaterno?.ifEmpty { null } ?: return llavesBloque(p, anioActual)
        return (llavesBloque(p, anioActual) + llavesBloque(p.copy(apellidoPaterno = materno, apellidoMaterno = p.apellidoPaterno), anioActual)).distinct()
    }

    private fun parecido(a: String, b: String): Double {
        fun f(s: String) = normalizar(s).split(' ').joinToString(" ", transform = ::fonetica)
        return jaroWinkler(f(a), f(b))
    }

    /** [anioActual] lo pone quien llama: el motor no lee el reloj. */
    fun comparar(a: DatosPaciente, b: DatosPaciente, anioActual: Int): ResultadoCoincidencia {
        val razones = mutableListOf<String>()
        val nombre = parecido(a.nombre, b.nombre)
        val paterno = parecido(a.apellidoPaterno, b.apellidoPaterno)
        // Si a alguna le falta el apellido materno, no se adivina: se reparte su peso.
        var puntaje = if (!a.apellidoMaterno.isNullOrEmpty() && !b.apellidoMaterno.isNullOrEmpty()) {
            nombre * 0.35 + paterno * 0.35 + parecido(a.apellidoMaterno, b.apellidoMaterno) * 0.15
        } else {
            ((nombre + paterno) / 2) * 0.85
        }
        if (nombre > 0.9) razones += "nombre parecido"
        if (paterno > 0.9) razones += "apellido paterno parecido"

        val anioA = anio(a, anioActual)
        val anioB = anio(b, anioActual)
        if (anioA != null && !a.nacimiento.isNullOrEmpty() && a.nacimiento == b.nacimiento) {
            puntaje += 0.15
            razones += "misma fecha de nacimiento"
        } else if (anioA != null && anioB != null) {
            if (abs(anioA - anioB) <= 1) {
                puntaje += 0.1
                razones += "misma edad (±1 año)"
            } else {
                puntaje -= 0.15
            }
        }

        if (!a.comunidad.isNullOrEmpty() && !b.comunidad.isNullOrEmpty() && normalizar(a.comunidad) == normalizar(b.comunidad)) {
            puntaje += 0.05
            razones += "misma comunidad"
        }
        return ResultadoCoincidencia(puntaje.coerceIn(0.0, 1.0), razones)
    }

    /** Las de [fichas] que podrían ser la misma persona, la más parecida primero. Igual que `buscarCandidatas` en la API. */
    fun buscar(q: DatosPaciente, fichas: List<Ficha>, anioActual: Int, umbral: Double = UMBRAL_POSIBLE): List<Candidata> {
        val llaves = llavesBusqueda(q, anioActual).toSet()
        return fichas.mapNotNull { f ->
            val otra = f.paciente.paraComparar()
            if (llavesBloque(otra, anioActual).none { it in llaves }) return@mapNotNull null
            val r = comparar(q, otra, anioActual)
            if (r.puntaje >= umbral) Candidata(f, r.puntaje, r.razones) else null
        }.sortedByDescending { it.puntaje }
    }
}

data class Candidata(val ficha: Ficha, val puntaje: Double, val razones: List<String>)

fun Paciente.paraComparar() = DatosPaciente(nombre, apellidoPaterno, apellidoMaterno, nacimiento, edad, edadEn, comunidad)

/**
 * Si con lo [escrita] se puede volver a registrar a la [guardada] con su mismo id. Más estricta que buscar: una homónima
 * se quedaría con los estudios de otra. Casos en `contrato/casos-volver-a-registrar.json`.
 */
fun puedeSerElla(guardada: Paciente, escrita: Paciente): Boolean {
    fun suena(s: String?) = Coincidencias.normalizar(s.orEmpty()).split(' ').joinToString(" ", transform = Coincidencias::fonetica)
    fun nombres(p: Paciente) = listOf(p.nombre, p.apellidoPaterno, p.apellidoMaterno).map(::suena)
    val (nombre, paterno, materno) = nombres(guardada)
    val (otroNombre, otroPaterno, otroMaterno) = nombres(escrita)
    val seLlamaIgual = nombre == otroNombre &&
        ((paterno == otroPaterno && (materno.isEmpty() || materno == otroMaterno)) || (paterno == otroMaterno && materno == otroPaterno))
    fun sigue(antes: String?, ahora: String?) = antes.isNullOrBlank() || antes.trim().equals(ahora?.trim(), ignoreCase = true)
    if (!seLlamaIgual || !sigue(guardada.nacimiento, escrita.nacimiento)) return false
    if (!sigue(guardada.idExterno, escrita.idExterno) || !sigue(guardada.entidadNacimiento, escrita.entidadNacimiento)) return false
    val (antes, ahora) = listOf(guardada, escrita).map { Edad.anioEstimado(it.nacimiento, it.edad, it.edadEn) }
    return antes == null || ahora == null || abs(antes - ahora) <= 1
}
