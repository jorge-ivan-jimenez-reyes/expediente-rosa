import XCTest
import SwiftData
@testable import ExpedienteRosa

/// Carril A. La prueba con servidor escribe en él, así que solo corre si se dice en cuál:
/// `TEST_RUNNER_API_PRUEBAS=http://localhost:8787/api xcodebuild test …`. La contraseña es la de la demo, o la de `TEST_RUNNER_CLAVE_PRUEBAS`.
@MainActor
final class SyncTests: XCTestCase {
    let caida = ClienteAPI(base: URL(string: "http://127.0.0.1:1/api")!, espera: 3)
    var real = ClienteAPI(base: URL(string: ProcessInfo.processInfo.environment["API_PRUEBAS"] ?? "http://127.0.0.1:1/api")!, token: { nil })

    /// La API local pide sesión: entra con la cuenta de la demo (`pnpm usuario demo`).
    private func entrarAlReal() async throws {
        let e = try await real.entrar(usuario: "coordinacion", contrasena: ProcessInfo.processInfo.environment["CLAVE_PRUEBAS"] ?? "demo-rosa-2026")
        let token = e.token
        real.token = { token }
    }
    let firma = FirmaCapturada.demo

    private func nuevoContexto() throws -> ModelContext {
        let c = try ModelContainer(for: Schema(Esquema.modelos), configurations: ModelConfiguration(isStoredInMemoryOnly: true))
        addTeardownBlock { _ = c }   // retiene el contenedor mientras dura la prueba
        return c.mainContext
    }

    // A1
    func testAltaGuardaPacienteYEventoJuntos() throws {
        let ctx = try nuevoContexto()
        let sync = Sincronizador(contexto: ctx, api: caida, vigilarRed: false)
        let p = try sync.repositorio.alta(NuevaPaciente(nombre: "Herminia", apellidoPaterno: "Zacarías", edad: 47, comunidad: "Prueba"), firma: firma, texto: .demo)
        XCTAssertEqual(try ctx.fetchCount(FetchDescriptor<Paciente>()), 1)
        XCTAssertEqual(sync.pendientes, 2, "el alta y la firma")
        let ev = try XCTUnwrap(try ctx.fetch(FetchDescriptor<EventoPendiente>(sortBy: [SortDescriptor(\.creado)])).first)
        XCTAssertEqual(ev.tipo, "alta")
        XCTAssertEqual(ev.dto?.paciente?.id, p.id)
        XCTAssertEqual(p.consentimientoFirmado, firma.dibujo)
    }

    func testAltaSinFirmaNoGuardaNada() throws {
        let ctx = try nuevoContexto()
        let repo = Repositorio(contexto: ctx)
        XCTAssertThrowsError(try repo.alta(NuevaPaciente(nombre: "A", apellidoPaterno: "B", comunidad: "C"), firma: FirmaCapturada(dibujo: Data(), metodo: .dedo, trazos: []), texto: .demo))
        XCTAssertThrowsError(try repo.alta(NuevaPaciente(nombre: "A", apellidoPaterno: "B", nacimiento: "2/3/79", comunidad: "C"), firma: firma, texto: .demo))
        XCTAssertEqual(try ctx.fetchCount(FetchDescriptor<Paciente>()), 0)
        XCTAssertEqual(try ctx.fetchCount(FetchDescriptor<EventoPendiente>()), 0)
    }

