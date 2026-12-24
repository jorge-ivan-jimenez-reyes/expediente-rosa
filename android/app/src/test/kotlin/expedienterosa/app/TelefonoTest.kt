package expedienterosa.app

import android.content.pm.ApplicationInfo
import android.os.Looper
import androidx.lifecycle.SavedStateHandle
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.work.ListenableWorker
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.testing.TestListenableWorkerBuilder
import androidx.work.testing.WorkManagerTestInitHelper
import expedienterosa.app.datos.Telefono
import expedienterosa.app.datos.TrabajoSync
import expedienterosa.app.pantallas.AltaModelo
import expedienterosa.app.pantallas.EditarModelo
import expedienterosa.app.pantallas.RutaAlta
import expedienterosa.nucleo.Ajuste
import expedienterosa.nucleo.CamposEditables
import expedienterosa.nucleo.ClienteApi
import expedienterosa.nucleo.Conducta
import expedienterosa.nucleo.Cuenta
import expedienterosa.nucleo.EstadoEvento
import expedienterosa.nucleo.Falla
import expedienterosa.nucleo.Firma
import expedienterosa.nucleo.JsonContrato
import expedienterosa.nucleo.NuevaPaciente
import expedienterosa.nucleo.NuevoEstudio
import expedienterosa.nucleo.Organizacion
import expedienterosa.nucleo.ResultadoEstudio
import expedienterosa.nucleo.TipoEstudio
import expedienterosa.nucleo.TipoFalla
import expedienterosa.nucleo.leer
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf

/** El teléfono sin pantallas: Room, cifrado, HTTP y WorkManager juntos. */
@RunWith(AndroidJUnit4::class)
class TelefonoTest {
    private val app = ApplicationProvider.getApplicationContext<AppDePrueba>()
    private val telefono get() = app.telefono
    private val servidor get() = app.servidor

    @After fun cerrar() { app.reiniciar(); servidor.close() }

    private suspend fun Telefono.alta(nombre: String = "Rosa") = capturar {
        alta(NuevaPaciente(nombre, "Ficticia", edad = "52", comunidad = "Comunidad Ficticia"), expedienterosa.nucleo.ServidorFalso.ORGANIZACION, Firma.de("dedo", listOf(listOf(0f to 0f, 1f to 1f))))
    }
    private fun cola() = telefono.base.tablas().let { t -> runBlocking(kotlinx.coroutines.Dispatchers.IO) { t.eventos(listOf(EstadoEvento.PENDIENTE)) } }
    private suspend fun <T> enFondo(b: () -> T) = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { b() }

    @Test fun `captura sin señal, muere el proceso, vuelve la señal y llega una sola vez`() = runBlocking {
        telefono.entrar("enfermeria-1", "x")
        servidor.enVezDe = { 503 to "" }
        val f = telefono.alta()
        telefono.capturar { visita(f.id) }
        assertEquals(TipoFalla.SERVIDOR_CON_PROBLEMAS, telefono.ponerAlDia().falla?.tipo)
        app.reiniciar()
        assertEquals(3, cola().size)

        servidor.enVezDe = { null }
        servidor.perderRespuesta = { it.ruta == "/sync" }
        assertEquals(ListenableWorker.Result.retry(), trabajo())
        app.reiniciar()
        servidor.perderRespuesta = { false }
        assertEquals(ListenableWorker.Result.success(), trabajo())
        assertEquals(0, cola().size)
        assertEquals(1, servidor.pacientes.size)
        assertEquals(2, servidor.registros.size)
    }

    private suspend fun trabajo() = TestListenableWorkerBuilder<TrabajoSync>(app).build().doWork()

    @Test fun `capturar deja programado el envío para cuando haya señal`() = runBlocking {
        telefono.entrar("enfermeria-1", "x")
        telefono.alta()
        val trabajos = WorkManager.getInstance(app).getWorkInfosForUniqueWork(TrabajoSync.AHORA).get()
        assertTrue(trabajos.isNotEmpty())
        val primero = trabajos.first { it.state == WorkInfo.State.ENQUEUED }
        assertEquals(androidx.work.NetworkType.CONNECTED, primero.constraints.requiredNetworkType)
        assertEquals(0, servidor.pacientes.size)
        WorkManagerTestInitHelper.getTestDriver(app)!!.setAllConstraintsMet(primero.id)
        repeat(100) { if (cola().isNotEmpty()) Thread.sleep(50) }
        assertEquals(1, servidor.pacientes.size)
    }

