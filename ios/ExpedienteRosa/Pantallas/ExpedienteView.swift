import SwiftUI
import SwiftData
import PhotosUI

/// Segunda visita: quién es, qué se le ha hecho y qué salió.
/// Enfermería no ve resultados; el médico sí, con un resumen de lo guardado.
struct ExpedienteView: View {
    let paciente: Paciente
    @Query private var estudios: [Estudio]
    @Query private var visitas: [Visita]
    @Environment(Sincronizador.self) private var sync
    @AppStorage("rol") private var rol: Rol = .enfermeria
    @State private var agregar = false
    @State private var editar = false
    @State private var registrar = false
    @State private var visitaGuardada = 0
    @State private var error: String?

    init(paciente: Paciente) {
        self.paciente = paciente
        let id = paciente.id
        _estudios = Query(filter: #Predicate<Estudio> { $0.pacienteId == id }, sort: \Estudio.fecha, order: .reverse)
        _visitas = Query(filter: #Predicate<Visita> { $0.pacienteId == id }, sort: \Visita.fecha, order: .reverse)
    }

    private var vinoHoy: Bool { visitas.contains { !$0.porRevisar && Calendar.current.isDateInToday($0.fecha) } }

    /// Estudios agrupados por visita (fecha + comunidad). Los estudios viejos sin visita se agrupan por día.
    private var grupos: [GrupoVisita] {
        let ids = Set(visitas.map(\.id))
        var porVisita: [String: [Estudio]] = [:]
        var sueltos: [Date: [Estudio]] = [:]
        for e in estudios {
            if let v = e.visitaId, ids.contains(v) { porVisita[v, default: []].append(e) }
            else { sueltos[Calendar.current.startOfDay(for: e.fecha), default: []].append(e) }
        }
        var out = visitas.map { GrupoVisita(id: $0.id, fecha: $0.fecha, comunidad: $0.comunidad, estudios: porVisita[$0.id] ?? []) }
        out += sueltos.map { GrupoVisita(id: "dia-\($0.key.timeIntervalSince1970)", fecha: $0.key, comunidad: nil, estudios: $0.value) }
        return out.sorted { $0.fecha > $1.fecha }
    }

    private var veResultados: Bool { rol != .enfermeria }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Tema.Espacio.l) {
                encabezado
                if let campos = paciente.sinAceptar { sinAceptar(campos) }
                if paciente.fusionadaEn != nil { unida }
                if paciente.noEsta { perdida }
                porMandar
                if veResultados && !estudios.isEmpty {
                    Tarjeta(espacio: Tema.Espacio.s) {
                        Text("Resumen").font(.seccion)
                        ForEach(ResumenHistorial.renglones(estudios), id: \.self) { Text($0).font(.nota) }
                    }
                }
                if paciente.fusionadaEn == nil || !grupos.isEmpty { historial }
            }
            .padding(Tema.Espacio.l)
            .animation(Tema.resorte, value: estudios.map(\.id))
        }
        .background(Tema.fondo)
        .navigationTitle("Expediente")
        .navigationBarTitleDisplayMode(.inline)
        .safeAreaInset(edge: .bottom) {
            Group {
                if paciente.fusionadaEn != nil {
                    EmptyView()   // lo nuevo se captura en la ficha que quedó
                } else if paciente.noEsta {
                    BotonPrincipal(titulo: "Volver a registrarla", icono: "signature") { registrar = true }
                } else if rol == .medico {
                    BotonPrincipal(titulo: "Agregar estudio", icono: "plus") { agregar = true }
                } else if rol == .enfermeria && !vinoHoy {
                    BotonPrincipal(titulo: "Registrar visita", icono: "calendar.badge.plus") { registrarVisita() }
                }
            }
            .padding(.horizontal, Tema.Espacio.l).padding(.bottom, Tema.Espacio.s)
        }
        .toolbar {
            if rol == .enfermeria, paciente.fusionadaEn == nil, !paciente.noEsta {
                ToolbarItem(placement: .topBarTrailing) { Button("Editar datos") { editar = true } }
            }
        }
        .sheet(isPresented: $agregar) { AgregarEstudioView(paciente: paciente) }
        .sheet(isPresented: $editar) { EditarDatosView(paciente: paciente) }
        .sheet(isPresented: $registrar) { AltaView(deNuevo: paciente) { _ in registrar = false } }
        .sensoryFeedback(.success, trigger: visitaGuardada)
        .noSeGuardo($error)
        #if DEBUG
        .onAppear {
            if ModoCaptura.pantalla == "editar" { editar = true }
            if ModoCaptura.pantalla == "estudio" { agregar = true }
        }
        #endif
    }

    private func registrarVisita() {
        do {
            try sync.repositorio.registrarVisita(paciente, motivo: "jornada de tamizaje")
            withAnimation(Tema.resorteLogro) { visitaGuardada += 1 }
        } catch {
            self.error = error.localizedDescription
        }
    }

    private var encabezado: some View {
        VStack(alignment: .leading, spacing: Tema.Espacio.xs) {
            Text(paciente.nombreCompleto).font(.titulo)
            Text(paciente.subtitulo).font(.cuerpo).foregroundStyle(Tema.secundario)
            if let extra = otrosDatos {
                Text(extra).font(.nota).foregroundStyle(Tema.secundario)
            }
            HStack(spacing: Tema.Espacio.s) {
                Text(paciente.folio).monospaced()
                Text("·")
                Text(paciente.textoFirma)
            }
            .font(.nota).foregroundStyle(Tema.secundario)
            .padding(.top, Tema.Espacio.xs)
        }
        .padding(.top, Tema.Espacio.s)
    }

    private var otrosDatos: String? {
        let partes = [paciente.idExterno.map { "\(sync.organizacion.etiquetas.idExterno): \($0)" }, paciente.entidadNacimiento.map { "Nació en \($0)" }].compactMap { $0 }
        return partes.isEmpty ? nil : partes.joined(separator: " · ")
    }

    /// Lo que se ve no es lo que tiene el servidor, y aquí no quedó qué decía antes.
    private func sinAceptar(_ campos: String) -> some View {
        let nombres = campos.split(separator: ",").map { CampoPaciente.nombre(String($0)) }.joined(separator: ", ")
        return Tarjeta(espacio: Tema.Espacio.s) {
            Label("Por confirmar: \(nombres)", systemImage: "exclamationmark.triangle.fill").font(.seccion).foregroundStyle(Tema.ambar)
            Text("El servidor no aceptó este cambio y el teléfono no guardó lo que decía antes. Pregúntale a la paciente. Con señal, la ficha vuelve a mostrar lo que tiene el servidor.")
                .font(.nota).foregroundStyle(Tema.secundario)
        }
    }

    /// Lo capturado sigue aquí, pero no tiene a dónde llegar hasta que haya otra alta con su firma.
    private var perdida: some View {
        Tarjeta(espacio: Tema.Espacio.s) {
            Label("El servidor ya no tiene a \(paciente.nombreCompleto)", systemImage: "exclamationmark.triangle.fill").font(.seccion).foregroundStyle(Tema.rojo)
            Text("Volvió a un respaldo de antes de su alta. Para capturarle algo, y para que llegue lo que falta mandar, vuelve a registrarla: confirma con ella sus datos y pídele su firma. Conserva su folio.")
                .font(.nota).foregroundStyle(Tema.secundario)
        }
    }

    /// Coordinación la unió a otra mientras esta pantalla estaba abierta (o se llegó por un enlace viejo).
    @ViewBuilder private var unida: some View {
        let viva = sync.repositorio.viva(de: paciente)
        Tarjeta {
            Label("Esta ficha se unió a la de \(viva.nombreCompleto)", systemImage: "person.2").font(.seccion)
            Text("Sus visitas y estudios están allá. Coordinación decidió que son la misma persona.")
                .font(.nota).foregroundStyle(Tema.secundario)
            if viva.id != paciente.id {
                NavigationLink { ExpedienteView(paciente: viva) } label: {
                    Text("Abrir la ficha que quedó").font(.seccion).frame(maxWidth: .infinity, minHeight: Tema.toque)
                }
                .buttonStyle(.glass).tint(Tema.rosa)
            }
        }
    }

    /// Lo suyo que sigue en la cola, también lo capturado en fichas que se unieron a esta.
    @ViewBuilder private var porMandar: some View {
        let cola = sync.cambiosCola >= 0 ? sync.repositorio.cola(de: paciente) : []
        if !cola.isEmpty {
            Tarjeta {
                Text("Por mandar · \(cola.count)").font(.seccion)
                ForEach(cola) { FilaCola(registro: $0, conNombre: false) }
                if cola.contains(where: { $0.motivo != nil }) {
                    NavigationLink { ColaView() } label: { Text("Ver qué hacer").font(.cuerpo.weight(.semibold)).frame(minHeight: Tema.toque) }
                        .tint(Tema.rosa)
                }
            }
        }
    }

    @ViewBuilder private var historial: some View {
        Tarjeta(espacio: Tema.Espacio.l) {
            HStack(alignment: .firstTextBaseline) {
                Text("Visitas").font(.seccion)
                Spacer()
                if !veResultados && !estudios.isEmpty {
                    Label("Resultados: solo médico", systemImage: "lock.fill")
                        .font(.nota).foregroundStyle(Tema.secundario)
                }
            }
            if grupos.isEmpty {
                Text("Primera visita").font(.cuerpo).foregroundStyle(Tema.secundario)
            } else {
                VStack(alignment: .leading, spacing: Tema.Espacio.l) {
                    ForEach(Array(grupos.enumerated()), id: \.element.id) { i, g in
                        if i > 0 { Divider() }
                        BloqueVisita(grupo: g, veResultados: veResultados)
                            .transition(.opacity)
                    }
                }
            }
        }
    }
}

