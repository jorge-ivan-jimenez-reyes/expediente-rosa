package expedienterosa.app.datos

import expedienterosa.nucleo.Almacen
import expedienterosa.nucleo.EstadoEvento
import expedienterosa.nucleo.EstudioLocal
import expedienterosa.nucleo.EventoGuardado
import expedienterosa.nucleo.Ficha
import expedienterosa.nucleo.Visita
import java.util.concurrent.Callable

/** El almacén del núcleo sobre Room. Solo guarda y lee: las reglas están en el núcleo. */
class AlmacenRoom(private val base: Base) : Almacen {
    private val t = base.tablas()

    override fun <T> enTransaccion(bloque: () -> T): T = base.runInTransaction(Callable { bloque() })

    override fun agregar(evento: EventoGuardado) = t.agregar(FilaEvento(evento.copy(orden = 0)))
    override fun reemplazar(llave: String, por: EventoGuardado) = enTransaccion {
        val orden = checkNotNull(t.orden(llave)) { "El evento ya no está en la cola" }
        t.quitar(llave)
        t.agregar(FilaEvento(por.copy(orden = orden)))
    }
    override fun porMandar(maximo: Int, despuesDe: Long) = t.porMandar(maximo, despuesDe).map { it.evento() }
    override fun eventos(vararg estados: EstadoEvento) = t.eventos(estados.toList()).map { it.evento() }
    override fun marcar(evento: EventoGuardado) =
        t.marcar(evento.llave, evento.estado, evento.confirmado, evento.conflictoId, evento.motivo, evento.reintentable, evento.enviado)
    override fun reencolarConfirmados() = t.reencolar()
    override fun borrarConfirmados(antesDe: Long) = t.borrarConfirmados(antesDe)

    override fun ficha(id: String) = t.ficha(id)?.ficha()
    override fun fichas() = t.fichas().map { it.ficha() }
    override fun guardar(ficha: Ficha) = t.poner(FilaFicha(ficha))
    override fun olvidarUniones() = t.olvidarUniones()
    override fun guardar(estudio: EstudioLocal) = t.poner(FilaEstudio(estudio))
    override fun guardar(visita: Visita) = t.poner(FilaVisita(visita))
    override fun estudios() = t.estudios().map { it.estudio }
    override fun visitas() = t.visitas().map { it.visita }
    override fun visitas(pacientes: Collection<String>) = t.visitas(pacientes.toList()).map { it.visita }

    // Una por una: SQLite de Android 8 no acepta más de 999 valores en una lista.
    override fun conservarSolo(fichas: Set<String>, registros: Set<String>) = enTransaccion {
        t.fichas().map { it.paciente.id }.filter { it !in fichas }.forEach(t::quitarFicha)
        t.idsEstudio().filter { it !in registros }.forEach(t::quitarEstudio)
        t.idsVisita().filter { it !in registros }.forEach(t::quitarVisita)
        t.borrarConfirmados(Long.MAX_VALUE)
    }

    override fun ajuste(llave: String) = t.ajuste(llave)
    override fun ponerAjuste(llave: String, valor: String?) = if (valor == null) t.quitarAjuste(llave) else t.poner(FilaAjuste(llave, valor))
    override fun ajustes(prefijo: String) = t.ajustes().filter { it.llave.startsWith(prefijo) }.associate { it.llave to it.valor }
}