    @Test fun `si al bajar una comunidad la base resulta ser otra, lo recuperado queda programado para mandarse`() = runBlocking {
        telefono.entrar("enfermeria-1", "x")
        val restaurar = servidor.respaldo()
        telefono.alta()
        telefono.ponerAlDia()
        WorkManager.getInstance(app).cancelAllWork().result.get()
        restaurar()
        telefono.prepararComunidad("Comunidad Ficticia", "")
        assertTrue(cola().isNotEmpty())
        val trabajos = WorkManager.getInstance(app).getWorkInfosForUniqueWork(TrabajoSync.AHORA).get()
        assertTrue(trabajos.any { it.state == WorkInfo.State.ENQUEUED })
    }

    @Test fun `al salir queda lo que falta mandar y nada más`() = runBlocking {
        telefono.entrar("medico-1", "x")
        val mandada = telefono.alta("Mandada")
        telefono.capturar { estudio(mandada.id, NuevoEstudio(TipoEstudio.MASTOGRAFIA)) }
        telefono.ponerAlDia()
        val falta = telefono.alta("Falta")
        telefono.salir()
        assertFalse(telefono.haySesion())
        enFondo {
            assertEquals(listOf(falta.id), telefono.almacen.fichas().map { it.id })
            assertNull(telefono.almacen.leer<Cuenta>(Telefono.CUENTA))
            assertNotNull(telefono.almacen.leer<Organizacion>(Ajuste.ORGANIZACION))
        }
        assertEquals(TipoFalla.SESION_VENCIDA, telefono.ponerAlDia().falla?.tipo)
        assertEquals(2, cola().size)
    }

    @Test fun `si la app se cierra a media salida, se termina de borrar al abrir`() = runBlocking {
        telefono.entrar("medico-1", "x")
        telefono.alta()
        telefono.ponerAlDia()
        enFondo { telefono.almacen.ponerAjuste(Ajuste.POR_BORRAR, "1") }
        app.reiniciar()
        telefono.abrir()
        enFondo { assertEquals(0, telefono.almacen.fichas().size) }
    }

    @Test fun `si entra otra persona no hereda lo que bajó la anterior`() = runBlocking {
        telefono.entrar("medico-1", "x")
        telefono.alta()
        telefono.ponerAlDia()
        telefono.entrar("enfermeria-1", "x")
        enFondo { assertEquals(0, telefono.almacen.fichas().size) }
    }

    @Test fun `si a la misma persona le cambian el rol, no conserva los resultados que bajó`() = runBlocking {
        telefono.entrar("medico-1", "x")
        telefono.capturar { estudio(alta(NuevaPaciente("Rosa", "Ficticia", edad = "52", comunidad = "C"), expedienterosa.nucleo.ServidorFalso.ORGANIZACION, Firma.de("dedo", listOf(listOf(0f to 0f, 1f to 1f)))).id, NuevoEstudio(TipoEstudio.MASTOGRAFIA)) }
        telefono.ponerAlDia()
        val entrada = """{"token":"t-nuevo","cuenta":{"login":"medico-1","nombre":"Persona Ficticia","rol":"enfermeria"}}"""
        servidor.enVezDe = { if (it.ruta == "/sesion") 200 to entrada else null }
        telefono.entrar("medico-1", "x")
        enFondo { assertEquals(0, telefono.base.tablas().idsEstudio().size) }
    }

    @Test fun `patología no entra desde el teléfono`() = runBlocking {
        try {
            telefono.entrar("patologia-1", "x")
            fail()
        } catch (f: Falla) {
            assertTrue(f.mensaje.contains("panel"))
        }
        assertFalse(telefono.haySesion())
        assertTrue(servidor.sesiones.isEmpty())
    }

    @Test fun `sin espacio no se guarda a medias, se dice, y la app no se cierra`() = runBlocking {
        telefono.entrar("enfermeria-1", "x")
        enFondo { telefono.base.openHelper.writableDatabase.query("PRAGMA max_page_count = 1").use { it.moveToFirst() } }
        val largo = "x".repeat(200_000)
        try {
            telefono.capturar { alta(NuevaPaciente("Rosa", largo, edad = "52", comunidad = "C"), expedienterosa.nucleo.ServidorFalso.ORGANIZACION, Firma.de("dedo", listOf(listOf(0f to 0f, 1f to 1f)))) }
            fail()
        } catch (f: Falla) {
            assertEquals(TipoFalla.TELEFONO_LLENO, f.tipo)
        }
        enFondo { assertEquals(0, telefono.almacen.fichas().size) }
        assertEquals(0, cola().size)
    }