struct GrupoVisita: Identifiable {
    var id: String
    var fecha: Date
    var comunidad: String?
    var estudios: [Estudio]
}

/// Una visita: fecha y comunidad arriba, sus estudios abajo.
struct BloqueVisita: View {
    let grupo: GrupoVisita
    var veResultados: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: Tema.Espacio.m) {
            HStack(alignment: .firstTextBaseline, spacing: Tema.Espacio.s) {
                Text(Fechas.dia(grupo.fecha, .dateTime.day().month(.wide).year()))
                    .font(.cuerpo.weight(.semibold))
                if Calendar.current.isDateInToday(grupo.fecha) { Chip(texto: "Hoy") }
                Spacer()
                if let c = grupo.comunidad { Text(c).font(.nota).foregroundStyle(Tema.secundario) }
            }
            .accessibilityElement(children: .combine)
            if grupo.estudios.isEmpty {
                Text("Sin estudios todavía").font(.nota).foregroundStyle(Tema.secundario)
            } else {
                VStack(spacing: 0) {
                    ForEach(Array(grupo.estudios.enumerated()), id: \.element.id) { i, e in
                        FilaEstudio(estudio: e, veResultado: veResultados, ultima: i == grupo.estudios.count - 1)
                    }
                }
            }
        }
    }
}

