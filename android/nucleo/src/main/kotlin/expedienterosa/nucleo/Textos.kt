package expedienterosa.nucleo

import java.text.Normalizer
import java.time.Clock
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
