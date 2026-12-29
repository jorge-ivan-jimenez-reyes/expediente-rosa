package expedienterosa.nucleo

import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import java.time.Clock
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset

/** Un reloj que se mueve a mano. */
class RelojDePrueba(var ahora: Instant = Instant.parse("2026-12-23T16:00:00Z"), private val zona: ZoneId = ZoneOffset.ofHours(-6)) : Clock() {
    override fun getZone() = zona
    override fun withZone(zona: ZoneId) = RelojDePrueba(ahora, zona)
    override fun instant() = ahora
    fun dias(n: Long) { ahora = ahora.plusSeconds(n * 86_400) }
}

/** Contesta evento por evento, como el protocolo 1. */
private class Contestador {
    val cuerpos = mutableListOf<String>()
    val lotes = mutableListOf<List<String>>()
    val aplicados = mutableListOf<String>()
    var epoca = "epoca-1"
    /** Resultado de una llave; por omisión, lo que respondería la API. */
    var resultado: (llave: String) -> ResultadoEvento? = { null }
    /** Qué pasa en el envío número n; puede lanzar. */
    var enElEnvio: (n: Int, normal: () -> RespuestaSync) -> RespuestaSync = { _, normal -> normal() }

    fun recibir(cuerpo: String): RespuestaSync {
        cuerpos += cuerpo
        val llaves = JsonContrato.parseToJsonElement(cuerpo).jsonObject.getValue("eventos").jsonArray.map { it.jsonObject.getValue("llave").jsonPrimitive.content }
        lotes += llaves
        return enElEnvio(lotes.size) {
            RespuestaSync(PROTOCOLO, epoca, llaves.map { llave ->
                resultado(llave) ?: if (llave in aplicados) ResultadoEvento(llave, "repetido") else ResultadoEvento(llave, "aplicado").also { aplicados += llave }
            })
        }
    }
}

class ColaEventosTest {
    private val almacen = AlmacenEnMemoria()
    private val servidor = Contestador()
    private val reloj = RelojDePrueba()
    private val cola = ColaEventos(almacen, "telefono-1", reloj, enviar = servidor::recibir)

    private fun json(llave: String) = JsonContrato.encodeToString<Evento>(
        Evento.DeVisita(llave, Visita("visita-$llave", "paciente-0001", "2026-11-21", "Comunidad Ficticia", registradaPor = "enfermeria-1")),
    )

    private fun guardar(llave: String, json: String = json(llave), tipo: String = "visita") =
        almacen.agregar(EventoGuardado(llave, json, tipo, "paciente-0001", "visita-$llave", reloj.millis()))

    private fun encolar(vararg llaves: String) = llaves.forEach { guardar(it) }
    private fun pendientes() = almacen.eventos(EstadoEvento.PENDIENTE).map { it.llave }
    private fun rechazo(llave: String, motivo: String, reintentable: Boolean) = ResultadoEvento(llave, "rechazado", motivo = motivo, reintentable = reintentable)

    @Test fun `manda en el orden de captura y vacía la cola`() {
        encolar("c", "a", "b")
        val r = cola.sincronizar()
        assertEquals(listOf("c", "a", "b"), servidor.aplicados)
        assertEquals(3, r.aplicados)
        assertNull(r.interrupcion)
        assertEquals(emptyList<String>(), pendientes())
        assertEquals("1", JsonContrato.parseToJsonElement(servidor.cuerpos.single()).jsonObject.getValue("protocolo").toString())
    }

    @Test fun `sin señal no se pierde nada`() {
        encolar("a", "b")
        servidor.enElEnvio = { _, _ -> throw Falla(TipoFalla.SIN_SERVIDOR) }
        assertEquals(TipoFalla.SIN_SERVIDOR, cola.sincronizar().interrupcion?.tipo)
        assertEquals(listOf("a", "b"), pendientes())
    }

    @Test fun `si se pierde la respuesta, el reintento manda lo mismo y no duplica`() {
        encolar("a", "b")
        servidor.enElEnvio = { n, normal -> normal().also { if (n == 1) throw Falla(TipoFalla.SIN_SERVIDOR) } }
        cola.sincronizar()
        val r = cola.sincronizar()
        assertEquals(listOf("a", "b"), servidor.aplicados)
        assertEquals(servidor.cuerpos[0], servidor.cuerpos[1])
        assertEquals(2, r.repetidos)
        assertEquals(emptyList<String>(), pendientes())
    }