/// Un estudio en la línea de tiempo.
struct FilaEstudio: View {
    let estudio: Estudio
    var veResultado: Bool
    var ultima: Bool

    private var colorPunto: Color { veResultado ? Tema.color(estudio.resultado) : Tema.secundario }
    /// Clasificación y conducta: solo las ve el médico.
    private var detalleClinico: String? {
        let partes = [estudio.clasificacion, estudio.conducta?.nombre].compactMap { $0 }
        return partes.isEmpty ? nil : partes.joined(separator: " · ")
    }

    var body: some View {
        HStack(alignment: .top, spacing: Tema.Espacio.m) {
            VStack(spacing: 0) {
                Image(systemName: estudio.icono)
                    .font(.nota.weight(.semibold))
                    .foregroundStyle(colorPunto)
                    .frame(width: 32, height: 32)
                    .background(colorPunto.opacity(0.14), in: .circle)
                if !ultima {
                    Rectangle().fill(Tema.linea).frame(width: 1).frame(maxHeight: .infinity)
                }
            }
            VStack(alignment: .leading, spacing: Tema.Espacio.xs) {
                HStack(alignment: .firstTextBaseline) {
                    Text(estudio.tipoNombre).font(.seccion)
                    Spacer()
                }
                // La etapa la ven todos (no es dato clínico); el resultado, solo quien tiene permiso.
                if veResultado || estudio.etapa != nil {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: Tema.Espacio.s) { chips }
                        VStack(alignment: .leading, spacing: Tema.Espacio.xs) { chips }
                    }
                }
                if veResultado {
                    if let detalle = detalleClinico {
                        Text(detalle).font(.nota.weight(.semibold))
                    }
                    if let nota = estudio.nota { Text(nota).font(.nota).foregroundStyle(Tema.secundario) }
                }
            }
            .padding(.top, Tema.Espacio.xs)
            .padding(.bottom, ultima ? 0 : Tema.Espacio.l)
        }
        .accessibilityElement(children: .combine)
    }
}