    func testHistorialMasRecientePrimero() throws {
        let ctx = try nuevoContexto()
        let repo = Repositorio(contexto: ctx)
        let p = try repo.alta(NuevaPaciente(nombre: "Herminia", apellidoPaterno: "Zacarías", edad: 47, comunidad: "Prueba"), firma: firma, texto: .demo)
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
        // Con cuenta de médico, que sí puede verlo. A enfermería se le quita: AuditoriaIphoneTests.test01.
        let rol = UserDefaults.standard.string(forKey: "rol")
        UserDefaults.standard.set(Rol.medico.rawValue, forKey: "rol")
        defer { UserDefaults.standard.set(rol, forKey: "rol") }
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
        let comunidad = "Prueba-XCTest-\(UUID().uuidString.prefix(6))"
        var ids: [String] = []
        for (n, a) in [("Herminia", "Zacarías"), ("Leocadia", "Xolalpa"), ("Petra", "Ocotlán")] {
            ids.append(try sync.repositorio.alta(NuevaPaciente(nombre: n, apellidoPaterno: a, edad: 40, comunidad: comunidad), firma: firma, texto: .demo).id)
        }
        XCTAssertEqual(sync.pendientes, 6)
        do { try await sync.sincronizar(); XCTFail("con servidor caído debía fallar") } catch {}
        XCTAssertEqual(sync.pendientes, 6, "no se borra nada si el servidor no confirmó")

        let copias = try ctx.fetch(FetchDescriptor<EventoPendiente>()).map { ($0.llave, $0.tipo, $0.payload) }
        sync.api = real
        let r = try await sync.sincronizar()
        XCTAssertEqual(r.aplicados, 6)
        XCTAssertEqual(sync.pendientes, 0)
        let enServidor = try await (real.pacientes(comunidad: comunidad).lista ?? []).map(\.id)
        XCTAssertTrue(Set(ids).isSubset(of: Set(enServidor)))

        // El teléfono perdió la respuesta y reenvía lo mismo.
        for ev in try ctx.fetch(FetchDescriptor<EventoPendiente>()) { ctx.delete(ev) }
        try ctx.save()
        for (l, t, p) in copias { ctx.insert(EventoPendiente(llave: l, tipo: t, payload: p)) }
        try ctx.save(); sync.actualizarPendientes()
        let r2 = try await sync.sincronizar()
        XCTAssertEqual(r2.aplicados, 0)
        XCTAssertEqual(r2.repetidos, 6)
        let despues = try await (real.pacientes(comunidad: comunidad).lista ?? []).filter { ids.contains($0.id) }
        XCTAssertEqual(despues.count, 3)
    }

    /// SYNC-02 contra el servidor: B corrige primero; las dos de A, hechas sin señal, chocan y lo de B se queda.
    func testDosCorreccionesSinSenalNoPisanLaDeOtroTelefono() async throws {
        try XCTSkipIf(ProcessInfo.processInfo.environment["API_PRUEBAS"] == nil, "sin API_PRUEBAS")
        try await entrarAlReal()
        let comunidad = "Prueba-XCTest-\(UUID().uuidString.prefix(6))"
        let a = Sincronizador(contexto: try nuevoContexto(), api: real, autor: "tel-a", vigilarRed: false)
        let b = Sincronizador(contexto: try nuevoContexto(), api: real, autor: "tel-b", vigilarRed: false)
        let enA = try a.repositorio.alta(NuevaPaciente(nombre: "Herminia", apellidoPaterno: "Zacarías", edad: 47, comunidad: comunidad), firma: firma, texto: .demo)
        try await a.sincronizar()
        try await b.prepararJornada(comunidad: comunidad)
        let enB = try XCTUnwrap(b.repositorio.pacientes().first)

        try b.repositorio.actualizar(enB, campos: ["nombre": "DeB"])
        try await b.sincronizar()
        try a.repositorio.actualizar(enA, campos: ["nombre": "DeA-1"])
        try a.repositorio.actualizar(enA, campos: ["nombre": "DeA-2"])
        let r = try await a.sincronizar()

        XCTAssertEqual(r.conflictos, 1)
        let enServidor = try await (real.pacientes(comunidad: comunidad).lista ?? [])
        XCTAssertEqual(enServidor.map(\.nombre), ["DeB"])
        let suyos = try await real.conflictos().filter { $0.pacienteId == enA.id }
        XCTAssertEqual(suyos.map { $0.campos.map(\.propuesto) }, [["DeA-2"]])
    }

