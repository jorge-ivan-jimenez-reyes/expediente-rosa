package expedienterosa.nucleo

/**
 * Si un estudio va a entrar a seguimiento. Solo avisa a quien captura: quien decide es `api/src/reglas.ts`.
 * Las dos pasan `contrato/casos-seguimiento.json`.
 */
object Seguimiento {
    data class Aviso(val plazo: String, val motivo: String)

    private val BIRADS = Regex("""bi-?rads\s*:?\s*([0-6])""", RegexOption.IGNORE_CASE)
    private val PREFIJO = Regex("""^\s*bethesda\s*:?\s*""", RegexOption.IGNORE_CASE)
    private val NEGATIVA = Regex("""^(negativ|nilm)""", RegexOption.IGNORE_CASE)
    private val CONOCIDA = Regex("""\b(asc-?us|asc-?h|lsil|hsil|agc|carcinoma)\b""", RegexOption.IGNORE_CASE)

    private fun birads(clasificacion: String?) = clasificacion?.let { BIRADS.find(it)?.groupValues?.get(1) }

    /** BI-RADS 0: falta otro estudio, y el plazo lo tiene que definir el equipo médico. */
    fun estaIncompleto(clasificacion: String?) = birads(clasificacion) == "0"

    private fun bethesdaAnormal(tipo: String?, resultado: String?, clasificacion: String?): String? {
        if (birads(clasificacion) != null) return null
        val categoria = clasificacion.orEmpty().replace(PREFIJO, "").trim()
        if (categoria.isEmpty() || NEGATIVA.containsMatchIn(categoria)) return null
        if (CONOCIDA.containsMatchIn(categoria)) return categoria
        return categoria.takeIf { tipo == "papanicolaou" && resultado != "pendiente" }
    }

    fun decidir(tipo: String?, resultado: String?, clasificacion: String?, conducta: String?): Aviso? {
        val b = birads(clasificacion)
        val bethesda = bethesdaAnormal(tipo, resultado, clasificacion)
        return when {
            b == "4" || b == "5" -> Aviso("15-dias", "BI-RADS $b")
            bethesda != null -> Aviso("15-dias", "Bethesda $bethesda")
            resultado == "anormal" -> Aviso("15-dias", "resultado anormal")
            conducta == "referencia" -> Aviso("15-dias", "referencia")
            b == "3" -> Aviso("6-meses", "BI-RADS 3")
            conducta == "evaluacion-6-meses" -> Aviso("6-meses", "evaluación a 6 meses")
            else -> null
        }
    }
}
