import Foundation

// Lo que viaja a la API. Mismos nombres y formatos que api/src/index.ts.

struct PacienteDTO: Codable, Sendable, Hashable {
    var id: String
    var folio: String
    var nombre: String
    var apellidoPaterno: String
    var apellidoMaterno: String?
    var nacimiento: String?
    var edad: Int?
    var comunidad: String
    var municipio: String?
    var consentimiento: String   // ISO 8601
    var creadaPor: String
    var creada: String           // ISO 8601
    var estudios: [EstudioDTO]?  // solo viene en GET /pacientes
    var entidadNacimiento: String? = nil
    var idExterno: String? = nil
    var version: Int? = nil       // la pone el servidor; no se manda en el alta
    var visitas: [VisitaDTO]? = nil  // solo viene en GET /pacientes
    var edadEn: String? = nil     // «AAAA-MM-DD» en que tenía `edad`
    var fusionadaEn: String? = nil   // solo viene en GET /pacientes/:id de una ficha que ya se unió
    var firmaGuardada: Bool? = nil   // el servidor tiene el trazo; no se manda
}

extension PacienteDTO {
    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(id: try c.decode(String.self, forKey: .id), folio: try c.decode(String.self, forKey: .folio),
                  nombre: try c.decode(String.self, forKey: .nombre), apellidoPaterno: try c.decode(String.self, forKey: .apellidoPaterno),
                  apellidoMaterno: try c.decodeIfPresent(String.self, forKey: .apellidoMaterno),
                  nacimiento: try c.decodeIfPresent(String.self, forKey: .nacimiento), edad: try c.decodeIfPresent(Int.self, forKey: .edad),
                  comunidad: try c.decode(String.self, forKey: .comunidad), municipio: try c.decodeIfPresent(String.self, forKey: .municipio),
                  consentimiento: try c.decode(String.self, forKey: .consentimiento), creadaPor: try c.decode(String.self, forKey: .creadaPor),
                  creada: try c.decode(String.self, forKey: .creada), estudios: try c.decodeIfPresent([EstudioDTO].self, forKey: .estudios),
                  entidadNacimiento: try c.decodeIfPresent(String.self, forKey: .entidadNacimiento),
                  idExterno: try c.decodeIfPresent(String.self, forKey: .idExterno) ?? NombreViejo.idExterno(de: decoder),
                  version: try c.decodeIfPresent(Int.self, forKey: .version), visitas: try c.decodeIfPresent([VisitaDTO].self, forKey: .visitas),
                  edadEn: try c.decodeIfPresent(String.self, forKey: .edadEn), fusionadaEn: try c.decodeIfPresent(String.self, forKey: .fusionadaEn),
                  firmaGuardada: try c.decodeIfPresent(Bool.self, forKey: .firmaGuardada))
    }
}

/// `idExterno` se llamaba así antes del protocolo 1. Queda en las colas de teléfonos sin actualizar.
private enum NombreViejo: String, CodingKey {
    case idEira
    static func idExterno(de decoder: any Decoder) throws -> String? {
        try decoder.container(keyedBy: Self.self).decodeIfPresent(String.self, forKey: .idEira)
    }
}

/// Lo que manda el servidor en lugar de un texto cifrado que no pudo abrir.
let sinDescifrar = "[no se pudo descifrar: revisa CLAVE_DATOS]"

struct EstudioDTO: Codable, Sendable, Hashable {
    var id: String
    var pacienteId: String
    var tipo: String
    var fecha: String
    var resultado: String?        // no viene en lo que baja una cuenta de enfermería
    var nota: String?
    var registradoPor: String
    var visitaId: String? = nil
    var clasificacion: String? = nil
    var conducta: String? = nil   // rutina-1-anio | mastografia-tamizaje | imagen-complementaria | evaluacion-6-meses | referencia
    // Etapa (el patólogo interpreta en el panel web)
    var etapa: String? = nil      // tomado | en-laboratorio | interpretado | avisado
    var interpretadoPor: String? = nil
    var interpretadoEn: String? = nil   // ISO 8601
    var fichaOriginal: String? = nil    // de qué ficha venía, si esa ficha se unió a otra
}

