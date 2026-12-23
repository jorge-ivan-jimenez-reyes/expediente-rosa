import PencilKit
import SQLite3
import SwiftData
import XCTest
@testable import ExpedienteRosa

/// Los hallazgos de la auditoría externa del PR #9 (el número va en cada prueba) y lo que dejó anotado la bitácora.
@MainActor
final class AuditoriaTests: XCTestCase {
    private var servidor = ServidorContrato()

    override func setUp() async throws { ServidorFalso.alRecibir = nil; servidor = ServidorContrato() }
    override func tearDown() async throws { ServidorFalso.alPedir = nil }

    private func telefono(_ c: ModelContainer? = nil) throws -> Sincronizador {
        let c = try c ?? ModelContainer(for: Schema(Esquema.modelos), configurations: ModelConfiguration(isStoredInMemoryOnly: true))
        addTeardownBlock { _ = c }
        let s = Sincronizador(contexto: c.mainContext, api: servidor.cliente(), autor: "tel-prueba", vigilarRed: false)
        s.prepararAlVolver = false
        return s
    }

    private func enServidor(_ id: String = "p-1", _ mas: Json = [:]) {
        servidor.base.pacientes[id] = ["id": id, "folio": "ER-AAAAAA", "nombre": "María", "apellidoPaterno": "Zacarías", "comunidad": "Prueba", "municipio": "Tuxpan",
                                       "edad": 47, "edadEn": "2026-11-21", "consentimiento": "2026-11-21T10:00:00Z", "creadaPor": "enf",
                                       "creada": "2026-11-21T10:00:00Z", "version": 1].merging(mas) { $1 }
    }
    private func bajada(_ s: Sincronizador, _ id: String = "p-1") async throws -> Paciente {
        try await s.prepararJornada(comunidad: "Prueba")
        return try XCTUnwrap(try s.uniones.ficha(id))
    }
    private func correcciones(_ s: Sincronizador) throws -> [ActualizacionDTO] {
        try s.contexto.fetch(FetchDescriptor<EventoPendiente>(sortBy: [SortDescriptor(\.creado)])).filter { $0.confirmadoEn == nil }.compactMap { $0.dto?.actualizacion }
    }
    private func otroTelefonoCorrige(_ campos: Json, _ id: String = "p-1") {
        servidor.base.pacientes[id]!.merge(campos) { $1 }
        servidor.base.pacientes[id]!["version"] = (servidor.base.pacientes[id]!["version"] as! Int) + 1
    }
    /// La cola como la dejaba la versión anterior: cada corrección subía sola la versión de la ficha.
    private func colaHeredada(_ s: Sincronizador) async throws {
        let p = try await bajada(s)
        for (i, c) in [["edad": ValorCampo.numero(48), "edadEn": .texto("2026-12-20")], ["apellidoPaterno": .texto("Sacarías")]].enumerated() {
            let a = ActualizacionDTO(pacienteId: "p-1", campos: c, versionBase: i + 1, autor: "enf")
            s.contexto.insert(EventoPendiente(tipo: "actualizacion", payload: try JSONEncoder().encode(a), creado: .now.addingTimeInterval(Double(i))))
            for (k, v) in c { p.poner(k, v) }
            p.version += 1
        }
        try s.contexto.save()
    }

    // MARK: 2. La cola de la versión anterior

