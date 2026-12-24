import SwiftData
import XCTest
@testable import ExpedienteRosa

/// Los cinco hallazgos de la sexta revisión independiente (el número va en cada prueba).
@MainActor
final class R6Tests: XCTestCase {
    private var servidor = ServidorContrato()
    private var antes: [String: Any?] = [:]
    private let anormal = NuevoEstudio(tipo: .papanicolaou, resultado: .anormal, nota: "lesión ficticia", clasificacion: "Bethesda: HSIL", conducta: .referencia)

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

    private func entra(_ login: String, _ rol: Rol) {
        for (k, v) in ["login": login, "nombre": login, "rol": rol.rawValue] { UserDefaults.standard.set(v, forKey: k) }
    }
    private func telefono(_ c: ModelContainer? = nil) throws -> Sincronizador {
        let c = try c ?? ModelContainer(for: Schema(Esquema.modelos), configurations: ModelConfiguration(isStoredInMemoryOnly: true))
        addTeardownBlock { _ = c }
        let s = Sincronizador(contexto: c.mainContext, api: servidor.cliente(), autor: "tel-prueba", vigilarRed: false)
        s.prepararAlVolver = false
        return s
    }
    private func enServidor(_ id: String) {
        servidor.base.pacientes[id] = ["id": id, "folio": "ER-" + id, "nombre": "María", "apellidoPaterno": "Zacarías", "comunidad": "Prueba",
                                       "edad": 47, "edadEn": "2026-11-21", "consentimiento": "2026-11-21T10:00:00Z", "creadaPor": "enf",
                                       "creada": "2026-11-21T10:00:00Z", "version": 1]
    }
    private func recibos(_ s: Sincronizador) throws -> [ReciboEstudio] { try s.contexto.fetch(FetchDescriptor<ReciboEstudio>()) }
    private func enElServidor(_ estudio: String) -> Json? { servidor.base.registros[estudio] }

    /// Una médica captura un estudio en cada ficha, enfermería los sube, y de ellos solo queda el recibo.
    /// Devuelve el respaldo de antes de subirlos y los ids de los estudios.
    @discardableResult
    private func subeEnfermeria(_ s: Sincronizador, _ fichas: [String] = ["p-1"], chocan: Bool = false) async throws -> (respaldo: ServidorContrato.Base, estudios: [String]) {
        fichas.forEach(enServidor)
        try await s.prepararJornada(comunidad: "Prueba")
        var ids: [String] = []
        for f in fichas { ids.append(try s.repositorio.agregarEstudio(anormal, a: try XCTUnwrap(try s.uniones.ficha(f))).id) }
        if chocan {
            for (id, f) in zip(ids, fichas) {
                servidor.base.registros[id] = ["_tipo": "estudio", "id": id, "pacienteId": f, "tipo": "papanicolaou", "fecha": "2026-11-21T10:00:00Z",
                                               "resultado": "normal", "registradoPor": "otra"]
            }
        }
        let respaldo = servidor.base
        entra("enf-1", .enfermeria)
        try s.borrarSincronizado()
        try await s.sincronizar()
        return (respaldo, ids)
    }

    // MARK: 1. De la hoja al alta

    func test1OtraPacienteNoHeredaLaFechaNiElMunicipioDeLaHoja() {
        let hoja = DatosHoja(NuevaPaciente(nombre: "Ana", apellidoPaterno: "López", apellidoMaterno: "Ruiz", nacimiento: "1980-05-01", comunidad: "Prueba", municipio: "Tonila"))
        func alta(_ nombre: String, _ paterno: String, _ materno: String?) -> NuevaPaciente {
            hoja.completar(NuevaPaciente(nombre: nombre, apellidoPaterno: paterno, apellidoMaterno: materno, edad: Int(hoja.edad), comunidad: "Prueba"))
        }
        for (n, p, m) in [("Beatriz", "López", "Ruiz"), ("Ana", "Pérez", "Ruiz"), ("Ana", "López", "Díaz"), ("Ana", "López", nil)] as [(String, String, String?)] {
            let otra = alta(n, p, m)
            XCTAssertNil(otra.nacimiento, "\(n) \(p) \(m ?? "")"); XCTAssertNil(otra.municipio, "\(n) \(p) \(m ?? "")")
            XCTAssertEqual(otra.edad.map(String.init), hoja.edad)
        }
        XCTAssertEqual(alta(" Ana", "López ", "Ruiz").nacimiento, "1980-05-01"); XCTAssertEqual(alta("Ana", "López", "Ruiz").municipio, "Tonila")
    }

    // MARK: 2. De quién es el recibo

    func test2ElNombreSoloSaleSiLaFichaEstaEnElTelefono() async throws {
        let s = try telefono()
        servidor.restaurar(try await subeEnfermeria(s).respaldo)
        try await s.sincronizar()
        try s.borrarSincronizado()
        let r = try XCTUnwrap(s.perdidos.first)
        XCTAssertNil(s.nombre(de: r))
        try await s.prepararJornada(comunidad: "Prueba")
        XCTAssertEqual(s.nombre(de: r), "María Zacarías")
    }

