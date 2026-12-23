import XCTest
import SwiftData
@testable import ExpedienteRosa

/// Carril A. La prueba con servidor escribe en él, así que solo corre si se dice en cuál:
/// `TEST_RUNNER_API_PRUEBAS=http://localhost:8787/api xcodebuild test …`.
@MainActor
final class SyncTests: XCTestCase {
    let caida = ClienteAPI(base: URL(string: "http://127.0.0.1:1/api")!, espera: 3)
    var real = ClienteAPI(base: URL(string: ProcessInfo.processInfo.environment["API_PRUEBAS"] ?? "http://127.0.0.1:1/api")!, token: { nil })

    /// La API local pide sesión: entra con la cuenta de la demo (`pnpm usuario demo`).
    private func entrarAlReal() async throws {
        let e = try await real.entrar(usuario: "coordinacion", contrasena: "demo-eira-2026")
        let token = e.token
        real.token = { token }
    }
    let firma = Data("trazo-ficticio".utf8)

    private func nuevoContexto() throws -> ModelContext {
        let c = try ModelContainer(for: Schema(Esquema.modelos), configurations: ModelConfiguration(isStoredInMemoryOnly: true))
        addTeardownBlock { _ = c }   // retiene el contenedor mientras dura la prueba
        return c.mainContext
    }

    // A1
    func testAltaGuardaPacienteYEventoJuntos() throws {
        let ctx = try nuevoContexto()
        let sync = Sincronizador(contexto: ctx, api: caida, vigilarRed: false)
        let p = try sync.repositorio.alta(NuevaPaciente(nombre: "Herminia", apellidoPaterno: "Zacarías", edad: 47, comunidad: "Prueba"), firma: firma)
        XCTAssertEqual(try ctx.fetchCount(FetchDescriptor<Paciente>()), 1)
        XCTAssertEqual(sync.pendientes, 1)
        let ev = try XCTUnwrap(try ctx.fetch(FetchDescriptor<EventoPendiente>()).first)
        XCTAssertEqual(ev.tipo, "alta")
        XCTAssertEqual(Sincronizador.dto(de: ev)?.paciente?.id, p.id)
        XCTAssertEqual(p.consentimientoFirmado, firma)
    }

    func testAltaSinFirmaNoGuardaNada() throws {
        let ctx = try nuevoContexto()
        let repo = Repositorio(contexto: ctx)
        XCTAssertThrowsError(try repo.alta(NuevaPaciente(nombre: "A", apellidoPaterno: "B", comunidad: "C"), firma: Data()))
        XCTAssertThrowsError(try repo.alta(NuevaPaciente(nombre: "A", apellidoPaterno: "B", nacimiento: "2/3/79", comunidad: "C"), firma: firma))
        XCTAssertEqual(try ctx.fetchCount(FetchDescriptor<Paciente>()), 0)
        XCTAssertEqual(try ctx.fetchCount(FetchDescriptor<EventoPendiente>()), 0)
    }

    func testHistorialMasRecientePrimero() throws {
        let ctx = try nuevoContexto()
        let repo = Repositorio(contexto: ctx)
        let p = try repo.alta(NuevaPaciente(nombre: "Herminia", apellidoPaterno: "Zacarías", edad: 47, comunidad: "Prueba"), firma: firma)
        try repo.agregarEstudio(NuevoEstudio(tipo: .papanicolaou, fecha: .now.addingTimeInterval(-86_400 * 365), resultado: .normal), a: p)
        try repo.agregarEstudio(NuevoEstudio(tipo: .mastografia, resultado: .pendiente), a: p)
        XCTAssertEqual(repo.historial(de: p).map(\.tipo), [.mastografia, .papanicolaou])
    }

