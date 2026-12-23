import Foundation
import SwiftData

/// Motivos que pone el teléfono. Los del servidor son texto libre con prefijo («dato-invalido:…»).
enum MotivoRechazo: String {
    case ilegible, pesaDeMas = "pesa-de-mas", peticionRechazada = "peticion-rechazada"
}

/// Un registro de la cola, con lo necesario para ubicarlo y decidir. Sin resultados ni datos clínicos: la ve cualquier rol.
struct EnCola: Identifiable, Equatable, Sendable {
    var id: String            // llave del evento
    var tipo: String
    var quien: String         // nombre de la paciente
    var que: String           // «Alta», «Estudio: Mastografía»…
    var creado: Date
    var pacienteId: String?
    var motivo: String?
    var reintentable: Bool
    /// El alta de su paciente también está en la cola.
    var conAltaEnCola = false

    /// Por qué no se mandó, en palabras de quien captura. El servidor nunca manda el valor, solo el campo.
    @MainActor var porQue: String? {
        guard let motivo else { return nil }
        let partes = motivo.split(separator: ":", maxSplits: 1).map(String.init)
        let ruta = partes.count > 1 ? partes[1] : ""
        switch partes[0] {
        case "campo-desconocido": return "El servidor no conoce el dato «\(Self.campo(ruta))». Puede faltar actualizar la app o el servidor."
        case "dato-invalido" where ruta.contains("firma"): return "La firma no se pudo leer. Hay que volver a firmar."
        case "dato-invalido": return "«\(Self.campo(ruta))» no es válido."
        case "paciente-pendiente":
            return conAltaEnCola ? "Espera a que llegue el alta de la paciente." : "El servidor no tiene a esta paciente."
        case "error-interno", MotivoRechazo.peticionRechazada.rawValue: return "El servidor no lo pudo guardar. Se vuelve a intentar solo."
        case MotivoRechazo.pesaDeMas.rawValue: return "Pesa más de lo que el servidor acepta."
        case MotivoRechazo.ilegible.rawValue: return "El teléfono no lo pudo leer."
        default: return "El servidor no lo aceptó."
        }
    }

    var sePuedeCorregir: Bool { motivo?.hasPrefix("dato-invalido") == true && !reintentable }
    /// Solo si no hay remedio: lo que se vuelve a mandar solo no se ofrece tirar.
    var sePuedeDescartar: Bool { motivo != nil && (!reintentable || (motivo == "paciente-pendiente" && !conAltaEnCola)) }

    /// «paciente.edadEn» → «Fecha de la edad».
    @MainActor private static func campo(_ ruta: String) -> String {
        let nombre = ruta.split(separator: ".").last { Int($0) == nil }.map(String.init) ?? ruta
        return ["evento": "El registro", "": "El registro"][nombre] ?? CampoPaciente.nombre(nombre)
    }
}