    @Test fun `el token queda cifrado y uno dañado solo pide volver a entrar`() {
        app.secretos.guardar(ClienteApi.TOKEN, "token-muy-secreto")
        assertEquals("token-muy-secreto", app.secretos.leer(ClienteApi.TOKEN))
        val archivo = app.getSharedPreferences("secretos", 0)
        val guardado = archivo.getString(ClienteApi.TOKEN, null)!!
        assertFalse(guardado.contains("token"))
        assertFalse(String(android.util.Base64.decode(guardado, 0)).contains("token-muy"))
        archivo.edit().putString(ClienteApi.APARATO, guardado).commit() // no se puede cambiar de lugar
        assertNull(app.secretos.leer(ClienteApi.APARATO))
        archivo.edit().putString(ClienteApi.TOKEN, "basura").commit()
        assertNull(app.secretos.leer(ClienteApi.TOKEN))
    }

    @Test fun `sin un token que se pueda leer hay que volver a entrar, y no se borra nada`() = runBlocking {
        telefono.entrar("medico-1", "x")
        telefono.alta()
        telefono.ponerAlDia()
        val archivo = app.getSharedPreferences("secretos", 0)
        val bueno = archivo.getString(ClienteApi.TOKEN, null)
        archivo.edit().putString(ClienteApi.TOKEN, "basura").commit()
        app.reiniciar()
        telefono.abrir()
        assertNull(telefono.contexto.first().cuenta)
        enFondo { assertEquals(1, telefono.almacen.fichas().size) }
        // Si el Keystore solo falló esa vez, al volver a abrir todo sigue igual.
        archivo.edit().putString(ClienteApi.TOKEN, bueno).commit()
        telefono.abrir()
        assertEquals("medico-1", telefono.contexto.first().cuenta?.login)
        // Si no, la misma persona entra y encuentra sus fichas; otra, no.
        archivo.edit().putString(ClienteApi.TOKEN, "basura").commit()
        telefono.abrir()
        telefono.entrar("medico-1", "x")
        enFondo { assertEquals(1, telefono.almacen.fichas().size) }
        archivo.edit().putString(ClienteApi.TOKEN, "basura").commit()
        telefono.abrir()
        telefono.entrar("enfermeria-1", "x")
        enFondo { assertEquals(0, telefono.almacen.fichas().size) }
    }

    @Test fun `con una salida a medias, el trabajo en segundo plano no usa la sesión anterior`() = runBlocking {
        telefono.entrar("medico-1", "x")
        telefono.alta()
        enFondo { telefono.almacen.enTransaccion { telefono.almacen.ponerAjuste(Ajuste.POR_BORRAR, "1"); telefono.almacen.ponerAjuste(Telefono.CUENTA, null) } }
        app.reiniciar()
        servidor.pedidos.clear()
        assertEquals(ListenableWorker.Result.success(), trabajo())
        assertEquals(emptyList<String>(), servidor.pedidos.map { it.ruta }.filter { it != "/sesion" })
        assertNull(app.secretos.leer(ClienteApi.TOKEN))
        assertEquals(2, cola().size)
    }

    @Test fun `lo clínico que dejó pendiente el médico no lo puede leer enfermería en el teléfono`() = runBlocking {
        telefono.entrar("medico-1", "x")
        val f = telefono.alta()
        telefono.capturar { estudio(f.id, NuevoEstudio(TipoEstudio.MASTOGRAFIA, ResultadoEstudio.ANORMAL, "BI-RADS 5", Conducta.REFERENCIA, "nota")) }
        telefono.salir()
        telefono.entrar("enfermeria-1", "x")
        enFondo {
            telefono.base.openHelper.readableDatabase.query("SELECT resultado, clasificacion, conducta, nota FROM estudio").use {
                assertTrue(it.moveToFirst())
                assertEquals(listOf(null, null, null, null), (0..3).map(it::getString))
            }
        }
        telefono.ponerAlDia()
        assertEquals("anormal", servidor.estudiosDe(f.id).single()["resultado"]!!.jsonPrimitive.content)
    }

    @Test fun `un rechazo que se puede reintentar deja programado otro intento`() = runBlocking {
        telefono.entrar("enfermeria-1", "x")
        telefono.alta()
        servidor.enVezDe = { p -> if (p.ruta == "/sync") 200 to rechazarTodo(p.texto) else null }
        assertEquals(ListenableWorker.Result.success(), trabajo())
        val otro = WorkManager.getInstance(app).getWorkInfosForUniqueWork("sincronizar-rechazados").get().single()
        assertEquals(WorkInfo.State.ENQUEUED, otro.state)
        // Ese intento se repite, cada vez más espaciado, hasta que entre.
        assertEquals(ListenableWorker.Result.retry(), TestListenableWorkerBuilder<TrabajoSync>(app).setTags(listOf("sincronizar-rechazados")).build().doWork())
        servidor.enVezDe = { null }
        assertEquals(ListenableWorker.Result.success(), TestListenableWorkerBuilder<TrabajoSync>(app).setTags(listOf("sincronizar-rechazados")).build().doWork())
        assertEquals(0, cola().size)
    }

