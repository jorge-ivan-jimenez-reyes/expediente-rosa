package expedienterosa.nucleo

import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.DynamicTest.dynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory

class ClienteApiTest {
    private val servidor = ServidorFalso()
    private val secretos = SecretosEnMemoria(ClienteApi.TOKEN to "secreto")
    private val api = ClienteApi(servidor.url, secretos, permitirHttp = true, esperaMs = 5_000)

    @AfterEach fun cerrar() = servidor.close()

    private fun falla(bloque: () -> Unit) = assertThrows(Falla::class.java, bloque)

    @Test fun `sin https no arranca, salvo en desarrollo`() {
        assertThrows(IllegalArgumentException::class.java) { ClienteApi("http://servidor/api", secretos) }
        ClienteApi("https://servidor/api", secretos)
    }

    @TestFactory fun `cada código dice qué pasó`() = mapOf(
        401 to TipoFalla.SESION_VENCIDA, 403 to TipoFalla.SIN_PERMISO, 404 to TipoFalla.NO_EXISTE, 409 to TipoFalla.CHOCA,
        426 to TipoFalla.APP_VIEJA, 429 to TipoFalla.ESPERAR, 500 to TipoFalla.SERVIDOR_CON_PROBLEMAS, 302 to TipoFalla.NO_ES_ROSA,
        400 to TipoFalla.NO_SE_ACEPTO, 413 to TipoFalla.NO_SE_ACEPTO,
    ).map { (codigo, tipo) ->
        dynamicTest("$codigo") {
            servidor.enVezDe = { codigo to """{"error":"detalle"}""" }
            assertEquals(tipo, falla { api.sincronizar("{}") }.tipo)
        }
    }

    @Test fun `la página de entrada de un wifi no pasa por respuesta`() {
        servidor.enVezDe = { 200 to "<html>Acepta los términos</html>" }
        assertEquals(TipoFalla.NO_ES_ROSA, falla { api.sincronizar("{}") }.tipo)
        assertEquals(TipoFalla.NO_ES_ROSA, falla { api.pacientes("C", null) }.tipo)
    }

    @Test fun `el error no lleva datos de la paciente`() {
        servidor.enVezDe = { 200 to """{"id":"p","nombre":"Nombre Secreto"}""" }
        val f = falla { api.paciente("p") }
        assertFalse(f.stackTraceToString().contains("Secreto"))
    }

    @Test fun `el servidor apagado es sin servidor`() {
        servidor.close()
        assertEquals(TipoFalla.SIN_SERVIDOR, falla { api.sincronizar("{}") }.tipo)
    }

    @Test fun `entrar guarda la cookie del aparato y no la de sesión`() {
        assertEquals("El usuario o la contraseña no coinciden.", falla { api.entrar("enfermeria-1", "mala") }.mensaje)
        assertEquals("enfermeria", api.entrar("enfermeria-1", "x").cuenta.rol)
        assertEquals("dispositivo-abc=aparato-1", secretos.leer(ClienteApi.APARATO))
    }

    @Test fun `los duplicados se piden por páginas`() {
        secretos.guardar(ClienteApi.TOKEN, api.entrar("coordinacion-1", "x").token)
        repeat(60) { servidor.pares += ParDuplicado("duplicado:$it", 0.9, "nombre parecido") }
        val primera = api.duplicados(null)
        assertEquals(50 to 60, primera.pares.size to primera.total)
        assertEquals(10 to null, api.duplicados(primera.siguiente).let { it.pares.size to it.siguiente })
    }

    @Test fun `la decisión que llega tarde trae el motivo`() {
        servidor.enVezDe = { 409 to """{"error":"Alguien ya marcó estas dos fichas como distintas."}""" }
        val f = falla { api.resolver(remota("a"), remota("b"), unir = true) }
        assertEquals(TipoFalla.CHOCA to "Alguien ya marcó estas dos fichas como distintas.", f.tipo to f.mensaje)
    }

    @Test fun `unir viaja con las versiones que se vieron y no vale si una cambió`() {
        secretos.guardar(ClienteApi.TOKEN, api.entrar("coordinacion-1", "x").token)
        for (id in listOf("a", "b")) servidor.aplicar(JsonContrato.decodeFromString("""{"llave":"k-$id","tipo":"alta","paciente":{"id":"$id","folio":"ER-$id","nombre":"Rosa","apellidoPaterno":"Ficticia","edad":52,"edadEn":"2026-12-01","comunidad":"C","consentimiento":"2026-12-01T10:00:00Z","creadaPor":"x","creada":"2026-12-01T10:00:00Z"}}"""))
        val (a, b) = api.paciente("a") to api.paciente("b")
        servidor.aplicar(JsonContrato.decodeFromString("""{"llave":"k-2","tipo":"actualizacion","actualizacion":{"pacienteId":"b","campos":{"apellidoPaterno":"Distinta"},"versionBase":1,"autor":"otra"}}"""))
        assertEquals(TipoFalla.CHOCA, falla { api.resolver(a, b, unir = true) }.tipo)
        assertEquals(0, servidor.decisiones.size)
        api.resolver(a, api.paciente("b"), unir = false)
        assertEquals("separar", servidor.decisiones.single().tipo)
    }

    private fun remota(id: String) = PacienteRemota(id, nombre = "Rosa", apellidoPaterno = "Ficticia", comunidad = "C")
}
