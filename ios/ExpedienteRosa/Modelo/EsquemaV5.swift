import Foundation
import SwiftData

/// La versión 5, congelada: no se edita. Su ficha no guardaba si el servidor la perdió al volver a un respaldo.
enum EsquemaV5: VersionedSchema {
    static let versionIdentifier = Schema.Version(5, 0, 0)
    static var models: [any PersistentModel.Type] {
        [EsquemaV3.Paciente.self, EsquemaV2.Estudio.self, EsquemaV2.Visita.self, EventoPendiente.self, EsquemaV3.EstadoSync.self, ReciboEstudio.self]
    }

    @Model
    final class EventoPendiente {
        @Attribute(.unique) var llave: String
        var tipo: String
        var payload: Data
        var creado: Date
        var confirmadoEn: Date?
        var motivo: String?
        var reintentable: Bool = false
        var enviado: Bool = false
        var login: String?
        var original: Data?
        var antes: Data?
        var turno: Int = 1

        init(llave: String, tipo: String, payload: Data, creado: Date) {
            self.llave = llave; self.tipo = tipo; self.payload = payload; self.creado = creado
        }
    }

    @Model
    final class ReciboEstudio {
        @Attribute(.unique) var id: String
        var pacienteId: String
        var folio: String?
        var fecha: Date
        var capturo: String?
        var subio: String?
        var confirmadoEn: Date
        var enConflicto: Bool = false
        var porRevisar: Bool = false
        var falta: Bool = false
        var intentadoEn: Date?

        init(id: String, pacienteId: String, fecha: Date, confirmadoEn: Date) {
            self.id = id; self.pacienteId = pacienteId; self.fecha = fecha; self.confirmadoEn = confirmadoEn
        }
    }
}
