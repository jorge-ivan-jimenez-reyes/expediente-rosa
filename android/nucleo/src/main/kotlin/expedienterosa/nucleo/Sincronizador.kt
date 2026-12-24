package expedienterosa.nucleo

import java.time.Clock
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/** Qué pasó al ponerse al día. [falla] dice dónde se detuvo; lo anterior ya quedó guardado. */
data class PuestaAlDia(val cola: ResultadoCola = ResultadoCola(), val falla: Falla? = null)

/**
 * Manda lo capturado y baja lo que hace falta, siempre una vuelta a la vez. Lo usan la pantalla y WorkManager.
 * Todo lo que baja se guarda en una transacción que antes comprueba que siga la misma sesión.
 */
class Sincronizador(
    private val almacen: Almacen,
    private val api: ClienteApi,
    private val secretos: Secretos,
    private val reloj: Clock,
    private val dispositivo: String,
    /** Aquí se apunta lo que va hacia el servidor, para que [Captura] no lo cambie. En memoria: si la app muere, ya no va nada. */
    private val enCamino: MutableSet<String> = ConcurrentHashMap.newKeySet(),
) {
    private val candado = ReentrantLock()
    private val MAXIMO_LOGO = 500_000

    /** Primero manda y luego baja, para que lo bajado ya traiga lo recién mandado. */
    fun ponerAlDia(): PuestaAlDia = candado.withLock {
        var cola = ResultadoCola()
        try {
            val sube = almacen.leer<Cuenta>(Ajuste.CUENTA)?.login // antes que el token: si sale entre los dos, ya no hay token
            val token = token()
            cola = mandarYDecidir(token, sube)
            // Una app vieja sigue bajando a las pacientes, y al final dice que hay que actualizarla.
            cola.interrupcion?.let { if (it.tipo != TipoFalla.APP_VIEJA) return PuestaAlDia(cola, it) }
            val pedidas = mutableSetOf<String>()
            bajarFaltantes(token, pedidas)
            bajarComunidades(token)
            bajarFaltantes(token, pedidas) // las que estaban en duda y no volvieron con su comunidad
            bajarOrganizacion()
            PuestaAlDia(cola, cola.interrupcion)
        } catch (f: Falla) {
            PuestaAlDia(cola, f)
        }
    }

    /** Baja a las pacientes de una comunidad y la deja como la de la jornada. Devuelve cuántas hay. */
    fun prepararComunidad(comunidad: String): Int = candado.withLock {
        val limpia = comunidad.trim()
        if (limpia.isEmpty()) throw DatoInvalido("Escribe la comunidad.")
        val token = token()
        val cuantas = bajarComunidad(limpia, token)
        almacen.ponerAjuste(Ajuste.COMUNIDAD, limpia)
        cuantas
    }

    /** Al entrar: la primera captura puede ser sin señal y necesita el texto de consentimiento. */
    fun bajarOrganizacion() {
        val nueva = api.organizacion()
        val anterior = almacen.leer<Organizacion>(Ajuste.ORGANIZACION)
        almacen.escribir(Ajuste.ORGANIZACION, nueva)
        if (nueva.logo == anterior?.logo && almacen.ajuste(Ajuste.LOGO) != null) return
        // Sin logo se puede trabajar: que falle no detiene nada.
        val bytes = nueva.logo?.let { ruta -> runCatching { api.logo(ruta) }.getOrNull() }?.takeIf { it.size <= MAXIMO_LOGO }
        almacen.ponerAjuste(Ajuste.LOGO, bytes?.let { Base64.getEncoder().encodeToString(it) })
    }

    private fun mandarYDecidir(token: String, sube: String?): ResultadoCola {
        var total = ResultadoCola()
        // Si las decisiones dicen que la base es otra, lo confirmado volvió a la cola y hay que mandarlo.
        repeat(3) {
            val r = ColaEventos(almacen, dispositivo, reloj, sube, enCamino, api::sincronizar).sincronizar()
            total = ResultadoCola(
                total.aplicados + r.aplicados, total.repetidos + r.repetidos, total.conflictos + r.conflictos, r.noMandados, r.porReintentar,
                total.posiblesDuplicados + r.posiblesDuplicados, total.cambioEpoca || r.cambioEpoca, r.interrupcion,
            )
            if (r.interrupcion != null) return total
            try {
                if (!bajarDecisiones(token)) return total
            } catch (f: Falla) {
                return total.copy(interrupcion = f) // lo mandado ya llegó y se tiene que decir
            }
            total = total.copy(cambioEpoca = true)
        }
        return total
    }

    /** Devuelve si la base cambió. */
    private fun bajarDecisiones(token: String): Boolean {
        var deCero = false
        while (true) {
            val cursor = almacen.ajuste(Ajuste.CURSOR)
            val pagina = try {
                api.decisiones(cursor)
            } catch (f: Falla) {
                // Un servidor sin esta ruta todavía recibe lo capturado.
                if (f.tipo == TipoFalla.NO_EXISTE) return false else throw f
            }
            if (pagina == null) {
                if (deCero) throw Falla(TipoFalla.NO_SE_ACEPTO)
                deCero = true
                guardar(token) { almacen.ponerAjuste(Ajuste.CURSOR, null) }
                continue
            }
            // Una que esta versión no conoce no se salta: el cursor se queda antes de ella hasta actualizar la app.
            val conocidas = pagina.decisiones.takeWhile { it.tipo == "unir" || it.tipo == "separar" }
            val entera = conocidas.size == pagina.decisiones.size
            val cambio = guardar(token) {
                val cambio = almacen.registrarEpoca(pagina.epoca)
                if (!cambio) {
                    conocidas.forEach(::aplicar)
                    (if (entera) pagina.cursor else conocidas.lastOrNull()?.cursor)?.let { almacen.ponerAjuste(Ajuste.CURSOR, it) }
                }
                cambio
            }
            if (cambio) return true
            if (!entera) throw Falla(TipoFalla.APP_VIEJA)
            if (!pagina.hayMas || pagina.cursor == cursor) return false
        }
    }

    /**
     * `unir`: la ficha b se ve en a. Sus estudios y lo que siga en la cola conservan su id; el servidor redirige.
     * `separar` no cambia nada aquí: el teléfono solo muestra los pares que manda el servidor.
     */
    private fun aplicar(d: Decision) {
        if (d.tipo != "unir" || d.a == d.b) return
        val b = almacen.ficha(d.b) ?: return
        almacen.guardar(b.copy(fusionadaEn = d.a))
        if (almacen.ficha(d.a) == null) almacen.pedirDespues(d.a)
    }

    private fun bajarFaltantes(token: String, vistas: MutableSet<String>) {
        while (true) {
            val id = almacen.conjunto(Ajuste.POR_PEDIR).firstOrNull { it !in vistas } ?: return
            vistas += id
            bajarUna(token, id)
        }
    }

    /** `null` si el servidor no la tiene. */
    private fun bajarUna(token: String, id: String): PacienteRemota? {
        val remota = try {
            api.paciente(id)
        } catch (f: Falla) {
            if (f.tipo != TipoFalla.NO_EXISTE) throw f
            null
        }
        guardar(token) {
            val entera = remota == null || importar(listOf(remota))
            val destino = remota?.fusionadaEn
            if (destino != null && almacen.ficha(destino) == null) almacen.pedirDespues(destino)
            val noEsta = remota == null && id in almacen.conjunto(Ajuste.FICHAS_POR_CONCILIAR)
            // Si su alta sigue en esta cola no está perdida: falta que entre.
            val altaAqui = almacen.eventos(EstadoEvento.PENDIENTE, EstadoEvento.APARTADO).any { it.tipo == "alta" && it.pacienteId == id }
            if (noEsta && !altaAqui) almacen.agregarA(Ajuste.NO_ESTAN, listOf(id))
            // Si tiene algo sin mandar se vuelve a pedir en la siguiente vuelta, y si no está, por si otro teléfono la manda.
            if (entera && !noEsta) almacen.escribir(Ajuste.POR_PEDIR, almacen.conjunto(Ajuste.POR_PEDIR) - id)
        }
        return remota
    }

    /** Baja a una paciente de la que solo se tiene el id, con lo que esta cuenta puede ver, y a la que quedó si se unió a otra. */
    fun traerPaciente(id: String) = candado.withLock {
        val token = token()
        val vistas = mutableSetOf<String>()
        var cual: String? = id
        while (cual != null && vistas.add(cual)) cual = (bajarUna(token, cual) ?: throw Falla(TipoFalla.NO_EXISTE)).fusionadaEn
    }

    private fun bajarComunidades(token: String) {
        val hoy = reloj.hoy().toString()
        val jornadas = try {
            api.jornadas(hoy, dias = 30)
        } catch (f: Falla) {
            if (f.tipo != TipoFalla.NO_EXISTE) throw f
            emptyList()
        }
        guardar(token) { almacen.escribir(Ajuste.JORNADAS, jornadas.sortedBy { it.fecha }) }
        val porBajarOtraVez = almacen.ajustes(Ajuste.PREPARADA).values
            .mapNotNull { runCatching { JsonContrato.decodeFromString<Preparacion>(it) }.getOrNull() }
            .filter { it.etag == null }.map { it.comunidad }
        (jornadas.map { it.comunidad } + listOfNotNull(almacen.ajuste(Ajuste.COMUNIDAD)) + porBajarOtraVez)
            .distinctBy(::claveComunidad).forEach { bajarComunidad(it, token) }
    }

    private fun bajarComunidad(comunidad: String, token: String): Int {
        val llave = Ajuste.PREPARADA + claveComunidad(comunidad)
        val anterior = almacen.leer<Preparacion>(llave)
        val bajada = api.pacientes(comunidad, anterior?.etag)
        // Es de otra base: el ETag de antes se olvidó y se pide completa.
        if (guardar(token) { almacen.registrarEpoca(bajada.epoca) }) return bajarComunidad(comunidad, token)
        return guardar(token) {
            val nueva = if (bajada.pacientes == null) {
                checkNotNull(anterior).copy(cuando = reloj.millis())
            } else {
                val entera = importar(bajada.pacientes) && bajada.ilegibles == 0
                // En duda y no vino en la lista: se unió a otra, cambió de comunidad o el servidor ya no la tiene.
                if (bajada.ilegibles == 0) almacen.agregarA(
                    Ajuste.POR_PEDIR, almacen.conjunto(Ajuste.FICHAS_POR_CONCILIAR).filter { id -> almacen.ficha(id)?.let { claveComunidad(it.paciente.comunidad) } == claveComunidad(comunidad) },
                )
                // Sin etag se vuelve a bajar: algo se saltó y no puede quedar así para siempre.
                Preparacion(comunidad, bajada.pacientes.size, reloj.millis(), bajada.etag.takeIf { entera }, bajada.ilegibles)
            }
            almacen.escribir(llave, nueva)
            nueva.pacientes
        }
    }

    /** Lo del servidor gana, salvo donde hay algo sin mandar. Devuelve `false` si por eso se saltó algo. */
    private fun importar(lista: List<PacienteRemota>): Boolean {
        val cola = almacen.eventos(EstadoEvento.PENDIENTE, EstadoEvento.APARTADO)
        val conCambios = cola.filter { it.tipo == "alta" || it.tipo == "actualizacion" }.mapTo(mutableSetOf()) { it.pacienteId }
        val registros = cola.mapNotNullTo(mutableSetOf()) { it.registroId }
        var entera = true
        val guardados = mutableSetOf<String>()
        for (r in lista) {
            if (r.id in conCambios) entera = false else almacen.guardar(r.ficha())
            for (e in r.estudios) if (e.id in registros) entera = false else { almacen.guardar(e); guardados += e.id }
            for (v in r.visitas) if (v.id in registros) entera = false else { almacen.guardar(v); guardados += v.id }
        }
        almacen.quitarDe(Ajuste.POR_CONCILIAR, guardados)
        val ids = lista.mapTo(mutableSetOf()) { it.id }
        for (llave in listOf(Ajuste.FICHAS_POR_CONCILIAR, Ajuste.NO_ESTAN)) almacen.quitarDe(llave, ids)
        val leidos = lista.flatMap { it.estudios }.filter { it.etapa == Etapa.INTERPRETADO.codigo || it.etapa == Etapa.AVISADO.codigo }
        val confirmados = leidos.mapTo(mutableSetOf()) { it.id }
        // El servidor vuelve a decir de quién es un aviso que quedó en duda.
        val redirigidos = almacen.conjunto(Ajuste.AVISOS_REDIRIGIDOS)
        lista.flatMap { r -> r.estudios.filter { it.id in redirigidos }.map { it.id to r.id } }.takeIf { it.isNotEmpty() }?.let { almacen.apuntarPacientes(it.toMap()) }
        for (llave in listOf(Ajuste.POR_CONFIRMAR, Ajuste.AVISOS_REDIRIGIDOS)) almacen.quitarDe(llave, confirmados)
        almacen.leer<Map<String, String>>(Ajuste.PACIENTE_POR_CONFIRMAR)?.takeIf { it.keys.any(confirmados::contains) }
            ?.let { almacen.escribir(Ajuste.PACIENTE_POR_CONFIRMAR, it - confirmados) }
        return entera
    }

    /**
     * Al salir de la cuenta: se queda solo lo que falta mandar, con la ficha de su paciente. Lo confirmado se
     * borra. Espera a que termine la vuelta en curso.
     */
    fun borrarLoQueYaEstaEnElServidor() = candado.withLock {
        almacen.enTransaccion {
            val cola = almacen.eventos(EstadoEvento.PENDIENTE, EstadoEvento.APARTADO)
            val vivas = Uniones.vivas(almacen.fichas())
            val fichas = cola.flatMapTo(mutableSetOf()) { listOfNotNull(it.pacienteId, vivas[it.pacienteId]) }
            // Las de en medio de una cadena de uniones se van: cada una apunta directo a la última.
            for (id in fichas) almacen.ficha(id)?.let { f -> if (vivas[id] != id) almacen.guardar(f.copy(fusionadaEn = vivas[id])) }
            // El cursor de decisiones ya pasó por esa unión: si no se sigue pidiendo, nadie la vuelve a decir.
            val porPedir = almacen.conjunto(Ajuste.POR_PEDIR).filter { it in fichas } + fichas.mapNotNull { almacen.ficha(it)?.fusionadaEn }.filter { it !in fichas }
            val registros = cola.mapNotNullTo(mutableSetOf()) { it.registroId }
            almacen.conservarSolo(fichas, registros)
            // De lo que está en duda se queda lo que se capturó aquí, no lo que bajó con ese mismo id.
            val dudosos = almacen.conjunto(Ajuste.POR_CONCILIAR)
            val propios = mutableSetOf<String>()
            for (evento in cola) if (evento.registroId in dudosos) {
                evento.estudio()?.let { almacen.guardar(it); propios += it.id }
                evento.visita()?.let { almacen.guardar(it); propios += it.id }
            }
            almacen.escribir(Ajuste.POR_CONCILIAR, dudosos.filter { it in registros && it !in propios }.toSet())
            for (llave in listOf(Ajuste.FICHAS_POR_CONCILIAR, Ajuste.NO_ESTAN)) almacen.escribir(llave, almacen.conjunto(llave).filter { it in fichas }.toSet())
            esconderLoClinico()
            almacen.ajustes(Ajuste.PREPARADA).keys.forEach { almacen.ponerAjuste(it, null) }
            for (llave in listOf(Ajuste.JORNADAS, Ajuste.COMUNIDAD, Ajuste.ENTIDAD, Ajuste.VENCIDA, Ajuste.POR_BORRAR)) almacen.ponerAjuste(llave, null)
            almacen.escribir(Ajuste.POR_PEDIR, porPedir.toSet())
        }
    }

    /**
     * Deja a [cuenta] como la que usa el teléfono, con lo que su rol puede ver de lo que falta mandar. [donde] es otro
     * ajuste mientras la sesión no esté completa.
     */
    fun alEntrar(cuenta: Cuenta, donde: String = Ajuste.CUENTA) = almacen.enTransaccion {
        almacen.escribir(donde, cuenta)
        almacen.ponerAjuste(Ajuste.VENCIDA, null)
        if (cuenta.rolApp?.veResultados == true) devolverLoClinico() else esconderLoClinico()
    }

    /**
     * Lo que falta mandar puede ser de un médico: en la ficha queda lo que el servidor le mandaría a enfermería. Solo
     * si está entero en la cola: de un evento dañado, lo de la ficha es la única copia que se puede leer. Esa se queda,
     * igual que la cola, y las pantallas no se la enseñan a enfermería.
     */
    private fun esconderLoClinico() = cambiarLoClinico { local, _ -> local.sinLoClinico() }

    private fun devolverLoClinico() = cambiarLoClinico { local, e ->
        local.copy(resultado = e.resultado, nota = e.nota, clasificacion = e.clasificacion, conducta = e.conducta)
    }

    private fun cambiarLoClinico(cambio: (local: EstudioLocal, capturado: EstudioLocal) -> EstudioLocal) {
        val locales = almacen.estudios().associateBy { it.id }
        val dudosos = almacen.conjunto(Ajuste.POR_CONCILIAR)
        for (evento in almacen.eventos(EstadoEvento.PENDIENTE)) {
            val local = locales[evento.registroId]?.takeIf { it.id !in dudosos } ?: continue
            evento.estudio()?.let { almacen.guardar(cambio(local, it)) }
        }
    }

    /** Con una salida a medias, el token que quede ya no es de nadie. */
    private fun sesion(): String? = secretos.leer(ClienteApi.TOKEN).takeIf { almacen.ajuste(Ajuste.POR_BORRAR) == null }

    private fun token() = sesion() ?: throw Falla(TipoFalla.SESION_VENCIDA)

    /** Alguien pudo salir, o entrar con otro rol, mientras bajaba: eso ya no se guarda. */
    private fun <T> guardar(token: String, bloque: () -> T): T = almacen.enTransaccion {
        if (sesion() != token) throw Falla(TipoFalla.SESION_VENCIDA)
        bloque()
    }
}

private fun PacienteRemota.ficha() = Ficha(
    Paciente(
        id, folio, nombre, apellidoPaterno, apellidoMaterno, nacimiento, edad, edadEn, comunidad, municipio,
        consentimiento.orEmpty(), creadaPor, creada, entidadNacimiento, idExterno,
    ),
    version, fusionadaEn, firmaGuardada,
)