    /// El contrato común contra la API: dos teléfonos dan de alta a la misma señora, coordinación las une y el otro
    /// teléfono se entera, con su estudio y su firma. El texto y la etiqueta salen de la organización del servidor.
    func testDosTelefonosConLaMismaSenoraContraLaAPI() async throws {
        try XCTSkipIf(ProcessInfo.processInfo.environment["API_PRUEBAS"] == nil, "sin API_PRUEBAS")
        try await entrarAlReal()
        let comunidad = "Prueba-XCTest-\(UUID().uuidString.prefix(6))"
        let a = Sincronizador(contexto: try nuevoContexto(), api: real, autor: "tel-a", vigilarRed: false)
        let b = Sincronizador(contexto: try nuevoContexto(), api: real, autor: "tel-b", vigilarRed: false)
        await a.bajarOrganizacion(); await b.bajarOrganizacion()
        let texto = try XCTUnwrap(a.organizacion.consentimiento)
        XCTAssertNotEqual(a.organizacion.nombre, Organizacion.neutra.nombre)

        let enA = try a.repositorio.alta(NuevaPaciente(nombre: "Herminia", apellidoPaterno: "Zacarías", apellidoMaterno: "Luna", edad: 47, comunidad: comunidad, idExterno: "X-\(comunidad.suffix(6))"),
                                         firma: firma, texto: texto)
        let enB = try b.repositorio.alta(NuevaPaciente(nombre: "Erminia", apellidoPaterno: "Zacarias", apellidoMaterno: "Luna", edad: 47, comunidad: comunidad),
                                         firma: firma, texto: texto)
        try b.repositorio.agregarEstudio(NuevoEstudio(tipo: .mastografia, resultado: .anormal, nota: "ficticia", clasificacion: "BI-RADS 4"), a: enB)
        for s in [a, b] {
            try await s.sincronizar()
            XCTAssertNil(s.fallaEnvio); XCTAssertNil(s.fallaDecisiones); XCTAssertEqual(s.rechazados.map(\.motivo), []); XCTAssertEqual(s.pendientes, 0)
        }

        var cursor: String?, par: ParDuplicado?
        repeat {
            let pagina = try await real.duplicados(cursor: cursor, limite: 1)   // de a uno: también prueba las páginas
            par = pagina.pares.first { Set([$0.a?.id, $0.b?.id]) == [enA.id, enB.id] }
            cursor = pagina.siguiente
        } while par == nil && cursor != nil
        let suyo = try XCTUnwrap(par)
        let queda = try XCTUnwrap(suyo.a?.id), sale = try XCTUnwrap(suyo.b?.id)
        try await real.resolver(suyo, unir: true)

        // Un estudio capturado sin señal con la ficha que ya no está viva.
        let otra = sale == enB.id ? b : a, ficha = sale == enB.id ? enB : enA
        try otra.repositorio.agregarEstudio(NuevoEstudio(tipo: .papanicolaou), a: ficha)
        try await otra.sincronizar()
        XCTAssertNil(otra.fallaDecisiones); XCTAssertEqual(otra.pendientes, 0)
        XCTAssertEqual(ficha.fusionadaEn, queda)
        let enServidor = try await real.paciente(id: queda)
        XCTAssertEqual(Set(enServidor?.estudios?.map(\.tipo) ?? []), ["mastografia", "papanicolaou"])
        XCTAssertEqual(enServidor?.edadEn, Dia.hoy)
        let viva = try XCTUnwrap(otra.repositorio.pacientes().first { $0.id == queda })
        XCTAssertTrue(otra.repositorio.historial(de: viva).contains { $0.tipo == .papanicolaou })

        // Repetir no cambia nada, y la bajada con ETag tampoco.
        try await otra.prepararJornada(comunidad: comunidad)
        try await otra.sincronizar()
        XCTAssertEqual(otra.repositorio.pacientes(comunidad: comunidad).filter { $0.fusionadaEn == nil }.map(\.id), [queda])
    }

