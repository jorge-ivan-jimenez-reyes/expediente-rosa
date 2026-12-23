package expedienterosa.nucleo

import kotlinx.serialization.Serializable
import kotlin.math.round

/** Trazos de la firma. Cada punto es `[x, y]` entre 0 y 1 dentro del cuadro donde se firmó. */
@Serializable
data class Firma(val metodo: String, val trazos: List<List<List<Double>>>) {
    /** Un punto suelto, o un toque que no se movió, no es una firma. */
    val sirve: Boolean get() = trazos.any { t -> (0..1).any { eje -> t.isNotEmpty() && t.maxOf { it[eje] } - t.minOf { it[eje] } >= MINIMO_TRAZO } }

    companion object {
        const val MAXIMO_TRAZOS = 200
        const val MAXIMO_PUNTOS = 5_000
        /** Del lado más largo del recuadro: unos 7 dp en un teléfono, menos de lo que Android toma como arrastrar. */
        const val MINIMO_TRAZO = 0.02

        /**
         * Lo dibujado, dentro de los límites del contrato. Si trae puntos de más se quitan intermedios de todos
         * los trazos por igual: nunca se corta el final de la firma.
         */
        fun de(metodo: String, dibujo: List<List<Pair<Float, Float>>>): Firma {
            val trazos = dibujo.filter { it.isNotEmpty() }.take(MAXIMO_TRAZOS)
            val total = trazos.sumOf { it.size }
            // Dos por trazo (principio y fin) siempre se quedan; el resto se reparte.
            val paso = if (total <= MAXIMO_PUNTOS) 1 else total / (MAXIMO_PUNTOS - 2 * trazos.size) + 1
            return Firma(metodo, trazos.map { t ->
                t.filterIndexed { i, _ -> i % paso == 0 || i == t.lastIndex }.map { (x, y) -> listOf(normal(x), normal(y)) }
            })
        }

        /** Cuatro decimales: menos de un pixel, y la firma pesa la tercera parte. */
        private fun normal(v: Float): Double = round(v.coerceIn(0f, 1f) * 10_000.0) / 10_000.0
    }
}
