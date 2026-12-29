package expedienterosa.app.datos

import android.database.SQLException
import expedienterosa.nucleo.Ajuste
import expedienterosa.nucleo.Captura
import expedienterosa.nucleo.ClienteApi
import expedienterosa.nucleo.Cuenta
import expedienterosa.nucleo.EstadoEvento
import expedienterosa.nucleo.Falla
import expedienterosa.nucleo.Ficha
import expedienterosa.nucleo.Jornada
import expedienterosa.nucleo.JsonContrato
import expedienterosa.nucleo.Organizacion
import expedienterosa.nucleo.PacienteRemota
import expedienterosa.nucleo.PaginaDuplicados
import expedienterosa.nucleo.Preparacion
import expedienterosa.nucleo.PuestaAlDia
import expedienterosa.nucleo.Rol
import expedienterosa.nucleo.Secretos
import expedienterosa.nucleo.Sincronizador
import expedienterosa.nucleo.TipoFalla
import expedienterosa.nucleo.Uniones
import expedienterosa.nucleo.enterado
import expedienterosa.nucleo.heredarAvisos
import expedienterosa.nucleo.leer
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.SetSerializer
import kotlinx.serialization.builtins.serializer
import java.time.Clock
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap

data class EstadoSync(
    /** Cuántas vueltas hay en curso o en fila: la pantalla y WorkManager pueden pedirlas a la vez. */
    val enCurso: Int = 0,
    /** Lo último que pasó, a mano o solo. `null` si no se ha intentado desde que abrió la app. */
    val ultima: PuestaAlDia? = null,
) {
    val trabajando get() = enCurso > 0
}

data class Contexto(
    val cuenta: Cuenta? = null,
    val organizacion: Organizacion? = null,
    val logo: ByteArray? = null,
    val comunidad: String = "",
    val entidad: String = "",
    val jornadas: List<Jornada> = emptyList(),
    /** Por [claveComunidad][expedienterosa.nucleo.claveComunidad]. */
    val preparadas: Map<String, Preparacion> = emptyMap(),
    /** Ids de estudios y visitas: ver [Ajuste.POR_CONCILIAR] y [Ajuste.POR_CONFIRMAR]. */
    val porConciliar: Set<String> = emptySet(),
    val porConfirmar: Set<String> = emptySet(),
    /** De los por confirmar, los que esta cuenta no ha leído: ver [Ajuste.AVISAR]. */
    val porAvisar: Set<String> = emptySet(),
    /** De qué paciente es cada uno: ver [Ajuste.PACIENTE_POR_CONFIRMAR]. */
    val pacientePorConfirmar: Map<String, String> = emptyMap(),
    /** De los que no se sabe de quién son, los que se están comprobando: ver [Ajuste.AVISOS_REDIRIGIDOS]. */
    val avisosPorComprobar: Set<String> = emptySet(),
    /** Ids de fichas: ver [Ajuste.FICHAS_POR_CONCILIAR] y [Ajuste.NO_ESTAN]. */
    val fichasPorConciliar: Set<String> = emptySet(),
    val noEstan: Set<String> = emptySet(),
    /** El servidor ya no aceptó la sesión. */
    val vencida: Boolean = false,
) {
    val rol: Rol get() = cuenta?.rolApp ?: Rol.ENFERMERIA
    val veResultados get() = rol.veResultados && !vencida
}

class Fichas(val todas: List<Ficha> = emptyList()) {
    private val lleva = Uniones.vivas(todas)
    val vivas: List<Ficha> = todas.filter { lleva[it.id] == it.id }
    fun viva(id: String): Ficha? = lleva[id]?.let { v -> todas.first { it.id == v } }
    /** La ficha y las que se unieron a ella: sus estudios y visitas se ven juntos. */
    fun juntas(id: String): List<String> = todas.map { it.id }.filter { lleva[it] == lleva[id] }
}