struct VisitaDTO: Codable, Sendable, Hashable {
    var id: String
    var pacienteId: String
    var fecha: String             // ISO 8601
    var comunidad: String
    var motivo: String?
    var registradaPor: String
    var estado: String? = nil     // entidad federativa de la jornada
    var jornada: String? = nil    // «<comunidad> · <mes año>»
    var fichaOriginal: String? = nil
}

/// Valor de un campo editable de la paciente: texto o número (edad).
enum ValorCampo: Codable, Sendable, Hashable, ExpressibleByStringLiteral, ExpressibleByIntegerLiteral, CustomStringConvertible {
    case texto(String)
    case numero(Int)

    init(stringLiteral v: String) { self = .texto(v) }
    init(integerLiteral v: Int) { self = .numero(v) }
    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let n = try? c.decode(Int.self) { self = .numero(n) }
        else if let d = try? c.decode(Double.self) { self = .numero(Int(d)) }
        else { self = .texto(try c.decode(String.self)) }
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .texto(let s): try c.encode(s)
        case .numero(let n): try c.encode(n)
        }
    }
    var description: String {
        switch self {
        case .texto(let s): s
        case .numero(let n): String(n)
        }
    }
}

struct ActualizacionDTO: Codable, Sendable, Hashable {
    var pacienteId: String
    var campos: [String: ValorCampo]
    var versionBase: Int
    var autor: String
    /// Lo que se veía en cada uno de esos campos antes de corregir, o null. Se guarda al capturar y no se recalcula: tras
    /// restaurar un respaldo, la misma versión puede ser otra historia. nil si la dejó una versión anterior de la app.
    var visto: Paciente.Instantanea? = nil
}

extension ActualizacionDTO {
    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        var campos = try c.decode([String: ValorCampo].self, forKey: .campos)
        if let viejo = campos.removeValue(forKey: NombreViejo.idEira.rawValue) { campos["idExterno"] = campos["idExterno"] ?? viejo }
        self.init(pacienteId: try c.decode(String.self, forKey: .pacienteId), campos: campos,
                  versionBase: try c.decode(Int.self, forKey: .versionBase), autor: try c.decode(String.self, forKey: .autor),
                  visto: try c.decodeIfPresent(Paciente.Instantanea.self, forKey: .visto))
    }
}

struct ConsentimientoDTO: Codable, Sendable, Hashable {
    struct Firma: Codable, Sendable, Hashable { var metodo: String; var trazos: [[[Double]]] }
    var id: String
    var pacienteId: String
    var version: String
    var huellaTexto: String
    var aceptado: String      // ISO 8601
    var registradoPor: String
    var firma: Firma
}

struct EventoDTO: Codable, Sendable {
    var llave: String
    var tipo: String
    var paciente: PacienteDTO?
    var estudio: EstudioDTO?
    var visita: VisitaDTO? = nil
    var actualizacion: ActualizacionDTO? = nil
    var consentimiento: ConsentimientoDTO? = nil

    var pacienteId: String? {
        paciente?.id ?? estudio?.pacienteId ?? visita?.pacienteId ?? actualizacion?.pacienteId ?? consentimiento?.pacienteId
    }
}

extension EventoPendiente {
    /// Lo guardado → lo que espera el protocolo 1. nil si el contenido está dañado.
    /// El servidor rechaza un campo que no conoce, así que aquí se traduce lo que guardó una versión anterior de la app.
    var dto: EventoDTO? {
        let d = JSONDecoder()
        switch tipo {
        case "alta":
            // Sin `edadEn` se manda igual: el servidor pone el día del alta, y agregarlo aquí haría ver distinto un reenvío.
            guard let p = try? d.decode(PacienteDTO.self, from: payload) else { return nil }
            return EventoDTO(llave: llave, tipo: tipo, paciente: p)
        case "consentimiento":
            guard let c = try? d.decode(ConsentimientoDTO.self, from: payload) else { return nil }
            return EventoDTO(llave: llave, tipo: tipo, consentimiento: c)
        case "estudio":
            guard var e = try? d.decode(EstudioDTO.self, from: payload) else { return nil }
            e.interpretadoPor = nil; e.interpretadoEn = nil; e.fichaOriginal = nil   // los pone el servidor
            return EventoDTO(llave: llave, tipo: tipo, estudio: e)
        case "visita":
            guard var v = try? d.decode(VisitaDTO.self, from: payload) else { return nil }
            v.fichaOriginal = nil   // la pone el servidor
            return EventoDTO(llave: llave, tipo: tipo, visita: v)
        case "actualizacion":
            guard var a = try? d.decode(ActualizacionDTO.self, from: payload) else { return nil }
            // Aquí sí: sin fecha el servidor pondría el día en que llega, no el día en que se dijo.
            if a.campos["edad"] != nil, a.campos["edadEn"] == nil { a.campos["edadEn"] = .texto(Dia.texto(creado)) }
            return EventoDTO(llave: llave, tipo: tipo, actualizacion: a)
        default:
            return nil
        }
    }
}

