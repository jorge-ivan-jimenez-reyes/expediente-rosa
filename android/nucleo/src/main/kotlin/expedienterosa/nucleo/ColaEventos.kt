package expedienterosa.nucleo

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import java.net.SocketTimeoutException
import java.time.Clock

data class ResultadoCola(
    val aplicados: Int = 0,
    val repetidos: Int = 0,
    val conflictos: Int = 0,
    /** Siguen guardados: el servidor no los aceptó o el teléfono no los pudo leer. */
    val noMandados: Int = 0,
    /** De esos, los que pueden entrar solos si se intenta más tarde. */
    val porReintentar: Int = 0,
    val posiblesDuplicados: List<PosibleDuplicado> = emptyList(),
    /** La base del servidor es otra: hay que volver a bajar todo. */
    val cambioEpoca: Boolean = false,
    /** Por qué se detuvo antes de recorrer la cola, o `null` si terminó. */
    val interrupcion: Falla? = null,
)

/**
 * La cola de lo capturado sin señal, con el protocolo 1. Un evento solo sale con «aplicado», «repetido» o
 * «conflicto». [enviar] hace el `POST /sync` y lanza [Falla]; bloquea mientras espera.
 */
class ColaEventos(
    private val almacen: Almacen,
    private val dispositivo: String,
    private val reloj: Clock,
    /** Login de quien manda. Se pide desde el principio: puede salir antes de que llegue la respuesta. */
    private val sube: String? = null,
    /** Llaves de lo que ya salió y no se sabe cómo acabó. */
    private val enCamino: MutableSet<String> = mutableSetOf(),
    private val enviar: (cuerpo: String) -> RespuestaSync,
) {
    fun sincronizar(): ResultadoCola {
        var total = ResultadoCola()
        var desde = 0L
        var epocas = 0
        val noMandados = mutableSetOf<String>()
        // Pacientes con una corrección que no entró y se va a reintentar: las que siguen no se le pueden adelantar.
        val esperan = mutableSetOf<String>()
        // Va en dos pasadas: lo rechazado en definitiva se vuelve a intentar, pero después de todo lo demás.
        var alFinal = paraElFinal()
        var esElFinal = false

        /** La base es otra: se empieza otra vez por la primera, que lo confirmado ya volvió a su lugar. */
        fun empezarOtraVez() {
            // Un servidor que cambia de época en cada respuesta no debe dejarnos mandando para siempre.
            if (++epocas > 3) throw Falla(TipoFalla.SERVIDOR_CON_PROBLEMAS)
            desde = 0
            esperan.clear()
            alFinal = paraElFinal()
            esElFinal = false
        }

        /** Devuelve si la base cambió: lo que falte del lote ya no va en este orden. */
        fun mandar(lote: List<EventoGuardado>): Boolean {
            val respuesta = try {
                enviar(cuerpo(lote))
            } catch (f: Falla) {
                // El servidor puede seguir guardándolo: el siguiente intento manda lo mismo, pero en pedazos.
                if (f.cause is SocketTimeoutException) ponerTamano(lote.size / 2)
                val nueva = f.epoca ?: throw f
                almacen.enTransaccion {
                    lote.forEach(almacen::marcar) // no se aplicó nada: quedan como antes de salir
                    if (almacen.registrarEpoca(nueva)) total = total.copy(cambioEpoca = true)
                }
                empezarOtraVez()
                return true
            }
            if (respuesta.protocolo != PROTOCOLO) throw Falla(TipoFalla.SERVIDOR_VIEJO)
            val resultados = respuesta.resultados.associateBy { it.llave }
            // Un lote chico, o uno del que no salió nada, no prueba que la conexión aguante más.
            if (tamano() < TAMANO_LOTE && lote.size >= tamano() && lote.any { resultados[it.llave]?.estado in CONFIRMADOS }) ponerTamano(tamano() * 2)
            var cambio = false
            var faltaron = false
            almacen.enTransaccion {
                // Antes de marcar: estos ya los contestó la base nueva, los de antes no.
                cambio = almacen.registrarEpoca(respuesta.epoca)
                for (evento in lote) {
                    val r = resultados[evento.llave]
                    when (r?.estado) {
                        "aplicado", "repetido", "conflicto" -> confirmar(evento, r)
                        "rechazado" -> {
                            val motivo = r.motivo ?: "error-interno"
                            // Con un error interno no se sabe si alcanzó a guardarlo.
                            almacen.marcar(evento.copy(motivo = motivo, reintentable = r.reintentable, enviado = motivo == "error-interno"))
                            if (r.reintentable && evento.tipo == "actualizacion") esperan += evento.pacienteId
                        }
                        else -> faltaron = true
                    }
                }
            }
            for (evento in lote) when (resultados[evento.llave]?.estado) {
                "aplicado" -> total = total.copy(aplicados = total.aplicados + 1)
                "repetido" -> total = total.copy(repetidos = total.repetidos + 1)
                "conflicto" -> total = total.copy(conflictos = total.conflictos + 1)
                "rechazado" -> noMandados += evento.llave
            }
            lote.filter { resultados[it.llave]?.estado in CONFIRMADOS }.forEach { noMandados -= it.llave }
            total = total.copy(posiblesDuplicados = total.posiblesDuplicados + respuesta.posiblesDuplicados)
            if (faltaron) throw Falla(TipoFalla.RESPUESTA_INCOMPLETA)
            if (cambio) {
                total = total.copy(cambioEpoca = true)
                empezarOtraVez()
            }
            return cambio
        }

        try {
            while (true) {
                var candidatos = emptyList<EventoGuardado>()
                val lote = almacen.enTransaccion {
                    candidatos = almacen.porMandar(tamano(), desde)
                    val (sanos, danados) = candidatos.filter { (it.llave in alFinal) == esElFinal }.partition(::seLee)
                    // Uno dañado metido en el lote tumbaría a los demás.
                    for (d in danados) {
                        almacen.marcar(d.copy(estado = EstadoEvento.APARTADO, motivo = "danado", reintentable = false))
                        noMandados += d.llave
                    }
                    // Se marcan en la misma transacción en que se leen: una captura al mismo tiempo ya no los cambia.
                    unaCorreccionPorPaciente(queQuepan(sanos.filter { it.tipo != "actualizacion" || it.pacienteId !in esperan })).onEach {
                        almacen.marcar(it.copy(enviado = true))
                        enCamino += it.llave
                    }
                }
                if (candidatos.isEmpty()) {
                    if (esElFinal || alFinal.isEmpty()) break
                    esElFinal = true
                    desde = 0
                    continue
                }
                desde = (lote.lastOrNull() ?: candidatos.last()).orden
                if (lote.isEmpty()) continue
                try {
                    mandar(lote)
                } catch (f: Falla) {
                    if (f.tipo != TipoFalla.NO_SE_ACEPTO) throw f
                    // El lote entero no pasó: uno por uno, para que el malo no atore a los demás.
                    for (evento in lote) {
                        try {
                            if (mandar(listOf(evento))) break
                        } catch (f: Falla) {
                            if (f.tipo != TipoFalla.NO_SE_ACEPTO) throw f
                            almacen.marcar(evento.copy(motivo = "no-se-acepto", reintentable = false, enviado = false))
                            noMandados += evento.llave
                        }
                    }
                } finally {
                    enCamino.clear()
                }
            }
        } catch (f: Falla) {
            total = total.copy(interrupcion = f)
        } finally {
            enCamino.clear() // si falló la base entre leer y mandar, no salió nada
        }
        if (total.interrupcion == null) almacen.borrarConfirmados(antesDe = reloj.millis() - SIETE_DIAS)
        return total.copy(noMandados = noMandados.size, porReintentar = porReintentar())
    }

    /**
     * Lo que el servidor rechazó en definitiva, con lo que depende de eso: todo lo de una paciente cuya alta no entró, y
     * las demás correcciones de una paciente si una no entró. Así no estorba a lo que sí puede entrar.
     */
    private fun paraElFinal(): Set<String> {
        val cola = almacen.eventos(EstadoEvento.PENDIENTE)
        val malos = cola.filter { it.motivo != null && !it.reintentable }
        fun deQuien(tipo: String) = malos.filter { it.tipo == tipo }.mapTo(mutableSetOf()) { it.pacienteId }
        val sinAlta = deQuien("alta")
        val sinCorreccion = deQuien("actualizacion")
        return malos.mapTo(mutableSetOf()) { it.llave } +
            cola.filter { it.pacienteId in sinAlta || (it.tipo == "actualizacion" && it.pacienteId in sinCorreccion) }.map { it.llave }
    }

    /** Cuántos van por envío. Se guarda: la siguiente vuelta puede ser con la app recién abierta. */
    private fun tamano() = almacen.leer<Int>(Ajuste.TAMANO_LOTE)?.coerceIn(1, TAMANO_LOTE) ?: TAMANO_LOTE
    private fun ponerTamano(n: Int) = almacen.escribir(Ajuste.TAMANO_LOTE, n.coerceIn(1, TAMANO_LOTE))

    /** Lo de una paciente cuya alta hay que corregir a mano no va a entrar por insistir. */
    private fun porReintentar(): Int {
        val rechazados = almacen.eventos(EstadoEvento.PENDIENTE).filter { it.motivo != null }
        val sinAlta = rechazados.filter { it.tipo == "alta" && !it.reintentable }.map { it.pacienteId }
        return rechazados.count { it.reintentable && it.pacienteId !in sinAlta }
    }

    private fun confirmar(evento: EventoGuardado, r: ResultadoEvento) {
        almacen.marcar(
            evento.copy(estado = EstadoEvento.CONFIRMADO, confirmado = reloj.millis(), conflictoId = r.conflictoId, motivo = null, reintentable = false, enviado = true),
        )
        if (r.estado == "conflicto") {
            // En el teléfono está lo propuesto y en el servidor otra cosa: hay que traer lo que vale hoy.
            almacen.pedirDespues(evento.pacienteId)
        } else if (evento.tipo == "actualizacion") {
            val base = (leerEvento(evento.json) as? Evento.DeActualizacion)?.actualizacion?.versionBase ?: return
            val ficha = almacen.ficha(evento.pacienteId) ?: return
            if (ficha.version <= base) almacen.guardar(ficha.copy(version = base + 1))
            // Las que se capturaron encima de esta parten de lo que acaba de quedar. No han salido: se pueden cambiar.
            for (e in almacen.eventos(EstadoEvento.PENDIENTE)) {
                if (e.tipo != "actualizacion" || e.pacienteId != evento.pacienteId || e.enviado || e.orden < evento.orden) continue
                val siguiente = leerEvento(e.json) as? Evento.DeActualizacion ?: continue
                if (siguiente.actualizacion.versionBase != base) continue
                val puesta = siguiente.copy(actualizacion = siguiente.actualizacion.copy(versionBase = base + 1))
                almacen.reemplazar(e.llave, e.copy(json = JsonContrato.encodeToString<Evento>(puesta)))
            }
        } else if (r.porConfirmar) {
            evento.registroId?.let {
                if (r.redirigidoA != null) almacen.agregarA(Ajuste.AVISOS_REDIRIGIDOS, listOf(it)) else almacen.quitarDe(Ajuste.AVISOS_REDIRIGIDOS, setOf(it))
                porConfirmar(it, r.redirigidoA ?: evento.pacienteId, evento.cuenta)
            }
        }
    }

    /** Se tienen que enterar quien lo capturó y quien lo subió, cada una por su lado. */
    private fun porConfirmar(estudioId: String, pacienteId: String, capturo: String?) {
        almacen.apuntarPacientes(mapOf(estudioId to pacienteId))
        val ya = almacen.conjunto(Ajuste.POR_CONFIRMAR)
        if (estudioId in ya) return
        almacen.escribir(Ajuste.POR_CONFIRMAR, ya + estudioId)
        for (login in setOfNotNull(capturo, sube)) almacen.agregarA(Ajuste.AVISAR + login, listOf(estudioId))
    }

    /** La segunda espera a saber qué pasó con la primera: de eso depende con qué versión viaja. */
    private fun unaCorreccionPorPaciente(eventos: List<EventoGuardado>): List<EventoGuardado> {
        val vistas = mutableSetOf<String>()
        return eventos.takeWhile { it.tipo != "actualizacion" || vistas.add(it.pacienteId) }
    }

    /** Con la época que se conoce, el servidor avisa que la base es otra antes de aplicar nada. */
    private fun cuerpo(lote: List<EventoGuardado>): String {
        val epoca = almacen.ajuste(Ajuste.EPOCA)?.let { """"epoca":${JsonContrato.encodeToString(it)},""" }.orEmpty()
        val eventos = lote.joinToString(",", "[", "]") { it.json }
        return """{"protocolo":$PROTOCOLO,$epoca"dispositivo":${JsonContrato.encodeToString(dispositivo)},"eventos":$eventos}"""
    }

    /** El servidor acepta 2 MB por envío, y una firma larga pesa cerca de 90 KB. Uno solo va aunque se pase. */
    private fun queQuepan(eventos: List<EventoGuardado>): List<EventoGuardado> {
        var peso = 0
        return eventos.takeWhile { peso += it.json.toByteArray().size; peso <= PESO_LOTE }.ifEmpty { eventos.take(1) }
    }

    companion object {
        const val TAMANO_LOTE = 100
        const val PESO_LOTE = 1_000_000
        const val SIETE_DIAS = 7 * 24 * 60 * 60 * 1000L
        private val CONFIRMADOS = setOf("aplicado", "repetido", "conflicto")
        private val NUMERO = Regex("-?(0|[1-9]\\d*)(\\.\\d+)?([eE][+-]?\\d+)?")

        /** Es JSON completo y trae su misma llave. No revisa el contenido: eso le toca al servidor. */
        internal fun seLee(evento: EventoGuardado): Boolean {
            val raiz = runCatching { JsonContrato.parseToJsonElement(evento.json) }.getOrNull() as? JsonObject ?: return false
            return (raiz["llave"] as? JsonPrimitive)?.contentOrNull == evento.llave && esJson(raiz)
        }

        /** kotlinx acepta palabras sueltas como `{"a": abc}`; el servidor rechazaría el lote entero. */
        private fun esJson(e: JsonElement): Boolean = when (e) {
            is JsonObject -> e.values.all(::esJson)
            is JsonArray -> e.all(::esJson)
            JsonNull -> true
            is JsonPrimitive -> e.isString || e.content == "true" || e.content == "false" || NUMERO.matches(e.content)
        }
    }
}

