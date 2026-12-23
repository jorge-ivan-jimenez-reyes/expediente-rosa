package expedienterosa.nucleo

import kotlinx.serialization.Serializable
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.DynamicTest.dynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory

/** El motor contra `contrato/casos-coincidencias.json`: mismos números que TypeScript, sin tolerancia. */
class CoincidenciasTest {
    @Serializable data class Texto(val texto: String, val esperado: String)
    @Serializable data class Palabra(val palabra: String, val esperado: String)
    @Serializable data class Par(val a: String, val b: String, val esperado: Double)
    @Serializable data class Llaves(val hoy: Int, val paciente: DatosPaciente, val esperado: List<String>)
    @Serializable data class Comparacion(
        val id: String, val hoy: Int, val a: DatosPaciente, val b: DatosPaciente,
        val puntaje: Double, val posible: Boolean, val razones: List<String>,
    )
    @Serializable data class Casos(
        val umbral: Double, val normalizar: List<Texto>, val fonetica: List<Palabra>,
        val jaroWinkler: List<Par>, val llavesBloque: List<Llaves>, val llavesBusqueda: List<Llaves>, val comparar: List<Comparacion>,
    )

    private val casos = contrato<Casos>("casos-coincidencias.json")

    private fun <T> cada(lista: List<T>, nombre: (T) -> String, prueba: (T) -> Unit): List<DynamicTest> =
        lista.map { dynamicTest("«${nombre(it)}»") { prueba(it) } }

    @Test fun umbral() = assertEquals(casos.umbral, Coincidencias.UMBRAL_POSIBLE)

    @TestFactory fun normalizar() = cada(casos.normalizar, { it.texto }) { assertEquals(it.esperado, Coincidencias.normalizar(it.texto)) }

    @TestFactory fun fonetica() = cada(casos.fonetica, { it.palabra }) { assertEquals(it.esperado, Coincidencias.fonetica(it.palabra)) }

    @TestFactory fun jaroWinkler() = cada(casos.jaroWinkler, { "${it.a} / ${it.b}" }) {
        assertEquals(it.esperado, Coincidencias.jaroWinkler(it.a, it.b))
    }

    @TestFactory fun llavesBloque() = cada(casos.llavesBloque, { "${it.paciente.apellidoPaterno} en ${it.hoy}" }) {
        assertEquals(it.esperado, Coincidencias.llavesBloque(it.paciente, it.hoy))
    }

    @TestFactory fun llavesBusqueda() = cada(casos.llavesBusqueda, { "${it.paciente.apellidoPaterno} ${it.paciente.apellidoMaterno}" }) {
        assertEquals(it.esperado, Coincidencias.llavesBusqueda(it.paciente, it.hoy))
    }

    @TestFactory fun comparar() = cada(casos.comparar, { it.id }) {
        val esperado = ResultadoCoincidencia(it.puntaje, it.razones)
        assertEquals(esperado, Coincidencias.comparar(it.a, it.b, it.hoy))
        assertEquals(esperado, Coincidencias.comparar(it.b, it.a, it.hoy))
        assertEquals(it.posible, it.puntaje >= Coincidencias.UMBRAL_POSIBLE)
    }
}
