package expedienterosa.nucleo

/** Hace lo mismo que Room, para probar las reglas sin Android. */
class AlmacenEnMemoria : Almacen {
    private data class Todo(
        val eventos: List<EventoGuardado> = emptyList(),
        val fichas: Map<String, Ficha> = emptyMap(),
        val estudios: Map<String, EstudioLocal> = emptyMap(),
        val visitas: Map<String, Visita> = emptyMap(),
        val ajustes: Map<String, String> = emptyMap(),
        val orden: Long = 0,
    )

    private var hoy = Todo()
    val estudios get() = hoy.estudios
    val visitas get() = hoy.visitas

    override fun <T> enTransaccion(bloque: () -> T): T {
        val antes = hoy
        try {
            return bloque()
        } catch (e: Throwable) {
            hoy = antes
            throw e
        }
    }

    override fun agregar(evento: EventoGuardado) {
        check(hoy.eventos.none { it.llave == evento.llave }) { "llave repetida" }
        hoy = hoy.copy(eventos = hoy.eventos + evento.copy(orden = hoy.orden + 1), orden = hoy.orden + 1)
    }

    override fun reemplazar(llave: String, por: EventoGuardado) {
        hoy = hoy.copy(eventos = hoy.eventos.map { if (it.llave == llave) por.copy(orden = it.orden) else it })
    }

    override fun porMandar(maximo: Int, despuesDe: Long) =
        hoy.eventos.filter { it.estado == EstadoEvento.PENDIENTE && it.orden > despuesDe }.sortedBy { it.orden }.take(maximo)

    override fun eventos(vararg estados: EstadoEvento) = hoy.eventos.filter { it.estado in estados }.sortedBy { it.orden }

    override fun marcar(evento: EventoGuardado) {
        hoy = hoy.copy(eventos = hoy.eventos.map {
            if (it.llave != evento.llave) it
            else it.copy(estado = evento.estado, confirmado = evento.confirmado, conflictoId = evento.conflictoId, motivo = evento.motivo, reintentable = evento.reintentable, enviado = evento.enviado)
        })
    }

    override fun reencolarConfirmados() {
        hoy = hoy.copy(eventos = hoy.eventos.map {
            if (it.estado == EstadoEvento.CONFIRMADO) it.copy(estado = EstadoEvento.PENDIENTE, confirmado = null, conflictoId = null) else it
        })
    }

    override fun borrarConfirmados(antesDe: Long) {
        hoy = hoy.copy(eventos = hoy.eventos.filterNot { it.estado == EstadoEvento.CONFIRMADO && it.confirmado!! < antesDe })
    }

    override fun ficha(id: String) = hoy.fichas[id]
    override fun fichas() = hoy.fichas.values.toList()
    override fun guardar(ficha: Ficha) { hoy = hoy.copy(fichas = hoy.fichas + (ficha.id to ficha)) }
    override fun olvidarUniones() { hoy = hoy.copy(fichas = hoy.fichas.mapValues { it.value.copy(fusionadaEn = null) }) }
    override fun guardar(estudio: EstudioLocal) { hoy = hoy.copy(estudios = hoy.estudios + (estudio.id to estudio)) }
    override fun guardar(visita: Visita) { hoy = hoy.copy(visitas = hoy.visitas + (visita.id to visita)) }
    override fun estudios() = hoy.estudios.values.toList()
    override fun visitas() = hoy.visitas.values.toList()
    override fun visitas(pacientes: Collection<String>) = hoy.visitas.values.filter { it.pacienteId in pacientes }

    override fun conservarSolo(fichas: Set<String>, registros: Set<String>) {
        hoy = hoy.copy(
            eventos = hoy.eventos.filter { it.estado != EstadoEvento.CONFIRMADO },
            fichas = hoy.fichas.filterKeys { it in fichas },
            estudios = hoy.estudios.filterKeys { it in registros },
            visitas = hoy.visitas.filterKeys { it in registros },
        )
    }

    override fun ajuste(llave: String) = hoy.ajustes[llave]
    override fun ponerAjuste(llave: String, valor: String?) {
        hoy = hoy.copy(ajustes = if (valor == null) hoy.ajustes - llave else hoy.ajustes + (llave to valor))
    }
    override fun ajustes(prefijo: String) = hoy.ajustes.filterKeys { it.startsWith(prefijo) }
}

class SecretosEnMemoria(vararg iniciales: Pair<String, String>) : Secretos {
    private val datos = iniciales.toMap().toMutableMap()
    override fun leer(llave: String) = synchronized(datos) { datos[llave] }
    override fun guardar(llave: String, valor: String?) {
        synchronized(datos) { if (valor == null) datos.remove(llave) else datos[llave] = valor }
    }
}