    /// Para el servidor, una ficha que perdió al restaurarse y una que nunca tuvo son lo mismo: contesta 404. Sin tocar la base.
    func testVolverARegistrarContraLaAPI() async throws {
        try XCTSkipIf(ProcessInfo.processInfo.environment["API_PRUEBAS"] == nil, "sin API_PRUEBAS")
        try await entrarAlReal()
        let s = Sincronizador(contexto: try nuevoContexto(), api: real, autor: "tel-d", vigilarRed: false)
        await s.bajarOrganizacion()
        let texto = try XCTUnwrap(s.organizacion.consentimiento)
        let id = UUID().uuidString, comunidad = "Prueba-XCTest-\(id.prefix(6))"
        try s.importar([Paciente(id: id, nombre: "Leocadia", apellidoPaterno: "Xolalpa", edad: 52, edadEn: Dia.hoy, comunidad: comunidad, consentimiento: .now, creadaPor: "otro").dto])
        let p = try XCTUnwrap(try s.uniones.ficha(id)), folio = p.folio
        try s.repositorio.agregarEstudio(NuevoEstudio(tipo: .mastografia), a: p)
        try await s.sincronizar()
        XCTAssertEqual(s.rechazados.map(\.motivo), ["paciente-pendiente", "paciente-pendiente"]); XCTAssertTrue(p.noEsta)

        try s.repositorio.alta(NuevaPaciente(p), firma: firma, texto: texto, deNuevo: p)
        try await s.sincronizar()
        XCTAssertEqual(s.pendientes, 0); XCTAssertNil(s.fallaDecisiones); XCTAssertFalse(p.noEsta)
        let suyas = try await real.pacientes(comunidad: comunidad).lista ?? []
        XCTAssertEqual(suyas.map(\.id), [id]); XCTAssertEqual(suyas.first?.folio, folio)
        XCTAssertEqual(suyas.first?.estudios?.count, 1); XCTAssertEqual(suyas.first?.visitas?.count, 1); XCTAssertEqual(suyas.first?.firmaGuardada, true)
    }

    /// Otro contenido con el mismo id queda en conflicto, y un dato que el servidor no acepta se queda en la cola.
    func testConflictoYRechazoContraLaAPI() async throws {
        try XCTSkipIf(ProcessInfo.processInfo.environment["API_PRUEBAS"] == nil, "sin API_PRUEBAS")
        try await entrarAlReal()
        let s = Sincronizador(contexto: try nuevoContexto(), api: real, autor: "tel-c", vigilarRed: false)
        let p = try s.repositorio.alta(NuevaPaciente(nombre: "Petra", apellidoPaterno: "Ocotlán", edad: 51, comunidad: "Prueba-XCTest-\(UUID().uuidString.prefix(6))"), firma: firma, texto: .demo)
        let v = try s.repositorio.registrarVisita(p)
        try await s.sincronizar()
        XCTAssertEqual(s.pendientes, 0)

        v.motivo = "otro motivo"
        s.contexto.insert(EventoPendiente(tipo: "visita", payload: try JSONEncoder().encode(v.dto)))
        var mala = v.dto; mala.id = UUID().uuidString; mala.comunidad = ""
        s.contexto.insert(EventoPendiente(tipo: "visita", payload: try JSONEncoder().encode(mala)))
        try s.contexto.save()
        let r = try await s.sincronizar()
        XCTAssertEqual(r.conflictos, 1)
        XCTAssertEqual(s.rechazados.map(\.motivo), ["dato-invalido:visita.comunidad"])
        let suyos = try await real.conflictos().filter { $0.pacienteId == p.id }
        XCTAssertEqual(suyos.count, 1)
        try await real.resolver(try XCTUnwrap(suyos.first), aceptar: true)
        let quedan = try await real.conflictos().filter { $0.pacienteId == p.id }
        XCTAssertEqual(quedan.count, 0)
    }

