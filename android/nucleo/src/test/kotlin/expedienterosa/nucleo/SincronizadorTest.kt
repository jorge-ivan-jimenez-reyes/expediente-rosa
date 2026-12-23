package expedienterosa.nucleo

import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** Un teléfono completo contra un servidor HTTP con las reglas del contrato. */
class SincronizadorTest {
    private val servidor = ServidorFalso()
    private val reloj = RelojDePrueba()

    private inner class Telefono(rol: String) {
        val almacen = AlmacenEnMemoria()
        val secretos = SecretosEnMemoria()
        val api = ClienteApi(servidor.url, secretos, permitirHttp = true, esperaMs = 5_000)
        val sync = Sincronizador(almacen, api, secretos, reloj, "telefono-$rol")
        val captura = Captura(almacen, reloj) { rol }

        init { entrar(rol) }

        fun entrar(rol: String) = secretos.guardar(ClienteApi.TOKEN, api.entrar("$rol-1", "x").token)
        fun alta(nombre: String = "Rosa", comunidad: String = "Comunidad Ficticia") =
            captura.alta(NuevaPaciente(nombre, "Ficticia", edad = "52", comunidad = comunidad), ServidorFalso.ORGANIZACION, FIRMA)
        fun pendientes() = almacen.eventos(EstadoEvento.PENDIENTE).size
        fun vivas() = Uniones.vivas(almacen.fichas())
    }

    private val enfermera = Telefono("enfermeria")

    @AfterEach fun cerrar() = servidor.close()

    @Test fun `lo capturado sin señal llega una sola vez aunque se pierda la respuesta`() {
        val f = enfermera.alta()
        enfermera.captura.visita(f.id)
        servidor.perderRespuesta = { it.ruta == "/sync" }
        assertEquals(TipoFalla.SIN_SERVIDOR, enfermera.sync.ponerAlDia().falla?.tipo)
        assertEquals(3, enfermera.pendientes())
        servidor.perderRespuesta = { false }
        val r = enfermera.sync.ponerAlDia()
        assertNull(r.falla)
        assertEquals(3, r.cola.repetidos)
        assertEquals(1, servidor.pacientes.size)
        assertEquals(2, servidor.registros.size)
        assertEquals(0, enfermera.pendientes())
    }

    @Test fun `baja la comunidad y la segunda vez no la repite`() {
        Telefono("medico").apply { captura.estudio(alta().id, NuevoEstudio(TipoEstudio.MASTOGRAFIA, ResultadoEstudio.ANORMAL, "BI-RADS 4")); sync.ponerAlDia() }
        assertEquals(1, enfermera.sync.prepararComunidad("  comunidad FICTICIA "))
        val estudio = enfermera.almacen.estudios.values.single()
        assertNull(estudio.resultado) // a enfermería no le llega, y no se inventa «pendiente»
        assertEquals("interpretado", estudio.etapa)
        servidor.pedidos.clear()
        assertNull(enfermera.sync.ponerAlDia().falla)
        assertEquals(1, enfermera.sync.prepararComunidad("Comunidad Ficticia"))
        assertEquals(1, enfermera.almacen.fichas().size)
    }

    @Test fun `un resultado que ya no corresponde a la cuenta se quita del teléfono`() {
        val medico = Telefono("medico")
        medico.captura.estudio(medico.alta().id, NuevoEstudio(TipoEstudio.MASTOGRAFIA, ResultadoEstudio.ANORMAL, "BI-RADS 4"))
        medico.sync.ponerAlDia()
        assertEquals("anormal", medico.almacen.estudios.values.single().resultado)
        medico.entrar("enfermeria")
        medico.sync.prepararComunidad("Comunidad Ficticia")
        assertNull(medico.almacen.estudios.values.single().let { it.resultado ?: it.clasificacion })
    }

