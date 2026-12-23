package expedienterosa.nucleo

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** Un evento en el teléfono. [json] es como se capturó y así viaja siempre, aunque la app se haya actualizado. */
data class EventoGuardado(val llave: String, val json: String)

/**
 * Dónde vive la cola. En la app será Room; [agregar] va en la misma transacción que guarda
 * a la paciente, el estudio o la visita, para que no quede uno sin el otro.
 */
interface AlmacenEventos {
    fun agregar(evento: EventoGuardado)

    /** Del más viejo al más nuevo, sin los de [excepto]. */
    fun siguientes(maximo: Int, excepto: Set<String>): List<EventoGuardado>

    fun borrar(llaves: Collection<String>)
}

/** Cómo terminó un POST /api/sync. */
sealed interface Envio {
    data class Recibido(val respuesta: RespuestaSync) : Envio

    /** 400: algún evento del lote no cumple el contrato. */
    data object Rechazado : Envio

    /** Cualquier otra cosa: sin red, sesión vencida, error del servidor. No se sabe si se aplicó. */
    data class SinRespuesta(val motivo: String) : Envio
}

data class ResultadoSincronizacion(
    val enviados: Int,
    /** Llaves que el servidor no aceptó. Siguen guardadas y se reintentan en la próxima vuelta. */
    val rechazados: Set<String>,
    val posiblesDuplicados: List<PosibleDuplicado>,
    val conflictos: List<CamposEnConflicto>,
    /** Por qué se detuvo antes de vaciar la cola, o `null` si terminó. */
    val interrupcion: String?,
)

/** La cola de lo capturado sin señal. Un evento solo se borra cuando el servidor confirma que ya lo tiene. */
class ColaEventos(
    private val almacen: AlmacenEventos,
    private val dispositivo: String,
    private val enviar: (cuerpo: String) -> Envio,
) {
    fun encolar(evento: Evento) =
        almacen.agregar(EventoGuardado(evento.llave, JsonContrato.encodeToString<Evento>(evento)))

    /**
     * Vacía la cola en lotes. Si se corta, lo que no se confirmó se queda para el siguiente intento.
     * Bloquea mientras espera al servidor: se llama fuera del hilo principal.
     */
    fun sincronizar(): ResultadoSincronizacion {
        var enviados = 0
        val rechazados = mutableSetOf<String>()
        val duplicados = mutableListOf<PosibleDuplicado>()
        val conflictos = mutableListOf<CamposEnConflicto>()
        fun fin(interrupcion: String?) = ResultadoSincronizacion(enviados, rechazados, duplicados, conflictos, interrupcion)

        fun mandar(lote: List<EventoGuardado>): Envio {
            val envio = enviar(cuerpo(lote))
            if (envio !is Envio.Recibido) return envio
            val r = envio.respuesta
            if (r.aplicados + r.repetidos != lote.size) return Envio.SinRespuesta("respuesta incompleta")
            almacen.borrar(lote.map { it.llave })
            enviados += lote.size
            duplicados += r.posiblesDuplicados
            conflictos += r.conflictos
            return envio
        }

        while (true) {
            val lote = almacen.siguientes(TAMANO_LOTE, rechazados)
            if (lote.isEmpty()) return fin(null)
            when (val envio = mandar(lote)) {
                is Envio.Recibido -> {}
                is Envio.SinRespuesta -> return fin(envio.motivo)
                // Se mandan uno por uno para que el malo no atore a los demás.
                Envio.Rechazado -> for (evento in lote) {
                    when (val uno = mandar(listOf(evento))) {
                        is Envio.Recibido -> {}
                        is Envio.SinRespuesta -> return fin(uno.motivo)
                        Envio.Rechazado -> rechazados += evento.llave
                    }
                }
            }
        }
    }

    private fun cuerpo(lote: List<EventoGuardado>): String = buildJsonObject {
        put("dispositivo", dispositivo)
        putJsonArray("eventos") { lote.forEach { add(JsonContrato.parseToJsonElement(it.json)) } }
    }.toString()

    private companion object {
        const val TAMANO_LOTE = 100
    }
}