    /// Diez firmas del tamaño máximo no caben en un envío (2 MB): el teléfono parte el lote y llegan todas.
    func testDiezFirmasDelTamanoMaximoContraLaAPI() async throws {
        try XCTSkipIf(ProcessInfo.processInfo.environment["API_PRUEBAS"] == nil, "sin API_PRUEBAS")
        try await entrarAlReal()
        let s = Sincronizador(contexto: try nuevoContexto(), api: real, autor: "tel-d", vigilarRed: false)
        await s.bajarOrganizacion()
        let texto = try XCTUnwrap(s.organizacion.consentimiento), comunidad = "Prueba-XCTest-\(UUID().uuidString.prefix(6))"
        let trazo = (0..<FirmaCapturada.maxPuntos).map { i in [Double(i) / 5000 + 0.0000123456789, 0.123456789012345678] }
        for i in 0..<10 {
            try s.repositorio.alta(NuevaPaciente(nombre: "Firma \(i)", apellidoPaterno: "Prueba", edad: 50, comunidad: comunidad),
                                   firma: FirmaCapturada(dibujo: Data([1]), metodo: .dedo, trazos: [trazo]), texto: texto)
        }
        let r = try await s.sincronizar()
        XCTAssertEqual(s.rechazados.map(\.motivo), []); XCTAssertEqual(s.pendientes, 0); XCTAssertEqual(r.aplicados, 20)
        let lista = try await real.pacientes(comunidad: comunidad).lista
        XCTAssertEqual(lista?.count, 10)
    }

    /// Enfermería no recibe el resultado, pero sí tiene que poder saber si el estudio está: con eso se revisa el recibo.
    func testElReciboSeRevisaConLoQueEnfermeriaPuedeVerDeLaAPI() async throws {
        try XCTSkipIf(ProcessInfo.processInfo.environment["API_PRUEBAS"] == nil, "sin API_PRUEBAS")
        let d = UserDefaults.standard, antes = ["login", "nombre", "rol"].map { ($0, d.object(forKey: $0)) }
        defer { for (k, v) in antes { d.set(v, forKey: k) } }
        let entra = { (login: String, rol: Rol) in d.set(login, forKey: "login"); d.set(login, forKey: "nombre"); d.set(rol.rawValue, forKey: "rol") }
        let ctx = try nuevoContexto()
        entra("medica", .medico)
        try await entrarAlReal()
        let s = Sincronizador(contexto: ctx, api: real, autor: "tel-recibo", vigilarRed: false)
        let p = try s.repositorio.alta(NuevaPaciente(nombre: "Eufrosina", apellidoPaterno: "Prueba", edad: 51, comunidad: "Prueba-XCTest-\(UUID().uuidString.prefix(6))"), firma: firma, texto: .demo)
        let e = try s.repositorio.agregarEstudio(NuevoEstudio(tipo: .mastografia, resultado: .anormal, clasificacion: "BI-RADS 4"), a: p)

        entra("enfermera", .enfermeria)
        let token = try await real.entrar(usuario: "enfermera", contrasena: ProcessInfo.processInfo.environment["CLAVE_PRUEBAS"] ?? "demo-rosa-2026").token
        s.api.token = { token }
        try await s.sincronizar()
        let recibo = try XCTUnwrap(try ctx.fetch(FetchDescriptor<ReciboEstudio>()).first)
        XCTAssertEqual(recibo.id, e.id)

        // Como si el servidor se hubiera restaurado: a uno lo tiene y al otro no.
        let otro = ReciboEstudio(id: UUID().uuidString, pacienteId: p.id, fecha: .now, capturo: "medica", subio: "enfermera", enConflicto: false)
        ctx.insert(otro)
        try XCTUnwrap(try ctx.fetch(FetchDescriptor<EstadoSync>()).first).epoca = "otra"
        try ctx.save()
        try await s.sincronizar()
        XCTAssertNil(s.fallaDecisiones)
        XCTAssertEqual(s.perdidos.map(\.id), [otro.id])
        XCTAssertFalse(recibo.porRevisar)
    }

