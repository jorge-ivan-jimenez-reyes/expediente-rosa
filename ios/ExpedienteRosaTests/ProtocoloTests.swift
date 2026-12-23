import PencilKit
import SwiftData
import XCTest
@testable import ExpedienteRosa

/// El lado del teléfono del «Contrato común» de SPEC.md, contra `ServidorContrato`.
@MainActor
final class ProtocoloTests: XCTestCase {
    private let servidor = ServidorContrato()

    override func setUp() async throws {
        // Otra prueba pudo dejar una cuenta de enfermería, que no se queda con resultados.
        UserDefaults.standard.set(Rol.medico.rawValue, forKey: "rol")
         ServidorFalso.alRecibir = nil
    }
    override func tearDown() async throws { ServidorFalso.alPedir = nil }

    // MARK: Ayudas

    private func contexto() throws -> ModelContext {
        let c = try ModelContainer(for: Schema(Esquema.modelos), configurations: ModelConfiguration(isStoredInMemoryOnly: true))
        addTeardownBlock { _ = c }
        return c.mainContext
    }

    private func telefono(_ ctx: ModelContext? = nil) throws -> Sincronizador {
        let s = Sincronizador(contexto: try ctx ?? contexto(), api: servidor.cliente(), autor: "tel-prueba", vigilarRed: false)
        s.prepararAlVolver = false
        return s
    }

    @discardableResult
    private func alta(_ nombre: String = "Herminia", en s: Sincronizador, comunidad: String = "Prueba") throws -> Paciente {
        try s.repositorio.alta(NuevaPaciente(nombre: nombre, apellidoPaterno: "Zacarías", edad: 47, comunidad: comunidad), firma: .demo, texto: .demo)
    }

    private func eventos(_ s: Sincronizador, confirmados: Bool = false) throws -> [EventoPendiente] {
        try s.contexto.fetch(FetchDescriptor<EventoPendiente>(sortBy: [SortDescriptor(\.creado)])).filter { ($0.confirmadoEn != nil) == confirmados }
    }

    private func ficha(_ id: String, _ s: Sincronizador) throws -> Paciente { try XCTUnwrap(try s.uniones.ficha(id), id) }
    private func todas<T: PersistentModel>(_: T.Type, _ s: Sincronizador) throws -> [T] { try s.contexto.fetch(FetchDescriptor<T>()) }

    private func nombre(_ ev: Json) -> String? { (ev["paciente"] as? Json)?["nombre"] as? String }

    // MARK: Ejemplos del contrato