    @Test fun `una corrección que chocó no se queda pegada en el teléfono`() {
        val f = enfermera.alta()
        enfermera.sync.ponerAlDia()
        enfermera.sync.prepararComunidad("Comunidad Ficticia")
        servidor.aplicar(JsonContrato.decodeFromString("""{"tipo":"actualizacion","llave":"otra","actualizacion":{"pacienteId":"${f.id}","campos":{"nombre":"Rosaura"},"versionBase":1,"autor":"otra"}}"""))
        enfermera.captura.corregir(f.id, CamposEditables(nombre = "Rosita"))
        val r = enfermera.sync.ponerAlDia()
        assertEquals(1, r.cola.conflictos)
        assertEquals("Rosaura" to 2, enfermera.almacen.ficha(f.id)!!.let { it.paciente.nombre to it.version })
        // La siguiente corrección ya parte de lo que hay en el servidor.
        enfermera.captura.corregir(f.id, CamposEditables(nombre = "Rosita"))
        assertEquals(1, enfermera.sync.ponerAlDia().cola.aplicados)
        assertEquals("Rosita", servidor.pacientes[f.id]!!["nombre"]!!.jsonPrimitive.content)
        assertEquals(3, enfermera.almacen.ficha(f.id)!!.version)
    }

    @Test fun `bajar no pisa una corrección que falta mandar`() {
        val f = enfermera.alta()
        enfermera.sync.ponerAlDia()
        enfermera.captura.corregir(f.id, CamposEditables(nombre = "Rosita"))
        enfermera.sync.prepararComunidad("Comunidad Ficticia")
        assertEquals("Rosita", enfermera.almacen.ficha(f.id)!!.paciente.nombre)
        // Se saltó una ficha: la comunidad no se da por bajada y se vuelve a pedir entera.
        assertNull(enfermera.almacen.leer<Preparacion>(Ajuste.PREPARADA + "comunidad ficticia")!!.etag)
        enfermera.sync.ponerAlDia()
        assertNotNull(enfermera.almacen.leer<Preparacion>(Ajuste.PREPARADA + "comunidad ficticia")!!.etag)
    }

    @Test fun `una unión se ve en el teléfono y lo que sigue en la cola llega a la ficha viva`() {
        val b = enfermera.alta("Ma. Rosa")
        enfermera.sync.ponerAlDia()
        val a = Telefono("medico").run { alta("María Rosa").also { sync.ponerAlDia() } }
        servidor.decidir("unir", a.id, b.id)
        enfermera.captura.visita(b.id)
        assertNull(enfermera.sync.ponerAlDia().falla)
        assertEquals(a.id, enfermera.vivas()[b.id]) // no la tenía: la pidió
        assertEquals(a.id, servidor.registros.values.first { "registradaPor" in it }["pacienteId"]!!.jsonPrimitive.content)
        val cursor = enfermera.almacen.ajuste(Ajuste.CURSOR)
        enfermera.sync.ponerAlDia()
        assertEquals(cursor, enfermera.almacen.ajuste(Ajuste.CURSOR))
        assertEquals(2, enfermera.almacen.fichas().size)
    }

    @Test fun `las decisiones vienen por páginas y el cursor queda con ellas`() {
        val b = enfermera.alta()
        enfermera.sync.ponerAlDia()
        repeat(1100) { servidor.decidir("separar", "x$it", "y$it") }
        val a = Telefono("medico").run { alta().also { sync.ponerAlDia() } }
        servidor.decidir("unir", a.id, b.id)
        servidor.pedidos.clear()
        enfermera.sync.ponerAlDia()
        assertEquals(3, servidor.pedidos.count { it.ruta.startsWith("/decisiones") })
        assertEquals("1101-0", enfermera.almacen.ajuste(Ajuste.CURSOR))
        assertEquals(a.id, enfermera.almacen.ficha(b.id)!!.fusionadaEn)
    }

