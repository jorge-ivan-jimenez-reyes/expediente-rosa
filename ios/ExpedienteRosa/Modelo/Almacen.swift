import Foundation
import Observation
import SwiftData

/// Forma de lo guardado en el teléfono. Para cambiar un modelo: se congela aquí la versión actual,
/// se agrega `EsquemaV2` y el paso de una a otra en `PlanMigracion.stages`.
enum EsquemaV1: VersionedSchema {
    static let versionIdentifier = Schema.Version(1, 0, 0)
    static var models: [any PersistentModel.Type] { Esquema.modelos }
}

enum PlanMigracion: SchemaMigrationPlan {
    static var schemas: [any VersionedSchema.Type] { [EsquemaV1.self] }
    static var stages: [MigrationStage] { [] }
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

    init(url: URL = ModelConfiguration().url) {
        self.url = url
        abrir()
    }

    /// Se puede repetir: con el teléfono bloqueado o sin espacio falla, y después abre.
    func abrir() {
        guard contenedor == nil else { return }
        do {
            contenedor = try ModelContainer(for: Schema(versionedSchema: EsquemaV1.self), migrationPlan: PlanMigracion.self,
                                            configurations: ModelConfiguration(url: url))
            falla = nil
        } catch {
            falla = String(describing: error)
        }
    }
}
