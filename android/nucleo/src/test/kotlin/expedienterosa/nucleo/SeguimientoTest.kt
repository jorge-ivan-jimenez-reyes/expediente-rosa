package expedienterosa.nucleo

import kotlinx.serialization.Serializable
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.DynamicTest.dynamicTest
import org.junit.jupiter.api.TestFactory

class SeguimientoTest {
    @Serializable data class Datos(val tipo: String, val resultado: String, val clasificacion: String? = null, val conducta: String? = null)
    @Serializable data class Caso(val estudio: Datos, val plazo: String? = null, val motivo: String? = null, val incompleto: Boolean = false)
    @Serializable data class Casos(val casos: List<Caso>)

    @TestFactory fun `la misma regla que el servidor`() = contrato<Casos>("casos-seguimiento.json").casos.map {
        dynamicTest(it.estudio.toString()) {
            val aviso = Seguimiento.decidir(it.estudio.tipo, it.estudio.resultado, it.estudio.clasificacion, it.estudio.conducta)
            assertEquals(it.plazo, aviso?.plazo)
            it.motivo?.let { motivo -> assertEquals(motivo, aviso?.motivo) }
            assertEquals(it.incompleto, Seguimiento.estaIncompleto(it.estudio.clasificacion))
        }
    }
}
