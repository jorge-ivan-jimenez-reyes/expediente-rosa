package expedienterosa.app

import android.content.pm.ApplicationInfo
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.work.ListenableWorker
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.testing.TestListenableWorkerBuilder
import androidx.work.testing.WorkManagerTestInitHelper
import expedienterosa.app.datos.Telefono
import expedienterosa.app.datos.TrabajoSync
import expedienterosa.nucleo.Ajuste
import expedienterosa.nucleo.ClienteApi
import expedienterosa.nucleo.Cuenta
import expedienterosa.nucleo.EstadoEvento
import expedienterosa.nucleo.Falla
import expedienterosa.nucleo.Firma
import expedienterosa.nucleo.NuevaPaciente
import expedienterosa.nucleo.NuevoEstudio
import expedienterosa.nucleo.Organizacion
import expedienterosa.nucleo.TipoEstudio
import expedienterosa.nucleo.TipoFalla
import expedienterosa.nucleo.leer
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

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
