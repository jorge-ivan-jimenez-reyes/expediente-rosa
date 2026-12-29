import Foundation
import SwiftData

/// La versión 3, congelada: no se edita. Su recibo guardaba el nombre de la paciente y el tipo de estudio.
enum EsquemaV3: VersionedSchema {
    static let versionIdentifier = Schema.Version(3, 0, 0)
    static var models: [any PersistentModel.Type] {
        [Paciente.self, EsquemaV2.Estudio.self, EsquemaV2.Visita.self, EventoPendiente.self, EstadoSync.self, ReciboEstudio.self]
    }

    @Model
    final class Paciente {
        @Attribute(.unique) var id: String
        var folio: String
        var nombre: String
        var apellidoPaterno: String
        var apellidoMaterno: String?
        var nacimiento: String?
        var edad: Int?
        var edadEn: String?
        var comunidad: String
        var municipio: String?
        var consentimiento: Date?
        var consentimientoFirmado: Data?
        var creadaPor: String
        var creada: Date
        var firmaGuardada: Bool?
        var fusionadaEn: String?
        var entidadNacimiento: String?
        @Attribute(originalName: "idEira") var idExterno: String?
        var version: Int = 1
        var sinAceptar: String?

        init(id: String, folio: String, nombre: String, apellidoPaterno: String, comunidad: String, creadaPor: String, creada: Date) {
            self.id = id; self.folio = folio; self.nombre = nombre; self.apellidoPaterno = apellidoPaterno
            self.comunidad = comunidad; self.creadaPor = creadaPor; self.creada = creada
        }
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

        init(llave: String, tipo: String, payload: Data, creado: Date) {
            self.llave = llave; self.tipo = tipo; self.payload = payload; self.creado = creado
        }
    }

    @Model
    final class EstadoSync {
        @Attribute(.unique) var id: String = "unico"
        var epoca: String?
        var cursor: String?
        var organizacion: Data?
        var logo: Data?
        var bajadas: Data?
        var pares: Data?
        var servidor: String?

        init() {}
    }

    @Model
    final class ReciboEstudio {
        @Attribute(.unique) var id: String
        var pacienteId: String
        var paciente: String
        var tipoRaw: String
        var fecha: Date
        var registradoPor: String
        var confirmadoEn: Date
        var porRevisar: Bool = false
        var falta: Bool = false

        init(id: String, pacienteId: String, paciente: String, tipoRaw: String, fecha: Date, registradoPor: String, confirmadoEn: Date) {
            self.id = id; self.pacienteId = pacienteId; self.paciente = paciente; self.tipoRaw = tipoRaw
            self.fecha = fecha; self.registradoPor = registradoPor; self.confirmadoEn = confirmadoEn
        }
    }
}
