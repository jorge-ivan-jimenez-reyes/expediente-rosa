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
import expedienterosa.nucleo.TipoFalla
import java.util.concurrent.TimeUnit

/** Sincroniza al volver la señal, aunque la app esté cerrada o el teléfono se haya reiniciado. */
class TrabajoSync(contexto: Context, parametros: WorkerParameters) : CoroutineWorker(contexto, parametros) {
    override suspend fun doWork(): Result {
        val telefono = (applicationContext as AppRosa).telefono
        if (!telefono.haySesion()) return Result.success()
        return when (telefono.ponerAlDia().falla?.tipo) {
            null -> Result.success()
            // Repetirlo no lo arregla: hace falta una persona. La pantalla ya lo dice.
            TipoFalla.SESION_VENCIDA, TipoFalla.SIN_PERMISO, TipoFalla.APP_VIEJA, TipoFalla.SERVIDOR_VIEJO -> Result.success()
            else -> Result.retry()
        }
    }

    companion object {
        const val AHORA = "sincronizar"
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

        /** Baja las jornadas que coordinación programó, aunque nadie abra la app antes de salir. */
        fun programarCadaTanto(contexto: Context) {
            val trabajo = PeriodicWorkRequestBuilder<TrabajoSync>(6, TimeUnit.HOURS).setConstraints(CON_RED).build()
            WorkManager.getInstance(contexto).enqueueUniquePeriodicWork(CADA_TANTO, ExistingPeriodicWorkPolicy.KEEP, trabajo)
        }
    }
}
