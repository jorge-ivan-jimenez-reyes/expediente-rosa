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

    @Test fun `un alta que ya estaba rechazada en la versión anterior se arregla sin esperar otro rechazo`() = enFondo {
        val p = expedienterosa.nucleo.Paciente(
            id = "p", folio = "ER-ABC234", nombre = "Rosa", apellidoPaterno = "Ficticia", edad = 52, edadEn = "2026-12-20", comunidad = "C",
            consentimiento = "2026-12-20T10:00:00-06:00", creadaPor = "Ana", creada = "2026-12-20T10:00:00-06:00",
        )
        baseVieja("rechazada.db") { db ->
            db.execSQL("INSERT INTO ficha (id, folio, nombre, apellidoPaterno, edad, edadEn, comunidad, consentimiento, creadaPor, creada, version, firmaGuardada) VALUES ('p','ER-ABC234','Rosa','Ficticia',52,'2026-12-20','C','2026-12-20T10:00:00-06:00','Ana','2026-12-20T10:00:00-06:00',1,0)")
            fun evento(llave: String, tipo: String, estado: String, motivo: String?, reintentable: Int) = db.execSQL(
                "INSERT INTO evento (llave, json, tipo, pacienteId, creado, estado, motivo, reintentable) VALUES (?, ?, ?, 'p', 1, ?, ?, ?)",
                arrayOf<Any?>(llave, JsonContrato.encodeToString<expedienterosa.nucleo.Evento>(expedienterosa.nucleo.Evento.DeAlta(llave, p)), tipo, estado, motivo, reintentable),
            )
            evento("mala", "alta", "PENDIENTE", "dato-invalido:paciente.municipio", 0)
            evento("incierta", "visita", "PENDIENTE", "error-interno", 1)
            evento("sin-respuesta", "visita", "PENDIENTE", null, 0)
        }
        val antes = almacen.eventos(EstadoEvento.PENDIENTE).associate { it.llave to it.enviado }
        assertEquals(mapOf("mala" to false, "incierta" to true, "sin-respuesta" to true), antes)
        captura.corregir(almacen.ficha("p")!!, CamposEditables(municipio = "Municipio Ficticio"))
        val cola = almacen.eventos(EstadoEvento.PENDIENTE)
        assertEquals(listOf("alta", "visita", "visita"), cola.map { it.tipo }) // se arregló el alta misma
        assertTrue(cola.first().json.contains("Municipio Ficticio"))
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
