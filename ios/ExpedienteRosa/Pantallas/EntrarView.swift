import SwiftUI

/// Entrar con la cuenta de cada quien. La primera vez necesita señal; después la sesión dura
/// 7 días y se renueva sola cada vez que el teléfono sincroniza.
struct EntrarView: View {
    /// Volver a entrar a media jornada, con la app abierta debajo: solo la misma cuenta.
    var reentrar = false
    var alEntrar: () -> Void

    @Environment(Sincronizador.self) private var sync
    @AppStorage("login") private var loginGuardado = ""
    @State private var usuario = ""
    @State private var contrasena = ""
    @State private var verContrasena = false
    @State private var entrando = false
    @State private var error: String?
    @State private var otraCuenta = false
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
                        Label(reentrar ? "Para entrar necesitas señal. Lo capturado no se pierde."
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
                                .disabled(reentrar)
                                .focused($foco, equals: .usuario)
                                .onSubmit { foco = .contrasena }
                                .accessibilityLabel("Usuario")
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
                                .accessibilityLabel("Contraseña")
                                Button { verContrasena.toggle() } label: {
                                    Image(systemName: verContrasena ? "eye.slash" : "eye").foregroundStyle(Tema.secundario)
                                        .frame(minWidth: Tema.toque, minHeight: Tema.toque)
                                }
                                .accessibilityLabel(verContrasena ? "Ocultar contraseña" : "Mostrar contraseña")
                            }
                        }
                    }

                    if let error = error ?? sync.servidorAjeno.map({ ErrorSync.otroServidor($0) }).map({ "\($0.localizedDescription) \($0.queHacer)" }) {
                        Label(error, systemImage: "exclamationmark.circle.fill")
                            .font(.nota).foregroundStyle(Tema.rojo)
                            .transition(.opacity)
                    }

                    BotonPrincipal(titulo: entrando ? "Entrando…" : "Entrar", icono: "arrow.right.circle") {
                        Task { await entrar() }
                    }
                    .disabled(entrando || sync.servidorAjeno != nil || usuario.isEmpty || contrasena.isEmpty || !sync.enLinea)

                    if reentrar {
                        Button("Entrar con otra cuenta") { otraCuenta = true }
                            .frame(maxWidth: .infinity, minHeight: Tema.toque).tint(Tema.rosa)
                    }

                    Text("¿No puedes entrar? Pídele a coordinación que te cambie la contraseña.")
                        .font(.nota).foregroundStyle(Tema.secundario)
                }
                .padding(Tema.Espacio.l)
                .animation(Tema.resorte, value: error)
                .animation(Tema.resorte, value: sync.enLinea)
            }
            .background(Tema.fondo)
            .scrollDismissesKeyboard(.interactively)
            .alert("¿Entrar con otra cuenta?", isPresented: $otraCuenta) {
                Button("Cancelar", role: .cancel) {}
                Button("Otra cuenta", role: .destructive) { sync.olvidarSesion(); loginGuardado = "" }
            } message: {
                Text("Se borra del teléfono lo que ya se mandó y lo que estaba a medio escribir. Lo que falta mandar se queda guardado.")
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
            // La etiqueta de accesibilidad va en cada control: puesta aquí pisaba la del botón del ojo.
        }
    }

    private func entrar() async {
        guard !entrando, !usuario.isEmpty, !contrasena.isEmpty else { return }
        error = nil; entrando = true
        defer { entrando = false }
        do {
            try await sync.entrar(usuario: usuario.trimmingCharacters(in: .whitespaces), contrasena: contrasena, reentrar: reentrar)
            contrasena = ""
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
        sync.olvidarSesion()
        login = ""   // ContentView vuelve a Entrar y borra lo sincronizado
    }
}
