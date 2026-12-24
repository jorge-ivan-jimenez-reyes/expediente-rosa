import SwiftUI
import SwiftData
import BackgroundTasks

@main
struct ExpedienteRosaApp: App {
    /// Tarea en segundo plano que baja las jornadas programadas (en Info.plist: BGTaskSchedulerPermittedIdentifiers).
    static let tareaJornadas = Config.identificador + ".jornadas"

    @State private var almacen = Almacen.compartido
    /// Se vuelve a preguntar cada vez que se abre la app.
    @State private var enterado = false
    @Environment(\.scenePhase) private var fase

    var body: some Scene {
        WindowGroup {
            if let contenedor = almacen.contenedor {
                if let falla = almacen.sinProteccion, !enterado {
                    SinProteccionView(falla: falla, reintentar: almacen.abrir) { enterado = true }
                } else {
                    ContentView().modelContainer(contenedor)
                }
            } else {
                AlmacenCerradoView(almacen: almacen)
            }
        }
        .onChange(of: fase) { _, nueva in
            if nueva == .active { almacen.abrir() }
            if nueva == .background { Self.programarJornadas() }
        }
        .backgroundTask(.appRefresh(Self.tareaJornadas)) {
            await Self.refrescarJornadas()
        }
    }

    /// Pide a iOS que despierte la app en unas horas para bajar las jornadas. En el simulador no hace nada.
    static func programarJornadas() {
        let pedido = BGAppRefreshTaskRequest(identifier: tareaJornadas)
        pedido.earliestBeginDate = .now.addingTimeInterval(3 * 3600)
        try? BGTaskScheduler.shared.submit(pedido)
    }

    static func refrescarJornadas() async {
        programarJornadas()
        // Con el teléfono bloqueado el archivo puede no abrir: se baja la próxima vez.
        Almacen.compartido.abrir()
        guard let contenedor = Almacen.compartido.contenedor else { return }
        let sync = Sincronizador.principal ?? Sincronizador(contexto: contenedor.mainContext, vigilarRed: false)
        await sync.prepararProximas()
    }
}
