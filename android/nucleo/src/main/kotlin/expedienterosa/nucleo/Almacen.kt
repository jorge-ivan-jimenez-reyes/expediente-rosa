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
    /** Login de quien lo capturó. */
    val cuenta: String? = null,
    /** Salió hacia el servidor y no se sabe que lo haya rechazado: ya no se cambia, o se perdería su respuesta. */
    val enviado: Boolean = false,
)

/** Una paciente en el teléfono. */
@Serializable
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
data class Preparacion(
    val comunidad: String,
    val pacientes: Int,
    val cuando: Long,
    val etag: String? = null,
    /** Las que mandó el servidor y esta versión no pudo leer: no están en el teléfono. */
    val faltan: Int = 0,
)

/** Llaves de [Almacen.ajuste]. */
object Ajuste {
    const val EPOCA = "epoca"
    /** Cuántos eventos van por envío, si el último se cortó por tiempo. */
    const val TAMANO_LOTE = "tamano-lote"
    const val CURSOR = "cursor-decisiones"
    /** Fichas que hay que pedir una por una: la que quedó de una unión o la que tuvo un conflicto. */
    const val POR_PEDIR = "por-pedir"
    /** Estudios y visitas que bajaron antes de que el servidor restaurara un respaldo y no han vuelto a bajar. */
    const val POR_CONCILIAR = "por-conciliar"
    /** Fichas que bajaron antes de que el servidor restaurara un respaldo y no ha vuelto a mandar. */
    const val FICHAS_POR_CONCILIAR = "fichas-por-conciliar"
    /** De esas, las que el servidor dijo que no tiene: no se les captura nada nuevo. */
    const val NO_ESTAN = "no-estan"
    /** Papanicolaous con lectura que se subieron con una cuenta de enfermería: el servidor los dejó pendientes. */
    const val POR_CONFIRMAR = "por-confirmar"
    /** De esos, los que a esta cuenta le falta leer: la que capturó y la que subió. Le sigue el login. */
    const val AVISAR = "avisar:"
    /** De qué paciente es cada uno de los por confirmar. Solo ids: el nombre se baja con los permisos de quien abre el aviso. */
    const val PACIENTE_POR_CONFIRMAR = "paciente-por-confirmar"
    /**
     * De esos, los que se sabe de quién son por una unión del servidor. Si restauran un respaldo se olvida de quién eran,
     * y mientras no se vuelva a saber, la pantalla dice que se está comprobando.
     */
    const val AVISOS_REDIRIGIDOS = "avisos-redirigidos"
    /** Los que apuntó una versión que no decía a quién avisar: le salen a cada cuenta hasta que los lea. */
    const val AVISOS_HEREDADOS = "avisos-heredados"
    /** De esos, los que ya leyó una cuenta. Le sigue el login. */
    const val AVISOS_LEIDOS = "avisos-leidos:"
    /** Quién usa el teléfono. No es secreto: el token va aparte, cifrado. */
    const val CUENTA = "cuenta"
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
    /** El servidor ya no aceptó la sesión: los resultados no se ven hasta volver a entrar. */
    const val VENCIDA = "sesion-vencida"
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
    /** Actualiza estado, motivo, conflicto, fecha y si ya salió; el JSON no se toca. Si ya no está, no hace nada. */
    fun marcar(evento: EventoGuardado)
    fun reencolarConfirmados()
    fun borrarConfirmados(antesDe: Long)

    fun ficha(id: String): Ficha?
    fun fichas(): List<Ficha>
    fun guardar(ficha: Ficha)
    fun olvidarUniones()
    fun guardar(estudio: EstudioLocal)
    fun guardar(visita: Visita)
    fun estudios(): List<EstudioLocal>
    fun visitas(): List<Visita>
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

internal fun Almacen.conjunto(llave: String): Set<String> = leer<Set<String>>(llave).orEmpty()

internal fun Almacen.agregarA(llave: String, ids: Collection<String>) = escribir(llave, conjunto(llave) + ids)

internal fun Almacen.quitarDe(llave: String, ids: Set<String>) {
    val hay = conjunto(llave)
    if (hay.any { it in ids }) escribir(llave, hay - ids)
}

/** Una sola vez, al abrir: aparta los avisos que no dicen de quién son. Si el estudio sigue aquí, se sabe de qué paciente es. */
fun Almacen.heredarAvisos() = enTransaccion {
    if (ajuste(Ajuste.AVISOS_HEREDADOS) != null) return@enTransaccion
    val conDuenia = ajustes(Ajuste.AVISAR).keys.flatMapTo(mutableSetOf()) { conjunto(it) }
    val heredados = conjunto(Ajuste.POR_CONFIRMAR) - conDuenia
    escribir(Ajuste.AVISOS_HEREDADOS, heredados)
    val porConfirmar = conjunto(Ajuste.POR_CONFIRMAR)
    val deEstudio = estudios().filter { it.id in porConfirmar }.associate { it.id to it.pacienteId }
    apuntarPacientes(deEstudio)
    agregarA(Ajuste.AVISOS_REDIRIGIDOS, deEstudio.keys) // pudo bajar ya unida a otra: no se sabe
}

/** La cuenta [login] ya leyó que [estudios] están por confirmar. */
fun Almacen.enterado(login: String, estudios: Set<String>) = enTransaccion {
    // La pantalla ya no ofrece quitar los que se están comprobando, pero pudo cambiar la base mientras se tocaba el botón.
    val seSabe = estudios - (conjunto(Ajuste.AVISOS_REDIRIGIDOS) - leer<Map<String, String>>(Ajuste.PACIENTE_POR_CONFIRMAR).orEmpty().keys)
    quitarDe(Ajuste.AVISAR + login, seSabe)
    agregarA(Ajuste.AVISOS_LEIDOS + login, conjunto(Ajuste.AVISOS_HEREDADOS) intersect seSabe)
}

internal fun Almacen.apuntarPacientes(deEstudio: Map<String, String>) =
    escribir(Ajuste.PACIENTE_POR_CONFIRMAR, leer<Map<String, String>>(Ajuste.PACIENTE_POR_CONFIRMAR).orEmpty() + deEstudio)

/** Agrega fichas por pedir una por una. */
internal fun Almacen.pedirDespues(id: String) = agregarA(Ajuste.POR_PEDIR, listOf(id))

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
