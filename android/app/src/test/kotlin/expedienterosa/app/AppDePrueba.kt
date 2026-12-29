package expedienterosa.app

import androidx.work.testing.WorkManagerTestInitHelper
import expedienterosa.app.datos.Base
import expedienterosa.app.datos.SecretosCifrados
import expedienterosa.app.datos.Telefono
import expedienterosa.app.datos.TrabajoSync
import expedienterosa.nucleo.ClienteApi
import expedienterosa.nucleo.Falla
import expedienterosa.nucleo.Secretos
import expedienterosa.nucleo.ServidorFalso
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import javax.crypto.KeyGenerator

/** La app con un servidor HTTP que cumple el contrato, en vez del de verdad. Room y el cifrado son los reales. */
class AppDePrueba : AppRosa() {
    val servidor by lazy { ServidorFalso() }
    /** Robolectric no trae el Keystore: la llave vive en memoria. El de verdad lo prueba la instrumentada. */
    private val clave = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
    var archivo = Base.ARCHIVO
    var reloj: Clock = Clock.fixed(Instant.parse("2026-12-23T16:00:00Z"), ZoneOffset.ofHours(-6))

    override var telefono: Telefono
        get() = _telefono ?: nuevo().also { _telefono = it }
        set(valor) { _telefono = valor }
    private var _telefono: Telefono? = null

    /** Para probar qué pasa si el teléfono no puede guardar el token. */
    var fallaAlGuardarToken: Falla? = null
    val secretos: Secretos by lazy {
        val deVerdad = SecretosCifrados(this) { clave }
        object : Secretos by deVerdad {
            override fun guardar(llave: String, valor: String?) {
                if (llave == ClienteApi.TOKEN && valor != null) fallaAlGuardarToken?.let { throw it }
                deVerdad.guardar(llave, valor)
            }
        }
    }

    /** Como si el proceso hubiera muerto: otra conexión sobre los mismos archivos. */
    fun reiniciar() {
        repeat(200) { if (_telefono?.sync?.value?.trabajando == true) Thread.sleep(25) }
        _telefono?.base?.close()
        _telefono = null
    }

    private fun nuevo() = Telefono(
        Base.abrir(this, archivo), secretos, ClienteApi(servidor.url, secretos, permitirHttp = true, esperaMs = 5_000),
        reloj,
        programar = { TrabajoSync.programar(this) }, alcance = CoroutineScope(SupervisorJob()),
    )

    override fun onCreate() {
        WorkManagerTestInitHelper.initializeTestWorkManager(this)
        super.onCreate()
    }
}