    @Test fun `solo sale lo que el servidor nombró`() {
        encolar("a", "b", "c")
        servidor.enElEnvio = { _, _ ->
            RespuestaSync(PROTOCOLO, "epoca-1", listOf(ResultadoEvento("a", "aplicado"), ResultadoEvento("c", "estado-que-no-conozco")))
        }
        assertEquals(TipoFalla.RESPUESTA_INCOMPLETA, cola.sincronizar().interrupcion?.tipo)
        assertEquals(listOf("b", "c"), pendientes())
    }

    @Test fun `un servidor sin protocolo 1 no confirma nada`() {
        encolar("a")
        servidor.enElEnvio = { _, _ -> RespuestaSync() }
        assertEquals(TipoFalla.SERVIDOR_VIEJO, cola.sincronizar().interrupcion?.tipo)
        assertEquals(listOf("a"), pendientes())
    }

    @Test fun `un evento rechazado se queda con su motivo y no atora a los demás`() {
        encolar("a", "mala", "b")
        servidor.resultado = { if (it == "mala") rechazo(it, "dato-invalido:visita.fecha", false) else null }
        val r = cola.sincronizar()
        assertEquals(listOf("a", "b"), servidor.aplicados)
        assertEquals(1, r.noMandados)
        assertNull(r.interrupcion)
        val mala = almacen.eventos(EstadoEvento.PENDIENTE).single()
        assertEquals("dato-invalido:visita.fecha", mala.motivo)
        assertEquals(false, mala.reintentable)

        servidor.resultado = { null } // el servidor se actualizó: en la siguiente vuelta sí entra
        assertEquals(1, cola.sincronizar().aplicados)
        assertEquals(emptyList<String>(), pendientes())
    }

    @Test fun `un conflicto sale de la cola y pide lo que vale en el servidor`() {
        encolar("a")
        servidor.resultado = { ResultadoEvento(it, "conflicto", conflictoId = "conflicto-1") }
        assertEquals(1, cola.sincronizar().conflictos)
        assertEquals(emptyList<String>(), pendientes())
        assertEquals("conflicto-1", almacen.eventos(EstadoEvento.CONFIRMADO).single().conflictoId)
        assertEquals(setOf("paciente-0001"), almacen.leer<Set<String>>(Ajuste.POR_PEDIR))
    }

    @Test fun `un JSON dañado se aparta, se ve y no frena a los demás`() {
        encolar("a")
        val danados = mapOf(
            "cortado" to json("cortado").dropLast(9),
            "vacio" to "",
            "palabra" to """{"llave":"palabra","tipo":"visita","visita":{"id":basura}}""",
            "inyecta" to """{"llave":"inyecta"}],"eventos":[""",
            "otra-llave" to json("a"),
        )
        danados.forEach { (llave, json) -> guardar(llave, json) }
        encolar("b")
        val r = cola.sincronizar()
        assertNull(r.interrupcion)
        assertEquals(listOf(listOf("a", "b")), servidor.lotes)
        assertEquals(5, r.noMandados)
        val apartados = almacen.eventos(EstadoEvento.APARTADO)
        assertEquals(danados.keys.toList(), apartados.map { it.llave })
        assertEquals(danados.values.toList(), apartados.map { it.json }) // tal como estaban
        assertEquals("paciente-0001", apartados.first().pacienteId)
        assertEquals(0, cola.sincronizar().aplicados)
        assertEquals(1, servidor.lotes.size)
    }

    @Test fun `cien dañados juntos no esconden a los que siguen`() {
        repeat(ColaEventos.TAMANO_LOTE) { guardar("d$it", "{") }
        encolar("sana")
        assertEquals(1, cola.sincronizar().aplicados)
    }

    @Test fun `si el servidor no puede leer el lote, van uno por uno`() {
        encolar("a", "mala", "b")
        servidor.enElEnvio = { n, normal -> if ("mala" in servidor.lotes[n - 1]) throw Falla(TipoFalla.NO_SE_ACEPTO) else normal() }
        val r = cola.sincronizar()
        assertEquals(listOf("a", "b"), servidor.aplicados)
        assertNull(r.interrupcion)
        assertEquals("no-se-acepto", almacen.eventos(EstadoEvento.PENDIENTE).single().motivo)
    }

    @Test fun `una jornada grande va en lotes de 100`() {
        encolar(*Array(250) { "e$it" })
        assertEquals(250, cola.sincronizar().aplicados)
        assertEquals(listOf(100, 100, 50), servidor.lotes.map { it.size })
    }