extension Repositorio {
    /// Lo que falta mandar, del más viejo al más nuevo.
    func cola(soloRechazados: Bool = false) -> [EnCola] {
        let d = soloRechazados
            ? FetchDescriptor<EventoPendiente>(predicate: #Predicate { $0.confirmadoEn == nil && $0.motivo != nil }, sortBy: [SortDescriptor(\.creado)])
            : FetchDescriptor<EventoPendiente>(predicate: #Predicate { $0.confirmadoEn == nil }, sortBy: [SortDescriptor(\.creado)])
        let eventos = (try? contexto.fetch(d)) ?? []
        guard !eventos.isEmpty else { return [] }
        let altas = Set(((try? contexto.fetch(FetchDescriptor<EventoPendiente>(predicate: #Predicate { $0.confirmadoEn == nil && $0.tipo == "alta" }))) ?? [])
            .compactMap { $0.dto?.pacienteId })
        return eventos.map { ev in
            let dto = ev.dto, id = dto?.pacienteId
            let ficha = id.flatMap { try? Uniones(contexto: contexto).ficha($0) }
            let quien = ficha?.nombreCompleto ?? dto?.paciente.map { [$0.nombre, $0.apellidoPaterno].joined(separator: " ") }
            return EnCola(id: ev.llave, tipo: ev.tipo, quien: quien ?? "Sin nombre", que: Self.que(ev.tipo, dto), creado: ev.creado, pacienteId: id,
                          motivo: ev.motivo, reintentable: ev.reintentable, conAltaEnCola: ev.tipo != "alta" && id.map(altas.contains) == true)
        }
    }

    /// Lo que falta mandar de una paciente, también lo que se capturó en fichas que luego se unieron a la suya.
    func cola(de p: Paciente) -> [EnCola] {
        let ids = (try? Uniones(contexto: contexto).fichas(de: p.id)) ?? [p.id]
        return cola().filter { $0.pacienteId.map(ids.contains) == true }
    }

    private static func que(_ tipo: String, _ dto: EventoDTO?) -> String {
        switch tipo {
        case "alta": "Alta"
        case "consentimiento": "Firma de consentimiento"
        case "visita": "Visita"
        case "estudio": dto?.estudio.map { "Estudio: " + (TipoEstudio(rawValue: $0.tipo)?.nombre ?? $0.tipo) } ?? "Estudio"
        case "actualizacion":
            "Corrección" + (dto?.actualizacion.map { a in ": " + a.campos.keys.filter { $0 != "edadEn" }.sorted().map(CampoPaciente.nombre).joined(separator: ", ") } ?? "")
        default: tipo.capitalizandoPrimera
        }
    }

    // MARK: Corregir lo que el servidor no aceptó. No lo guardó, así que se cambia el mismo registro, con otra llave.

    private func enCola(_ llave: String) -> EventoPendiente? {
        try? contexto.fetch(FetchDescriptor<EventoPendiente>(predicate: #Predicate { $0.llave == llave && $0.confirmadoEn == nil })).first
    }

    private func reemplazar(_ ev: EventoPendiente, con payload: Data) throws {
        ev.payload = payload
        ev.llave = UUID().uuidString
        ev.motivo = nil
        do { try contexto.save() } catch { contexto.rollback(); throw error }
        alCambiar?()
    }

    func altaRechazada(de p: Paciente) -> EventoPendiente? {
        let d = FetchDescriptor<EventoPendiente>(predicate: #Predicate { $0.tipo == "alta" && $0.confirmadoEn == nil && $0.motivo != nil && !$0.reintentable })
        return ((try? contexto.fetch(d)) ?? []).first { $0.dto?.pacienteId == p.id }
    }

    func corregirAlta(_ ev: EventoPendiente, _ p: Paciente, _ campos: [String: ValorCampo]) throws {
        for (k, v) in campos { p.poner(k, v) }
        try reemplazar(ev, con: try JSONEncoder().encode(p.dto))
    }

    func estudio(enCola llave: String) -> Estudio? {
        guard let id = enCola(llave)?.dto?.estudio?.id else { return nil }
        return try? contexto.fetch(FetchDescriptor<Estudio>(predicate: #Predicate { $0.id == id })).first
    }

    func corregirEstudio(_ llave: String, _ e: NuevoEstudio) throws {
        guard let ev = enCola(llave), let local = estudio(enCola: llave), let id = ev.dto?.pacienteId else { return }
        let (nota, clasificacion) = try textos(de: e)
        local.tipo = e.tipo; local.resultado = e.resultado; local.nota = nota
        local.clasificacion = clasificacion; local.conducta = e.conducta
        local.etapa = Etapa.alGuardar(e.tipo, e.resultado)
        var dto = local.dto
        dto.pacienteId = id   // viaja con el id con el que se capturó
        try reemplazar(ev, con: try JSONEncoder().encode(dto))
    }

    func visita(enCola llave: String) -> Visita? {
        guard let id = enCola(llave)?.dto?.visita?.id else { return nil }
        return try? contexto.fetch(FetchDescriptor<Visita>(predicate: #Predicate { $0.id == id })).first
    }

    func corregirVisita(_ llave: String, comunidad: String, motivo: String) throws {
        guard let ev = enCola(llave), let local = visita(enCola: llave), let id = ev.dto?.pacienteId else { return }
        guard !comunidad.limpio.isEmpty else { throw Falla.faltaComunidad }
        guard motivo.limpio.count <= 200 else { throw Falla.motivoLargo }
        local.comunidad = comunidad.limpio; local.motivo = motivo.limpio.nilSiVacio
        var dto = local.dto
        dto.pacienteId = id
        try reemplazar(ev, con: try JSONEncoder().encode(dto))
    }

    func volverAFirmar(_ llave: String, firma: FirmaCapturada, texto: TextoConsentimiento) throws {
        guard let ev = enCola(llave), let id = ev.dto?.pacienteId else { return }
        guard texto.sirve else { throw Falla.sinTexto }
        guard firma.vale else { throw Falla.sinFirma }
        let ahora = Date.now
        if let p = try Uniones(contexto: contexto).ficha(id) { p.consentimientoFirmado = firma.dibujo }
        try reemplazar(ev, con: try JSONEncoder().encode(consentimiento(de: id, firma: firma, texto: texto, aceptado: ahora)))
    }

    // MARK: Descartar

    /// Qué más se pierde al descartar un alta: todo lo de esa paciente que sigue en la cola.
    func dependenDe(_ llave: String) -> [EnCola] {
        guard let ev = enCola(llave), ev.tipo == "alta", let id = ev.dto?.pacienteId else { return [] }
        return cola().filter { $0.pacienteId == id && $0.id != llave }
    }

    /// Lo saca de la cola y del teléfono, sin guardar. Devuelve la comunidad de la ficha, para volver a bajarla.
    func quitar(_ llave: String) throws -> String? {
        guard let ev = enCola(llave) else { return nil }
        let dto = ev.dto
        let ficha = try dto?.pacienteId.flatMap { try Uniones(contexto: contexto).ficha($0) }
        contexto.delete(ev)
        switch ev.tipo {
        case "alta":
            guard let id = dto?.pacienteId else { return nil }
            for otro in try contexto.fetch(FetchDescriptor<EventoPendiente>(predicate: #Predicate { $0.confirmadoEn == nil })) where otro.dto?.pacienteId == id { contexto.delete(otro) }
            for e in try contexto.fetch(FetchDescriptor<Estudio>(predicate: #Predicate { $0.pacienteId == id })) { contexto.delete(e) }
            for v in try contexto.fetch(FetchDescriptor<Visita>(predicate: #Predicate { $0.pacienteId == id })) { contexto.delete(v) }
            if let ficha { contexto.delete(ficha) }
            return nil
        case "estudio":
            if let id = dto?.estudio?.id {
                for e in try contexto.fetch(FetchDescriptor<Estudio>(predicate: #Predicate { $0.id == id })) { contexto.delete(e) }
            }
        case "visita":
            if let id = dto?.visita?.id {
                for v in try contexto.fetch(FetchDescriptor<Visita>(predicate: #Predicate { $0.id == id })) { contexto.delete(v) }
            }
        default: break
        }
        return ficha?.comunidad
    }
}