    func test02LaColaHeredadaNoPisaLoQueCorrigioOtroTelefono() async throws {
        enServidor()
        let s = try telefono()
        try await colaHeredada(s)
        otroTelefonoCorrige(["apellidoPaterno": "Zacarías Luna"])
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["apellidoPaterno"] as? String, "Zacarías Luna")
        XCTAssertEqual(servidor.base.conflictos, 2, "las dos las decide coordinación")
        XCTAssertEqual(try s.uniones.ficha("p-1")?.version, 2)
    }

    func test02LaColaHeredadaSinChoquesSeAplicaCompleta() async throws {
        enServidor()
        let s = try telefono()
        try await colaHeredada(s)
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["apellidoPaterno"] as? String, "Sacarías")
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["edad"] as? Int, 48)
        XCTAssertEqual(servidor.base.conflictos, 0)
        XCTAssertEqual(s.pendientes, 0)
    }

    /// Si la primera se rechaza, la segunda parte de una versión que nunca existió.
    func test02SiLaPrimeraSeRechazaLaSegundaTampocoPisa() async throws {
        enServidor()
        let s = try telefono()
        try await colaHeredada(s)
        otroTelefonoCorrige(["apellidoPaterno": "Zacarías Luna"])
        servidor.rechazar = { ev in ((ev["actualizacion"] as? Json)?["campos"] as? Json)?["edad"] == nil ? nil : ("dato-invalido:actualizacion.campos.edad", false) }
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["apellidoPaterno"] as? String, "Zacarías Luna")
    }

    // MARK: 3. «Editar datos» abierto mientras se baja la jornada

    func test03ElFormularioAbiertoSoloMandaLoQueSeEscribio() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s)
        var datos = EdicionDatos(p)
        datos.municipio = "Tonila"
        otroTelefonoCorrige(["nombre": "Mariana"])
        _ = try await bajada(s)
        XCTAssertEqual(p.nombre, "Mariana")
        XCTAssertEqual(datos.cambios, ["municipio": "Tonila"])
        try s.repositorio.actualizar(p, campos: datos.cambios, desde: datos)
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["nombre"] as? String, "Mariana")
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["municipio"] as? String, "Tonila")
        XCTAssertEqual(servidor.base.conflictos, 0, "nadie más tocó el municipio")
    }

    func test03SiAlguienCambioElMismoCampoLoDecideCoordinacion() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s)
        var datos = EdicionDatos(p)
        datos.nombre = "María Elena"
        otroTelefonoCorrige(["nombre": "Mariana"])
        _ = try await bajada(s)
        try s.repositorio.actualizar(p, campos: datos.cambios, desde: datos)
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["nombre"] as? String, "Mariana")
        XCTAssertEqual(servidor.base.conflictos, 1)
    }

    // MARK: 4. Dos personas en el mismo teléfono

    func test04CadaCorreccionVaConQuienLaHizo() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s)
        func corrige(_ quien: String, _ c: [String: ValorCampo]) throws { try Repositorio(contexto: s.contexto, autor: quien).actualizar(p, campos: c) }
        try corrige("Rocío", ["edad": 48])
        try corrige("Berta", ["municipio": "Tonila"])
        try corrige("Berta", ["comunidad": "La Prueba"])
        let a = try correcciones(s)
        XCTAssertEqual(a.map(\.autor), ["Rocío", "Berta"])
        XCTAssertEqual(a.map { Set($0.campos.keys) }, [["edad", "edadEn"], ["municipio", "comunidad"]])
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.conflictos, 0, "la segunda no choca con la primera")
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["edad"] as? Int, 48)
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["municipio"] as? String, "Tonila")
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["version"] as? Int, 3)
    }

    /// La primera se reintenta: la que sigue la espera, o quedaría el dato más viejo encima.
    func test04LaSegundaEsperaALaPrimera() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s)
        try Repositorio(contexto: s.contexto, autor: "Rocío").actualizar(p, campos: ["municipio": "Zapotiltic"])
        try Repositorio(contexto: s.contexto, autor: "Berta").actualizar(p, campos: ["municipio": "Tonila"])
        servidor.rechazar = { ev in (ev["actualizacion"] as? Json)?["autor"] as? String == "Rocío" ? ("error-interno", true) : nil }
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["municipio"] as? String, "Tuxpan")
        servidor.rechazar = nil
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.pacientes["p-1"]?["municipio"] as? String, "Tonila")
        XCTAssertEqual(s.pendientes, 0)
    }

    // MARK: 6. Salir con un registro ilegible

    func test06SalirNoBorraLaFichaDeUnRegistroIlegible() async throws {
        enServidor(); enServidor("p-2")
        let s = try telefono()
        let p = try await bajada(s)
        let e = try s.repositorio.agregarEstudio(NuevoEstudio(tipo: .mastografia, resultado: .anormal, nota: "ficticia"), a: p)
        let eventos = try s.contexto.fetch(FetchDescriptor<EventoPendiente>())
        for ev in eventos where ev.tipo == "visita" { s.contexto.delete(ev) }
        let ev = try XCTUnwrap(eventos.first { $0.tipo == "estudio" })
        ev.payload = Data(#"{"tipo":"mastografia","pacienteId":"p-1","nota":"fic"#.utf8)   // se cortó antes del id del estudio
        try s.contexto.save()
        let id = e.id
        try s.borrarSincronizado()
        XCTAssertEqual(try s.contexto.fetch(FetchDescriptor<Estudio>()).map(\.id), [id])
        XCTAssertNotNil(try s.uniones.ficha("p-1"))
        XCTAssertNil(try s.uniones.ficha("p-2"), "la que no tiene nada por mandar sí se borra")
    }

    /// Ni el id quedó: no se sabe cuál es, así que se queda todo lo que podría ser.
    func test06SiNoSeSabeDeQuienEsNoSeBorraNada() async throws {
        enServidor()
        let s = try telefono()
        _ = try await bajada(s)
        s.contexto.insert(EventoPendiente(tipo: "alta", payload: Data("{".utf8)))
        try s.contexto.save()
        try s.borrarSincronizado()
        XCTAssertNotNil(try s.uniones.ficha("p-1"))
    }

    // MARK: 7. Lo que recibe enfermería en Seguimiento

    func test07LaListaDeEnfermeriaSeLeeSinResultadoNiPlazo() throws {
        let d = Data(#"[{"estudioId":"e-1","tipo":"papanicolaou","fecha":"2026-12-01","etapa":"interpretado","paciente":{"id":"p-1","folio":"ER-A","nombre":"Ana","apellidoPaterno":"Ficticia","comunidad":"Prueba"}}]"#.utf8)
        XCTAssertEqual(try JSONDecoder().decode([SeguimientoDTO].self, from: d).map(\.estudioId), ["e-1"])
    }

    // MARK: 8. Una bajada vieja que llega después

    /// Contesta la primera bajada al final, con lo que había cuando se pidió.
    private func primeraBajadaLenta(_ s: Sincronizador, mientras: @escaping () async throws -> Void) async throws {
        let espera = DispatchSemaphore(value: 0), llego = expectation(description: "llegó")
        let vez = Contador()
        ServidorFalso.detener = { ruta in
            guard ruta.hasSuffix("/pacientes"), vez.siguiente() == 1 else { return nil }
            llego.fulfill()
            return espera
        }
        defer { ServidorFalso.detener = nil }
        let lenta = Task { try? await s.prepararJornada(comunidad: "Prueba") }
        await fulfillment(of: [llego], timeout: 10)
        do { try await mientras() } catch { espera.signal(); throw error }
        espera.signal()
        _ = await lenta.value
    }

    func test08UnaBajadaViejaNoRegresaLaFicha() async throws {
        enServidor()
        let s = try telefono()
        try await primeraBajadaLenta(s) { [self] in
            otroTelefonoCorrige(["nombre": "Mariana"])
            try await s.prepararJornada(comunidad: "Prueba")
        }
        let p = try XCTUnwrap(try s.uniones.ficha("p-1"))
        XCTAssertEqual(p.nombre, "Mariana")
        XCTAssertEqual(p.version, 2)
        try await s.prepararJornada(comunidad: "Prueba")
        XCTAssertEqual(p.nombre, "Mariana", "y la siguiente bajada no se queda con el ETag de la vieja")
    }

    func test08UnaBajadaViejaNoRegresaLoQueSeMandoMientras() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s)
        try await primeraBajadaLenta(s) {
            try s.repositorio.actualizar(p, campos: ["nombre": "Mariana"])
            try await s.sincronizar()
        }
        XCTAssertEqual(p.nombre, "Mariana")
        XCTAssertEqual(p.version, 2)
    }

    // MARK: 9. «Bajar» sin comunidad

    func test09SinComunidadNoSeBajaElPadron() async throws {
        enServidor()
        let s = try telefono()
        for vacia in ["", "  \n"] {
            do { try await s.prepararJornada(comunidad: vacia); XCTFail("bajó todo") } catch { XCTAssertEqual(error as? Repositorio.Falla, .faltaComunidad) }
        }
        XCTAssertEqual(servidor.pedidas("pacientes"), 0)
    }

    // MARK: 10. Lo que no pasa de la hoja al expediente

    func test10LaHojaDiceQueNoSeVaAGuardar() {
        var h = HojaLeida(textoCrudo: "", paciente: nil, estudios: [])
        XCTAssertNil(h.noSeGuarda)
        h.estudios = [EstudioDeHoja(tipo: .mastografia, renglon: "Mastografía: BI-RADS 4"), EstudioDeHoja(tipo: .papanicolaou, renglon: "Pap")]
        XCTAssertEqual(h.noSeGuarda, "No se van a guardar los 2 estudios de esta hoja. Conserva el papel y avísale al médico para que los registre.")
        h.paciente = NuevaPaciente(nombre: "Ana", apellidoPaterno: "Ficticia", nacimiento: "1980-05-01", comunidad: "Prueba")
        XCTAssertTrue(h.noSeGuarda?.contains("fecha de nacimiento") == true, "la búsqueda solo lleva la edad")
    }

    // MARK: 12. No se pudo leer la cola

    func test12SiNoSeLeeLaColaNoDiceQueNoHayNada() throws {
        let url = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString + ".store")
        let c = try ModelContainer(for: Schema(Esquema.modelos), configurations: ModelConfiguration(url: url))
        let s = try telefono(c)
        let p = try s.repositorio.alta(NuevaPaciente(nombre: "Ana", apellidoPaterno: "Ficticia", edad: 47, comunidad: "Prueba"), firma: .demo, texto: .demo)
        XCTAssertEqual(s.pendientes, 2)
        XCTAssertFalse(s.colaSinLeer)

        try sql("ALTER TABLE ZEVENTOPENDIENTE RENAME TO NOESTA; ALTER TABLE ZVISITA RENAME TO TAMPOCO", en: url)
        s.actualizarPendientes()
        XCTAssertTrue(s.colaSinLeer)
        XCTAssertEqual(s.pendientes, 2, "lo último que se supo")
        XCTAssertThrowsError(try s.cambiarServidor(a: URL(string: "https://otro.local/api")!), "no se sabe si falta mandar algo")
        XCTAssertThrowsError(try s.repositorio.visita(de: p, dia: .now), "sin saber si ya hay visita no se crea otra")

        try sql("ALTER TABLE NOESTA RENAME TO ZEVENTOPENDIENTE; ALTER TABLE TAMPOCO RENAME TO ZVISITA", en: url)
        s.actualizarPendientes()
        XCTAssertFalse(s.colaSinLeer)
        XCTAssertEqual(s.pendientes, 2)
    }

    private func sql(_ orden: String, en url: URL) throws {
        var db: OpaquePointer?
        defer { sqlite3_close(db) }
        XCTAssertEqual(sqlite3_open(url.path, &db), SQLITE_OK)
        XCTAssertEqual(sqlite3_exec(db, "PRAGMA legacy_alter_table=ON; " + orden, nil, nil, nil), SQLITE_OK, String(cString: sqlite3_errmsg(db)))
    }

    // MARK: 13. El cifrado no se pudo poner

    func test13SiNoSePudoCifrarSeSabeYSeVuelveAIntentar() throws {
        let carpeta = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: carpeta, withIntermediateDirectories: true)
        var falla = true
        let a = Almacen(url: carpeta.appending(path: "default.store")) { ruta in
            if falla, ruta.hasSuffix("-wal") { throw CocoaError(.fileWriteNoPermission) }
        }
        XCTAssertNotNil(a.contenedor)
        XCTAssertNotNil(a.sinProteccion)
        falla = false
        a.abrir()
        XCTAssertNil(a.sinProteccion)
    }

    // MARK: 14. La visita que se rechaza y el estudio que no

    func test14UnaComunidadDeNombreLargoNoHaceRechazarLaVisita() throws {
        let larga = String(repeating: "San Juan Bautista de los Ejemplos ", count: 5)
        XCTAssertLessThanOrEqual(Repositorio.nombreJornada(comunidad: larga, fecha: .now).count, 120)
        XCTAssertTrue(Repositorio.nombreJornada(comunidad: larga, fecha: Date(timeIntervalSince1970: 1_798_000_000)).hasSuffix(" · diciembre 2026"))
    }

    // MARK: 15. Dónde fue la visita

    func test15LaVisitaEsDeLaComunidadDeLaJornada() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s)
        let v = try Repositorio(contexto: s.contexto, autor: "Rocío", comunidadJornada: "Tuxpan", estadoJornada: "Jalisco").registrarVisita(p)
        XCTAssertEqual(v.comunidad, "Tuxpan")
        XCTAssertEqual(p.comunidad, "Prueba", "su domicilio no cambia")
        let sin = try Repositorio(contexto: s.contexto, autor: "Rocío", comunidadJornada: nil, estadoJornada: nil)
            .agregarEstudio(NuevoEstudio(tipo: .mastografia, fecha: .now.addingTimeInterval(-5 * 86_400)), a: p)
        XCTAssertEqual(try s.contexto.fetch(FetchDescriptor<Visita>()).first { $0.id == sin.visitaId }?.comunidad, "Prueba")
    }

    // MARK: Lo que dejó anotado la bitácora

    func testSoloDiceQueFirmoSiHayFirma() async throws {
        enServidor(); enServidor("p-2", ["firmaGuardada": true]); enServidor("p-3", ["firmaGuardada": false])
        let s = try telefono()
        let p = try await bajada(s)
        let textos = try ["p-1", "p-2", "p-3"].map { try XCTUnwrap(try s.uniones.ficha($0)).textoFirma }
        XCTAssertFalse(textos[0].hasPrefix("Firmó"), "el servidor no lo dijo")
        XCTAssertTrue(textos[1].hasPrefix("Firmó el"))
        XCTAssertTrue(textos[2].hasSuffix("sin firma guardada"))
        p.consentimientoFirmado = Data("trazo".utf8)
        XCTAssertTrue(p.textoFirma.hasPrefix("Firmó el"), "la firma está en este teléfono")
    }

    func testUnaFechaIlegibleNoEsLaDeHoy() async throws {
        enServidor()
        let estudio: Json = ["_tipo": "estudio", "id": "e-1", "pacienteId": "p-1", "tipo": "mastografia", "fecha": "2025-05-10", "resultado": "normal", "registradoPor": "med"]
        let visita: Json = ["_tipo": "visita", "id": "v-1", "pacienteId": "p-1", "fecha": "2025-05-10", "comunidad": "Prueba", "registradaPor": "enf"]
        servidor.base.registros = ["e-1": estudio, "v-1": visita]
        let s = try telefono()
        let p = try await bajada(s)
        let antes = try XCTUnwrap(Fechas.leer("2025-05-10"))
        for k in ["e-1", "v-1"] { servidor.base.registros[k]!["fecha"] = "ilegible" }
        servidor.base.registros["e-2"] = estudio.merging(["id": "e-2", "fecha": "ilegible"]) { $1 }
        servidor.base.registros["v-2"] = visita.merging(["id": "v-2", "fecha": ""]) { $1 }
        _ = try await bajada(s)
        let estudios = Dictionary(uniqueKeysWithValues: try s.contexto.fetch(FetchDescriptor<Estudio>()).map { ($0.id, $0.fecha) })
        let visitas = Dictionary(uniqueKeysWithValues: try s.contexto.fetch(FetchDescriptor<Visita>()).map { ($0.id, $0.fecha) })
        XCTAssertEqual(estudios["e-1"], antes)
        XCTAssertEqual(visitas["v-1"], antes)
        for f in [estudios["e-2"], visitas["v-2"]] { XCTAssertFalse(Calendar.current.isDateInToday(try XCTUnwrap(f, "se tiene que ver"))) }
        XCTAssertNil(try s.repositorio.visita(de: p, dia: .now))
        XCTAssertTrue(ResumenHistorial.renglones(try s.contexto.fetch(FetchDescriptor<Estudio>())).joined().contains("10 may 2025"))
    }

    /// Una firma muy picada no puede dejar a nadie sin poder firmar.
    func testUnaFirmaDeMasDe200TrazosSirve() throws {
        func trazo(_ puntos: CGPoint...) -> PKStroke {
            PKStroke(ink: PKInk(.pen), path: PKStrokePath(controlPoints: puntos.map {
                PKStrokePoint(location: $0, timeOffset: 0, size: CGSize(width: 3, height: 3), opacity: 1, force: 1, azimuth: 0, altitude: 1)
            }, creationDate: .now))
        }
        let puntos = (0..<250).map { i in trazo(CGPoint(x: i, y: 10)) }
        let rayas = (0..<100).map { i in trazo(CGPoint(x: 10 + i, y: 20), CGPoint(x: 60 + i, y: 90)) }
        let f = try XCTUnwrap(FirmaCapturada(PKDrawing(strokes: puntos + rayas), lienzo: CGSize(width: 320, height: 160), metodo: .dedo))
        XCTAssertEqual(f.trazos.count, FirmaCapturada.maxTrazos)
        XCTAssertEqual(f.trazos.count { $0.count >= 2 }, 100, "las rayas se quedan; sobran los puntos")
    }

    // MARK: Contrato (54d22b8)

    func testApellidosVolteadosEncuentranALaPaciente() {
        let p = Paciente(nombre: "Leticia", apellidoPaterno: "Ramírez", nacimiento: "1986-08-01", comunidad: "Prueba", creadaPor: "test")
        let q = DatosPaciente(NuevaPaciente(nombre: "Leticia", apellidoPaterno: "Ortiz", apellidoMaterno: "Ramírez", nacimiento: "1986-08-01", comunidad: "Prueba"))
        XCTAssertFalse(Set(Coincidencias.llavesBusqueda(q)).isDisjoint(with: Coincidencias.llavesBloque(DatosPaciente(p))))
    }

    /// El servidor rechaza un alta sin quién la hizo o sin fecha de consentimiento.
    func testElAltaCumpleLaValidacionEstricta() throws {
        let s = try telefono()
        try Repositorio(contexto: s.contexto, autor: "  ").alta(NuevaPaciente(nombre: "Ana", apellidoPaterno: "Ficticia", edad: 47, comunidad: "Prueba"), firma: .demo, texto: .demo)
        let a = try XCTUnwrap(try s.contexto.fetch(FetchDescriptor<EventoPendiente>()).compactMap { $0.dto?.paciente }.first)
        XCTAssertFalse(a.creadaPor.limpio.isEmpty)
        XCTAssertNotNil(Fechas.leer(a.consentimiento)); XCTAssertNotNil(Fechas.leer(a.creada))
    }

    /// Aceptar dice qué ficha y qué versión se vieron, para no decidir sobre algo que ya cambió.
    func testAlAceptarUnConflictoVaLoQueSeVio() async throws {
        let api = servidor.cliente()
        servidor.estorbo = { ruta, codigo, cuerpo in ruta.hasPrefix("conflictos/") ? (200, #"{"ok":true,"version":4}"#) : (codigo, cuerpo) }
        let c = try conflicto(#""tipo":"correccion","campos":[{"campo":"edad","propuesto":48,"actual":47}]"#)
        try await api.resolver(c, aceptar: true)
        try await api.resolver(c, aceptar: false)
        let cuerpos = servidor.peticiones.filter { $0.ruta == "conflictos/c-1/resolver" }.map(\.cuerpo)
        XCTAssertEqual(cuerpos.map { $0["decision"] as? String }, ["aceptar", "rechazar"])
        let visto = cuerpos[0]["visto"] as? Json
        XCTAssertEqual(visto?["pacienteId"] as? String, "p-1")
        XCTAssertEqual(visto?["version"] as? Int, 3)
        XCTAssertNil(cuerpos[1]["visto"])
    }

    func testElConflictoDiceSiEsDeOtraPacienteOConOtraFirma() throws {
        let c = try conflicto(#""tipo":"consentimiento","campos":[],"firmaDistinta":true,"pacienteActual":{"id":"p-2","folio":"ER-B","nombre":"Petra","apellidoPaterno":"Ocotlán","comunidad":"Tuxpan"}"#)
        XCTAssertEqual(c.avisos, ["Lo que ya estaba es de otra paciente: Petra Ocotlán, ER-B, Tuxpan.", "Las dos firmas no son la misma."])
        XCTAssertEqual(try conflicto(#""tipo":"estudio","campos":[]"#).avisos, [])
    }

    func testLoQueNoVeniaEnUnAltaNoSeBorra() throws {
        let c = try conflicto(#""tipo":"alta","campos":[{"campo":"edad","propuesto":48,"actual":47},{"campo":"municipio","propuesto":null,"actual":"Tuxpan"}]"#)
        XCTAssertEqual(c.campos.count, 2)
        XCTAssertEqual(c.seCambian.map(\.campo), ["edad"])
    }

    func testUnaFirmaDePurosToquesNoSirve() {
        func f(_ t: [[[Double]]]) -> Bool { FirmaCapturada(dibujo: Data([1]), metodo: .dedo, trazos: t).vale }
        XCTAssertFalse(f([[[0.1, 0.1], [0.11, 0.115]], [[0.5, 0.5], [0.515, 0.5]]]), "cada toque por separado")
        XCTAssertTrue(f([[[0.1, 0.1], [0.12, 0.1]]]))
        XCTAssertTrue(f([[[0.1, 0.1]], [[0.1, 0.1], [0.1, 0.12]]]))
    }

    func testDiceQueUnPapanicolaouQuedoPorConfirmar() async throws {
        enServidor()
        let s = try telefono()
        let p = try await bajada(s)
        try s.repositorio.agregarEstudio(NuevoEstudio(tipo: .papanicolaou, resultado: .anormal), a: p)
        servidor.estorbo = { ruta, codigo, cuerpo in
            guard ruta == "sync", var r = (try? JSONSerialization.jsonObject(with: Data(cuerpo.utf8))) as? Json, var x = r["resultados"] as? [Json] else { return (codigo, cuerpo) }
            x[x.count - 1]["porConfirmar"] = true
            r["resultados"] = x
            return (codigo, ServidorContrato.texto(r))
        }
        let r = try await s.sincronizar()
        XCTAssertEqual(r.porConfirmar, 1)
        XCTAssertEqual(s.aviso, Sincronizador.porConfirmar(1))
        XCTAssertEqual(s.pendientes, 0)
    }

    private func conflicto(_ resto: String) throws -> ConflictoDTO {
        try JSONDecoder().decode(ConflictoDTO.self, from: Data(#"{"id":"c-1","pacienteId":"p-1","autor":"enf","creado":"2026-12-20T10:00:00Z","motivo":"contenido-distinto","versionBase":1,"versionActual":3,\#(resto)}"#.utf8))
    }

    func testSeguimientoTraeCuandoSeAviso() throws {
        let d = Data(#"{"estudioId":"e-1","tipo":"mastografia","fecha":"2026-12-01","fechaLimite":"2026-12-16","vencido":true,"diasRestantes":-7,"avisadoEn":"2026-12-20T10:00:00Z","paciente":{"id":"p-1","folio":"ER-A","nombre":"Ana","apellidoPaterno":"Ficticia","comunidad":"Prueba"}}"#.utf8)
        let f = try JSONDecoder().decode(SeguimientoDTO.self, from: d)
        XCTAssertEqual(f.vencido, true)
        XCTAssertEqual(Mirror(reflecting: f).children.first { $0.label == "avisadoEn" }.flatMap { $0.value as? String }, "2026-12-20T10:00:00Z")
    }
}

private final class Contador: @unchecked Sendable {
    private var n = 0
    private let candado = NSLock()
    func siguiente() -> Int { candado.withLock { n += 1; return n } }
}