    @Test fun `si un envío se corta por tiempo, el siguiente intento manda la mitad y vuelve a crecer`() {
        encolar(*Array(250) { "e$it" })
        var tope = 30 // más que eso no lo contesta a tiempo
        servidor.enElEnvio = { n, normal ->
            if (servidor.lotes[n - 1].size > tope) throw Falla(TipoFalla.SIN_SERVIDOR, causa = java.net.SocketTimeoutException()) else normal()
        }
        repeat(2) { assertEquals(TipoFalla.SIN_SERVIDOR, cola.sincronizar().interrupcion?.tipo) }
        assertEquals(listOf(100, 50), servidor.lotes.map { it.size })
        // Otra vuelta, aunque la app se haya cerrado: 25 pasa, y 50 todavía no.
        val otra = ColaEventos(almacen, "telefono-1", reloj, enviar = servidor::recibir)
        otra.sincronizar()
        assertEquals(listOf(25, 50), servidor.lotes.drop(2).map { it.size })
        tope = 100
        assertNull(otra.sincronizar().interrupcion)
        assertEquals(listOf(25, 50, 100, 50), servidor.lotes.drop(4).map { it.size })
        assertEquals(250, servidor.aplicados.distinct().size)
        // Nunca menos de uno, y quedarse sin señal no lo achica.
        encolar("x")
        tope = 0
        repeat(3) { otra.sincronizar() }
        servidor.enElEnvio = { _, _ -> throw Falla(TipoFalla.SIN_SERVIDOR) }
        otra.sincronizar()
        servidor.enElEnvio = { _, normal -> normal() }
        assertEquals(1, otra.sincronizar().aplicados)
    }

    /** Más de [tope] eventos por envío no los contesta a tiempo. */
    private fun conexionQueAguanta(tope: Int) {
        servidor.enElEnvio = { n, normal ->
            if (servidor.lotes[n - 1].size > tope) throw Falla(TipoFalla.SIN_SERVIDOR, causa = java.net.SocketTimeoutException()) else normal()
        }
    }

    @Test fun `con rechazados al principio y mala conexión, lo demás sí avanza`() {
        encolar(*Array(25) { "malo$it" }, *Array(100) { "bueno$it" })
        servidor.resultado = { if (it.startsWith("malo")) rechazo(it, "dato-invalido:visita.fecha", false) else null }
        conexionQueAguanta(30)
        repeat(12) { cola.sincronizar() }
        assertEquals(List(100) { "bueno$it" }, servidor.aplicados)
        assertEquals(List(25) { "malo$it" }, pendientes())
    }

    @Test fun `lo rechazado en definitiva se intenta después de lo demás`() {
        encolar("mala", "a")
        servidor.resultado = { if (it == "mala") rechazo(it, "dato-invalido:visita.fecha", false) else null }
        cola.sincronizar()
        encolar("b", "c")
        servidor.lotes.clear()
        cola.sincronizar()
        assertEquals(listOf(listOf("b", "c"), listOf("mala")), servidor.lotes)
    }

    @Test fun `el lote no crece si con ese tamaño no salió nada de la cola`() {
        encolar(*Array(60) { "malo$it" })
        servidor.resultado = { rechazo(it, "dato-invalido:visita.fecha", false) }
        almacen.escribir(Ajuste.TAMANO_LOTE, 25)
        cola.sincronizar()
        assertEquals(listOf(25, 25, 10), servidor.lotes.map { it.size })
    }

    @Test fun `lo que depende de un alta o de una corrección rechazadas no se les adelanta`() {
        fun de(paciente: String, llave: String, tipo: String) = almacen.agregar(EventoGuardado(llave, json(llave), tipo, paciente, creado = reloj.millis()))
        de("p1", "alta-1", "alta"); de("p1", "visita-1", "visita")
        de("p2", "correccion-2a", "actualizacion")
        val malas = setOf("alta-1", "correccion-2a")
        servidor.resultado = { if (it in malas) rechazo(it, "dato-invalido:x", false) else if (it == "visita-1") rechazo(it, "paciente-pendiente", true) else null }
        cola.sincronizar()
        de("p2", "correccion-2b", "actualizacion"); de("p2", "visita-2", "visita")
        servidor.resultado = { null } // el servidor se actualizó y ya las acepta
        servidor.aplicados.clear()
        cola.sincronizar()
        assertEquals(listOf("visita-2", "alta-1", "visita-1", "correccion-2a", "correccion-2b"), servidor.aplicados)
        assertEquals(emptyList<String>(), pendientes())
    }

