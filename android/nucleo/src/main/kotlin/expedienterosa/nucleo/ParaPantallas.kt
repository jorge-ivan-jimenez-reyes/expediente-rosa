package expedienterosa.nucleo

import java.text.Collator
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale

// Lo que las pantallas muestran y que no necesita Android: así se prueba sin teléfono.

/** Las clasificaciones que se ofrecen, con el texto que el servidor reconoce para el seguimiento. Las mismas que el iPhone. */
object Clasificacion {
    fun opciones(tipo: TipoEstudio): List<String> = when (tipo) {
        TipoEstudio.MASTOGRAFIA, TipoEstudio.ULTRASONIDO -> (0..5).map { "BI-RADS $it" }
        TipoEstudio.PAPANICOLAOU -> listOf("NILM", "ASC-US", "ASC-H", "LSIL", "HSIL", "AGC").map { "Bethesda: $it" }
        TipoEstudio.EXPLORACION -> emptyList()
    }

    fun corta(clasificacion: String) = if (clasificacion == "Bethesda: NILM") "NILM (negativo)" else clasificacion.removePrefix("Bethesda: ")

    data class Sugerencia(val conducta: Conducta, val resultado: ResultadoEstudio?)

    /** Lo que propone al elegir la clasificación; el médico lo puede cambiar. Copiado del iPhone, pendiente de validación médica. */
    fun sugerencia(clasificacion: String): Sugerencia? = when (clasificacion) {
        "BI-RADS 0" -> Sugerencia(Conducta.IMAGEN_COMPLEMENTARIA, ResultadoEstudio.PENDIENTE)
        "BI-RADS 1", "BI-RADS 2" -> Sugerencia(Conducta.RUTINA_1_ANIO, ResultadoEstudio.NORMAL)
        "BI-RADS 3" -> Sugerencia(Conducta.EVALUACION_6_MESES, null)
        "BI-RADS 4", "BI-RADS 5" -> Sugerencia(Conducta.REFERENCIA, ResultadoEstudio.ANORMAL)
        "Bethesda: NILM" -> Sugerencia(Conducta.RUTINA_1_ANIO, ResultadoEstudio.NORMAL)
        else -> if (clasificacion.startsWith("Bethesda: ")) Sugerencia(Conducta.REFERENCIA, ResultadoEstudio.ANORMAL) else null
    }
}

/** Un día en el que vino: sus estudios van abajo. */
data class GrupoVisita(val id: String, val dia: LocalDate?, val comunidad: String?, val estudios: List<EstudioLocal>)

/** Del más nuevo al más viejo. Un estudio sin visita (de antes, o de una que no bajó) se agrupa por su día. */
fun agruparVisitas(visitas: List<Visita>, estudios: List<EstudioLocal>, zona: ZoneId): List<GrupoVisita> {
    val porVisita = estudios.groupBy { it.visitaId }
    val conVisita = visitas.map { GrupoVisita(it.id, diaDe(it.fecha, zona), it.comunidad, porVisita[it.id].orEmpty()) }
    val conocidas = visitas.mapTo(mutableSetOf()) { it.id }
    val sueltos = estudios.filter { it.visitaId !in conocidas }.groupBy { diaDe(it.fecha, zona) }
        .map { (dia, suyos) -> GrupoVisita("dia-$dia", dia, null, suyos) }
    return (conVisita + sueltos).sortedByDescending { it.dia ?: LocalDate.MIN }
}

/** Las de una comunidad que ya están en el teléfono, por apellido. [filtro] es lo que se lleva escrito del nombre. */
fun yaVinieron(fichas: List<Ficha>, comunidad: String, filtro: String): List<Ficha> {
    val clave = claveComunidad(comunidad)
    if (clave.isEmpty()) return emptyList()
    val buscadas = Coincidencias.normalizar(filtro).split(' ').filter { it.isNotEmpty() }
    val orden = Collator.getInstance(Locale.forLanguageTag("es-MX"))
    return fichas.filter { claveComunidad(it.paciente.comunidad) == clave }
        .filter { f ->
            val palabras = Coincidencias.normalizar(f.paciente.nombreCompleto).split(' ')
            buscadas.all { b -> palabras.any { it.startsWith(b) } }
        }
        .sortedWith { a, b -> orden.compare(a.paciente.porApellido, b.paciente.porApellido) }
}

private val Paciente.porApellido get() = "$apellidoPaterno ${apellidoMaterno.orEmpty()} $nombre"

/** DD/MM/AAAA se escribe con puros números, más rápido que girar un calendario 50 años. Aquí se pasa a AAAA-MM-DD y de regreso. */
object FechaEscrita {
    /** Los 8 dígitos como AAAA-MM-DD; lo incompleto o imposible se regresa tal cual, y no pasa la revisión. */
    fun aIso(digitos: String): String {
        if (digitos.length != 8) return digitos
        val iso = "${digitos.substring(4)}-${digitos.substring(2, 4)}-${digitos.take(2)}"
        return if (runCatching { LocalDate.parse(iso) }.isSuccess) iso else digitos
    }

    fun aDigitos(texto: String): String =
        runCatching { LocalDate.parse(texto) }.getOrNull()?.let { "%02d%02d%04d".format(it.dayOfMonth, it.monthValue, it.year) }
            ?: texto.filter { it.isDigit() }.take(8)
}
