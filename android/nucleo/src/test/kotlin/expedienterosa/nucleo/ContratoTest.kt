package expedienterosa.nucleo

import com.networknt.schema.InputFormat
import com.networknt.schema.SchemaRegistry
import com.networknt.schema.SpecificationVersion
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.DynamicTest.dynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory

private val esquema = SchemaRegistry.withDefaultDialect(SpecificationVersion.DRAFT_2020_12).getSchema(texto("sync.schema.json"))

/** Errores de una petición según `contrato/sync.schema.json`. */
fun erroresDeContrato(peticion: String): List<String> = esquema.validate(peticion, InputFormat.JSON).map { it.toString() }

/** Los tipos de Kotlin contra los mismos ejemplos que comprueba la API. */
class ContratoTest {
    @Serializable data class Ejemplo(val id: String, val peticion: JsonObject, val leida: JsonObject? = null)
    @Serializable data class EjemploRespuesta(val respuesta: JsonElement)

    @TestFactory fun `acepta los ejemplos y los vuelve a escribir igual`() =
        contrato<List<Ejemplo>>("ejemplos/sync-validos.json").map {
            dynamicTest(it.id) {
                assertEquals(emptyList<String>(), erroresDeContrato(it.peticion.toString()))
                val leida = JsonContrato.decodeFromJsonElement(PeticionSync.serializer(), it.peticion)
                assertEquals(it.leida ?: it.peticion, JsonContrato.encodeToJsonElement(PeticionSync.serializer(), leida))
            }
        }

    @TestFactory fun `el esquema rechaza los ejemplos inválidos`() =
        contrato<List<Ejemplo>>("ejemplos/sync-invalidos.json").map {
            dynamicTest(it.id) { assertTrue(erroresDeContrato(it.peticion.toString()).isNotEmpty()) }
        }

    @Test fun `lee la respuesta del servidor`() {
        val respuesta = contrato<EjemploRespuesta>("ejemplos/sync-respuesta.json").respuesta
        val leida = JsonContrato.decodeFromJsonElement(RespuestaSync.serializer(), respuesta)
        assertEquals(4, leida.aplicados)
        assertEquals(1, leida.repetidos)
        assertEquals("respuesta-0001", leida.posiblesDuplicados.single().con)
        assertEquals(1.0, leida.posiblesDuplicados.single().puntaje)
        assertEquals(listOf(CamposEnConflicto("respuesta-0001", listOf("edad"))), leida.conflictos)
    }
}