/** Todo lo que hace el teléfono, para las pantallas y para WorkManager. Las reglas están en el núcleo. */
class Telefono(
    val base: Base,
    private val secretos: Secretos,
    val api: ClienteApi,
    val reloj: Clock,
    /** Pide que se sincronice en cuanto haya señal, aunque la app se cierre. */
    private val programar: () -> Unit,
    private val alcance: CoroutineScope,
    private val hilo: CoroutineDispatcher = Dispatchers.IO,
) {
    val almacen = AlmacenRoom(base)
    private val enCamino = ConcurrentHashMap.newKeySet<String>()
    private val sincronizador by lazy { Sincronizador(almacen, api, secretos, reloj, dispositivo(), enCamino) }
    private val captura = Captura(almacen, reloj, enCamino) { almacen.leer<Cuenta>(CUENTA) ?: throw Falla(TipoFalla.SESION_VENCIDA) }

    init {
        // El 401 puede ser de la sesión anterior y llegar cuando ya entró alguien más.
        api.alVencer = { token ->
            almacen.enTransaccion {
                if (almacen.ajuste(CUENTA) != null && secretos.leer(ClienteApi.TOKEN) == token) almacen.ponerAjuste(Ajuste.VENCIDA, "1")
            }
        }
    }

    private val _sync = MutableStateFlow(EstadoSync())
    val sync: StateFlow<EstadoSync> = _sync.asStateFlow()

    /** Abre la base. Lanza si está dañada o no hay espacio; se puede repetir. */
    suspend fun abrir() = withContext(hilo) {
        almacen.heredarAvisos()
        // Si la app se cerró a media salida, aquí se termina.
        if (almacen.ajuste(Ajuste.POR_BORRAR) != null) return@withContext terminarSalida()
        // El nombre guardado no prueba quién es: sin un token que se pueda leer hay que volver a entrar. No se borra
        // nada, y si el Keystore solo falló esta vez, la cuenta vuelve al abrir de nuevo.
        val (de, a) = if (secretos.leer(ClienteApi.TOKEN) != null) SIN_TOKEN to CUENTA else CUENTA to SIN_TOKEN
        almacen.enTransaccion {
            almacen.ajuste(de)?.let {
                almacen.ponerAjuste(a, it)
                almacen.ponerAjuste(de, null)
            }
        }
    }

    /** Lo que las pantallas necesitan saber siempre. Se actualiza solo cuando algo cambia en la base. */
    val contexto: Flow<Contexto> = base.tablas().verAjustes()
        .map { filas -> filas.associate { it.llave to it.valor } }
        .distinctUntilChanged()
        .map { a ->
            fun <T> leer(llave: String, como: KSerializer<T>): T? = a[llave]?.let { runCatching { JsonContrato.decodeFromString(como, it) }.getOrNull() }
            fun ids(llave: String) = leer(llave, SetSerializer(String.serializer())).orEmpty()
            val cuenta = leer(CUENTA, Cuenta.serializer())
            val pacientePorConfirmar = leer(Ajuste.PACIENTE_POR_CONFIRMAR, MapSerializer(String.serializer(), String.serializer())).orEmpty()
            Contexto(
                cuenta = cuenta,
                organizacion = leer(Ajuste.ORGANIZACION, Organizacion.serializer()),
                logo = a[Ajuste.LOGO]?.let { runCatching { Base64.getDecoder().decode(it) }.getOrNull() },
                comunidad = a[Ajuste.COMUNIDAD].orEmpty(),
                entidad = a[Ajuste.ENTIDAD].orEmpty(),
                jornadas = leer(Ajuste.JORNADAS, ListSerializer(Jornada.serializer())).orEmpty(),
                porConciliar = ids(Ajuste.POR_CONCILIAR),
                porConfirmar = ids(Ajuste.POR_CONFIRMAR),
                porAvisar = (ids(Ajuste.AVISAR + cuenta?.login) + (ids(Ajuste.AVISOS_HEREDADOS) - ids(Ajuste.AVISOS_LEIDOS + cuenta?.login))) intersect ids(Ajuste.POR_CONFIRMAR),
                pacientePorConfirmar = pacientePorConfirmar,
                avisosPorComprobar = ids(Ajuste.AVISOS_REDIRIGIDOS) - pacientePorConfirmar.keys,
                fichasPorConciliar = ids(Ajuste.FICHAS_POR_CONCILIAR),
                noEstan = ids(Ajuste.NO_ESTAN),
                vencida = a[Ajuste.VENCIDA] != null,
                preparadas = a.keys.filter { it.startsWith(Ajuste.PREPARADA) }
                    .mapNotNull { llave -> leer(llave, Preparacion.serializer())?.let { llave.removePrefix(Ajuste.PREPARADA) to it } }.toMap(),
            )
        }
        .flowOn(hilo)

    /** Las pacientes que se ven: una por cada grupo de fichas unidas. */
    val fichas: Flow<Fichas> = base.tablas().verFichas().map { filas -> Fichas(filas.map { it.ficha() }) }.flowOn(hilo)

    /** Hay token y se sabe de quién es. Si alguien salió a medias, primero termina de salir. */
    suspend fun haySesion(): Boolean = enDisco {
        if (almacen.ajuste(Ajuste.POR_BORRAR) != null) terminarSalida()
        almacen.ajuste(CUENTA) != null && secretos.leer(ClienteApi.TOKEN) != null
    }

    /** Necesita señal. Deja listo el texto de consentimiento, para que la primera alta pueda ser sin red. */
    suspend fun entrar(usuario: String, contrasena: String) = enDisco {
        val entrada = api.entrar(usuario.trim(), contrasena)
        if (entrada.cuenta.rolApp == null) {
            api.salir(entrada.token)
            throw Falla(TipoFalla.SIN_PERMISO, "Esta cuenta no usa el teléfono: entra desde el panel en la computadora.")
        }
        // Otra persona, o la misma con otro rol, sin haber salido: lo que bajó para la cuenta anterior no es suyo.
        val anterior = almacen.leer<Cuenta>(CUENTA) ?: almacen.leer<Cuenta>(SIN_TOKEN)
        val esOtra = anterior != null && (anterior.login != entrada.cuenta.login || anterior.rol != entrada.cuenta.rol)
        if (esOtra || almacen.ajuste(Ajuste.POR_BORRAR) != null) {
            apuntarSalida()
            secretos.guardar(ClienteApi.TOKEN, null)
            sincronizador.borrarLoQueYaEstaEnElServidor()
        }
        // Mientras no esté guardado el token, nadie está dentro. Si la app muere entre uno y otro, [abrir] termina.
        if (almacen.ajuste(CUENTA) == null) sincronizador.alEntrar(entrada.cuenta, SIN_TOKEN)
        secretos.guardar(ClienteApi.TOKEN, entrada.token)
        almacen.enTransaccion {
            sincronizador.alEntrar(entrada.cuenta)
            almacen.ponerAjuste(SIN_TOKEN, null)
        }
        try {
            sincronizador.bajarOrganizacion()
        } catch (_: Falla) {
            // Ya entró; se vuelve a pedir al sincronizar y mientras no esté, el alta dice qué falta.
        }
        _sync.update { it.copy(ultima = null) }
        programar()
    }

    /** Para que la pantalla de entrar ya diga de quién es. Sin señal no pasa nada. */
    suspend fun conocerOrganizacion() {
        try {
            enDisco { sincronizador.bajarOrganizacion() }
        } catch (_: Falla) {
        }
    }

    /** Pares que podrían ser la misma persona. Solo con señal: aquí no se guardan. */
    suspend fun duplicados(cursor: String?): PaginaDuplicados = withContext(hilo) { api.duplicados(cursor) }

    /** La decisión se toma en el servidor; al ponerse al día este teléfono la aprende igual que los demás. */
    suspend fun resolver(a: PacienteRemota, b: PacienteRemota, unir: Boolean) = withContext(hilo) { api.resolver(a, b, unir) }

    /** Sale ya, aunque no haya señal. Lo que falta mandar se queda en el teléfono. */
    suspend fun salir() = enDisco {
        apuntarSalida()
        terminarSalida()
        _sync.update { it.copy(ultima = null) }
    }

    /** Desde aquí nadie está dentro: si la app se cierra, al abrir se termina de borrar. */
    private fun apuntarSalida() = almacen.enTransaccion {
        almacen.ponerAjuste(Ajuste.POR_BORRAR, "1")
        almacen.ponerAjuste(CUENTA, null)
        almacen.ponerAjuste(SIN_TOKEN, null)
    }

    private fun terminarSalida() {
        val token = secretos.leer(ClienteApi.TOKEN)
        secretos.guardar(ClienteApi.TOKEN, null)
        if (token != null) alcance.launch(hilo) { api.salir(token) }
        sincronizador.borrarLoQueYaEstaEnElServidor()
    }

    /** Quien usa el teléfono ya leyó que [estudios] están por confirmar. Los que llegaron después se le vuelven a decir. */
    suspend fun enterado(estudios: Set<String>) = enDisco {
        almacen.leer<Cuenta>(CUENTA)?.let { almacen.enterado(it.login, estudios) }
        Unit
    }

    /** Deja en el teléfono la ficha de [id], de la que quizá solo quedó el id. Sin señal funciona si ya estaba. */
    suspend fun traerPaciente(id: String) = enDisco { if (almacen.ficha(id) == null) sincronizador.traerPaciente(id) }

    suspend fun ponerAlDia(): PuestaAlDia = trabajando {
        val r = try {
            enDisco { sincronizador.ponerAlDia() }
        } catch (f: Falla) {
            PuestaAlDia(falla = f)
        }
        _sync.update { it.copy(ultima = r) }
        r
    }

    suspend fun prepararComunidad(comunidad: String, entidad: String): Int = enDisco {
        trabajando {
            sincronizador.prepararComunidad(comunidad).also {
                almacen.ponerAjuste(Ajuste.ENTIDAD, entidad.ifBlank { null })
                // Si la lista vino de otra base, lo confirmado volvió a la cola.
                if (almacen.eventos(EstadoEvento.PENDIENTE).isNotEmpty()) programar()
            }
        }
    }

    /** Guarda algo capturado y pide que se mande cuando haya señal. */
    suspend fun <T> capturar(bloque: Captura.() -> T): T = enDisco { captura.bloque().also { programar() } }

    /** Que se llene el teléfono es una falla más que se dice en pantalla, no algo que cierre la app. */
    private suspend fun <T> enDisco(bloque: suspend () -> T): T = withContext(hilo) {
        try {
            bloque()
        } catch (e: SQLException) {
            throw Falla(TipoFalla.TELEFONO_LLENO, causa = e)
        }
    }

    private inline fun <T> trabajando(bloque: () -> T): T {
        _sync.update { it.copy(enCurso = it.enCurso + 1) }
        try {
            return bloque()
        } finally {
            _sync.update { it.copy(enCurso = it.enCurso - 1) }
        }
    }

    private fun dispositivo(): String = almacen.enTransaccion {
        almacen.ajuste(Ajuste.DISPOSITIVO)
            ?: "android-${Captura.nuevoId().take(8)}".also { almacen.ponerAjuste(Ajuste.DISPOSITIVO, it) }
    }

    companion object {
        const val CUENTA = Ajuste.CUENTA
        /** La cuenta que estaba cuando el token dejó de poderse leer. */
        private const val SIN_TOKEN = "cuenta-sin-token"
    }
}
