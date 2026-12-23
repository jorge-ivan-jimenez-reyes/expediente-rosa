package expedienterosa.app

import android.content.Context
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import expedienterosa.app.datos.Base
import expedienterosa.app.datos.SecretosCifrados
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith

/** Lo que Robolectric no puede probar: el Keystore y el SQLite del teléfono. No necesita servidor. */
@RunWith(AndroidJUnit4::class)
class TelefonoRealTest {
    private val contexto: Context = InstrumentationRegistry.getInstrumentation().targetContext

    @After fun limpiar() {
        SecretosCifrados(contexto).guardar("prueba", null)
        contexto.deleteDatabase("prueba.db")
    }

    @Test fun elKeystoreCifraYSigueLeyendoAlVolverAAbrir() {
        SecretosCifrados(contexto).guardar("prueba", "token-muy-secreto")
        assertEquals("token-muy-secreto", SecretosCifrados(contexto).leer("prueba"))
        val guardado = contexto.getSharedPreferences("secretos", Context.MODE_PRIVATE).getString("prueba", "")!!
        assertFalse(guardado.contains("token"))
        SecretosCifrados(contexto).guardar("prueba", null)
        assertNull(SecretosCifrados(contexto).leer("prueba"))
    }

    @Test fun cadaGuardadoLlegaAlDisco() {
        val base = Base.abrir(contexto, "prueba.db")
        fun pragma(nombre: String) = base.openHelper.writableDatabase.query("PRAGMA $nombre").use { it.moveToFirst(); it.getString(0) }
        assertEquals("truncate", pragma("journal_mode"))
        assertEquals("2", pragma("synchronous"))
        base.close()
    }
}