    /// El servidor vuelve a un respaldo anterior a una captura ya confirmada: el teléfono la manda de nuevo y queda una sola vez.
    /// Regresa la base de `VALKEY_PRUEBAS` (host:puerto) con un RDB real, así que solo va contra un Valkey desechable
    /// arrancado con `--save '' --enable-debug-command yes`.
    func testUnRespaldoRestauradoRecibeDeNuevoLoConfirmadoUnaSolaVez() async throws {
        let entorno = ProcessInfo.processInfo.environment
        try XCTSkipIf(entorno["API_PRUEBAS"] == nil || entorno["VALKEY_PRUEBAS"] == nil, "sin API_PRUEBAS y VALKEY_PRUEBAS")
        let valkey = try ValkeyDePrueba(try XCTUnwrap(entorno["VALKEY_PRUEBAS"]))
        try await entrarAlReal()
        let comunidad = "Prueba-XCTest-\(UUID().uuidString.prefix(6))"
        let s = Sincronizador(contexto: try nuevoContexto(), api: real, autor: "tel-r", vigilarRed: false)
        await s.bajarOrganizacion()
        let texto = try XCTUnwrap(s.organizacion.consentimiento)

        let antes = try s.repositorio.alta(NuevaPaciente(nombre: "Amparo", apellidoPaterno: "Quiroz", edad: 44, comunidad: comunidad), firma: firma, texto: texto)
        try await s.sincronizar()
        XCTAssertEqual(try valkey.manda("SAVE"), "OK")   // el respaldo

        let despues = try s.repositorio.alta(NuevaPaciente(nombre: "Leonila", apellidoPaterno: "Barragán", edad: 58, comunidad: comunidad), firma: firma, texto: texto)
        try s.repositorio.agregarEstudio(NuevoEstudio(tipo: .mastografia, resultado: .anormal, clasificacion: "BI-RADS 4"), a: despues)
        try await s.sincronizar()
        XCTAssertEqual(s.pendientes, 0)
        let confirmada = try await real.paciente(id: despues.id)
        XCTAssertNotNil(confirmada)

        // Lo mismo que scripts/restaurar.sh: carga el respaldo, pone otra época, cierra sesiones y suspende cuentas.
        let epoca = try valkey.manda("GET", "epoca")
        XCTAssertEqual(try valkey.manda("DEBUG", "RELOAD", "NOSAVE"), "OK")
        XCTAssertEqual(try valkey.manda("GET", "epoca"), epoca)
        let nueva = UUID().uuidString.lowercased()
        _ = try valkey.manda("EVAL", """
            for _,k in ipairs(redis.call('KEYS','sesion:*')) do redis.call('DEL',k) end
            for _,k in ipairs(redis.call('KEYS','usuario:*')) do redis.call('HSET',k,'suspendida','prueba') redis.call('HDEL',k,'generacion') end
            redis.call('SET','epoca',ARGV[1]) return 'ok'
            """, "0", nueva)

        // Con la sesión cerrada no se pierde ni se da por mandado nada.
        do { try await s.sincronizar(); XCTAssertNotNil(s.fallaDecisiones) } catch { XCTAssertEqual(error as? ErrorSync, .sesionVencida) }
        XCTAssertTrue(s.necesitaEntrar)

        _ = try valkey.manda("EVAL", "for _,k in ipairs(redis.call('KEYS','usuario:*')) do redis.call('HDEL',k,'suspendida') redis.call('HSET',k,'generacion',ARGV[1]) end return 'ok'", "0", nueva)
        try await entrarAlReal()
        s.api = real
        let perdida = try await real.paciente(id: despues.id)
        XCTAssertNil(perdida, "el respaldo no la tenía")

        let r = try await s.sincronizar()
        XCTAssertNil(s.fallaDecisiones); XCTAssertEqual(s.pendientes, 0); XCTAssertEqual(s.rechazados.map(\.motivo), [])
        XCTAssertEqual(r.aplicados, 4, "alta, firma, estudio y la visita de ese día"); XCTAssertEqual(r.repetidos, 2, "lo que el respaldo sí tenía"); XCTAssertEqual(r.conflictos, 0)
        XCTAssertNotNil(s.aviso)

        let otraVez = try await s.sincronizar()
        XCTAssertEqual(otraVez.confirmados, 0)
        let lista = try await real.pacientes(comunidad: comunidad).lista ?? []
        XCTAssertEqual(lista.map(\.id).sorted(), [antes.id, despues.id].sorted())
        let recuperada = try await real.paciente(id: despues.id)
        XCTAssertEqual(recuperada?.estudios?.count, 1)
        XCTAssertEqual(try valkey.manda("ZCARD", "paciente:\(despues.id):visitas"), "1")
        XCTAssertEqual(try valkey.manda("ZCARD", "paciente:\(despues.id):consentimientos"), "1")
        XCTAssertEqual(try valkey.manda("GET", "epoca"), nueva)
    }
}

