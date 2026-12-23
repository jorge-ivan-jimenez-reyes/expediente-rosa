import XCTest
import SwiftData
@testable import ExpedienteRosa

/// La cola de lo capturado: nada se pierde, nada se pisa y lo que falla se ve.
@MainActor
final class ColaTests: XCTestCase {
    private let firma = Data("trazo-ficticio".utf8)

    override func tearDown() async throws { ServidorFalso.alRecibir = nil }

    private func nuevoSync(token: String? = "t") throws -> Sincronizador {
        let c = try ModelContainer(for: Schema(Esquema.modelos), configurations: ModelConfiguration(isStoredInMemoryOnly: true))
        addTeardownBlock { _ = c }
        let s = Sincronizador(contexto: c.mainContext, api: ServidorFalso.cliente(token: token), vigilarRed: false)
        s.prepararAlVolver = false
        return s
    }

    /// Paciente que ya está en el servidor en la versión `version`.
    private func bajada(_ sync: Sincronizador, version: Int = 1) throws -> Paciente {
        try sync.importar([PacienteDTO(id: "p-prueba-001", folio: "ER-AAAAAA", nombre: "Herminia", apellidoPaterno: "Zacarías", edad: 47,
                                       comunidad: "Prueba", consentimiento: "2026-11-21T10:00:00Z", creadaPor: "enf",
                                       creada: "2026-11-21T10:00:00Z", version: version)])
        return try XCTUnwrap(try sync.contexto.fetch(FetchDescriptor<Paciente>()).first)
    }

    private func cola(_ sync: Sincronizador) throws -> [EventoDTO] {
        try sync.contexto.fetch(FetchDescriptor<EventoPendiente>(sortBy: [SortDescriptor(\.creado)])).compactMap(Sincronizador.dto(de:))
    }

    private func alta(_ nombre: String, en sync: Sincronizador) throws {
        try sync.repositorio.alta(NuevaPaciente(nombre: nombre, apellidoPaterno: "Zacarías", edad: 47, comunidad: "Prueba"), firma: firma)
    }

    // MARK: Correcciones

    func testDosCorreccionesSinSenalViajanJuntasConLaVersionQueSeBajo() throws {
        let sync = try nuevoSync()
        let p = try bajada(sync, version: 3)
        try sync.repositorio.actualizar(p, campos: ["nombre": "Erminia", "edad": 48])
        try sync.repositorio.actualizar(p, campos: ["nombre": "Hermina"])

        let a = try cola(sync).compactMap(\.actualizacion)
        XCTAssertEqual(a.count, 1)
        XCTAssertEqual(a.first?.versionBase, 3)
        XCTAssertEqual(a.first?.campos, ["nombre": "Hermina", "edad": 48])
        XCTAssertEqual(p.nombre, "Hermina")
    }

    /// Si la primera ya llegó pero se perdió la respuesta, con la misma llave el servidor diría «repetido»
    /// y la segunda se perdería.
    func testLaCorreccionJuntadaLlevaOtraLlave() throws {
        let sync = try nuevoSync()
        let p = try bajada(sync)
        try sync.repositorio.actualizar(p, campos: ["edad": 48])
        let antes = try XCTUnwrap(try cola(sync).first).llave
        try sync.repositorio.actualizar(p, campos: ["edad": 49])
        XCTAssertNotEqual(try cola(sync).first?.llave, antes)
    }

