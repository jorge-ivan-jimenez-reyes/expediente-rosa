package expedienterosa.nucleo

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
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
    private val enviar: (cuerpo: String) -> RespuestaSync,
) {
    /** Con qué cuenta se sube. Se lee al empezar: alguien puede salir antes de que conteste el servidor. */
    private var rol: Rol? = null

    fun sincronizar(): ResultadoCola {
        rol = almacen.leer<Cuenta>(Ajuste.CUENTA)?.rolApp
        var total = ResultadoCola()
        var desde = 0L
        var epocas = 0
        val noMandados = mutableSetOf<String>()

        fun mandar(lote: List<EventoGuardado>) {
            val respuesta = enviar(cuerpo(lote))
            if (respuesta.protocolo != PROTOCOLO) throw Falla(TipoFalla.SERVIDOR_VIEJO)
            val resultados = respuesta.resultados.associateBy { it.llave }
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
                // Un servidor que cambia de época en cada respuesta no debe dejarnos mandando para siempre.
                if (++epocas > 3) throw Falla(TipoFalla.SERVIDOR_CON_PROBLEMAS)
                desde = 0
            }
        }

        try {
            while (true) {
                var candidatos = emptyList<EventoGuardado>()
                val lote = almacen.enTransaccion {
                    candidatos = almacen.porMandar(TAMANO_LOTE, desde)
                    val (sanos, danados) = candidatos.partition(::seLee)
                    // Uno dañado metido en el lote tumbaría a los demás.
                    for (d in danados) {
                        almacen.marcar(d.copy(estado = EstadoEvento.APARTADO, motivo = "danado", reintentable = false))
                        noMandados += d.llave
                    }
                    // Se marcan en la misma transacción en que se leen: una captura al mismo tiempo ya no los cambia.
                    unaCorreccionPorPaciente(queQuepan(sanos)).map { it.copy(enviado = true) }.onEach(almacen::marcar)
                }
                if (candidatos.isEmpty()) break
                desde = (lote.lastOrNull() ?: candidatos.last()).orden
                if (lote.isEmpty()) continue
                try {
                    mandar(lote)
                } catch (f: Falla) {
                    if (f.tipo != TipoFalla.NO_SE_ACEPTO) throw f
                    // El lote entero no pasó: uno por uno, para que el malo no atore a los demás.
                    for (evento in lote) {
                        try {
                            mandar(listOf(evento))
                        } catch (f: Falla) {
                            if (f.tipo != TipoFalla.NO_SE_ACEPTO) throw f
                            almacen.marcar(evento.copy(motivo = "no-se-acepto", reintentable = false, enviado = false))
                            noMandados += evento.llave
                        }
                    }
                }
            }
        } catch (f: Falla) {
            total = total.copy(interrupcion = f)
        }
        if (total.interrupcion == null) almacen.borrarConfirmados(antesDe = reloj.millis() - SIETE_DIAS)
        return total.copy(noMandados = noMandados.size, porReintentar = porReintentar())
    }

    /** Lo de una paciente cuya alta hay que corregir a mano no va a entrar por insistir. */
    private fun porReintentar(): Int {
        val rechazados = almacen.eventos(EstadoEvento.PENDIENTE).filter { it.motivo != null }
        val sinAlta = rechazados.filter { it.tipo == "alta" && !it.reintentable }.map { it.pacienteId }
        return rechazados.count { it.reintentable && it.pacienteId !in sinAlta }
    }

    private fun confirmar(evento: EventoGuardado, r: ResultadoEvento) {
        almacen.marcar(
            evento.copy(estado = EstadoEvento.CONFIRMADO, confirmado = reloj.millis(), conflictoId = r.conflictoId, motivo = null, reintentable = false),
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
        } else if (evento.tipo == "estudio" && rol == Rol.ENFERMERIA) {
            val estudio = (leerEvento(evento.json) as? Evento.DeEstudio)?.estudio ?: return
            if (estudio.quedaPorConfirmar) almacen.escribir(Ajuste.POR_CONFIRMAR, almacen.conjunto(Ajuste.POR_CONFIRMAR) + estudio.id)
        }
    }

    /** La segunda espera a saber qué pasó con la primera: de eso depende con qué versión viaja. */
    private fun unaCorreccionPorPaciente(eventos: List<EventoGuardado>): List<EventoGuardado> {
        val vistas = mutableSetOf<String>()
        return eventos.takeWhile { it.tipo != "actualizacion" || vistas.add(it.pacienteId) }
    }

    private fun cuerpo(lote: List<EventoGuardado>): String {
        val eventos = lote.joinToString(",", "[", "]") { it.json }
        return """{"protocolo":$PROTOCOLO,"dispositivo":${JsonContrato.encodeToString(dispositivo)},"eventos":$eventos}"""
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
    dudarDeLoBajado()
    ponerAjuste(Ajuste.CURSOR, null)
    for ((llave, valor) in ajustes(Ajuste.PREPARADA)) {
        val p = runCatching { JsonContrato.decodeFromString<Preparacion>(valor) }.getOrNull()
        ponerAjuste(llave, p?.let { JsonContrato.encodeToString(it.copy(etag = null)) })
    }
    return true
}

/** Lo que dice SPEC.md, «Qué se acepta de un teléfono»: subido por enfermería, el servidor lo deja pendiente. */
private val Estudio.quedaPorConfirmar: Boolean
    get() = tipo == TipoEstudio.PAPANICOLAOU &&
        (resultado != ResultadoEstudio.PENDIENTE || clasificacion != null || conducta != null || etapa == Etapa.INTERPRETADO || etapa == Etapa.AVISADO)

/**
 * Sin las uniones ya no se sabe de quién es lo que bajó: un estudio de Beatriz pudo quedar en la ficha de Ana. Lo
 * propio vuelve con la paciente que dice su evento; lo demás queda por conciliar hasta que el servidor lo mande otra vez.
 */
private fun Almacen.dudarDeLoBajado() {
    val propios = eventos(EstadoEvento.PENDIENTE, EstadoEvento.APARTADO).filter { it.registroId != null }.associate { it.registroId to it.pacienteId }
    val (estudios, visitas) = estudios() to visitas()
    for (e in estudios) propios[e.id]?.let { if (it != e.pacienteId) guardar(e.copy(pacienteId = it)) }
    for (v in visitas) propios[v.id]?.let { if (it != v.pacienteId) guardar(v.copy(pacienteId = it)) }
    val dudosos = (estudios.map { it.id to it.pacienteId } + visitas.map { it.id to it.pacienteId }).filter { it.first !in propios }
    escribir(Ajuste.POR_CONCILIAR, dudosos.mapTo(mutableSetOf()) { it.first })
    // Las de una comunidad preparada vuelven con ella; las demás se piden una por una.
    val preparadas = ajustes(Ajuste.PREPARADA).keys
    dudosos.map { it.second }.distinct()
        .filter { id -> ficha(id)?.let { Ajuste.PREPARADA + claveComunidad(it.paciente.comunidad) in preparadas } != true }
        .forEach(::pedirDespues)
}
