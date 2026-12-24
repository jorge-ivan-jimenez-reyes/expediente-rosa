import SwiftUI

/// Lo que falta mandar: qué no aceptó el servidor, por qué y qué se puede hacer. Sin resultados: la ve cualquier rol.
struct ColaView: View {
    @Environment(Sincronizador.self) private var sync
    @State private var corregir: EnCola?
    @State private var descartar: EnCola?
    @State private var registrar: Paciente?
    @State private var error: String?

    var body: some View {
        // `cambiosCola` hace que se vuelva a leer cuando algo se manda o se corrige.
        let cola = sync.cambiosCola >= 0 ? sync.repositorio.cola() : []
        let atorados = cola.filter { $0.motivo != nil && (!$0.reintentable || $0.noEsta) }
        let esperan = cola.filter { $0.motivo != nil && $0.reintentable && !$0.noEsta }
        let siguen = cola.filter { $0.motivo == nil }
        ScrollView {
            VStack(alignment: .leading, spacing: Tema.Espacio.l) {
                perdidos
                if cola.isEmpty, sync.perdidos.isEmpty {
                    ContentUnavailableView {
                        Label { Text("Todo está mandado") } icon: { Mascota(estado: .contenta, tamano: 64) }
                    } description: { Text("Aquí aparece lo que se captura sin señal.") }
                } else if !cola.isEmpty {
                    Text("Todo esto sigue guardado en el teléfono. No borres la app.").font(.nota).foregroundStyle(Tema.secundario)
                }
                if let falla = sync.fallaEnvio, !cola.isEmpty {
                    Tarjeta(espacio: Tema.Espacio.s) {
                        Label(falla.localizedDescription, systemImage: "exclamationmark.triangle.fill").foregroundStyle(Tema.rojo)
                        Text(falla.queHacer)
                    }
                    .font(.nota)
                }
                grupo("Hay que corregir", atorados)
                grupo("Se vuelven a mandar solos", esperan)
                grupo("Por mandar", siguen)
            }
            .padding(Tema.Espacio.l)
            .animation(Tema.resorte, value: cola.map(\.id))
        }
        .background(Tema.fondo)
        .navigationTitle("Por mandar")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if sync.sincronizando { ProgressView() } else {
                    Button("Sincronizar", systemImage: "arrow.triangle.2.circlepath") { Task { _ = try? await sync.sincronizar() } }
                        .disabled(!sync.enLinea || (cola.isEmpty && sync.perdidos.isEmpty))
                }
            }
        }
        .sheet(item: $corregir) { CorregirView(registro: $0) }
        .sheet(item: $registrar) { AltaView(deNuevo: $0) { _ in registrar = nil } }
        .alert("¿Descartar este registro?", isPresented: Binding { descartar != nil } set: { if !$0 { descartar = nil } }, presenting: descartar) { r in
            Button("Cancelar", role: .cancel) {}
            Button("Descartar", role: .destructive) {
                do {
                    try sync.descartar(r.id)
                    Task { _ = try? await sync.sincronizar() }   // vuelve a bajar cómo está en el servidor
                } catch { self.error = error.localizedDescription }
            }
        } message: { r in Text(pierde(r)) }
        .alert("No se pudo", isPresented: Binding { error != nil } set: { if !$0 { error = nil } }) {
            Button("Entendido") {}
        } message: { Text(error ?? "") }
    }

    /// Qué se borra, con nombre. El servidor no lo tiene: no hay de dónde recuperarlo.
    private func pierde(_ r: EnCola) -> String {
        let otros = sync.repositorio.dependenDe(r.id)
        var t = "\(r.que) de \(r.quien). Se borra de este teléfono y el servidor no lo tiene: no se puede recuperar."
        if !otros.isEmpty { t += "\nTambién se pierde: " + otros.map(\.que).joined(separator: ", ") + "." }
        return t
    }

    /// Lo que el servidor perdió y este teléfono ya no puede reponer.
    @ViewBuilder private var perdidos: some View {
        if !sync.perdidos.isEmpty {
            Tarjeta(espacio: Tema.Espacio.m) {
                Text("El servidor los pudo perder · \(sync.perdidos.count)").font(.seccion).accessibilityAddTraits(.isHeader)
                Text("Se recuperó de un respaldo. En este teléfono ya no está el resultado: hay que pedírselo a quien los capturó.")
                    .font(.nota).foregroundStyle(Tema.secundario)
                ForEach(sync.perdidos) { r in
                    let quien = sync.nombre(de: r) ?? "Paciente que no está en este teléfono"
                    let iguales = sync.delMismoDia(que: r)
                    Divider()
                    VStack(alignment: .leading, spacing: 2) {
                        Text(quien).font(.cuerpo.weight(.semibold))
                        Group {
                            Text(r.folio.map { "Folio \($0)" } ?? "Sin folio guardado")
                            Text("Estudio del \(Fechas.dia(r.fecha, .dateTime.day().month(.abbreviated).year()))")
                            if iguales > 1 { Text("De ese día se perdieron \(iguales) estudios suyos. Registra los \(iguales) antes de quitar estos avisos.") }
                            Text("Lo capturó \(r.capturo ?? "una cuenta que no se apuntó") y lo subió \(r.subio ?? "una cuenta que no se apuntó")")
                            Text(r.porRevisar ? "Pérdida sin confirmar: el servidor se restauró otra vez y falta volver a comprobarla. Se hace al sincronizar."
                                 : r.enConflicto ? "Había chocado con otro estudio. Coordinación tiene que ver si sigue en Conflictos; si no está, hay que registrarlo otra vez."
                                               : "El servidor ya no lo tiene. Hay que registrarlo otra vez.")
                        }
                        .font(.nota).foregroundStyle(Tema.secundario)
                    }
                    .accessibilityElement(children: .combine)
                    if !r.porRevisar {
                        Button("Ya quedó avisado") {
                            do { try sync.darPorVisto(r) } catch { self.error = error.localizedDescription }
                        }
                        .buttonStyle(.borderless).font(.cuerpo.weight(.semibold)).tint(Tema.rosa).frame(minHeight: Tema.toque)
                        .accessibilityHint("Quita de la lista el estudio de \(quien)")
                    }
                }
            }
        }
    }

    @ViewBuilder private func grupo(_ titulo: String, _ filas: [EnCola]) -> some View {
        if !filas.isEmpty {
            Tarjeta(espacio: 0) {
                Text("\(titulo) · \(filas.count)").font(.seccion).padding(.bottom, Tema.Espacio.s).accessibilityAddTraits(.isHeader)
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(filas) { r in
                        if r.id != filas.first?.id { Divider() }
                        FilaCola(registro: r)
                            .padding(.top, Tema.Espacio.m)
                            .padding(.bottom, r.motivo == nil ? Tema.Espacio.m : 0)
                        if r.motivo != nil { acciones(r) }
                    }
                }
            }
        }
    }

    private func acciones(_ r: EnCola) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: Tema.Espacio.l) { botones(r) }
            VStack(alignment: .leading, spacing: 0) { botones(r) }
        }
        .buttonStyle(.borderless)
        .font(.cuerpo.weight(.semibold))
        .tint(Tema.rosa)
        .padding(.bottom, Tema.Espacio.s)
    }

    @ViewBuilder private func botones(_ r: EnCola) -> some View {
        if r.noEsta {
            Button("Volver a registrarla") { registrar = r.pacienteId.flatMap { try? sync.uniones.ficha($0) } }.frame(minHeight: Tema.toque)
                .accessibilityHint("Abre el alta con los datos de \(r.quien)")
        }
        if puedeCorregir(r) {
            Button(r.tipo == "consentimiento" ? "Volver a firmar" : "Corregir") { corregir = r }.frame(minHeight: Tema.toque)
                .accessibilityHint("\(r.que) de \(r.quien)")
        }
        if !r.reintentable {
            Button("Reintentar") { Task { await sync.reintentar(r.id) } }.frame(minHeight: Tema.toque)
                .disabled(!sync.enLinea || sync.sincronizando)
                .accessibilityHint("\(r.que) de \(r.quien)")
        }
        if r.sePuedeDescartar {
            // Mientras se manda, el servidor podría estar aceptándolo.
            Button("Descartar", role: .destructive) { descartar = r }.frame(minHeight: Tema.toque).tint(Tema.rojo)
                .disabled(sync.sincronizando)
                .accessibilityHint("\(r.que) de \(r.quien)")
        }
    }

    @AppStorage("rol") private var rol: Rol = .enfermeria
    /// Un estudio lleva resultado: solo lo abre quien puede verlo.
    private func puedeCorregir(_ r: EnCola) -> Bool {
        r.sePuedeCorregir && !sync.sincronizando && (r.tipo != "estudio" || rol == .medico)
    }
}

