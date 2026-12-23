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