/// Lo mínimo del protocolo de Valkey para hacer de quien restaura el servidor.
private final class ValkeyDePrueba {
    private let entrada: InputStream, salida: OutputStream

    init(_ destino: String) throws {
        let partes = destino.split(separator: ":").map(String.init)
        guard partes.count == 2, ["127.0.0.1", "localhost"].contains(partes[0]), let puerto = Int(partes[1]) else { throw URLError(.badURL) }
        var i: InputStream?, o: OutputStream?
        Stream.getStreamsToHost(withName: partes[0], port: puerto, inputStream: &i, outputStream: &o)
        guard let i, let o else { throw URLError(.cannotConnectToHost) }
        (entrada, salida) = (i, o); i.open(); o.open()
    }

    deinit { entrada.close(); salida.close() }

    func manda(_ partes: String...) throws -> String? {
        let datos = Array(("*\(partes.count)\r\n" + partes.map { "$\($0.utf8.count)\r\n\($0)\r\n" }.joined()).utf8)
        guard salida.write(datos, maxLength: datos.count) == datos.count else { throw URLError(.cannotConnectToHost) }
        let r = try linea()
        switch r.first {
        case "+", ":": return String(r.dropFirst())
        case "$": return r == "$-1" ? nil : try linea()
        default: throw NSError(domain: r, code: 1)
        }
    }

    private func linea() throws -> String {
        var bytes: [UInt8] = [], b: UInt8 = 0
        while bytes.suffix(2) != [13, 10] {
            guard entrada.read(&b, maxLength: 1) == 1 else { throw URLError(.networkConnectionLost) }
            bytes.append(b)
        }
        return String(decoding: bytes.dropLast(2), as: UTF8.self)
    }
}


extension TextoConsentimiento {
    static let demo = Organizacion.demo.consentimiento!
}

