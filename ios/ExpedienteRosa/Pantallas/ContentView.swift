import SwiftUI
import SwiftData

/// Raíz: crea el sincronizador con el contexto de SwiftData y reparte las pestañas.
struct ContentView: View {
    @Environment(\.modelContext) private var contexto
    @State private var sync: Sincronizador?
    @State private var arrancando = true
    /// Lo pone Sesion.guardar al entrar y MenuCuenta lo borra al salir.
    @AppStorage("login") private var login = ""

    var body: some View {
        // ZStack a pantalla completa: mientras se crea el sincronizador, `principal` es un
        // ProgressView chico y un overlay tomaría su tamaño.
        ZStack {
            principal.frame(maxWidth: .infinity, maxHeight: .infinity)
            if arrancando { Arranque { arrancando = false } }
        }
    }

    @ViewBuilder private var principal: some View {
        #if DEBUG
        if ModoCaptura.pantalla != nil {
            RaizCaptura()
        } else {
            raiz
        }
        #else
        raiz
        #endif
    }

    private var raiz: some View {
        Group {
            if let sync {
                // Sin cuenta no se entra; con el token en el Llavero, sí aunque no haya señal.
                if login.isEmpty || Sesion.token == nil {
                    EntrarView { login = UserDefaults.standard.string(forKey: "login") ?? "" }.environment(sync)
                } else {
                    Pestanas().environment(sync)
                }
            } else {
                ProgressView()
            }
        }
        .task {
            if sync == nil {
                let nuevo = Sincronizador(contexto: contexto)
                Sincronizador.principal = nuevo
                sync = nuevo
            }
            Inteligencia.precalentar()
            ExpedienteRosaApp.programarJornadas()
            // Al abrir con señal: baja las jornadas programadas y sus pacientes.
            if let sync, sync.enLinea { await sync.prepararProximas() }
        }
    }
}

struct Pestanas: View {
    @AppStorage("rol") private var rol: Rol = .enfermeria
    @Environment(Sincronizador.self) private var sync
    @State var pestana = "buscar"
    @State private var reentrar = false

    var body: some View {
        TabView(selection: $pestana) {
            Tab("Buscar", systemImage: "magnifyingglass", value: "buscar") {
                BuscarView(irAJornada: { pestana = "jornada" }).anchoLegible()
            }
            Tab("Jornada", systemImage: "antenna.radiowaves.left.and.right", value: "jornada") {
                JornadaView().anchoLegible()
            }
            .badge(sync.pendientes)
            Tab("Revisión", systemImage: "person.2.badge.gearshape", value: "revision") {
                RevisionView().anchoLegible()
            }
        }
        .tint(Tema.rosa)
        .tabBarMinimizeBehavior(.onScrollDown)
        // La sesión venció a media jornada: nunca bloquea la captura, solo avisa arriba.
        .safeAreaInset(edge: .top, spacing: 0) {
            if sync.necesitaEntrar {
                Button { reentrar = true } label: {
                    Label("Vuelve a entrar para mandar lo capturado", systemImage: "person.badge.key")
                        .font(.nota.weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: Tema.toque)
                }
                .buttonStyle(.plain)
                .foregroundStyle(Tema.ambar)
                .background(.bar)
                .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .animation(Tema.resorte, value: sync.necesitaEntrar)
        .sheet(isPresented: $reentrar) {
            EntrarView(reentrar: true) { reentrar = false }
        }
        // Con la app abierta y con señal, revisa cada 10 s si coordinación programó o cambió una jornada
        // en el panel, y baja sus pacientes. Sin señal no hace nada.
        .task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(10))
                if sync.enLinea { _ = await sync.prepararProximas() }
            }
        }
    }
}

extension Rol {
    var icono: String {
        switch self {
        case .enfermeria: "cross.case"
        case .medico: "stethoscope"
        case .coordinadora: "person.text.rectangle"
        }
    }
}

#Preview {
    ContentView()
        .modelContainer(for: Esquema.modelos, inMemory: true)
}

extension View {
    /// En iPad (sobre todo acostado) el contenido no se estira a todo lo ancho: columna centrada de
    /// lectura cómoda, con el mismo fondo a los lados. En iPhone no cambia nada.
    func anchoLegible(_ maximo: CGFloat = 760) -> some View {
        frame(maxWidth: maximo)
            .frame(maxWidth: .infinity)
            .background(Tema.fondo.ignoresSafeArea())
    }
}
