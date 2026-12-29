package expedienterosa.nucleo

import java.time.Clock
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Tag
import org.junit.jupiter.api.Test

/**
 * Teléfonos completos contra una API de verdad con las cuentas de la demo. No corre con las demás:
 * `./gradlew :nucleo:apiReal -Papi=http://127.0.0.1:8815/api`. Escribe pacientes ficticias en esa base.
 */
@Tag("api-real")
class ApiRealTest {
    private val url = checkNotNull(System.getProperty("api")) { "Falta -Papi=<dirección>/api" }
    private val contrasena = checkNotNull(System.getProperty("contrasena"))
    /** Cada corrida usa su comunidad, para no mezclarse con lo que ya haya. */
    private val comunidad = "Ficticia " + UUID.randomUUID().toString().take(8)
    private val apellido = "Prueba" + UUID.randomUUID().toString().filter { it.isLetter() }

    private inner class Telefono(cuenta: String) {
        val almacen = AlmacenEnMemoria()
        val secretos = SecretosEnMemoria()
        val api = ClienteApi(url, secretos, permitirHttp = true, esperaMs = 20_000)
        val quien = api.entrar(cuenta, contrasena).also { secretos.guardar(ClienteApi.TOKEN, it.token) }.cuenta
        val sync = Sincronizador(almacen, api, secretos, Clock.systemDefaultZone(), "prueba-$cuenta")
        val captura = Captura(almacen, Clock.systemDefaultZone()) { quien }

        init { sync.alEntrar(quien); sync.bajarOrganizacion() }

        fun alta(nombre: String = "Rosa", edad: String = "52") =
            captura.alta(NuevaPaciente(nombre, apellido, edad = edad, comunidad = comunidad), almacen.leer<Organizacion>(Ajuste.ORGANIZACION)!!, FIRMA)
        fun alDia() = sync.ponerAlDia().also { assertNull(it.falla, it.falla?.mensaje) }.cola
        fun pendientes() = almacen.eventos(EstadoEvento.PENDIENTE, EstadoEvento.APARTADO)
        fun remota(id: String) = api.paciente(id)
    }

    @Test fun `lo capturado sin señal llega una sola vez aunque se pierda la respuesta y se mande desde varios hilos`() {
        val t = Telefono("enfermera")
        val f = t.alta()
        t.captura.visita(f.id)
        val cuerpos = mutableListOf<String>()
        // La API lo recibe, pero al teléfono no le llega la respuesta.
        val cortada = ColaEventos(t.almacen, "prueba-corte", Clock.systemDefaultZone()) { cuerpos += it; t.api.sincronizar(it); throw Falla(TipoFalla.SIN_SERVIDOR) }.sincronizar()
        assertEquals(TipoFalla.SIN_SERVIDOR, cortada.interrupcion?.tipo)
        assertEquals(3, t.pendientes().size)
        val hilos = Executors.newFixedThreadPool(6)
        repeat(12) { hilos.submit { t.api.sincronizar(cuerpos.single()) } }
        hilos.shutdown()
        assertTrue(hilos.awaitTermination(60, TimeUnit.SECONDS))
        val r = t.alDia()
        assertEquals(3 to 0, r.repetidos to r.conflictos)
        assertEquals(0, t.pendientes().size)
        val remota = t.remota(f.id)
        assertEquals(1, remota.visitas.size)
        assertEquals(true, remota.firmaGuardada)
        assertEquals(1, t.sync.prepararComunidad(comunidad))
    }

    @Test fun `enfermería no recibe el resultado que subió el médico`() {
        val medico = Telefono("medico")
        val f = medico.alta()
        medico.captura.estudio(f.id, NuevoEstudio(TipoEstudio.MASTOGRAFIA, ResultadoEstudio.ANORMAL, "BI-RADS 4"))
        medico.alDia()
        assertEquals("anormal", medico.remota(f.id).estudios.single().resultado)
        val enfermera = Telefono("enfermera")
        assertEquals(1, enfermera.sync.prepararComunidad(comunidad))
        val estudio = enfermera.almacen.estudios.values.single()
        assertNull(estudio.resultado)
        assertNull(estudio.clasificacion)
    }

    @Test fun `dos correcciones distintas a la misma ficha - una entra y la otra queda en conflicto`() {
        val (uno, dos) = Telefono("enfermera") to Telefono("coordinacion")
        val f = uno.alta()
        uno.alDia()
        dos.sync.prepararComunidad(comunidad)
        uno.captura.corregir(uno.almacen.ficha(f.id)!!, CamposEditables(municipio = "Uno"))
        dos.captura.corregir(dos.almacen.ficha(f.id)!!, CamposEditables(municipio = "Dos"))
        assertEquals(1, uno.alDia().aplicados)
        assertEquals(1, dos.alDia().conflictos)
        assertEquals("Uno", dos.remota(f.id).municipio)
        assertEquals("Uno", dos.almacen.ficha(f.id)!!.paciente.municipio) // ya no enseña lo que no quedó
    }