/// Un registro de la cola: de quién, qué es y por qué no se ha mandado.
struct FilaCola: View {
    var registro: EnCola
    var conNombre = true

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            if conNombre { Text(registro.quien).font(.cuerpo.weight(.semibold)) }
            Text("\(registro.que) · \(registro.creado.formatted(.dateTime.day().month(.abbreviated).hour().minute()))")
                .font(conNombre ? .nota : .cuerpo).foregroundStyle(conNombre ? Tema.secundario : .primary)
            if let porQue = registro.porQue {
                Label(porQue, systemImage: registro.reintentable ? "clock.fill" : "exclamationmark.triangle.fill")
                    .font(.nota).foregroundStyle(registro.reintentable ? Tema.ambar : Tema.rojo)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/// Abre el registro que no se aceptó en la misma pantalla con la que se capturó.
struct CorregirView: View {
    var registro: EnCola
    @Environment(Sincronizador.self) private var sync

    var body: some View {
        if let p = registro.pacienteId.flatMap({ try? sync.uniones.ficha($0) }) {
            switch registro.tipo {
            case "estudio":
                if let e = sync.repositorio.estudio(enCola: registro.id) { AgregarEstudioView(paciente: p, corrige: (registro.id, e)) } else { noEsta }
            case "visita":
                if let v = sync.repositorio.visita(enCola: registro.id) { CorregirVisitaView(llave: registro.id, visita: v) } else { noEsta }
            case "consentimiento": VolverAFirmarView(llave: registro.id, paciente: p)
            default: EditarDatosView(paciente: p)
            }
        } else {
            noEsta
        }
    }

    private var noEsta: some View {
        ContentUnavailableView("No está en este teléfono", systemImage: "questionmark.folder",
                               description: Text("El registro se puede reintentar o descartar."))
    }
}

struct CorregirVisitaView: View {
    var llave: String
    var visita: Visita
    @Environment(Sincronizador.self) private var sync
    @Environment(\.dismiss) private var cerrar
    @State private var comunidad = ""
    @State private var motivo = ""
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    LabeledContent("Fecha", value: Fechas.dia(visita.fecha, .dateTime.day().month(.wide).year()))
                    TextField("Comunidad", text: $comunidad)
                    TextField("Motivo", text: $motivo, axis: .vertical)
                }
                if let error { Label(error, systemImage: "exclamationmark.triangle.fill").foregroundStyle(Tema.rojo) }
            }
            .navigationTitle("Corregir visita")
            .navigationBarTitleDisplayMode(.inline)
            .tint(Tema.rosa)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancelar") { cerrar() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Guardar") {
                        do { try sync.repositorio.corregirVisita(llave, comunidad: comunidad, motivo: motivo); cerrar() }
                        catch { self.error = error.localizedDescription }
                    }
                }
            }
        }
        .onAppear { comunidad = visita.comunidad; motivo = visita.motivo ?? "" }
    }
}

