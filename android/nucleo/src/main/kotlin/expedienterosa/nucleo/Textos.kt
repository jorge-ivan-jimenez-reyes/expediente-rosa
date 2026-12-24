package expedienterosa.nucleo

import java.text.Normalizer
import java.time.Clock
import java.time.Instant
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit

private val MARCAS = Regex("\\p{Mn}+")
private val ESPACIOS = Regex("\\s+")

/** La misma comunidad con o sin acentos, mayúsculas o espacios de más. Igual que `claveComunidad` en la API. */
fun claveComunidad(texto: String): String =
    Normalizer.normalize(texto.trim().lowercase(), Normalizer.Form.NFD).replace(MARCAS, "").replace(ESPACIOS, " ")

fun Clock.ahoraIso(): String = OffsetDateTime.now(this).truncatedTo(ChronoUnit.SECONDS).format(DateTimeFormatter.ISO_OFFSET_DATE_TIME)
fun Clock.hoy(): LocalDate = LocalDate.now(this)

/** El día de una fecha del contrato (`AAAA-MM-DD` o con hora y zona) en la zona del teléfono. */
fun diaDe(texto: String?, zona: ZoneId): LocalDate? {
    if (texto.isNullOrBlank()) return null
    return runCatching { LocalDate.parse(texto) }.getOrNull()
        ?: runCatching { OffsetDateTime.parse(texto).atZoneSameInstant(zona).toLocalDate() }.getOrNull()
}

/** Para ordenar. Una fecha sin hora cuenta como el inicio de ese día. */
fun instanteDe(texto: String?, zona: ZoneId): Instant? =
    runCatching { OffsetDateTime.parse(texto).toInstant() }.getOrNull() ?: diaDe(texto, zona)?.atStartOfDay(zona)?.toInstant()

/**
 * Por qué un registro no se mandó y qué hacer, con las palabras de quien captura. [deOtra] es quien
 * capturó esa alta, si no es quien la ve. [perdida]: el servidor volvió a un respaldo y ya no tiene a la paciente.
 */
fun explicarRechazo(motivo: String?, tipo: String, deOtra: String? = null, perdida: Boolean = false): String {
    val campo = motivo?.substringAfter(':', "")?.substringAfterLast('.').orEmpty()
    val arreglo = if (deOtra != null) "La capturó $deOtra y solo se corrige con su cuenta." else if (tipo == "alta") "Corrígelo en «Editar datos» y se vuelve a mandar." else "Avisa a coordinación."
    return when (motivo?.substringBefore(':')) {
        null -> "Falta mandarlo."
        "danado" -> "El teléfono no lo puede leer. Sigue guardado; avisa a coordinación y vuelve a capturarlo."
        "paciente-pendiente" -> if (perdida) "El servidor volvió a un respaldo y ya no tiene a esta paciente. Vuelve a registrarla con su firma y se manda solo." else "Espera a que llegue el alta de la paciente. Se vuelve a intentar solo."
        "campo-desconocido" -> "El servidor no conoce el dato «$campo». Actualiza la app o avisa a coordinación."
        "dato-invalido" -> "El servidor no aceptó el dato «$campo». $arreglo"
        "error-interno" -> "El servidor tuvo un problema con él. Se vuelve a intentar solo."
        else -> "El servidor no lo aceptó. $arreglo"
    }
}

/** Cómo le dice la pantalla a cada evento. */
fun nombreEvento(tipo: String): String = when (tipo) {
    "alta" -> "Alta"
    "consentimiento" -> "Consentimiento"
    "estudio" -> "Estudio"
    "visita" -> "Visita"
    "actualizacion" -> "Corrección"
    else -> tipo
}

val Paciente.nombreCompleto: String get() = listOfNotNull(nombre, apellidoPaterno, apellidoMaterno).joinToString(" ")