    @Test fun `un cursor que el servidor ya no reconoce se olvida y se empieza de cero`() {
        val (a, b) = enfermera.alta("Ana") to enfermera.alta("Beatriz")
        enfermera.sync.ponerAlDia()
        servidor.decisiones += Decision("7-0", "unir", a.id, b.id)
        enfermera.almacen.ponerAjuste(Ajuste.CURSOR, "99-0")
        assertNull(enfermera.sync.ponerAlDia().falla)
        assertEquals("7-0", enfermera.almacen.ajuste(Ajuste.CURSOR))
        assertEquals(a.id, enfermera.almacen.ficha(b.id)?.fusionadaEn)
    }

    @Test fun `si el servidor rechaza hasta el principio de la lista, avisa y no da vueltas`() {
        servidor.enVezDe = { if (it.ruta.startsWith("/decisiones")) 400 to """{"error":"x","reiniciar":true}""" else null }
        enfermera.almacen.ponerAjuste(Ajuste.CURSOR, "99-0")
        assertEquals(TipoFalla.NO_SE_ACEPTO, enfermera.sync.ponerAlDia().falla?.tipo)
        assertEquals(2, servidor.pedidos.count { it.ruta.startsWith("/decisiones") })
    }

    @Test fun `una decisión desconocida no se salta, pide actualizar y no detiene lo demás`() {
        val (a, b) = enfermera.alta("Ana") to enfermera.alta("Beatriz")
        val (c, d) = enfermera.alta("Carmen") to enfermera.alta("Dora")
        enfermera.almacen.ponerAjuste(Ajuste.COMUNIDAD, "Comunidad Ficticia")
        enfermera.sync.ponerAlDia()
        servidor.decidir("unir", a.id, b.id)
        servidor.decisiones += Decision("2-0", "deshacer", a.id, b.id)
        servidor.decisiones += Decision("3-0", "unir", c.id, d.id)
        enfermera.captura.visita(a.id)
        servidor.pedidos.clear()
        val r = enfermera.sync.ponerAlDia()
        assertEquals(TipoFalla.APP_VIEJA, r.falla?.tipo)
        assertEquals(1, r.cola.aplicados) // lo capturado sí llegó, y se dice
        assertEquals("1-0", enfermera.almacen.ajuste(Ajuste.CURSOR))
        assertEquals(a.id, enfermera.almacen.ficha(b.id)?.fusionadaEn)
        assertNull(enfermera.almacen.ficha(d.id)?.fusionadaEn) // lo que sigue espera su turno
        assertTrue(servidor.pedidos.any { it.ruta.startsWith("/pacientes?") })
        assertEquals(TipoFalla.APP_VIEJA, enfermera.sync.ponerAlDia().falla?.tipo)
    }

    @Test fun `si la señal se va después de mandar, se dice cuántos llegaron`() {
        enfermera.alta()
        servidor.enVezDe = { if (it.ruta.startsWith("/decisiones")) 503 to "" else null }
        val r = enfermera.sync.ponerAlDia()
        assertEquals(TipoFalla.SERVIDOR_CON_PROBLEMAS, r.falla?.tipo)
        assertEquals(2, r.cola.aplicados)
    }

    @Test fun `al restaurar un respaldo viejo se recupera lo que no tenía`() {
        enfermera.alta("Antes")
        enfermera.sync.ponerAlDia()
        val restaurar = servidor.respaldo()
        val despues = enfermera.alta("Después")
        enfermera.captura.visita(despues.id)
        enfermera.sync.ponerAlDia()
        val a = Telefono("medico").run { alta().also { sync.ponerAlDia() } }
        servidor.decidir("unir", a.id, despues.id)
        enfermera.sync.ponerAlDia()
        restaurar()
        assertEquals(1, servidor.pacientes.size)
        // Sin nada en la cola: se entera por las decisiones.
        val r = enfermera.sync.ponerAlDia()
        assertNull(r.falla)
        assertTrue(r.cola.cambioEpoca)
        assertEquals(2, servidor.pacientes.size)
        assertEquals(3, servidor.registros.size)
        assertEquals(0, enfermera.pendientes())
        assertNull(enfermera.almacen.ficha(despues.id)!!.fusionadaEn) // esa unión ya no existe en el servidor
        assertNotNull(enfermera.almacen.ficha(a.id)) // no se borra aunque el servidor ya no la conozca
    }