    /// `almacen-v3.store` lo escribió el código de 89fa451: una ficha, una visita por mandar y dos recibos con nombre y tipo,
    /// uno de una paciente que no está en el teléfono.
    func test2LosRecibosDeLaVersion3PierdenElNombreYNoSePierden() async throws {
        let carpeta = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString), url = carpeta.appending(path: "default.store")
        try FileManager.default.createDirectory(at: carpeta, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: carpeta) }
        try FileManager.default.copyItem(at: try XCTUnwrap(Bundle(for: Self.self).url(forResource: "almacen-v3", withExtension: "store")), to: url)
        XCTAssertNotNil(try Data(contentsOf: url).range(of: Data("Domitila".utf8)), "la prueba parte de un archivo que sí lo traía")
        let almacen = Almacen(url: url), s = try telefono(try XCTUnwrap(almacen.contenedor, almacen.falla ?? ""))
        XCTAssertEqual(s.pendientes, 1)
        XCTAssertEqual(try recibos(s).sorted { $0.id < $1.id }.map { [$0.id, $0.pacienteId, "\($0.falta)", "\($0.porRevisar)", $0.capturo ?? "-", $0.subio ?? "-"] },
                       [["e-falta", "p-2", "true", "false", "-", "-"], ["e-revisar", "p-1", "false", "true", "-", "-"]])
        for f in try FileManager.default.contentsOfDirectory(at: carpeta, includingPropertiesForKeys: nil) where !f.hasDirectoryPath {
            XCTAssertNil(try Data(contentsOf: f).range(of: Data("Domitila".utf8)), "queda en \(f.lastPathComponent)")
        }
        XCTAssertTrue(s.perdidos.isEmpty, "no se sabe de qué cuenta eran")
        entra("coord", .coordinadora)
        XCTAssertEqual(s.perdidos.map(\.id), ["e-falta"])
    }

    func test2MientrasFalteComprobarSeVePeroNoSeQuita() async throws {
        let s = try telefono()
        let respaldo = try await subeEnfermeria(s).respaldo
        servidor.restaurar(respaldo)
        try await s.sincronizar()
        let r = try XCTUnwrap(s.perdidos.first)
        // Otro respaldo, y esta vez no se puede preguntar.
        servidor.restaurar(respaldo)
        servidor.estorbo = { ruta, codigo, cuerpo in ruta.hasPrefix("pacientes/") ? (503, "{}") : (codigo, cuerpo) }
        try await s.sincronizar()
        XCTAssertEqual(s.perdidos.map(\.porRevisar), [true])
        XCTAssertThrowsError(try s.darPorVisto(r)) { XCTAssertEqual($0 as? ErrorSync, .faltaComprobar) }
        XCTAssertEqual(try recibos(s).count, 1)
    }

    func test2OtraCuentaNiLoVeNiLoQuita() async throws {
        let s = try telefono()
        servidor.restaurar(try await subeEnfermeria(s).respaldo)
        try await s.sincronizar()
        let r = try XCTUnwrap(s.perdidos.first)
        for (login, rol) in [("enf-2", Rol.enfermeria), ("medica-2", .medico), ("", .coordinadora)] {
            entra(login, rol)
            XCTAssertTrue(s.perdidos.isEmpty, login)
            XCTAssertThrowsError(try s.darPorVisto(r), login)
            XCTAssertEqual(try recibos(s).count, 1, login)
        }
        for (login, rol) in [("medica-1", Rol.medico), ("enf-1", .enfermeria), ("coord", .coordinadora)] {
            entra(login, rol)
            XCTAssertEqual(s.perdidos.count, 1, login)
        }
        try s.darPorVisto(r)
        XCTAssertTrue(try recibos(s).isEmpty)
    }

    func test2SiOtraCuentaLoDescubreNoSeLeAvisa() async throws {
        let s = try telefono()
        let respaldo = try await subeEnfermeria(s).respaldo
        entra("enf-2", .enfermeria)
        try s.borrarSincronizado()
        servidor.restaurar(respaldo)
        try await s.sincronizar()
        XCTAssertFalse(s.aviso?.contains("perder") == true, s.aviso ?? "")
        entra("medica-1", .medico)
        XCTAssertEqual(s.perdidos.count, 1)
    }

    func test2AlCambiarDeServidorSeBorranTodos() async throws {
        let s = try telefono()
        servidor.restaurar(try await subeEnfermeria(s).respaldo)
        try await s.sincronizar()
        XCTAssertEqual(try recibos(s).map(\.falta), [true])
        try s.cambiarServidor(a: URL(string: "https://otro.local/api")!)
        XCTAssertTrue(try recibos(s).isEmpty); XCTAssertTrue(s.perdidos.isEmpty)
    }

    // MARK: 3. El mismo id no es el mismo estudio

    func test3ElQueChocoNoSeDaPorRecuperadoPorqueExistaOtroConSuId() async throws {
        let s = try telefono()
        let (respaldo, ids) = try await subeEnfermeria(s, chocan: true)
        XCTAssertEqual(servidor.base.conflictos, 1)
        XCTAssertTrue(s.perdidos.isEmpty, "mientras no cambie la época no falta nada")
        servidor.restaurar(respaldo)
        for _ in 0..<2 { try await s.sincronizar() }
        XCTAssertEqual(enElServidor(ids[0])?["resultado"] as? String, "normal")
        XCTAssertEqual(s.perdidos.map(\.id), ids)
        try s.darPorVisto(try XCTUnwrap(s.perdidos.first))
        try await s.sincronizar()
        XCTAssertTrue(try recibos(s).isEmpty)
    }

    func test3ElAplicadoTieneQueEstarEnLaMismaPaciente() async throws {
        let s = try telefono()
        let (respaldo, ids) = try await subeEnfermeria(s)
        servidor.restaurar(respaldo)
        enServidor("p-2")
        servidor.base.registros[ids[0]] = ["_tipo": "estudio", "id": ids[0], "pacienteId": "p-2", "tipo": "papanicolaou", "fecha": "2026-11-21T10:00:00Z",
                                           "resultado": "normal", "registradoPor": "otra"]
        try await s.sincronizar()
        XCTAssertEqual(s.perdidos.map(\.id), ids)
    }

    // MARK: 4. Un error no detiene a los demás

    func test4UnaFichaQueFallaNoDetieneALasDemas() async throws {
        let s = try telefono()
        let (respaldo, ids) = try await subeEnfermeria(s, ["p-1", "p-2"])
        servidor.restaurar(respaldo)
        servidor.estorbo = { ruta, codigo, cuerpo in ruta == "pacientes/p-1" ? (503, "{}") : (codigo, cuerpo) }
        try await s.sincronizar()
        XCTAssertEqual(s.perdidos.map(\.id), [ids[1]])
        XCTAssertNotNil(s.fallaDecisiones)
        XCTAssertEqual(try recibos(s).first { $0.id == ids[0] }?.porRevisar, true)
        servidor.estorbo = nil
        try await s.sincronizar()
        XCTAssertEqual(Set(s.perdidos.map(\.id)), Set(ids))
    }

    // MARK: 5. Volver a dictar

    func test5SiAlguienTocoLaNotaElDictadoNuevoSeAgrega() {
        var c = CapturaEstudio()
        c.aplicar(EstudioLeido(nota: "lesión palpable"), de: .dictado)
        c.nota = "sin lesión palpable\nlesión palpable"
        c.aplicar(EstudioLeido(nota: "control anual"), de: .dictado)
        XCTAssertEqual(c.nota, "sin lesión palpable\nlesión palpable\ncontrol anual")
        XCTAssertFalse(c.porRevisar.isEmpty)
    }

    func test5SiNadieLaTocoSeSustituyeSoloLoDictado() {
        var c = CapturaEstudio()
        c.nota = "a mano"
        c.aplicar(EstudioLeido(nota: "de la hoja"), de: .foto)
        c.aplicar(EstudioLeido(nota: "a mano"), de: .dictado)
        c.aplicar(EstudioLeido(nota: "otra"), de: .dictado)
        XCTAssertEqual(c.nota, "a mano\nde la hoja\notra")
        XCTAssertEqual(c.porRevisar, [])
        c.terminarLectura(c.empezarLectura(), EstudioLeido(nota: "de otra hoja"))
        XCTAssertEqual(c.nota, "a mano\notra\nde otra hoja", "la hoja anterior no se queda aunque después se haya dictado")
    }

    // MARK: Extra. Un envío que tarda de más

    func testSiUnEnvioTardaElSiguienteMandaLaMitadYVuelveACrecer() async throws {
        enServidor("p-1")
        let s = try telefono()
        try await s.prepararJornada(comunidad: "Prueba")
        let p = try XCTUnwrap(try s.uniones.ficha("p-1"))
        for _ in 0..<9 { try s.repositorio.agregarEstudio(anormal, a: p) }   // con su visita, 10 registros
        let tamanos = { [servidor] in servidor.peticiones.filter { $0.ruta == "sync" }.map { ($0.cuerpo["eventos"] as? [Json])?.count ?? 0 } }
        servidor.estorbo = { ruta, codigo, cuerpo in ruta == "sync" ? (-1, "") : (codigo, cuerpo) }
        for _ in 0..<5 { do { try await s.sincronizar(); XCTFail("debió avisar") } catch { XCTAssertEqual(error as? ErrorSync, .tardo) } }
        XCTAssertEqual(tamanos(), [10, 5, 2, 1, 1], "un intento por vez, nunca menos de 1")
        XCTAssertEqual(s.pendientes, 10)
        servidor.estorbo = nil
        try await s.sincronizar()
        XCTAssertEqual(Array(tamanos().dropFirst(5)), [1, 2, 4, 3])
        XCTAssertEqual(s.pendientes, 0); XCTAssertEqual(servidor.base.conflictos, 0)
        XCTAssertEqual(servidor.base.registros.count, 10, "lo que sí había entrado no se duplica")
    }
}
