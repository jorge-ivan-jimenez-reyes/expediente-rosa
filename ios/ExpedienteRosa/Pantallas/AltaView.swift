import SwiftUI

/// Alta con consentimiento firmado. Sin firma no se guarda (LFPDPPP 2025: datos de
/// salud piden consentimiento expreso y por escrito).
struct AltaView: View {
    var inicial: NuevaPaciente
    /// La que el servidor perdió y se vuelve a registrar.
    var deNuevo: Paciente?
    var alGuardar: (Paciente) -> Void

    init(inicial: NuevaPaciente, alGuardar: @escaping (Paciente) -> Void) { self.inicial = inicial; self.alGuardar = alGuardar }
    init(deNuevo p: Paciente, alGuardar: @escaping (Paciente) -> Void) { inicial = NuevaPaciente(p); deNuevo = p; self.alGuardar = alGuardar }

    @Environment(Sincronizador.self) private var sync
    @Environment(\.dismiss) private var cerrar
    @State private var captura = CapturaAlta()
    /// El texto que se le muestra a esta paciente. No cambia aunque a media captura se baje una versión nueva.
    @State private var texto: TextoConsentimiento?
    @State private var guardada = false
    @State private var error: String?
    @State private var avisos = 0
    /// Con el teclado abierto el botón de abajo se sube con él y tapa la firma: mientras tanto no se muestra.
    @State private var conTeclado = false

    private var faltan: [String] {
        captura.datos.faltan + (texto == nil ? [Self.faltaTexto] : captura.firma == nil ? ["firma"] : [])
    }
    private static let faltaTexto = "texto de consentimiento"
    private var listo: Bool { faltan.isEmpty }

