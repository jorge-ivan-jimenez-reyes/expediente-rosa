import Foundation

/// Firmas de consentimiento que el servidor no tiene, de pacientes que ya se borraron del teléfono: las de antes del
/// protocolo 1, cuando el trazo no viajaba. Esta es la única copia.
enum Firmas {
    static func url(_ pacienteId: String) -> URL {
        let nombre = pacienteId.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? pacienteId
        return URL.applicationSupportDirectory.appending(path: "Firmas").appending(path: nombre)
    }

    static func guardar(_ trazo: Data, de pacienteId: String) throws {
        let u = url(pacienteId)
        try FileManager.default.createDirectory(at: u.deletingLastPathComponent(), withIntermediateDirectories: true)
        try trazo.write(to: u, options: [.atomic, .completeFileProtectionUnlessOpen])
    }

    static func borrar(_ pacienteId: String) { try? FileManager.default.removeItem(at: url(pacienteId)) }

    static func leer(_ pacienteId: String) -> Data? { try? Data(contentsOf: url(pacienteId)) }
}
