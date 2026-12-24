import Foundation
import Observation
import os
import SwiftData

/// Forma de lo guardado en el teléfono. Para cambiar un modelo: se congela la versión actual en su propio archivo
/// (como `EsquemaV1`), se agrega la siguiente y el paso de una a otra en `PlanMigracion.stages`.
enum EsquemaV6: VersionedSchema {
    static let versionIdentifier = Schema.Version(6, 0, 0)
    static var models: [any PersistentModel.Type] { Esquema.modelos }
}

enum PlanMigracion: SchemaMigrationPlan {
    static var schemas: [any VersionedSchema.Type] { [EsquemaV1.self, EsquemaV2.self, EsquemaV2ConFirma.self, EsquemaV3.self, EsquemaV4.self, EsquemaV5.self, EsquemaV6.self] }
    /// Solo agrega y quita campos y cambia un nombre: la hace SwiftData sin código nuestro que pueda fallar a la mitad.
    /// Lo que está en la cola se traduce al leerlo (`EventoPendiente.dto`), así que el archivo no se reescribe.
    static var stages: [MigrationStage] { [
        .lightweight(fromVersion: EsquemaV1.self, toVersion: EsquemaV2.self),
        .lightweight(fromVersion: EsquemaV2.self, toVersion: EsquemaV2ConFirma.self),
        .lightweight(fromVersion: EsquemaV2ConFirma.self, toVersion: EsquemaV3.self),
        .lightweight(fromVersion: EsquemaV3.self, toVersion: EsquemaV4.self),
        .lightweight(fromVersion: EsquemaV4.self, toVersion: EsquemaV5.self),
        .lightweight(fromVersion: EsquemaV5.self, toVersion: EsquemaV6.self),
    ] }
}

/// El archivo con lo capturado. Si no abre, la app no captura: una base vacía parecería
/// que todo está bien y lo de ese día se perdería al cerrarla.
@MainActor
@Observable
final class Almacen {
    /// Un solo contenedor para la app y para la tarea en segundo plano.
    static let compartido = Almacen()

    private(set) var contenedor: ModelContainer?
    /// Por qué no abrió, para que coordinación lo reporte. nil si abrió.
    private(set) var falla: String?
    private let url: URL

    /// Por qué no se pudo asegurar que lo guardado quede cifrado con el teléfono bloqueado. nil si se pudo.
    private(set) var sinProteccion: String?
    private let cifrar: (_ ruta: String) throws -> Void

    init(url: URL = ModelConfiguration().url, cifrar: @escaping (_ ruta: String) throws -> Void = Almacen.cifrar) {
        self.url = url; self.cifrar = cifrar
        abrir()
    }

    /// Se puede repetir: con el teléfono bloqueado o sin espacio falla, y después abre.
    func abrir() {
        guard contenedor == nil else {
            if sinProteccion != nil { proteger() }
            return
        }
        do {
            contenedor = try ModelContainer(for: Schema(versionedSchema: EsquemaV6.self), migrationPlan: PlanMigracion.self,
                                            configurations: ModelConfiguration(url: url))
            falla = nil
            proteger()
        } catch {
            falla = String(describing: error)
        }
    }

    /// Cifrado con el código del teléfono mientras está bloqueado. `completeUnlessOpen` y no `complete`: con
    /// `complete`, si la pantalla se bloquea a media sincronización el archivo abierto deja de poder escribirse,
    /// y la bajada de jornadas en segundo plano casi siempre corre con el teléfono bloqueado. Así el archivo ya
    /// abierto sigue sirviendo y uno cerrado no se puede abrir. La carpeta va incluida para que la hereden
    /// los archivos que SQLite crea después.
    private func proteger() {
        let carpeta = url.deletingLastPathComponent()
        var fallas: [String] = []
        do {
            let archivos = try FileManager.default.contentsOfDirectory(atPath: carpeta.path)
                .filter { $0.contains(url.deletingPathExtension().lastPathComponent) }
            for ruta in [carpeta.path] + archivos.map({ carpeta.appending(path: $0).path }) {
                do { try cifrar(ruta) } catch { fallas.append(error.localizedDescription) }
            }
        } catch { fallas.append(error.localizedDescription) }
        sinProteccion = fallas.first
        if let sinProteccion { Logger(subsystem: Config.identificador, category: "Almacen").error("Sin protección: \(sinProteccion)") }
    }

    nonisolated static func cifrar(_ ruta: String) throws {
        try FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUnlessOpen], ofItemAtPath: ruta)
    }
}