/** El evento de un JSON guardado, o `null` si es de una forma que esta versión no conoce. */
fun leerEvento(json: String): Evento? = runCatching { JsonContrato.decodeFromString<Evento>(json) }.getOrNull()

/**
 * Apunta de qué base es lo que contestó el servidor. Si es otra (restauraron un respaldo), lo confirmado en los
 * últimos 7 días vuelve a la cola y se olvida lo bajado. Devuelve si cambió. Va dentro de una transacción.
 */
internal fun Almacen.registrarEpoca(nueva: String?): Boolean {
    val anterior = ajuste(Ajuste.EPOCA)
    if (nueva == null || nueva == anterior) return false
    ponerAjuste(Ajuste.EPOCA, nueva)
    if (anterior == null) return false
    reencolarConfirmados()
    olvidarUniones()
    // De quién es un aviso que se supo por una unión, tampoco se sabe ya. El aviso se queda.
    escribir(Ajuste.PACIENTE_POR_CONFIRMAR, leer<Map<String, String>>(Ajuste.PACIENTE_POR_CONFIRMAR).orEmpty() - conjunto(Ajuste.AVISOS_REDIRIGIDOS))
    dudarDeLoBajado()
    ponerAjuste(Ajuste.CURSOR, null)
    for ((llave, valor) in ajustes(Ajuste.PREPARADA)) {
        val p = runCatching { JsonContrato.decodeFromString<Preparacion>(valor) }.getOrNull()
        ponerAjuste(llave, p?.let { JsonContrato.encodeToString(it.copy(etag = null)) })
    }
    return true
}

