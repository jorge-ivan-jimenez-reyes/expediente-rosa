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

    // MARK: 1. Enfermería sube lo que capturó un médico

    func test01EnfermeriaNoSeQuedaConLoClinicoQueCapturoElMedico() async throws {
        enServidor()
        let s = try telefono()
        try s.repositorio.agregarEstudio(anormal, a: try await bajada(s))
        entra("enf-1", .enfermeria)
        try s.borrarSincronizado()
        XCTAssertEqual(try estudios(s).first?.resultado, .anormal, "sin confirmar no se pierde nada")
        // Así recorta el servidor lo que baja enfermería.
        servidor.estorbo = Self.recortado
        try await s.prepararJornada(comunidad: "Prueba")
        try await s.sincronizar()
        XCTAssertEqual(registros("estudio").first?["resultado"] as? String, "anormal", "al servidor llegó completo")
        try await s.prepararJornada(comunidad: "Prueba")

        let e = try XCTUnwrap(try estudios(s).first)
        XCTAssertEqual(e.resultado, .pendiente)
        XCTAssertNil(e.nota); XCTAssertNil(e.clasificacion); XCTAssertNil(e.conducta); XCTAssertNil(e.interpretadoPor); XCTAssertNil(e.interpretadoEn)
        XCTAssertFalse(try eventos(s).contains { String(decoding: $0.payload, as: UTF8.self).contains("HSIL") })
        XCTAssertEqual(try eventos(s).map(\.tipo), ["visita"], "lo que no es clínico sí se guarda 7 días")
    }

    private nonisolated static func recortado(_ ruta: String, _ codigo: Int, _ cuerpo: String) -> (Int, String) {
        guard ruta == "pacientes", var lista = try? JSONSerialization.jsonObject(with: Data(cuerpo.utf8)) as? [Json] else { return (codigo, cuerpo) }
        for i in lista.indices {
            lista[i]["estudios"] = (lista[i]["estudios"] as? [Json] ?? []).map { e in
                e.filter { !["resultado", "nota", "clasificacion", "conducta"].contains($0.key) }
            }
        }
        return (codigo, ServidorContrato.texto(lista))
    }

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

    // MARK: 5. Corregir mientras la anterior va en camino

    func test05LaCorreccionQueYaSalioNoSeToca() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s), respaldo = servidor.base
        try s.repositorio.actualizar(p, campos: ["edad": 48])
        servidor.estorbo = { ruta, codigo, cuerpo in ruta == "sync" ? (503, "{}") : (codigo, cuerpo) }   // llegó, pero la respuesta se perdió
        _ = try? await s.sincronizar()
        servidor.estorbo = nil
        try s.repositorio.actualizar(p, campos: ["nombre": "Marina"])
        XCTAssertEqual(try correcciones(s).map { Set($0.campos.keys) }, [["edad", "edadEn"], ["nombre"]])
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.conflictos, 0)
        XCTAssertEqual(try eventos(s).count { $0.confirmadoEn != nil }, 2)

        servidor.restaurar(respaldo)
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.conflictos, 0)
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["nombre"] as? String, "Marina")
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["edad"] as? Int, 48)
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["version"] as? Int, 3)
    }

    // MARK: 6 y 7. Quién lo hizo

    func test06DosCuentasConElMismoNombreSonDosPersonas() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s)
        entra("enf-1", .enfermeria, nombre: "Rocío Hernández")
        try s.repositorio.actualizar(p, campos: ["edad": 48])
        entra("enf-2", .enfermeria, nombre: "Rocío Hernández")
        try s.repositorio.actualizar(p, campos: ["municipio": "Tonila"])
        XCTAssertEqual(try correcciones(s).count, 2)
    }

    func test07ElEstudioQuedaANombreDeQuienLoCorrige() async throws {
        enServidor()
        let s = try telefono()
        entra("med-a", .medico, nombre: "Ana")
        try s.repositorio.agregarEstudio(anormal, a: try await bajada(s))
        servidor.rechazar = { $0["tipo"] as? String == "estudio" ? ("dato-invalido:estudio.nota", false) : nil }
        try await s.sincronizar()
        entra("med-b", .medico, nombre: "Berta")
        let llave = try XCTUnwrap(s.rechazados.first).id
        try s.repositorio.corregirEstudio(llave, NuevoEstudio(tipo: .papanicolaou, resultado: .normal, clasificacion: "Bethesda: NILM"))
        XCTAssertEqual(try estudios(s).first?.interpretadoPor, "Berta (Médico)")
        servidor.rechazar = nil
        try await s.sincronizar()
        XCTAssertEqual(registros("estudio").first?["registradoPor"] as? String, "Berta (Médico)")
        let original = try XCTUnwrap(try eventos(s).first { $0.tipo == "estudio" }?.original)
        let e = try JSONDecoder().decode(EstudioDTO.self, from: original)
        XCTAssertEqual(e.registradoPor, "Ana (Médico)"); XCTAssertEqual(e.clasificacion, "Bethesda: HSIL")
    }

    /// Quien subió la cola no es quien estaba al llegar la respuesta: a la cuenta nueva no se le apunta nada.
    func test07SiEntraOtraPersonaMientrasSeMandaSeVuelveAMandar() async throws {
        enServidor()
        let s = try telefono()
        try s.repositorio.actualizar(try await bajada(s), campos: ["edad": 48])
        let token = Token()
        s.api.token = { token.valor }
        servidor.estorbo = { [token] ruta, codigo, cuerpo in if ruta == "sync" { token.valor = "otra" }; return (codigo, cuerpo) }
        do { _ = try await s.sincronizar(); XCTFail("debió avisar") } catch {}
        XCTAssertEqual(s.pendientes, 1)
        servidor.estorbo = nil
        let r = try await s.sincronizar()
        XCTAssertEqual(r.repetidos, 1)
        XCTAssertEqual(s.pendientes, 0)
    }
    private final class Token: @unchecked Sendable { var valor = "t" }

    // MARK: 8 y 9. Descartar

    func test08DescartarUnaCorreccionRegresaLoQueHabia() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s)
        try s.repositorio.actualizar(p, campos: ["comunidad": "Otra", "municipio": "Tonila"])
        servidor.rechazar = { _ in ("dato-invalido:actualizacion.campos.comunidad", false) }
        try await s.sincronizar()
        try s.descartar(try XCTUnwrap(s.rechazados.first).id)
        XCTAssertEqual(p.comunidad, "Prueba"); XCTAssertNil(p.municipio)
    }

    func test08UnConflictoRegresaLoQueHabia() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s)
        try s.repositorio.actualizar(p, campos: ["comunidad": "Otra"])
        servidor.base.pacientes["p-1"]?["version"] = 5
        servidor.estorbo = { ruta, codigo, cuerpo in ruta == "pacientes" ? (503, "{}") : (codigo, cuerpo) }   // no se puede volver a bajar
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.conflictos, 1)
        XCTAssertEqual(p.comunidad, "Prueba")
    }

    func test09UnaVisitaConEstudiosNoSeDescarta() async throws {
        enServidor()
        let s = try telefono()
        try s.repositorio.agregarEstudio(anormal, a: try await bajada(s))
        servidor.rechazar = { $0["tipo"] as? String == "visita" ? ("dato-invalido:visita.motivo", false) : nil }
        try await s.sincronizar()
        XCTAssertThrowsError(try s.descartar(try XCTUnwrap(s.rechazados.first).id))
        let visitas = try s.contexto.fetch(FetchDescriptor<Visita>())
        XCTAssertEqual(visitas.map(\.id), [try estudios(s).first?.visitaId])
    }

    // MARK: 10, 11 y 12. Uniones y época

    func test10LoCapturadoEnUnaFichaUnidaPuedeRegresar() async throws {
        enServidor("p-a"); enServidor("p-b")
        let s = try telefono()
        let abierta = try await bajada(s, "p-b")
        servidor.unir("p-b", en: "p-a")
        try await s.sincronizar()
        try s.repositorio.agregarEstudio(anormal, a: abierta)
        let e = try XCTUnwrap(try estudios(s).first)
        XCTAssertEqual(e.pacienteId, "p-a", "se ve en la viva")
        XCTAssertEqual(e.fichaOriginal, "p-b")
        XCTAssertEqual(try eventos(s).compactMap { $0.dto?.pacienteId }, ["p-b", "p-b"], "viajan con la que se abrió")
        try await s.sincronizar()
        XCTAssertEqual(Set(registros("estudio").map { $0["fichaOriginal"] as? String }), ["p-b"])
        XCTAssertTrue(try s.uniones.separar("p-a", "p-b"))
        XCTAssertEqual(e.pacienteId, "p-b")
        XCTAssertEqual(try s.contexto.fetch(FetchDescriptor<Visita>()).map(\.pacienteId), ["p-b"])
    }

    func test11LaSeparacionSeRecuerdaAlVolverAAbrir() async throws {
        enServidor("p-a"); enServidor("p-b")
        let c = try ModelContainer(for: Schema(Esquema.modelos), configurations: ModelConfiguration(isStoredInMemoryOnly: true))
        let s = try telefono(c)
        servidor.separar("p-a", "p-b")
        try await s.sincronizar()
        XCTAssertTrue(s.paresDecididos.contains(["p-a", "p-b"]))
        XCTAssertTrue(try telefono(c).paresDecididos.contains(["p-a", "p-b"]))
    }

    func test12SiElCambioDeEpocaFallaSeRepiteCompleto() async throws {
        enServidor("p-a"); enServidor("p-b")
        let url = try carpeta(), almacen = Almacen(url: url)
        let s = try telefono(try XCTUnwrap(almacen.contenedor))
        servidor.unir("p-b", en: "p-a")
        try await s.sincronizar()
        let respaldo = servidor.base
        servidor.restaurar(respaldo)
        try sql("ALTER TABLE ZPACIENTE RENAME TO ZGUARDADA", en: url)
        try await s.sincronizar()
        XCTAssertNotNil(s.fallaDecisiones)
        XCTAssertEqual(try s.contexto.fetch(FetchDescriptor<EstadoSync>()).first?.epoca, "epoca-1", "nada quedó a medias")
        try sql("ALTER TABLE ZGUARDADA RENAME TO ZPACIENTE", en: url)
        try await s.sincronizar()
        XCTAssertNil(s.fallaDecisiones)
        XCTAssertEqual(try s.contexto.fetch(FetchDescriptor<EstadoSync>()).first?.epoca, "epoca-1-r")
        XCTAssertNotNil(s.aviso)
    }

    private func sql(_ orden: String, en url: URL) throws {
        var db: OpaquePointer?
        defer { sqlite3_close(db) }
        XCTAssertEqual(sqlite3_open(url.path, &db), SQLITE_OK)
        XCTAssertEqual(sqlite3_exec(db, "PRAGMA legacy_alter_table=ON; " + orden, nil, nil, nil), SQLITE_OK, String(cString: sqlite3_errmsg(db)))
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

    // MARK: 15. Migración

    /// Las dos formas que tuvo la versión 2 abren, con lo que tenían y con la cola completa.
    func test15LaVersion2AbreConYSinFirmaGuardada() throws {
        func llena<P: PersistentModel>(_ v: any VersionedSchema.Type, _ p: P) throws -> Almacen {
            let url = try carpeta()
            try autoreleasepool {
                let c = try ModelContainer(for: Schema(versionedSchema: v), configurations: ModelConfiguration(url: url))
                c.mainContext.insert(p)
                c.mainContext.insert(EsquemaV2.EventoPendiente(llave: "k-1", tipo: "visita", payload: Data("{}".utf8), creado: .now))
                let e = EsquemaV2.EstadoSync()
                e.cursor = "7-0"
                c.mainContext.insert(e)
                try c.mainContext.save()
            }
            return Almacen(url: url)
        }
        let sin = EsquemaV2.Paciente(id: "p-1", folio: "ER-A", nombre: "Ana", apellidoPaterno: "Ficticia", comunidad: "Prueba", creadaPor: "enf", creada: .now)
        sin.idExterno = "X-9"
        let con = EsquemaV2ConFirma.Paciente(id: "p-1", folio: "ER-A", nombre: "Ana", apellidoPaterno: "Ficticia", comunidad: "Prueba", creadaPor: "enf", creada: .now)
        con.idExterno = "X-9"; con.firmaGuardada = true
        for (almacen, firma) in [(try llena(EsquemaV2.self, sin), Bool?.none), (try llena(EsquemaV2ConFirma.self, con), true)] {
            let ctx = try XCTUnwrap(almacen.contenedor, almacen.falla ?? "").mainContext
            let p = try XCTUnwrap(try ctx.fetch(FetchDescriptor<Paciente>()).first)
            XCTAssertEqual(p.idExterno, "X-9"); XCTAssertEqual(p.firmaGuardada, firma)
            let ev = try XCTUnwrap(try ctx.fetch(FetchDescriptor<EventoPendiente>()).first)
            XCTAssertEqual(ev.llave, "k-1"); XCTAssertFalse(ev.enviado); XCTAssertNil(ev.login)
            XCTAssertEqual(try ctx.fetch(FetchDescriptor<EstadoSync>()).first?.cursor, "7-0")
        }
    }

    func test15LaEdadCorregidaAntesDeActualizarNoEnvejece() throws {
        let c = try ModelContainer(for: Schema(Esquema.modelos), configurations: ModelConfiguration(isStoredInMemoryOnly: true))
        let hace6 = Calendar.current.date(byAdding: .year, value: -6, to: .now)!
        c.mainContext.insert(Paciente(id: "p-1", nombre: "Ana", apellidoPaterno: "Ficticia", edad: 48, comunidad: "Prueba", creadaPor: "enf", creada: hace6))
        c.mainContext.insert(EventoPendiente(tipo: "actualizacion", payload: Data(#"{"pacienteId":"p-1","campos":{"edad":48},"versionBase":1,"autor":"enf"}"#.utf8)))
        try c.mainContext.save()
        let p = try XCTUnwrap(try telefono(c).uniones.ficha("p-1"))
        XCTAssertEqual(p.edadDesde, Dia.hoy)
    }
}

// MARK: - Cuarta revisión (r4: el número es el de su hallazgo)

extension AuditoriaIphoneTests {
    private func recibos(_ s: Sincronizador) throws -> [ReciboEstudio] { try s.contexto.fetch(FetchDescriptor<ReciboEstudio>()) }
    private func visitas(_ s: Sincronizador) throws -> [Visita] { try s.contexto.fetch(FetchDescriptor<Visita>()) }
    private func rechazarCampo(_ campo: String, siVale valor: String) {
        servidor.rechazar = { @Sendable ev in
            guard let dicho = ((ev["actualizacion"] as? Json)?["campos"] as? Json)?[campo] else { return nil }
            return "\(dicho)" == valor ? ("dato-invalido:actualizacion.campos.\(campo)", false) : nil
        }
    }
    /// Lo que dejó en la cola la versión anterior: la ficha ya cambiada y sin lo que decía antes.
    private func heredada(_ s: Sincronizador, _ p: Paciente, edad: Int) throws {
        s.contexto.insert(EventoPendiente(tipo: "actualizacion", payload: Data(#"{"pacienteId":"p-1","campos":{"edad":\#(edad)},"versionBase":1,"autor":"enf"}"#.utf8),
                                          creado: .now.addingTimeInterval(-60)))
        p.edad = edad
        try s.contexto.save()
    }

    // MARK: r4-1

    func testR41TrasUnRespaldoLaCorreccionPendienteEsperaALaQueYaHabiaSalido() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s), respaldo = servidor.base
        try s.repositorio.actualizar(p, campos: ["edad": 48])
        try await s.sincronizar()
        try s.repositorio.actualizar(p, campos: ["nombre": "Marina"])
        servidor.restaurar(respaldo)
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.conflictos, 0)
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["edad"] as? Int, 48)
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["nombre"] as? String, "Marina")
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["version"] as? Int, 3)
        XCTAssertEqual(p.nombre, "Marina"); XCTAssertEqual(s.pendientes, 0); XCTAssertNotNil(s.aviso)
    }

    /// Aunque no se puedan bajar las decisiones: que la base es otra lo dice el mismo envío.
    func testR41SinDecisionesTambienSeSabeQueLaBaseEsOtra() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s), respaldo = servidor.base
        try s.repositorio.actualizar(p, campos: ["edad": 48])
        try await s.sincronizar()
        try s.repositorio.actualizar(p, campos: ["nombre": "Marina"])
        servidor.restaurar(respaldo)
        servidor.estorbo = { ruta, codigo, cuerpo in ruta == "decisiones" ? (503, "{}") : (codigo, cuerpo) }
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.conflictos, 0); XCTAssertEqual(s.pendientes, 0); XCTAssertNotNil(s.fallaDecisiones)
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["edad"] as? Int, 48); XCTAssertEqual(servidor.base.pacientes["p-1"]?["nombre"] as? String, "Marina")
    }

    // MARK: r4-2

    /// Un médico captura, enfermería lo sube, y del estudio solo queda el recibo.
    private func subidoPorEnfermeria(_ s: Sincronizador) async throws -> ServidorContrato.Base {
        enServidor()
        try s.repositorio.agregarEstudio(anormal, a: try await bajada(s))
        let respaldo = servidor.base
        entra("enf-1", .enfermeria)
        try s.borrarSincronizado()
        try await s.sincronizar()
        return respaldo
    }

    func testR42QuedaUnReciboSinNadaClinico() async throws {
        let s = try telefono()
        _ = try await subidoPorEnfermeria(s)
        let r = try XCTUnwrap(try recibos(s).first)
        XCTAssertEqual(r.id, try estudios(s).first?.id); XCTAssertEqual(r.pacienteId, "p-1")
        XCTAssertEqual(r.capturo, "medica-1"); XCTAssertEqual(r.subio, "enf-1"); XCTAssertFalse(r.enConflicto)
        // Los campos que tiene, no lo que enseña `Mirror`: de un modelo de SwiftData no enseña ningún valor.
        XCTAssertEqual(Set(try XCTUnwrap(Schema(Esquema.modelos).entitiesByName["ReciboEstudio"]).attributes.map(\.name)),
                       ["id", "pacienteId", "folio", "fecha", "capturo", "subio", "confirmadoEn", "enConflicto", "porRevisar", "falta", "intentadoEn"])
        XCTAssertTrue(s.perdidos.isEmpty)
    }

    func testR42SiElRespaldoNoTeniaElEstudioSeAvisaHastaQueAparece() async throws {
        let s = try telefono()
        let respaldo = try await subidoPorEnfermeria(s), completa = servidor.base
        try s.borrarSincronizado()   // salir no borra el recibo
        servidor.restaurar(respaldo)
        try await s.sincronizar()
        XCTAssertEqual(s.perdidos.map(\.pacienteId), ["p-1"])
        XCTAssertTrue(s.aviso?.contains("1 estudio que salió de este teléfono") == true, s.aviso ?? "sin aviso")
        XCTAssertFalse(s.aviso?.contains("María") == true)
        s.aviso = nil
        try recibos(s).first?.confirmadoEn = .distantPast
        try s.contexto.save()
        try await s.sincronizar()
        XCTAssertEqual(s.perdidos.count, 1, "no se borra solo, tampoco a los 7 días")
        XCTAssertNil(s.aviso, "se dice una vez; después se queda en «Por mandar»")
        servidor.base.registros = completa.registros
        try await s.sincronizar()
        XCTAssertTrue(s.perdidos.isEmpty)
    }

    func testR42SiNoSePudoPreguntarSePreguntaDespuesYSePuedeDarPorVisto() async throws {
        let s = try telefono()
        servidor.restaurar(try await subidoPorEnfermeria(s))
        servidor.estorbo = { ruta, codigo, cuerpo in ruta.hasPrefix("pacientes/") ? (503, "{}") : (codigo, cuerpo) }
        _ = try? await s.sincronizar()
        XCTAssertTrue(s.perdidos.isEmpty)
        XCTAssertNotNil(s.fallaDecisiones)
        servidor.estorbo = nil
        try await s.sincronizar()
        try s.darPorVisto(try XCTUnwrap(s.perdidos.first))
        XCTAssertTrue(s.perdidos.isEmpty)
        try await s.sincronizar()
        XCTAssertTrue(try recibos(s).isEmpty)
    }

    func testR42SiElRespaldoSiLoTeniaNoSeAvisa() async throws {
        let s = try telefono()
        _ = try await subidoPorEnfermeria(s)
        servidor.unir("p-1", en: "p-2")   // aunque ahora esté en la ficha a la que se unió
        enServidor("p-2")
        servidor.restaurar(servidor.base)
        try await s.sincronizar()
        XCTAssertTrue(s.perdidos.isEmpty)
        XCTAssertEqual(try recibos(s).map(\.porRevisar), [false])
        try recibos(s).first?.confirmadoEn = .distantPast
        try await s.sincronizar()
        XCTAssertTrue(try recibos(s).isEmpty, "pasados los 7 días ya no hace falta")
    }

    // MARK: r4-3

    func testR43DescartarNoPisaLoQueYaSeAceptoDespues() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s)
        try s.repositorio.actualizar(p, campos: ["comunidad": "B", "municipio": "Tonila"])
        entra("medica-2", .medico)
        try s.repositorio.actualizar(p, campos: ["comunidad": "C"])
        // Como la dejaba una versión anterior. Con `visto` esta choca: ver `R7Tests.testSobreUnaQueNoSeAceptoDecideCoordinacion`.
        let ev = try XCTUnwrap(try eventos(s).last)
        var c = try XCTUnwrap(ev.dto?.actualizacion)
        c.visto = nil
        ev.payload = try JSONEncoder().encode(c)
        rechazarCampo("comunidad", siVale: "B")
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["comunidad"] as? String, "C")
        try s.descartar(try XCTUnwrap(s.rechazados.first).id)
        XCTAssertEqual(p.comunidad, "C")
        XCTAssertNil(p.municipio, "lo que nadie más cambió sí regresa")
    }

    // MARK: r4-4

    func testR44DescartarUnaHeredadaDiceQueElDatoNoSeAcepto() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s)
        try heredada(s, p, edad: 52)
        rechazarCampo("edad", siVale: "52")
        try await s.sincronizar()
        try s.descartar(try XCTUnwrap(s.rechazados.first).id)
        XCTAssertEqual(p.sinAceptar, "edad")
        servidor.rechazar = nil
        try await s.sincronizar()   // vuelve a bajar la ficha
        XCTAssertEqual(p.edad, 47); XCTAssertNil(p.sinAceptar)
    }

    func testR44UnConflictoDeUnaHeredadaTambienLoDice() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s)
        try heredada(s, p, edad: 52)
        servidor.base.pacientes["p-1"]?["version"] = 5
        servidor.estorbo = { ruta, codigo, cuerpo in ruta == "pacientes" ? (503, "{}") : (codigo, cuerpo) }
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.conflictos, 1)
        XCTAssertEqual(p.sinAceptar, "edad")
    }

    /// La que sigue no puede regresar a un valor que tampoco se aceptó.
    func testR44LaQueSigueAUnaHeredadaNoRegresaASuValor() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s)
        try heredada(s, p, edad: 52)
        try s.repositorio.actualizar(p, campos: ["edad": 53])
        servidor.rechazar = { _ in ("dato-invalido:actualizacion.campos.edad", false) }
        try await s.sincronizar()
        for _ in 0..<2 { try s.descartar(try XCTUnwrap(s.rechazados.first).id) }
        XCTAssertEqual(p.sinAceptar, "edad")
    }

    // MARK: r4-5

    func testR45ElOrdenNoDependeDelRelojAlVolverAAbrir() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s)
        try s.repositorio.actualizar(p, campos: ["comunidad": "A"])
        // Se capturó con el reloj un día adelantado; se cerró la app y se corrigió el reloj.
        try XCTUnwrap(try eventos(s).first).creado = .now.addingTimeInterval(86_400)
        try s.contexto.save()
        entra("medica-2", .medico)
        try s.repositorio.actualizar(p, campos: ["comunidad": "B"])
        try s.repositorio.registrarVisita(p)
        XCTAssertEqual(try eventos(s).map(\.tipo), ["actualizacion", "actualizacion", "visita"])
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["comunidad"] as? String, "B")
        XCTAssertEqual(servidor.base.conflictos, 0)
    }

    // MARK: r4-6

    func testR46ElEstudioDeLaFichaQueQuedoNoSeCuelgaDeLaVisitaDeLaOtra() async throws {
        enServidor("p-a"); enServidor("p-b")
        let s = try telefono()
        let b = try await bajada(s, "p-b"), a = try XCTUnwrap(try s.uniones.ficha("p-a"))
        let deB = try s.repositorio.registrarVisita(b)
        servidor.unir("p-b", en: "p-a")
        try await s.sincronizar()
        let e = try s.repositorio.agregarEstudio(anormal, a: a)
        XCTAssertNotEqual(e.visitaId, deB.id)
        XCTAssertTrue(try s.uniones.separar("p-a", "p-b"))
        XCTAssertEqual(deB.pacienteId, "p-b")
        XCTAssertEqual(e.pacienteId, "p-a")
        XCTAssertEqual(try visitas(s).first { $0.id == e.visitaId }?.pacienteId, "p-a")
    }

    // MARK: r4-7

    func testR47UnaRedireccionViejaNoDeshaceLaSeparacion() async throws {
        enServidor("p-a"); enServidor("p-b")
        let s = try telefono()
        let b = try await bajada(s, "p-b")
        servidor.unir("p-b", en: "p-a")
        try s.repositorio.agregarEstudio(anormal, a: b)
        // Coordinación las separa entre el envío y la lista de decisiones.
        servidor.estorbo = { [servidor] ruta, codigo, cuerpo in
            if ruta == "sync" { servidor.separar("p-a", "p-b"); servidor.base.pacientes["p-b"]?["fusionadaEn"] = nil }
            return (codigo, cuerpo)
        }
        try await s.sincronizar()
        XCTAssertNil(b.fusionadaEn)
        XCTAssertEqual(try estudios(s).map(\.pacienteId), ["p-b"])
    }

    // MARK: r4-8

    func testR48ElCursorDeLaVersionAnteriorVuelveAEmpezar() async throws {
        enServidor("p-a"); enServidor("p-b")
        let c = try ModelContainer(for: Schema(Esquema.modelos), configurations: ModelConfiguration(isStoredInMemoryOnly: true))
        let antes = try telefono(c)
        servidor.separar("p-a", "p-b")
        try await antes.sincronizar()
        let e = try XCTUnwrap(try c.mainContext.fetch(FetchDescriptor<EstadoSync>()).first)
        XCTAssertNotNil(e.cursor)
        e.pares = nil   // así queda al migrar
        try c.mainContext.save()
        let s = try telefono(c)
        try await s.sincronizar()
        XCTAssertTrue(s.paresDecididos.contains(["p-a", "p-b"]))
        XCTAssertNotNil(e.cursor)
        try await s.sincronizar()
        XCTAssertEqual(servidor.peticiones.last { $0.ruta == "decisiones" }?.consulta["desde"], e.cursor, "solo la primera vez")
    }

    // MARK: r4-9

    /// Falla el guardado, no la lectura. Se ve al bajar decisiones y también al mandar.
    func testR49SiNoSeGuardaElCambioDeEpocaNoSeAnuncia() async throws {
        enServidor("p-a"); enServidor("p-b")
        for mandando in [false, true] {
            let url = try carpeta(), almacen = Almacen(url: url)
            let s = try telefono(try XCTUnwrap(almacen.contenedor))
            let p = try await bajada(s, "p-a")
            servidor.separar("p-a", "p-b")
            try await s.sincronizar()
            let epoca = servidor.epoca
            servidor.restaurar(servidor.base)
            if mandando { try s.repositorio.registrarVisita(p) }
            try sql("CREATE TRIGGER lleno BEFORE UPDATE ON ZESTADOSYNC BEGIN INSERT INTO no_hay VALUES (1); END", en: url)
            _ = try? await s.sincronizar()
            XCTAssertTrue(s.fallaDecisiones != nil || s.fallaEnvio != nil)
            XCTAssertNil(s.aviso)
            XCTAssertTrue(s.paresDecididos.contains(["p-a", "p-b"]))
            XCTAssertEqual(try s.contexto.fetch(FetchDescriptor<EstadoSync>()).first?.epoca, epoca)
            try sql("DROP TRIGGER lleno", en: url)
            try await s.sincronizar()
            XCTAssertNotNil(s.aviso)
            XCTAssertTrue(s.paresDecididos.contains(["p-a", "p-b"]))
            XCTAssertEqual(s.pendientes, 0)
        }
    }

    // MARK: r4-10

    func testR410ReemplazarElDictadoNoBorraLoEscritoAMano() {
        var c = CapturaEstudio()
        c.nota = "Paciente referida por lesión palpable"
        c.aplicar(EstudioLeido(nota: "lesión palpable"), de: .dictado)
        c.aplicar(EstudioLeido(nota: "sin lesión"), de: .dictado)
        XCTAssertEqual(c.nota, "Paciente referida por lesión palpable\nsin lesión")

        // Tampoco si lo escribió después, o si es el mismo renglón.
        c = CapturaEstudio()
        c.nota = "dolor"
        c.aplicar(EstudioLeido(nota: "dolor"), de: .dictado)
        c.nota += "\nmucho dolor"
        c.aplicar(EstudioLeido(nota: "otra"), de: .dictado)
        XCTAssertEqual(c.nota, "dolor\ndolor\nmucho dolor\notra", "alguien la tocó: no se borra nada")
        XCTAssertFalse(c.porRevisar.isEmpty)
    }

    /// Si la persona siguió escribiendo en ese renglón ya es suyo: se queda y se le avisa.
    func testR410SiSeEscribioSobreLoDictadoSeQuedaYSeAvisa() {
        var c = CapturaEstudio()
        c.aplicar(EstudioLeido(nota: "lesión palpable"), de: .foto)
        c.nota += " en mama derecha"
        c.terminarLectura(c.empezarLectura(), EstudioLeido(tipo: .mastografia, nota: "otra"))
        XCTAssertEqual(c.nota, "lesión palpable en mama derecha\notra")
        XCTAssertFalse(c.porRevisar.isEmpty)
    }

    // MARK: De la hoja al alta

    func testDeLaHojaLleganAlAltaElNacimientoYElMunicipio() {
        let hoja = DatosHoja(NuevaPaciente(nombre: "Ana", apellidoPaterno: "Ficticia", nacimiento: "1980-05-01", comunidad: "Prueba", municipio: "Tonila"))
        func buscada(_ nombre: String = "Ana", _ paterno: String = "Ficticia", edad: String? = nil, comunidad: String = "Prueba") -> NuevaPaciente {
            hoja.completar(NuevaPaciente(nombre: nombre, apellidoPaterno: paterno, edad: Int(edad ?? hoja.edad), comunidad: comunidad))
        }
        let alta = DatosAlta(buscada()).paciente
        XCTAssertEqual(alta.nacimiento, "1980-05-01"); XCTAssertNil(alta.edad); XCTAssertEqual(alta.municipio, "Tonila")
        XCTAssertNil(buscada(edad: "30").nacimiento, "la edad que se escribió manda")
        XCTAssertEqual(buscada(edad: "30").edad, 30)
        for otra in [buscada("Berta", "Otra"), buscada("Anna"), buscada("Ana", "Otra")] { XCTAssertNil(otra.nacimiento, "ya puede ser otra persona"); XCTAssertNil(otra.municipio) }
        XCTAssertNil(buscada(comunidad: "Otra").municipio, "el municipio era de la otra comunidad")
    }
}

