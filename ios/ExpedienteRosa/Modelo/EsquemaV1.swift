import Foundation
import SwiftData

/// Lo que guardaba la app antes del protocolo 1, congelado: no se edita. Con esto SwiftData reconoce el archivo
/// de un teléfono sin actualizar y lo pasa a `EsquemaV2` sin perder la cola.
enum EsquemaV1: VersionedSchema {
    static let versionIdentifier = Schema.Version(1, 0, 0)
    static var models: [any PersistentModel.Type] { [Paciente.self, Estudio.self, Visita.self, EventoPendiente.self] }

    @Model
    final class Paciente {
        @Attribute(.unique) var id: String
        var folio: String
        var nombre: String
        var apellidoPaterno: String
        var apellidoMaterno: String?
        var nacimiento: String?
        var edad: Int?
        var comunidad: String
        var municipio: String?
        var consentimiento: Date
        var consentimientoFirmado: Data?
        var creadaPor: String
        var creada: Date
        var fusionadaEn: String?
        var entidadNacimiento: String?
        var idEira: String?
        var version: Int = 1

        init(id: String, folio: String, nombre: String, apellidoPaterno: String, comunidad: String, consentimiento: Date, creadaPor: String, creada: Date) {
            self.id = id; self.folio = folio; self.nombre = nombre; self.apellidoPaterno = apellidoPaterno
            self.comunidad = comunidad; self.consentimiento = consentimiento; self.creadaPor = creadaPor; self.creada = creada
        }
    }

    @Model
    final class Estudio {
        @Attribute(.unique) var id: String
        var pacienteId: String
        var tipoRaw: String
        var fecha: Date
        var resultadoRaw: String
        var nota: String?
        var registradoPor: String
        var visitaId: String?
        var clasificacion: String?
        var conductaRaw: String?
        var etapaRaw: String? = nil
        var interpretadoPor: String? = nil
        var interpretadoEn: Date? = nil

        init(id: String, pacienteId: String, tipoRaw: String, fecha: Date, resultadoRaw: String, registradoPor: String) {
            self.id = id; self.pacienteId = pacienteId; self.tipoRaw = tipoRaw; self.fecha = fecha
            self.resultadoRaw = resultadoRaw; self.registradoPor = registradoPor
        }
    }

    @Model
    final class Visita {
        @Attribute(.unique) var id: String
        var pacienteId: String
        var fecha: Date
        var comunidad: String
        var motivo: String?
        var registradaPor: String
        var estado: String? = nil
        var jornada: String? = nil

        init(id: String, pacienteId: String, fecha: Date, comunidad: String, registradaPor: String) {
            self.id = id; self.pacienteId = pacienteId; self.fecha = fecha; self.comunidad = comunidad; self.registradaPor = registradaPor
        }
    }

    @Model
    final class EventoPendiente {
        @Attribute(.unique) var llave: String
        var tipo: String
        var payload: Data
        var creado: Date

        init(llave: String, tipo: String, payload: Data, creado: Date) {
            self.llave = llave; self.tipo = tipo; self.payload = payload; self.creado = creado
        }
    }
}
