#if DEBUG
import Foundation
import SwiftData
import SwiftUI

// Datos FICTICIOS para el modo captura.

/// `-pantalla <la que sea> -variante <nombre>`: pantallas del protocolo 1 que `ModoCaptura` no tiene.
enum VarianteCaptura: String {
    /// Lo que falta mandar, con registros que el servidor no aceptó.
    case cola
    case jornada, corregirEstudio = "corregir-estudio", firmar, unida, conflicto, arranque, marca
    /// Alta sin haber bajado nunca el texto de la organización.
    case sinTexto = "sin-texto"

    static var actual: VarianteCaptura? { UserDefaults.standard.string(forKey: "variante").flatMap(Self.init) }
}

@MainActor
struct RaizVariante: View {
    @State private var contenedor: ModelContainer
    @State private var sync: Sincronizador

    init() {
        let c = ModoCaptura.contenedor(), ctx = c.mainContext
        let eventos = (try? ctx.fetch(FetchDescriptor<EventoPendiente>(sortBy: [SortDescriptor(\.creado)]))) ?? []
        // Antonia: alta con un dato malo y su firma en espera. Leticia: la firma no pasó. Ofelia: sin intentar.
        let altas = eventos.filter { $0.tipo == "alta" }, firmas = eventos.filter { $0.tipo == "consentimiento" }
        if altas.count > 1, firmas.count > 1 {
            altas[0].motivo = "dato-invalido:paciente.comunidad"
            firmas[0].motivo = "paciente-pendiente"; firmas[0].reintentable = true
            firmas[1].motivo = "dato-invalido:consentimiento.firma.trazos"
        }
        let s = Sincronizador(contexto: ctx, api: ClienteAPI(base: URL(string: "http://127.0.0.1:1/api")!), autor: "ios-captura", vigilarRed: false)
        s.usarJornadasDemo([], preparacion: [:])
        if VarianteCaptura.actual == .corregirEstudio, let p = s.repositorio.pacientes().first,
           let e = try? s.repositorio.agregarEstudio(NuevoEstudio(tipo: .mastografia, resultado: .normal, nota: "Nota ficticia", clasificacion: "BI-RADS 1"), a: p) {
            for ev in (try? ctx.fetch(FetchDescriptor<EventoPendiente>())) ?? [] where ev.dto?.estudio?.id == e.id { ev.motivo = "dato-invalido:estudio.nota" }
        }
        if VarianteCaptura.actual == .unida, let a = Self.guadalupe(s), let b = s.repositorio.pacientes().first(where: { $0.id != a.id }) {
            try? s.uniones.unir(b.id, en: a.id)
        }
        try? ctx.save()
        s.actualizarPendientes()
        if VarianteCaptura.actual == .marca {
            // Un logo cualquiera, dibujado aquí.
            s.usarLogoDemo(UIGraphicsImageRenderer(size: CGSize(width: 320, height: 90)).pngData { c in
                UIColor.systemTeal.setFill(); c.fill(CGRect(x: 0, y: 0, width: 320, height: 90))
            })
        }
        _contenedor = State(initialValue: c); _sync = State(initialValue: s)
    }

    private static func guadalupe(_ s: Sincronizador) -> Paciente? { s.repositorio.pacientes().first { $0.folio == ModoCaptura.folioExpediente } }

    var body: some View {
        Group {
            switch VarianteCaptura.actual {
            case .jornada: JornadaView()
            case .marca: MarcaOrganizacion()
            case .sinTexto: AltaView(inicial: ModoCaptura.altaInicial) { _ in }
            case .firmar:
                if let p = sync.repositorio.pacientes().first { VolverAFirmarView(llave: "", paciente: p) }
            case .corregirEstudio:
                if let r = sync.rechazados.first(where: { $0.tipo == "estudio" }) { CorregirView(registro: r) }
            case .unida:
                NavigationStack { if let p = try? contenedor.mainContext.fetch(FetchDescriptor<Paciente>()).first(where: { $0.fusionadaEn != nil }) { ExpedienteView(paciente: p) } }
            case .conflicto:
                ScrollView { TarjetaConflicto(conflicto: Self.conflicto) { _ in }.padding() }.background(Tema.fondo)
            default: NavigationStack { ColaView() }
            }
        }
        .environment(sync)
        .modelContainer(contenedor)
    }

    private static let conflicto = ConflictoDTO(
        id: "c3", pacienteId: "p1", autor: "enf-tux-2", dispositivo: nil, creado: ISO.texto(.now.addingTimeInterval(-7200)), motivo: "contenido-distinto",
        versionBase: nil, versionActual: nil, campos: [],
        paciente: PacienteCorta(id: "p1", folio: "SMP-014", nombre: "María Guadalupe", apellidoPaterno: "Hernández", apellidoMaterno: "Velázquez", comunidad: "San Martín Peras"),
        tipo: "estudio", propuesto: .init(["tipo": "mastografia", "clasificacion": "BI-RADS 4", "resultado": "anormal"]),
        actual: .init(["tipo": "mastografia", "clasificacion": "BI-RADS 1", "resultado": "normal"]))
}

extension Organizacion {
    /// Una organización que no existe, con un texto que no vale.
    static let demo: Organizacion = {
        var o = Organizacion()
        o.nombre = "Brigada de Prueba"; o.nombreLegal = "Organización ficticia"
        o.estados = ["Guerrero", "Jalisco", "Oaxaca"]
        o.etiquetas.idExterno = "ID de prueba"
        o.consentimiento = TextoConsentimiento(version: "demo-1", titulo: "Consentimiento de prueba", parrafos: [
            "Texto ficticio para probar la app. Aquí va el que apruebe cada organización.",
            "No es un consentimiento válido y no se usa con pacientes.",
        ], ficticio: true)
        return o
    }()
}

extension FirmaCapturada {
    static let demo = FirmaCapturada(dibujo: Data([1, 2, 3]), metodo: .dedo, trazos: [[[0.1, 0.2], [0.5, 0.1], [0.9, 0.2]]])
}

extension Repositorio {
    /// `ModoCaptura` siembra sus altas sin organización ni firma de verdad.
    @discardableResult
    func alta(_ p: NuevaPaciente, firma: Data) throws -> Paciente {
        try alta(p, firma: .demo, texto: Organizacion.demo.consentimiento!)
    }
}

extension HojaLeida {
    /// ModoCaptura arma su hoja de muestra con `NuevoEstudio`.
    init(textoCrudo: String, paciente: NuevaPaciente?, estudios: [NuevoEstudio]) {
        self.init(textoCrudo: textoCrudo, paciente: paciente, estudios: estudios.map {
            EstudioDeHoja(tipo: $0.tipo, fecha: $0.fecha, resultado: $0.resultado, clasificacion: $0.clasificacion, renglon: "\($0.tipo.nombre): \($0.resultado.rawValue)")
        }, conModelo: true)
    }
}
#endif
