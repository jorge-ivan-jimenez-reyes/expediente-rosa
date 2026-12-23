import Foundation

/// Firmas de consentimiento de pacientes que ya se borraron del teléfono. El trazo no viaja al servidor
/// (allá solo va la fecha), así que esta es la única copia.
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

    static func leer(_ pacienteId: String) -> Data? { try? Data(contentsOf: url(pacienteId)) }
}
