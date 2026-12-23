package expedienterosa.app

import android.database.sqlite.SQLiteException
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import expedienterosa.app.datos.AlmacenRoom
import expedienterosa.app.datos.Base
import expedienterosa.nucleo.CamposEditables
import expedienterosa.nucleo.Captura
import expedienterosa.nucleo.Cuenta
import expedienterosa.nucleo.EstadoEvento
import expedienterosa.nucleo.EstudioLocal
import expedienterosa.nucleo.EventoGuardado
import expedienterosa.nucleo.Firma
import expedienterosa.nucleo.NuevaPaciente
import expedienterosa.nucleo.NuevoEstudio
import expedienterosa.nucleo.ServidorFalso
import expedienterosa.nucleo.TipoEstudio
import expedienterosa.nucleo.JsonContrato
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.time.Clock

@RunWith(AndroidJUnit4::class)
class AlmacenRoomTest {
    private val app = ApplicationProvider.getApplicationContext<AppDePrueba>()
    private var base = Base.abrir(app, "prueba.db")
    private val almacen get() = AlmacenRoom(base)
    private val captura get() = Captura(almacen, Clock.systemDefaultZone()) { Cuenta("enfermeria-1", "enfermeria", "Rocío Ficticia") }

    @After fun cerrar() = base.close()

    private fun enFondo(bloque: () -> Unit) {
        var error: Throwable? = null
        Thread { try { bloque() } catch (e: Throwable) { error = e } }.apply { start(); join() }
        error?.let { throw it }
    }

    private fun alta() = captura.alta(
        NuevaPaciente("Rosa", "Ficticia", edad = "52", comunidad = "Comunidad Ficticia"), ServidorFalso.ORGANIZACION,
        Firma.de("dedo", listOf(listOf(0f to 0f, 1f to 1f))),
    )
    private fun evento(llave: String) = EventoGuardado(llave, "{}", "visita", "p", creado = 1)

    @Test fun `lo guardado sigue ahí al volver a abrir`() = enFondo {
        val f = alta()
        captura.estudio(f.id, NuevoEstudio(TipoEstudio.PAPANICOLAOU))
        val cola = almacen.eventos(EstadoEvento.PENDIENTE)
        base.close()
        base = Base.abrir(app, "prueba.db")
        assertEquals(f, almacen.ficha(f.id))
        assertEquals(cola, almacen.eventos(EstadoEvento.PENDIENTE))
        assertEquals(listOf("alta", "consentimiento", "visita", "estudio"), cola.map { it.tipo })
    }

    @Test fun `si algo falla a la mitad no queda nada`() = enFondo {
        almacen.agregar(evento("repetida"))
        assertThrows(SQLiteException::class.java) {
            almacen.enTransaccion {
                alta()
                almacen.guardar(EstudioLocal("e", "p", "mastografia", "2026-01-01"))
                almacen.agregar(evento("repetida"))
            }
        }
        assertEquals(0, almacen.fichas().size)
        assertEquals(listOf("repetida"), almacen.eventos(EstadoEvento.PENDIENTE).map { it.llave })
    }

    @Test fun `reemplazar conserva el lugar en la cola y marcar no toca el JSON`() = enFondo {
        listOf("a", "b", "c").forEach { almacen.agregar(evento(it)) }
        almacen.reemplazar("b", evento("b2"))
        assertEquals(listOf("a", "b2", "c"), almacen.porMandar(10, 0).map { it.llave })
        val a = almacen.porMandar(1, 0).single()
        almacen.marcar(a.copy(json = "otro", estado = EstadoEvento.CONFIRMADO, confirmado = 5))
        assertEquals("{}", almacen.eventos(EstadoEvento.CONFIRMADO).single().json)
        assertEquals(listOf("b2", "c"), almacen.porMandar(10, a.orden).map { it.llave })
        almacen.reencolarConfirmados()
        assertEquals(listOf("a", "b2", "c"), almacen.porMandar(10, 0).map { it.llave })
    }

    @Test fun `conservar solo lo que falta mandar, aunque haya miles`() = enFondo {
        almacen.enTransaccion { repeat(1500) { almacen.guardar(EstudioLocal("e$it", "p$it", "mastografia", "2026-01-01")) } }
        val f = alta()
        val e = captura.estudio(f.id, NuevoEstudio(TipoEstudio.MASTOGRAFIA))
        almacen.conservarSolo(setOf(f.id), setOf(e.id))
        assertEquals(listOf(e.id), base.tablas().idsEstudio())
        captura.corregir(almacen.ficha(f.id)!!, CamposEditables(nombre = "Rosalía"))
        assertEquals("Rosalía", almacen.ficha(f.id)!!.paciente.nombre)
    }

    @Test fun `cada guardado llega al disco antes de contestar`() = enFondo {
        base.openHelper.writableDatabase.query("PRAGMA synchronous").use { it.moveToFirst(); assertEquals(2, it.getInt(0)) }
        // El modo del diario no: Robolectric lo pone en memoria. Lo revisa la instrumentada.
    }

