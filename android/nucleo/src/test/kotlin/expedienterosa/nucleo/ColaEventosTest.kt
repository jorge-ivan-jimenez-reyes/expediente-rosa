package expedienterosa.nucleo

import kotlinx.serialization.Serializable
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

private class AlmacenEnMemoria : AlmacenEventos {
    val guardados = LinkedHashMap<String, EventoGuardado>()
    override fun agregar(evento: EventoGuardado) = check(guardados.putIfAbsent(evento.llave, evento) == null) { "llave repetida" }
    override fun siguientes(maximo: Int, excepto: Set<String>) = guardados.values.filter { it.llave !in excepto }.take(maximo)
    override fun borrar(llaves: Collection<String>) { guardados.keys.removeAll(llaves.toSet()) }
}

/** Hace lo que la API: una llave se aplica una sola vez y un evento inválido tumba su lote con 400. */
private class ServidorFalso {
    val aplicados = mutableListOf<String>()
    val lotes = mutableListOf<List<String>>()
    val cuerpos = mutableListOf<String>()
    val invalidas = mutableSetOf<String>()
    /** Qué contesta en el envío número n; por omisión, lo que respondería la API. */
    var enElEnvio: (n: Int, normal: () -> Envio) -> Envio = { _, normal -> normal() }

    @Serializable data class Lote(val eventos: List<ConLlave>)
    @Serializable data class ConLlave(val llave: String)

    fun recibir(cuerpo: String): Envio {
        cuerpos += cuerpo
        val llaves = JsonContrato.decodeFromString<Lote>(cuerpo).eventos.map { it.llave }
        lotes.add(llaves)
        return enElEnvio(lotes.size) {
            if (llaves.any { it in invalidas }) {
                Envio.Rechazado
            } else {
                val nuevas = llaves.filter { it !in aplicados }
                aplicados += nuevas
                Envio.Recibido(RespuestaSync(nuevas.size, llaves.size - nuevas.size, emptyList()))
            }
        }
    }
}

class ColaEventosTest {
    private val almacen = AlmacenEnMemoria()
    private val servidor = ServidorFalso()
    private val cola = ColaEventos(almacen, "telefono-1", servidor::recibir)

    private fun visita(llave: String) =
        Evento.DeVisita(llave, Visita("visita-$llave", "paciente-0001", "2026-11-21", "Comunidad Ficticia", registradaPor = "enfermeria-1"))

    private fun encolar(vararg llaves: String) = llaves.forEach { cola.encolar(visita(it)) }

    @Test fun `manda en el orden de captura y vacía la cola`() {
        encolar("c", "a", "b")
        val r = cola.sincronizar()
        assertEquals(listOf("c", "a", "b"), servidor.aplicados)
        assertEquals(3, r.enviados)
        assertNull(r.interrupcion)
        assertEquals(emptySet<String>(), almacen.guardados.keys)
    }

    @Test fun `lo que manda cumple el contrato`() {
        encolar("a", "b")
        cola.sincronizar()
        assertEquals(emptyList<String>(), erroresDeContrato(servidor.cuerpos.single()))
    }

    @Test fun `sin señal no se pierde nada`() {
        encolar("a", "b")
        servidor.enElEnvio = { _, _ -> Envio.SinRespuesta("sin señal") }
        val r = cola.sincronizar()
        assertEquals("sin señal", r.interrupcion)
        assertEquals(0, r.enviados)
        assertEquals(setOf("a", "b"), almacen.guardados.keys)
    }

    @Test fun `si se pierde la respuesta, el reintento manda lo mismo y no duplica`() {
        encolar("a", "b")
        servidor.enElEnvio = { n, normal -> normal().let { if (n == 1) Envio.SinRespuesta("se cortó") else it } }
        cola.sincronizar()
        val r = cola.sincronizar()
        assertEquals(listOf("a", "b"), servidor.aplicados)
        assertEquals(servidor.cuerpos[0], servidor.cuerpos[1])
        assertEquals(2, r.enviados)
        assertEquals(emptySet<String>(), almacen.guardados.keys)
    }

    @Test fun `si el servidor no da cuenta de todos, no se borra ninguno`() {
        encolar("a", "b")
        servidor.enElEnvio = { _, _ -> Envio.Recibido(RespuestaSync(1, 0, emptyList())) }
        assertEquals("respuesta incompleta", cola.sincronizar().interrupcion)
        assertEquals(setOf("a", "b"), almacen.guardados.keys)
    }

    @Test fun `un evento rechazado se queda y no atora a los demás`() {
        encolar("a", "mala", "b")
        servidor.invalidas += "mala"
        val r = cola.sincronizar()
        assertEquals(listOf("a", "b"), servidor.aplicados)
        assertEquals(setOf("mala"), r.rechazados)
        assertNull(r.interrupcion)
        assertEquals(setOf("mala"), almacen.guardados.keys)

        servidor.invalidas.clear() // el servidor se actualizó: en la siguiente vuelta sí entra
        assertEquals(1, cola.sincronizar().enviados)
        assertEquals(emptySet<String>(), almacen.guardados.keys)
    }

    @Test fun `si se corta mientras va uno por uno, guarda lo que faltó`() {
        encolar("a", "mala", "b")
        servidor.invalidas += "mala"
        servidor.enElEnvio = { n, normal -> if (n == 4) Envio.SinRespuesta("sin señal") else normal() }
        val r = cola.sincronizar()
        assertEquals(1, r.enviados)
        assertEquals("sin señal", r.interrupcion)
        assertEquals(setOf("mala", "b"), almacen.guardados.keys)
    }

    @Test fun `una jornada grande va en lotes de 100`() {
        encolar(*Array(250) { "e$it" })
        assertEquals(250, cola.sincronizar().enviados)
        assertEquals(listOf(100, 100, 50), servidor.lotes.map { it.size })
    }

    @Test fun `lo guardado por una versión anterior viaja tal como se capturó`() {
        val viejo = """{ "llave": "v", "tipo": "visita", "campoQueYaNoExiste": 1.0, "visita": { "id": "\u00f1" } }"""
        almacen.agregar(EventoGuardado("v", viejo))
        cola.sincronizar()
        assertEquals("""{"dispositivo":"telefono-1","eventos":[$viejo]}""", servidor.cuerpos.single())
    }

    @Test fun `junta duplicados y conflictos de todos los lotes`() {
        encolar(*Array(101) { "e$it" })
        servidor.enElEnvio = { n, _ ->
            val respuesta = RespuestaSync(
                aplicados = if (n == 1) 100 else 1,
                repetidos = 0,
                posiblesDuplicados = listOf(PosibleDuplicado("p$n", "q", 0.9, listOf("nombre parecido"))),
                conflictos = listOf(CamposEnConflicto("p$n", listOf("edad"))),
            )
            Envio.Recibido(respuesta)
        }
        val r = cola.sincronizar()
        assertEquals(listOf("p1", "p2"), r.posiblesDuplicados.map { it.pacienteId })
        assertEquals(listOf("p1", "p2"), r.conflictos.map { it.pacienteId })
    }
}
