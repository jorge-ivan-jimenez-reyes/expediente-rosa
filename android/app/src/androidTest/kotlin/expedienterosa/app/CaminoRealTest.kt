package expedienterosa.app

import android.os.Bundle
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.ComposeTimeoutException
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import expedienterosa.nucleo.ClienteApi
import expedienterosa.nucleo.EstadoEvento
import expedienterosa.nucleo.Secretos
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * El camino real contra una API de verdad. Cada paso es una corrida aparte: `android/probar-emulador.sh` quita la
 * señal, mata el proceso y la devuelve entre uno y otro. Sin sus argumentos, estas pruebas se omiten.
 */
@RunWith(AndroidJUnit4::class)
class CaminoRealTest {
    @get:Rule val c = createAndroidComposeRule<PantallaPrincipal>()
    private val datos: Bundle = InstrumentationRegistry.getArguments()
    /** Distingue esta corrida de las anteriores en la misma base. */
    private val marca get() = datos.getString("marca")!!
    private val telefono get() = (c.activity.application as AppRosa).telefono

    @Before fun conArgumentos() = assumeTrue("Falta «marca»: córrela con android/probar-emulador.sh", datos.getString("marca") != null)

    private fun esperar(texto: String, ms: Long = 60_000) = try {
        c.waitUntil(ms) { c.onAllNodesWithText(texto, substring = true).fetchSemanticsNodes().isNotEmpty() }
    } catch (e: ComposeTimeoutException) {
        val alaVista = c.onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsProperties.Text)).fetchSemanticsNodes().flatMap { it.config[SemanticsProperties.Text] }
        throw AssertionError("No apareció «$texto». En pantalla: $alaVista", e)
    }
    /** Con el teclado abierto el botón puede quedar debajo: se recorre la pantalla hasta él, como haría una persona. */
    private fun tocar(texto: String) {
        esperar(texto)
        val boton = c.onNode(hasText(texto) and hasClickAction() and !hasSetTextAction())
        runCatching { boton.performScrollTo() } // el que está fijo en la pantalla no se recorre
        c.waitForIdle()
        boton.performClick()
    }
    private fun escribir(campo: String, texto: String) = c.onNode(hasText(campo) and hasSetTextAction()).performScrollTo().performTextReplacement(texto)

    @Test fun paso1_entrarConSenal() {
        esperar("Usuario")
        escribir("Usuario", datos.getString("usuario")!!)
        escribir("Contraseña", datos.getString("contrasena")!!)
        tocar("Entrar")
        esperar("Apellido paterno")
    }

    @Test fun paso2_capturarEnModoAvion() {
        esperar("Sin señal. Todo se guarda en este teléfono.")
        escribir("Nombre", "Rosa")
        escribir("Apellido paterno", marca)
        escribir("Edad", "47")
        tocar("Es nueva")
        esperar("Falta: ")
        escribir("Comunidad", "Comunidad Ficticia")
        c.onNodeWithContentDescription("Espacio para la firma de la paciente").performScrollTo().performTouchInput {
            swipe(centerLeft.copy(x = width * 0.2f), centerRight.copy(x = width * 0.8f), 400)
        }
        tocar("Guardar")
        tocar("Registrar visita")
        esperar("Visita de hoy registrada")
        assertEquals(3, telefono.almacen.eventos(EstadoEvento.PENDIENTE).size)
    }

    /** Aquí la app ya murió y volvió la señal. */
    @Test fun paso3_llegoUnaSolaVez() {
        c.waitUntil(120_000) { telefono.almacen.eventos(EstadoEvento.PENDIENTE).isEmpty() }
        val secretos = object : Secretos {
            val valores = mutableMapOf<String, String?>()
            override fun leer(llave: String) = valores[llave]
            override fun guardar(llave: String, valor: String?) { valores[llave] = valor }
        }
        val api = ClienteApi(BuildConfig.API_URL, secretos, permitirHttp = BuildConfig.PERMITE_HTTP)
        secretos.guardar(ClienteApi.TOKEN, api.entrar(datos.getString("usuario")!!, datos.getString("contrasena")!!).token)
        val suyas = api.pacientes("Comunidad Ficticia", null).pacientes!!.filter { it.apellidoPaterno == marca }
        assertEquals(1, suyas.size)
        assertEquals(1, suyas.single().visitas.size)
        assertTrue("falta la firma en el servidor", suyas.single().firmaGuardada)
    }
}
