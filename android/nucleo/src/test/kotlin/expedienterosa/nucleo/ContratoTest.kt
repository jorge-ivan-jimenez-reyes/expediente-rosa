package expedienterosa.nucleo

import com.networknt.schema.InputFormat
import com.networknt.schema.SchemaRegistry
import com.networknt.schema.SpecificationVersion
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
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

    /** Los ejemplos sin `protocolo` son de la app ya instalada, que todavía dice `idEira`. Lo demás se escribe igual. */
    @TestFactory fun `acepta los ejemplos y los vuelve a escribir igual`() =
        contrato<List<Ejemplo>>("ejemplos/sync-validos.json").map {
            dynamicTest(it.id) {
                assertEquals(emptyList<String>(), erroresDeContrato(it.peticion.toString()))
                val conNombreNuevo = JsonContrato.parseToJsonElement((it.leida ?: it.peticion).toString().replace("\"idEira\"", "\"idExterno\""))
                val leida = JsonContrato.decodeFromJsonElement(PeticionSync.serializer(), conNombreNuevo)
                assertEquals(conNombreNuevo, JsonContrato.encodeToJsonElement(PeticionSync.serializer(), leida))
            }
        }

    @TestFactory fun `el esquema rechaza los ejemplos inválidos`() =
        contrato<List<Ejemplo>>("ejemplos/sync-invalidos.json").map {
            dynamicTest(it.id) { assertTrue(erroresDeContrato(it.peticion.toString()).isNotEmpty()) }
        }

    @Serializable data class EjemploV1(val id: String, val evento: JsonObject, val motivo: String? = null)
    @Serializable data class ProtocoloV1(
        val textoDeEjemplo: List<String>, val validos: List<EjemploV1>, val rechazados: List<EjemploV1>,
        val respuestaSync: RespuestaSync, val decisiones: PaginaDecisiones,
    )

    private val v1 = contrato<ProtocoloV1>("ejemplos/protocolo-1.json")

    @TestFactory fun `protocolo 1, escribe los eventos como en los ejemplos`() = v1.validos.map {
        dynamicTest(it.id) {
            val leido = JsonContrato.decodeFromJsonElement(Evento.serializer(), it.evento)
            assertEquals(it.evento, JsonContrato.encodeToJsonElement(Evento.serializer(), leido))
        }
    }

    @Test fun `protocolo 1, lee el resultado de cada evento`() {
        val r = v1.respuestaSync
        assertEquals(PROTOCOLO, r.protocolo)
        assertEquals("epoca-1", r.epoca)
        assertEquals(listOf("aplicado", "repetido", "conflicto", "rechazado"), r.resultados.map { it.estado })
        assertEquals("paciente-0002", r.resultados[1].redirigidoA)
        assertEquals("conflicto-1", r.resultados[2].conflictoId)
        assertEquals("paciente-pendiente", r.resultados[3].motivo)
        assertTrue(r.resultados[3].reintentable)
    }

    @Test fun `protocolo 1, lee las decisiones`() {
        assertEquals("1766500001000-0", v1.decisiones.cursor)
        assertEquals(listOf("unir", "separar"), v1.decisiones.decisiones.map { it.tipo })
    }

    @Test fun `la huella del consentimiento es la del contrato`() {
        val esperada = v1.validos.first { it.id == "consentimiento" }.evento.getValue("consentimiento").jsonObject.getValue("huellaTexto").jsonPrimitive.content
        assertEquals(esperada, TextoConsentimiento("demo-1", "", v1.textoDeEjemplo).huella)
    }

    /** El servidor de las pruebas tiene que rechazar lo mismo que el contrato. */
    @TestFactory fun `el servidor falso cumple los ejemplos`() =
        v1.validos.map { dynamicTest(it.id) { assertEquals(null, ServidorFalso.motivoDeRechazo(it.evento)) } } +
            v1.rechazados.map { dynamicTest(it.id) { assertEquals(it.motivo, ServidorFalso.motivoDeRechazo(it.evento)) } }
}
