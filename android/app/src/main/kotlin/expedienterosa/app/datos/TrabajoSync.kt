package expedienterosa.app.datos

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import expedienterosa.app.AppRosa
import expedienterosa.nucleo.Falla
import expedienterosa.nucleo.TipoFalla
import java.util.concurrent.TimeUnit

/** Sincroniza al volver la señal, aunque la app esté cerrada o el teléfono se haya reiniciado. */
class TrabajoSync(contexto: Context, parametros: WorkerParameters) : CoroutineWorker(contexto, parametros) {
    override suspend fun doWork(): Result {
        val telefono = (applicationContext as AppRosa).telefono
        try {
            if (!telefono.haySesion()) return Result.success()
        } catch (_: Falla) {
            return Result.retry()
        }
        val r = telefono.ponerAlDia()
        return when (r.falla?.tipo) {
            null -> when {
                r.cola.porReintentar == 0 -> Result.success()
                RECHAZADOS in tags -> Result.retry()
                else -> Result.success().also { programarRechazados(applicationContext) }
            }
            // Repetirlo no lo arregla: hace falta una persona. La pantalla ya lo dice.
            TipoFalla.SESION_VENCIDA, TipoFalla.SIN_PERMISO, TipoFalla.APP_VIEJA, TipoFalla.SERVIDOR_VIEJO -> Result.success()
            else -> Result.retry()
        }
    }

    companion object {
        const val AHORA = "sincronizar"
        const val RECHAZADOS = "sincronizar-rechazados"
        const val CADA_TANTO = "sincronizar-cada-tanto"
        private val CON_RED = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

        /** En fila y no «conservar»: lo capturado mientras corre una vuelta necesita la siguiente. */
        fun programar(contexto: Context) {
            val trabajo = OneTimeWorkRequestBuilder<TrabajoSync>()
                .setConstraints(CON_RED)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(contexto).enqueueUniqueWork(AHORA, ExistingWorkPolicy.APPEND_OR_REPLACE, trabajo)
        }

        /**
         * Lo que el servidor no pudo guardar pero dijo que se intente después. Va aparte, con su propia espera cada vez
         * más larga, para que lo que se capture mientras tanto no espere detrás.
         */
        private fun programarRechazados(contexto: Context) {
            val trabajo = OneTimeWorkRequestBuilder<TrabajoSync>()
                .setConstraints(CON_RED)
                .setInitialDelay(1, TimeUnit.MINUTES)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 1, TimeUnit.MINUTES)
                .addTag(RECHAZADOS)
                .build()
            WorkManager.getInstance(contexto).enqueueUniqueWork(RECHAZADOS, ExistingWorkPolicy.KEEP, trabajo)
        }

        /** Baja las jornadas que coordinación programó, aunque nadie abra la app antes de salir. */
        fun programarCadaTanto(contexto: Context) {
            val trabajo = PeriodicWorkRequestBuilder<TrabajoSync>(6, TimeUnit.HOURS).setConstraints(CON_RED).build()
            WorkManager.getInstance(contexto).enqueueUniquePeriodicWork(CADA_TANTO, ExistingPeriodicWorkPolicy.KEEP, trabajo)
        }
    }
}
