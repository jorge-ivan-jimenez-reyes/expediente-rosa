package expedienterosa.nucleo

import java.time.LocalDate
import java.time.temporal.ChronoUnit

/** Las dos cuentas de edad del contrato. Casos en `contrato/casos-edad.json`. */
object Edad {
    /** Año de nacimiento. Con edad, el de cuando se registró: no depende del día en que se compara. */
    fun anioEstimado(nacimiento: String?, edad: Int?, edadEn: String?): Int? =
        dia(nacimiento)?.year ?: edad?.let { e -> dia(edadEn)?.let { it.year - e } }

    /** La que cumple hoy. Con el reloj atrasado, nunca menos que la registrada. */
    fun mostrada(nacimiento: String?, edad: Int?, edadEn: String?, hoy: LocalDate): Int? {
        dia(nacimiento)?.let { return cumplidos(it, hoy) }
        return edad?.let { e -> e + (dia(edadEn)?.let { cumplidos(it, hoy) } ?: 0) }
    }

    private fun cumplidos(desde: LocalDate, hoy: LocalDate) = ChronoUnit.YEARS.between(desde, hoy).toInt().coerceAtLeast(0)
    private fun dia(texto: String?): LocalDate? = texto?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
}

fun Paciente.edadHoy(hoy: LocalDate): Int? = Edad.mostrada(nacimiento, edad, edadEn, hoy)
