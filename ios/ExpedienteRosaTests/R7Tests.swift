import SwiftData
import XCTest
@testable import ExpedienteRosa

/// Los cuatro hallazgos de la séptima revisión independiente (el número va en cada prueba) y los dos campos nuevos del
/// contrato: `epoca` en `POST /sync` y `visto` en una corrección.
@MainActor
final class R7Tests: XCTestCase {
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
    private func almacen() throws -> ModelContainer {
        let c = try ModelContainer(for: Schema(Esquema.modelos), configurations: ModelConfiguration(isStoredInMemoryOnly: true))
        addTeardownBlock { _ = c }
        return c
    }
    private func telefono(_ c: ModelContainer? = nil) throws -> Sincronizador {
        let s = Sincronizador(contexto: try (c ?? almacen()).mainContext, api: servidor.cliente(), autor: "tel-prueba", vigilarRed: false)
        s.prepararAlVolver = false
        return s
    }
    private func enServidor(_ id: String = "p-1") {
        servidor.base.pacientes[id] = ["id": id, "folio": "ER-" + id, "nombre": "María", "apellidoPaterno": "Zacarías", "comunidad": "Prueba",
                                       "edad": 47, "edadEn": "2026-11-21", "consentimiento": "2026-11-21T10:00:00Z", "creadaPor": "enf",
                                       "creada": "2026-11-21T10:00:00Z", "version": 1]
    }
    private func corrigeOtro(_ campos: Json, _ id: String = "p-1") {
        servidor.base.pacientes[id]!.merge(campos) { $1 }
        servidor.base.pacientes[id]!["version"] = (servidor.base.pacientes[id]!["version"] as! Int) + 1
    }
    private func bajada(_ s: Sincronizador, _ id: String = "p-1") async throws -> Paciente {
        try await s.prepararJornada(comunidad: "Prueba")
        return try XCTUnwrap(try s.uniones.ficha(id))
    }
    private func recibos(_ s: Sincronizador) throws -> [ReciboEstudio] { try s.contexto.fetch(FetchDescriptor<ReciboEstudio>(sortBy: [SortDescriptor(\.pacienteId)])) }
    private func cola(_ s: Sincronizador) throws -> [EventoPendiente] {
        try s.contexto.fetch(FetchDescriptor<EventoPendiente>(sortBy: [SortDescriptor(\.creado)])).filter { $0.confirmadoEn == nil }
    }
    private func epoca(_ s: Sincronizador) throws -> String? { try s.contexto.fetch(FetchDescriptor<EstadoSync>()).first?.epoca }
    private var envios: [Json] { servidor.peticiones.filter { $0.ruta == "sync" }.map(\.cuerpo) }
    private func correcciones(_ envio: Json?) -> [Json] { (envio?["eventos"] as? [Json] ?? []).compactMap { $0["actualizacion"] as? Json } }
    private var fichasPedidas: [String] { servidor.peticiones.map(\.ruta).filter { $0.hasPrefix("pacientes/") }.map { String($0.dropFirst("pacientes/".count)) } }

    /// La médica captura un estudio en cada ficha y enfermería los sube: de cada uno queda un recibo.
    private func subeEnfermeria(_ s: Sincronizador, _ fichas: [String]) async throws -> ServidorContrato.Base {
        fichas.forEach { enServidor($0) }
        try await s.prepararJornada(comunidad: "Prueba")
        for f in fichas { try s.repositorio.agregarEstudio(anormal, a: try XCTUnwrap(try s.uniones.ficha(f))) }
        let respaldo = servidor.base
        entra("enf-1", .enfermeria)
        try s.borrarSincronizado()
        try await s.sincronizar()
        return respaldo
    }

    // MARK: Contrato. `epoca` en POST /sync

