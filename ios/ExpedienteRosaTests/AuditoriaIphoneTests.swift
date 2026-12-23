import PencilKit
import SQLite3
import SwiftData
import XCTest
@testable import ExpedienteRosa

/// Los hallazgos de la auditoría independiente del iPhone (el número va en cada prueba).
@MainActor
final class AuditoriaIphoneTests: XCTestCase {
    private var servidor = ServidorContrato()
    private var antes: [String: Any?] = [:]

    override func setUp() async throws {
        ServidorFalso.alRecibir = nil
        servidor = ServidorContrato()
        for k in ["login", "nombre", "rol"] { antes[k] = .some(UserDefaults.standard.object(forKey: k)) }
        entra("medica-1", .medico)
    }
    override func tearDown() async throws {
        ServidorFalso.alPedir = nil; ServidorFalso.detener = nil
        for (k, v) in antes { UserDefaults.standard.set(v, forKey: k) }
    }

    /// Como queda el teléfono después de entrar con esa cuenta.
    private func entra(_ login: String, _ rol: Rol, nombre: String? = nil) {
        UserDefaults.standard.set(login, forKey: "login")
        UserDefaults.standard.set(nombre ?? login, forKey: "nombre")
        UserDefaults.standard.set(rol.rawValue, forKey: "rol")
    }