    private fun rechazarTodo(cuerpo: String): String {
        val llaves = JsonContrato.parseToJsonElement(cuerpo).jsonObject["eventos"]!!.jsonArray.map { it.jsonObject["llave"] }
        return """{"protocolo":1,"epoca":"epoca-1","resultados":[${llaves.joinToString(",") { """{"llave":$it,"estado":"rechazado","motivo":"error-interno","reintentable":true}""" }}]}"""
    }

    @Test fun `si no se pudo guardar el token no hay sesión nueva`() = runBlocking {
        app.fallaAlGuardarToken = Falla(TipoFalla.TELEFONO_LLENO)
        val vistas = java.util.Collections.synchronizedList(mutableListOf<String?>())
        val mirar = launch(kotlinx.coroutines.Dispatchers.IO) { telefono.contexto.collect { vistas += it.cuenta?.login } }
        suspend fun noEntra(quien: String) = try { telefono.entrar(quien, "x"); fail() } catch (f: Falla) { assertEquals(TipoFalla.TELEFONO_LLENO, f.tipo) }
        noEntra("medico-1")
        assertFalse(telefono.haySesion())
        assertNull(telefono.contexto.first().cuenta)
        app.fallaAlGuardarToken = null
        telefono.entrar("medico-1", "x")
        telefono.alta()
        // La misma persona, con la sesión vencida: sigue como estaba y puede capturar.
        app.fallaAlGuardarToken = Falla(TipoFalla.TELEFONO_LLENO)
        noEntra("medico-1")
        assertEquals("medico-1", telefono.contexto.first().cuenta?.login)
        // Otra persona: ni ella ni la anterior.
        noEntra("enfermeria-1")
        assertNull(telefono.contexto.first().cuenta)
        assertEquals(2, cola().size)
        mirar.cancel()
        assertTrue("$vistas", "enfermeria-1" !in vistas)
        app.fallaAlGuardarToken = null
        app.reiniciar()
        telefono.abrir()
        assertNull(telefono.contexto.first().cuenta)
        telefono.entrar("enfermeria-1", "x")
        assertEquals("enfermeria-1", telefono.contexto.first().cuenta?.login)
    }

    @Test fun `si el Keystore falla al cifrar es una falla que se dice, y lo que había sigue igual`() {
        val clave = javax.crypto.KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        var falla: Exception? = null
        val secretos = expedienterosa.app.datos.SecretosCifrados(app) { falla?.let { throw it }; clave }
        secretos.guardar(ClienteApi.TOKEN, "bueno")
        for (e in listOf(java.security.ProviderException("Keystore"), java.security.InvalidKeyException("Keystore"))) {
            falla = e
            assertEquals(TipoFalla.TELEFONO_LLENO, org.junit.Assert.assertThrows(Falla::class.java) { secretos.guardar(ClienteApi.TOKEN, "otro") }.tipo)
        }
        falla = null
        assertEquals("bueno", secretos.leer(ClienteApi.TOKEN))
    }

    @Test fun `un token que no llegó al disco tampoco se queda en memoria`() {
        val clave = javax.crypto.KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        var lleno = false
        val deVerdad = app.getSharedPreferences("secretos", 0)
        /** Como Android sin espacio: cambia la memoria y luego dice que no pudo. */
        class SinEspacio(val e: android.content.SharedPreferences.Editor) : android.content.SharedPreferences.Editor by e {
            override fun putString(llave: String?, valor: String?) = apply { e.putString(llave, valor) }
            override fun commit() = e.commit() && !lleno
        }
        val contexto = object : android.content.ContextWrapper(app) {
            override fun getSharedPreferences(nombre: String?, modo: Int) = object : android.content.SharedPreferences by deVerdad {
                override fun edit() = SinEspacio(deVerdad.edit())
            }
        }
        val secretos = expedienterosa.app.datos.SecretosCifrados(contexto) { clave }
        secretos.guardar(ClienteApi.TOKEN, "bueno")
        lleno = true
        org.junit.Assert.assertThrows(Falla::class.java) { secretos.guardar(ClienteApi.TOKEN, "otro") }
        assertEquals("bueno", secretos.leer(ClienteApi.TOKEN))
    }