    private func ejemplos() throws -> Json {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "protocolo-1", withExtension: "json"))
        return try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? Json)
    }

    func testElServidorDePruebaCumpleLosEjemplosDelContrato() throws {
        let e = try ejemplos()
        for v in e["validos"] as! [Json] { XCTAssertNil(ServidorContrato.falla(v["evento"] as! Json), v["id"] as! String) }
        let malos = e["rechazados"] as! [Json]
        XCTAssertGreaterThan(malos.count, 5)
        for r in malos { XCTAssertEqual(ServidorContrato.falla(r["evento"] as! Json), r["motivo"] as? String, r["id"] as! String) }
    }

    func testLasRespuestasDelContratoSeEntienden() throws {
        let e = try ejemplos()
        let r = try JSONDecoder().decode(RespuestaSync.self, from: JSONSerialization.data(withJSONObject: e["respuestaSync"]!))
        XCTAssertTrue(r.cuadra(con: ["l1", "l2", "l3", "l4"]))
        XCTAssertEqual(r.resultados.map(\.estado), [.aplicado, .repetido, .conflicto, .rechazado])
        XCTAssertEqual(r.resultados[1].redirigidoA, "paciente-0002")
        let d = try JSONDecoder().decode(RespuestaDecisiones.self, from: JSONSerialization.data(withJSONObject: e["decisiones"]!))
        XCTAssertEqual(d.decisiones.map(\.tipo), ["unir", "separar"])
        XCTAssertFalse(d.hayMas)
    }

    func testLaHuellaDelTextoEsLaDelContrato() throws {
        let e = try ejemplos()
        let t = TextoConsentimiento(version: "demo-1", titulo: "", parrafos: e["textoDeEjemplo"] as! [String], ficticio: true)
        let valido = ((e["validos"] as! [Json]).first { $0["id"] as? String == "consentimiento" }!["evento"] as! Json)["consentimiento"] as! Json
        XCTAssertEqual(t.huella, valido["huellaTexto"] as? String)
    }

    // MARK: POST /sync

    func testTodoLoQueCapturaLaAppPasaElProtocolo() async throws {
        let s = try telefono()
        let p = try alta(en: s)
        try s.repositorio.agregarEstudio(NuevoEstudio(tipo: .mastografia, resultado: .anormal, nota: "ficticia", clasificacion: "BI-RADS 4", conducta: .referencia), a: p)
        try s.repositorio.actualizar(p, campos: ["edad": 48, "idExterno": "X-1", "entidadNacimiento": "Oaxaca"])
        let r = try await s.sincronizar()
        XCTAssertEqual(servidor.recibidos.map { $0["tipo"] as? String }, ["alta", "consentimiento", "visita", "estudio", "actualizacion"])
        XCTAssertEqual(r.aplicados, 5)
        XCTAssertEqual(s.pendientes, 0)
        XCTAssertEqual(servidor.base.pacientes[p.id]?["edadEn"] as? String, Dia.hoy)
        XCTAssertEqual(servidor.peticiones.first { $0.ruta == "sync" }?.cuerpo["protocolo"] as? Int, 1)
    }

    func testUnRechazadoNoDetieneALosDemasYSeVeDespuesDeCerrarLaApp() async throws {
        let ctx = try contexto(), s = try telefono(ctx)
        try alta("Herminia", en: s); try alta("Leocadia", en: s); try alta("Petra", en: s)
        servidor.rechazar = { [self] in nombre($0) == "Leocadia" ? ("dato-invalido:paciente.comunidad", false) : nil }
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.pacientes.values.compactMap { $0["nombre"] as? String }.sorted(), ["Herminia", "Petra"])
        // Su firma espera a que ella llegue: no se pierde ni se da por mala.
        XCTAssertEqual(s.rechazados.map(\.que), ["Alta", "Firma de consentimiento"])

        let otra = try telefono(ctx)
        XCTAssertEqual(otra.rechazados.first?.porQue, "«Comunidad» no es válido.")
        XCTAssertEqual(otra.rechazados.first?.quien, "Leocadia Zacarías")
        XCTAssertTrue(otra.colaAtorada)
        let antes = servidor.recibidos.count { self.nombre($0) == "Leocadia" }
        _ = try? await otra.sincronizar()
        XCTAssertEqual(servidor.recibidos.count { self.nombre($0) == "Leocadia" }, antes, "sin corregirlo no se vuelve a mandar")
    }

    func testCorregirUnAltaRechazadaLaMandaConOtraLlave() async throws {
        let s = try telefono()
        let p = try alta("Leocadia", en: s)
        servidor.rechazar = { [self] in nombre($0) == "Leocadia" ? ("dato-invalido:paciente.nombre", false) : nil }
        try await s.sincronizar()
        let llave = try XCTUnwrap(s.rechazados.first).id
        try s.repositorio.actualizar(p, campos: ["nombre": "Leocadía"])
        XCTAssertEqual(try eventos(s).map(\.tipo), ["alta", "consentimiento"], "se corrige el alta, no se agrega una corrección")
        XCTAssertNotEqual(try eventos(s).first?.llave, llave)
        try await s.sincronizar()
        XCTAssertEqual(s.pendientes, 0)
        XCTAssertEqual(servidor.base.pacientes[p.id]?["nombre"] as? String, "Leocadía")
        XCTAssertEqual(servidor.base.registros.count, 1, "la firma se fue detrás")
    }

    func testCorregirEstudioVisitaYFirmaRechazados() async throws {
        let s = try telefono()
        let p = try alta(en: s)
        try s.repositorio.agregarEstudio(NuevoEstudio(tipo: .mastografia), a: p)
        servidor.rechazar = { ev in
            switch ev["tipo"] as? String {
            case "estudio": ("dato-invalido:estudio.nota", false)
            case "visita": ("dato-invalido:visita.motivo", false)
            case "consentimiento": ("dato-invalido:consentimiento.firma.trazos", false)
            default: nil
            }
        }
        try await s.sincronizar()
        XCTAssertEqual(s.rechazados.count, 3)
        XCTAssertTrue(s.rechazados.allSatisfy { $0.sePuedeCorregir && $0.sePuedeDescartar })
        for r in s.rechazados {
            switch r.tipo {
            case "estudio": try s.repositorio.corregirEstudio(r.id, NuevoEstudio(tipo: .mastografia, resultado: .normal, nota: "corta"))
            case "visita": try s.repositorio.corregirVisita(r.id, comunidad: "Prueba", motivo: "jornada")
            default: try s.repositorio.volverAFirmar(r.id, firma: .demo, texto: .demo)
            }
        }
        XCTAssertTrue(s.rechazados.isEmpty)
        servidor.rechazar = nil
        try await s.sincronizar()
        XCTAssertEqual(s.pendientes, 0)
        XCTAssertEqual(try todas(Estudio.self, s).map(\.nota), ["corta"], "se corrigió el mismo, no hay dos")
        XCTAssertEqual(servidor.base.registros.count, 3)
    }

    func testDescartarUnAltaSeLlevaLoQueDependeYNadaMas() async throws {
        let s = try telefono()
        let p = try alta("Leocadia", en: s)
        try s.repositorio.agregarEstudio(NuevoEstudio(tipo: .mastografia), a: p)
        try alta("Petra", en: s)
        servidor.rechazar = { [self] in nombre($0) == "Leocadia" ? ("campo-desconocido:x", false) : nil }
        try await s.sincronizar()
        let r = try XCTUnwrap(s.rechazados.first { $0.tipo == "alta" })
        XCTAssertEqual(s.repositorio.dependenDe(r.id).map(\.que), ["Firma de consentimiento", "Visita", "Estudio: Mastografía"])
        try s.descartar(r.id)
        XCTAssertEqual(s.pendientes, 0)
        XCTAssertEqual(try todas(Paciente.self, s).map(\.nombre), ["Petra"])
        XCTAssertTrue(try todas(Estudio.self, s).isEmpty)
        XCTAssertEqual(try eventos(s, confirmados: true).count, 2, "lo confirmado de las demás se queda")
    }

    /// Lo que se reintenta solo no se ofrece tirar, salvo que el servidor no tenga a la paciente y aquí tampoco esté su alta.
    func testLoReintentableNoSeOfreceDescartar() async throws {
        let s = try telefono()
        try alta(en: s)
        servidor.rechazar = { _ in ("error-interno", true) }
        try await s.sincronizar()
        XCTAssertEqual(s.rechazados.count, 2)
        XCTAssertFalse(s.rechazados.contains(where: \.sePuedeDescartar))
        servidor.rechazar = nil
        try await s.sincronizar()
        XCTAssertEqual(s.pendientes, 0)
    }

    func testUnEstudioQueVaAntesQueSuAltaLlegaEnLaMismaSincronizacion() async throws {
        let s = try telefono()
        let p = try alta(en: s)
        try s.repositorio.agregarEstudio(NuevoEstudio(tipo: .mastografia), a: p)
        for ev in try eventos(s) where ev.tipo == "estudio" { ev.creado = .distantPast }
        try s.contexto.save()
        try await s.sincronizar()
        XCTAssertEqual(s.pendientes, 0)
        XCTAssertTrue(s.rechazados.isEmpty)
    }

    func test426NoTocaLaColaYDiceCualDeLosDosEsViejo() async throws {
        for (rango, falla) in [(2...3, ErrorSync.appVieja), (0...0, .servidorViejo)] {
            let s = try telefono()
            try alta(en: s)
            servidor.protocolos = rango
            do { try await s.sincronizar(); XCTFail("debía fallar") } catch { XCTAssertEqual(error as? ErrorSync, falla) }
            XCTAssertEqual(s.pendientes, 2)
            XCTAssertEqual(s.fallaEnvio, falla)
            XCTAssertTrue(s.rechazados.isEmpty)
        }
        XCTAssertTrue(ErrorSync.appVieja.queHacer.contains("Actualiza"))
    }

    func testUnaRespuestaQueNoCuadraNoTocaLaCola() async throws {
        func con(_ cambio: @escaping (inout Json) -> Void) -> (String, Int, String) -> (Int, String) {
            { ruta, codigo, cuerpo in
                guard ruta == "sync", var j = try? JSONSerialization.jsonObject(with: Data(cuerpo.utf8)) as? Json else { return (codigo, cuerpo) }
                cambio(&j)
                return (codigo, ServidorContrato.texto(j))
            }
        }
        func resultados(_ f: @escaping ([Json]) -> [Json]) -> (String, Int, String) -> (Int, String) { con { $0["resultados"] = f($0["resultados"] as! [Json]) } }
        let malas: [String: (String, Int, String) -> (Int, String)] = [
            "portal con 200": { _, _, _ in (200, "<html>Acepta los términos</html>") },
            "json ajeno": { _, _, _ in (200, #"{"ok":true}"#) },
            "falta uno": resultados { Array($0.dropLast()) },
            "sobra uno": resultados { $0 + [$0[0]] },
            "otro orden": resultados { $0.reversed() },
            "otra llave": resultados { [["llave": "otra", "estado": "aplicado"]] + $0.dropFirst() },
            "estado que no existe": resultados { [["llave": $0[0]["llave"]!, "estado": "casi"]] + $0.dropFirst() },
            "rechazado sin motivo": resultados { [["llave": $0[0]["llave"]!, "estado": "rechazado"]] + $0.dropFirst() },
            "conflicto sin id": resultados { [["llave": $0[0]["llave"]!, "estado": "conflicto"]] + $0.dropFirst() },
            "sin época": con { $0["epoca"] = nil },
            "otro protocolo": con { $0["protocolo"] = 2 },
        ]
        for (que, estorbo) in malas {
            let s = try telefono()
            try alta(en: s)
            let antes = try eventos(s).map(\.llave)
            servidor.estorbo = estorbo
            _ = try? await s.sincronizar()
            XCTAssertEqual(try eventos(s).map(\.llave), antes, que)
            XCTAssertTrue(try eventos(s).allSatisfy { $0.motivo == nil }, que)
            XCTAssertNotNil(s.fallaEnvio, que)
            // Y al volver el servidor bueno, todo llega.
            servidor.estorbo = nil
            try await s.sincronizar()
            XCTAssertEqual(s.pendientes, 0, que)
        }
    }

    func testUnConflictoSaleDeLaColaYVuelveABajarLoDelServidor() async throws {
        let a = try telefono(), b = try telefono()
        let p = try alta(en: a)
        try await a.sincronizar()
        try await b.prepararJornada(comunidad: "Prueba")
        try b.repositorio.actualizar(try ficha(p.id, b), campos: ["nombre": "DeB"])
        try await b.sincronizar()
        try a.repositorio.actualizar(p, campos: ["nombre": "DeA"])
        let r = try await a.sincronizar()
        XCTAssertEqual(r.conflictos, 1)
        XCTAssertEqual(a.pendientes, 0)
        XCTAssertEqual(p.nombre, "DeB", "lo que se ve es lo que hay en el servidor")
    }

    // MARK: Uniones y separaciones

    /// Dos teléfonos con la misma señora registrada dos veces; coordinación une la de B en la de A.
    private func duplicada() async throws -> (a: Sincronizador, b: Sincronizador, ida: String, idb: String) {
        let a = try telefono(), b = try telefono()
        let pa = try alta("Rosalba", en: a), pb = try alta("Rosalva", en: b)
        try b.repositorio.agregarEstudio(NuevoEstudio(tipo: .mastografia, fecha: .now.addingTimeInterval(-86_400)), a: pb)
        try await a.sincronizar(); try await b.sincronizar()
        servidor.unir(pb.id, en: pa.id)
        return (a, b, pa.id, pb.id)
    }

    func testUnaUnionLlegaConSusEstudiosYLaFichaQueFaltaba() async throws {
        let (a, b, ida, idb) = try await duplicada()
        XCTAssertNil(try b.uniones.ficha(ida))
        try await b.sincronizar()
        XCTAssertEqual(try ficha(idb, b).fusionadaEn, ida)
        XCTAssertEqual(try ficha(ida, b).nombre, "Rosalba", "la que quedó se pidió al servidor")
        let e = try XCTUnwrap(try todas(Estudio.self, b).first)
        XCTAssertEqual(e.pacienteId, ida); XCTAssertEqual(e.fichaOriginal, idb)
        XCTAssertEqual(try todas(Visita.self, b).map(\.pacienteId), [ida])
        // A no tenía a la que se unió: no tiene que pedir nada ni inventarla.
        try await a.sincronizar()
        XCTAssertNil(try a.uniones.ficha(idb))
    }

    func testLoQueSigueEnLaColaViajaConSuIdYSeVeEnLaQueQuedo() async throws {
        let (_, b, ida, idb) = try await duplicada()
        let pb = try ficha(idb, b)
        try b.repositorio.agregarEstudio(NuevoEstudio(tipo: .papanicolaou), a: pb)
        servidor.rechazar = { ($0["tipo"] as? String) == "estudio" ? ("error-interno", true) : nil }
        try await b.sincronizar()
        XCTAssertEqual(b.repositorio.cola(de: try ficha(ida, b)).map(\.que), ["Estudio: Papanicolaou"])
        XCTAssertEqual(try eventos(b).compactMap { $0.dto?.pacienteId }, [idb])
        servidor.rechazar = nil
        try await b.sincronizar()
        XCTAssertEqual(b.pendientes, 0)
        XCTAssertEqual(servidor.recibidos.last?["tipo"] as? String, "estudio")
        XCTAssertEqual((servidor.recibidos.last?["estudio"] as? Json)?["pacienteId"] as? String, idb)
        XCTAssertEqual(try todas(Estudio.self, b).map(\.pacienteId), [ida, ida])
    }

    func testAplicarDosVecesLasMismasDecisionesNoCambiaNada() async throws {
        let (_, b, ida, idb) = try await duplicada()
        try await b.sincronizar()
        func foto() throws -> [String] {
            try (todas(Paciente.self, b).map { "\($0.id)>\($0.fusionadaEn ?? "")" } + todas(Estudio.self, b).map { "\($0.id)>\($0.pacienteId)<\($0.fichaOriginal ?? "")" }
                + todas(Visita.self, b).map { "\($0.id)>\($0.pacienteId)<\($0.fichaOriginal ?? "")" }).sorted()
        }
        let antes = try foto()
        try XCTUnwrap(try todas(EstadoSync.self, b).first).cursor = nil
        try b.contexto.save()
        try await b.sincronizar()
        XCTAssertEqual(try foto(), antes)
        XCTAssertEqual(try todas(EstadoSync.self, b).count, 1)
        _ = (ida, idb)
    }

    func testElCursorAvanzaPorPaginasYSoloPideLoNuevo() async throws {
        let s = try telefono()
        var ids: [String] = []
        for i in 0..<5 { ids.append(try alta("Nombre\(i)", en: s).id) }
        try await s.sincronizar()
        servidor.porPagina = 2
        for i in 1..<5 { servidor.unir(ids[i], en: ids[0]) }
        let antes = servidor.pedidas("decisiones")
        try await s.sincronizar()
        XCTAssertEqual(servidor.pedidas("decisiones") - antes, 2)
        XCTAssertEqual(s.repositorio.pacientes().filter { $0.fusionadaEn == nil }.map(\.id), [ids[0]])
        try await s.sincronizar()
        XCTAssertEqual(servidor.peticiones.last { $0.ruta == "decisiones" }?.consulta["desde"], servidor.base.decisiones.last?["cursor"] as? String)
    }

    func testSiElCursorYaNoSirveEmpiezaDeCero() async throws {
        let (_, b, ida, idb) = try await duplicada()
        try await b.sincronizar()
        try XCTUnwrap(try todas(EstadoSync.self, b).first).cursor = "de-otra-lista"
        try ficha(idb, b).fusionadaEn = nil
        try b.contexto.save()
        try await b.sincronizar()
        XCTAssertNil(b.fallaDecisiones)
        XCTAssertEqual(try ficha(idb, b).fusionadaEn, ida)
        XCTAssertEqual(try todas(EstadoSync.self, b).first?.cursor, servidor.base.decisiones.last?["cursor"] as? String)
    }

    func testUnaDecisionDesconocidaNoAvanzaElCursorYPideActualizar() async throws {
        let (_, b, _, idb) = try await duplicada()
        servidor.base.decisiones.append(["cursor": "x-9", "tipo": "partir", "a": idb, "b": "otra", "cuando": "2026-12-23T14:26:40.000Z"])
        try await b.sincronizar()
        XCTAssertEqual(b.fallaDecisiones?.contains("Actualiza la app"), true)
        XCTAssertNil(try todas(EstadoSync.self, b).first?.cursor)
        XCTAssertNil(b.fallaEnvio, "la cola sí se mandó")
    }

    /// Se corta justo al pedir la ficha que falta: ni la unión ni el cursor quedan a medias.
    func testSiSeCortaALaMitadElCursorNoAvanza() async throws {
        let (_, b, ida, idb) = try await duplicada()
        servidor.estorbo = { ruta, codigo, cuerpo in ruta.hasPrefix("pacientes/") ? (503, "{}") : (codigo, cuerpo) }
        try await b.sincronizar()
        XCTAssertNotNil(b.fallaDecisiones)
        XCTAssertNil(try todas(EstadoSync.self, b).first?.cursor)
        XCTAssertNil(try ficha(idb, b).fusionadaEn)
        XCTAssertNil(b.fallaEnvio, "la cola sí se mandó")
        servidor.estorbo = nil
        try await b.sincronizar()
        XCTAssertNil(b.fallaDecisiones)
        XCTAssertEqual(try ficha(idb, b).fusionadaEn, ida)
    }

    func testSepararQuitaElParYSiEstabanUnidasLasDeshaceYAvisa() async throws {
        let (_, b, ida, idb) = try await duplicada()
        try await b.sincronizar()
        servidor.separar(ida, idb)
        try await b.sincronizar()
        XCTAssertNil(try ficha(idb, b).fusionadaEn)
        XCTAssertEqual(try todas(Estudio.self, b).map(\.pacienteId), [idb])
        XCTAssertEqual(try todas(Estudio.self, b).map(\.fichaOriginal), [nil])
        XCTAssertTrue(b.paresDecididos.contains([ida, idb]))
        XCTAssertNotNil(b.aviso)
    }

    func testUnaCadenaDeUnionesTerminaEnLaUltimaYUnaAlRevesNoHaceCiclo() throws {
        let s = try telefono()
        let p = try ["A", "B", "C"].map { try alta($0, en: s) }
        try s.repositorio.agregarEstudio(NuevoEstudio(tipo: .mastografia), a: p[2])
        try s.uniones.unir(p[2].id, en: p[1].id)
        try s.uniones.unir(p[1].id, en: p[0].id)
        XCTAssertEqual(try todas(Estudio.self, s).map(\.pacienteId), [p[0].id])
        XCTAssertEqual(try todas(Estudio.self, s).map(\.fichaOriginal), [p[2].id])
        XCTAssertEqual(try s.uniones.fichas(de: p[0].id), Set(p.map(\.id)))
        // Al revés de la que ya estaba: vale la más nueva, sin que las dos se apunten entre sí.
        try s.uniones.unir(p[0].id, en: p[1].id)
        XCTAssertEqual(try s.uniones.viva(de: p[2].id)?.id, p[1].id)
        XCTAssertEqual(try todas(Estudio.self, s).map(\.pacienteId), [p[1].id])
    }

    func testCapturarEnUnaFichaQueSeAcabaDeUnirSeVeEnLaVivaYRecuerdaLaSuya() async throws {
        let (_, b, ida, idb) = try await duplicada()
        let abierta = try ficha(idb, b)   // la pantalla se quedó con esta
        try await b.sincronizar()
        try b.repositorio.registrarVisita(abierta)
        let hoy = try todas(Visita.self, b).filter { Calendar.current.isDateInToday($0.fecha) }
        XCTAssertEqual(hoy.map(\.pacienteId), [ida])
        XCTAssertEqual(hoy.map(\.fichaOriginal), [idb], "si la unión se deshace, regresa a la suya")
        try await b.sincronizar()
        XCTAssertEqual(b.pendientes, 0)
    }

    // MARK: Época

    func testSiElServidorSeRestauraSeVuelveAMandarLoQuePerdio() async throws {
        let s = try telefono()
        let vieja = try alta("Herminia", en: s)
        try await s.sincronizar()
        let respaldo = servidor.base
        let nueva = try alta("Leocadia", en: s)
        try await s.sincronizar()
        try await s.prepararJornada(comunidad: "Prueba")
        servidor.restaurar(respaldo)
        XCTAssertNil(servidor.base.pacientes[nueva.id])

        try await s.sincronizar()
        XCTAssertNotNil(servidor.base.pacientes[nueva.id], "el teléfono la devolvió")
        XCTAssertEqual(servidor.base.registros.values.count { $0["pacienteId"] as? String == nueva.id }, 1, "con su firma")
        XCTAssertEqual(s.pendientes, 0)
        XCTAssertNotNil(s.aviso)
        XCTAssertEqual(Set(try todas(Paciente.self, s).map(\.id)), [vieja.id, nueva.id])
        XCTAssertNil(servidor.peticiones.last { $0.ruta == "pacientes" }?.etag, "se bajó completa, sin ETag de la otra base")
    }

    /// La época también puede verse primero en `/sync`.
    func testElCambioDeEpocaVistoAlMandarNoPierdeLoQueIbaEnEseEnvio() async throws {
        let s = try telefono()
        try alta("Herminia", en: s)
        try await s.sincronizar()
        servidor.restaurar(.init())
        try alta("Leocadia", en: s)
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.pacientes.count, 2)
        XCTAssertEqual(servidor.base.registros.count, 2)
        XCTAssertEqual(s.pendientes, 0)
    }

    func testBajarNuncaBorraUnaFichaQueElServidorNoManda() async throws {
        let s = try telefono()
        let p = try alta(en: s)
        servidor.rechazar = { _ in ("error-interno", true) }
        _ = try? await s.prepararJornada(comunidad: "Prueba")
        XCTAssertNotNil(try s.uniones.ficha(p.id))
    }

    func testUnRespaldoDeshaceLasUnionesQueNoTiene() async throws {
        let (_, b, ida, idb) = try await duplicada()
        var respaldo = servidor.base
        try await b.sincronizar()
        XCTAssertEqual(try ficha(idb, b).fusionadaEn, ida)
        respaldo.decisiones = []; respaldo.pacientes[idb]?["fusionadaEn"] = nil
        for (k, r) in respaldo.registros where r["fichaOriginal"] != nil { respaldo.registros[k]!["pacienteId"] = r["fichaOriginal"]; respaldo.registros[k]!["fichaOriginal"] = nil }
        servidor.restaurar(respaldo)
        try await b.sincronizar()
        XCTAssertNil(try ficha(idb, b).fusionadaEn)
        XCTAssertEqual(try todas(Estudio.self, b).map(\.pacienteId), [idb])
    }

    func testLoConfirmadoSeGuarda7DiasYLuegoSeBorraConLaCopiaDeLaFirma() async throws {
        let s = try telefono()
        let p = try alta(en: s)
        try await s.sincronizar()
        XCTAssertEqual(try eventos(s, confirmados: true).count, 2)
        XCTAssertEqual(s.pendientes, 0)
        for ev in try eventos(s, confirmados: true) { ev.confirmadoEn = .now.addingTimeInterval(-6.9 * 86_400) }
        try await s.sincronizar()
        XCTAssertEqual(try eventos(s, confirmados: true).count, 2)
        XCTAssertNotNil(p.consentimientoFirmado)
        for ev in try eventos(s, confirmados: true) { ev.confirmadoEn = .now.addingTimeInterval(-7.1 * 86_400) }
        try await s.sincronizar()
        XCTAssertEqual(try eventos(s, confirmados: true).count, 0)
        XCTAssertNil(p.consentimientoFirmado)
        XCTAssertNotNil(try s.uniones.ficha(p.id))
    }

    /// Con más de 7 días, pero el servidor estrena base: primero se manda otra vez.
    func testNoSeBorraLoViejoSiJustoCambioLaEpoca() async throws {
        let s = try telefono()
        try alta(en: s)
        try await s.sincronizar()
        for ev in try eventos(s, confirmados: true) { ev.confirmadoEn = .now.addingTimeInterval(-8 * 86_400) }
        servidor.restaurar(.init())
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.pacientes.count, 1)
        XCTAssertEqual(servidor.base.registros.count, 1)
    }

    func testAlSalirSeBorranLosConfirmadosYElCursor() async throws {
        let s = try telefono()
        let p = try alta(en: s), id = p.id
        try await s.sincronizar()
        try await s.prepararJornada(comunidad: "Prueba")
        servidor.separar("x", "y")
        try await s.sincronizar()
        try s.borrarSincronizado()
        XCTAssertTrue(try todas(EventoPendiente.self, s).isEmpty)
        XCTAssertTrue(try todas(Paciente.self, s).isEmpty)
        XCTAssertNil(try todas(EstadoSync.self, s).first?.cursor)
        XCTAssertNil(Firmas.leer(id), "la firma ya está en el servidor: no se deja copia")
        try await s.prepararJornada(comunidad: "Prueba")
        XCTAssertNil(servidor.peticiones.last { $0.ruta == "pacientes" }?.etag, "con un ETag viejo diría «nada cambió» y quedaría vacío")
        XCTAssertEqual(try todas(Paciente.self, s).count, 1)
    }

    // MARK: ETag

    func testLaSegundaBajadaPreguntaSiCambioAlgo() async throws {
        let a = try telefono(), b = try telefono()
        try alta(en: a)
        try await a.sincronizar()
        let n = try await b.prepararJornada(comunidad: "Prueba")
        XCTAssertEqual(n, 1)
        let otra = try await b.prepararJornada(comunidad: "PRUEBA")
        XCTAssertEqual(otra, 1)
        XCTAssertNotNil(servidor.peticiones.last { $0.ruta == "pacientes" }?.etag)
        try alta("Leocadia", en: a)
        try await a.sincronizar()
        let tres = try await b.prepararJornada(comunidad: "Prueba")
        XCTAssertEqual(tres, 2)
    }

    /// Con una corrección por mandar no se pisan sus datos; guardar el ETag haría que nunca se actualizaran.
    func testSinETagSiSeRespetoUnaCorreccionPorMandar() async throws {
        let a = try telefono(), b = try telefono()
        let p = try alta(en: a)
        try await a.sincronizar()
        try await b.prepararJornada(comunidad: "Prueba")
        try b.repositorio.actualizar(try ficha(p.id, b), campos: ["nombre": "DeB"])
        servidor.rechazar = { ($0["tipo"] as? String) == "actualizacion" ? ("error-interno", true) : nil }
        try alta("Leocadia", en: a)
        try await a.sincronizar()
        try await b.prepararJornada(comunidad: "Prueba")
        XCTAssertEqual(try ficha(p.id, b).nombre, "DeB")
        try await b.prepararJornada(comunidad: "Prueba")
        XCTAssertNil(servidor.peticiones.last { $0.ruta == "pacientes" }?.etag)
    }

    /// Quien decide manda las versiones que vio, para que el servidor no una una ficha que ya cambió.
    func testAlResolverUnParVanLasVersionesQueSeVieron() async throws {
        func ficha(_ id: String, _ version: Int?) -> PacienteDTO {
            PacienteDTO(id: id, folio: id, nombre: "Ficticia", apellidoPaterno: "Prueba", comunidad: "Prueba", consentimiento: "", creadaPor: "x",
                        creada: "2026-11-18", version: version)
        }
        servidor.estorbo = { _, _, _ in (200, #"{"ok":true}"#) }
        let api = servidor.cliente()
        try await api.resolver(ParDuplicado(llave: "x", puntaje: 1, razones: "", a: ficha("a", 3), b: ficha("b", 1)), unir: true)
        XCTAssertEqual(servidor.peticiones.last?.cuerpo["versiones"] as? [String: Int], ["a": 3, "b": 1])
        try await api.resolver(ParDuplicado(llave: "x", puntaje: 1, razones: "", a: ficha("a", nil), b: ficha("b", 1)), unir: true)
        XCTAssertNil(servidor.peticiones.last?.cuerpo["versiones"])
    }

    // MARK: Organización y consentimiento

    func testSinTextoNuncaBajadoNoHayAlta() throws {
        let s = try telefono()
        XCTAssertNil(s.organizacion.consentimiento)
        XCTAssertTrue(s.organizacion.nombre.isEmpty)
        let vacio = TextoConsentimiento(version: "1", titulo: "", parrafos: ["  "], ficticio: false)
        XCTAssertThrowsError(try s.repositorio.alta(NuevaPaciente(nombre: "A", apellidoPaterno: "B", edad: 40, comunidad: "C"), firma: .demo, texto: vacio)) {
            XCTAssertEqual($0 as? Repositorio.Falla, .sinTexto)
        }
        XCTAssertTrue(try todas(EventoPendiente.self, s).isEmpty)
    }

    func testLaOrganizacionQuedaParaUsarseSinSenal() async throws {
        let ctx = try contexto(), s = try telefono(ctx)
        await s.bajarOrganizacion()
        let sinSenal = try telefono(ctx)
        sinSenal.simularSinSenal = true
        await sinSenal.bajarOrganizacion()
        let o = sinSenal.organizacion
        XCTAssertEqual(o.nombre, "Brigada Ficticia")
        XCTAssertEqual(o.consentimiento?.version, "demo-1")
        XCTAssertEqual(o.consentimiento?.ficticio, true)
        XCTAssertEqual(o.tipos, [.mastografia, .papanicolaou])
        XCTAssertEqual(o.entidades.suyas, ["Oaxaca", "Jalisco"])
        XCTAssertEqual(o.entidades.otras.count, 30)
        XCTAssertEqual(CampoPaciente.nombre("idExterno"), "Clave BF")
        CampoPaciente.idExterno = Organizacion.neutra.etiquetas.idExterno
    }

    /// Un portal que contesta 200 no puede dejar al teléfono sin el texto que ya tenía.
    func testUnaRespuestaAjenaNoPisaLaOrganizacion() async throws {
        let s = try telefono()
        await s.bajarOrganizacion()
        for ajena in ["<html></html>", #"{"ok":true}"#] {
            servidor.estorbo = { _, _, _ in (200, ajena) }
            await s.bajarOrganizacion()
            XCTAssertEqual(s.organizacion.consentimiento?.version, "demo-1")
        }
    }

    /// El servidor de antes solo manda nombre, logo y estados.
    func testUnaOrganizacionIncompletaUsaValoresNeutros() throws {
        let o = try JSONDecoder().decode(Organizacion.self, from: Data(#"{"nombre":"X","estados":["Oaxaca"]}"#.utf8))
        XCTAssertNil(o.consentimiento)
        XCTAssertEqual(o.etiquetas.idExterno, "ID externo")
        XCTAssertEqual(o.formulario, Formulario())
        XCTAssertEqual(o.tipos, TipoEstudio.allCases)
    }

    func testElFormularioDecideQueSePide() throws {
        let f = Formulario(municipio: .oculto, entidadNacimiento: .obligatorio, idExterno: .opcional)
        var d = DatosAlta(NuevaPaciente(nombre: "A", apellidoPaterno: "B", edad: 40, comunidad: "C", municipio: "De la hoja"), formulario: f)
        XCTAssertEqual(d.faltan, ["entidad de nacimiento"])
        d.entidad = "Oaxaca"
        XCTAssertEqual(d.faltan, [])
        XCTAssertNil(d.paciente.municipio, "un campo oculto no se manda")
        XCTAssertEqual(d.paciente.entidadNacimiento, "Oaxaca")
        let repo = Repositorio(contexto: try contexto(), formulario: f)
        XCTAssertThrowsError(try repo.alta(NuevaPaciente(nombre: "A", apellidoPaterno: "B", edad: 40, comunidad: "C"), firma: .demo, texto: .demo))
    }

    func testElConsentimientoVaDespuesDeSuAltaConElTextoQueSeMostro() async throws {
        let s = try telefono()
        let p = try alta(en: s)
        let cola = try eventos(s).compactMap(\.dto)
        XCTAssertEqual(cola.map(\.tipo), ["alta", "consentimiento"])
        let c = try XCTUnwrap(cola[1].consentimiento)
        XCTAssertEqual(c.pacienteId, p.id)
        XCTAssertEqual(c.version, TextoConsentimiento.demo.version)
        XCTAssertEqual(c.huellaTexto, TextoConsentimiento.demo.huella)
        XCTAssertEqual(c.aceptado, cola[0].paciente?.consentimiento)
        XCTAssertEqual(c.firma.metodo, "dedo")
    }

    // MARK: Firma

    private func trazo(_ puntos: [CGPoint]) -> PKStroke {
        PKStroke(ink: PKInk(.pen), path: PKStrokePath(controlPoints: puntos.enumerated().map {
            PKStrokePoint(location: $1, timeOffset: Double($0) / 60, size: CGSize(width: 3, height: 3), opacity: 1, force: 1, azimuth: 0, altitude: 1)
        }, creationDate: .now))
    }

    func testLaFirmaConservaSuForma() throws {
        let lienzo = CGSize(width: 320, height: 160)
        // Un círculo: si se estirara, sería un óvalo.
        let puntos = (0...60).map { (i: Int) -> CGPoint in
            let angulo = Double(i) / 60 * 2 * Double.pi
            return CGPoint(x: 160 + 50 * cos(angulo), y: 80 + 50 * sin(angulo))
        }
        let f = try XCTUnwrap(FirmaCapturada(PKDrawing(strokes: [trazo(puntos)]), lienzo: lienzo, metodo: .lapiz))
        XCTAssertEqual(f.metodo, .lapiz)
        let p = f.trazos[0]
        let xs = p.map { $0[0] }, ys = p.map { $0[1] }
        let ancho = xs.max()! - xs.min()!, alto = ys.max()! - ys.min()!
        XCTAssertEqual(ancho, 100.0 / 320, accuracy: 0.01)
        XCTAssertEqual(alto, ancho, accuracy: 0.01)
        XCTAssertLessThan(p.count, 200, "se quitan puntos que no se notan")
        for q in p { XCTAssertEqual(hypot(q[0] - 0.5, q[1] - 0.25), 50.0 / 320, accuracy: 0.005) }
    }

    func testUnaFirmaEnormeCabeSinDeformarse() throws {
        // 200 trazos de garabato, 100 mil puntos: el tope son 5,000.
        let curvas = (0..<200).map { (t: Int) -> [CGPoint] in
            (0..<500).map { (i: Int) -> CGPoint in CGPoint(x: Double(i) * 0.6, y: 80 + 60 * sin(Double(i) / 9 + Double(t))) }
        }
        let trazos = try XCTUnwrap(FirmaCapturada.normalizar(curvas, lienzo: CGSize(width: 300, height: 160)))
        let total = trazos.reduce(0) { $0 + $1.count }
        XCTAssertEqual(trazos.count, 200)
        XCTAssertLessThanOrEqual(total, 5000)
        var lejos = 0.0
        for (c, t) in zip(curvas, trazos) {
            let linea = t.map { CGPoint(x: $0[0], y: $0[1]) }
            for p in c {
                let q = CGPoint(x: p.x / 300, y: p.y / 300)
                lejos = max(lejos, zip(linea, linea.dropFirst()).map { FirmaCapturada.distancia(q, $0, $1) }.min()!)
            }
        }
        XCTAssertLessThan(lejos, 0.02, "ningún punto se movió más de 6 puntos de pantalla")
    }

    func testLoQueNoEsFirma() {
        let lienzo = CGSize(width: 320, height: 160)
        XCTAssertNil(FirmaCapturada(PKDrawing(), lienzo: lienzo, metodo: .dedo))
        XCTAssertNil(FirmaCapturada(PKDrawing(strokes: [trazo([CGPoint(x: 10, y: 10)])]), lienzo: lienzo, metodo: .dedo), "un punto")
        let raya = trazo([CGPoint(x: 10, y: 10), CGPoint(x: 90, y: 20)])
        XCTAssertNil(FirmaCapturada(PKDrawing(strokes: Array(repeating: trazo([CGPoint(x: 10, y: 10)]), count: 201)), lienzo: lienzo, metodo: .dedo), "muchos puntos")
        XCTAssertNotNil(FirmaCapturada(PKDrawing(strokes: Array(repeating: raya, count: 200)), lienzo: lienzo, metodo: .dedo))
    }

    func testUnTrazoQueSeSalioDelLienzoNoSeRecorta() throws {
        let t = try XCTUnwrap(FirmaCapturada.normalizar([[CGPoint(x: -20, y: 40), CGPoint(x: 340, y: 40)]], lienzo: CGSize(width: 320, height: 160)))
        XCTAssertEqual(t, [[[0, 0.1111], [1, 0.1111]]])
    }

    // MARK: Edad

    func testLaEdadIgualQueElContrato() throws {
        struct Casos: Decodable {
            struct P: Decodable { var nacimiento: String?, edad: Int?, edadEn: String? }
            struct Caso: Decodable { var id: String, paciente: P, hoy: String, esperado: Int? }
            var anioEstimado: [Caso], edadMostrada: [Caso]
        }
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "casos-edad", withExtension: "json"))
        let c = try JSONDecoder().decode(Casos.self, from: Data(contentsOf: url))
        XCTAssertFalse(c.anioEstimado.isEmpty || c.edadMostrada.isEmpty)
        for x in c.anioEstimado { XCTAssertEqual(Edad.anioEstimado(nacimiento: x.paciente.nacimiento, edad: x.paciente.edad, edadEn: x.paciente.edadEn, hoy: x.hoy), x.esperado, x.id) }
        for x in c.edadMostrada { XCTAssertEqual(Edad.mostrada(nacimiento: x.paciente.nacimiento, edad: x.paciente.edad, edadEn: x.paciente.edadEn, hoy: x.hoy), x.esperado, x.id) }
    }

    func testCorregirLaEdadSiempreLlevaSuFecha() throws {
        let s = try telefono()
        try s.importar([PacienteDTO(id: "p-prueba-001", folio: "F", nombre: "A", apellidoPaterno: "B", edad: 47, comunidad: "C",
                                    consentimiento: "2024-11-21T10:00:00Z", creadaPor: "x", creada: "2024-11-21T10:00:00Z", edadEn: "2020-01-01")])
        let p = try ficha("p-prueba-001", s)
        XCTAssertEqual(p.edadActual, Edad.mostrada(nacimiento: nil, edad: 47, edadEn: "2020-01-01"))
        XCTAssertGreaterThan(p.edadActual!, 50)
        try s.repositorio.actualizar(p, campos: ["edad": 55])
        XCTAssertEqual(try eventos(s).first?.dto?.actualizacion?.campos, ["edad": 55, "edadEn": .texto(Dia.hoy)])
        XCTAssertEqual(p.edadActual, 55)
    }

    // MARK: Revisión

    func testLaColaDeDuplicadosSePidePorPaginas() async throws {
        let s = try telefono()
        servidor.estorbo = { ruta, c, t in ruta == "duplicados" ? (200, #"{"pares":[],"total":73,"siguiente":"a+b/c"}"#) : (c, t) }
        let p = try await s.api.duplicados()
        XCTAssertEqual(p.total, 73)
        _ = try await s.api.duplicados(cursor: p.siguiente)
        XCTAssertEqual(servidor.peticiones.last?.consulta, ["limite": "50", "cursor": "a+b/c"])
    }

    func testUnConflictoDeEstudioTraeLosDosCompletos() throws {
        let c = try JSONDecoder().decode(ConflictoDTO.self, from: Data(#"""
        {"id":"c1","pacienteId":"p1","autor":"x","creado":"2026-12-23T10:00:00Z","tipo":"estudio","motivo":"contenido-distinto","campos":[],
         "propuesto":{"id":"e1","tipo":"mastografia","resultado":"anormal","otro":{"a":[1]}},"actual":{"id":"e1","tipo":"mastografia","resultado":"normal"}}
        """#.utf8))
        XCTAssertTrue(c.agregaRegistro)
        XCTAssertEqual(c.propuesto?.valores["resultado"], "anormal")
        XCTAssertEqual(c.actual?.valores["resultado"], "normal")
        XCTAssertNil(c.propuesto?.valores["otro"])
    }

    // MARK: Quien ya tenía la app

    /// `almacen-v1-cola.store` lo escribió la app de antes del protocolo 1, con cuatro eventos sin mandar.
    func testLaColaDeLaVersionAnteriorSeMandaCompleta() async throws {
        let origen = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "almacen-v1-cola", withExtension: "store"))
        let carpeta = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: carpeta, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: carpeta) }
        let url = carpeta.appending(path: "default.store")
        try FileManager.default.copyItem(at: origen, to: url)
        let almacen = Almacen(url: url)
        let ctx = try XCTUnwrap(almacen.contenedor, almacen.falla ?? "").mainContext
        // La que ya estaba en el servidor cuando se corrigió sin señal.
        servidor.base.pacientes["p-prueba-001"] = ["id": "p-prueba-001", "nombre": "Leocadia", "version": 3]

        let s = try telefono(ctx)
        XCTAssertEqual(s.pendientes, 4)
        XCTAssertTrue(s.rechazados.isEmpty)
        let leocadia = try ficha("p-prueba-001", s)
        XCTAssertEqual(leocadia.idExterno, "X-9", "el número no se pierde al cambiar de nombre el campo")
        XCTAssertEqual(leocadia.edadDesde, leocadia.edadEn, "la edad es del día en que se corrigió, no del alta")
        XCTAssertEqual(leocadia.consentimientoFirmado, Data("trazo-viejo".utf8))
        XCTAssertEqual(try todas(Estudio.self, s).first?.interpretadoPor != nil, true)
        let creado = try XCTUnwrap(try eventos(s).first { $0.tipo == "actualizacion" }).creado

        let r = try await s.sincronizar()
        XCTAssertEqual(s.rechazados.map(\.motivo), [])
        XCTAssertEqual(r.aplicados, 4)
        XCTAssertEqual(s.pendientes, 0)
        let enServidor = try XCTUnwrap(servidor.base.pacientes["p-prueba-001"])
        XCTAssertEqual(enServidor["idExterno"] as? String, "X-9")
        XCTAssertEqual(enServidor["edadEn"] as? String, Dia.texto(creado), "el día en que se dijo, no el de hoy")
        XCTAssertEqual(leocadia.edadEn, Dia.texto(creado), "el teléfono y el servidor usan la misma fecha")

        // Y se vuelve a abrir igual.
        let otra = Almacen(url: url)
        XCTAssertEqual(try otra.contenedor?.mainContext.fetchCount(FetchDescriptor<EventoPendiente>()), 4)
    }

    func testUnRegistroIlegibleSeQuedaALaVistaYNoDetieneLaCola() async throws {
        let s = try telefono()
        s.contexto.insert(EventoPendiente(tipo: "estudio", payload: Data("{roto".utf8), creado: .distantPast))
        try alta(en: s)
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.pacientes.count, 1)
        XCTAssertEqual(s.rechazados.map(\.motivo), ["ilegible"])
        XCTAssertEqual(s.pendientes, 1)
    }

    func testUnaColaGrandeSeParteSinPasarDelPeso() async throws {
        let s = try telefono()
        for i in 0..<130 { try alta("Nombre\(i)", en: s) }
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.pacientes.count, 130)
        XCTAssertEqual(servidor.base.registros.count, 130)
        XCTAssertGreaterThanOrEqual(servidor.pedidas("sync"), 3)
        XCTAssertEqual(s.pendientes, 0)
    }
}