/// Respuestas falsas del servidor, para probar la sesión sin levantar la API.
final class ServidorFalso: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var codigo = 200
    nonisolated(unsafe) static var cuerpo = Data("{}".utf8)
    nonisolated(unsafe) static var ultimaAutorizacion: String?
    /// Contesta según los eventos que llegan a /sync. Si es nil, contesta siempre `codigo` y `cuerpo`.
    nonisolated(unsafe) static var alRecibir: (@Sendable (_ eventos: [[String: Any]]) -> (Int, String))?
    /// Contesta todo, con cabeceras. Manda sobre lo demás.
    nonisolated(unsafe) static var alPedir: (@Sendable (URLRequest, Data) -> (Int, String, [String: String]))?
    /// Detiene una respuesta ya calculada hasta que se suelte el semáforo, sin detener a las demás.
    nonisolated(unsafe) static var detener: (@Sendable (_ ruta: String) -> DispatchSemaphore?)?
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.ultimaAutorizacion = request.value(forHTTPHeaderField: "Authorization")
        var (codigo, cuerpo) = (Self.codigo, Self.cuerpo)
        var cabeceras = ["Content-Type": "application/json"]
        if let alPedir = Self.alPedir {
            let r = alPedir(request, request.leerCuerpo())
            (codigo, cuerpo) = (r.0, Data(r.1.utf8))
            cabeceras.merge(r.2) { $1 }
        } else if request.url!.path.hasSuffix("/decisiones"), Self.alRecibir != nil {
            (codigo, cuerpo) = (200, Data(#"{"epoca":"epoca-1","decisiones":[],"cursor":null,"hayMas":false}"#.utf8))
        } else if let alRecibir = Self.alRecibir {
            let peticion = try? JSONSerialization.jsonObject(with: request.leerCuerpo()) as? [String: Any]
            let r = alRecibir(peticion?["eventos"] as? [[String: Any]] ?? [])
            (codigo, cuerpo) = (r.0, Data(r.1.utf8))
        }
        // -1: el servidor no contestó a tiempo. Otro negativo: se cortó la conexión.
        if codigo < 0 { client?.urlProtocol(self, didFailWithError: URLError(codigo == -1 ? .timedOut : .networkConnectionLost)); return }
        let r = HTTPURLResponse(url: request.url!, statusCode: codigo, httpVersion: nil, headerFields: cabeceras)!
        nonisolated(unsafe) let yo = self
        let entregar: @Sendable () -> Void = { [cuerpo] in
            yo.client?.urlProtocol(yo, didReceive: r, cacheStoragePolicy: .notAllowed)
            yo.client?.urlProtocol(yo, didLoad: cuerpo)
            yo.client?.urlProtocolDidFinishLoading(yo)
        }
        if let espera = Self.detener?(request.url!.path) { DispatchQueue.global().async { espera.wait(); entregar() } } else { entregar() }
    }
    override func stopLoading() {}

    /// Respuesta del protocolo 1 con el mismo estado para todos los eventos.
    static func todos(_ eventos: [[String: Any]], _ estado: String = "aplicado", _ resto: [String: Any] = [:]) -> (Int, String) {
        let r = eventos.map { ["llave": $0["llave"]!, "estado": estado].merging(resto) { $1 } }
        let d = try! JSONSerialization.data(withJSONObject: ["protocolo": 1, "epoca": "epoca-1", "resultados": r])
        return (200, String(decoding: d, as: UTF8.self))
    }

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
    override func setUp() async throws { ServidorFalso.alRecibir = nil; ServidorFalso.alPedir = nil }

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
        try sync.repositorio.alta(NuevaPaciente(nombre: "Herminia", apellidoPaterno: "Zacarías", edad: 47, comunidad: "Prueba"), firma: .demo, texto: .demo)
        do { try await sync.sincronizar(); XCTFail("debía fallar") } catch {
            XCTAssertEqual(error as? ErrorSync, .sesionVencida)
        }
        XCTAssertEqual(sync.pendientes, 2)
        XCTAssertTrue(sync.necesitaEntrar)
        XCTAssertEqual(sync.fallaEnvio, .sesionVencida)
    }

    func testLaCuentaDeCoordinacionEsCoordinadoraEnLaApp() {
        XCTAssertEqual(Cuenta(login: "a", rol: "coordinacion", nombre: "Ana").rolApp, .coordinadora)
        XCTAssertNil(Cuenta(login: "p", rol: "patologia", nombre: "Pat").rolApp)
    }
}
