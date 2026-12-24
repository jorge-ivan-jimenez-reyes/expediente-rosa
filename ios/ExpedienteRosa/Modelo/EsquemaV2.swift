import Foundation
import SwiftData

/// Las dos formas en que quedó la versión 2, congeladas: no se editan. A la primera se le agregó `firmaGuardada` sin
/// subir la versión, así que hay archivos de las dos.
enum EsquemaV2: VersionedSchema {
    static let versionIdentifier = Schema.Version(2, 0, 0)
    static var models: [any PersistentModel.Type] { [Paciente.self, Estudio.self, Visita.self, EventoPendiente.self, EstadoSync.self] }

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
        var fusionadaEn: String?
        var entidadNacimiento: String?
        @Attribute(originalName: "idEira") var idExterno: String?
        var version: Int = 1

        init(id: String, folio: String, nombre: String, apellidoPaterno: String, comunidad: String, creadaPor: String, creada: Date) {
            self.id = id; self.folio = folio; self.nombre = nombre; self.apellidoPaterno = apellidoPaterno
            self.comunidad = comunidad; self.creadaPor = creadaPor; self.creada = creada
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
        var fichaOriginal: String? = nil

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
        var fichaOriginal: String? = nil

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
        var confirmadoEn: Date?
        var motivo: String?
        var reintentable: Bool = false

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
        var servidor: String?

        init() {}
    }
}

enum EsquemaV2ConFirma: VersionedSchema {
    static let versionIdentifier = Schema.Version(2, 1, 0)
    static var models: [any PersistentModel.Type] {
        [Paciente.self, EsquemaV2.Estudio.self, EsquemaV2.Visita.self, EsquemaV2.EventoPendiente.self, EsquemaV2.EstadoSync.self]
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

        init(id: String, folio: String, nombre: String, apellidoPaterno: String, comunidad: String, creadaPor: String, creada: Date) {
            self.id = id; self.folio = folio; self.nombre = nombre; self.apellidoPaterno = apellidoPaterno
            self.comunidad = comunidad; self.creadaPor = creadaPor; self.creada = creada
        }
    }
}