// MARK: - Un archivo que sí escribió la versión 2

extension AuditoriaIphoneTests {
    /// `almacen-v2.store` lo escribió el código del commit 4c4a3e8, el último con la versión 2, sin pasar por `EsquemaV2`:
    /// tres fichas bajadas, una separación ya aplicada, una corrección confirmada y seis eventos por mandar.
    func testUnAlmacenDeLaVersion2AbreYMandaTodoLoQueTenia() async throws {
        let url = try carpeta()
        try FileManager.default.copyItem(at: try XCTUnwrap(Bundle(for: Self.self).url(forResource: "almacen-v2", withExtension: "store")), to: url)
        let almacen = Almacen(url: url)
        let c = try XCTUnwrap(almacen.contenedor, almacen.falla ?? "")
        for id in ["p-a", "p-b", "p-c"] { enServidor(id) }
        servidor.base.pacientes["p-a"]?["version"] = 2
        servidor.separar("p-a", "p-b")

        let s = try telefono(c)
        XCTAssertEqual(s.pendientes, 6); XCTAssertNil(s.servidorAjeno)
        XCTAssertEqual(try eventos(s).filter { $0.confirmadoEn == nil }.map(\.tipo),
                       ["alta", "consentimiento", "visita", "estudio", "actualizacion", "actualizacion"])
        let r = try await s.sincronizar()
        XCTAssertEqual(r.aplicados, 6); XCTAssertEqual(s.pendientes, 0); XCTAssertEqual(servidor.base.conflictos, 0)
        XCTAssertEqual(registros("estudio").first?["clasificacion"] as? String, "Bethesda: HSIL")
        XCTAssertEqual(registros("consentimiento").count, 1)
        XCTAssertEqual(servidor.base.pacientes["p-c"]?["edad"] as? Int, 52)
        XCTAssertEqual(servidor.base.pacientes["p-c"]?["idExterno"] as? String, "X-9")
        XCTAssertTrue(s.paresDecididos.contains(["p-a", "p-b"]), "esa separación solo la recordaba el cursor")
    }
}