    @Test fun `cuando el servidor ya no acepta la sesión se esconden los resultados hasta volver a entrar`() = runBlocking {
        telefono.entrar("medico-1", "x")
        val f = telefono.alta()
        telefono.capturar { estudio(f.id, NuevoEstudio(TipoEstudio.MASTOGRAFIA, ResultadoEstudio.ANORMAL)) }
        telefono.ponerAlDia()
        servidor.enVezDe = { 503 to "" }
        telefono.ponerAlDia()
        assertTrue(telefono.contexto.first().veResultados) // sin señal no cambia nada
        servidor.enVezDe = { null }
        servidor.sesiones.clear()
        telefono.ponerAlDia()
        assertFalse(telefono.contexto.first().veResultados)
        app.reiniciar()
        telefono.abrir()
        telefono.contexto.first().let { assertFalse(it.veResultados); assertEquals("medico-1", it.cuenta?.login) }
        telefono.capturar { visita(f.id) } // se puede seguir capturando
        enFondo { assertEquals("anormal", telefono.almacen.estudios().single().resultado) } // y no se borra nada
        telefono.entrar("medico-1", "x")
        assertTrue(telefono.contexto.first().veResultados)
    }

    @Test fun `un 401 de la sesión anterior no vence a la nueva`() = runBlocking {
        telefono.entrar("medico-1", "x")
        enFondo { telefono.api.alVencer("token-de-otra-sesion") }
        assertTrue(telefono.contexto.first().veResultados)
    }

    @Test fun `enterarse de unos resultados por confirmar no borra el que acaba de llegar`() = runBlocking {
        telefono.entrar("medico-1", "x")
        val f = telefono.alta()
        suspend fun pap() = telefono.capturar { estudio(f.id, NuevoEstudio(TipoEstudio.PAPANICOLAOU, ResultadoEstudio.ANORMAL)) }.id
        val primero = pap()
        telefono.salir()
        telefono.entrar("enfermeria-1", "x")
        telefono.ponerAlDia()
        val mostrados = telefono.contexto.first().porAvisar
        assertEquals(setOf(primero), mostrados)
        telefono.salir()
        telefono.entrar("medico-1", "x")
        assertEquals(setOf(primero), telefono.contexto.first().porAvisar) // también quien lo capturó
        telefono.salir()
        telefono.entrar("coordinacion-1", "x")
        assertEquals(emptySet<String>(), telefono.contexto.first().porAvisar)
        telefono.salir()
        telefono.entrar("enfermeria-1", "x")
        enFondo { for (llave in listOf(Ajuste.POR_CONFIRMAR, Ajuste.AVISAR + "enfermeria-1")) telefono.almacen.ponerAjuste(llave, """["$primero","segundo"]""") }
        telefono.enterado(mostrados)
        assertEquals(setOf("segundo"), telefono.contexto.first().porAvisar)
        assertEquals(setOf(primero, "segundo"), telefono.contexto.first().porConfirmar) // siguen sin confirmar
    }

