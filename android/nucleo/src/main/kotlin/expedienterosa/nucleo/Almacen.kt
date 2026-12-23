package expedienterosa.nucleo

import kotlinx.serialization.Serializable

enum class EstadoEvento {
    /** Falta que el servidor lo confirme. Con [EventoGuardado.motivo], ya lo rechazó y se vuelve a intentar. */
    PENDIENTE,
    /** El teléfono no lo puede leer. No se manda ni se borra: se ve en pantalla. */
    APARTADO,
    /** El servidor ya lo tiene. Se guarda 7 días por si restauran un respaldo más viejo. */
    CONFIRMADO,
}

/** Un evento en el teléfono. [json] es como se capturó y así viaja siempre, aunque la app se haya actualizado. */
data class EventoGuardado(
    val llave: String,
    val json: String,
    val tipo: String,
    /** Aparte del JSON, para saber de quién es aunque el JSON se dañe. */
    val pacienteId: String,
    /** Id del estudio, visita o consentimiento que lleva dentro. */
    val registroId: String? = null,
    val creado: Long,
    /** Lugar en la cola; lo pone el almacén. */
    val orden: Long = 0,
    val estado: EstadoEvento = EstadoEvento.PENDIENTE,
    val confirmado: Long? = null,
    val conflictoId: String? = null,
    val motivo: String? = null,
    val reintentable: Boolean = false,
)

/** Una paciente en el teléfono. */
data class Ficha(
    val paciente: Paciente,
    /** La última del servidor que se conoce: las correcciones viajan con ella. */
    val version: Int = 1,
    val fusionadaEn: String? = null,
    val firmaGuardada: Boolean = false,
) {
    val id get() = paciente.id
}

/** Cuándo se bajó una comunidad. Sin [etag] hay que volver a bajarla. */
@Serializable
data class Preparacion(val comunidad: String, val pacientes: Int, val cuando: Long, val etag: String? = null)

/** Llaves de [Almacen.ajuste]. */
object Ajuste {
    const val EPOCA = "epoca"
    const val CURSOR = "cursor-decisiones"
    /** Fichas que hay que pedir una por una: la que quedó de una unión o la que tuvo un conflicto. */
    const val POR_PEDIR = "por-pedir"
    const val ORGANIZACION = "organizacion"
    /** En base64, para mostrarlo sin señal. */
    const val LOGO = "logo"
    const val JORNADAS = "jornadas"
    const val PREPARADA = "preparada:"
    /** Comunidad y estado de la jornada en curso. */
    const val COMUNIDAD = "comunidad"
    const val ENTIDAD = "entidad"
    const val DISPOSITIVO = "dispositivo"
    /** Alguien salió y falta borrar lo que ya está en el servidor. */
    const val POR_BORRAR = "por-borrar"
}

/**
 * Lo guardado en el teléfono. En la app es Room. Bloquea: se llama fuera del hilo principal.
 * Las reglas no van aquí sino en [Captura], [ColaEventos] y [Sincronizador].
 */
interface Almacen {
    /** Todo lo de [bloque] queda o nada queda. Se puede anidar. */
    fun <T> enTransaccion(bloque: () -> T): T

    /** La llave es única: si ya existe, falla y no pisa lo que estaba. */
    fun agregar(evento: EventoGuardado)
    /** Cambia un evento por otro en el mismo lugar de la cola. */
    fun reemplazar(llave: String, por: EventoGuardado)
    /** `PENDIENTE`, del más viejo al más nuevo, después de ese lugar de la cola. */
    fun porMandar(maximo: Int, despuesDe: Long): List<EventoGuardado>
    fun eventos(vararg estados: EstadoEvento): List<EventoGuardado>
    /** Actualiza estado, motivo, conflicto y fecha; el JSON no se toca. Si ya no está, no hace nada. */
    fun marcar(evento: EventoGuardado)
    fun reencolarConfirmados()
    fun borrarConfirmados(antesDe: Long)

    fun ficha(id: String): Ficha?
    fun fichas(): List<Ficha>
    fun guardar(ficha: Ficha)
    fun olvidarUniones()
    fun guardar(estudio: EstudioLocal)
    fun guardar(visita: Visita)
    fun visitas(pacientes: Collection<String>): List<Visita>
    /** Quita fichas, estudios y visitas que no estén en estas listas, y los eventos confirmados. */
    fun conservarSolo(fichas: Set<String>, registros: Set<String>)

    fun ajuste(llave: String): String?
    /** `null` lo borra. */
    fun ponerAjuste(llave: String, valor: String?)
    fun ajustes(prefijo: String): Map<String, String>
}

inline fun <reified T> Almacen.leer(llave: String): T? =
    ajuste(llave)?.let { runCatching { JsonContrato.decodeFromString<T>(it) }.getOrNull() }

inline fun <reified T> Almacen.escribir(llave: String, valor: T) = ponerAjuste(llave, JsonContrato.encodeToString(valor))

/** Agrega fichas por pedir una por una. */
internal fun Almacen.pedirDespues(id: String) =
    escribir(Ajuste.POR_PEDIR, (leer<Set<String>>(Ajuste.POR_PEDIR) ?: emptySet()) + id)

/** A qué ficha viva lleva cada una, siguiendo las uniones. */
object Uniones {
    /**
     * [destino] dice en cuál se unió cada ficha del teléfono, o `null`. Si la que quedó no está en el teléfono,
     * se sigue viendo la que sí está. Un círculo de uniones se queda en la de menor id: nunca desaparecen todas.
     */
    fun vivas(destino: Map<String, String?>): Map<String, String> = destino.keys.associateWith { inicio ->
        val camino = linkedSetOf(inicio)
        var actual = inicio
        while (true) {
            val siguiente = destino[actual]?.takeIf { it in destino } ?: break
            if (!camino.add(siguiente)) {
                actual = camino.dropWhile { it != siguiente }.min()
                break
            }
            actual = siguiente
        }
        actual
    }

    fun vivas(fichas: List<Ficha>): Map<String, String> = vivas(fichas.associate { it.id to it.fusionadaEn })
}
