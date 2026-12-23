package expedienterosa.app

import android.graphics.Bitmap
import android.graphics.Canvas
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.view.WindowManager
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.ComposeTimeoutException
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import expedienterosa.app.datos.Base
import expedienterosa.nucleo.Ajuste
import expedienterosa.nucleo.Campo
import expedienterosa.nucleo.Colores
import expedienterosa.nucleo.EstadoEvento
import expedienterosa.nucleo.Etiquetas
import expedienterosa.nucleo.Firma
import expedienterosa.nucleo.Formulario
import expedienterosa.nucleo.JsonContrato
import expedienterosa.nucleo.NuevaPaciente
import expedienterosa.nucleo.NuevoEstudio
import expedienterosa.nucleo.Organizacion
import expedienterosa.nucleo.ParDuplicado
import expedienterosa.nucleo.PacienteRemota
import expedienterosa.nucleo.ResultadoEstudio
import expedienterosa.nucleo.ServidorFalso
import expedienterosa.nucleo.TipoEstudio
import expedienterosa.nucleo.escribir
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowNetworkCapabilities
import java.io.File

/** Las pantallas de verdad sobre Room y un servidor HTTP. Deja una captura de cada una en `build/capturas`. */
@RunWith(AndroidJUnit4::class)
class PantallasTest {
    @get:Rule val c = createEmptyComposeRule()
    private val app = ApplicationProvider.getApplicationContext<AppDePrueba>()
    private val servidor get() = app.servidor
    private lateinit var pantalla: ActivityScenario<PantallaPrincipal>

