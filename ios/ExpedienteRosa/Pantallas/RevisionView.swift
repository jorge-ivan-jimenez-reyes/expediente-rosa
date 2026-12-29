import SwiftUI

/// La coordinadora revisa lo que el servidor no decide solo: posibles duplicados
/// (dos teléfonos registraron a la misma señora), correcciones en conflicto y anormales sin atender.
struct RevisionView: View {
    enum Seccion: String, CaseIterable, Identifiable {
        case duplicados = "Duplicados", conflictos = "Conflictos", seguimiento = "Seguimiento"
        var id: String { rawValue }
    }

    @Environment(Sincronizador.self) private var sync
    @AppStorage("rol") private var rol: Rol = .enfermeria
    @State var seccion: Seccion = .duplicados
    @State private var pares: [ParDuplicado] = []
    /// Cuántos hay en total y desde dónde sigue la lista. `siguiente` nil: ya están todos.
    @State private var total = 0
    @State private var siguiente: String?
    @State private var masPares = false
    @State private var conflictos: [ConflictoDTO] = []
    @State private var seguimiento: [SeguimientoDTO] = []
    @State private var cargando = false
    @State private var error: String?
    @State private var resueltos = 0
    @State private var ruta: [String] = []

    var body: some View {
        NavigationStack(path: $ruta) {
            ScrollView {
                VStack(spacing: Tema.Espacio.l) {
                    Picker("Sección", selection: $seccion) {
                        ForEach(Seccion.allCases) { Text($0.rawValue).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    if vacio && !cargando { sinNada }
                    if let error, !vacio {
                        Label(error, systemImage: "exclamationmark.triangle.fill")
                            .font(.nota).foregroundStyle(Tema.rojo)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    switch seccion {
                    case .duplicados:
                        if total > 0 {
                            Text(total == 1 ? "1 par por revisar" : "\(total) pares por revisar")
                                .font(.nota).foregroundStyle(Tema.secundario).frame(maxWidth: .infinity, alignment: .leading)
                        }
                        ForEach(porDecidir) { par in
                            TarjetaPar(par: par) { unir in Task { await resolver(par, unir: unir) } }
                                .transition(.asymmetric(insertion: .opacity, removal: .move(edge: .leading).combined(with: .opacity)))
                        }
                        if siguiente != nil { verMas }
                    case .conflictos:
                        ForEach(conflictos) { c in
                            TarjetaConflicto(conflicto: c) { aceptar in Task { await resolver(c, aceptar: aceptar) } }
                                .transition(.asymmetric(insertion: .opacity, removal: .move(edge: .leading).combined(with: .opacity)))
                        }
                    case .seguimiento:
                        if !seguimiento.isEmpty { ListaSeguimiento(filas: seguimiento) }
                    }
                }
                .padding(Tema.Espacio.l)
                .animation(Tema.resorte, value: pares.map(\.id))
                .animation(Tema.resorte, value: conflictos.map(\.id))
            }
            .background(Tema.fondo)
            .navigationTitle("Revisión")
            .navigationDestination(for: String.self) { _ in BitacoraView() }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { MenuCuenta() }
                ToolbarItem(placement: .topBarTrailing) {
                    NavigationLink(value: "bitacora") { Label("Bitácora", systemImage: "list.bullet.rectangle") }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    if cargando { ProgressView() } else {
                        Button { Task { await cargar() } } label: { Label("Actualizar", systemImage: "arrow.clockwise") }
                    }
                }
            }
            .refreshable { await cargar() }
            .task(id: seccion) { await cargar() }
            .sensoryFeedback(.success, trigger: resueltos)
            #if DEBUG
            .onAppear {
                seccion = ModoCaptura.seccionRevision
                if ModoCaptura.pantalla == "bitacora" { ruta = ["bitacora"] }
            }
            #endif
        }
    }

    /// Un par que ya se decidió en otro aparato deja de proponerse en cuanto baja la decisión.
    private var porDecidir: [ParDuplicado] { pares.filter { p in !sync.paresDecididos.contains(Set([p.a?.id, p.b?.id].compactMap { $0 })) } }

    private var verMas: some View {
        Button { Task { await cargarMas() } } label: {
            Group { if masPares { ProgressView() } else { Text("Ver más") } }
                .font(.seccion).frame(maxWidth: .infinity, minHeight: Tema.toque)
        }
        .buttonStyle(.glass).tint(Tema.rosa)
        .disabled(masPares)
    }

    private var vacio: Bool {
        switch seccion {
        case .duplicados: porDecidir.isEmpty && siguiente == nil
        case .conflictos: conflictos.isEmpty
        case .seguimiento: seguimiento.isEmpty
        }
    }

    private var sinNada: some View {
        let texto: String = switch seccion {
        case .duplicados: "Aquí aparecen las pacientes que dos teléfonos registraron por separado."
        case .conflictos: "Aquí aparece lo que chocó con un registro o un cambio de otro teléfono."
        case .seguimiento: rol == .enfermeria ? "Ninguna paciente espera que le avisen." : "Ningún estudio anormal espera atención."
        }
        return ContentUnavailableView {
            // La mascota no va en Seguimiento: ahí se habla de estudios anormales.
            if seccion == .seguimiento && error == nil {
                Label("Nada por revisar", systemImage: "checkmark.circle")
            } else {
                Label {
                    Text(error == nil ? "Nada por revisar" : "Sin conexión")
                } icon: {
                    Mascota(estado: error == nil ? .reposo : .sinSenal, tamano: 64)
                }
            }
        } description: {
            Text(error ?? texto)
        }
        .padding(.top, 40)
    }

    private func cargar() async {
        #if DEBUG
        if ModoCaptura.pantalla == "revision-vacia" { return }
        if ModoCaptura.pantalla != nil {
            pares = ModoCaptura.paresDemo; conflictos = ModoCaptura.conflictosDemo; seguimiento = ModoCaptura.seguimientoDemo
            return
        }
        #endif
        cargando = true; error = nil
        do {
            switch seccion {
            case .duplicados:
                let p = try await sync.api.duplicados()
                pares = p.pares; total = p.total; siguiente = p.siguiente
            case .conflictos: conflictos = try await sync.api.conflictos()
            case .seguimiento: seguimiento = try await sync.api.seguimiento()
            }
        } catch {
            self.error = error.localizedDescription
        }
        cargando = false
    }

    /// La cola cambia mientras se revisa: un par que ya está en pantalla no se repite.
    private func cargarMas() async {
        guard let desde = siguiente, !masPares else { return }
        masPares = true; error = nil
        do {
            let p = try await sync.api.duplicados(cursor: desde)
            let ya = Set(pares.map(\.id))
            pares += p.pares.filter { !ya.contains($0.id) }
            total = p.total
            siguiente = p.siguiente == desde ? nil : p.siguiente
        } catch {
            self.error = error.localizedDescription
        }
        masPares = false
    }

    /// Otra persona decidió antes: vale lo del servidor, se dice y se vuelve a leer.
    private func fallo(_ e: any Error) async {
        if case ErrorSync.rechazado(409, _) = e {
            sync.aviso = e.localizedDescription
            await cargar()
            _ = try? await sync.sincronizar()
        } else {
            error = e.localizedDescription
        }
    }

    private var enCaptura: Bool {
        #if DEBUG
        ModoCaptura.pantalla != nil
        #else
        false
        #endif
    }

    private func resolver(_ par: ParDuplicado, unir: Bool) async {
        error = nil
        do {
            if !enCaptura { try await sync.api.resolver(par, unir: unir) }
            withAnimation(Tema.resorte) { pares.removeAll { $0.id == par.id }; total = max(0, total - 1) }
            resueltos += 1
            // La unión llega a este teléfono por el mismo camino que a los demás.
            if !enCaptura { _ = try? await sync.sincronizar() }
        } catch {
            await fallo(error)
        }
    }

    private func resolver(_ c: ConflictoDTO, aceptar: Bool) async {
        error = nil
        do {
            if !enCaptura { try await sync.api.resolver(c, aceptar: aceptar) }
            withAnimation(Tema.resorte) { conflictos.removeAll { $0.id == c.id } }
            resueltos += 1
        } catch {
            await fallo(error)
        }
    }
}

/// Algo que chocó: lo que hay hoy contra lo que se propone.
struct TarjetaConflicto: View {
    var conflicto: ConflictoDTO
    var decidir: (Bool) -> Void
    @State private var confirmar = false

    var body: some View {
        Tarjeta {
            VStack(alignment: .leading, spacing: Tema.Espacio.xs) {
                Text(conflicto.paciente?.nombreCompleto ?? "Paciente no encontrada").font(.seccion)
                Text(subtitulo).font(.nota).foregroundStyle(Tema.secundario)
                Text(porQue).font(.nota)
                ForEach(conflicto.avisos, id: \.self) {
                    Label($0, systemImage: "exclamationmark.triangle.fill").font(.nota.weight(.semibold)).foregroundStyle(Tema.rojo)
                }
            }
            VStack(spacing: Tema.Espacio.m) {
                // Sin flecha cuando se agrega: no reemplaza a lo que estaba.
                if conflicto.agregaRegistro {
                    HStack(spacing: Tema.Espacio.s) {
                        Text("Ya está").frame(maxWidth: .infinity, alignment: .leading)
                        Text("Llegó").foregroundStyle(Tema.rosa).frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .font(.nota.weight(.semibold))
                    .accessibilityHidden(true)
                }
                ForEach(diferencias, id: \.campo) { c in
                    VStack(alignment: .leading, spacing: Tema.Espacio.xs) {
                        Text(CampoPaciente.nombre(c.campo)).font(.nota).foregroundStyle(Tema.secundario)
                        HStack(alignment: .firstTextBaseline, spacing: Tema.Espacio.s) {
                            Text(legible(c.campo, c.actual))
                                .accessibilityLabel(conflicto.agregaRegistro ? "Ya está: \(legible(c.campo, c.actual))" : legible(c.campo, c.actual))
                                .font(.cuerpo)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            if !conflicto.agregaRegistro {
                                Image(systemName: "arrow.right").font(.nota).foregroundStyle(Tema.secundario)
                                    .accessibilityLabel("cambia a")
                            }
                            Text(propuesto(c))
                                .accessibilityLabel(conflicto.agregaRegistro ? "Llegó: \(propuesto(c))" : propuesto(c))
                                .font(.cuerpo.weight(.semibold)).foregroundStyle(Tema.rosa)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .accessibilityElement(children: .combine)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .padding(.vertical, Tema.Espacio.xs)
            Renglon {
                Button { decidir(false) } label: {
                    Text(conflicto.agregaRegistro ? "No agregar" : "Rechazar").font(.seccion).frame(maxWidth: .infinity, minHeight: Tema.toque)
                }
                .buttonStyle(.glass)
                .tint(Tema.rosa)
                Button { confirmar = true } label: {
                    Text(conflicto.agregaRegistro ? "Agregar" : "Aceptar").font(.seccion).frame(maxWidth: .infinity, minHeight: Tema.toque)
                }
                .buttonStyle(.glassProminent)
                .tint(Tema.rosaRelleno)
                .disabled(conflicto.paciente == nil)
                .alert(pregunta, isPresented: $confirmar) {
                    Button("Cancelar", role: .cancel) {}
                    Button(conflicto.agregaRegistro ? "Agregar" : "Aceptar el cambio") { decidir(true) }
                } message: {
                    Text(cambios)
                }
            }
        }
    }

    /// En un estudio, visita o consentimiento no hay `campos`: se compara lo propuesto con lo que está.
    private var diferencias: [ConflictoDTO.Campo] {
        guard conflicto.agregaRegistro else { return conflicto.campos }
        let nuevo = conflicto.propuesto?.valores ?? [:], hoy = conflicto.actual?.valores ?? [:]
        return Set(nuevo.keys).union(hoy.keys).subtracting(["id", "pacienteId", "visitaId", "huellaTexto"]).sorted()
            .filter { nuevo[$0] != hoy[$0] }
            .map { .init(campo: $0, propuesto: nuevo[$0], actual: hoy[$0], alRecibir: nil) }
    }

    private func propuesto(_ c: ConflictoDTO.Campo) -> String {
        c.propuesto == nil && !conflicto.agregaRegistro ? "No venía, se queda" : legible(c.campo, c.propuesto)
    }

    private func legible(_ campo: String, _ v: ValorCampo?) -> String {
        guard let t = v?.description, !t.isEmpty else { return "—" }
        switch campo {
        case "tipo": return TipoEstudio(rawValue: t)?.nombre ?? t
        case "resultado": return Resultado(rawValue: t)?.nombre ?? t
        case "conducta": return Conducta(rawValue: t)?.nombre ?? t
        case "fecha", "aceptado": return Fechas.leer(t)?.formatted(.dateTime.day().month(.abbreviated).year()) ?? t
        default: return t
        }
    }

    private var queEs: String {
        switch conflicto.tipo {
        case "estudio": "estudio"
        case "visita": "visita"
        case "consentimiento": "consentimiento"
        case "alta": "alta"
        default: "corrección"
        }
    }

    private var pregunta: String {
        let quien = conflicto.paciente?.nombreCompleto ?? "la paciente"
        return conflicto.agregaRegistro ? "¿Agregar \(queEs == "visita" ? "esta visita" : "este \(queEs)") a \(quien)?" : "¿Cambiar los datos de \(quien)?"
    }

    private var porQue: String {
        switch conflicto.motivo {
        case "contenido-distinto" where conflicto.agregaRegistro: "Llegaron dos versiones del mismo registro (\(queEs)). Si agregas la que llegó, quedan las dos."
        case "contenido-distinto": "Llegaron dos versiones de la misma \(queEs)."
        case "ficha-unida": "Se corrigió una ficha que ya se había unido a esta, y los datos no coinciden."
        case "paciente-no-existe": "El servidor no tiene a esta paciente."
        default: "Otro teléfono cambió antes estos datos."
        }
    }

    private var cambios: String {
        let avisos = conflicto.avisos.map { $0 + "\n" }.joined()
        if conflicto.agregaRegistro { return avisos + "Se guarda como otro registro. El que ya estaba no cambia.\nNo se puede deshacer desde aquí." }
        return avisos + conflicto.seCambian.map { "\(CampoPaciente.nombre($0.campo)): \($0.actual?.description ?? "vacío") pasa a \($0.propuesto?.description ?? "vacío")." }
            .joined(separator: "\n") + "\nNo se puede deshacer desde aquí."
    }

    private var subtitulo: String {
        let cuando = Fechas.leer(conflicto.creado)?.formatted(.relative(presentation: .named)) ?? ""
        return [conflicto.paciente?.folio, "lo mandó \(conflicto.autor)", cuando].compactMap { $0 }
            .filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

/// Anormales sin atender, vencidos primero (el servidor ya los manda en ese orden). A enfermería le llegan las
/// pacientes por avisar, sin resultado.
struct ListaSeguimiento: View {
    var filas: [SeguimientoDTO]

    var body: some View {
        Tarjeta(espacio: 0) {
            Text(filas.contains { $0.fechaLimite != nil } ? "Sin atender" : "Por avisar").font(.seccion).padding(.bottom, Tema.Espacio.s)
            ForEach(Array(filas.enumerated()), id: \.element.id) { i, f in
                if i > 0 { Divider() }
                HStack(alignment: .center, spacing: Tema.Espacio.m) {
                    VStack(alignment: .leading, spacing: Tema.Espacio.xs) {
                        Text(f.paciente.nombreCompleto).font(.cuerpo.weight(.semibold))
                        Text(detalle(f)).font(.nota).foregroundStyle(Tema.secundario)
                    }
                    Spacer(minLength: Tema.Espacio.s)
                    if let dias = f.diasRestantes { plazo(dias, vencido: f.vencido == true) }
                }
                .padding(.vertical, Tema.Espacio.m)
                .accessibilityElement(children: .combine)
            }
        }
    }

    private func detalle(_ f: SeguimientoDTO) -> String {
        [TipoEstudio(rawValue: f.tipo)?.nombre ?? f.tipo, f.motivo, f.paciente.comunidad, f.avisadoEn == nil ? nil : "ya se le avisó"].compactMap { $0 }.joined(separator: " · ")
    }

    private func plazo(_ dias: Int, vencido: Bool) -> some View {
        let d = abs(dias)
        return vencido
            ? Chip(texto: "Venció hace \(d) d", icono: "exclamationmark.triangle.fill", color: Tema.rojo)
            : Chip(texto: "Faltan \(d) d", icono: "clock.fill", color: Tema.ambar)
    }
}

struct TarjetaPar: View {
    var par: ParDuplicado
    var decidir: (Bool) -> Void
    @State private var confirmar = false

    var body: some View {
        Tarjeta {
            HStack(alignment: .top, spacing: Tema.Espacio.m) {
                AnilloPuntaje(puntaje: par.puntaje)
                VStack(alignment: .leading, spacing: Tema.Espacio.xs) {
                    Text("¿Es la misma persona?").font(.seccion)
                    Text(par.razones.capitalizandoPrimera).font(.nota).foregroundStyle(Tema.secundario)
                }
            }
            HStack(alignment: .top, spacing: Tema.Espacio.m) {
                ficha(par.a, contra: par.b)
                Rectangle().fill(Tema.linea).frame(width: 1)
                ficha(par.b, contra: par.a)
            }
            .padding(.vertical, Tema.Espacio.xs)
            Renglon {
                Button { decidir(false) } label: {
                    Text("Son distintas").font(.seccion).frame(maxWidth: .infinity, minHeight: Tema.toque)
                }
                .buttonStyle(.glass)
                .tint(Tema.rosa)
                Button { confirmar = true } label: {
                    Text("Unir").font(.seccion).frame(maxWidth: .infinity, minHeight: Tema.toque)
                }
                .buttonStyle(.glassProminent)
                .tint(Tema.rosaRelleno)
                .alert("¿Unir estos dos expedientes?", isPresented: $confirmar) {
                    Button("Cancelar", role: .cancel) {}
                    Button("Unir", role: .destructive) { decidir(true) }
                } message: {
                    Text("\(Self.quien(par.b)) pasa al expediente de \(Self.quien(par.a)). No se puede deshacer.")
                }
            }
        }
    }

    private static func quien(_ p: PacienteDTO?) -> String {
        guard let p else { return "la otra ficha" }
        return [p.nombre, p.apellidoPaterno, p.apellidoMaterno].compactMap { $0 }.joined(separator: " ") + " (\(p.folio))"
    }

    /// Ficha de una paciente; lo que difiere de la otra va en rosa y negritas.
    private func ficha(_ p: PacienteDTO?, contra o: PacienteDTO?) -> some View {
        VStack(alignment: .leading, spacing: Tema.Espacio.xs) {
            if let p {
                campo(p.nombre, o?.nombre)
                campo(p.apellidoPaterno, o?.apellidoPaterno)
                campo(p.apellidoMaterno ?? "—", o?.apellidoMaterno ?? "—")
                campo(Self.edad(p), o.map(Self.edad))
                campo(p.comunidad, o?.comunidad)
                Text(p.folio).font(.nota.monospaced()).foregroundStyle(Tema.secundario).padding(.top, Tema.Espacio.xs)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private static func edad(_ p: PacienteDTO) -> String {
        if let n = p.nacimiento, let f = FechasIA.fecha(n) { return f.formatted(.dateTime.day().month(.abbreviated).year()) }
        return Edad.mostrada(nacimiento: nil, edad: p.edad, edadEn: p.edadEn ?? String(p.creada.prefix(10))).map { "\($0) años" } ?? "—"
    }

    private func campo(_ valor: String, _ otro: String?) -> some View {
        let distinto = valor.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: .current)
            != (otro ?? "").folding(options: [.diacriticInsensitive, .caseInsensitive], locale: .current)
        return Text(valor)
            .font(.cuerpo.weight(distinto ? .semibold : .regular))
            .foregroundStyle(distinto ? Tema.rosa : .primary)
    }
}
