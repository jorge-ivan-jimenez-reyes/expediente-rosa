import CryptoKit
import Foundation

/// Lo que cambia de una organización a otra (`GET /organizacion`). El teléfono guarda lo último que bajó; antes de
/// eso valen estos valores neutros. Lo que falte en la respuesta también queda neutro.
struct Organizacion: Codable, Sendable, Equatable {
    var nombre = ""
    var nombreLegal: String?
    var logo: String?
    var estados: [String] = []
    var etiquetas = Etiquetas()
    var consentimiento: TextoConsentimiento?
    var formulario = Formulario()
    /// Tipos de estudio que captura. Los que esta versión no conoce no se ofrecen.
    var estudios: [String] = TipoEstudio.allCases.map(\.rawValue)
    var reglas: Reglas?

    static let neutra = Organizacion()

    struct Etiquetas: Codable, Sendable, Equatable { var idExterno = "ID externo" }
    struct Reglas: Codable, Sendable, Equatable { var version: String?; var validadas: Bool }

    init() {}

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        nombre = try c.decode(String.self, forKey: .nombre)   // sin nombre no es una organización
        nombreLegal = try c.decodeIfPresent(String.self, forKey: .nombreLegal)
        logo = try c.decodeIfPresent(String.self, forKey: .logo)
        estados = try c.decodeIfPresent([String].self, forKey: .estados) ?? []
        etiquetas = try c.decodeIfPresent(Etiquetas.self, forKey: .etiquetas) ?? Etiquetas()
        consentimiento = try c.decodeIfPresent(TextoConsentimiento.self, forKey: .consentimiento).flatMap { $0.sirve ? $0 : nil }
        formulario = try c.decodeIfPresent(Formulario.self, forKey: .formulario) ?? Formulario()
        estudios = try c.decodeIfPresent([String].self, forKey: .estudios) ?? Self.neutra.estudios
        reglas = try? c.decodeIfPresent(Reglas.self, forKey: .reglas)
    }

    var tipos: [TipoEstudio] { estudios.compactMap(TipoEstudio.init(rawValue:)) }
    /// «Nombre» o «Nombre · Nombre legal».
    var firma: String { [nombre, nombreLegal].compactMap { $0?.nilSiVacio }.joined(separator: " · ") }
    /// Las entidades donde trabaja y luego las demás.
    var entidades: (suyas: [String], otras: [String]) { (estados, Entidades.todas.filter { !estados.contains($0) }) }
}

/// Qué campos del alta pide la organización.
struct Formulario: Codable, Sendable, Equatable {
    enum Campo: String, Codable, Sendable { case oculto, opcional, obligatorio }
    var municipio = Campo.opcional
    var entidadNacimiento = Campo.opcional
    var idExterno = Campo.opcional
}

/// El texto vigente que firma la paciente. La app nunca pone uno propio.
struct TextoConsentimiento: Codable, Sendable, Equatable {
    var version: String
    var titulo: String
    var parrafos: [String]
    var ficticio: Bool

    var sirve: Bool { !version.isEmpty && parrafos.contains { !$0.limpio.isEmpty } }

    /// SHA-256 en hexadecimal de los párrafos unidos con un salto de línea.
    var huella: String {
        SHA256.hash(data: Data(parrafos.joined(separator: "\n").utf8)).map { String(format: "%02x", $0) }.joined()
    }
}