    private func telefono(_ c: ModelContainer? = nil) throws -> Sincronizador {
        let c = try c ?? ModelContainer(for: Schema(Esquema.modelos), configurations: ModelConfiguration(isStoredInMemoryOnly: true))
        addTeardownBlock { _ = c }
        let s = Sincronizador(contexto: c.mainContext, api: servidor.cliente(), autor: "tel-prueba", vigilarRed: false)
        s.prepararAlVolver = false
        return s
    }
    private func carpeta() throws -> URL {
        let u = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: u, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: u) }
        return u.appending(path: "default.store")
    }

    private func enServidor(_ id: String = "p-1", _ mas: Json = [:]) {
        servidor.base.pacientes[id] = ["id": id, "folio": "ER-" + id, "nombre": "María", "apellidoPaterno": "Zacarías", "comunidad": "Prueba",
                                       "edad": 47, "edadEn": "2026-11-21", "consentimiento": "2026-11-21T10:00:00Z", "creadaPor": "enf",
                                       "creada": "2026-11-21T10:00:00Z", "version": 1].merging(mas) { $1 }
    }
    private func bajada(_ s: Sincronizador, _ id: String = "p-1") async throws -> Paciente {
        try await s.prepararJornada(comunidad: "Prueba")
        return try XCTUnwrap(try s.uniones.ficha(id))
    }
    private func eventos(_ s: Sincronizador) throws -> [EventoPendiente] {
        try s.contexto.fetch(FetchDescriptor<EventoPendiente>(sortBy: [SortDescriptor(\.creado)]))
    }
    private func correcciones(_ s: Sincronizador) throws -> [ActualizacionDTO] { try eventos(s).filter { $0.confirmadoEn == nil }.compactMap { $0.dto?.actualizacion } }
    private func estudios(_ s: Sincronizador) throws -> [Estudio] { try s.contexto.fetch(FetchDescriptor<Estudio>()) }
    private func registros(_ tipo: String) -> [Json] { servidor.base.registros.values.filter { $0["_tipo"] as? String == tipo } }

    private let anormal = NuevoEstudio(tipo: .papanicolaou, resultado: .anormal, nota: "lesión ficticia", clasificacion: "Bethesda: HSIL", conducta: .referencia)

    // MARK: 3 y 4. El formulario del estudio

    func test03CambiarElTipoQuitaLoQueSeHabiaPropuesto() {
        var c = CapturaEstudio()
        c.elegir(clasificacion: "BI-RADS 1")
        XCTAssertEqual(c.resultado, .normal)
        c.elegir(tipo: .papanicolaou)
        XCTAssertEqual(c.estudio.resultado, .pendiente); XCTAssertNil(c.estudio.conducta); XCTAssertNil(c.estudio.clasificacion)

        c = CapturaEstudio()
        c.elegir(clasificacion: "BI-RADS 4")
        c.elegir(clasificacion: "")
        XCTAssertEqual(c.estudio.resultado, .pendiente); XCTAssertNil(c.estudio.conducta)
    }

    func test03LoElegidoAManoNoSeBorraSinAvisar() {
        var c = CapturaEstudio()
        c.elegir(resultado: .anormal); c.elegir(conducta: .referencia); c.nota = "a mano"
        c.elegir(clasificacion: "BI-RADS 1")
        XCTAssertEqual(c.resultado, .anormal); XCTAssertEqual(c.conducta, .referencia); XCTAssertEqual(c.nota, "a mano")
        XCTAssertFalse(c.porRevisar.isEmpty)
        c.elegir(tipo: .papanicolaou)
        XCTAssertEqual(c.resultado, .anormal); XCTAssertEqual(c.nota, "a mano")
        XCTAssertFalse(c.porRevisar.isEmpty)
    }

    func test04LaSegundaFotoReemplazaTodoLoDeLaPrimera() {
        var c = CapturaEstudio()
        c.nota = "a mano"
        c.terminarLectura(c.empezarLectura(), EstudioLeido(tipo: .mastografia, clasificacion: "BI-RADS 5", nota: "nota de la primera", referida: true))
        XCTAssertEqual(c.resultado, .anormal)
        c.terminarLectura(c.empezarLectura(), EstudioLeido(tipo: .papanicolaou, porRevisar: ["clasificación"]))
        XCTAssertEqual(c.tipo, .papanicolaou); XCTAssertEqual(c.resultado, .pendiente); XCTAssertNil(c.conducta)
        XCTAssertEqual(c.clasificacion, ""); XCTAssertEqual(c.nota, "a mano")
    }

    func test04LaLecturaViejaQueLlegaDespuesNoCambiaNada() {
        var c = CapturaEstudio()
        let vieja = c.empezarLectura(), nueva = c.empezarLectura()
        c.terminarLectura(vieja, EstudioLeido(tipo: .mastografia, clasificacion: "BI-RADS 5"))
        XCTAssertTrue(c.leyendo, "todavía falta la nueva: no se puede guardar")
        XCTAssertEqual(c.clasificacion, "")
        c.terminarLectura(nueva, EstudioLeido(tipo: .papanicolaou, clasificacion: "Bethesda: NILM"))
        c.terminarLectura(vieja, EstudioLeido(tipo: .mastografia, clasificacion: "BI-RADS 5"))
        XCTAssertFalse(c.leyendo)
        XCTAssertEqual(c.tipo, .papanicolaou); XCTAssertEqual(c.clasificacion, "Bethesda: NILM"); XCTAssertEqual(c.resultado, .normal)
    }

    // MARK: 13 y 14. La firma

    func test13CambiarQuienEsQuitaLaFirma() throws {
        let cambios: [(inout DatosAlta) -> Void] = [{ $0.nombre = "Beatriz" }, { $0.paterno = "Otra" }, { $0.materno = "Otra" }, { $0.edad = "60" },
                                                    { $0.sabeFecha = true; $0.nacimiento = .distantPast }]
        for (i, cambio) in cambios.enumerated() {
            var c = CapturaAlta()
            c.datos = DatosAlta(NuevaPaciente(nombre: "Ana", apellidoPaterno: "Zacarías", edad: 47, comunidad: "Prueba"))
            c.firma = .demo
            c.datos.comunidad = "Otra comunidad"; c.datos.nombre = "Ana "
            XCTAssertNotNil(c.firma, "sigue siendo la misma persona")
            cambio(&c.datos)
            XCTAssertNil(c.firma, "cambio \(i)")
        }
    }

    func test14UnaFirmaDeMasDe200TrazosSePideOtraVez() {
        func raya(_ i: Int) -> PKStroke {
            PKStroke(ink: PKInk(.pen), path: PKStrokePath(controlPoints: [CGPoint(x: 10 + i, y: 20), CGPoint(x: 40 + i, y: 90)].map {
                PKStrokePoint(location: $0, timeOffset: 0, size: CGSize(width: 3, height: 3), opacity: 1, force: 1, azimuth: 0, altitude: 1)
            }, creationDate: .now))
        }
        let firma = { (n: Int) in FirmaCapturada(PKDrawing(strokes: (0..<n).map(raya)), lienzo: CGSize(width: 320, height: 160), metodo: .dedo) }
        XCTAssertEqual(firma(200)?.trazos.count, 200)
        XCTAssertNil(firma(201))
    }
}