    @Test fun `al salir se queda solo lo que falta mandar`() {
        val mandada = enfermera.alta("Mandada")
        enfermera.sync.ponerAlDia()
        enfermera.sync.prepararComunidad("Comunidad Ficticia")
        val sinMandar = enfermera.alta("Sin mandar")
        enfermera.captura.visita(sinMandar.id)
        enfermera.sync.borrarLoQueYaEstaEnElServidor()
        assertNull(enfermera.almacen.ficha(mandada.id))
        assertEquals(listOf(sinMandar.id), enfermera.almacen.fichas().map { it.id })
        assertEquals(3, enfermera.pendientes())
        assertEquals(0, enfermera.almacen.eventos(EstadoEvento.CONFIRMADO).size)
        assertEquals(1, enfermera.almacen.visitas.size)
        // El texto de consentimiento no es de nadie en particular: se queda para la siguiente cuenta.
        assertNotNull(enfermera.almacen.leer<Organizacion>(Ajuste.ORGANIZACION))
        // Entra otra persona y se manda.
        enfermera.entrar("medico")
        assertEquals(3, enfermera.sync.ponerAlDia().cola.aplicados)
    }

    @Test fun `si alguien sale mientras baja, no se guarda nada`() {
        Telefono("medico").apply { alta(); sync.ponerAlDia() }
        servidor.enVezDe = { if (it.ruta.startsWith("/pacientes")) enfermera.secretos.guardar(ClienteApi.TOKEN, null); null }
        assertThrows(Falla::class.java) { enfermera.sync.prepararComunidad("Comunidad Ficticia") }
        assertEquals(0, enfermera.almacen.fichas().size)
    }

    @Test fun `la sesión vencida avisa y no pierde nada`() {
        enfermera.alta()
        servidor.sesiones.clear()
        val r = enfermera.sync.ponerAlDia()
        assertEquals(TipoFalla.SESION_VENCIDA, r.falla?.tipo)
        assertEquals(2, enfermera.pendientes())
    }

    @Test fun `una ficha que no se entiende no deja sin las demás`() {
        Telefono("medico").apply { alta(); sync.ponerAlDia() }
        servidor.enVezDe = {
            if (it.ruta.startsWith("/pacientes?")) 200 to """[{"id":7},{"id":"p-1","nombre":"Rosa","apellidoPaterno":"Ficticia","comunidad":"C","estudios":[{"id":"e","pacienteId":"p-1","tipo":"tipo-nuevo","fecha":"2026-01-01"}]}]""" else null
        }
        enfermera.sync.prepararComunidad("C")
        assertEquals(listOf("p-1"), enfermera.almacen.fichas().map { it.id })
        assertNull(enfermera.almacen.leer<Preparacion>(Ajuste.PREPARADA + "c")!!.etag)
    }

    @Test fun `la organización y su logo quedan guardados`() {
        val png = byteArrayOf(1, 2, 3)
        val conLogo = ServidorFalso.ORGANIZACION.copy(logo = "data:image/png;base64," + java.util.Base64.getEncoder().encodeToString(png))
        servidor.organizacion = JsonContrato.encodeToJsonElement(Organizacion.serializer(), conLogo)
        assertNull(enfermera.sync.ponerAlDia().falla)
        assertEquals(conLogo, enfermera.almacen.leer<Organizacion>(Ajuste.ORGANIZACION))
        assertArrayEquals(png, java.util.Base64.getDecoder().decode(enfermera.almacen.ajuste(Ajuste.LOGO)))
        assertNull(enfermera.api.logo("https://otro.sitio/logo.png"))
        assertNull(enfermera.api.logo("//otro.sitio/logo.png"))
    }

    private companion object {
        val FIRMA = Firma.de("dedo", listOf(listOf(0.1f to 0.2f, 0.5f to 0.6f)))
    }
}