    @Test fun `quien sale mientras sube el papanicolaou de un médico se entera al volver`() = runBlocking {
        telefono.entrar("medico-1", "x")
        val pap = telefono.capturar { estudio(alta(NuevaPaciente("Rosa", "Ficticia", edad = "52", comunidad = "C"), organizacion, Firma.de("dedo", listOf(listOf(0f to 0f, 1f to 1f)))).id, NuevoEstudio(TipoEstudio.PAPANICOLAOU, ResultadoEstudio.ANORMAL)) }.id
        telefono.salir()
        telefono.entrar("enfermeria-1", "x")
        var salida: kotlinx.coroutines.Job? = null
        // El servidor ya lo guardó y la respuesta viene en camino cuando toca «Salir».
        servidor.perderRespuesta = { p ->
            if (p.ruta == "/sync" && salida == null) {
                salida = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.IO).launch { telefono.salir() }
                repeat(200) { if (telefono.almacen.ajuste(Telefono.CUENTA) != null) Thread.sleep(10) }
            }
            false
        }
        telefono.ponerAlDia()
        salida!!.join()
        assertFalse(telefono.haySesion())
        for (quien in listOf("enfermeria-1", "medico-1")) {
            telefono.entrar(quien, "x")
            assertEquals(quien, setOf(pap), telefono.contexto.first().porAvisar)
            telefono.salir()
        }
    }

    @Test fun `los avisos de la versión anterior, que no dicen de quién son, le salen a cada cuenta hasta que los lea`() = runBlocking {
        telefono.entrar("enfermeria-1", "x")
        enFondo {
            // La primera versión solo guardaba cuáles; una de prueba ya decía de quién era alguno.
            telefono.almacen.ponerAjuste(Ajuste.POR_CONFIRMAR, """["viejo","de-otra"]""")
            telefono.almacen.ponerAjuste(Ajuste.AVISAR + "medico-1", """["de-otra"]""")
        }
        app.reiniciar()
        telefono.abrir()
        assertEquals(setOf("viejo"), telefono.contexto.first().porAvisar)
        telefono.enterado(setOf("viejo"))
        app.reiniciar()
        telefono.abrir()
        assertEquals(emptySet<String>(), telefono.contexto.first().porAvisar)
        telefono.salir()
        telefono.entrar("medico-1", "x")
        assertEquals(setOf("viejo", "de-otra"), telefono.contexto.first().porAvisar)
        telefono.enterado(setOf("de-otra")) // leído por todas a las que les tocaba: no vuelve como si fuera de antes
        app.reiniciar()
        telefono.abrir()
        assertEquals(setOf("viejo"), telefono.contexto.first().porAvisar)
    }

    // Los formularios, sin pantalla.

    @Test fun `la edad solo viaja si la persona la tocó`() {
        val f = runBlocking {
            telefono.entrar("enfermeria-1", "x")
            telefono.alta().also { telefono.ponerAlDia() }
        }
        val estado = SavedStateHandle()
        EditarModelo(telefono, estado, f.id).let { m -> hasta { m.datos != null } }
        // Un año después, con el mismo formulario abierto, ya cumplió.
        app.reloj = java.time.Clock.offset(app.reloj, java.time.Duration.ofDays(366))
        app.reiniciar()
        val m = EditarModelo(telefono, SavedStateHandle(estado.keys().associateWith { estado.get<Any?>(it) }), f.id)
        hasta { m.datos != null }
        val d = m.datos!!
        assertEquals("52", d.edad)
        assertEquals(CamposEditables(), m.cambios(d))
        assertEquals(CamposEditables(comunidad = "Otra"), m.cambios(d.copy(comunidad = "Otra")))
        assertEquals(CamposEditables(edad = 53), m.cambios(d.copy(edad = "53")))
    }

    @Test fun `corregir a quien nunca entró pide otra firma si cambia quién es`() {
        val f = runBlocking {
            telefono.entrar("enfermeria-1", "x")
            telefono.alta().also { enFondo { telefono.almacen.marcar(telefono.almacen.eventos(EstadoEvento.PENDIENTE).first().copy(motivo = "dato-invalido:paciente.nombre")) } }
        }
        val m = EditarModelo(telefono, SavedStateHandle(), f.id)
        hasta { m.datos != null }
        val d = m.datos!!
        m.escribir(d.copy(municipio = "Municipio Ficticio"))
        assertFalse(m.pideFirma)
        m.escribir(d.copy(nombre = "Rosalba"))
        assertTrue(m.pideFirma && m.faltaFirma)
        m.firma.trazo(trazo, "dedo", organizacion)
        assertFalse(m.faltaFirma)
        m.escribir(d.copy(nombre = "Rosalbina"))
        assertTrue(m.faltaFirma)
        m.firma.trazo(trazo, "dedo", organizacion)
        m.guardar(organizacion)
        hasta { m.estado.value.listo != null }
        runBlocking { telefono.ponerAlDia() }
        assertEquals("\"Rosalbina\"", servidor.pacientes[f.id]!!["nombre"].toString())
        assertEquals(1, servidor.registros.size)
    }

    /** El reintento de un alta rechazada sale mientras la persona corrige y firma. */
    private fun guardarConElAltaEnCamino(contesta: (cuerpo: String) -> Pair<Int, String>?) {
        fun rechaza(cuerpo: String): Pair<Int, String> {
            val r = JsonContrato.parseToJsonElement(cuerpo).jsonObject["eventos"]!!.jsonArray.map { it.jsonObject }.joinToString(",") {
                val alta = it["tipo"]!!.jsonPrimitive.content == "alta"
                """{"llave":${it["llave"]},"estado":"rechazado","motivo":"${if (alta) "dato-invalido:paciente.nombre" else "paciente-pendiente"}","reintentable":${!alta}}"""
            }
            return 200 to """{"protocolo":1,"epoca":"${servidor.epoca}","resultados":[$r]}"""
        }
        servidor.enVezDe = { if (it.ruta == "/sync") rechaza(it.texto) else null }
        val f = runBlocking {
            telefono.entrar("enfermeria-1", "x")
            telefono.alta().also { telefono.ponerAlDia() }
        }
        val m = EditarModelo(telefono, SavedStateHandle(), f.id)
        hasta { m.datos != null }
        m.escribir(m.datos!!.copy(nombre = "Rosalba"))
        m.firma.trazo(trazo, "dedo", organizacion)
        val firma = m.firma.borrador.firma()

        val salio = java.util.concurrent.CountDownLatch(1)
        val sigue = java.util.concurrent.CountDownLatch(1)
        servidor.enVezDe = { if (it.ruta == "/sync") { salio.countDown(); sigue.await(4, java.util.concurrent.TimeUnit.SECONDS); contesta(it.texto) ?: rechaza(it.texto) } else null }
        val antes = cola()
        val vuelta = kotlin.concurrent.thread { runBlocking { telefono.ponerAlDia() } }
        assertTrue(salio.await(4, java.util.concurrent.TimeUnit.SECONDS))
        m.guardar(organizacion)
        hasta { !m.estado.value.guardando }
        assertNull(m.estado.value.listo)
        assertTrue(m.estado.value.error!!, "se está mandando" in m.estado.value.error!!)
        assertEquals(antes.map { it.json }, cola().map { it.json }) // nada a medias
        assertEquals("Rosalba" to firma, m.datos!!.nombre to m.firma.borrador.firma()) // y en pantalla sigue todo
        sigue.countDown()
        vuelta.join()

        servidor.enVezDe = { null }
        m.guardar(organizacion)
        hasta { m.estado.value.listo != null }
        runBlocking { telefono.ponerAlDia(); telefono.ponerAlDia() }
        assertEquals(0, cola().size)
        assertEquals("\"Rosalba\"", servidor.pacientes[f.id]!!["nombre"].toString())
        assertTrue(servidor.registros.values.any { it["firma"] == JsonContrato.encodeToJsonElement(Firma.serializer(), firma) })
    }

    @Test fun `guardar mientras se reintenta un alta rechazada avisa y no pierde la firma, y si la vuelven a rechazar se arregla`() =
        guardarConElAltaEnCamino { null }

    @Test fun `guardar mientras se reintenta un alta rechazada no pierde la firma si el envío se corta`() =
        guardarConElAltaEnCamino { 503 to "" }

    @Test fun `guardar mientras se reintenta un alta rechazada no pierde la firma si esta vez sí entra`() =
        guardarConElAltaEnCamino { cuerpo ->
            val eventos = JsonContrato.parseToJsonElement(cuerpo).jsonObject["eventos"]!!.jsonArray.map { it.jsonObject }
            200 to """{"protocolo":1,"epoca":"${servidor.epoca}","resultados":[${eventos.joinToString(",") { servidor.aplicar(it).toString() }}]}"""
        }

    @Test fun `lo último que buscó una persona no es lo primero que ve la siguiente`() {
        runBlocking { telefono.entrar("enfermeria-1", "x"); telefono.alta("Guadalupe") }
        val m = expedienterosa.app.pantallas.BuscarModelo(telefono, SavedStateHandle())
        m.para("enfermeria-1")
        m.escribir(expedienterosa.app.pantallas.Consulta("Guadalupe", "Ficticia"))
        val alcance = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Main)
        val anterior = m.estado
        alcance.launch { anterior.collect { } }
        hasta { androidx.compose.runtime.snapshots.Snapshot.sendApplyNotifications(); anterior.value.candidatas.isNotEmpty() }
        m.para("medico-1")
        assertEquals(expedienterosa.app.pantallas.EstadoBuscar(), m.estado.value)
        assertTrue(m.consulta.vacia)
        alcance.cancel()
    }

    private fun hasta(listo: () -> Boolean) {
        repeat(400) { shadowOf(Looper.getMainLooper()).idle(); if (listo()) return; Thread.sleep(25) }
        fail("no pasó")
    }

    @Test fun `corregir con el formulario abierto no pisa lo que otra persona cambió mientras tanto`() {
        val f = runBlocking {
            telefono.entrar("enfermeria-1", "x")
            telefono.alta().also { telefono.ponerAlDia(); telefono.prepararComunidad("Comunidad Ficticia", "") }
        }
        val estado = SavedStateHandle()
        val abierto = EditarModelo(telefono, estado, f.id)
        hasta { abierto.datos != null }
        servidor.aplicar(JsonContrato.decodeFromString("""{"tipo":"actualizacion","llave":"otra","actualizacion":{"pacienteId":"${f.id}","campos":{"apellidoPaterno":"Hernández"},"versionBase":1,"autor":"otra"}}"""))
        runBlocking { telefono.ponerAlDia(); enFondo { assertEquals(2, telefono.almacen.ficha(f.id)!!.version) } }
        // Android cierra la app y la vuelve a abrir en el mismo formulario.
        val formulario = EditarModelo(telefono, SavedStateHandle(estado.keys().associateWith { estado.get<Any?>(it) }), f.id)
        hasta { formulario.datos != null }
        assertEquals("Ficticia", formulario.datos!!.apellidoPaterno)
        formulario.escribir(formulario.datos!!.copy(apellidoPaterno = "González"))
        formulario.guardar(null)
        hasta { formulario.estado.value.listo != null }
        val r = runBlocking { telefono.ponerAlDia() }
        assertEquals(0 to 1, r.cola.aplicados to r.cola.conflictos)
        assertEquals("Hernández", servidor.pacientes[f.id]!!["apellidoPaterno"]!!.jsonPrimitive.content)
    }

    @Test fun `corregir mientras otra corrección va en camino no la pierde ni la espera`() = runBlocking {
        telefono.entrar("enfermeria-1", "x")
        val f = telefono.alta()
        telefono.ponerAlDia()
        suspend fun corregir(c: CamposEditables) = telefono.capturar { corregir(telefono.almacen.ficha(f.id)!!, c) }
        corregir(CamposEditables(nombre = "Rosita"))
        val primera = cola().single().llave
        var veces = 0
        // Se captura con el envío a medias: el servidor todavía no contesta.
        servidor.enVezDe = { if (it.ruta == "/sync" && veces++ == 0) runBlocking { corregir(CamposEditables(apellidoPaterno = "Segunda")) }; null }
        val r = telefono.ponerAlDia()
        assertEquals(2 to 0, r.cola.aplicados to r.cola.conflictos)
        enFondo { assertTrue(telefono.almacen.eventos(EstadoEvento.CONFIRMADO).any { it.llave == primera }) }
        assertEquals("\"Rosita\"" to "\"Segunda\"", servidor.pacientes[f.id]!!.let { it["nombre"].toString() to it["apellidoPaterno"].toString() })
    }

    private val organizacion = expedienterosa.nucleo.ServidorFalso.ORGANIZACION
    private val trazo = listOf(listOf(0.1f, 0.1f), listOf(0.6f, 0.3f))
    private fun altaAbierta() = AltaModelo(telefono, SavedStateHandle(), RutaAlta("Ana", "García", "", "52", "San Ficticio"))

    @Test fun `la firma de una paciente no se queda si los datos pasan a ser de otra`() {
        val alta = altaAbierta()
        alta.trazo(trazo, "dedo", organizacion)
        val ana = alta.borrador.datos
        alta.escribir(ana.copy(municipio = "Municipio Ficticio", nombre = "Ana ")) // sigue siendo ella
        assertEquals(1, alta.borrador.trazos.size)
        alta.escribir(ana.copy(nombre = "Beatriz", apellidoPaterno = "López"))
        assertEquals(0, alta.borrador.trazos.size)
        assertTrue(alta.estado.value.error!!.contains("volver a firmar"))
        assertEquals(listOf("firma"), alta.faltan(alta.borrador, organizacion))
    }

    @Test fun `una firma tomada con otro texto de consentimiento no se completa con el nuevo`() {
        val v2 = organizacion.copy(consentimiento = organizacion.consentimiento!!.copy(version = "prueba-2", parrafos = listOf("Otro texto.")))
        val v3 = organizacion.copy(consentimiento = organizacion.consentimiento!!.copy(version = "prueba-3")) // mismos párrafos
        for (nueva in listOf(v2, v3)) {
            val alta = altaAbierta()
            alta.trazo(trazo, "dedo", organizacion)
            alta.trazo(trazo, "dedo", nueva)
            assertEquals(0, alta.borrador.trazos.size)
            assertTrue(alta.estado.value.error!!.contains("consentimiento cambió"))
            alta.trazo(trazo, "dedo", nueva)
            assertEquals(1, alta.borrador.trazos.size)
            assertNull(alta.estado.value.error)
            alta.guardar(organizacion)
            assertEquals(0, alta.borrador.trazos.size)
        }
    }

    @Test fun `lo que se ve firmado es lo que se guarda`() {
        val alta = altaAbierta()
        repeat(201) { alta.trazo(trazo, "dedo", organizacion) }
        assertEquals(alta.borrador.trazos.size, alta.borrador.firma().trazos.size)
        assertTrue(alta.estado.value.error!!.contains("demasiados trazos"))
    }

    @Test fun `los datos no van a los respaldos del sistema`() {
        assertEquals(0, app.applicationInfo.flags and ApplicationInfo.FLAG_ALLOW_BACKUP)
        val reglas = app.resources.getXml(R.xml.sin_respaldo)
        val excluidos = mutableListOf<String>()
        var dentro = ""
        while (reglas.next() != org.xmlpull.v1.XmlPullParser.END_DOCUMENT) {
            if (reglas.eventType != org.xmlpull.v1.XmlPullParser.START_TAG) continue
            if (reglas.name == "exclude") excluidos += "$dentro:${reglas.getAttributeValue(null, "domain")}" else dentro = reglas.name
        }
        for (donde in listOf("cloud-backup", "device-transfer")) for (que in listOf("database", "sharedpref", "file")) assertTrue("$donde:$que" in excluidos)
    }
}