    // A3 sin red: importar dos veces no duplica y no pisa la firma
    func testImportarNoDuplica() throws {
        let ctx = try nuevoContexto()
        let sync = Sincronizador(contexto: ctx, api: caida, vigilarRed: false)
        let est = EstudioDTO(id: "e-1", pacienteId: "p-prueba-001", tipo: "mastografia", fecha: "2025-05-10", resultado: "normal", nota: nil, registradoPor: "med")
        let dto = PacienteDTO(id: "p-prueba-001", folio: "ER-AAAAAA", nombre: "Herminia", apellidoPaterno: "Zacarías", apellidoMaterno: nil,
                              nacimiento: "1979-03-02", edad: nil, comunidad: "Prueba", municipio: nil,
                              consentimiento: "2026-11-21T10:00:00.000Z", creadaPor: "enf", creada: "2026-11-21T10:00:00Z", estudios: [est])
        try sync.importar([dto])
        try sync.importar([dto])
        XCTAssertEqual(try ctx.fetchCount(FetchDescriptor<Paciente>()), 1)
        XCTAssertEqual(try ctx.fetchCount(FetchDescriptor<Estudio>()), 1)
        XCTAssertNotNil(Fechas.leer("2025-05-10"))
    }

    // A enfermería el servidor no le manda el resultado: la bajada entra igual y no borra lo que el médico ya bajó aquí.
    func testBajarSinResultadoNoTruenaNiBorra() throws {
        func dto(_ estudio: String) throws -> PacienteDTO {
            try JSONDecoder().decode(PacienteDTO.self, from: Data("""
            {"id":"p-prueba-003","folio":"ER-CCCCCC","nombre":"Herminia","apellidoPaterno":"Zacarías","nacimiento":"1979-03-02","comunidad":"Prueba",
             "consentimiento":"2026-11-21T10:00:00.000Z","creadaPor":"enf","creada":"2026-11-21T10:00:00Z","estudios":[\(estudio)]}
            """.utf8))
        }
        let recortado = #"{"id":"e-3","pacienteId":"p-prueba-003","tipo":"papanicolaou","fecha":"2026-11-21","registradoPor":"enf","etapa":"interpretado"}"#
        let completo = #"{"id":"e-3","pacienteId":"p-prueba-003","tipo":"papanicolaou","fecha":"2026-11-21","registradoPor":"enf","etapa":"interpretado","resultado":"anormal","clasificacion":"Bethesda: HSIL","conducta":"referencia","nota":"colposcopia"}"#
        let ctx = try nuevoContexto()
        let sync = Sincronizador(contexto: ctx, api: caida, vigilarRed: false)

        try sync.importar([dto(recortado)])
        let e = try XCTUnwrap(ctx.fetch(FetchDescriptor<Estudio>()).first)
        XCTAssertTrue(e.resultadoSinBajar, "ya hay resultado, pero este teléfono no lo tiene: no debe leerse como pendiente")

        try sync.importar([dto(completo)])
        XCTAssertFalse(e.resultadoSinBajar)
        try sync.importar([dto(recortado)])
        XCTAssertEqual(e.resultado, .anormal)
        XCTAssertEqual(e.clasificacion, "Bethesda: HSIL")
        XCTAssertEqual(e.conducta, .referencia)
        XCTAssertEqual(e.nota, "colposcopia")
    }