    func testCorregirMientrasSeMandaNoPierdeLaSegunda() async throws {
        let sync = try nuevoSync()
        let p = try bajada(sync)
        try sync.repositorio.actualizar(p, campos: ["edad": 48])
        let llego = expectation(description: "llegó al servidor"), seguir = DispatchSemaphore(value: 0)
        ServidorFalso.alRecibir = { _ in
            llego.fulfill(); seguir.wait()
            ServidorFalso.alRecibir = { _ in (503, "{}") }   // el siguiente intento ya no entra
            return (200, #"{"aplicados":1,"repetidos":0,"posiblesDuplicados":[],"conflictos":[]}"#)
        }
        let envio = Task { try? await sync.sincronizar() }
        await fulfillment(of: [llego], timeout: 5)
        try sync.repositorio.actualizar(p, campos: ["nombre": "Hermina"])
        seguir.signal()
        _ = await envio.value
        XCTAssertEqual(try cola(sync).first?.actualizacion?.campos["nombre"], "Hermina")
    }

    func testDespuesDeAplicarseLaSiguienteCorreccionSaleConLaVersionNueva() async throws {
        let sync = try nuevoSync()
        let p = try bajada(sync, version: 3)
        ServidorFalso.alRecibir = { _ in (200, #"{"aplicados":1,"repetidos":0,"posiblesDuplicados":[],"conflictos":[]}"#) }
        try sync.repositorio.actualizar(p, campos: ["edad": 48])
        try await sync.sincronizar()
        try sync.repositorio.actualizar(p, campos: ["edad": 49])
        XCTAssertEqual(try cola(sync).first?.actualizacion?.versionBase, 4)
    }

    /// Chocó con otro teléfono: la siguiente tampoco puede pasar encima de lo que hay en el servidor.
    func testDespuesDeUnConflictoLaVersionNoAvanzaYSeAvisa() async throws {
        let sync = try nuevoSync()
        let p = try bajada(sync)
        ServidorFalso.alRecibir = { _ in
            (200, #"{"aplicados":1,"repetidos":0,"posiblesDuplicados":[],"conflictos":[{"pacienteId":"p-prueba-001","campos":["edad"]}]}"#)
        }
        try sync.repositorio.actualizar(p, campos: ["edad": 48])
        try await sync.sincronizar()
        XCTAssertEqual(sync.ultimoResultado?.conflictos?.count, 1)
        try sync.repositorio.actualizar(p, campos: ["edad": 49])
        XCTAssertEqual(try cola(sync).first?.actualizacion?.versionBase, 1)
    }

    // MARK: Fallos

    func testNingunRechazoBorraLaColaYTodosSeVen() async throws {
        for codigo in [400, 401, 403, 413, 429, 500, 503] {
            let sync = try nuevoSync()
            try alta("Herminia", en: sync)
            ServidorFalso.alRecibir = { _ in (codigo, #"{"error":"no"}"#) }
            _ = try? await sync.sincronizar()
            XCTAssertEqual(sync.pendientes, 1, "\(codigo)")
            XCTAssertTrue(sync.colaAtorada, "\(codigo)")
        }
    }

    /// Un wifi con página de entrada contesta 200 con HTML.
    func testUnaRespuestaQueNoEsDeLaApiNoBorraLaCola() async throws {
        let sync = try nuevoSync()
        try alta("Herminia", en: sync)
        ServidorFalso.alRecibir = { _ in (200, "<html>Acepta los términos</html>") }
        _ = try? await sync.sincronizar()
        XCTAssertEqual(sync.pendientes, 1)
        guard case .sinServidor = sync.fallaEnvio else { return XCTFail("\(String(describing: sync.fallaEnvio))") }
    }

    func testElRechazadoDiceDeQuienEsYNoAtoraALasDemas() async throws {
        for codigo in [400, 413] {
            let sync = try nuevoSync()
            try alta("Herminia", en: sync)
            try alta("Leocadia", en: sync)
            ServidorFalso.alRecibir = { eventos in
                let nombres = eventos.compactMap { ($0["paciente"] as? [String: Any])?["nombre"] as? String }
                return nombres.contains("Leocadia") ? (codigo, "{}") : (200, #"{"aplicados":1,"repetidos":0,"posiblesDuplicados":[]}"#)
            }
            try await sync.sincronizar()
            XCTAssertEqual(sync.pendientes, 1, "\(codigo)")
            XCTAssertEqual(sync.rechazados.map(\.quien), ["Leocadia Zacarías"], "\(codigo)")
        }
    }

    func testAlVolverLaSenalElFalloQuedaALaVistaYSeQuitaCuandoSeManda() async throws {
        let sync = try nuevoSync()
        try alta("Herminia", en: sync)
        ServidorFalso.alRecibir = { _ in (503, "{}") }
        await sync.ponerAlDia()
        XCTAssertTrue(sync.colaAtorada)
        ServidorFalso.alRecibir = { _ in (200, #"{"aplicados":1,"repetidos":0,"posiblesDuplicados":[]}"#) }
        await sync.ponerAlDia()
        XCTAssertFalse(sync.colaAtorada)
        XCTAssertEqual(sync.pendientes, 0)
    }

    /// Sin sesión no se manda ni se baja nada: el 401 pintaría un aviso falso.
    func testSinSesionNoIntentaNada() async throws {
        let sync = try nuevoSync(token: nil)
        try alta("Herminia", en: sync)
        ServidorFalso.alRecibir = { _ in (401, "{}") }
        await sync.ponerAlDia()
        XCTAssertFalse(sync.necesitaEntrar)
        XCTAssertNil(sync.fallaEnvio)
    }

    // MARK: Salir

    func testAlSalirSoloQuedaLoQueFaltaMandar() async throws {
        let sync = try nuevoSync()
        let ya = try bajada(sync)
        try alta("Leocadia", en: sync)
        try sync.repositorio.agregarEstudio(NuevoEstudio(tipo: .mastografia), a: ya)
        try sync.importar([PacienteDTO(id: "p-prueba-002", folio: "ER-BBBBBB", nombre: "Petra", apellidoPaterno: "Ocotlán", edad: 50,
                                       comunidad: "Prueba", consentimiento: "2026-11-21T10:00:00Z", creadaPor: "enf", creada: "2026-11-21T10:00:00Z",
                                       estudios: [EstudioDTO(id: "e-2", pacienteId: "p-prueba-002", tipo: "mastografia", fecha: "2025-05-10",
                                                             resultado: "normal", nota: nil, registradoPor: "med")])])
        try sync.borrarSincronizado()
        XCTAssertEqual(Set(sync.repositorio.pacientes().map(\.nombre)), ["Leocadia", "Herminia"], "Herminia tiene un estudio por mandar")
        XCTAssertEqual(try sync.contexto.fetch(FetchDescriptor<Estudio>()).map(\.pacienteId), [ya.id])
        XCTAssertEqual(try cola(sync).map(\.tipo), ["alta", "visita", "estudio"])
    }

    /// La firma solo existe en el teléfono: no está sincronizada, así que salir no la puede borrar.
    func testLaFirmaSobreviveAlSalirYVuelveConLaPaciente() async throws {
        let sync = try nuevoSync()
        try alta("Herminia", en: sync)
        let dto = try XCTUnwrap(try cola(sync).first?.paciente)
        addTeardownBlock { try? FileManager.default.removeItem(at: Firmas.url(dto.id)) }
        ServidorFalso.alRecibir = { _ in (200, #"{"aplicados":1,"repetidos":0,"posiblesDuplicados":[]}"#) }
        try await sync.sincronizar()
        try sync.borrarSincronizado()
        XCTAssertTrue(sync.repositorio.pacientes().isEmpty)
        try sync.importar([dto])
        XCTAssertEqual(sync.repositorio.pacientes().first?.consentimientoFirmado, firma)
    }

    /// Una bajada que empezó antes de salir no puede volver a llenar el teléfono.
    func testUnaBajadaQueTerminaDespuesDeSalirNoGuardaNada() async throws {
        let sync = try nuevoSync()
        let sesion = SesionDePrueba()
        sync.api.token = { sesion.token }
        ServidorFalso.alRecibir = { _ in
            sesion.token = nil
            return (200, #"[{"id":"p-prueba-001","folio":"ER-AAAAAA","nombre":"Herminia","apellidoPaterno":"Zacarías","comunidad":"Prueba","consentimiento":"2026-11-21T10:00:00Z","creadaPor":"enf","creada":"2026-11-21T10:00:00Z"}]"#)
        }
        _ = try? await sync.prepararJornada(comunidad: "Prueba")
        XCTAssertTrue(sync.repositorio.pacientes().isEmpty)
    }
}

private final class SesionDePrueba: @unchecked Sendable { var token: String? = "t" }
