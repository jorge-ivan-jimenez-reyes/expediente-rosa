package expedienterosa.app

import android.app.Application
import expedienterosa.app.datos.Base
import expedienterosa.app.datos.SecretosCifrados
import expedienterosa.app.datos.Telefono
import expedienterosa.app.datos.TrabajoSync
import expedienterosa.nucleo.ClienteApi
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import java.time.Clock

open class AppRosa : Application() {
    /** Uno solo para la pantalla y para el trabajo en segundo plano: comparten el candado de la sincronización. */
    open val telefono: Telefono get() = unico

    private val unico by lazy {
        val secretos = SecretosCifrados(this)
        Telefono(
            base = Base.abrir(this),
            secretos = secretos,
            api = ClienteApi(BuildConfig.API_URL, secretos, permitirHttp = BuildConfig.PERMITE_HTTP),
            // La zona puede cambiar en el camino: se pregunta cada vez.
            reloj = RelojDelTelefono,
            programar = { TrabajoSync.programar(this) },
            alcance = CoroutineScope(SupervisorJob()),
        )
    }

    override fun onCreate() {
        super.onCreate()
        TrabajoSync.programarCadaTanto(this)
    }
}

private object RelojDelTelefono : Clock() {
    override fun getZone() = java.time.ZoneId.systemDefault()
    override fun withZone(zone: java.time.ZoneId): Clock = system(zone)
    override fun instant() = java.time.Instant.now()
}