    @Before fun conSenal() {
        val redes = app.getSystemService(ConnectivityManager::class.java)
        val red = ShadowNetworkCapabilities.newInstance().also { shadowOf(it).addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) }
        shadowOf(redes).setNetworkCapabilities(redes.activeNetwork, red)
    }

    @After fun cerrar() {
        if (::pantalla.isInitialized) pantalla.close()
        app.reiniciar()
        servidor.close()
    }

    // Ayudas

    private fun abrir() { pantalla = ActivityScenario.launch(PantallaPrincipal::class.java) }
    private fun esperar(texto: String) = hasta("no apareció «$texto»") { c.onAllNodesWithText(texto, substring = true).fetchSemanticsNodes().isNotEmpty() }
    private fun hasta(que: String, listo: () -> Boolean) {
        try {
            c.waitUntil(que, 30_000) { c.waitForIdle(); listo() } // sin esto la pantalla no avanza mientras espera
        } catch (e: ComposeTimeoutException) {
            captura("falla")
            throw e
        }
    }
    private fun boton(texto: String) = c.onNode(hasText(texto) and hasClickAction() and !hasSetTextAction())
    private fun tocar(texto: String) { esperar(texto); boton(texto).performClick() }
    private fun campo(titulo: String) = c.onNode(hasText(titulo) and hasSetTextAction())
    private fun ver(texto: String) = c.onAllNodesWithText(texto, substring = true).onFirst().assertExists()

    private fun entrar(rol: String) {
        abrir()
        esperar("Usuario")
        campo("Usuario").performTextInput("$rol-1")
        campo("Contraseña").performTextInput("secreta")
        tocar("Entrar")
        esperar("Apellido paterno")
    }

    private fun captura(nombre: String) {
        c.waitForIdle()
        pantalla.onActivity { a ->
            val v = a.window.decorView
            val mapa = Bitmap.createBitmap(v.width, v.height, Bitmap.Config.ARGB_8888).also { v.draw(Canvas(it)) }
            File("build/capturas").apply { mkdirs() }.resolve("$nombre.png").outputStream().use { mapa.compress(Bitmap.CompressFormat.PNG, 90, it) }
        }
    }

    private fun firmar() {
        c.onNodeWithContentDescription("Espacio para la firma de la paciente").performScrollTo().performTouchInput {
            swipe(centerLeft.copy(x = width * 0.2f), center.copy(y = height * 0.3f), 300)
            swipe(center.copy(y = height * 0.3f), centerRight.copy(x = width * 0.8f), 300)
        }
    }

    private fun <T> enBase(b: () -> T): T = runBlocking(Dispatchers.IO) { b() }

    /** Deja en el servidor una paciente con estudio, capturada desde otro lado. */
    private fun sembrar(nombre: String = "María Guadalupe", paterno: String = "Hernández", comunidad: String = "San Ficticio"): String {
        val id = "p-${servidor.pacientes.size + 1}"
        servidor.aplicar(JsonContrato.decodeFromString("""{"llave":"alta-$id","tipo":"alta","paciente":{"id":"$id","folio":"ER-ABC23$id","nombre":"$nombre","apellidoPaterno":"$paterno","edad":52,"edadEn":"2025-11-01","comunidad":"$comunidad","consentimiento":"2025-11-01T10:00:00-06:00","creadaPor":"otra","creada":"2025-11-01T10:00:00-06:00"}}"""))
        servidor.aplicar(JsonContrato.decodeFromString("""{"llave":"visita-$id","tipo":"visita","visita":{"id":"v-$id","pacienteId":"$id","fecha":"2025-11-01T10:00:00-06:00","comunidad":"$comunidad","registradaPor":"otra"}}"""))
        servidor.aplicar(JsonContrato.decodeFromString("""{"llave":"estudio-$id","tipo":"estudio","estudio":{"id":"e-$id","pacienteId":"$id","tipo":"mastografia","fecha":"2025-11-01T10:00:00-06:00","resultado":"anormal","clasificacion":"BI-RADS 4","conducta":"referencia","registradoPor":"otra","visitaId":"v-$id","etapa":"interpretado"}}"""))
        return id
    }

    private fun bajar(comunidad: String) {
        tocar("Jornada")
        esperar("Preparar jornada")
        campo("Comunidad").performScrollTo().performTextReplacement(comunidad)
        boton("Bajar").performScrollTo().performClick()
        esperar("en el teléfono")
    }

    // Recorridos

    @Test fun `enfermería baja la comunidad, da de alta con firma, registra la visita y sincroniza`() {
        sembrar()
        entrar("enfermeria")
        captura("02-buscar-vacio")
        bajar("San Ficticio")
        captura("03-jornada")
        tocar("Buscar")
        esperar("Ya vinieron")
        captura("04-ya-vinieron")
        campo("Nombre").performTextInput("Rosa")
        campo("Apellido paterno").performTextInput("Inventada")
        campo("Edad").performTextInput("47")
        tocar("Es nueva")
        esperar("Falta: firma")
        ver("Texto ficticio de prueba.")
        firmar()
        esperar("Guardar")
        captura("05-alta-firmada")
        tocar("Guardar")
        esperar("Rosa Inventada")
        tocar("Registrar visita")
        esperar("Visita de hoy registrada")
        boton("Visita de hoy registrada").assertIsNotEnabled()
        captura("06-expediente-enfermeria")
        c.onNodeWithContentDescription("Atrás").performClick()
        tocar("Jornada")
        esperar("registros por mandar")
        tocar("Sincronizar")
        hasta("no llegaron los 4 registros") { servidor.registros.size == 4 }
        esperar("0")
        val nueva = servidor.pacientes.values.single { it["apellidoPaterno"]!!.jsonPrimitive.content == "Inventada" }
        assertEquals("San Ficticio", nueva["comunidad"]!!.jsonPrimitive.content)
        assertEquals("2026-12-23", nueva["edadEn"]!!.jsonPrimitive.content)
        assertTrue(servidor.registros.values.any { it["firma"]?.jsonObject?.get("trazos") != null })
    }

    @Test fun `reconoce a la que regresa y dice por qué, sin enseñar resultados a enfermería`() {
        sembrar()
        entrar("enfermeria")
        bajar("San Ficticio")
        tocar("Buscar")
        campo("Nombre").performTextInput("Ma. Lupe")
        campo("Apellido paterno").performTextInput("Hernandes")
        esperar("Es ella")
        ver("apellido paterno parecido")
        captura("07-candidata")
        tocar("Es ella")
        esperar("Resultados: solo médico")
        ver("Interpretado")
        c.onNodeWithText("Anormal").assertDoesNotExist()
        c.onNodeWithText("BI-RADS 4", substring = true).assertDoesNotExist()
        c.onNodeWithText("Agregar estudio").assertDoesNotExist()
    }

    @Test fun `el médico ve el resultado y agrega un estudio`() {
        sembrar()
        entrar("medico")
        bajar("San Ficticio")
        tocar("Buscar")
        tocar("Hernández, María Guadalupe")
        esperar("BI-RADS 4 · Referencia")
        ver("Anormal")
        c.onNodeWithText("Registrar visita").assertDoesNotExist()
        captura("08-expediente-medico")
        tocar("Agregar estudio")
        esperar("Falta: tipo")
        c.onNode(hasText("Tipo") and !hasText("Falta: tipo")).performClick()
        tocar("Mastografía")
        c.onNode(hasText("Clasificación")).performClick()
        tocar("BI-RADS 5")
        esperar("Va a entrar a seguimiento: BI-RADS 5.")
        captura("09-estudio")
        tocar("Guardar")
        esperar("23 de diciembre de 2026")
        assertEquals(listOf("visita", "estudio"), enBase { app.telefono.almacen.eventos(EstadoEvento.PENDIENTE) }.map { it.tipo })
    }

    @Test fun `editar solo manda lo que cambió y no deja borrar`() {
        val id = sembrar()
        entrar("enfermeria")
        bajar("San Ficticio")
        tocar("Buscar")
        tocar("Hernández, María Guadalupe")
        tocar("Editar datos")
        esperar("Apellido materno")
        ver("Sin cambios")
        campo("Nombre").performTextReplacement("")
        esperar("Sin cambios")
        campo("Nombre").performTextReplacement("Guadalupe")
        captura("10-editar")
        tocar("Guardar")
        esperar("Guadalupe Hernández")
        val evento = enBase { app.telefono.almacen.eventos(EstadoEvento.PENDIENTE) }.single().json
        assertEquals("""{"nombre":"Guadalupe"}""", JsonContrato.parseToJsonElement(evento).jsonObject["actualizacion"]!!.jsonObject["campos"].toString())
        assertTrue(id in evento)
    }

    @Test fun `coordinación une con confirmación y se entera si alguien decidió antes`() {
        val a = sembrar("María", "Pérez")
        val b = sembrar("Mariana", "Pérez")
        fun remota(id: String) = JsonContrato.decodeFromJsonElement(PacienteRemota.serializer(), servidor.pacientes[id]!!)
        servidor.pares += ParDuplicado("duplicado:1", 0.91, "nombre parecido, misma comunidad", remota(a), remota(b))
        entrar("coordinacion")
        tocar("Revisión")
        esperar("¿Es la misma persona?")
        captura("11-revision")
        tocar("Unir")
        esperar("¿Unir estos dos expedientes?")
        c.onAllNodesWithText("Unir")[1].performClick()
        esperar("Nada por revisar")
        assertEquals(1, servidor.decisiones.size)

        servidor.pares += ParDuplicado("duplicado:2", 0.9, "nombre parecido", remota(a), remota(b))
        c.onNodeWithContentDescription("Actualizar").performClick()
        esperar("¿Es la misma persona?")
        servidor.enVezDe = { if (it.metodo == "POST" && it.ruta.startsWith("/duplicados")) { servidor.pares.clear(); 409 to """{"error":"Ya se habían unido."}""" } else null }
        tocar("Son distintas")
        esperar("Ya se habían unido. Vale la decisión que ya estaba en el servidor.")
    }

    @Test fun `si una de las dos cambió después de verla, no se une y se vuelve a comparar`() {
        val (a, b) = sembrar("María", "Pérez") to sembrar("Mariana", "Pérez")
        fun remota(id: String) = JsonContrato.decodeFromJsonElement(PacienteRemota.serializer(), servidor.pacientes[id]!!)
        servidor.pares += ParDuplicado("duplicado:1", 0.91, "nombre parecido", remota(a), remota(b))
        entrar("coordinacion")
        tocar("Revisión")
        esperar("Mariana")
        servidor.aplicar(JsonContrato.decodeFromString("""{"tipo":"actualizacion","llave":"otra","actualizacion":{"pacienteId":"$b","campos":{"nombre":"Josefina"},"versionBase":1,"autor":"otra"}}"""))
        servidor.pares[0] = ParDuplicado("duplicado:1", 0.7, "mismo apellido", remota(a), remota(b))
        tocar("Unir")
        esperar("¿Unir estos dos expedientes?")
        c.onAllNodesWithText("Unir")[1].performClick()
        esperar("Josefina")
        ver("cambió desde que la viste")
        c.onNodeWithText("Vale la decisión", substring = true).assertDoesNotExist()
        assertEquals(0, servidor.decisiones.size)
    }

    @Test fun `lo que alguien buscó no le aparece a la siguiente cuenta`() {
        entrar("medico")
        campo("Nombre").performTextInput("Guadalupe")
        campo("Apellido paterno").performTextInput("Buscada")
        tocar("Jornada")
        tocar("Salir")
        esperar("¿Salir?")
        c.onAllNodesWithText("Salir")[1].performClick()
        esperar("Usuario")
        campo("Usuario").performTextInput("enfermeria-1")
        campo("Contraseña").performTextInput("secreta")
        tocar("Entrar")
        esperar("Apellido paterno")
        c.onNodeWithText("Guadalupe").assertDoesNotExist()
        c.onNodeWithText("Buscada").assertDoesNotExist()
    }

    @Test fun `una comunidad que bajó incompleta se dice antes de salir`() {
        sembrar()
        val lista = "[" + servidor.pacientes.values.single() + ""","otra cosa"]"""
        servidor.enVezDe = { if (it.ruta.startsWith("/pacientes?")) 200 to lista else null }
        entrar("enfermeria")
        tocar("Jornada")
        campo("Comunidad").performScrollTo().performTextInput("San Ficticio")
        c.onNode(hasText("Bajar") and hasClickAction()).performScrollTo().performClick()
        esperar("1 paciente no se pudo bajar y no está en este teléfono")
        captura("16-incompleta")
    }

    @Test fun `enfermería se entera de que subió un resultado por confirmar`() {
        runBlocking {
            app.telefono.entrar("medico-1", "x")
            app.telefono.capturar {
                val f = alta(NuevaPaciente("Rosa", "Pendiente", edad = "40", comunidad = "C"), ServidorFalso.ORGANIZACION, FIRMA)
                estudio(f.id, NuevoEstudio(TipoEstudio.PAPANICOLAOU, ResultadoEstudio.ANORMAL, "Bethesda: HSIL"))
            }
            app.telefono.salir()
        }
        entrar("enfermeria")
        tocar("Jornada")
        esperar("se subió con una cuenta de enfermería")
        captura("17-por-confirmar")
        c.onNode(hasText("Entendido") and hasClickAction()).performScrollTo().performClick()
        hasta("no se quitó") { c.onAllNodesWithText("se subió con una cuenta de enfermería", substring = true).fetchSemanticsNodes().isEmpty() }
    }

    @Test fun `un aviso del que ya no se sabe de quién es dice que se está comprobando`() {
        entrar("enfermeria")
        enBase {
            val a = app.telefono.almacen
            for (llave in listOf(Ajuste.POR_CONFIRMAR, Ajuste.AVISAR + "enfermeria-1", Ajuste.AVISOS_REDIRIGIDOS)) a.escribir(llave, setOf("pap-1"))
            a.escribir(Ajuste.PACIENTE_POR_CONFIRMAR, mapOf("pap-1" to "ana"))
        }
        tocar("Jornada")
        esperar("Buscar a la paciente")
        enBase { app.telefono.almacen.ponerAjuste(Ajuste.PACIENTE_POR_CONFIRMAR, null) }
        esperar("se está comprobando de qué paciente es")
        ver("se subió con una cuenta de enfermería")
        c.onNodeWithText("Buscar a la paciente").assertDoesNotExist()
        c.onNodeWithText("versión anterior de la app", substring = true).assertDoesNotExist()
        captura("23-aviso-por-comprobar")
        // Nadie puede darse por enterado de algo que todavía no se sabe de quién es.
        c.onNode(hasText("Entendido") and hasClickAction()).assertDoesNotExist()
        enBase { app.telefono.almacen.escribir(Ajuste.PACIENTE_POR_CONFIRMAR, mapOf("pap-1" to "ana")) }
        esperar("Buscar a la paciente")
        c.onNode(hasText("Entendido") and hasClickAction()).performScrollTo().performClick()
        hasta("no se quitó") { c.onAllNodesWithText("se subió con una cuenta de enfermería", substring = true).fetchSemanticsNodes().isEmpty() }
    }

    @Test fun `el médico encuentra a la paciente desde el aviso aunque ya no esté en el teléfono`() {
        runBlocking {
            app.telefono.entrar("medico-1", "x")
            app.telefono.capturar {
                val f = alta(NuevaPaciente("Rosa", "Pendiente", edad = "40", comunidad = "C"), ServidorFalso.ORGANIZACION, FIRMA)
                estudio(f.id, NuevoEstudio(TipoEstudio.PAPANICOLAOU, ResultadoEstudio.ANORMAL, "Bethesda: HSIL"))
            }
            app.telefono.salir()
            app.telefono.entrar("enfermeria-1", "x")
            app.telefono.ponerAlDia()
            app.telefono.salir()
        }
        enBase {
            assertEquals(0, app.telefono.almacen.fichas().size)
            assertTrue(app.telefono.almacen.ajustes("").values.none { "Rosa" in it || "Pendiente" in it }) // solo quedan ids
        }
        entrar("medico")
        tocar("Jornada")
        esperar("se subió con una cuenta de enfermería")
        servidor.enVezDe = { if (it.ruta.startsWith("/pacientes/")) 503 to "" else null }
        c.onNode(hasText("Buscar a la paciente") and hasClickAction()).performScrollTo().performClick()
        esperar("El servidor tuvo un problema")
        servidor.enVezDe = { null }
        c.onNode(hasText("Buscar a la paciente") and hasClickAction()).performScrollTo().performClick()
        esperar("Rosa Pendiente")
        ver("Por confirmar")
        c.onNodeWithContentDescription("Atrás").performClick()
        esperar("Ver a Rosa Pendiente") // ya está en el teléfono
        captura("22-aviso-con-paciente")
    }

    @Test fun `lo que quedó en duda al restaurar un respaldo no sale entre sus visitas`() {
        val id = sembrar()
        runBlocking { app.telefono.entrar("medico-1", "x"); app.telefono.prepararComunidad("San Ficticio", "") }
        enBase { app.telefono.almacen.ponerAjuste("por-conciliar", """["e-$id"]""") }
        servidor.enVezDe = { if (it.ruta.startsWith("/pacientes")) 503 to "" else null }
        abrir()
        esperar("Hernández")
        c.onNode(hasText("Hernández", substring = true) and hasClickAction() and !hasSetTextAction()).performClick()
        esperar("Por conciliar")
        captura("18-por-conciliar")
        ver("Mastografía · 1 de noviembre de 2025")
        c.onNodeWithText("Anormal").assertDoesNotExist()
    }

    @Test fun `una paciente que el servidor ya no tiene lo dice y no deja capturar`() {
        val id = sembrar()
        runBlocking { app.telefono.entrar("enfermeria-1", "x"); app.telefono.prepararComunidad("San Ficticio", "") }
        servidor.enVezDe = { if (it.ruta.startsWith("/pacientes")) 503 to "" else null }
        fun verla() { abrir(); esperar("Hernández"); c.onNode(hasText("Hernández", substring = true) and hasClickAction() and !hasSetTextAction()).performClick() }
        enBase { app.telefono.almacen.ponerAjuste("fichas-por-conciliar", """["$id"]""") }
        verla()
        esperar("no ha vuelto a mandar a esta paciente")
        boton("Registrar visita").assertExists()
        enBase { app.telefono.almacen.ponerAjuste("no-estan", """["$id"]""") }
        esperar("ya no tiene a esta paciente")
        captura("19-ya-no-esta")
        for (b in listOf("Registrar visita", "Editar datos")) c.onNodeWithText(b).assertDoesNotExist()
    }

    @Test fun `lo capturado de una paciente que el servidor perdió dice su nombre y se manda al volver a registrarla`() {
        runBlocking { app.telefono.entrar("enfermeria-1", "x") }
        val restaurar = servidor.respaldo() // de antes de que otro teléfono la diera de alta
        val id = sembrar()
        runBlocking {
            app.telefono.prepararComunidad("San Ficticio", "")
            app.telefono.ponerAlDia()
            restaurar()
            // Sabe que restauraron, pero la señal se va antes de saber si la tiene: se puede capturar.
            servidor.enVezDe = { if (it.ruta.startsWith("/pacientes")) 503 to "" else null }
            app.telefono.ponerAlDia()
            app.telefono.capturar { visita(id) }
            servidor.enVezDe = { null }
            app.telefono.ponerAlDia()
        }
        assertEquals(0, servidor.pacientes.size)
        abrir()
        tocar("Jornada")
        esperar("María Guadalupe Hernández · Visita")
        ver("ya no tiene a esta paciente. Vuelve a registrarla con su firma")
        captura("23-perdida-jornada")
        c.onNode(hasText("Ver a María Guadalupe Hernández") and hasClickAction()).performScrollTo().performClick()
        esperar("1 registro suyo no se puede mandar")
        captura("24-perdida-expediente")
        c.onNodeWithText("Registrar visita").assertDoesNotExist()
        tocar("Volver a registrarla")
        esperar("Falta: firma")
        ver("Hernández")
        firmar()
        tocar("Guardar")
        esperar("Visita de hoy registrada")
        runBlocking { app.telefono.ponerAlDia(); app.telefono.ponerAlDia() }
        assertEquals(listOf(id), servidor.pacientes.keys.toList())
        assertEquals(setOf("visita", "firma"), servidor.registros.values.map { if ("firma" in it) "firma" else "visita" }.toSet())
        assertEquals(0, enBase { app.telefono.almacen.eventos(EstadoEvento.PENDIENTE) }.size)
    }

    @Test fun `con algo apartado no dice que está al día`() {
        servidor.enVezDe = { if (it.ruta == "/sync") 503 to "" else null } // al entrar ya se está mandando: que no se la lleve antes de dañarla
        entrar("enfermeria")
        runBlocking { app.telefono.capturar { alta(NuevaPaciente("Rosa", "Apartada", edad = "40", comunidad = "C"), ServidorFalso.ORGANIZACION, FIRMA) } }
        enBase { app.telefono.almacen.apply { eventos(EstadoEvento.PENDIENTE).last().let { reemplazar(it.llave, it.copy(json = "{")) } } }
        runBlocking { app.telefono.ponerAlDia() } // espera a la vuelta que ya iba, que pudo leerla antes del daño
        servidor.enVezDe = { null }
        runBlocking { app.telefono.ponerAlDia() } // ya no lo intenta
        tocar("Jornada")
        esperar("El teléfono no lo puede leer")
        c.onNodeWithText("Todo al día").assertDoesNotExist()
    }

    @Test fun `con la sesión vencida el médico deja de ver el resultado y puede volver a entrar`() {
        sembrar()
        runBlocking { app.telefono.entrar("medico-1", "x"); app.telefono.prepararComunidad("San Ficticio", "") }
        servidor.enVezDe = { if (it.ruta == "/sync" || it.ruta.startsWith("/decisiones")) 503 to "" else null }
        abrir()
        esperar("Hernández")
        c.onNode(hasText("Hernández", substring = true) and hasClickAction() and !hasSetTextAction()).performClick()
        esperar("Anormal")
        servidor.enVezDe = { null }
        servidor.sesiones.clear()
        runBlocking { app.telefono.ponerAlDia() }
        esperar("Vuelve a entrar para ver los resultados")
        c.onNodeWithText("Anormal").assertDoesNotExist()
        boton("Agregar estudio").assertExists()
        captura("20-sesion-vencida-expediente")
    }

    @Test fun `revisión solo la ve coordinación`() {
        entrar("enfermeria")
        c.onNodeWithText("Revisión").assertDoesNotExist()
    }

    @Test fun `lo que el servidor no aceptó se ve con nombre y motivo, y se arregla`() {
        entrar("enfermeria")
        runBlocking {
            app.telefono.capturar { alta(NuevaPaciente("Rosa", "Rechazada", edad = "40", comunidad = "San Ficticio"), ServidorFalso.ORGANIZACION, FIRMA) }
        }
        servidor.enVezDe = { p -> if (p.ruta == "/sync") 200 to respuestaQueRechaza(p.texto) else null }
        tocar("Jornada")
        tocar("Sincronizar")
        esperar("1 registro no se pudo mandar")
        ver("Rosa Rechazada · Alta")
        ver("El servidor no aceptó el dato «nombre»")
        captura("12-rechazado")
        tocar("Buscar")
        fun verla() { esperar("Rechazada, Rosa"); c.onNode(hasText("Rechazada, Rosa") and hasClickAction()).performScrollTo().performClick(); esperar("Sin mandar") }
        campo("Comunidad").performScrollTo().performTextReplacement("San Ficticio")
        verla()
        boton("Editar datos").assertExists()
        // Otra cuenta la ve y sabe de quién es, pero no la corrige.
        pantalla.close()
        runBlocking { app.telefono.salir(); app.telefono.entrar("enfermeria-2", "x") }
        entrarYa()
        campo("Comunidad").performScrollTo().performTextReplacement("San Ficticio")
        verla()
        ver("La capturó Persona Ficticia de Enfermeria y solo se corrige con su cuenta.")
        c.onNodeWithText("Editar datos").assertDoesNotExist()
        captura("21-alta-de-otra-cuenta")
    }

    private fun entrarYa() { abrir(); esperar("Apellido paterno") }

    private fun respuestaQueRechaza(cuerpo: String): String {
        val eventos = JsonContrato.parseToJsonElement(cuerpo).jsonObject["eventos"] as kotlinx.serialization.json.JsonArray
        val r = eventos.joinToString(",") {
            val llave = it.jsonObject["llave"]!!
            if (it.jsonObject["tipo"]!!.jsonPrimitive.content == "alta") """{"llave":$llave,"estado":"rechazado","motivo":"dato-invalido:paciente.nombre","reintentable":false}"""
            else """{"llave":$llave,"estado":"aplicado"}"""
        }
        return """{"protocolo":1,"epoca":"${servidor.epoca}","resultados":[$r],"posiblesDuplicados":[]}"""
    }

    @Test fun `salir avisa lo que falta mandar y no lo borra`() {
        entrar("enfermeria")
        servidor.enVezDe = { if (it.ruta == "/sync") 503 to "" else null }
        runBlocking { app.telefono.capturar { alta(NuevaPaciente("Rosa", "Pendiente", edad = "40", comunidad = "C"), ServidorFalso.ORGANIZACION, FIRMA) } }
        tocar("Jornada")
        c.onNode(hasText("Salir") and hasClickAction()).performScrollTo().performClick()
        esperar("2 registros sin mandar. Se quedan guardados")
        c.onAllNodesWithText("Salir").fetchSemanticsNodes().size.let { c.onAllNodesWithText("Salir")[it - 1].performClick() }
        esperar("Contraseña")
        captura("01-entrar")
        assertEquals(2, enBase { app.telefono.almacen.eventos(EstadoEvento.PENDIENTE) }.size)
    }

    @Test fun `la sesión vencida deja seguir capturando y se vuelve a entrar sin perder nada`() {
        entrar("enfermeria")
        servidor.sesiones.clear()
        runBlocking { app.telefono.capturar { alta(NuevaPaciente("Rosa", "Pendiente", edad = "40", comunidad = "C"), ServidorFalso.ORGANIZACION, FIRMA) } }
        tocar("Jornada")
        tocar("Sincronizar")
        esperar("La sesión ya no vale.")
        captura("13-sesion-vencida")
        tocar("Entrar")
        esperar("Vuelve a entrar")
        campo("Contraseña").performTextInput("x")
        tocar("Entrar")
        hasta("no llegó la paciente") { servidor.pacientes.size == 1 }
    }

    @Test fun `girar el teléfono no borra lo escrito ni la firma`() {
        entrar("enfermeria")
        campo("Nombre").performTextInput("Rosa")
        campo("Apellido paterno").performTextInput("Girada")
        tocar("Es nueva")
        esperar("Falta: comunidad")
        firmar()
        pantalla.recreate()
        esperar("Falta: comunidad, edad de 12 a 110")
        c.onNodeWithContentDescription("Firma capturada").assertExists()
        campo("Nombre").assertExists()
        ver("Girada")
        c.onNodeWithContentDescription("Atrás").performClick()
        esperar("¿Salir sin guardar?")
    }

    @Test fun `tocar el recuadro sin mover el dedo no es firmar`() {
        entrar("enfermeria")
        campo("Nombre").performTextInput("Rosa")
        campo("Apellido paterno").performTextInput("Tocada")
        tocar("Es nueva")
        esperar("firma")
        val cuadro = { c.onNodeWithContentDescription("Espacio para la firma de la paciente").performScrollTo() }
        cuadro().performTouchInput { down(center); up() }
        c.onNodeWithContentDescription("Firma capturada").assertDoesNotExist()
        firmar()
        c.onNodeWithContentDescription("Firma capturada").assertExists()
    }

    @Test fun `la organización pone nombre, color, campos y texto, y se usan sin señal`() {
        servidor.organizacion = JsonContrato.encodeToJsonElement(
            Organizacion.serializer(),
            ServidorFalso.ORGANIZACION.copy(
                nombre = "Clínica Otra", colores = Colores("#1B4F8A", "#FFFFFF"), etiquetas = Etiquetas("CURP interna"), estudios = listOf("papanicolaou"),
                formulario = Formulario(Campo.OCULTO, Campo.OPCIONAL, Campo.OBLIGATORIO),
            ),
        )
        entrar("enfermeria")
        c.waitForIdle()
        pantalla.close()
        servidor.close()
        app.reiniciar()
        abrir()
        esperar("Clínica Otra")
        campo("Nombre").performTextInput("Rosa")
        campo("Apellido paterno").performTextInput("Sin Señal")
        tocar("Es nueva")
        esperar("CURP interna")
        ver("Entidad de nacimiento (opcional)")
        c.onNodeWithText("Municipio", substring = true).assertDoesNotExist()
        captura("14-otra-organizacion")
    }

    @Test fun `una base dañada bloquea la captura y no se borra`() {
        val archivo = app.getDatabasePath(Base.ARCHIVO).apply { parentFile!!.mkdirs(); writeBytes(ByteArray(8192) { 7 }) }
        abrir()
        esperar("No se pudo abrir lo guardado")
        captura("15-almacen-cerrado")
        c.onNodeWithText("Usuario").assertDoesNotExist()
        assertEquals(8192, archivo.length())
    }

    @Test fun `la ventana no se puede capturar ni sale en recientes`() {
        abrir()
        pantalla.onActivity { assertTrue(it.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0) }
    }

    @Test fun `con letra al doble y modo oscuro la acción sigue a la vista`() {
        RuntimeEnvironment.setFontScale(2f)
        RuntimeEnvironment.setQualifiers("+night")
        sembrar()
        entrar("medico")
        bajar("San Ficticio")
        captura("16-jornada-grande-oscuro")
        tocar("Buscar")
        c.onNode(hasScrollAction()).assertExists()
        c.onNode(hasText("Hernández, María Guadalupe")).performScrollTo().performClick()
        esperar("Agregar estudio")
        boton("Agregar estudio").assertIsDisplayed()
        captura("17-expediente-grande-oscuro")
    }

    @Test fun `todo lo que se toca mide al menos 48 y dice qué es`() {
        entrar("enfermeria")
        for (seccion in listOf("Buscar", "Jornada")) {
            tocar(seccion)
            c.waitForIdle()
            for (n in c.onAllNodes(hasClickAction()).fetchSemanticsNodes()) {
                val dp = n.touchBoundsInRoot.height / n.layoutInfo.density.density
                assertTrue("$seccion: ${n.config} mide $dp", dp >= 47.5f)
                val dice = SemanticsMatcher("texto") { s -> SemanticsProperties.Text in s.config || SemanticsProperties.ContentDescription in s.config || SemanticsProperties.EditableText in s.config }
                assertTrue("$seccion: sin nombre ${n.config}", dice.matches(n))
            }
        }
    }

    private companion object { val FIRMA = Firma.de("dedo", listOf(listOf(0.1f to 0.2f, 0.5f to 0.6f))) }
}
