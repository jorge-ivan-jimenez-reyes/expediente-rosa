package expedienterosa.nucleo

import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class CapturaTest {
    private val almacen = AlmacenEnMemoria()
    private val reloj = RelojDePrueba()
    private val captura = Captura(almacen, reloj) { Cuenta("enfermeria-1", "enfermeria", "Rocío Ficticia") }
    private val organizacion = ServidorFalso.ORGANIZACION
    private val firma = Firma.de("dedo", listOf(listOf(0.1f to 0.2f, 0.5f to 0.6f)))
    private val rosa = NuevaPaciente(nombre = " Rosa ", apellidoPaterno = "Ficticia", edad = "52", comunidad = "Comunidad Ficticia", idExterno = "X-1")

    private fun eventos() = almacen.eventos(EstadoEvento.PENDIENTE).map { leerEvento(it.json)!! }
    private fun correccion() = eventos().filterIsInstance<Evento.DeActualizacion>().single().actualizacion

    @Test fun `el alta guarda ficha, alta y consentimiento, en ese orden`() {
        val f = captura.alta(rosa, organizacion, firma)
        val (alta, consentimiento) = eventos()
        assertEquals(f.paciente, (alta as Evento.DeAlta).paciente)
        assertEquals(52 to "2026-12-23", alta.paciente.edad to alta.paciente.edadEn)
        assertEquals("X-1", alta.paciente.idExterno)
        assertEquals("Rosa", alta.paciente.nombre)
        assertEquals("2026-12-23T10:00:00-06:00", alta.paciente.creada)
        val c = (consentimiento as Evento.DeConsentimiento).consentimiento
        assertEquals(f.id, c.pacienteId)
        assertEquals("prueba-1" to organizacion.consentimiento!!.huella, c.version to c.huellaTexto)
        for (e in almacen.eventos(EstadoEvento.PENDIENTE)) assertNull(ServidorFalso.motivoDeRechazo(JsonContrato.decodeFromString(e.json)))
    }

    @Test fun `sin firma, sin texto o con datos de menos no guarda nada`() {
        val punto = Firma.de("dedo", listOf(listOf(0.1f to 0.2f)))
        assertThrows(DatoInvalido::class.java) { captura.alta(rosa, organizacion, punto) }
        assertThrows(DatoInvalido::class.java) { captura.alta(rosa, organizacion.copy(consentimiento = null), firma) }
        assertThrows(DatoInvalido::class.java) { captura.alta(rosa.copy(edad = "3"), organizacion, firma) }
        assertEquals(0, almacen.fichas().size + eventos().size)
    }

    @Test fun `el formulario lo dice la organización`() {
        val hoy = reloj.hoy()
        val exige = organizacion.copy(formulario = Formulario(municipio = Campo.OBLIGATORIO, idExterno = Campo.OCULTO))
        assertEquals(listOf("municipio"), rosa.faltan(exige, hoy))
        val f = captura.alta(rosa.copy(municipio = "Municipio Ficticio"), exige, firma)
        assertNull(f.paciente.idExterno)
        assertEquals(listOf("nombre", "apellido paterno", "comunidad", "edad de 12 a 110"), NuevaPaciente().faltan(organizacion, hoy))
        assertEquals(listOf("fecha de nacimiento"), rosa.copy(sabeFecha = true, nacimiento = "2027-01-01").faltan(organizacion, hoy))
    }

    @Test fun `el estudio crea la visita del día una sola vez`() {
        val f = captura.alta(rosa, organizacion, firma)
        almacen.ponerAjuste(Ajuste.COMUNIDAD, "San Ficticio")
        almacen.ponerAjuste(Ajuste.ENTIDAD, "Oaxaca")
        val a = captura.estudio(f.id, NuevoEstudio(TipoEstudio.PAPANICOLAOU))
        val b = captura.estudio(f.id, NuevoEstudio(TipoEstudio.MASTOGRAFIA, ResultadoEstudio.NORMAL, "BI-RADS 1", Conducta.RUTINA_1_ANIO, " bien "))
        assertEquals(a.visitaId, b.visitaId)
        assertEquals("en-laboratorio", a.etapa)
        assertEquals("interpretado" to "bien", b.etapa to b.nota)
        val visita = almacen.visitas.values.single()
        assertEquals("San Ficticio · diciembre 2026" to "Oaxaca", visita.jornada to visita.estado)
        assertEquals(listOf("alta", "consentimiento", "visita", "estudio", "estudio"), almacen.eventos(EstadoEvento.PENDIENTE).map { it.tipo })
        reloj.dias(1)
        captura.visita(f.id)
        assertEquals(2, almacen.visitas.size)
    }

    @Test fun `una visita de hoy en la ficha que se unió también cuenta`() {
        val a = captura.alta(rosa, organizacion, firma)
        val b = captura.alta(rosa, organizacion, firma)
        val visita = captura.visita(b.id)
        almacen.guardar(b.copy(fusionadaEn = a.id))
        assertEquals(visita, captura.visita(a.id))
    }

    @Test fun `dos correcciones van juntas, con la primera base y llave nueva`() {
        almacen.guardar(Ficha(captura.alta(rosa, organizacion, firma).paciente, version = 4))
        val id = almacen.fichas().single().id
        captura.corregir(almacen.ficha(id)!!, CamposEditables(nombre = "Rosalía"))
        val llave = almacen.eventos(EstadoEvento.PENDIENTE).last().llave
        captura.corregir(almacen.ficha(id)!!, CamposEditables(edad = 53))
        assertEquals(CamposEditables(nombre = "Rosalía", edad = 53, edadEn = "2026-12-23"), correccion().campos)
        assertEquals(4, correccion().versionBase)
        assertTrue(almacen.eventos(EstadoEvento.PENDIENTE).last().llave != llave)
        assertEquals("Rosalía" to 53, almacen.ficha(id)!!.paciente.let { it.nombre to it.edad })
        assertThrows(DatoInvalido::class.java) { captura.corregir(almacen.ficha(id)!!, CamposEditables()) }
        assertThrows(DatoInvalido::class.java) { captura.corregir(almacen.ficha(id)!!, CamposEditables(nombre = "  ")) }
    }

    private fun rechazarAlta() = almacen.eventos(EstadoEvento.PENDIENTE).first { it.tipo == "alta" }
        .let { almacen.marcar(it.copy(motivo = "dato-invalido:paciente.nombre", reintentable = false)) }

    @Test fun `un alta que el servidor no acepta se arregla al corregir los datos, con otra firma`() {
        val f = captura.alta(rosa, organizacion, firma)
        rechazarAlta()
        // La misma regla que en el alta nueva: con otros datos, la firma ya tomada no vale.
        assertThrows(DatoInvalido::class.java) { captura.corregir(almacen.ficha(f.id)!!, CamposEditables(nombre = "Rosalba")) }
        assertEquals("Rosa", almacen.ficha(f.id)!!.paciente.nombre)
        reloj.dias(1)
        val nueva = Firma.de("dedo", listOf(listOf(0.3f to 0.3f, 0.9f to 0.9f)))
        captura.corregir(almacen.ficha(f.id)!!, CamposEditables(nombre = "Rosalba"), nueva, organizacion)
        assertEquals(listOf("alta", "consentimiento"), almacen.eventos(EstadoEvento.PENDIENTE).map { it.tipo })
        val (alta, consentimiento) = eventos()
        assertEquals("Rosalba" to "2026-12-24T10:00:00-06:00", (alta as Evento.DeAlta).paciente.let { it.nombre to it.consentimiento })
        assertEquals(nueva, (consentimiento as Evento.DeConsentimiento).consentimiento.firma)
        assertNull(almacen.eventos(EstadoEvento.PENDIENTE).first().motivo)
    }

    private fun con(login: String, nombre: String, rol: String = "enfermeria") = Captura(almacen, reloj) { Cuenta(login, rol, nombre) }

    @Test fun `un alta que nunca entró solo la corrige la cuenta que la capturó, y sigue a su nombre`() {
        val f = captura.alta(rosa, organizacion, firma)
        rechazarAlta()
        val antes = almacen.eventos(EstadoEvento.PENDIENTE)
        val municipio = CamposEditables(municipio = "Municipio Ficticio")
        for (otra in listOf(con("enfermeria-2", "Beatriz"), con("medico-1", "Dr. Ficticio", "medico"))) {
            val e = assertThrows(DatoInvalido::class.java) { otra.corregir(almacen.ficha(f.id)!!, municipio) }
            assertTrue(e.message!!.contains("Rocío Ficticia"))
        }
        // Tampoco mientras va en camino por segunda vez.
        almacen.marcar(antes.first().copy(enviado = true))
        assertThrows(DatoInvalido::class.java) { con("enfermeria-2", "Beatriz").corregir(almacen.ficha(f.id)!!, municipio) }
        almacen.marcar(antes.first())
        assertEquals(f to antes, almacen.ficha(f.id) to almacen.eventos(EstadoEvento.PENDIENTE))
        // La misma cuenta, aunque le hayan corregido el nombre: no cambia quién la dio de alta.
        con("enfermeria-1", "Rocío F. Ficticia").corregir(almacen.ficha(f.id)!!, municipio)
        assertEquals("Rocío Ficticia" to "Municipio Ficticio", (eventos().first() as Evento.DeAlta).paciente.let { it.creadaPor to it.municipio })
        assertEquals("Rocío Ficticia", almacen.ficha(f.id)!!.paciente.creadaPor)
    }

    @Test fun `si no se sabe qué cuenta capturó el alta rechazada, la corrige quien esté y sigue a nombre de quien la capturó`() {
        val f = captura.alta(rosa, organizacion, firma)
        rechazarAlta()
        almacen.eventos(EstadoEvento.PENDIENTE).first().let { almacen.reemplazar(it.llave, it.copy(cuenta = null)) }
        con("enfermeria-2", "Beatriz").corregir(almacen.ficha(f.id)!!, CamposEditables(municipio = "Municipio Ficticio"))
        val alta = almacen.eventos(EstadoEvento.PENDIENTE).first()
        assertEquals("Rocío Ficticia", (leerEvento(alta.json) as Evento.DeAlta).paciente.creadaPor)
        assertNull(alta.cuenta) // no se inventa
        val nueva = Firma.de("dedo", listOf(listOf(0.3f to 0.3f, 0.9f to 0.9f)))
        rechazarAlta()
        con("enfermeria-2", "Beatriz").corregir(almacen.ficha(f.id)!!, CamposEditables(nombre = "Rosalba"), nueva, organizacion)
        val (otra, consentimiento) = eventos()
        assertEquals("Rocío Ficticia" to "Beatriz", (otra as Evento.DeAlta).paciente.creadaPor to (consentimiento as Evento.DeConsentimiento).consentimiento.registradoPor)
    }

    @Test fun `la firma de la identidad anterior no viaja aunque no se sepa si ese consentimiento salió`() {
        val f = captura.alta(rosa, organizacion, firma)
        rechazarAlta()
        almacen.eventos(EstadoEvento.PENDIENTE).last().let { almacen.marcar(it.copy(motivo = "paciente-pendiente", reintentable = true, enviado = true)) }
        val nueva = Firma.de("dedo", listOf(listOf(0.3f to 0.3f, 0.9f to 0.9f)))
        captura.corregir(almacen.ficha(f.id)!!, CamposEditables(nombre = "Rosalba"), nueva, organizacion)
        assertEquals(nueva, eventos().filterIsInstance<Evento.DeConsentimiento>().single().consentimiento.firma)
    }

    private val otraFirma = Firma.de("dedo", listOf(listOf(0.3f to 0.3f, 0.9f to 0.9f)))
    private fun altaEnviadaOtraVez() { rechazarAlta(); almacen.eventos(EstadoEvento.PENDIENTE).first().let { almacen.marcar(it.copy(enviado = true)) } }

    @Test fun `un alta rechazada cuyo reintento se cortó sigue siendo un alta por corregir`() {
        val f = captura.alta(rosa, organizacion, firma)
        altaEnviadaOtraVez()
        assertThrows(DatoInvalido::class.java) { captura.corregir(almacen.ficha(f.id)!!, CamposEditables(nombre = "Rosalba")) }
        captura.corregir(almacen.ficha(f.id)!!, CamposEditables(nombre = "Rosalba"), otraFirma, organizacion)
        val (alta, consentimiento) = eventos().also { assertEquals(2, it.size) }
        assertEquals("Rosalba", (alta as Evento.DeAlta).paciente.nombre)
        assertEquals(otraFirma, (consentimiento as Evento.DeConsentimiento).consentimiento.firma)
    }

    @Test fun `si el alta entró mientras se corregía, la firma nueva también se manda`() {
        val f = captura.alta(rosa, organizacion, firma)
        almacen.eventos(EstadoEvento.PENDIENTE).forEach { almacen.marcar(it.copy(estado = EstadoEvento.CONFIRMADO, confirmado = reloj.millis())) }
        reloj.dias(1)
        captura.corregir(almacen.ficha(f.id)!!, CamposEditables(nombre = "Rosalba"), otraFirma, organizacion)
        val (correccion, consentimiento) = eventos().also { assertEquals(2, it.size) }
        assertEquals("Rosalba", (correccion as Evento.DeActualizacion).actualizacion.campos.nombre)
        val c = (consentimiento as Evento.DeConsentimiento).consentimiento
        assertEquals(Triple(f.id, otraFirma, "2026-12-24T10:00:00-06:00"), Triple(c.pacienteId, c.firma, c.aceptado))
    }

    private fun visto() = JsonContrato.parseToJsonElement(almacen.eventos(EstadoEvento.PENDIENTE).last().json).jsonObject["actualizacion"]!!.jsonObject["visto"]?.toString()

    @Test fun `una corrección dice lo que había en cada campo que cambia`() {
        val f = captura.alta(rosa, organizacion, firma)
        captura.corregir(f, CamposEditables(nombre = "Rosalía", municipio = "Municipio Ficticio"))
        assertEquals("""{"nombre":"Rosa","municipio":null}""", visto())
        reloj.dias(1)
        // Juntas: de lo que ya se había cambiado vale lo que había antes de la primera.
        captura.corregir(almacen.ficha(f.id)!!, CamposEditables(nombre = "Rosalba", edad = 53, nacimiento = "1973-05-01"))
        assertEquals(JsonContrato.parseToJsonElement("""{"nombre":"Rosa","municipio":null,"edad":52,"edadEn":"2026-12-23","nacimiento":null}"""), JsonContrato.parseToJsonElement(visto()!!))
        assertEquals(2 + 1, eventos().size)
    }

    @Test fun `lo que había es lo que la persona tenía enfrente, y un texto vacío es nada`() {
        val vista = Ficha(captura.alta(rosa, organizacion, firma).paciente.copy(idExterno = ""))
        almacen.guardar(vista.copy(paciente = vista.paciente.copy(apellidoPaterno = "De Otra")))
        captura.corregir(vista, CamposEditables(apellidoPaterno = "López", idExterno = "X-2"))
        assertEquals("""{"apellidoPaterno":"Ficticia","idExterno":null}""", visto())
    }

    @Test fun `una corrección que ya estaba en la cola sin decir qué había se manda igual`() {
        val f = captura.alta(rosa, organizacion, firma)
        val vieja = """{"tipo":"actualizacion","llave":"vieja","actualizacion":{"pacienteId":"${f.id}","campos":{"nombre":"Rosita"},"versionBase":1,"autor":"Rocío Ficticia"}}"""
        almacen.agregar(EventoGuardado("vieja", vieja, "actualizacion", f.id, creado = reloj.millis(), cuenta = "enfermeria-1"))
        captura.corregir(almacen.ficha(f.id)!!, CamposEditables(municipio = "Municipio Ficticio"))
        val (primera, segunda) = almacen.eventos(EstadoEvento.PENDIENTE).takeLast(2)
        assertEquals("vieja" to vieja, primera.llave to primera.json)
        assertEquals(CamposEditables(municipio = "Municipio Ficticio"), (leerEvento(segunda.json) as Evento.DeActualizacion).actualizacion.campos)
    }

    @Test fun `solo viajan los campos que cambiaron`() {
        val p = captura.alta(rosa, organizacion, firma).paciente
        val escrito = NuevaPaciente("Rosa", "Ficticia", "Nueva", edad = "52", comunidad = p.comunidad, idExterno = "")
        assertEquals(CamposEditables(apellidoMaterno = "Nueva"), cambios(p, p.edadHoy(reloj.hoy()), escrito))
    }

    @Test fun `una firma con puntos de más conserva todos los trazos y sus extremos`() {
        val dibujo = List(150) { t -> List(200) { i -> i / 200f to t / 150f } }
        val f = Firma.de("dedo", dibujo)
        assertEquals(150, f.trazos.size)
        assertTrue(f.trazos.sumOf { it.size } <= Firma.MAXIMO_PUNTOS)
        assertEquals(listOf(0.995, 0.0), f.trazos[0].last())
        assertEquals(listOf(1.0, 0.0), Firma.de("dedo", listOf(listOf(3f to -1f, 0f to 0f))).trazos[0][0])
    }

    @Test fun `un toque sin moverse no es una firma`() {
        assertEquals(false, Firma.de("dedo", listOf(listOf(0.5f to 0.5f, 0.5f to 0.5f))).sirve)
        assertEquals(false, Firma.de("dedo", List(5) { listOf(0.5f to 0.5f, 0.505f to 0.5f) }).sirve) // el temblor del dedo
        assertTrue(Firma.de("dedo", listOf(listOf(0.5f to 0.5f), listOf(0.2f to 0.2f, 0.3f to 0.2f))).sirve)
    }

    @Test fun `un color que no se lee no se usa`() {
        assertTrue(Colores("#C4006A", "#FFFFFF").seLeenSobre("#FFFFFF"))
        assertEquals(false, Colores("#FFC0CB", "#FFFFFF").seLeenSobre("#FFFFFF"))
        assertEquals(false, Colores("rosa", "#FFFFFF").seLeenSobre("#FFFFFF"))
    }

    @Test fun `las uniones llevan a la última y nunca esconden a todas`() {
        assertEquals(mapOf("a" to "c", "b" to "c", "c" to "c"), Uniones.vivas(mapOf("a" to "b", "b" to "c", "c" to null)))
        assertEquals(mapOf("b" to "b"), Uniones.vivas(mapOf("b" to "no-está")))
        assertEquals(mapOf("a" to "a", "b" to "a", "x" to "a"), Uniones.vivas(mapOf("a" to "b", "b" to "a", "x" to "b")))
    }
}
