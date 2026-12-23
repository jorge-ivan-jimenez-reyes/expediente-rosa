package expedienterosa.nucleo

import kotlinx.serialization.Serializable
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.DynamicTest.dynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory
import java.time.LocalDate

class EdadTest {
    @Serializable data class Datos(val nacimiento: String? = null, val edad: Int? = null, val edadEn: String? = null)
    @Serializable data class Caso(val id: String, val paciente: Datos, val hoy: String, val esperado: Int?)
    @Serializable data class Casos(val anioEstimado: List<Caso>, val edadMostrada: List<Caso>)

    private val casos = contrato<Casos>("casos-edad.json")

    @TestFactory fun `año estimado`() = casos.anioEstimado.map {
        dynamicTest(it.id) { assertEquals(it.esperado, Edad.anioEstimado(it.paciente.nacimiento, it.paciente.edad, it.paciente.edadEn)) }
    }

    @TestFactory fun `edad que se muestra`() = casos.edadMostrada.map {
        dynamicTest(it.id) { assertEquals(it.esperado, Edad.mostrada(it.paciente.nacimiento, it.paciente.edad, it.paciente.edadEn, LocalDate.parse(it.hoy))) }
    }

    @Test fun `la misma paciente se reconoce igual tres años después`() {
        val guardada = DatosPaciente("Rosa", "Ficticia", edad = 52, edadEn = "2026-12-20")
        val llaves = Coincidencias.llavesBloque(guardada, 2026)
        assertEquals(llaves, Coincidencias.llavesBloque(guardada, 2029))
        assertEquals(true, llaves.last().endsWith(":1974"))
        // Vuelve en 2029 y dice 54: es de la misma edad.
        val r = Coincidencias.comparar(DatosPaciente("Rosa", "Ficticia", edad = 54, edadEn = "2029-03-01"), guardada, 2029)
        assertEquals(true, "misma edad (±1 año)" in r.razones)
    }

    @Test fun `una fecha que no se entiende no truena`() = assertEquals(null, Edad.mostrada("0000-00-00", null, null, LocalDate.parse("2026-12-20")))
}
