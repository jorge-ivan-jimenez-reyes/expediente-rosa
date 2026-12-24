package expedienterosa.nucleo

import kotlinx.serialization.Serializable
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.DynamicTest.dynamicTest
import org.junit.jupiter.api.TestFactory

class VolverARegistrarTest {
    @Serializable data class Datos(
        val nombre: String, val apellidoPaterno: String, val apellidoMaterno: String? = null, val nacimiento: String? = null,
        val edad: Int? = null, val edadEn: String? = null, val idExterno: String? = null, val entidadNacimiento: String? = null,
    ) {
        fun paciente() = Paciente(
            id = "p", folio = "F", nombre = nombre, apellidoPaterno = apellidoPaterno, apellidoMaterno = apellidoMaterno, nacimiento = nacimiento,
            edad = edad, edadEn = edadEn, comunidad = "C", idExterno = idExterno, entidadNacimiento = entidadNacimiento,
            consentimiento = "", creadaPor = "", creada = "",
        )
    }
    @Serializable data class Caso(val que: String, val guardada: Datos, val escrita: Datos, val puede: Boolean)
    @Serializable data class Casos(val nota: String, val casos: List<Caso>)

    @TestFactory fun `casos del contrato`() = contrato<Casos>("casos-volver-a-registrar.json").casos.map {
        dynamicTest(it.que) { assertEquals(it.puede, puedeSerElla(it.guardada.paciente(), it.escrita.paciente())) }
    }
}
