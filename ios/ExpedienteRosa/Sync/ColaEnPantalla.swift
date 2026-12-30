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
    /// El servidor perdió a su paciente: sale cuando se vuelva a registrar.
    var noEsta = false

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
            if conAltaEnCola { return "Espera a que llegue el alta de la paciente." }
            return noEsta ? "El servidor volvió a un respaldo y ya no tiene a \(quien). Vuelve a registrarla con su firma y esto se manda solo."
                          : "El servidor no tiene a esta paciente."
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
        let altas = (try? altasEnCola()) ?? []
        return eventos.map { ev in
            let dto = ev.dto, id = dto?.pacienteId
            let ficha = id.flatMap { try? Uniones(contexto: contexto).ficha($0) }
            let quien = ficha?.nombreCompleto ?? dto?.paciente.map { [$0.nombre, $0.apellidoPaterno].joined(separator: " ") }
            return EnCola(id: ev.llave, tipo: ev.tipo, quien: quien ?? "Sin nombre", que: Self.que(ev.tipo, dto), creado: ev.creado, pacienteId: id,
                          motivo: ev.motivo, reintentable: ev.reintentable, conAltaEnCola: ev.tipo != "alta" && id.map(altas.contains) == true, noEsta: ficha?.noEsta == true)
        }
    }

    /// Lo que falta mandar de una paciente, también lo que se capturó en fichas que luego se unieron a la suya.
    func cola(de p: Paciente) -> [EnCola] {
        let ids = (try? Uniones(contexto: contexto).fichas(de: p.id)) ?? [p.id]
        return cola().filter { $0.pacienteId.map(ids.contains) == true }
    }

    /// Las pacientes cuya alta sigue en este teléfono: falta que entre.
    func altasEnCola() throws -> Set<String> {
        Set(try contexto.fetch(FetchDescriptor<EventoPendiente>(predicate: #Predicate { $0.confirmadoEn == nil && $0.tipo == "alta" })).compactMap { $0.dto?.pacienteId })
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
    // Si corrige otra persona queda a su nombre, y lo que se capturó primero se guarda en `original`.

    private func enCola(_ llave: String) -> EventoPendiente? {
        try? contexto.fetch(FetchDescriptor<EventoPendiente>(predicate: #Predicate { $0.llave == llave && $0.confirmadoEn == nil })).first
    }

    /// Quién capturó lo que se va a corregir: `suyo` es el nombre que lleva.
    private func esDeOtra(_ ev: EventoPendiente, _ suyo: String?) -> Bool { !esMio(ev, autor: suyo) }

    private func reemplazar(_ ev: EventoPendiente, con payload: Data, deOtra: Bool) throws {
        if deOtra { ev.original = ev.original ?? ev.payload; ev.login = login }
        ev.payload = payload
        ev.enviado = false
        ev.llave = UUID().uuidString
        ev.motivo = nil
        do { try contexto.save() } catch { contexto.rollback(); throw error }
        alCambiar?()
    }

    func altaRechazada(de p: Paciente) throws -> EventoPendiente? {
        let d = FetchDescriptor<EventoPendiente>(predicate: #Predicate { $0.tipo == "alta" && $0.confirmadoEn == nil && $0.motivo != nil && !$0.reintentable })
        return try contexto.fetch(d).first { $0.dto?.pacienteId == p.id }
    }

    func corregirAlta(_ ev: EventoPendiente, _ p: Paciente, _ campos: [String: ValorCampo]) throws {
        // Antes de tocar la ficha: sin fecha de firma el alta volvería a salir rechazada.
        guard p.consentimiento != nil else { throw Falla.sinFirma }
        let deOtra = esDeOtra(ev, p.creadaPor)
        for (k, v) in campos { p.poner(k, v) }
        if deOtra { p.creadaPor = autor }
        try reemplazar(ev, con: try JSONEncoder().encode(p.dtoDeAlta()), deOtra: deOtra)
    }

    func estudio(enCola llave: String) -> Estudio? {
        guard let id = enCola(llave)?.dto?.estudio?.id else { return nil }
        return try? contexto.fetch(FetchDescriptor<Estudio>(predicate: #Predicate { $0.id == id })).first
    }

    func corregirEstudio(_ llave: String, _ e: NuevoEstudio) throws {
        guard let ev = enCola(llave), let local = estudio(enCola: llave), let id = ev.dto?.pacienteId else { return }
        let (nota, clasificacion) = try textos(de: e)
        let deOtra = esDeOtra(ev, local.registradoPor)
        if deOtra { local.registradoPor = autor }
        local.tipo = e.tipo; local.resultado = e.resultado; local.nota = nota
        local.clasificacion = clasificacion; local.conducta = e.conducta
        local.etapa = Etapa.alGuardar(e.tipo, e.resultado)
        let interpretado = local.etapa == .interpretado
        local.interpretadoPor = interpretado ? autor : nil; local.interpretadoEn = interpretado ? .now : nil
        try reemplazar(ev, con: try JSONEncoder().encode(local.dto(de: id)), deOtra: deOtra)
    }

    func visita(enCola llave: String) -> Visita? {
        guard let id = enCola(llave)?.dto?.visita?.id else { return nil }
        return try? contexto.fetch(FetchDescriptor<Visita>(predicate: #Predicate { $0.id == id })).first
    }

    func corregirVisita(_ llave: String, comunidad: String, motivo: String) throws {
        guard let ev = enCola(llave), let local = visita(enCola: llave), let id = ev.dto?.pacienteId else { return }
        guard !comunidad.limpio.isEmpty else { throw Falla.faltaComunidad }
        guard motivo.limpio.count <= 200 else { throw Falla.motivoLargo }
        let deOtra = esDeOtra(ev, local.registradaPor)
        if deOtra { local.registradaPor = autor }
        local.comunidad = comunidad.limpio; local.motivo = motivo.limpio.nilSiVacio
        try reemplazar(ev, con: try JSONEncoder().encode(local.dto(de: id)), deOtra: deOtra)
    }

    func volverAFirmar(_ llave: String, firma: FirmaCapturada, texto: TextoConsentimiento) throws {
        guard let ev = enCola(llave), let id = ev.dto?.pacienteId else { return }
        guard texto.sirve else { throw Falla.sinTexto }
        guard firma.vale else { throw Falla.sinFirma }
        let ahora = Date.now
        if let p = try Uniones(contexto: contexto).ficha(id) { p.consentimientoFirmado = firma.dibujo }
        try reemplazar(ev, con: try JSONEncoder().encode(consentimiento(de: id, firma: firma, texto: texto, aceptado: ahora)),
                       deOtra: esDeOtra(ev, ev.dto?.consentimiento?.registradoPor))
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
                // Sin ella no se sabría de qué día son.
                guard try contexto.fetchCount(FetchDescriptor<Estudio>(predicate: #Predicate { $0.visitaId == id })) == 0 else { throw Falla.visitaConEstudios }
                for v in try contexto.fetch(FetchDescriptor<Visita>(predicate: #Predicate { $0.id == id })) { contexto.delete(v) }
            }
        case "actualizacion": if let ficha { try regresar(ev, en: ficha) }
        default: break
        }
        return ficha?.comunidad
    }

    /// La corrección no se aplicó: la ficha vuelve a decir lo que decía, salvo lo que otra corrección cambió después.
    /// Las de la versión anterior de la app no traen lo que decía: ahí se apunta que ese dato no se aceptó. No guarda.
    func regresar(_ ev: EventoPendiente, en p: Paciente) throws {
        let siguientes = try contexto.fetch(FetchDescriptor<EventoPendiente>(predicate: #Predicate { $0.tipo == "actualizacion" && $0.confirmadoEn == nil },
                                                                             sortBy: [SortDescriptor(\.creado)]))
            .filter { $0.llave != ev.llave && $0.creado > ev.creado && $0.dto?.pacienteId == p.id }
        let antes = ev.valoresAntes, propuesto = ev.dto?.actualizacion?.campos ?? [:]
        var dudosos = Set(p.sinAceptar?.split(separator: ",").map(String.init) ?? [])
        for campo in Set(antes.keys).union(propuesto.keys) {
            if let otra = siguientes.first(where: { $0.dto?.actualizacion?.campos[campo] != nil }) {
                var suyos = otra.valoresAntes
                suyos[campo] = antes[campo]   // sin nada si no se sabe: tampoco puede regresar a lo que no se aceptó
                otra.antes = try JSONEncoder().encode(suyos)
            } else if let valor = antes[campo] {
                p.poner(campo, valor)
            } else if campo != "edadEn", p.valor(campo) == propuesto[campo] {
                dudosos.insert(campo)
            }
        }
        p.sinAceptar = dudosos.sorted().joined(separator: ",").nilSiVacio
        ev.antes = nil
    }
}