    func testElEnvioLlevaLaEpocaSoloSiYaSeConoce() async throws {
        let s = try telefono()   // no ha bajado nada: lo primero que hace es capturar
        for nombre in ["Primera", "Segunda"] {
            try s.repositorio.alta(NuevaPaciente(nombre: nombre, apellidoPaterno: "Ficticia", edad: 47, comunidad: "Prueba"), firma: .demo, texto: .demo)
            try await s.sincronizar()
        }
        XCTAssertEqual(envios.map { $0["epoca"] as? String }, [nil, "epoca-1"])
        XCTAssertFalse(envios[0].keys.contains("epoca"), "sin conocerla no va, ni como null")
    }

    func testSiLaBaseEsOtraSeVuelveAMandarLoConfirmadoYLuegoLoPendiente() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s), respaldo = servidor.base
        try s.repositorio.actualizar(p, campos: ["edad": 48])
        try await s.sincronizar()
        try s.repositorio.actualizar(p, campos: ["nombre": "Marina"])
        servidor.restaurar(respaldo)
        let hechas = servidor.peticiones.count
        try await s.sincronizar()
        XCTAssertEqual(servidor.peticiones[hechas].ruta, "sync", "no hace falta preguntar antes")
        XCTAssertEqual(envios.dropFirst().map { $0["epoca"] as? String }, ["epoca-1", "epoca-1-r", "epoca-1-r"])
        XCTAssertEqual(envios.dropFirst().map { self.correcciones($0).map { ($0["campos"] as! Json).keys.sorted() } }, [[["nombre"]], [["edad", "edadEn"]], [["nombre"]]])
        XCTAssertEqual(servidor.base.conflictos, 0); XCTAssertEqual(s.pendientes, 0); XCTAssertNil(s.fallaEnvio)
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["version"] as? Int, 3)
        XCTAssertNotNil(s.aviso)
    }

    /// Una corrección que se rechazó y se arregló después es más vieja que otra que ya había entrado.
    func testLoConfirmadoVaAntesAunqueLoPendienteSeCapturaraPrimero() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s), respaldo = servidor.base
        servidor.rechazar = { ev in ((ev["actualizacion"] as? Json)?["campos"] as? Json)?["edad"] as? Int == 48 ? ("dato-invalido:actualizacion.campos.edad", false) : nil }
        try s.repositorio.actualizar(p, campos: ["edad": 48])
        try await s.sincronizar()
        entra("enf-1", .enfermeria)
        try s.repositorio.actualizar(p, campos: ["municipio": "Tonila"])
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["municipio"] as? String, "Tonila")
        entra("medica-1", .medico)
        try s.repositorio.actualizar(p, campos: ["edad": 49])
        XCTAssertEqual(s.pendientes, 1)

        servidor.restaurar(respaldo)
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["municipio"] as? String, "Tonila", "lo que ya se había aceptado no choca con lo que venía después")
        XCTAssertEqual(s.pendientes, 0)
    }

    func testUn409SinEpocaEsUnErrorCualquiera() async throws {
        enServidor()
        let s = try telefono()
        try s.repositorio.registrarVisita(try await bajada(s))
        try await s.sincronizar()
        try s.repositorio.actualizar(try XCTUnwrap(try s.uniones.ficha("p-1")), campos: ["edad": 48])
        for cuerpo in [#"{"error":"no"}"#, #"{"error":"no","epoca":""}"#, "no"] {
            let antes = envios.count
            servidor.estorbo = { ruta, codigo, salida in ruta == "sync" ? (409, cuerpo) : (codigo, salida) }
            do { try await s.sincronizar(); XCTFail("debió avisar") } catch { XCTAssertEqual(error as? ErrorSync, .rechazado(409, cuerpo)) }
            XCTAssertEqual(envios.count - antes, 1)
            XCTAssertEqual(s.pendientes, 1); XCTAssertEqual(try epoca(s), "epoca-1"); XCTAssertNil(s.aviso)
        }
    }

    func testSiLaBaseNoDejaDeCambiarSeDejaParaDespues() async throws {
        enServidor()
        let s = try telefono()
        try s.repositorio.registrarVisita(try await bajada(s))
        try await s.sincronizar()
        try s.repositorio.actualizar(try XCTUnwrap(try s.uniones.ficha("p-1")), campos: ["edad": 48])
        let antes = envios.count
        servidor.estorbo = { ruta, codigo, salida in ruta == "sync" ? (409, #"{"error":"otra","epoca":"\#(UUID().uuidString)"}"#) : (codigo, salida) }
        do { try await s.sincronizar(); XCTFail("debió avisar") } catch {}
        XCTAssertEqual(envios.count - antes, 3)
        XCTAssertNotNil(s.fallaEnvio); XCTAssertEqual(s.pendientes, 2, "la visita, que ya había salido, y la corrección")
        servidor.estorbo = nil
        try await s.sincronizar()
        XCTAssertEqual(s.pendientes, 0); XCTAssertEqual(servidor.base.conflictos, 0)
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["edad"] as? Int, 48)
    }

    // MARK: Contrato. `visto` en una corrección

    func testLaCorreccionDiceQueSeVeiaYNoSeRecalcula() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s)
        try s.repositorio.actualizar(p, campos: ["edad": 48, "municipio": "Tonila"])
        try s.repositorio.actualizar(p, campos: ["edad": 49, "nombre": "Marina"])
        entra("enf-1", .enfermeria)
        try s.repositorio.actualizar(p, campos: ["nombre": "Mariana"])
        try await s.sincronizar()
        let vistos = envios.flatMap { self.correcciones($0) }.map { $0["visto"] as? NSDictionary }
        XCTAssertEqual(vistos, [["edad": 47, "edadEn": "2026-11-21", "municipio": NSNull(), "nombre": "María"], ["nombre": "Marina"]])
        XCTAssertEqual(servidor.base.conflictos, 0); XCTAssertEqual(s.pendientes, 0)
    }

    /// Con «Editar datos» abierto bajó otro valor: cuenta el que la persona tenía a la vista.
    func testLoVistoEsLoQueHabiaAlAbrirElFormulario() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s)
        var datos = EdicionDatos(p)
        datos.nombre = "María Elena"
        corrigeOtro(["nombre": "Mariana"])
        _ = try await bajada(s)
        try s.repositorio.actualizar(p, campos: datos.cambios, desde: datos)
        XCTAssertEqual(try cola(s).first?.dto?.actualizacion?.visto, ["nombre": "María"])
    }

    func testLoQueYaEstabaEnColaSinVistoSeMandaIgual() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s)
        s.contexto.insert(EventoPendiente(llave: "k-vieja", tipo: "actualizacion",
                                          payload: Data(#"{"pacienteId":"p-1","campos":{"municipio":"Tonila"},"versionBase":1,"autor":"medica-1"}"#.utf8),
                                          creado: .now.addingTimeInterval(-60)))
        try XCTUnwrap(try cola(s).first).login = "medica-1"
        p.municipio = "Tonila"
        try s.contexto.save()
        try s.repositorio.actualizar(p, campos: ["municipio": "Tuxpan"])
        try await s.sincronizar()
        let eventos = envios.flatMap { $0["eventos"] as? [Json] ?? [] }
        XCTAssertEqual(eventos.first?["llave"] as? String, "k-vieja")
        XCTAssertEqual(eventos.first?["actualizacion"] as? NSDictionary, ["pacienteId": "p-1", "campos": ["municipio": "Tonila"], "versionBase": 1, "autor": "medica-1"])
        XCTAssertEqual((eventos.last?["actualizacion"] as? Json)?["visto"] as? NSDictionary, ["municipio": "Tonila"], "la nueva va aparte, con lo suyo")
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["municipio"] as? String, "Tuxpan"); XCTAssertEqual(servidor.base.conflictos, 0)
    }

    /// Una que no se aceptó sí se corrige ahí mismo: si fuera aparte, la mala se quedaría atorada.
    func testUnaRechazadaSinVistoSeCorrigeEnSuLugar() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s)
        let ev = EventoPendiente(tipo: "actualizacion", payload: Data(#"{"pacienteId":"p-1","campos":{"municipio":"?"},"versionBase":1,"autor":"medica-1"}"#.utf8))
        ev.login = "medica-1"; ev.motivo = "dato-invalido:actualizacion.campos.municipio"
        s.contexto.insert(ev)
        try s.contexto.save()
        try s.repositorio.actualizar(p, campos: ["municipio": "Tonila"])
        XCTAssertEqual(try cola(s).count, 1)
        XCTAssertNil(try cola(s).first?.dto?.actualizacion?.visto, "de lo que se veía antes no se sabe: no se inventa")
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["municipio"] as? String, "Tonila")
    }

    func testUnaFechaQueNoExisteNoSeGuarda() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s)
        XCTAssertThrowsError(try s.repositorio.actualizar(p, campos: ["nacimiento": "1975-02-31"]))
        XCTAssertThrowsError(try s.repositorio.actualizar(p, campos: ["nacimiento": "28-02-1975"]))
        XCTAssertTrue(try cola(s).isEmpty)
        try s.repositorio.actualizar(p, campos: ["nacimiento": "1976-02-29"])
        XCTAssertEqual(p.nacimiento, "1976-02-29")
    }

    /// La segunda se hizo viendo un valor que el servidor nunca aceptó: no entra sola, la decide coordinación.
    func testSobreUnaQueNoSeAceptoDecideCoordinacion() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s)
        try s.repositorio.actualizar(p, campos: ["comunidad": "B"])
        entra("medica-2", .medico)
        try s.repositorio.actualizar(p, campos: ["comunidad": "C"])
        servidor.rechazar = { ev in ((ev["actualizacion"] as? Json)?["campos"] as? Json)?["comunidad"] as? String == "B" ? ("dato-invalido:actualizacion.campos.comunidad", false) : nil }
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.conflictos, 1); XCTAssertEqual(servidor.base.pacientes["p-1"]?["comunidad"] as? String, "Prueba")
        XCTAssertEqual(s.rechazados.count, 1)
        try s.descartar(try XCTUnwrap(s.rechazados.first).id)
        XCTAssertEqual(p.comunidad, "Prueba", "lo que hay en el servidor")
    }

    /// Tras restaurar, la versión 2 ya es otra: la corrección hecha sobre la anterior no la pisa aunque coincida el número.
    func testTrasRestaurarLaMismaVersionPuedeSerOtraHistoria() async throws {
        enServidor()
        let respaldo = servidor.base, a = try telefono(), b = try telefono()
        corrigeOtro(["edad": 48])
        let enB = try await bajada(b)
        try await b.sincronizar()
        XCTAssertEqual(enB.version, 2)
        try b.repositorio.actualizar(enB, campos: ["edad": 49])

        servidor.restaurar(respaldo)
        let enA = try await bajada(a)
        try a.repositorio.actualizar(enA, campos: ["edad": 60])
        try await a.sincronizar()
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["version"] as? Int, 2, "la misma que conoce el otro teléfono")

        try await b.sincronizar()
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["edad"] as? Int, 60, "no se pisa lo de A")
        XCTAssertEqual(servidor.base.conflictos, 1); XCTAssertEqual(b.pendientes, 0)
        XCTAssertEqual(enB.edad, 60, "B se queda con lo que hay en el servidor")
    }

    // MARK: 1. La nota de la hoja equivocada

    func test1LaNotaDeLaHojaEquivocadaSeAvisaAunqueSeHayaEditadoYDictado() {
        var c = CapturaEstudio()
        c.terminarLectura(c.empezarLectura(), EstudioLeido(nota: "lesión palpable"))
        c.nota += "\ndolor desde hace tres meses"
        c.aplicar(EstudioLeido(nota: "mastografía normal"), de: .dictado)
        XCTAssertEqual(c.porRevisar, [], "de la hoja no ha cambiado nada")
        c.terminarLectura(c.empezarLectura(), EstudioLeido(tipo: .mastografia))
        XCTAssertEqual(c.nota, "lesión palpable\ndolor desde hace tres meses\nmastografía normal", "nada se borra solo")
        XCTAssertTrue(c.porRevisar.contains { $0.contains("lectura anterior") }, "\(c.porRevisar)")
        // Sigue ahí aunque se toque otra cosa, y si se lee una tercera hoja.
        c.elegir(tipo: .papanicolaou); c.elegir(resultado: .normal); c.elegir(conducta: nil)
        XCTAssertTrue(c.porRevisar.contains { $0.contains("lectura anterior") }, "\(c.porRevisar)")
        c.terminarLectura(c.empezarLectura(), nil)
        XCTAssertTrue(c.porRevisar.contains { $0.contains("lectura anterior") }, "\(c.porRevisar)")
        c.nota = ""
        XCTAssertEqual(c.porRevisar, [], "ya no hay nota")
        c.aplicar(EstudioLeido(nota: "otra"), de: .foto)
        XCTAssertEqual(c.nota, "otra"); XCTAssertEqual(c.porRevisar, [])
    }

    func test1ElDictadoAnteriorTambienSeAvisa() {
        var c = CapturaEstudio()
        c.aplicar(EstudioLeido(nota: "lesión palpable"), de: .dictado)
        c.nota += " derecha"
        c.terminarLectura(c.empezarLectura(), EstudioLeido(nota: "de la hoja"))
        XCTAssertEqual(c.porRevisar, [])
        c.aplicar(EstudioLeido(resultado: .normal), de: .dictado)
        XCTAssertEqual(c.nota, "lesión palpable derecha\nde la hoja")
        XCTAssertTrue(c.porRevisar.contains { $0.contains("lectura anterior") }, "\(c.porRevisar)")
    }

    // MARK: 2. El folio del recibo

    func test2SiElRespaldoTampocoTraeElAltaElFolioDistingueALasPacientes() async throws {
        let s = try telefono()
        var folios: Set<String> = []
        for nombre in ["Domitila", "Eufrosina"] {
            let p = try s.repositorio.alta(NuevaPaciente(nombre: nombre, apellidoPaterno: "Ficticia", edad: 50, comunidad: "Prueba"), firma: .demo, texto: .demo)
            folios.insert(p.folio)
            try s.repositorio.agregarEstudio(anormal, a: p)
        }
        entra("enf-1", .enfermeria)
        try await s.sincronizar()
        try s.borrarSincronizado()
        servidor.restaurar(.init())
        try await s.sincronizar()
        XCTAssertEqual(s.perdidos.count, 2)
        XCTAssertEqual(s.perdidos.compactMap { s.nombre(de: $0) }, [])
        XCTAssertEqual(Set(s.perdidos.compactMap(\.folio)), folios)
    }

    /// `almacen-v4.store` lo escribió el código de f63d5bb: una ficha, un recibo suyo, otro de una paciente que no está en
    /// el teléfono y una corrección por mandar.
    func test2ElReciboViejoSeCompletaCuandoSuFichaEstaEnElTelefono() async throws {
        let carpeta = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString), url = carpeta.appending(path: "default.store")
        try FileManager.default.createDirectory(at: carpeta, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: carpeta) }
        try FileManager.default.copyItem(at: try XCTUnwrap(Bundle(for: Self.self).url(forResource: "almacen-v4", withExtension: "store")), to: url)
        let almacen = Almacen(url: url), s = try telefono(try XCTUnwrap(almacen.contenedor, almacen.falla ?? ""))
        XCTAssertEqual(try recibos(s).map(\.folio), ["ER-AAAAAA", nil])
        XCTAssertEqual(s.perdidos.count, 2)
        XCTAssertEqual(try cola(s).map(\.turno), [1])
        XCTAssertNil(try cola(s).first?.dto?.actualizacion?.visto)
        enServidor("p-2")
        try await s.prepararJornada(comunidad: "Prueba")
        XCTAssertEqual(try recibos(s).map(\.folio), ["ER-AAAAAA", "ER-p-2"])
    }

    // MARK: 3. Otra restauración no esconde lo que ya se sabía

    func test3UnaPerdidaComprobadaSeSigueViendoHastaQueAparece() async throws {
        let c = try almacen(), s = try telefono(c)
        let respaldo = try await subeEnfermeria(s, ["p-1"]), completa = servidor.base
        servidor.restaurar(respaldo)
        try await s.sincronizar()
        servidor.restaurar(respaldo)
        servidor.estorbo = { ruta, codigo, cuerpo in ruta.hasPrefix("pacientes/") ? (503, "{}") : (codigo, cuerpo) }
        try await s.sincronizar()
        XCTAssertEqual(s.perdidos.map(\.porRevisar), [true])
        let otra = try telefono(c)
        let r = try XCTUnwrap(otra.perdidos.first, "también al volver a abrir la app sin señal")
        XCTAssertThrowsError(try otra.darPorVisto(r))
        XCTAssertEqual(try recibos(otra).count, 1)
        servidor.estorbo = nil
        servidor.restaurar(completa)
        try await otra.sincronizar()
        XCTAssertTrue(otra.perdidos.isEmpty)
    }

    /// «Registra los N» manda a capturar de nuevo: solo cuenta lo que ya se comprobó que falta.
    func test3SoloSeCuentanJuntosLosQueYaSeComproboQueFaltan() throws {
        let c = try almacen(), dia = Date.now
        for (id, porRevisar, enConflicto) in [("e-1", false, false), ("e-2", true, false), ("e-3", false, true), ("e-4", false, false)] {
            let r = ReciboEstudio(id: id, pacienteId: "p-1", folio: "ER-p-1", fecha: dia, capturo: "medica-1", subio: nil, enConflicto: enConflicto)
            r.falta = true; r.porRevisar = porRevisar
            c.mainContext.insert(r)
        }
        try c.mainContext.save()
        let s = try telefono(c)
        XCTAssertEqual(s.perdidos.count, 4)
        XCTAssertEqual(Dictionary(uniqueKeysWithValues: s.perdidos.map { ($0.id, s.delMismoDia(que: $0)) }), ["e-1": 2, "e-2": 0, "e-3": 0, "e-4": 2])
    }

    // MARK: 4. El servidor no contesta

    func test4SiElServidorNoContestaSeDejaLaPasadaYLaSiguienteEmpiezaPorOtro() async throws {
        for codigo in [-1, -2] {   // tiempo agotado, sin conexión
            entra("medica-1", .medico)
            servidor = ServidorContrato()
            let c = try almacen(), fichas = ["p-1", "p-2", "p-3"]
            let respaldo = try await subeEnfermeria(try telefono(c), fichas)
            servidor.restaurar(respaldo)
            servidor.estorbo = { ruta, antes, cuerpo in ruta.hasPrefix("pacientes/") ? (codigo, "") : (antes, cuerpo) }
            for n in 1...3 {
                try await telefono(c).sincronizar()   // como si la app se cerrara entre una y otra
                XCTAssertEqual(fichasPedidas.count, n, "una espera por pasada")
            }
            XCTAssertEqual(Set(fichasPedidas), Set(fichas))
            servidor.estorbo = nil
            let s = try telefono(c)
            try await s.sincronizar()
            XCTAssertEqual(Set(s.perdidos.map(\.pacienteId)), Set(fichas))
        }
    }

    func test4UnaRespuestaQueNoSeEntiendeDeUnaFichaNoDetieneALasDemas() async throws {
        let s = try telefono()
        servidor.restaurar(try await subeEnfermeria(s, ["p-1", "p-2", "p-3"]))
        servidor.estorbo = { ruta, codigo, cuerpo in ruta == "pacientes/p-1" ? (200, #"{"id":"p-1"}"#) : (codigo, cuerpo) }
        try await s.sincronizar()
        XCTAssertEqual(Set(s.perdidos.map(\.pacienteId)), ["p-2", "p-3"])
        XCTAssertNotNil(s.fallaDecisiones)
    }
}