extension FilaEstudio {
    @ViewBuilder fileprivate var chips: some View {
        if veResultado {
            Chip(texto: estudio.resultadoSinBajar ? "Resultado sin bajar" : estudio.resultado.nombre, icono: Tema.icono(estudio.resultado),
                 color: Tema.color(estudio.resultado))
        }
        if let etapa = estudio.etapa, let texto = estudio.etapaTexto {
            Chip(texto: texto, icono: Tema.icono(etapa), color: Tema.color(etapa))
                .accessibilityLabel("Etapa: \(texto)")
        }
    }
}

/// El médico agrega el estudio de hoy, escrito o dictado.
struct AgregarEstudioView: View {
    let paciente: Paciente
    /// Uno que el servidor no aceptó: se cambia ese, no se agrega otro.
    var corrige: (llave: String, estudio: Estudio)?
    @Environment(Sincronizador.self) private var sync
    @Environment(\.dismiss) private var cerrar
    @State private var captura = CapturaEstudio()
    @State private var dictado = ""
    @State private var guardado = false
    @State private var foto: PhotosPickerItem?
    @State private var tareaLectura: Task<Void, Never>?
    @State private var leido: String?
    @State private var camara = false
    @State private var avisoCamara: String?
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack {
                        if CamaraHoja.disponible {
                            Button("Escanear hoja", systemImage: "camera") { avisoCamara = nil; camara = true }
                                .buttonStyle(.borderless)
                            Spacer()
                        }
                        PhotosPicker(selection: $foto, matching: .images) {
                            Label(CamaraHoja.disponible ? "Elegir foto" : "Leer hoja", systemImage: "doc.viewfinder")
                        }
                        .buttonStyle(.borderless)
                        Spacer()
                        #if DEBUG
                        Menu("Ejemplo") {
                            Button("Hoja de hoy: Eulalia") { leerEjemplo("eulalia-hoy-p2") }
                            Button("Hoja de 2025: Eulalia") { leerEjemplo("eulalia-p2") }
                            Button("Revisión mamaria: Rosa María") { leerEjemplo("formato-mamaria-2") }
                            Button("Citología: Rosa María") { leerEjemplo("formato-citologia") }
                        }
                        #endif
                        if captura.leyendo { ProgressView().padding(.leading, 8) }
                    }
                    if let avisoCamara {
                        Label(avisoCamara, systemImage: "exclamationmark.triangle.fill").font(.footnote).foregroundStyle(Tema.ambar)
                    }
                    if let leido {
                        Label(leido, systemImage: "checkmark.circle.fill")
                            .font(.footnote).foregroundStyle(Tema.verde)
                            .transition(.opacity.combined(with: .move(edge: .top)))
                    }
                    avisoRevisar(captura.porRevisar(de: .foto))
                } header: {
                    Text("Desde la hoja").foregroundStyle(Tema.secundario)
                } footer: {
                    Text("Foto de la hoja de diagnóstico. Se lee en el teléfono; revisa antes de guardar.").foregroundStyle(Tema.secundario)
                }
                Section {
                        TextField("mastografía normal, regresa en un año", text: $dictado, axis: .vertical)
                        Button {
                            llenarConDictado()
                        } label: {
                            Label("Llenar", systemImage: "text.badge.checkmark")
                        }
                        .disabled(dictado.limpio.isEmpty)
                        avisoRevisar(captura.porRevisar(de: .dictado))
                    } header: {
                        Text("Dictar").foregroundStyle(Tema.secundario)
                    } footer: {
                        Text("Usa el micrófono del teclado. Lo dictado queda completo en la nota.").foregroundStyle(Tema.secundario)
                    }
                Section {
                    Picker("Tipo", selection: Binding { captura.tipo } set: { captura.elegir(tipo: $0) }) {
                        ForEach(tipos, id: \.self) { Text($0.nombre).tag($0) }
                    }
                    Picker("Resultado", selection: Binding { captura.resultado } set: { captura.elegir(resultado: $0) }) {
                        ForEach(Resultado.allCases, id: \.self) { Text($0.nombre).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    if !Clasificacion.opciones(captura.tipo).isEmpty {
                        // Propone al elegirla, no al abrir un estudio que ya traía otra conducta.
                        Picker("Clasificación", selection: Binding { captura.clasificacion } set: { c in withAnimation(Tema.resorte) { captura.elegir(clasificacion: c) } }) {
                            Text("Sin clasificar").tag("")
                            ForEach(Clasificacion.opciones(captura.tipo), id: \.self) { Text(Clasificacion.corta($0)).tag($0) }
                        }
                    }
                    Picker("Conducta", selection: Binding { captura.conducta } set: { captura.elegir(conducta: $0) }) {
                        Text("Sin definir").tag(Conducta?.none)
                        ForEach(Conducta.allCases, id: \.self) { Text($0.nombre).tag(Conducta?.some($0)) }
                    }
                    TextField("Nota", text: $captura.nota, axis: .vertical)
                    avisoRevisar(captura.porRevisar)
                } header: {
                    Text("Estudio").foregroundStyle(Tema.secundario)
                }
            }
            .onChange(of: foto) { _, f in
                guard let f else { return }
                leer { (try? await f.loadTransferable(type: Data.self)).flatMap(UIImage.init(data:)) }
            }
            .camaraHoja(abierta: $camara) { avisoCamara = $0 } alLeer: { img in leer { img } }
            .noSeGuardo($error)
            .navigationTitle(corrige == nil ? "Estudio de hoy" : "Corregir estudio")
            .navigationBarTitleDisplayMode(.inline)
            .tint(Tema.rosa)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancelar") { cerrar() } }
                ToolbarItem(placement: .confirmationAction) { Button("Guardar", action: guardar).disabled(captura.leyendo) }
            }
            .sensoryFeedback(.success, trigger: guardado)
        }
        .presentationDetents([.large])
        .onAppear(perform: llenar)
        #if DEBUG
        .onAppear {
            if ModoCaptura.pantalla == "estudio" { captura.elegir(clasificacion: "BI-RADS 4") }
        }
        #endif
    }

    /// Los que captura la organización. Si se leyó otro de la hoja se deja: cambiarlo solo sería inventar.
    private var tipos: [TipoEstudio] {
        let suyos = sync.organizacion.tipos.isEmpty ? TipoEstudio.allCases : sync.organizacion.tipos
        return suyos.contains(captura.tipo) ? suyos : suyos + [captura.tipo]
    }

    private func llenar() {
        if let e = corrige?.estudio {
            captura = CapturaEstudio(e)
        } else if let primero = sync.organizacion.tipos.first, !sync.organizacion.tipos.contains(captura.tipo) {
            captura = CapturaEstudio(tipo: primero)
        }
    }

    private func llenarConDictado() {
        withAnimation(Tema.resorte) { captura.aplicar(LecturaEstudio.desdeDictado(dictado), de: .dictado) }
    }

    @ViewBuilder private func avisoRevisar(_ que: [String]) -> some View {
        if !que.isEmpty {
            Label("Revisa: " + que.joined(separator: ", "), systemImage: "exclamationmark.triangle.fill")
                .font(.footnote).foregroundStyle(Tema.ambar)
        }
    }

    #if DEBUG
    private func leerEjemplo(_ nombre: String) {
        guard let url = Bundle.main.url(forResource: nombre, withExtension: "jpg"),
              let img = UIImage(contentsOfFile: url.path) else { return }
        leer { img }
    }
    #endif

    /// Una foto nueva cancela la lectura anterior y quita lo que había propuesto. Mientras se lee no se puede guardar.
    private func leer(_ imagen: @escaping () async -> UIImage?) {
        tareaLectura?.cancel()
        leido = nil
        let id = captura.empezarLectura()
        tareaLectura = Task {
            var r: EstudioLeido?
            if let img = await imagen(), !Task.isCancelled { r = try? await LecturaEstudio.leer(img) }
            withAnimation(Tema.resorte) {
                guard captura.terminarLectura(id, r), let r else { return }
                leido = [r.tipo?.nombre, r.clasificacion, r.referida ? "referida" : nil].compactMap { $0 }.joined(separator: " · ").nilSiVacio
            }
        }
    }

    private func guardar() {
        guard !captura.leyendo else { return }
        let e = captura.estudio
        do {
            if let corrige {
                try sync.repositorio.corregirEstudio(corrige.llave, e)
            } else {
                try sync.repositorio.agregarEstudio(e, a: paciente)
            }
            guardado = true
            cerrar()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

private extension View {
    func noSeGuardo(_ error: Binding<String?>) -> some View {
        alert("No se guardó", isPresented: Binding { error.wrappedValue != nil } set: { if !$0 { error.wrappedValue = nil } }) {
            Button("Entendido") {}
        } message: {
            Text(error.wrappedValue ?? "")
        }
    }
}

/// Clasificaciones de la lista corta: BI-RADS para mama, Bethesda para papanicolaou.
/// El texto es el que la API reconoce para el seguimiento («BI-RADS 4», «Bethesda: LSIL»).
enum Clasificacion {
    static func opciones(_ t: TipoEstudio) -> [String] {
        switch t {
        case .mastografia, .ultrasonido: (0...5).map { "BI-RADS \($0)" }
        case .papanicolaou: ["NILM", "ASC-US", "ASC-H", "LSIL", "HSIL", "AGC"].map { "Bethesda: \($0)" }
        case .exploracion: []
        }
    }

    static func corta(_ c: String) -> String {
        c == "Bethesda: NILM" ? "NILM (negativo)" : c.replacingOccurrences(of: "Bethesda: ", with: "")
    }

    static func sugerencia(_ c: String) -> (conducta: Conducta, resultado: Resultado?)? {
        switch c {
        case "BI-RADS 0": (.imagenComplementaria, .pendiente)
        case "BI-RADS 1", "BI-RADS 2": (.rutina1Anio, .normal)
        case "BI-RADS 3": (.evaluacion6Meses, nil)
        case "BI-RADS 4", "BI-RADS 5": (.referencia, .anormal)
        case "Bethesda: NILM": (.rutina1Anio, .normal)
        case _ where c.hasPrefix("Bethesda: "): (.referencia, .anormal)
        default: nil
        }
    }
}