    @Test fun `la unión que hace coordinación llega al teléfono y lo que seguía en la cola acaba en la ficha viva`() {
        val enfermera = Telefono("enfermera")
        val a = enfermera.alta("María Guadalupe")
        val b = enfermera.alta("Ma. Guadalupe")
        assertTrue(enfermera.alDia().posiblesDuplicados.isNotEmpty())
        enfermera.captura.visita(b.id)
        val coordinacion = Telefono("coordinacion")
        assertTrue(generateSequence(coordinacion.api.duplicados(null)) { p -> p.siguiente?.let(coordinacion.api::duplicados) }
            .flatMap { it.pares }.any { setOf(it.a?.id, it.b?.id) == setOf(a.id, b.id) })
        coordinacion.api.resolver(coordinacion.remota(a.id), coordinacion.remota(b.id), unir = true)
        enfermera.alDia()
        assertEquals(a.id, Uniones.vivas(enfermera.almacen.fichas())[b.id])
        assertEquals(1, enfermera.remota(a.id).visitas.size)
        assertNotNull(enfermera.almacen.ajuste(Ajuste.CURSOR))
    }

    @Test fun `una corrección que llegó sin respuesta y la siguiente entran las dos, en orden`() {
        val t = Telefono("enfermera")
        val f = t.alta()
        t.alDia()
        t.captura.corregir(t.almacen.ficha(f.id)!!, CamposEditables(municipio = "Uno"))
        ColaEventos(t.almacen, "prueba-corte", Clock.systemDefaultZone()) { t.api.sincronizar(it); throw Falla(TipoFalla.SIN_SERVIDOR) }.sincronizar()
        t.captura.corregir(t.almacen.ficha(f.id)!!, CamposEditables(entidadNacimiento = "Oaxaca"))
        val r = t.alDia()
        assertEquals(Triple(1, 1, 0), Triple(r.aplicados, r.repetidos, r.conflictos))
        assertEquals(Triple("Uno", "Oaxaca", 3), t.remota(f.id).let { Triple(it.municipio, it.entidadNacimiento, it.version) })
        assertEquals(3, t.almacen.ficha(f.id)!!.version)
    }

    @Test fun `corregir con una ficha vieja enfrente no pisa el cambio que ya bajó`() {
        val (uno, dos) = Telefono("enfermera") to Telefono("coordinacion")
        val vista = uno.alta()
        uno.alDia()
        dos.sync.prepararComunidad(comunidad)
        dos.captura.corregir(dos.almacen.ficha(vista.id)!!, CamposEditables(nombre = "Rosaura"))
        dos.alDia()
        uno.sync.prepararComunidad(comunidad)
        assertEquals(2, uno.almacen.ficha(vista.id)!!.version)
        uno.captura.corregir(vista, CamposEditables(nombre = "Rosita"))
        assertEquals(1, uno.alDia().conflictos)
        assertEquals("Rosaura", uno.remota(vista.id).nombre)
    }

    @Test fun `la API no une dos fichas si una cambió después de verla`() {
        val enfermera = Telefono("enfermera")
        val (a, b) = enfermera.alta("Ana") to enfermera.alta("Beatriz")
        enfermera.alDia()
        val coordinacion = Telefono("coordinacion")
        val (vistaA, vistaB) = coordinacion.remota(a.id) to coordinacion.remota(b.id)
        enfermera.captura.corregir(enfermera.almacen.ficha(b.id)!!, CamposEditables(nombre = "Berta"))
        enfermera.alDia()
        val f = org.junit.jupiter.api.assertThrows<Falla> { coordinacion.api.resolver(vistaA, vistaB, unir = true) }
        assertEquals(TipoFalla.CHOCA, f.tipo)
        assertNull(coordinacion.remota(b.id).fusionadaEn)
    }

    @Test fun `el papanicolaou de un médico que sube enfermería queda pendiente y el teléfono lo sabe`() {
        val t = Telefono("medico")
        val f = t.alta()
        val pap = t.captura.estudio(f.id, NuevoEstudio(TipoEstudio.PAPANICOLAOU, ResultadoEstudio.ANORMAL, "Bethesda: HSIL"))
        t.sync.borrarLoQueYaEstaEnElServidor()
        val nueva = t.api.entrar("enfermera", contrasena)
        t.sync.alEntrar(nueva.cuenta)
        t.secretos.guardar(ClienteApi.TOKEN, nueva.token)
        assertNull(t.almacen.estudios[pap.id]!!.resultado)
        t.alDia()
        assertEquals(setOf(pap.id), t.almacen.leer<Set<String>>(Ajuste.POR_CONFIRMAR))
        assertEquals("pendiente" to "en-laboratorio", Telefono("medico").remota(f.id).estudios.single().let { it.resultado to it.etapa })
    }

    @Test fun `un cursor que la API no reconoce se olvida y se vuelve a empezar`() {
        val t = Telefono("enfermera")
        t.almacen.ponerAjuste(Ajuste.CURSOR, "9999999999999-0")
        t.alDia()
        assertTrue(t.almacen.ajuste(Ajuste.CURSOR) != "9999999999999-0")
    }

    @Test fun `una llave usada con otro contenido no se da por repetida`() {
        val t = Telefono("enfermera")
        val f = t.alta()
        t.alDia()
        val visita = t.captura.visita(f.id)
        val evento = t.pendientes().single()
        t.alDia()
        val otra = evento.json.replace(comunidad, "$comunidad otra")
        assertTrue(otra != evento.json, "la visita $visita no trae la comunidad")
        val r = t.api.sincronizar("""{"protocolo":1,"dispositivo":"prueba","eventos":[$otra]}""").resultados!!.single()
        assertEquals("conflicto", r.estado)
        assertNotNull(r.conflictoId)
    }

    private companion object {
        val FIRMA = Firma.de("dedo", listOf(listOf(0.1f to 0.2f, 0.5f to 0.6f)))
    }
}