extension EventoPendiente {
    /// Vacío si no es una corrección o la dejó una versión anterior de la app.
    var valoresAntes: Paciente.Instantanea {
        antes.flatMap { try? JSONDecoder().decode(Paciente.Instantanea.self, from: $0) } ?? [:]
    }
}

struct PeticionSync: Encodable, Sendable {
    static let protocolo = 1
    var protocolo = Self.protocolo
    var dispositivo: String
    /// La base que el teléfono conoce. nil si todavía no conoce ninguna.
    var epoca: String?
    var eventos: [EventoDTO]
}

/// Respuesta de `POST /sync`: un resultado por evento, en el mismo orden.
struct RespuestaSync: Decodable, Sendable {
    enum Estado: String, Decodable, Sendable { case aplicado, repetido, conflicto, rechazado }
    struct Resultado: Decodable, Sendable {
        var llave: String?
        var estado: Estado
        var conflictoId: String?
        var motivo: String?
        var reintentable: Bool?
        /// La ficha se había unido a esta otra.
        var redirigidoA: String?
        /// Traía el resultado de un papanicolaou que esta cuenta no puede afirmar: falta que lo lea patología.
        var porConfirmar: Bool?
    }
    struct Posible: Codable, Sendable, Hashable { var pacienteId: String; var con: String; var puntaje: Double; var razones: [String] }
    var protocolo: Int
    var epoca: String
    var resultados: [Resultado]
    var posiblesDuplicados: [Posible]?

    /// Si algo no cuadra no se le cree nada: la cola no se toca.
    func cuadra(con llaves: [String]) -> Bool {
        protocolo == PeticionSync.protocolo && !epoca.isEmpty && resultados.map(\.llave) == llaves
            && resultados.allSatisfy { r in
                switch r.estado {
                case .aplicado, .repetido: true
                case .conflicto: r.conflictoId?.isEmpty == false
                case .rechazado: r.motivo?.isEmpty == false && r.reintentable != nil
                }
            }
    }
}

/// `GET /decisiones`: lo que coordinación unió o separó, de lo más viejo a lo más nuevo.
struct RespuestaDecisiones: Decodable, Sendable {
    enum Tipo: String, Sendable { case unir, separar }
    /// `tipo` llega como texto: uno que esta versión no conoce no debe parecer una respuesta dañada.
    struct Decision: Decodable, Sendable { var cursor: String; var tipo: String; var a: String; var b: String; var cuando: String }
    var epoca: String
    var decisiones: [Decision]
    var cursor: String?
    var hayMas: Bool
}

/// Lo que pasó en una sincronización, para mostrarlo.
struct ResultadoSync: Sendable, Equatable {
    var aplicados = 0
    var repetidos = 0
    /// Chocaron con otra captura: los decide coordinación.
    var conflictos = 0
    /// Resultados de papanicolaou que esperan a patología.
    var porConfirmar = 0
    var posiblesDuplicados: [RespuestaSync.Posible] = []
    var confirmados: Int { aplicados + repetidos + conflictos }
}

/// Una comunidad que ya se bajó, para pedirle al servidor solo lo que cambió.
struct Bajada: Codable, Sendable, Equatable {
    var nombre: String
    var etag: String?
    var pacientes: Int
}

/// Datos mínimos de la paciente en seguimiento y conflictos.
struct PacienteCorta: Codable, Sendable, Hashable {
    var id: String
    var folio: String
    var nombre: String
    var apellidoPaterno: String
    var apellidoMaterno: String?
    var comunidad: String
    var nombreCompleto: String { [nombre, apellidoPaterno, apellidoMaterno].compactMap { $0 }.joined(separator: " ") }
}