    // A5: 3 altas sin servidor → se levanta → sincronizar → Valkey tiene 3 → repetir no duplica
    func testTresAltasSinSenalLuegoSincroniza() async throws {
        try XCTSkipIf(ProcessInfo.processInfo.environment["API_PRUEBAS"] == nil, "sin API_PRUEBAS")
        try await entrarAlReal()   // cuentas de `pnpm usuario demo`
        let ctx = try nuevoContexto()
        let sync = Sincronizador(contexto: ctx, api: caida, autor: "enf-xctest", vigilarRed: false)
        let comunidad = "Prueba-XCTest"
        var ids: [String] = []
        for (n, a) in [("Herminia", "Zacarías"), ("Leocadia", "Xolalpa"), ("Petra", "Ocotlán")] {
            ids.append(try sync.repositorio.alta(NuevaPaciente(nombre: n, apellidoPaterno: a, edad: 40, comunidad: comunidad), firma: firma).id)
        }
        XCTAssertEqual(sync.pendientes, 3)
        do { try await sync.sincronizar(); XCTFail("con servidor caído debía fallar") } catch {}
        XCTAssertEqual(sync.pendientes, 3, "no se borra nada si el servidor no confirmó")

        let copias = try ctx.fetch(FetchDescriptor<EventoPendiente>()).map { ($0.llave, $0.tipo, $0.payload) }
        sync.api = real
        let r = try await sync.sincronizar()
        XCTAssertEqual(r.aplicados, 3)
        XCTAssertEqual(sync.pendientes, 0)
        let enServidor = try await real.pacientes(comunidad: comunidad).map(\.id)
        XCTAssertTrue(Set(ids).isSubset(of: Set(enServidor)))

        // El teléfono perdió la respuesta y reenvía lo mismo.
        for (l, t, p) in copias { ctx.insert(EventoPendiente(llave: l, tipo: t, payload: p)) }
        try ctx.save(); sync.actualizarPendientes()
        let r2 = try await sync.sincronizar()
        XCTAssertEqual(r2.aplicados, 0)
        XCTAssertEqual(r2.repetidos, 3)
        let despues = try await real.pacientes(comunidad: comunidad).filter { ids.contains($0.id) }
        XCTAssertEqual(despues.count, 3)
    }

    /// SYNC-02 contra el servidor: B corrige primero; las dos de A, hechas sin señal, chocan y lo de B se queda.
    func testDosCorreccionesSinSenalNoPisanLaDeOtroTelefono() async throws {
        try XCTSkipIf(ProcessInfo.processInfo.environment["API_PRUEBAS"] == nil, "sin API_PRUEBAS")
        try await entrarAlReal()
        let comunidad = "Prueba-XCTest-\(UUID().uuidString.prefix(6))"
        let a = Sincronizador(contexto: try nuevoContexto(), api: real, autor: "tel-a", vigilarRed: false)
        let b = Sincronizador(contexto: try nuevoContexto(), api: real, autor: "tel-b", vigilarRed: false)
        let enA = try a.repositorio.alta(NuevaPaciente(nombre: "Herminia", apellidoPaterno: "Zacarías", edad: 47, comunidad: comunidad), firma: firma)
        try await a.sincronizar()
        try await b.prepararJornada(comunidad: comunidad)
        let enB = try XCTUnwrap(b.repositorio.pacientes().first)

        try b.repositorio.actualizar(enB, campos: ["nombre": "DeB"])
        try await b.sincronizar()
        try a.repositorio.actualizar(enA, campos: ["nombre": "DeA-1"])
        try a.repositorio.actualizar(enA, campos: ["nombre": "DeA-2"])
        let r = try await a.sincronizar()

        XCTAssertEqual(r.conflictos?.count, 1)
        let enServidor = try await real.pacientes(comunidad: comunidad)
        XCTAssertEqual(enServidor.map(\.nombre), ["DeB"])
        let suyos = try await real.conflictos().filter { $0.pacienteId == enA.id }
        XCTAssertEqual(suyos.map { $0.campos.map(\.propuesto) }, [["DeA-2"]])
    }
}