/// El servidor no aceptó la firma: la paciente firma otra vez, con el texto vigente a la vista.
struct VolverAFirmarView: View {
    var llave: String
    var paciente: Paciente
    @Environment(Sincronizador.self) private var sync
    @Environment(\.dismiss) private var cerrar
    @State private var texto: TextoConsentimiento?
    @State private var firma: FirmaCapturada?
    @State private var error: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Tema.Espacio.l) {
                    Text(paciente.nombreCompleto).font(.titulo)
                    Tarjeta {
                        ConsentimientoYFirma(texto: texto, firma: $firma) {
                            await sync.bajarOrganizacion()
                            texto = sync.organizacion.consentimiento
                        }
                    }
                    if let error { Label(error, systemImage: "exclamationmark.triangle.fill").font(.nota).foregroundStyle(Tema.rojo) }
                }
                .padding(Tema.Espacio.l)
            }
            .background(Tema.fondo)
            .navigationTitle("Volver a firmar")
            .navigationBarTitleDisplayMode(.inline)
            .tint(Tema.rosa)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancelar") { cerrar() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Guardar") {
                        guard let firma, let texto else { return }
                        do { try sync.repositorio.volverAFirmar(llave, firma: firma, texto: texto); cerrar() }
                        catch { self.error = error.localizedDescription }
                    }
                    .disabled(firma == nil || texto == nil)
                }
            }
        }
        .onAppear { texto = sync.organizacion.consentimiento }
    }
}