    /** Una base como la dejaba la versión 1, con [llenar] encima. */
    private fun baseVieja(nombreArchivo: String, llenar: (android.database.sqlite.SQLiteDatabase) -> Unit) {
        val esquema = JsonContrato.parseToJsonElement(java.io.File("esquemas/expedienterosa.app.datos.Base/1.json").readText()).jsonObject["database"]!!.jsonObject
        val archivo = app.getDatabasePath(nombreArchivo).apply { parentFile!!.mkdirs() }
        android.database.sqlite.SQLiteDatabase.openOrCreateDatabase(archivo, null).use { db ->
            for (tabla in esquema["entities"]!!.jsonArray.map { it.jsonObject }) {
                val nombre = tabla["tableName"]!!.jsonPrimitive.content
                val indices = tabla["indices"]?.jsonArray.orEmpty().map { it.jsonObject }
                for (o in listOf(tabla) + indices) db.execSQL(o["createSql"]!!.jsonPrimitive.content.replace("\${TABLE_NAME}", nombre))
            }
            for (q in esquema["setupQueries"]!!.jsonArray) db.execSQL(q.jsonPrimitive.content)
            llenar(db)
            db.version = 1
        }
        base.close()
        base = Base.abrir(app, nombreArchivo)
    }

    @Test fun `una base de la versión anterior conserva lo que falta mandar`() = enFondo {
        baseVieja("vieja.db") {
            it.execSQL("INSERT INTO evento (llave, json, tipo, pacienteId, creado, estado, reintentable) VALUES ('k', '{}', 'actualizacion', 'p', 1, 'PENDIENTE', 0)")
        }
        val e = almacen.eventos(EstadoEvento.PENDIENTE).single()
        assertEquals(Triple("k", null, true), Triple(e.llave, e.cuenta, e.enviado)) // no se sabe si salió: no se toca
    }

    /** Rosa con el alta rechazada y el consentimiento esperándola, como los dejaba la versión 1. */
    private fun rechazadaEnLaVersion1(nombreArchivo: String) {
        // Los eventos son los que hace la captura de verdad.
        val f = alta()
        val (alta, consentimiento) = almacen.eventos(EstadoEvento.PENDIENTE)
        val visita = captura.visita(f.id).let { almacen.eventos(EstadoEvento.PENDIENTE).last() }
        val p = f.paciente
        baseVieja(nombreArchivo) { db ->
            db.execSQL(
                "INSERT INTO ficha (id, folio, nombre, apellidoPaterno, edad, edadEn, comunidad, consentimiento, creadaPor, creada, version, firmaGuardada) VALUES (?,?,?,?,?,?,?,?,?,?,1,0)",
                arrayOf<Any?>(p.id, p.folio, p.nombre, p.apellidoPaterno, p.edad, p.edadEn, p.comunidad, p.consentimiento, p.creadaPor, p.creada),
            )
            fun evento(e: EventoGuardado, motivo: String?, reintentable: Int) = db.execSQL(
                "INSERT INTO evento (llave, json, tipo, pacienteId, registroId, creado, estado, motivo, reintentable) VALUES (?, ?, ?, ?, ?, 1, 'PENDIENTE', ?, ?)",
                arrayOf<Any?>(e.llave, e.json, e.tipo, e.pacienteId, e.registroId, motivo, reintentable),
            )
            evento(alta, "dato-invalido:paciente.nombre", 0)
            evento(consentimiento, "paciente-pendiente", 1)
            evento(visita, "error-interno", 1)
        }
    }
    private fun leidos() = almacen.eventos(EstadoEvento.PENDIENTE).map { expedienterosa.nucleo.leerEvento(it.json)!! }

    @Test fun `un alta que ya estaba rechazada en la versión anterior se arregla sin esperar otro rechazo`() = enFondo {
        rechazadaEnLaVersion1("rechazada.db")
        assertEquals(listOf("alta" to false, "consentimiento" to true, "visita" to true), almacen.eventos(EstadoEvento.PENDIENTE).map { it.tipo to it.enviado })
        val antes = leidos().drop(1)
        captura.corregir(almacen.fichas().single(), CamposEditables(municipio = "Municipio Ficticio"))
        val alta = leidos().first() as expedienterosa.nucleo.Evento.DeAlta // se arregló el alta misma
        assertEquals("Municipio Ficticio" to "Rocío Ficticia", alta.paciente.municipio to alta.paciente.creadaPor)
        assertEquals(antes, leidos().drop(1)) // sigue siendo ella: su firma vale
    }

    @Test fun `al cambiar quién es, la firma que venía de la versión anterior no viaja`() = enFondo {
        rechazadaEnLaVersion1("firma.db")
        val nueva = Firma.de("dedo", listOf(listOf(0.3f to 0.3f, 0.9f to 0.9f)))
        captura.corregir(almacen.fichas().single(), CamposEditables(nombre = "Rosalba"), nueva, ServidorFalso.ORGANIZACION)
        assertEquals(listOf("alta", "consentimiento", "visita"), almacen.eventos(EstadoEvento.PENDIENTE).map { it.tipo })
        assertEquals(nueva, (leidos()[1] as expedienterosa.nucleo.Evento.DeConsentimiento).consentimiento.firma)
    }

    @Test fun `una base dañada no se borra`() = enFondo {
        base.close()
        val archivo = app.getDatabasePath("danada.db").apply { parentFile!!.mkdirs(); writeBytes(ByteArray(8192) { 7 }) }
        val antes = archivo.readBytes()
        base = Base.abrir(app, "danada.db")
        assertThrows(Exception::class.java) { almacen.fichas() }
        assertTrue(archivo.exists())
        assertArrayEquals(antes, archivo.readBytes())
    }

    @Test fun `un resultado que no mandó el servidor queda vacío, no pendiente`() = enFondo {
        almacen.guardar(EstudioLocal("e", "p", "papanicolaou", "2026-01-01", etapa = "interpretado"))
        base.openHelper.readableDatabase.query("SELECT resultado FROM estudio").use { it.moveToFirst(); assertNull(it.getString(0)) }
    }
}