/**
 * Sin las uniones ya no se sabe de quién es lo que bajó: un estudio de Beatriz pudo quedar en la ficha de Ana. Lo
 * propio vuelve con la paciente que dice su evento, si sigue siendo lo mismo que se capturó: con el mismo id puede
 * haber bajado otro. Lo demás, y las fichas que ya no son como se dieron de alta aquí, quedan por conciliar hasta que
 * el servidor las mande otra vez: el alta de la cola no trae lo que otros corrigieron después.
 */
private fun Almacen.dudarDeLoBajado() {
    val cola = eventos(EstadoEvento.PENDIENTE, EstadoEvento.APARTADO)
    val dudosos = mutableSetOf<String>()
    val porPedir = mutableSetOf<String>()
    /** [propio]: de quién es lo capturado y si es lo mismo que está guardado. Devuelve si hay que pasarlo con ella. */
    fun revisar(id: String, pacienteId: String, propio: Pair<String, Boolean>?): Boolean {
        // Uno que no se puede leer no dice qué se capturó, pero sí de quién era.
        val duenia = propio?.first ?: cola.firstOrNull { it.registroId == id }?.pacienteId
        val esLoSuyo = propio?.second ?: (duenia == pacienteId)
        if (esLoSuyo) return duenia != pacienteId
        dudosos += id
        porPedir += setOfNotNull(pacienteId, duenia)
        return false
    }
    val tomados = cola.mapNotNull { it.estudio() }.associateBy { it.id }
    for (e in estudios()) {
        val propio = tomados[e.id]
        if (revisar(e.id, e.pacienteId, propio?.let { it.pacienteId to e.esLoMismoQue(it) })) guardar(e.copy(pacienteId = propio!!.pacienteId))
    }
    val hechas = cola.mapNotNull { it.visita() }.associateBy { it.id }
    for (v in visitas()) {
        val propia = hechas[v.id]
        if (revisar(v.id, v.pacienteId, propia?.let { it.pacienteId to (v.copy(pacienteId = it.pacienteId) == it) })) guardar(propia!!)
    }
    escribir(Ajuste.POR_CONCILIAR, dudosos)
    val altas = cola.mapNotNull { (it.leido() as? Evento.DeAlta)?.paciente }.associateBy { it.id }
    val fichas = fichas().filterNot { it.version == 1 && it.paciente == altas[it.id] }.mapTo(mutableSetOf()) { it.id }
    escribir(Ajuste.FICHAS_POR_CONCILIAR, fichas)
    ponerAjuste(Ajuste.NO_ESTAN, null)
    // Las de una comunidad preparada vuelven con ella; las demás se piden una por una.
    val preparadas = ajustes(Ajuste.PREPARADA).keys
    agregarA(Ajuste.POR_PEDIR, (porPedir + fichas).filter { id -> ficha(id)?.let { Ajuste.PREPARADA + claveComunidad(it.paciente.comunidad) in preparadas } != true })
}

/** El estudio o la visita que lleva dentro, tal como se capturó. `null` si no se puede leer o no es el suyo. */
internal fun EventoGuardado.estudio(): EstudioLocal? = (leido() as? Evento.DeEstudio)?.estudio?.takeIf { it.id == registroId }?.local()
internal fun EventoGuardado.visita(): Visita? = (leido() as? Evento.DeVisita)?.visita?.takeIf { it.id == registroId }
private fun EventoGuardado.leido() = if (ColaEventos.seLee(this)) leerEvento(json) else null

/** Sin contar de quién es, ni lo clínico si esta cuenta no lo recibe. */
private fun EstudioLocal.esLoMismoQue(propio: EstudioLocal): Boolean {
    val visto = if (this == sinLoClinico()) propio.sinLoClinico() else propio
    return copy(pacienteId = propio.pacienteId) == visto
}

internal fun EstudioLocal.sinLoClinico() = copy(resultado = null, nota = null, clasificacion = null, conducta = null)
