package expedienterosa.nucleo

import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNotEquals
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
        private var cuenta = Cuenta("", "", "")
        val captura = Captura(almacen, reloj) { cuenta }

        init { entrar(rol) }

        fun entrar(rol: String, cual: String = "1") {
            val entrada = api.entrar("$rol-$cual", "x")
            cuenta = entrada.cuenta.copy(nombre = "$rol $cual")
            sync.alEntrar(cuenta)
            secretos.guardar(ClienteApi.TOKEN, entrada.token)
        }
        fun alta(nombre: String = "Rosa", comunidad: String = "Comunidad Ficticia") =
            captura.alta(NuevaPaciente(nombre, "Ficticia", edad = "52", comunidad = comunidad), ServidorFalso.ORGANIZACION, FIRMA)
        fun corregir(id: String, campos: CamposEditables) = captura.corregir(almacen.ficha(id)!!, campos)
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
        enfermera.corregir(f.id, CamposEditables(nombre = "Rosita"))
        val r = enfermera.sync.ponerAlDia()
        assertEquals(1, r.cola.conflictos)
        assertEquals("Rosaura" to 2, enfermera.almacen.ficha(f.id)!!.let { it.paciente.nombre to it.version })
        // La siguiente corrección ya parte de lo que hay en el servidor.
        enfermera.corregir(f.id, CamposEditables(nombre = "Rosita"))
        assertEquals(1, enfermera.sync.ponerAlDia().cola.aplicados)
        assertEquals("Rosita", servidor.pacientes[f.id]!!["nombre"]!!.jsonPrimitive.content)
        assertEquals(3, enfermera.almacen.ficha(f.id)!!.version)
    }

    @Test fun `bajar no pisa una corrección que falta mandar`() {
        val f = enfermera.alta()
        enfermera.sync.ponerAlDia()
        enfermera.corregir(f.id, CamposEditables(nombre = "Rosita"))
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

    @Test fun `la primera descarga ya sabe de qué base es`() {
        val otro = Telefono("medico")
        val f = otro.alta()
        otro.sync.ponerAlDia()
        val restaurar = servidor.respaldo()
        val vieja = otro.captura.visita(f.id).id
        otro.sync.ponerAlDia()
        servidor.enVezDe = { if (it.ruta.startsWith("/decisiones")) 503 to "{}" else null } // solo alcanzó la señal para la lista
        enfermera.sync.prepararComunidad("Comunidad Ficticia")
        servidor.enVezDe = { null }
        restaurar()
        enfermera.sync.ponerAlDia()
        assertNotEquals(vieja, enfermera.captura.visita(f.id).id)
    }

    @Test fun `preparar la comunidad ya nota que la base es otra`() {
        val otro = Telefono("medico")
        val f = otro.alta()
        otro.sync.ponerAlDia()
        val restaurar = servidor.respaldo()
        val vieja = otro.captura.visita(f.id).id
        otro.sync.ponerAlDia()
        enfermera.sync.prepararComunidad("Comunidad Ficticia")
        enfermera.sync.ponerAlDia()
        restaurar()
        enfermera.sync.prepararComunidad("Comunidad Ficticia")
        assertNotEquals(vieja, enfermera.captura.visita(f.id).id)
    }

    @Test fun `una visita con fecha sin hora no impide guardar el estudio`() {
        val f = enfermera.alta()
        val conHora = enfermera.captura.visita(f.id)
        enfermera.almacen.guardar(conHora.copy(id = "00000000-0000-4000-8000-000000000001", fecha = "2026-12-23"))
        assertEquals(conHora.id, enfermera.captura.visita(f.id).id)
    }

    @Test fun `con dos visitas el mismo día, el estudio va con la más reciente`() {
        val f = enfermera.alta()
        val temprano = enfermera.captura.visita(f.id)
        val tarde = temprano.copy(id = "00000000-0000-4000-8000-000000000001", fecha = "2026-12-23T20:00:00.000Z", comunidad = "Sur")
        enfermera.almacen.guardar(tarde)
        assertEquals(tarde.id, enfermera.captura.visita(f.id).id)
    }

    /** Una corrección confirmada que el respaldo no tenía y otra, encima de esa, que sigue en la cola. */
    private fun restaurarConUnaCorreccionEncima(): String {
        val f = enfermera.alta()
        enfermera.sync.ponerAlDia()
        val restaurar = servidor.respaldo()
        enfermera.corregir(f.id, CamposEditables(apellidoPaterno = "Corregida"))
        enfermera.sync.ponerAlDia()
        enfermera.corregir(f.id, CamposEditables(municipio = "Municipio Ficticio"))
        restaurar()
        return f.id
    }

    @Test fun `al restaurar con algo en la cola, primero va lo que el respaldo no tenía`() {
        val id = restaurarConUnaCorreccionEncima()
        val r = enfermera.sync.ponerAlDia()
        assertNull(r.falla)
        assertTrue(r.cola.cambioEpoca)
        assertEquals(0, r.cola.conflictos)
        assertEquals("Corregida" to "Municipio Ficticio", enServidor(id, "apellidoPaterno") to enServidor(id, "municipio"))
        assertEquals(3, enfermera.almacen.ficha(id)!!.version)
        assertEquals(0, enfermera.pendientes())
    }

    @Test fun `un servidor que ignora la época no deja nada sin mandar`() {
        servidor.revisaEpoca = false
        val id = restaurarConUnaCorreccionEncima()
        val r = enfermera.sync.ponerAlDia()
        assertNull(r.falla)
        assertEquals(1, r.cola.conflictos) // la segunda la decide coordinación: por eso existe el 409
        assertEquals("Corregida", enServidor(id, "apellidoPaterno"))
        assertEquals(0, enfermera.pendientes())
    }

    @Test fun `un 409 sin época es un error como cualquiera, y uno que no acaba tiene tope`() {
        enfermera.alta()
        enfermera.sync.ponerAlDia()
        enfermera.alta("Otra")
        var n = 0
        fun contesta(cuerpo: () -> String) { n = 0; servidor.enVezDe = { if (it.ruta == "/sync") 409 to cuerpo() else null } }
        contesta { """{"error":"x"}""".also { n++ } }
        assertEquals(TipoFalla.CHOCA, enfermera.sync.ponerAlDia().falla?.tipo)
        assertEquals(1 to 2, n to enfermera.pendientes())
        contesta { """{"error":"x","epoca":"nueva-${n++}"}""" }
        assertEquals(TipoFalla.SERVIDOR_CON_PROBLEMAS, enfermera.sync.ponerAlDia().falla?.tipo)
        assertEquals(4, n)
        contesta { """{"error":"x","epoca":"la-misma"}""".also { n++ } }
        assertEquals(TipoFalla.SERVIDOR_CON_PROBLEMAS, enfermera.sync.ponerAlDia().falla?.tipo)
        assertEquals(4, n)
        servidor.enVezDe = { null }
        assertNull(enfermera.sync.ponerAlDia().falla)
        assertEquals(0 to 2, enfermera.pendientes() to servidor.pacientes.size)
    }

    @Test fun `lo que el 409 no dejó pasar todavía se puede corregir`() {
        val f = enfermera.alta()
        enfermera.sync.ponerAlDia()
        enfermera.corregir(f.id, CamposEditables(nombre = "Rosita"))
        var n = 0
        servidor.enVezDe = { if (it.ruta == "/sync") 409 to """{"error":"x","epoca":"nueva-${n++}"}""" else null }
        enfermera.sync.ponerAlDia()
        assertEquals(false, enfermera.almacen.eventos(EstadoEvento.PENDIENTE).single { it.tipo == "actualizacion" }.enviado)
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

    private fun corregirDesdeOtroLado(id: String, campos: String, base: Int) =
        servidor.aplicar(JsonContrato.decodeFromString("""{"tipo":"actualizacion","llave":"otra-$base","actualizacion":{"pacienteId":"$id","campos":$campos,"versionBase":$base,"autor":"otra"}}"""))
    private fun enServidor(id: String, campo: String) = servidor.pacientes[id]!![campo]!!.jsonPrimitive.content

    @Test fun `una corrección hecha mientras otra va en camino no le quita su llave ni choca con ella`() {
        val f = enfermera.alta()
        enfermera.sync.ponerAlDia()
        enfermera.corregir(f.id, CamposEditables(nombre = "Rosita"))
        val primera = enfermera.almacen.eventos(EstadoEvento.PENDIENTE).single().llave
        var veces = 0
        servidor.enVezDe = { if (it.ruta == "/sync" && veces++ == 0) enfermera.corregir(f.id, CamposEditables(apellidoPaterno = "Segunda")); null }
        val r = enfermera.sync.ponerAlDia()
        assertNull(r.falla)
        assertEquals(2 to 0, r.cola.aplicados to r.cola.conflictos)
        assertTrue(enfermera.almacen.eventos(EstadoEvento.CONFIRMADO).any { it.llave == primera })
        assertEquals("Rosita" to "Segunda", enServidor(f.id, "nombre") to enServidor(f.id, "apellidoPaterno"))
        assertEquals(3, enfermera.almacen.ficha(f.id)!!.version)
    }

    @Test fun `si la que iba en camino chocó, queda apuntado y la siguiente también la decide coordinación`() {
        val f = enfermera.alta()
        enfermera.sync.ponerAlDia()
        corregirDesdeOtroLado(f.id, """{"nombre":"Rosaura"}""", 1)
        enfermera.corregir(f.id, CamposEditables(nombre = "Rosita"))
        var veces = 0
        servidor.enVezDe = { if (it.ruta == "/sync" && veces++ == 0) enfermera.corregir(f.id, CamposEditables(nombre = "Rosalba")); null }
        assertEquals(2, enfermera.sync.ponerAlDia().cola.conflictos)
        assertEquals(2, enfermera.almacen.eventos(EstadoEvento.CONFIRMADO).count { it.conflictoId != null })
        assertEquals("Rosaura", enServidor(f.id, "nombre")) // nadie la pisó
        assertEquals("Rosaura", enfermera.almacen.ficha(f.id)!!.paciente.nombre)
    }

    @Test fun `una corrección que llegó sin que volviera la respuesta no choca con la siguiente`() {
        val f = enfermera.alta()
        enfermera.sync.ponerAlDia()
        enfermera.corregir(f.id, CamposEditables(nombre = "Rosita"))
        servidor.perderRespuesta = { it.ruta == "/sync" }
        enfermera.sync.ponerAlDia()
        servidor.perderRespuesta = { false }
        enfermera.corregir(f.id, CamposEditables(apellidoPaterno = "Segunda"))
        val r = enfermera.sync.ponerAlDia().cola
        assertEquals(Triple(1, 1, 0), Triple(r.aplicados, r.repetidos, r.conflictos))
        assertEquals("Segunda", enServidor(f.id, "apellidoPaterno"))
    }

    @Test fun `las correcciones de dos personas llegan cada una con su autora`() {
        val f = enfermera.alta()
        enfermera.sync.ponerAlDia()
        enfermera.corregir(f.id, CamposEditables(apellidoPaterno = "De Ana"))
        enfermera.sync.borrarLoQueYaEstaEnElServidor()
        enfermera.entrar("enfermeria", "2")
        enfermera.corregir(f.id, CamposEditables(municipio = "De Beatriz"))
        val autoras = enfermera.almacen.eventos(EstadoEvento.PENDIENTE).map { (leerEvento(it.json) as Evento.DeActualizacion).actualizacion.let { a -> a.autor to a.campos } }
        assertEquals(listOf("enfermeria 1" to CamposEditables(apellidoPaterno = "De Ana"), "enfermeria 2" to CamposEditables(municipio = "De Beatriz")), autoras)
        val r = enfermera.sync.ponerAlDia().cola
        assertEquals(2 to 0, r.aplicados to r.conflictos)
        assertEquals("De Ana" to "De Beatriz", enServidor(f.id, "apellidoPaterno") to enServidor(f.id, "municipio"))
    }

    @Test fun `una cadena de uniones no se rompe al salir`() {
        val b = enfermera.alta("Beatriz")
        val a = enfermera.alta("Ana")
        val c = enfermera.alta("Carmen")
        enfermera.almacen.ponerAjuste(Ajuste.COMUNIDAD, "Comunidad Ficticia")
        enfermera.sync.ponerAlDia()
        enfermera.captura.visita(b.id)
        val rechazada = enfermera.almacen.eventos(EstadoEvento.PENDIENTE).single()
        enfermera.almacen.marcar(rechazada.copy(motivo = "dato-invalido:visita.motivo"))
        enfermera.almacen.guardar(b.copy(fusionadaEn = a.id))
        enfermera.almacen.guardar(a.copy(fusionadaEn = c.id))
        assertEquals(c.id, enfermera.vivas()[b.id])
        enfermera.sync.borrarLoQueYaEstaEnElServidor()
        assertEquals(c.id, enfermera.vivas()[b.id])
        assertNull(enfermera.almacen.ficha(a.id)) // la de en medio no tiene nada pendiente
    }

    @Test fun `si falta la ficha que quedó de una unión, se sigue pidiendo después de salir`() {
        val b = enfermera.alta("Beatriz")
        enfermera.sync.ponerAlDia()
        val a = Telefono("medico").run { alta("Ana").also { sync.ponerAlDia() } }
        enfermera.captura.visita(b.id)
        enfermera.almacen.guardar(b.copy(fusionadaEn = a.id))
        enfermera.almacen.pedirDespues(a.id)
        enfermera.sync.borrarLoQueYaEstaEnElServidor()
        enfermera.entrar("enfermeria")
        enfermera.sync.ponerAlDia()
        assertEquals(a.id, enfermera.vivas()[b.id])
    }

    @Test fun `al restaurar un respaldo, lo que no volvió a bajar no se queda como de otra paciente`() {
        val a = enfermera.alta("Ana")
        val b = enfermera.alta("Beatriz")
        enfermera.almacen.ponerAjuste(Ajuste.COMUNIDAD, "Comunidad Ficticia")
        enfermera.sync.ponerAlDia()
        val restaurar = servidor.respaldo()
        // Otro teléfono le toma un estudio a Beatriz; luego coordinación la une con Ana.
        servidor.aplicar(JsonContrato.decodeFromString("""{"llave":"k-e","tipo":"estudio","estudio":{"id":"e-ajeno","pacienteId":"${b.id}","tipo":"mastografia","fecha":"2026-12-20T10:00:00-06:00","registradoPor":"otra"}}"""))
        enfermera.captura.visita(b.id)
        servidor.decidir("unir", a.id, b.id)
        enfermera.sync.ponerAlDia()
        assertEquals(a.id, enfermera.almacen.estudios["e-ajeno"]!!.pacienteId)
        restaurar()
        assertNull(enfermera.sync.ponerAlDia().falla)
        assertEquals(setOf("e-ajeno"), enfermera.almacen.leer<Set<String>>("por-conciliar"))
        // Lo propio sí se sabe de quién es: vuelve con Beatriz.
        assertEquals(listOf(b.id), enfermera.almacen.visitas.values.map { it.pacienteId })
        // Si el otro teléfono lo vuelve a mandar, deja de estar en duda y queda con su dueña.
        servidor.aplicar(JsonContrato.decodeFromString("""{"llave":"k-e","tipo":"estudio","estudio":{"id":"e-ajeno","pacienteId":"${b.id}","tipo":"mastografia","fecha":"2026-12-20T10:00:00-06:00","registradoPor":"otra"}}"""))
        enfermera.sync.ponerAlDia()
        assertEquals(emptySet<String>(), enfermera.almacen.leer<Set<String>>("por-conciliar").orEmpty())
        assertEquals(b.id, enfermera.almacen.estudios["e-ajeno"]!!.pacienteId)
    }

    @Test fun `una salida a medias no manda ni baja nada con la sesión anterior`() {
        enfermera.alta()
        enfermera.almacen.ponerAjuste(Ajuste.POR_BORRAR, "1")
        servidor.pedidos.clear()
        assertEquals(TipoFalla.SESION_VENCIDA, enfermera.sync.ponerAlDia().falla?.tipo)
        assertTrue(servidor.pedidos.isEmpty())
        assertEquals(2, enfermera.pendientes())
    }

    @Test fun `lo clínico que falta mandar no se queda a la vista de la siguiente cuenta y no se pierde`() {
        val medico = Telefono("medico")
        val e = medico.captura.estudio(medico.alta().id, NuevoEstudio(TipoEstudio.MASTOGRAFIA, ResultadoEstudio.ANORMAL, "BI-RADS 5", Conducta.REFERENCIA, "nota"))
        medico.sync.borrarLoQueYaEstaEnElServidor()
        medico.entrar("enfermeria")
        assertEquals(e.copy(resultado = null, clasificacion = null, conducta = null, nota = null), medico.almacen.estudios.values.single())
        // Vuelve el médico antes de que haya señal: lo ve completo.
        medico.sync.borrarLoQueYaEstaEnElServidor()
        medico.entrar("medico")
        assertEquals(e, medico.almacen.estudios.values.single())
        // Y al servidor le llega entero.
        medico.sync.ponerAlDia()
        assertEquals("BI-RADS 5", servidor.registros[e.id]!!["clasificacion"]!!.jsonPrimitive.content)
    }

    @Test fun `quien sube el papanicolaou de un médico con cuenta de enfermería sabe que quedó por confirmar`() {
        val telefono = Telefono("medico")
        val f = telefono.alta()
        val pap = telefono.captura.estudio(f.id, NuevoEstudio(TipoEstudio.PAPANICOLAOU, ResultadoEstudio.ANORMAL, "Bethesda: HSIL"))
        telefono.captura.estudio(f.id, NuevoEstudio(TipoEstudio.PAPANICOLAOU))
        telefono.captura.estudio(f.id, NuevoEstudio(TipoEstudio.MASTOGRAFIA, ResultadoEstudio.NORMAL))
        telefono.sync.borrarLoQueYaEstaEnElServidor()
        telefono.entrar("enfermeria")
        telefono.sync.ponerAlDia()
        assertEquals(setOf(pap.id), telefono.almacen.leer<Set<String>>("por-confirmar"))
        // El médico que lo capturó también se tiene que enterar al volver.
        telefono.sync.borrarLoQueYaEstaEnElServidor()
        assertEquals(setOf(pap.id), telefono.almacen.leer<Set<String>>("por-confirmar"))
    }

    @Test fun `una comunidad con fichas que no se pudieron leer dice cuántas faltan`() {
        servidor.enVezDe = { if (it.ruta.startsWith("/pacientes?")) 200 to """[{"id":7},{"id":"p-1","nombre":"Rosa","apellidoPaterno":"Ficticia","comunidad":"C"}]""" else null }
        enfermera.sync.prepararComunidad("C")
        val p = enfermera.almacen.leer<Preparacion>(Ajuste.PREPARADA + "c")!!
        assertEquals(1 to 1, p.pacientes to p.faltan)
    }

    @Test fun `se dice qué rechazos pueden entrar solos más tarde`() {
        val rechazo = { llave: String, motivo: String, otra: Boolean -> """{"llave":"$llave","estado":"rechazado","motivo":"$motivo","reintentable":$otra}""" }
        enfermera.alta()
        val (alta, consentimiento) = enfermera.almacen.eventos(EstadoEvento.PENDIENTE).map { it.llave }
        fun contesta(vararg r: String) { servidor.enVezDe = { if (it.ruta == "/sync") 200 to """{"protocolo":1,"epoca":"epoca-1","resultados":[${r.joinToString(",")}]}""" else null } }
        contesta(rechazo(alta, "error-interno", true), rechazo(consentimiento, "paciente-pendiente", true))
        assertEquals(2, enfermera.sync.ponerAlDia().cola.porReintentar)
        // Con el alta mala, insistir no sirve hasta que alguien la corrija.
        contesta(rechazo(alta, "dato-invalido:paciente.nombre", false), rechazo(consentimiento, "paciente-pendiente", true))
        assertEquals(2 to 0, enfermera.sync.ponerAlDia().cola.let { it.noMandados to it.porReintentar })
    }

    /** Contesta el n-ésimo `POST /sync` con un rechazo que se puede reintentar para la corrección [llave]; lo demás, normal. */
    private fun rechazarUnaVez(veces: Int, antes: () -> Unit = {}) {
        var n = 0
        servidor.enVezDe = { p ->
            if (p.ruta == "/sync" && n++ < veces) {
                if (n == 1) antes()
                val llaves = JsonContrato.parseToJsonElement(p.texto).jsonObject["eventos"]!!.jsonArray.map { it.jsonObject["llave"]!! }
                200 to """{"protocolo":1,"epoca":"${servidor.epoca}","resultados":[${llaves.joinToString(",") { """{"llave":$it,"estado":"rechazado","motivo":"error-interno","reintentable":true}""" }}]}"""
            } else null
        }
    }

    @Test fun `si una corrección no entró y se puede reintentar, las siguientes de esa paciente la esperan`() {
        val f = enfermera.alta()
        val otra = enfermera.alta("Otra")
        enfermera.sync.ponerAlDia()
        enfermera.corregir(f.id, CamposEditables(nombre = "Primera"))
        rechazarUnaVez(1) {
            enfermera.corregir(f.id, CamposEditables(nombre = "Segunda"))
            enfermera.captura.visita(otra.id)
        }
        val r = enfermera.sync.ponerAlDia().cola
        assertEquals("Rosa", enServidor(f.id, "nombre")) // la segunda no se adelantó
        assertEquals(1, r.aplicados) // lo de otra paciente sí salió
        assertEquals(2, enfermera.pendientes())
        assertEquals(1, r.porReintentar)
        val r2 = enfermera.sync.ponerAlDia().cola
        assertEquals(2 to 0, r2.aplicados to r2.conflictos)
        assertEquals("Segunda", enServidor(f.id, "nombre"))
        assertEquals(3, enfermera.almacen.ficha(f.id)!!.version)
    }

    @Test fun `al dudar de lo bajado, un estudio ajeno con el mismo id no pasa a la paciente del evento`() {
        val medico = Telefono("medico")
        val (ana, beatriz) = medico.alta("Ana") to medico.alta("Beatriz")
        medico.almacen.ponerAjuste(Ajuste.COMUNIDAD, "Comunidad Ficticia")
        medico.sync.ponerAlDia()
        val e = medico.captura.estudio(ana.id, NuevoEstudio(TipoEstudio.MASTOGRAFIA, ResultadoEstudio.NORMAL))
        // En el servidor ese id ya es de un estudio de Beatriz, con otro resultado.
        servidor.aplicar(JsonContrato.decodeFromString("""{"llave":"k-e","tipo":"estudio","estudio":{"id":"${e.id}","pacienteId":"${beatriz.id}","tipo":"mastografia","fecha":"2026-12-20T10:00:00-06:00","registradoPor":"otra","resultado":"anormal"}}"""))
        assertEquals(1, medico.sync.ponerAlDia().cola.conflictos)
        medico.sync.ponerAlDia()
        assertEquals(beatriz.id to "anormal", medico.almacen.estudios[e.id]!!.let { it.pacienteId to it.resultado })
        servidor.epoca = "epoca-2"
        // Se entera de que restauraron y se va la señal antes de volver a bajar.
        servidor.enVezDe = { if (it.ruta.startsWith("/pacientes")) 503 to "" else null }
        medico.sync.ponerAlDia()
        assertEquals(beatriz.id to "anormal", medico.almacen.estudios[e.id]!!.let { it.pacienteId to it.resultado })
        assertTrue(e.id in medico.almacen.leer<Set<String>>(Ajuste.POR_CONCILIAR)!!)
        servidor.enVezDe = { null }
        medico.sync.ponerAlDia()
        assertEquals(beatriz.id, medico.almacen.estudios[e.id]!!.pacienteId)
        assertEquals(emptySet<String>(), medico.almacen.leer<Set<String>>(Ajuste.POR_CONCILIAR)!!)
    }

    @Test fun `en duda y con el evento sin mandar, salir y volver a entrar no mezcla los dos estudios`() {
        val medico = Telefono("medico")
        val e = medico.captura.estudio(medico.alta("Ana").id, NuevoEstudio(TipoEstudio.MASTOGRAFIA, ResultadoEstudio.NORMAL, nota = "de Ana"))
        medico.almacen.guardar(EstudioLocal(e.id, "beatriz", "mastografia", "2026-12-20T10:00:00-06:00", "anormal"))
        medico.almacen.escribir(Ajuste.EPOCA, "x")
        medico.almacen.registrarEpoca("y")
        assertEquals(setOf(e.id), medico.almacen.leer<Set<String>>(Ajuste.POR_CONCILIAR))
        medico.sync.borrarLoQueYaEstaEnElServidor()
        medico.entrar("medico", "2")
        assertEquals(e, medico.almacen.estudios[e.id]) // lo de Beatriz se borró con lo demás que bajó
        assertEquals(emptySet<String>(), medico.almacen.leer<Set<String>>(Ajuste.POR_CONCILIAR))
    }

    @Test fun `tras restaurar, una paciente que el servidor ya no tiene se dice y no se le captura nada`() {
        val propia = enfermera.alta("Propia")
        enfermera.almacen.ponerAjuste(Ajuste.COMUNIDAD, "Comunidad Ficticia")
        enfermera.sync.ponerAlDia()
        val restaurar = servidor.respaldo()
        val medico = Telefono("medico")
        val (perdida, deOtraComunidad) = medico.alta("Perdida") to medico.alta("Lejana", "Otra Comunidad")
        medico.sync.ponerAlDia()
        enfermera.sync.ponerAlDia()
        enfermera.almacen.pedirDespues(deOtraComunidad.id)
        enfermera.sync.ponerAlDia()
        assertEquals(3, enfermera.almacen.fichas().size)
        restaurar()
        // Se entera, pero todavía no baja nada: en duda se puede seguir capturando.
        servidor.enVezDe = { if (it.ruta.startsWith("/pacientes")) 503 to "" else null }
        enfermera.sync.ponerAlDia()
        assertEquals(setOf(perdida.id, deOtraComunidad.id), enfermera.almacen.leer<Set<String>>(Ajuste.FICHAS_POR_CONCILIAR))
        servidor.enVezDe = { null }
        assertNull(enfermera.sync.ponerAlDia().falla)
        assertEquals(setOf(perdida.id, deOtraComunidad.id), enfermera.almacen.leer<Set<String>>(Ajuste.NO_ESTAN))
        assertEquals(3, enfermera.almacen.fichas().size) // no se borra
        assertThrows(DatoInvalido::class.java) { enfermera.captura.visita(perdida.id) }
        assertThrows(DatoInvalido::class.java) { enfermera.captura.estudio(perdida.id, NuevoEstudio(TipoEstudio.MASTOGRAFIA)) }
        assertThrows(DatoInvalido::class.java) { enfermera.corregir(perdida.id, CamposEditables(nombre = "X")) }
        assertEquals(0, enfermera.pendientes())
        enfermera.captura.visita(propia.id)
        // El otro teléfono la vuelve a mandar: deja de estar en duda.
        medico.sync.ponerAlDia()
        assertNull(enfermera.sync.ponerAlDia().falla)
        for (llave in listOf(Ajuste.NO_ESTAN, Ajuste.FICHAS_POR_CONCILIAR)) assertEquals(emptySet<String>(), enfermera.almacen.leer<Set<String>>(llave))
        enfermera.captura.visita(perdida.id)
    }

    @Test fun `tras restaurar, una paciente dada de alta aquí no conserva la corrección de otro teléfono`() {
        val f = enfermera.alta()
        val igual = enfermera.alta("Sin corregir")
        enfermera.sync.ponerAlDia()
        val restaurar = servidor.respaldo()
        corregirDesdeOtroLado(f.id, """{"apellidoPaterno":"De Otra"}""", 1)
        enfermera.almacen.pedirDespues(f.id) // así baja una sola, sin preparar su comunidad
        enfermera.sync.ponerAlDia()
        assertEquals("De Otra" to 2, enfermera.almacen.ficha(f.id)!!.let { it.paciente.apellidoPaterno to it.version })
        restaurar()
        servidor.enVezDe = { if (it.ruta.startsWith("/pacientes")) 503 to "" else null }
        enfermera.sync.ponerAlDia()
        assertEquals(setOf(f.id), enfermera.almacen.leer<Set<String>>(Ajuste.FICHAS_POR_CONCILIAR)) // se dice mientras no se sepa
        servidor.enVezDe = { null }
        assertNull(enfermera.sync.ponerAlDia().falla)
        assertEquals("Ficticia" to 1, enfermera.almacen.ficha(f.id)!!.let { it.paciente.apellidoPaterno to it.version })
        assertEquals(emptySet<String>(), enfermera.almacen.leer<Set<String>>(Ajuste.FICHAS_POR_CONCILIAR))
        // Con la versión que hay hoy, la siguiente corrección entra.
        enfermera.corregir(f.id, CamposEditables(municipio = "Municipio Ficticio"))
        assertEquals(1 to 0, enfermera.sync.ponerAlDia().cola.let { it.aplicados to it.conflictos })
        assertNotNull(enfermera.almacen.ficha(igual.id))
    }

    @Test fun `una paciente cuya alta sigue en este teléfono no se da por perdida`() {
        val f = enfermera.alta()
        val restaurar = servidor.respaldo()
        enfermera.sync.ponerAlDia()
        corregirDesdeOtroLado(f.id, """{"apellidoPaterno":"De Otra"}""", 1)
        enfermera.almacen.pedirDespues(f.id)
        enfermera.sync.ponerAlDia()
        restaurar()
        // El servidor restaurado todavía no acepta el alta.
        servidor.enVezDe = { p ->
            if (p.ruta != "/sync") null else {
                val llaves = JsonContrato.parseToJsonElement(p.texto).jsonObject["eventos"]!!.jsonArray.map { it.jsonObject["llave"]!! }
                200 to """{"protocolo":1,"epoca":"${servidor.epoca}","resultados":[${llaves.joinToString(",") { """{"llave":$it,"estado":"rechazado","motivo":"error-interno","reintentable":true}""" }}]}"""
            }
        }
        enfermera.sync.ponerAlDia()
        assertEquals(emptySet<String>(), enfermera.almacen.leer<Set<String>>(Ajuste.NO_ESTAN).orEmpty())
        enfermera.captura.visita(f.id)
        servidor.enVezDe = { null }
        assertNull(enfermera.sync.ponerAlDia().falla)
        assertEquals(0, enfermera.pendientes())
        assertEquals("Ficticia", enfermera.almacen.ficha(f.id)!!.paciente.apellidoPaterno)
    }

    @Test fun `volver a registrar a la que el servidor perdió manda lo que esperaba y no deja dos`() {
        val restaurar = servidor.respaldo()
        val medico = Telefono("medico")
        val f = medico.alta("Perdida")
        medico.sync.ponerAlDia()
        enfermera.almacen.pedirDespues(f.id)
        enfermera.sync.ponerAlDia()
        val datos = NuevaPaciente("Perdida", "Ficticia", edad = "52", comunidad = "Comunidad Ficticia")
        assertThrows(DatoInvalido::class.java) { enfermera.captura.alta(datos, ServidorFalso.ORGANIZACION, FIRMA, f.id) } // el servidor la tiene
        restaurar()
        servidor.enVezDe = { if (it.ruta.startsWith("/pacientes")) 503 to "" else null }
        enfermera.sync.ponerAlDia()
        enfermera.captura.visita(f.id) // todavía no se sabe
        servidor.enVezDe = { null }
        enfermera.sync.ponerAlDia()
        assertEquals("paciente-pendiente", enfermera.almacen.eventos(EstadoEvento.PENDIENTE).single().motivo)
        assertEquals(setOf(f.id), enfermera.almacen.leer<Set<String>>(Ajuste.NO_ESTAN))

        reloj.dias(1)
        val nueva = enfermera.captura.alta(datos, ServidorFalso.ORGANIZACION, FIRMA, f.id)
        assertEquals(f.id to f.paciente.folio, nueva.id to nueva.paciente.folio)
        assertEquals("enfermeria 1" to "2026-12-24T10:00:00-06:00", nueva.paciente.creadaPor to nueva.paciente.creada)
        enfermera.sync.ponerAlDia()
        enfermera.sync.ponerAlDia()
        assertEquals(0, enfermera.pendientes())
        assertEquals(1, servidor.pacientes.size)
        assertEquals(1, servidor.registros.values.count { "registradaPor" in it })
        // El teléfono que la dio de alta la vuelve a mandar: es la misma, y decide coordinación.
        assertEquals(1, medico.sync.ponerAlDia().cola.conflictos)
        assertEquals("enfermeria 1", enServidor(f.id, "creadaPor"))
        assertEquals(1, servidor.pacientes.size)
    }

    @Test fun `una homónima no se queda con lo que esperaba la que el servidor perdió`() {
        val restaurar = servidor.respaldo()
        val medico = Telefono("medico")
        val f = medico.alta("Perdida")
        medico.sync.ponerAlDia()
        enfermera.almacen.pedirDespues(f.id)
        enfermera.sync.ponerAlDia()
        restaurar()
        enfermera.sync.ponerAlDia()
        val otra = NuevaPaciente("Perdida", "Ficticia", edad = "35", comunidad = "Comunidad Ficticia")
        val e = assertThrows(DatoInvalido::class.java) { enfermera.captura.alta(otra, ServidorFalso.ORGANIZACION, FIRMA, f.id) }
        assertTrue("regístrala como nueva" in e.message!!)
        assertEquals(setOf(f.id), enfermera.almacen.leer<Set<String>>(Ajuste.NO_ESTAN))
        assertEquals(0, enfermera.pendientes())
        assertNotEquals(f.id, enfermera.captura.alta(otra, ServidorFalso.ORGANIZACION, FIRMA).id)
    }

    @Test fun `volver a registrar conserva lo que la organización ya no pregunta`() {
        val restaurar = servidor.respaldo()
        val medico = Telefono("medico")
        val f = medico.captura.alta(NuevaPaciente("Perdida", "Ficticia", edad = "52", comunidad = "Comunidad Ficticia", entidadNacimiento = "Oaxaca", idExterno = "FIC-1"), ServidorFalso.ORGANIZACION, FIRMA)
        medico.sync.ponerAlDia()
        enfermera.almacen.pedirDespues(f.id)
        enfermera.sync.ponerAlDia()
        restaurar()
        enfermera.sync.ponerAlDia()
        val oculto = ServidorFalso.ORGANIZACION.copy(formulario = Formulario(Campo.OCULTO, Campo.OCULTO, Campo.OCULTO))
        // Se escribió otro antes de que dejaran de preguntarlo: lo que se dijo cuenta.
        assertThrows(DatoInvalido::class.java) { enfermera.captura.alta(NuevaPaciente("Perdida", "Ficticia", edad = "52", comunidad = "Comunidad Ficticia", idExterno = "FIC-2"), oculto, FIRMA, f.id) }
        val nueva = enfermera.captura.alta(NuevaPaciente("Perdida", "Ficticia", edad = "52", comunidad = "Comunidad Ficticia"), oculto, FIRMA, f.id).paciente
        assertEquals("FIC-1" to "Oaxaca", nueva.idExterno to nueva.entidadNacimiento)
    }

    @Test fun `un aviso que se está comprobando no se da por leído aunque la pantalla no lo supiera`() {
        enfermera.almacen.agregarA(Ajuste.AVISAR + "enfermeria-1", listOf("dudoso", "claro"))
        enfermera.almacen.agregarA(Ajuste.AVISOS_REDIRIGIDOS, listOf("dudoso"))
        enfermera.almacen.enterado("enfermeria-1", setOf("dudoso", "claro"))
        assertEquals(setOf("dudoso"), enfermera.almacen.leer<Set<String>>(Ajuste.AVISAR + "enfermeria-1"))
        enfermera.almacen.apuntarPacientes(mapOf("dudoso" to "p"))
        enfermera.almacen.enterado("enfermeria-1", setOf("dudoso"))
        assertEquals(emptySet<String>(), enfermera.almacen.leer<Set<String>>(Ajuste.AVISAR + "enfermeria-1"))
    }

    @Test fun `una corrección de antes no pisa lo que la paciente acaba de firmar al volver a registrarla`() {
        val restaurar = servidor.respaldo()
        val medico = Telefono("medico")
        val f = medico.alta("Perdida")
        medico.sync.ponerAlDia()
        enfermera.almacen.pedirDespues(f.id)
        enfermera.sync.ponerAlDia()
        enfermera.corregir(f.id, CamposEditables(apellidoPaterno = "Fictizia"))
        restaurar()
        enfermera.sync.ponerAlDia()
        assertEquals("paciente-pendiente", enfermera.almacen.eventos(EstadoEvento.PENDIENTE).single().motivo)
        assertEquals(setOf(f.id), enfermera.almacen.leer<Set<String>>(Ajuste.NO_ESTAN))

        enfermera.captura.alta(NuevaPaciente("Perdida", "Fictisia", edad = "52", comunidad = "Comunidad Ficticia"), ServidorFalso.ORGANIZACION, FIRMA, f.id)
        val conflictos = List(2) { enfermera.sync.ponerAlDia().cola.conflictos }
        assertEquals("Fictisia" to "1", enServidor(f.id, "apellidoPaterno") to servidor.pacientes[f.id]!!["version"].toString())
        assertEquals(1, conflictos.sum())
        assertEquals(0, enfermera.pendientes())
        enfermera.sync.ponerAlDia()
        assertEquals("Fictisia", enfermera.almacen.ficha(f.id)!!.paciente.apellidoPaterno)
    }

    @Test fun `un aviso que apuntaba a la que quedó de una unión la olvida si el respaldo es de antes de unirlas`() {
        val telefono = Telefono("medico")
        val (ana, beatriz, carmen) = listOf("Ana", "Beatriz", "Carmen").map { telefono.alta(it) }
        telefono.sync.ponerAlDia()
        val restaurar = servidor.respaldo()
        fun pap(de: Ficha) = telefono.captura.estudio(de.id, NuevoEstudio(TipoEstudio.PAPANICOLAOU, ResultadoEstudio.ANORMAL, "Bethesda: HSIL")).id
        val (deBeatriz, deCarmen) = pap(beatriz) to pap(carmen)
        servidor.decidir("unir", ana.id, beatriz.id)
        telefono.sync.borrarLoQueYaEstaEnElServidor()
        telefono.entrar("enfermeria")
        telefono.sync.ponerAlDia()
        val de = { telefono.almacen.leer<Map<String, String>>(Ajuste.PACIENTE_POR_CONFIRMAR) }
        assertEquals(mapOf(deBeatriz to ana.id, deCarmen to carmen.id), de())
        telefono.sync.borrarLoQueYaEstaEnElServidor()
        restaurar()
        telefono.entrar("enfermeria")
        assertTrue(telefono.sync.ponerAlDia().cola.cambioEpoca)
        assertEquals(mapOf(deCarmen to carmen.id), de()) // esa no dependía de la unión
        assertEquals(setOf(deBeatriz, deCarmen), telefono.almacen.leer<Set<String>>(Ajuste.AVISAR + "medico-1")) // el aviso no se pierde
        assertEquals(setOf(deBeatriz), telefono.almacen.leer<Set<String>>(Ajuste.AVISOS_REDIRIGIDOS))
        // Otro teléfono lo vuelve a mandar: se sabe de quién es al bajar su ficha.
        servidor.registros[deBeatriz] = JsonContrato.decodeFromString("""{"id":"$deBeatriz","pacienteId":"${beatriz.id}","tipo":"papanicolaou","fecha":"2026-12-23T10:00:00-06:00","registradoPor":"otra","etapa":"en-laboratorio"}""")
        telefono.sync.traerPaciente(beatriz.id)
        assertEquals(mapOf(deBeatriz to beatriz.id, deCarmen to carmen.id), de())
    }

    @Test fun `el aviso de por confirmar es de quien capturó y de quien subió, y se quita al interpretarse`() {
        val telefono = Telefono("medico")
        val f = telefono.alta()
        val pap = telefono.captura.estudio(f.id, NuevoEstudio(TipoEstudio.PAPANICOLAOU, ResultadoEstudio.ANORMAL, "Bethesda: HSIL"))
        telefono.sync.borrarLoQueYaEstaEnElServidor()
        telefono.entrar("enfermeria")
        telefono.almacen.ponerAjuste(Ajuste.COMUNIDAD, "Comunidad Ficticia")
        telefono.sync.ponerAlDia()
        for (login in listOf("medico-1", "enfermeria-1")) assertEquals(setOf(pap.id), telefono.almacen.leer<Set<String>>(Ajuste.AVISAR + login))
        assertEquals(setOf(pap.id), telefono.almacen.leer<Set<String>>(Ajuste.POR_CONFIRMAR))
        servidor.registros[pap.id] = kotlinx.serialization.json.JsonObject(servidor.registros[pap.id]!! + ("etapa" to kotlinx.serialization.json.JsonPrimitive("interpretado")))
        telefono.sync.ponerAlDia()
        assertEquals(emptySet<String>(), telefono.almacen.leer<Set<String>>(Ajuste.POR_CONFIRMAR))
    }

    @Test fun `del aviso solo se guardan ids, y la ficha baja con lo que puede ver quien lo abre`() {
        val telefono = Telefono("medico")
        val f = telefono.alta()
        val pap = telefono.captura.estudio(f.id, NuevoEstudio(TipoEstudio.PAPANICOLAOU, ResultadoEstudio.ANORMAL, "Bethesda: HSIL"))
        telefono.sync.borrarLoQueYaEstaEnElServidor()
        telefono.entrar("enfermeria")
        telefono.sync.ponerAlDia()
        telefono.sync.borrarLoQueYaEstaEnElServidor()
        val de = { telefono.almacen.leer<Map<String, String>>(Ajuste.PACIENTE_POR_CONFIRMAR) }
        assertEquals(mapOf(pap.id to f.id), de())
        assertEquals(0, telefono.almacen.fichas().size)
        // Coordinación la unió con otra: también baja la que quedó.
        val viva = Telefono("coordinacion").run { alta("Otra").also { sync.ponerAlDia() } }
        servidor.decidir("unir", viva.id, f.id)
        servidor.registros[pap.id] = kotlinx.serialization.json.JsonObject(servidor.registros[pap.id]!! + mapOf("etapa" to kotlinx.serialization.json.JsonPrimitive("interpretado"), "resultado" to kotlinx.serialization.json.JsonPrimitive("anormal")))
        telefono.entrar("enfermeria")
        telefono.sync.traerPaciente(f.id)
        assertEquals(viva.id, telefono.vivas()[f.id])
        assertNull(telefono.almacen.estudios[pap.id]!!.resultado)
        // Patología ya lo leyó: se quita el aviso y también de quién era.
        assertEquals(emptyMap<String, String>(), de())
        assertEquals(TipoFalla.NO_EXISTE, assertThrows(Falla::class.java) { telefono.sync.traerPaciente("no-existe") }.tipo)
    }

    @Test fun `si el evento está dañado, el resultado que quedó en el teléfono no se borra al salir`() {
        val medico = Telefono("medico")
        val e = medico.captura.estudio(medico.alta().id, NuevoEstudio(TipoEstudio.MASTOGRAFIA, ResultadoEstudio.ANORMAL, "BI-RADS 5", Conducta.REFERENCIA, "nota"))
        val evento = medico.almacen.eventos(EstadoEvento.PENDIENTE).single { it.registroId == e.id }
        medico.almacen.reemplazar(evento.llave, evento.copy(json = evento.json.dropLast(9)))
        medico.sync.borrarLoQueYaEstaEnElServidor() // todavía no se sabe que está dañado
        assertEquals(e, medico.almacen.estudios.values.single())
        medico.almacen.marcar(evento.copy(estado = EstadoEvento.APARTADO, motivo = "danado"))
        medico.sync.borrarLoQueYaEstaEnElServidor()
        medico.entrar("enfermeria")
        assertEquals(e, medico.almacen.estudios.values.single())
    }

    @Test fun `un 401 dice de qué sesión es`() {
        val vencidas = mutableListOf<String>()
        enfermera.api.alVencer = { vencidas += it }
        val token = enfermera.secretos.leer(ClienteApi.TOKEN)!!
        servidor.enVezDe = { 503 to "" }
        enfermera.sync.ponerAlDia()
        assertEquals(emptyList<String>(), vencidas)
        servidor.enVezDe = { null }
        servidor.sesiones.clear()
        enfermera.sync.ponerAlDia()
        assertEquals(listOf(token), vencidas)
        assertThrows(Falla::class.java) { enfermera.api.entrar("enfermeria-1", "mala") }
        assertEquals(1, vencidas.size)
    }

    private companion object {
        val FIRMA = Firma.de("dedo", listOf(listOf(0.1f to 0.2f, 0.5f to 0.6f)))
    }
}