/// Respuestas falsas del servidor, para probar la sesión sin levantar la API.
final class ServidorFalso: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var codigo = 200
    nonisolated(unsafe) static var cuerpo = Data("{}".utf8)
    nonisolated(unsafe) static var ultimaAutorizacion: String?
    /// Contesta según los eventos que llegan a /sync. Si es nil, contesta siempre `codigo` y `cuerpo`.
    nonisolated(unsafe) static var alRecibir: (@Sendable (_ eventos: [[String: Any]]) -> (Int, String))?
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.ultimaAutorizacion = request.value(forHTTPHeaderField: "Authorization")
        var (codigo, cuerpo) = (Self.codigo, Self.cuerpo)
        if let alRecibir = Self.alRecibir {
            let peticion = try? JSONSerialization.jsonObject(with: request.leerCuerpo()) as? [String: Any]
            let r = alRecibir(peticion?["eventos"] as? [[String: Any]] ?? [])
            (codigo, cuerpo) = (r.0, Data(r.1.utf8))
        }
        let r = HTTPURLResponse(url: request.url!, statusCode: codigo, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: r, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: cuerpo)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}

    static func cliente(token: String?) -> ClienteAPI {
        let c = URLSessionConfiguration.ephemeral
        c.protocolClasses = [ServidorFalso.self]
        return ClienteAPI(base: URL(string: "https://falso.local/api")!, sesion: URLSession(configuration: c), espera: 3, token: { token })
    }
}

private extension URLRequest {
    /// URLSession le pasa el cuerpo a URLProtocol como stream.
    func leerCuerpo() -> Data {
        guard let s = httpBodyStream else { return httpBody ?? Data() }
        s.open(); defer { s.close() }
        var d = Data(), b = [UInt8](repeating: 0, count: 4096)
        while case let n = s.read(&b, maxLength: b.count), n > 0 { d.append(contentsOf: b[..<n]) }
        return d
    }
}

@MainActor
final class SesionTests: XCTestCase {
    private func nuevoContexto() throws -> ModelContext {
        let c = try ModelContainer(for: Schema(Esquema.modelos), configurations: ModelConfiguration(isStoredInMemoryOnly: true))
        addTeardownBlock { _ = c }
        return c.mainContext
    }

    func testMandaElTokenEnCadaPeticion() async throws {
        ServidorFalso.codigo = 200; ServidorFalso.cuerpo = Data("[]".utf8)
        _ = try await ServidorFalso.cliente(token: "abc").conflictos()
        XCTAssertEqual(ServidorFalso.ultimaAutorizacion, "Bearer abc")
    }

    func testContrasenaMalaDaElMensajeDelServidor() async throws {
        ServidorFalso.codigo = 401
        ServidorFalso.cuerpo = Data(#"{"error":"El usuario o la contraseña no coinciden."}"#.utf8)
        do {
            _ = try await ServidorFalso.cliente(token: nil).entrar(usuario: "x", contrasena: "y")
            XCTFail("debía fallar")
        } catch {
            XCTAssertEqual(error as? ErrorSync, .noEntro("El usuario o la contraseña no coinciden."))
        }
    }

    /// Sesión vencida a media jornada: no se borra nada, y la app pide volver a entrar.
    func testSesionVencidaConservaLaColaYPideEntrar() async throws {
        ServidorFalso.codigo = 401; ServidorFalso.cuerpo = Data(#"{"error":"Necesitas entrar de nuevo."}"#.utf8)
        let ctx = try nuevoContexto()
        let sync = Sincronizador(contexto: ctx, api: ServidorFalso.cliente(token: "vencido"), vigilarRed: false)
        try sync.repositorio.alta(NuevaPaciente(nombre: "Herminia", apellidoPaterno: "Zacarías", edad: 47, comunidad: "Prueba"), firma: Data("f".utf8))
        do { try await sync.sincronizar(); XCTFail("debía fallar") } catch {
            XCTAssertEqual(error as? ErrorSync, .sesionVencida)
        }
        XCTAssertEqual(sync.pendientes, 1)
        XCTAssertTrue(sync.necesitaEntrar)
        XCTAssertEqual(sync.fallaEnvio, .sesionVencida)
    }

    func testLaCuentaDeCoordinacionEsCoordinadoraEnLaApp() {
        XCTAssertEqual(Cuenta(login: "a", rol: "coordinacion", nombre: "Ana").rolApp, .coordinadora)
        XCTAssertNil(Cuenta(login: "p", rol: "patologia", nombre: "Pat").rolApp)
    }
}