    var body: some View {
        NavigationStack {
          ScrollViewReader { lector in
            ScrollView {
                VStack(spacing: Tema.Espacio.l) {
                    HStack(spacing: Tema.Espacio.m) {
                        Mascota(estado: .saluda, tamano: 52)
                        Text(deNuevo == nil ? "Primera visita. Pedimos lo mínimo: nombre, edad, comunidad y su firma."
                             : "El servidor volvió a un respaldo y ya no la tiene. Confirma con ella que estos son sus datos y pídele que firme otra vez.")
                            .font(.footnote).foregroundStyle(Tema.secundario)
                        Spacer(minLength: 0)
                    }
                    Tarjeta {
                        CampoTexto(titulo: "Nombre", texto: $captura.datos.nombre)
                        Renglon {
                            CampoTexto(titulo: "Apellido paterno", texto: $captura.datos.paterno)
                            CampoTexto(titulo: "Apellido materno", texto: $captura.datos.materno)
                        }
                        Renglon {
                            CampoTexto(titulo: "Comunidad", texto: $captura.datos.comunidad)
                            if captura.datos.formulario.municipio != .oculto { CampoTexto(titulo: "Municipio", texto: $captura.datos.municipio) }
                        }
                        if captura.datos.formulario.entidadNacimiento != .oculto { SelectorEntidad(titulo: "Entidad de nacimiento", entidad: $captura.datos.entidad) }
                        if captura.datos.formulario.idExterno != .oculto {
                            CampoTexto(titulo: sync.organizacion.etiquetas.idExterno, texto: $captura.datos.idExterno, mayusculas: true)
                        }
                        Toggle("Sabe su fecha de nacimiento", isOn: $captura.datos.sabeFecha.animation(Tema.resorte))
                            .font(.cuerpo)
                            .tint(Tema.rosaRelleno)
                            .frame(minHeight: Tema.toque)
                        if captura.datos.sabeFecha {
                            VStack(alignment: .leading, spacing: 0) {
                                Text(captura.datos.nacimiento == nil ? "Nacimiento: mueve la rueda hasta su fecha" : "Nacimiento")
                                    .font(.nota).foregroundStyle(captura.datos.nacimiento == nil ? Tema.ambar : Tema.secundario)
                                DatePicker("Nacimiento", selection: Binding { captura.datos.nacimiento ?? Self.dondeEmpiezaLaRueda } set: { captura.datos.nacimiento = $0 },
                                           in: ...Date.now, displayedComponents: .date)
                                    .datePickerStyle(.wheel)
                                    .labelsHidden()
                                    .frame(maxWidth: .infinity)
                            }
                        } else {
                            CampoTexto(titulo: "Edad", texto: $captura.datos.edad, teclado: .numberPad)
                                .frame(maxWidth: 104)
                        }
                    }
                    .id("datos")

                    Tarjeta {
                        if captura.seQuito {
                            Label("Cambiaron los datos de la paciente después de firmar. Tiene que firmar otra vez.", systemImage: "exclamationmark.triangle.fill")
                                .font(.nota).foregroundStyle(Tema.ambar)
                        }
                        ConsentimientoYFirma(texto: texto, firma: $captura.firma) {
                            await sync.bajarOrganizacion()
                            texto = sync.organizacion.consentimiento
                            captura.datos.formulario = sync.organizacion.formulario
                        }
                        .id(captura.lienzo)
                    }
                    .id("firma")

                    if let error {
                        Label(error, systemImage: "exclamationmark.triangle.fill")
                            .font(.nota).foregroundStyle(Tema.rojo)
                    }
                }
                .padding(Tema.Espacio.l)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Tema.fondo)
            .navigationTitle(deNuevo == nil ? "Nueva paciente" : "Volver a registrar")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancelar") { cerrar() } }
                // El teclado numérico de «Edad» no trae tecla para cerrarse.
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button("Listo") { cerrarTeclado() }.fontWeight(.semibold)
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in conTeclado = true }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in conTeclado = false }
            // Al empezar a firmar ya no se está escribiendo.
            .onChange(of: captura.firma != nil) { _, firmo in if firmo { cerrarTeclado() } }
            .safeAreaInset(edge: .bottom) {
                // Mientras falte algo, el botón dice qué y al tocarlo lleva ahí (la firma queda
                // abajo del pliegue). Sin firma nunca se guarda: `guardar()` solo corre si `listo`.
                if !conTeclado {
                Group {
                    if listo {
                        BotonPrincipal(titulo: "Guardar", icono: "checkmark", accion: guardar)
                    } else {
                        Button { irAFalta(lector) } label: {
                            Label("Falta: \(faltan.joined(separator: ", "))", systemImage: faltan == ["firma"] ? "signature" : "arrow.down")
                                .font(.seccion)
                                .frame(maxWidth: .infinity, minHeight: Tema.toque)
                        }
                        .buttonStyle(.glass)
                        .tint(Tema.rosa)
                    }
                }
                .padding(.horizontal, Tema.Espacio.l).padding(.bottom, Tema.Espacio.s)
                .animation(Tema.resorte, value: faltan)
                .sensoryFeedback(.warning, trigger: avisos)
                }
            }
            .overlay { if guardada { Guardada() } }
            .sensoryFeedback(.success, trigger: guardada)
          }
        }
        .onAppear {
            captura = CapturaAlta(datos: DatosAlta(inicial, formulario: sync.organizacion.formulario))
            texto = sync.organizacion.consentimiento
        }
    }

    private func cerrarTeclado() {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }

    private func irAFalta(_ lector: ScrollViewProxy) {
        avisos += 1
        let destino = captura.datos.faltan.isEmpty ? "firma" : "datos"
        withAnimation(Tema.resorte) { lector.scrollTo(destino, anchor: .top) }
    }

    /// Solo es la posición inicial de la rueda; no se guarda hasta que la muevan.
    private static let dondeEmpiezaLaRueda = Calendar.current.date(byAdding: .year, value: -40, to: .now)!

    private func guardar() {
        guard listo, let firma = captura.firma, let texto else { return }
        let p = captura.datos.paciente
        do {
            let nueva = try sync.repositorio.alta(p, firma: firma, texto: texto, deNuevo: deNuevo)
            withAnimation(Tema.resorteLogro) { guardada = true }
            Task {
                try? await Task.sleep(for: .milliseconds(900))
                alGuardar(nueva)
            }
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// Lo escrito en el alta. Empieza vacío: un valor puesto por la app se guardaría como si lo hubiera dicho la paciente.
struct DatosAlta: Equatable {
    var nombre = "", paterno = "", materno = "", comunidad = "", municipio = "", entidad = "", idExterno = ""
    var edad = ""
    var sabeFecha = false
    var nacimiento: Date?
    /// Qué campos pide la organización.
    var formulario = Formulario()

    static let edades = 12...110

    init() {}

    init(_ p: NuevaPaciente, formulario: Formulario = Formulario()) {
        self.formulario = formulario
        nombre = p.nombre; paterno = p.apellidoPaterno; materno = p.apellidoMaterno ?? ""
        comunidad = p.comunidad; municipio = p.municipio ?? ""
        entidad = p.entidadNacimiento ?? ""; idExterno = p.idExterno ?? ""
        edad = p.edad.map(String.init) ?? ""
        nacimiento = p.nacimiento.flatMap(FechasIA.fecha)
        sabeFecha = nacimiento != nil
    }

    @MainActor var faltan: [String] {
        var f: [String] = []
        if nombre.limpio.isEmpty { f.append("nombre") }
        if paterno.limpio.isEmpty { f.append("apellido paterno") }
        if comunidad.limpio.isEmpty { f.append("comunidad") }
        if sabeFecha {
            if nacimiento == nil { f.append("fecha de nacimiento") }
        } else if !(Int(edad.limpio).map(Self.edades.contains) ?? false) {
            f.append("edad")
        }
        for (campo, regla, valor) in [("municipio", formulario.municipio, municipio), ("entidadNacimiento", formulario.entidadNacimiento, entidad),
                                      ("idExterno", formulario.idExterno, idExterno)] where regla == .obligatorio && valor.limpio.isEmpty {
            f.append(CampoPaciente.enFrase(campo))
        }
        return f
    }

    var paciente: NuevaPaciente {
        NuevaPaciente(nombre: nombre.limpio, apellidoPaterno: paterno.limpio, apellidoMaterno: materno.limpio.nilSiVacio,
                      nacimiento: sabeFecha ? nacimiento.map(FechasIA.texto) : nil, edad: sabeFecha ? nil : Int(edad.limpio),
                      comunidad: comunidad.limpio, municipio: visible(municipio, formulario.municipio),
                      entidadNacimiento: visible(entidad, formulario.entidadNacimiento), idExterno: visible(idExterno, formulario.idExterno))
    }

    /// Un campo oculto no se manda aunque venga de una hoja escaneada: nadie lo revisó.
    private func visible(_ texto: String, _ regla: Formulario.Campo) -> String? { regla == .oculto ? nil : texto.limpio.nilSiVacio }
}

/// Confirmación al guardar. Es un logro: aquí sí hay rebote.
struct Guardada: View {
    @State private var aparece = false
    var body: some View {
        ZStack {
            Rectangle().fill(.regularMaterial).ignoresSafeArea()
            VStack(spacing: Tema.Espacio.m) {
                Mascota(estado: .contenta, tamano: 64)
                    .overlay(alignment: .bottomTrailing) {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.system(size: 22))
                            .foregroundStyle(.white, Tema.verde)
                            .symbolEffect(.bounce, value: aparece)
                            .offset(x: 4, y: -2)
                    }
                    .scaleEffect(aparece ? 1 : 0.6)
                Text("Guardada").font(.titulo)
                Text("Se manda cuando haya señal").font(.cuerpo).foregroundStyle(Tema.secundario)
            }
        }
        .transition(.opacity)
        .onAppear { withAnimation(Tema.resorteLogro) { aparece = true } }
    }
}