    @Test fun `las firmas largas se reparten para no pasar de 2 MB, y no se salta ninguna`() {
        val firma = List(5) { t -> List(1000) { listOf(0.1234, (it % 1000) / 1000.0 + t * 0.0001) } }
        val llaves = (1..60).map { "c$it" }
        for (llave in llaves) {
            val c = Consentimiento(llave, "paciente-0001", "v", "h", "2026-12-23", "yo", Firma("dedo", firma))
            guardar(llave, JsonContrato.encodeToString<Evento>(Evento.DeConsentimiento(llave, c)), "consentimiento")
        }
        assertEquals(60, cola.sincronizar().aplicados)
        assertEquals(llaves, servidor.lotes.flatten())
        assertEquals(true, servidor.cuerpos.all { it.toByteArray().size < 1_100_000 })
    }

    @Test fun `lo guardado por una versión anterior viaja tal como se capturó`() {
        val viejo = """{ "llave": "v", "tipo": "visita", "campoQueYaNoExiste": 1.0, "visita": { "id": "\u00f1" } }"""
        guardar("v", viejo)
        cola.sincronizar()
        assertEquals("""{"protocolo":1,"dispositivo":"telefono-1","eventos":[$viejo]}""", servidor.cuerpos.single())
    }

    @Test fun `lo confirmado se guarda 7 días`() {
        encolar("a")
        cola.sincronizar()
        reloj.dias(6)
        cola.sincronizar()
        assertEquals(1, almacen.eventos(EstadoEvento.CONFIRMADO).size)
        reloj.dias(2)
        cola.sincronizar()
        assertEquals(0, almacen.eventos(EstadoEvento.CONFIRMADO).size)
    }

    @Test fun `si cambia la época, lo confirmado se vuelve a mandar en su orden`() {
        almacen.ponerAjuste(Ajuste.CURSOR, "7-0")
        almacen.escribir(Ajuste.PREPARADA + "x", Preparacion("X", 3, 0, etag = "\"e\""))
        encolar("a", "b")
        cola.sincronizar()
        servidor.epoca = "epoca-2" // restauraron un respaldo sin «a» ni «b»
        servidor.aplicados.clear()
        encolar("c")
        val r = cola.sincronizar()
        assertEquals(true, r.cambioEpoca)
        assertEquals(listOf("c"), servidor.lotes[1])
        assertEquals(listOf("a", "b"), servidor.lotes[2])
        assertEquals(emptyList<String>(), pendientes())
        assertNull(almacen.ajuste(Ajuste.CURSOR))
        assertNull(almacen.leer<Preparacion>(Ajuste.PREPARADA + "x")!!.etag)
    }

    @Test fun `si la base cambia mientras van uno por uno, se empieza otra vez por la primera`() {
        encolar("a")
        cola.sincronizar()
        encolar("b", "c")
        servidor.enElEnvio = { n, normal ->
            if (n == 2) throw Falla(TipoFalla.NO_SE_ACEPTO)
            if (n == 3) { servidor.epoca = "epoca-2"; servidor.aplicados.clear() }
            normal()
        }
        assertNull(cola.sincronizar().interrupcion)
        assertEquals(listOf("b", "a", "c"), servidor.aplicados)
    }

    @Test fun `lo que dependía de un alta perdida entra en la misma vuelta`() {
        encolar("alta")
        cola.sincronizar()
        servidor.epoca = "epoca-2"
        servidor.aplicados.clear()
        servidor.resultado = { if (it == "estudio" && "alta" !in servidor.aplicados) rechazo(it, "paciente-pendiente", true) else null }
        encolar("estudio")
        val r = cola.sincronizar()
        assertEquals(listOf("alta", "estudio"), servidor.aplicados)
        assertEquals(0, r.noMandados)
        assertEquals(emptyList<String>(), pendientes())
    }

    @Test fun `una época distinta en cada respuesta no lo deja mandando para siempre`() {
        encolar("a")
        cola.sincronizar()
        encolar("b")
        var n = 0
        servidor.enElEnvio = { _, normal -> servidor.epoca = "e${n++}"; normal() }
        assertEquals(TipoFalla.SERVIDOR_CON_PROBLEMAS, cola.sincronizar().interrupcion?.tipo)
    }
}