/// GET /api/conflictos
struct ConflictoDTO: Codable, Sendable, Identifiable, Hashable {
    struct Campo: Codable, Sendable, Hashable {
        var campo: String
        var propuesto: ValorCampo?
        var actual: ValorCampo?
        var alRecibir: ValorCampo?
    }
    var id: String
    var pacienteId: String
    var autor: String
    var dispositivo: String?
    var creado: String
    var motivo: String           // version-distinta | paciente-no-existe | contenido-distinto | ficha-unida
    var versionBase: Int?
    var versionActual: Int?
    var campos: [Campo]
    var paciente: PacienteCorta?
    var tipo: String? = nil      // correccion | alta | estudio | visita | consentimiento
    /// Completos en estudio, visita y consentimiento; ahí `campos` viene vacío.
    var propuesto: Registro? = nil
    var actual: Registro? = nil
    /// Lo que ya estaba con ese id es de esta otra paciente.
    var pacienteActual: PacienteCorta? = nil
    var firmaDistinta: Bool? = nil

    /// Lo que hay que decir antes de decidir, además de los datos que no coinciden.
    var avisos: [String] {
        var a: [String] = []
        if let otra = pacienteActual { a.append("Lo que ya estaba es de otra paciente: \(otra.nombreCompleto), \(otra.folio), \(otra.comunidad).") }
        if firmaDistinta == true { a.append("Las dos firmas no son la misma.") }
        return a
    }

    /// Los campos que cambian si se acepta: lo que no venía no borra lo que hay.
    var seCambian: [Campo] { campos.filter { $0.propuesto != nil } }

    /// Al aceptarlo se agrega otro registro: nunca reemplaza al que estaba.
    var agregaRegistro: Bool { ["estudio", "visita", "consentimiento"].contains(tipo) }

    /// Los datos sueltos de un registro. Lo que no es texto ni número (la firma) se ignora.
    struct Registro: Codable, Sendable, Hashable {
        var valores: [String: ValorCampo] = [:]
        init(_ valores: [String: ValorCampo]) { self.valores = valores }
        init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: Llave.self)
            for k in c.allKeys { if let v = try? c.decode(ValorCampo.self, forKey: k) { valores[k.stringValue] = v } }
        }
        func encode(to encoder: any Encoder) throws { try valores.encode(to: encoder) }
        private struct Llave: CodingKey {
            var stringValue: String; var intValue: Int? { nil }
            init(stringValue: String) { self.stringValue = stringValue }
            init?(intValue: Int) { nil }
        }
    }
}

/// GET /api/seguimiento
struct SeguimientoDTO: Codable, Sendable, Identifiable, Hashable {
    var estudioId: String
    var tipo: String
    var fecha: String
    var motivo: String?
    // Enfermería recibe a quién falta avisarle, sin resultado ni plazo.
    var fechaLimite: String? = nil
    var vencido: Bool? = nil
    var diasRestantes: Int? = nil
    /// Avisarle no la saca de la lista: falta que la atiendan.
    var avisadoEn: String? = nil
    var paciente: PacienteCorta
    var id: String { estudioId }
}

/// GET /api/bitacora: quién, qué, cuándo. Sin datos clínicos.
struct EntradaBitacora: Codable, Sendable, Identifiable, Hashable {
    var id: String
    var cuando: String
    var tipo: String
    var autor: String?
    var dispositivo: String?
    var pacienteId: String?
    var otraPacienteId: String?
    var estudioId: String?
    var visitaId: String?
    var conflictoId: String?
    var campos: [String]?
    var version: Int?
}

/// `GET /duplicados`: una página de la cola.
struct PaginaDuplicados: Decodable, Sendable {
    var pares: [ParDuplicado]
    var total: Int
    var siguiente: String?
}

struct ParDuplicado: Codable, Sendable, Identifiable, Hashable {
    var llave: String
    var puntaje: Double
    var razones: String
    var a: PacienteDTO?
    var b: PacienteDTO?
    var id: String { llave }
}

