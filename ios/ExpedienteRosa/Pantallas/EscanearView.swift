import SwiftUI
import PhotosUI

/// Hojas de papel de jornadas pasadas → expediente. Vision lee, Foundation Models separa los datos de la
/// paciente, las reglas sacan los estudios y la enfermera revisa. Nada sale del teléfono.
struct EscanearView: View {
    var alConfirmar: (NuevaPaciente) -> Void

    @Environment(\.dismiss) private var cerrar
    @State private var foto: PhotosPickerItem?
    @State private var imagen: UIImage?
    @State private var leyendo = false
    @State private var hoja: HojaLeida?
    @State private var error: String?
    @State private var camara = false
    @State private var yaAbrio = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Tema.Espacio.l) {
                    selector
                    if imagen == nil && !leyendo {
                        VStack(spacing: Tema.Espacio.s) {
                            Mascota(estado: .saluda, tamano: 96)
                            Text("Hoja completa, con buena luz y sin sombras.\nLa app la lee aquí mismo, sin señal.\n\(Self.experimental)")
                                .font(.footnote).foregroundStyle(Tema.secundario)
                                .multilineTextAlignment(.center)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.top, Tema.Espacio.xl)
                        .transition(.opacity)
                    }
                    if leyendo {
                        HStack(spacing: Tema.Espacio.s) {
                            Mascota(estado: .buscando, tamano: 44)
                            Text("Leyendo la hoja…").font(.cuerpo).foregroundStyle(Tema.secundario)
                        }
                        .transition(.opacity)
                    }
                    if let hoja { resultado(hoja) }
                    if let imagen {
                        Image(uiImage: imagen)
                            .resizable().scaledToFit()
                            .frame(maxWidth: .infinity, maxHeight: 320)
                            .clipShape(.rect(cornerRadius: Tema.Radio.campo))
                            .overlay { if leyendo { Barrido() } }
                            .accessibilityLabel("Foto de la hoja")
                            .transition(.opacity)
                    }
                    if let hoja { textoLeido(hoja) }
                    if let error {
                        Label(error, systemImage: "exclamationmark.triangle.fill").font(.nota).foregroundStyle(Tema.rojo)
                    }
                }
                .padding(Tema.Espacio.l)
                .animation(Tema.resorte, value: hoja)
                .animation(Tema.resorte, value: imagen)
                .animation(Tema.resorte, value: leyendo)
            }
            .background(Tema.fondo)
            .navigationTitle("Escanear hoja")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cerrar") { cerrar() } } }
            .safeAreaInset(edge: .bottom) {
                if let p = hoja?.paciente {
                    VStack(alignment: .leading, spacing: Tema.Espacio.s) {
                        if let falta = hoja?.noSeGuarda {
                            Label(falta, systemImage: "exclamationmark.triangle.fill")
                                .font(.nota).foregroundStyle(Tema.ambar)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        BotonPrincipal(titulo: "Buscar paciente", icono: "magnifyingglass") { alConfirmar(p) }
                    }
                    .padding(.horizontal, Tema.Espacio.l).padding(.vertical, Tema.Espacio.s)
                    .background(.bar)
                }
            }
            .onChange(of: foto) { _, nueva in Task { await cargar(nueva) } }
            .camaraHoja(abierta: $camara) { error = $0 } alLeer: { img in Task { await leer(img) } }
            .onAppear {
                Inteligencia.precalentar()
                // Tocar «Escanear hoja» abre la cámara; al cerrarla sin tomar nada queda la foto como alternativa.
                if CamaraHoja.disponible && !yaAbrio { yaAbrio = true; camara = true }
                #if DEBUG
                if let (img, h) = ModoCaptura.hojaDemo {
                    imagen = img
                    if ModoCaptura.pantalla == "escanear-leyendo" { leyendo = true } else { hoja = h }
                }
                #endif
            }
        }
    }

    private var selector: some View {
        VStack(alignment: .leading, spacing: Tema.Espacio.s) {
            Renglon {
                if CamaraHoja.disponible {
                    Button { error = nil; camara = true } label: {
                        Label("Abrir cámara", systemImage: "camera").frame(maxWidth: .infinity, minHeight: Tema.toque)
                    }
                    .buttonStyle(.glass)
                }
                PhotosPicker(selection: $foto, matching: .images) {
                    Label("Elegir foto", systemImage: "photo").frame(maxWidth: .infinity, minHeight: Tema.toque)
                }
                .buttonStyle(.glass)
                #if DEBUG
                Menu {
                    // Primero formatos de papel reales, llenados con datos ficticios.
                    Button("Eulalia, marzo 2025") { usarEjemplo("eulalia-p1", "jpg") }
                    Button("Revisión mamaria") { usarEjemplo("formato-mamaria-1", "jpg") }
                    Button("Citología") { usarEjemplo("formato-citologia", "jpg") }
                    ForEach(1...3, id: \.self) { i in
                        Button("Hoja \(i)") { usarEjemplo("hoja\(i)", "png") }
                    }
                } label: {
                    Label("Usar ejemplo", systemImage: "doc.text").frame(maxWidth: .infinity, minHeight: Tema.toque)
                }
                .buttonStyle(.glass)
                #endif
            }
            .tint(Tema.rosa)
            .font(.seccion)
            if !Inteligencia.disponible {
                Text("Este teléfono no tiene IA: en hojas de otro formato, llena los datos a mano con el texto leído.")
                    .font(.nota).foregroundStyle(Tema.secundario)
            }
        }
    }

    @ViewBuilder private func resultado(_ h: HojaLeida) -> some View {
        Tarjeta {
            Label("Revisa lo leído", systemImage: h.conModelo ? "apple.intelligence" : "doc.viewfinder")
                .font(.seccion)
                .labelStyle(EtiquetaIA())
            Label(Self.experimental, systemImage: "flask")
                .font(.nota).foregroundStyle(Tema.ambar)
                .fixedSize(horizontal: false, vertical: true)
            if let p = h.paciente {
                VStack(alignment: .leading, spacing: Tema.Espacio.s) {
                    fila("Nombre", [p.nombre, p.apellidoPaterno, p.apellidoMaterno].compactMap { $0?.nilSiVacio }.joined(separator: " "))
                    fila("Nacimiento", p.nacimiento.flatMap(FechasIA.fecha).map { $0.formatted(.dateTime.day().month(.abbreviated).year()) }
                         ?? p.edad.map { "\($0) años" } ?? "")
                    fila("Comunidad", p.comunidad)
                    if let m = p.municipio { fila("Municipio", m) }
                }
            } else {
                sinLeer("Paciente sin leer")
            }
            if !h.estudios.isEmpty {
                Divider()
                ForEach(Array(h.estudios.enumerated()), id: \.offset) { _, e in
                    VStack(alignment: .leading, spacing: Tema.Espacio.xs) {
                        Text(e.tipo.nombre).font(.cuerpo)
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: Tema.Espacio.s) { chips(e) }
                            VStack(alignment: .leading, spacing: Tema.Espacio.xs) { chips(e) }
                        }
                        Text("Dice: «\(e.renglon)»").font(.nota).foregroundStyle(Tema.secundario)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        }
        .transition(.opacity)
    }

    /// La lectura se puede equivocar sin que se note (un mes por otro), así que se dice en la pantalla.
    nonisolated static let experimental = "Función experimental: puede leer mal números y fechas. Compara cada dato con el papel."

    @ViewBuilder private func chips(_ e: EstudioDeHoja) -> some View {
        if let f = e.fecha {
            Text(f.formatted(.dateTime.day().month(.abbreviated).year())).font(.nota)
            if e.fechaDudosa { sinLeer("Fecha dudosa: mírala en el papel") }
        } else {
            sinLeer("Fecha sin leer")
        }
        if let r = e.resultado {
            Chip(texto: r.nombre, icono: Tema.icono(r), color: Tema.color(r))
        } else {
            sinLeer("Resultado sin leer")
        }
    }

    private func sinLeer(_ texto: String) -> some View {
        Chip(texto: texto, icono: "exclamationmark.triangle.fill", color: Tema.ambar)
    }

    private func textoLeido(_ h: HojaLeida) -> some View {
        Tarjeta {
            DisclosureGroup {
                Text(h.textoCrudo.isEmpty ? "No se leyó texto." : h.textoCrudo)
                    .font(.nota.monospaced())
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .textSelection(.enabled)
                    .padding(.top, Tema.Espacio.s)
            } label: {
                Text("Texto de la hoja").font(.cuerpo).foregroundStyle(.primary)
            }
            .tint(Tema.rosa)
            .frame(minHeight: Tema.toque)
        }
    }

    private func fila(_ etiqueta: String, _ valor: String) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: Tema.Espacio.m) {
                Text(etiqueta).font(.nota).foregroundStyle(Tema.secundario).fixedSize().frame(minWidth: 96, alignment: .leading)
                if valor.isEmpty { sinLeer("Sin leer") } else { Text(valor).font(.cuerpo) }
            }
            VStack(alignment: .leading, spacing: Tema.Espacio.xs) {
                Text(etiqueta).font(.nota).foregroundStyle(Tema.secundario)
                if valor.isEmpty { sinLeer("Sin leer") } else { Text(valor).font(.cuerpo) }
            }
        }
    }

    #if DEBUG
    private func usarEjemplo(_ nombre: String, _ formato: String) {
        guard let url = Bundle.main.url(forResource: nombre, withExtension: formato),
              let img = UIImage(contentsOfFile: url.path) else { error = "No se encontró la hoja de ejemplo."; return }
        error = nil
        Task { await leer(img) }
    }
    #endif

    private func cargar(_ item: PhotosPickerItem?) async {
        error = nil
        guard let item else { return }
        guard let data = try? await item.loadTransferable(type: Data.self), let img = UIImage(data: data) else {
            error = "No se pudo abrir esa foto."
            return
        }
        await leer(img)
    }

    private func leer(_ img: UIImage) async {
        hoja = nil
        withAnimation(Tema.resorte) { imagen = img }
        leyendo = true
        do { hoja = try await Inteligencia.leerHoja(img) } catch { self.error = error.localizedDescription }
        leyendo = false
    }
}

/// Ícono de IA en rosa, texto en color normal.
struct EtiquetaIA: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: Tema.Espacio.s) {
            configuration.icon.foregroundStyle(Tema.rosa)
            configuration.title
        }
    }
}

/// Barra que recorre la hoja mientras se lee. Con «Reducir movimiento» solo parpadea suave.
struct Barrido: View {
    @Environment(\.accessibilityReduceMotion) private var sinMovimiento
    @State private var arriba = true
    var body: some View {
        GeometryReader { g in
            if sinMovimiento {
                Tema.rosa.opacity(arriba ? 0.08 : 0.2)
                    .onAppear { withAnimation(.easeInOut(duration: 1).repeatForever()) { arriba = false } }
            } else {
                Rectangle().fill(Tema.rosa.opacity(0.25))
                    .frame(height: 3)
                    .offset(y: arriba ? 0 : g.size.height - 3)
                    .onAppear { withAnimation(.easeInOut(duration: 1.4).repeatForever(autoreverses: true)) { arriba = false } }
            }
        }
        .clipShape(.rect(cornerRadius: Tema.Radio.campo))
        .allowsHitTesting(false)
    }
}
