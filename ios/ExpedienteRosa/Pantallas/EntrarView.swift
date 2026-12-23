import SwiftUI

/// Entrar con la cuenta de cada quien. La primera vez necesita señal; después la sesión dura
/// 7 días y se renueva sola cada vez que el teléfono sincroniza.
struct EntrarView: View {
    /// Volver a entrar a media jornada: ya hay nombre de usuario y se puede cerrar sin entrar.
    var reentrar = false
    var alEntrar: () -> Void

    @Environment(Sincronizador.self) private var sync
    @Environment(\.dismiss) private var cerrar
    @AppStorage("login") private var loginGuardado = ""
    @State private var usuario = ""
    @State private var contrasena = ""
    @State private var verContrasena = false
    @State private var entrando = false
    @State private var error: String?
    @State private var fallos = 0
    @FocusState private var foco: Campo?
    private enum Campo { case usuario, contrasena }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Tema.Espacio.l) {
                    HStack(spacing: Tema.Espacio.m) {
                        Mascota(estado: sync.enLinea ? .saluda : .sinSenal, tamano: 56)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(reentrar ? "Vuelve a entrar" : "Entrar").font(.largeTitle.bold())
                            Text(reentrar ? "Lo que capturaste sigue en el teléfono." : "Expediente Rosa").font(.nota).foregroundStyle(Tema.secundario)
                        }
                    }
                    .padding(.top, Tema.Espacio.l)

                    if !sync.enLinea {
                        Label(reentrar ? "Sin señal. Puedes seguir capturando y entrar cuando vuelva."
                                       : "Para entrar la primera vez necesitas señal. Hazlo antes de salir a la comunidad.",
                              systemImage: "wifi.slash")
                            .font(.nota).foregroundStyle(Tema.ambar)
                    }

                    Tarjeta(espacio: Tema.Espacio.m) {
                        campo("Usuario") {
                            TextField("", text: $usuario)
                                .textContentType(.username)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .submitLabel(.next)
                                .focused($foco, equals: .usuario)
                                .onSubmit { foco = .contrasena }
                        }
                        campo("Contraseña") {
                            HStack {
                                Group {
                                    if verContrasena { TextField("", text: $contrasena) } else { SecureField("", text: $contrasena) }
                                }
                                .textContentType(.password)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .submitLabel(.go)
                                .focused($foco, equals: .contrasena)
                                .onSubmit { Task { await entrar() } }
                                Button { verContrasena.toggle() } label: {
                                    Image(systemName: verContrasena ? "eye.slash" : "eye").foregroundStyle(Tema.secundario)
                                        .frame(minWidth: Tema.toque, minHeight: Tema.toque)
                                }
                                .accessibilityLabel(verContrasena ? "Ocultar contraseña" : "Mostrar contraseña")
                            }
                        }
                    }

                    if let error {
                        Label(error, systemImage: "exclamationmark.circle.fill")
                            .font(.nota).foregroundStyle(Tema.rojo)
                            .transition(.opacity)
                    }

                    BotonPrincipal(titulo: entrando ? "Entrando…" : "Entrar", icono: "arrow.right.circle") {
                        Task { await entrar() }
                    }
                    .disabled(entrando || usuario.isEmpty || contrasena.isEmpty || !sync.enLinea)

                    Text("¿No puedes entrar? Pídele a coordinación que te cambie la contraseña.")
                        .font(.nota).foregroundStyle(Tema.secundario)
                }
                .padding(Tema.Espacio.l)
                .animation(Tema.resorte, value: error)
                .animation(Tema.resorte, value: sync.enLinea)
            }
            .background(Tema.fondo)
            .scrollDismissesKeyboard(.interactively)
            .toolbar {
                if reentrar {
                    ToolbarItem(placement: .cancellationAction) { Button("Ahora no") { cerrar() } }
                }
            }
            .sensoryFeedback(.error, trigger: fallos)
        }
        .onAppear {
            usuario = loginGuardado
            foco = usuario.isEmpty ? .usuario : .contrasena
        }
    }

    private func campo<C: View>(_ titulo: String, @ViewBuilder _ contenido: () -> C) -> some View {
        VStack(alignment: .leading, spacing: Tema.Espacio.xs) {
            Text(titulo).font(.nota).foregroundStyle(Tema.secundario)
            contenido()
                .font(.cuerpo)
                .padding(.leading, Tema.Espacio.m)
                .frame(minHeight: Tema.toque)
                .background(Tema.campo, in: .rect(cornerRadius: Tema.Radio.campo))
                .accessibilityLabel(titulo)
        }
    }

    private func entrar() async {
        guard !entrando, !usuario.isEmpty, !contrasena.isEmpty else { return }
        error = nil; entrando = true
        defer { entrando = false }
        do {
            let r = try await sync.api.entrar(usuario: usuario.trimmingCharacters(in: .whitespaces), contrasena: contrasena)
            guard r.cuenta.rolApp != nil else {
                await sync.api.salir()
                throw ErrorSync.noEntro("Tu cuenta es de patología: entra desde el panel en la computadora.")
            }
            Sesion.guardar(token: r.token, cuenta: r.cuenta)
            loginGuardado = r.cuenta.login
            contrasena = ""
            sync.necesitaEntrar = false
            alEntrar()
            // Al entrar desde cero lo hace `Pestanas` cuando aparece.
            if reentrar { await sync.ponerAlDia() }
        } catch {
            self.error = error.localizedDescription
            fallos += 1
            contrasena = ""
            foco = .contrasena
        }
    }
}

/// Quién usa el teléfono (de la cuenta) y «Salir». Reemplaza al selector de rol.
struct MenuCuenta: View {
    @Environment(Sincronizador.self) private var sync
    @AppStorage("rol") private var rol: Rol = .enfermeria
    @AppStorage("nombre") private var nombre = ""
    @AppStorage("login") private var login = ""
    @State private var confirmar = false

    var body: some View {
        Menu {
            Section("\(nombre) · \(rol.nombre)") {
                Button("Salir", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
                    confirmar = true
                }
            }
        } label: {
            HStack(spacing: Tema.Espacio.xs) {
                Image(systemName: rol.icono)
                Text(nombre.isEmpty ? rol.nombre : nombre.split(separator: " ").first.map(String.init) ?? nombre)
            }
            .font(.nota.weight(.semibold))
            .padding(.horizontal, Tema.Espacio.xs)
            .frame(minHeight: Tema.toque)
        }
        .accessibilityLabel("Cuenta: \(nombre), \(rol.nombre)")
        .alert("¿Salir?", isPresented: $confirmar) {
            Button("Cancelar", role: .cancel) {}
            Button("Salir", role: .destructive, action: salir)
        } message: {
            Text(advertencia)
        }
    }

    private var advertencia: String {
        var t = "Se borran de este teléfono las pacientes que ya se mandaron. Para volver a entrar necesitas señal"
        t += sync.enLinea ? "." : ", y ahora no hay."
        if sync.pendientes > 0 {
            let cuantos = sync.pendientes == 1 ? "Hay 1 registro" : "Hay \(sync.pendientes) registros"
            t = "\(cuantos) sin mandar. Se quedan guardados y se mandan cuando alguien vuelva a entrar. " + t
        }
        return t
    }

    private func salir() {
        // El teléfono sale ya; al servidor se le avisa después, si hay señal.
        var api = sync.api
        let token = api.token()
        api.token = { token }
        Task { [api] in await api.salir() }
        Sesion.borrar()
        login = ""   // ContentView vuelve a Entrar y borra lo sincronizado
    }
}