enum ISO {
    nonisolated(unsafe) static let formato: ISO8601DateFormatter = ISO8601DateFormatter()
    static func texto(_ d: Date) -> String { formato.string(from: d) }
    static func fecha(_ s: String) -> Date? { formato.date(from: s) }
}

extension Paciente {
    /// Lo que se encola como alta. El servidor no acepta un alta sin la fecha en que aceptó (la rechaza y no se puede
    /// reintentar), así que sin esa fecha no se arma.
    func dtoDeAlta() throws -> PacienteDTO {
        guard consentimiento != nil else { throw Repositorio.Falla.sinFirma }
        return dto
    }

    /// Para comparar y para pruebas. Un alta se arma con `dtoDeAlta()`: aquí una ficha sin fecha de firma sale con "".
    var dto: PacienteDTO {
        PacienteDTO(id: id, folio: folio, nombre: nombre, apellidoPaterno: apellidoPaterno, apellidoMaterno: apellidoMaterno,
                    nacimiento: nacimiento, edad: edad, comunidad: comunidad, municipio: municipio,
                    consentimiento: consentimiento.map(ISO.texto) ?? "", creadaPor: creadaPor, creada: ISO.texto(creada), estudios: nil,
                    entidadNacimiento: entidadNacimiento, idExterno: idExterno, edadEn: edad == nil ? nil : edadEn)
    }
}

extension Estudio {
    var dto: EstudioDTO {
        EstudioDTO(id: id, pacienteId: pacienteId, tipo: tipoRaw, fecha: ISO.texto(fecha), resultado: resultadoRaw,
                   nota: nota, registradoPor: registradoPor, visitaId: visitaId, clasificacion: clasificacion,
                   conducta: conductaRaw, etapa: etapaRaw)
    }
    /// Con el id de la ficha en la que se capturó, aunque ya se vea en otra.
    func dto(de pacienteId: String) -> EstudioDTO { var d = dto; d.pacienteId = pacienteId; return d }
}

extension Visita {
    var dto: VisitaDTO {
        VisitaDTO(id: id, pacienteId: pacienteId, fecha: ISO.texto(fecha), comunidad: comunidad, motivo: motivo,
                  registradaPor: registradaPor, estado: estado, jornada: jornada)
    }
    func dto(de pacienteId: String) -> VisitaDTO { var d = dto; d.pacienteId = pacienteId; return d }
}

// MARK: - Jornadas programadas (GET /api/jornadas)

/// Jornada que coordinación programó en el panel: a qué comunidad va la brigada y qué día.
struct JornadaDTO: Codable, Sendable, Identifiable, Hashable {
    var id: String
    var comunidad: String
    var estado: String
    var municipio: String?
    var fecha: String            // "YYYY-MM-DD"
    var equipo: [String]?
    var nota: String?
    var pacientesPrevias: Int
    var estudiosPendientes: Int

    init(id: String, comunidad: String, estado: String, municipio: String? = nil, fecha: String,
         equipo: [String]? = nil, nota: String? = nil, pacientesPrevias: Int = 0, estudiosPendientes: Int = 0) {
        self.id = id; self.comunidad = comunidad; self.estado = estado; self.municipio = municipio
        self.fecha = fecha; self.equipo = equipo; self.nota = nota
        self.pacientesPrevias = pacientesPrevias; self.estudiosPendientes = estudiosPendientes
    }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        comunidad = try c.decode(String.self, forKey: .comunidad)
        estado = try c.decodeIfPresent(String.self, forKey: .estado) ?? ""
        municipio = try c.decodeIfPresent(String.self, forKey: .municipio)
        fecha = try c.decode(String.self, forKey: .fecha)
        equipo = try c.decodeIfPresent([String].self, forKey: .equipo)
        nota = try c.decodeIfPresent(String.self, forKey: .nota)
        pacientesPrevias = try c.decodeIfPresent(Int.self, forKey: .pacientesPrevias) ?? 0
        estudiosPendientes = try c.decodeIfPresent(Int.self, forKey: .estudiosPendientes) ?? 0
    }

    /// El día de la jornada en la zona del teléfono.
    var dia: Date? { Fechas.leer(fecha) }
}

/// Cuándo se bajaron al teléfono las pacientes de una jornada y cuántas eran.
struct PreparacionJornada: Codable, Sendable, Hashable {
    var en: Date
    var pacientes: Int
}
