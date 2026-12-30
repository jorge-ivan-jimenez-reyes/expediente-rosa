import SwiftUI

/// Estado de la jornada: señal, lo que falta por mandar, preparar antes de salir.
struct JornadaView: View {
    @Environment(Sincronizador.self) private var sync
    @AppStorage("comunidad") private var comunidad = ""
    /// Lo que se está escribiendo en «Comunidad». No es la comunidad de trabajo hasta confirmarlo: con cada tecla
    /// guardada, una visita capturada a medio escribir salía con «San M».
    @State private var borradorComunidad = ""
    /// Entidad federativa de la jornada. Va en cada visita nueva junto con «comunidad · mes año».
    @AppStorage("estado") private var entidad = ""
    #if DEBUG
    @State private var apiURL = Config.apiURL.absoluteString
    @State private var errorServidor: String?
    #endif
    @State private var preparadas: Int?
    @State private var error: String?
    @State private var preparando = false
    @State private var exito = 0
    /// Unos segundos después de sincronizar bien, la mascota rebota.
    @State private var celebrando = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: Tema.Espacio.l) {
                    ProximaJornada()
                    estado
                    QuienVeQue()
                    if let r = sync.ultimoResultado, r.confirmados > 0 { tarjetaResultado(r) }
                    if let falla = sync.fallaDecisiones {
                        Label("No se bajó lo que decidió coordinación. \(falla)", systemImage: "exclamationmark.triangle.fill")
                            .font(.nota).foregroundStyle(Tema.ambar)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    if let error {
                        Label(error, systemImage: "exclamationmark.triangle.fill")
                            .font(.nota).foregroundStyle(Tema.rojo)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .transition(.opacity)
                    }
                    preparar
                    #if DEBUG
                    simular
                    servidor
                    #endif
                    MarcaOrganizacion().padding(.top, Tema.Espacio.l)
                }
                .padding(Tema.Espacio.l)
                .animation(Tema.resorte, value: sync.ultimoResultado?.aplicados)
                .animation(Tema.resorte, value: sync.colaAtorada)
                .animation(Tema.resorte, value: error)
                .animation(Tema.resorte, value: sync.proximasJornadas.count)
            }
            .background(Tema.fondo)
            .navigationTitle("Jornada")
            .toolbar { ToolbarItem(placement: .topBarLeading) { MenuCuenta() } }
            .sensoryFeedback(.success, trigger: exito)
        }
    }

    private var estado: some View {
        Tarjeta(espacio: Tema.Espacio.l) {
            HStack {
                EstadoSenal(enLinea: sync.enLinea)
                Spacer()
                if let u = sync.ultimaSync {
                    Text("Última: \(u.formatted(.relative(presentation: .named)))")
                        .font(.nota).foregroundStyle(Tema.secundario)
                }
            }
            HStack(alignment: .center, spacing: Tema.Espacio.s) {
                HStack(alignment: .firstTextBaseline, spacing: Tema.Espacio.s) {
                    Text("\(sync.pendientes)")
                        .font(.cifra)
                        .contentTransition(.numericText(value: Double(sync.pendientes)))
                        .animation(Tema.resorte, value: sync.pendientes)
                    Text(sync.pendientes == 1 ? "registro por mandar" : "registros por mandar")
                        .font(.cuerpo).foregroundStyle(Tema.secundario)
                }
                .accessibilityElement(children: .combine)
                Spacer(minLength: 0)
                if let estado = estadoMascota {
                    Mascota(estado: estado, tamano: 56)
                        .padding(.vertical, -6) // no agranda el renglón
                        .transition(.opacity.combined(with: .scale(scale: 0.8)))
                }
            }
            .animation(Tema.resorte, value: estadoMascota)
            if sync.colaSinLeer {
                Label("\(Sincronizador.sinLeerCola) La cifra es la última que se supo. No borres la app; ciérrala y ábrela otra vez.",
                      systemImage: "exclamationmark.triangle.fill")
                    .font(.nota).foregroundStyle(Tema.rojo)
            }
            if sync.colaAtorada { atorada }
            if !sync.perdidos.isEmpty {
                Label(sync.perdidos.count == 1 ? "El servidor pudo perder 1 estudio. Hay que revisarlo" : "El servidor pudo perder \(sync.perdidos.count) estudios. Hay que revisarlos",
                      systemImage: "exclamationmark.triangle.fill")
                    .font(.nota).foregroundStyle(Tema.rojo)
            }
            if sync.pendientes > 0 || !sync.perdidos.isEmpty {
                NavigationLink { ColaView() } label: {
                    Label(sync.rechazados.isEmpty && sync.perdidos.isEmpty ? "Ver qué falta mandar" : "Ver qué pasó y corregir", systemImage: "list.bullet")
                        .font(.cuerpo.weight(.semibold)).frame(minHeight: Tema.toque)
                }
                .tint(Tema.rosa)
            }
            Button {
                Task { await sincronizar() }
            } label: {
                Label(sync.sincronizando ? "Sincronizando…" : "Sincronizar", systemImage: "arrow.triangle.2.circlepath")
                    .symbolEffect(.rotate, options: .repeating, isActive: sync.sincronizando)
                    .font(.seccion)
                    .frame(maxWidth: .infinity, minHeight: Tema.toque)
            }
            .buttonStyle(.glassProminent)
            .tint(Tema.rosaRelleno)
            .disabled(!sync.enLinea || sync.sincronizando)
        }
    }

    /// Por qué no se mandó la cola y qué hacer. El detalle de cada registro está en `ColaView`.
    private var atorada: some View {
        VStack(alignment: .leading, spacing: Tema.Espacio.s) {
            if let falla = sync.fallaEnvio {
                Label(falla.localizedDescription, systemImage: "exclamationmark.triangle.fill")
                    .foregroundStyle(Tema.rojo)
                Text(falla.queHacer)
            }
            if !sync.rechazados.isEmpty {
                Label(sync.rechazados.count == 1 ? "El servidor no aceptó 1 registro" : "El servidor no aceptó \(sync.rechazados.count) registros",
                      systemImage: "exclamationmark.triangle.fill")
                    .foregroundStyle(Tema.rojo)
            }
            Text("Siguen guardados en este teléfono. No borres la app.").foregroundStyle(Tema.secundario)
        }
        .font(.nota)
        .frame(maxWidth: .infinity, alignment: .leading)
        .transition(.opacity)
    }

    /// La mascota solo aparece cuando tiene algo que decir: sincroniza, no hay señal, salió bien, o aún no hay jornadas.
    private var estadoMascota: Mascota.Estado? {
        if sync.sincronizando || sync.preparandoProximas || preparando { return .buscando }
        if !sync.enLinea { return .sinSenal }
        if celebrando { return .contenta }
        return .reposo   // siempre acompaña: reposa y parpadea
    }

    /// Bajar una comunidad a mano. Si coordinación programó jornadas, queda plegado como respaldo.
    @ViewBuilder private var preparar: some View {
        Group {
            if sync.proximasJornadas.isEmpty {
                Tarjeta {
                    Text("Preparar jornada").font(.seccion)
                    Text("Baja al teléfono las pacientes de la comunidad antes de salir.")
                        .font(.nota).foregroundStyle(Tema.secundario)
                    if let e = sync.errorJornadas, sync.enLinea {
                        Label(e, systemImage: "exclamationmark.triangle.fill").font(.nota).foregroundStyle(Tema.rojo)
                    }
                    camposPreparar
                }
            } else {
                Tarjeta {
                    DisclosureGroup {
                        VStack(alignment: .leading, spacing: Tema.Espacio.m) { camposPreparar }
                            .padding(.top, Tema.Espacio.s)
                    } label: {
                        Text("Otra comunidad").font(.cuerpo).foregroundStyle(.primary)
                    }
                    .tint(Tema.secundario)
                    .frame(minHeight: Tema.toque)
                }
            }
        }
        .animation(Tema.resorte, value: preparadas)
    }

    @ViewBuilder private var camposPreparar: some View {
        SelectorEntidad(titulo: "Estado", entidad: $entidad)
        HStack(alignment: .bottom, spacing: Tema.Espacio.m) {
            CampoTexto(titulo: "Comunidad", texto: $borradorComunidad)
                .submitLabel(.done)
                // Aceptar con el campo vacío no quita la comunidad: eso se hace con el botón, que dice «Quitar».
                .onSubmit { if !borradorComunidad.limpio.isEmpty { confirmarComunidad() } }
                .onAppear { borradorComunidad = comunidad }
                // Elegir una jornada programada también la cambia.
                .onChange(of: comunidad) { _, nueva in borradorComunidad = nueva }
            Button {
                confirmarComunidad()
            } label: {
                Group {
                    // Sin señal no hay qué bajar, pero sí se puede decir en qué comunidad se trabaja.
                    if preparando { ProgressView() } else { Text(borradorComunidad.limpio.isEmpty ? "Quitar" : sync.enLinea ? "Bajar" : "Usar") }
                }
                .font(.seccion)
                .frame(minWidth: 64, minHeight: Tema.toque)
            }
            .buttonStyle(.glass)
            .tint(Tema.rosa)
            .disabled(preparando || borradorComunidad.limpio == comunidad.limpio && (borradorComunidad.limpio.isEmpty || !sync.enLinea))
        }
        if let aviso = Self.avisoComunidad(borrador: borradorComunidad, vigente: comunidad) {
            Label(aviso, systemImage: "exclamationmark.triangle.fill")
                .font(.nota).foregroundStyle(Tema.ambar)
                .fixedSize(horizontal: false, vertical: true)
        }
        if let preparadas {
            Label("\(preparadas) pacientes en el teléfono", systemImage: "checkmark.circle.fill")
                .font(.nota).foregroundStyle(Tema.verde)
                .transition(.opacity)
        }
    }

    private func tarjetaResultado(_ r: ResultadoSync) -> some View {
        Tarjeta {
            Text("Última sincronización").font(.seccion)
            HStack(alignment: .top, spacing: Tema.Espacio.m) {
                cifra(r.aplicados, "nuevos")
                cifra(r.repetidos, "ya estaban")
                cifra(r.posiblesDuplicados.count, "a revisar")
            }
            if r.porConfirmar > 0 {
                Label(Sincronizador.porConfirmar(r.porConfirmar), systemImage: "hourglass").font(.nota).foregroundStyle(Tema.ambar)
            }
            if r.conflictos > 0 {
                Label(r.conflictos == 1 ? "1 registro espera a coordinación: choca con lo que ya había."
                                        : "\(r.conflictos) registros esperan a coordinación: chocan con lo que ya había.",
                      systemImage: "arrow.triangle.branch")
                    .font(.nota).foregroundStyle(Tema.ambar)
            }
        }
        .transition(.opacity)
    }

    private func cifra(_ valor: Int, _ etiqueta: String) -> some View {
        VStack(alignment: .leading, spacing: Tema.Espacio.xs) {
            Text("\(valor)").font(.seccion).monospacedDigit().contentTransition(.numericText())
            Text(etiqueta).font(.nota).foregroundStyle(Tema.secundario)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    #if DEBUG
    private var simular: some View {
        @Bindable var sync = sync
        return Tarjeta {
            Toggle("Simular sin señal", isOn: $sync.simularSinSenal.animation(Tema.resorte))
                .font(.cuerpo)
                .tint(Tema.ambar)
                .frame(minHeight: Tema.toque)
        }
    }

    private var servidor: some View {
        Tarjeta {
            DisclosureGroup {
                VStack(alignment: .leading, spacing: Tema.Espacio.s) {
                    TextField("http://IP:8787/api", text: $apiURL)
                        .font(.cuerpo)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .keyboardType(.URL)
                        .padding(.horizontal, Tema.Espacio.m)
                        .frame(minHeight: Tema.toque)
                        .background(Tema.campo, in: .rect(cornerRadius: Tema.Radio.campo))
                    Button("Usar servidor") {
                        guard let u = URL(string: apiURL.trimmingCharacters(in: .whitespaces)), u.host() != nil else {
                            errorServidor = "Esa dirección no sirve."; return
                        }
                        do {
                            try sync.cambiarServidor(a: u)
                            UserDefaults.standard.set(u.absoluteString, forKey: "api_url")
                            Task { await sync.bajarOrganizacion() }
                        } catch { errorServidor = error.localizedDescription }
                    }
                    .frame(minHeight: Tema.toque)
                    .tint(Tema.rosa)
                    if let errorServidor { Text(errorServidor).font(.nota).foregroundStyle(Tema.rojo) }
                }
                .padding(.top, Tema.Espacio.s)
            } label: {
                Text("Servidor").font(.cuerpo).foregroundStyle(.primary)
            }
            .tint(Tema.secundario)
            .frame(minHeight: Tema.toque)
        }
    }
    #endif

    private func sincronizar() async {
        // Si falla, el motivo sale en `atorada` (o arriba, si hay que volver a entrar).
        guard (try? await sync.sincronizar()) != nil, !sync.colaAtorada else { return }
        exito += 1
        celebrar()
    }

    private func celebrar() {
        celebrando = true
        Task {
            try? await Task.sleep(for: .seconds(2.4))
            celebrando = false
        }
    }

    /// «Bajar», «Usar» o la tecla de aceptar: hasta aquí lo escrito pasa a ser la comunidad de trabajo.
    /// Vacío también se confirma: así se deja de trabajar en una comunidad.
    private func confirmarComunidad() {
        let escrita = borradorComunidad.limpio
        guard !preparando else { return }
        comunidad = escrita
        borradorComunidad = escrita
        if !escrita.isEmpty, sync.enLinea { Task { await prepararJornada() } }
    }

    /// Lo escrito todavía no es la comunidad de trabajo: las visitas siguen saliendo con la anterior, y se dice.
    nonisolated static func avisoComunidad(borrador: String, vigente: String) -> String? {
        let (escrita, actual) = (borrador.limpio, vigente.limpio)
        guard escrita != actual else { return nil }
        return actual.isEmpty ? "Sin confirmar: todavía no hay comunidad de trabajo." : "Sin confirmar: sigues en \(actual)."
    }

    private func prepararJornada() async {
        error = nil; preparando = true
        do {
            let n = try await sync.prepararJornada(comunidad: comunidad.limpio)
            preparadas = n
            exito += 1
            celebrar()
        } catch {
            self.error = error.localizedDescription
        }
        preparando = false
    }
}

/// Control de acceso explicado en una tarjeta. El rol sale de la cuenta con la que se entró;
/// aquí solo se ve cuál es el tuyo y qué puede cada quien.
struct QuienVeQue: View {
    @AppStorage("rol") private var rol: Rol = .enfermeria
    @AppStorage("nombre") private var nombre = ""

    var body: some View {
        Tarjeta(espacio: Tema.Espacio.xs) {
            Text("Quién ve qué").font(.seccion)
            Text("Entraste como \(nombre). Lo que registres va con tu nombre en la bitácora.")
                .font(.nota).foregroundStyle(Tema.secundario)
                .padding(.bottom, Tema.Espacio.s)
            ForEach(Rol.allCases) { r in
                HStack(alignment: .center, spacing: Tema.Espacio.m) {
                    Image(systemName: r.icono).foregroundStyle(Tema.rosa).frame(width: 24)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(r.nombre).font(.cuerpo.weight(.semibold))
                        Text(r.permisos).font(.nota).foregroundStyle(Tema.secundario)
                    }
                    Spacer(minLength: 0)
                    if rol == r { Text("Tú").font(.nota.weight(.bold)).foregroundStyle(Tema.rosa) }
                }
                .padding(.horizontal, Tema.Espacio.s).padding(.vertical, Tema.Espacio.s)
                .frame(minHeight: Tema.toque)
                .background(rol == r ? Tema.rosaSuave : .clear, in: .rect(cornerRadius: Tema.Radio.campo))
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(rol == r ? .isSelected : [])
            }
        }
    }
}

extension Rol {
    var permisos: String {
        switch self {
        case .enfermeria: "Captura y registra. No ve resultados."
        case .medico: "Ve resultados y agrega estudios."
        case .coordinadora: "Revisa duplicados, conflictos y bitácora."
        }
    }
}
