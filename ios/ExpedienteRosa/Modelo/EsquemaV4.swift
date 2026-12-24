import Foundation
import SwiftData

/// La versión 4, congelada: no se edita. Su recibo no guardaba el folio ni cuándo se preguntó por él, y en la cola no
/// se distinguía lo que volvió por un respaldo restaurado.
enum EsquemaV4: VersionedSchema {
    static let versionIdentifier = Schema.Version(4, 0, 0)
    static var models: [any PersistentModel.Type] {
        [EsquemaV3.Paciente.self, EsquemaV2.Estudio.self, EsquemaV2.Visita.self, EsquemaV3.EventoPendiente.self, EsquemaV3.EstadoSync.self,
         ReciboEstudio.self]
    }

    @Model
    final class ReciboEstudio {
        @Attribute(.unique) var id: String
        var pacienteId: String
        var fecha: Date
        var capturo: String?
        var subio: String?
        var confirmadoEn: Date
        var enConflicto: Bool = false
        var porRevisar: Bool = false
        var falta: Bool = false

        init(id: String, pacienteId: String, fecha: Date, confirmadoEn: Date) {
            self.id = id; self.pacienteId = pacienteId; self.fecha = fecha; self.confirmadoEn = confirmadoEn
        }
    }
}
