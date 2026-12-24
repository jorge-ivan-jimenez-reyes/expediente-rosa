import SwiftUI
import SwiftData

/// Raíz: crea el sincronizador con el contexto de SwiftData y reparte las pestañas.
struct ContentView: View {
    @Environment(\.modelContext) private var contexto
    @State private var sync: Sincronizador?
    @State private var arrancando = true
    @State private var quedoSinBorrar = false
    /// Lo pone Sesion.guardar al entrar y MenuCuenta lo borra al salir.
    @AppStorage("login") private var login = ""
    @State private var candado = Candado()

    var body: some View {
        // ZStack a pantalla completa: mientras se crea el sincronizador, `principal` es un
        // ProgressView chico y un overlay tomaría su tamaño.
        ZStack {
            principal.frame(maxWidth: .infinity, maxHeight: .infinity)
            if arrancando { Arranque(organizacion: organizacion) { arrancando = false } }
        }
    }

    private var organizacion: Organizacion {
        #if DEBUG
        if VarianteCaptura.actual == .arranque { return .demo }
        #endif
        return sync?.organizacion ?? .neutra
    }

    @ViewBuilder private var principal: some View {
        #if DEBUG
        if ModoCaptura.pantalla != nil {
            if VarianteCaptura.actual == nil { RaizCaptura() } else { RaizVariante() }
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
                // Si el servidor dijo que ya no vale, se tapa con el candado: `Pestanas` sigue debajo con lo que se escribía.
                if login.isEmpty || (sync.api.token() == nil && !sync.necesitaEntrar) {
                    EntrarView { login = UserDefaults.standard.string(forKey: "login") ?? "" }.environment(sync)
                        // Aquí y no en «Salir»: ya no hay pantallas mostrando a las pacientes que se borran,
                        // y si la app se cerró a la mitad se termina al abrirla. Sin token pero con cuenta
                        // (Llavero cerrado) no se borra nada.
                        // Si salió a media sincronización, espera a que termine: lo que confirme ya se puede borrar.
                        .task(id: sync.sincronizando) { if login.isEmpty, !sync.sincronizando { borrarSincronizado(sync) } }
                } else {
                    Pestanas().environment(sync)
                        .onChange(of: sync.necesitaEntrar, initial: true) { _, hay in
                            if hay { candado.poner(EntrarView(reentrar: true) {}.environment(sync)) } else { candado.quitar() }
                        }
                        .onDisappear { candado.quitar() }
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
            ExpedienteRosaApp.programarJornadas()
            await sync?.bajarOrganizacion()   // no pide sesión: el nombre y el texto quedan listos antes de entrar
        }
        .alert("No se pudo borrar lo que ya se mandó", isPresented: $quedoSinBorrar) {
            Button("Entendido") {}
        } message: {
            Text("Las pacientes de la cuenta anterior siguen en este teléfono. Cierra la app y ábrela otra vez.")
        }
    }

    private func borrarSincronizado(_ sync: Sincronizador) {
        do { try sync.borrarSincronizado() } catch { quedoSinBorrar = true }
    }
}

struct Pestanas: View {
    @AppStorage("rol") private var rol: Rol = .enfermeria
    @Environment(Sincronizador.self) private var sync
    @State var pestana = "buscar"
    @Environment(\.scenePhase) private var fase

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
        // La cola no se mandó: no bloquea la captura, solo avisa arriba.
        .safeAreaInset(edge: .top, spacing: 0) {
            if sync.colaAtorada && pestana != "jornada" {
                aviso("\(sync.pendientes) sin mandar. Ver por qué", icono: "exclamationmark.triangle.fill") { pestana = "jornada" }
            }
        }
        .alert("Aviso del servidor", isPresented: Binding { sync.aviso != nil } set: { if !$0 { sync.aviso = nil } }) {
            Button("Entendido") {}
        } message: { Text(sync.aviso ?? "") }
        .animation(Tema.resorte, value: sync.colaAtorada)
        // Al abrir la app y cada vez que vuelve a primer plano: manda lo pendiente y baja las jornadas.
        .onChange(of: fase, initial: true) { _, nueva in
            if nueva == .active { Task { await sync.ponerAlDia() } }
        }
    }

    private func aviso(_ texto: String, icono: String, accion: @escaping () -> Void) -> some View {
        Button(action: accion) {
            Label(texto, systemImage: icono)
                .font(.nota.weight(.semibold))
                .frame(maxWidth: .infinity, minHeight: Tema.toque)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .foregroundStyle(Tema.ambar)
        .background(.bar)
        .transition(.move(edge: .top).combined(with: .opacity))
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
