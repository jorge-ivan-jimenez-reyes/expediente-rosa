import SwiftData
import XCTest
@testable import ExpedienteRosa

/// El servidor volvió a un respaldo que no tiene a una paciente dada de alta en otro teléfono.
@MainActor
final class PerdidaTests: XCTestCase {
    private let servidor = ServidorContrato()

    override func setUp() async throws {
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
    private func telefono(_ autor: String, _ ctx: ModelContext? = nil) throws -> Sincronizador {
        let s = Sincronizador(contexto: try ctx ?? contexto(), api: servidor.cliente(), autor: autor, vigilarRed: false)
        s.prepararAlVolver = false
        return s
    }
    private let datos = NuevaPaciente(nombre: "Herminia", apellidoPaterno: "Zacarías", apellidoMaterno: "Luna", edad: 47, comunidad: "Prueba")

    private func cola(_ s: Sincronizador) throws -> [EventoPendiente] {
        try s.contexto.fetch(FetchDescriptor<EventoPendiente>(sortBy: [SortDescriptor(\.creado)])).filter { $0.confirmadoEn == nil }
    }

    /// Otro teléfono la dio de alta y este la bajó. Con `antes`, lo que este capturó sin señal. Luego restauran un respaldo de antes del alta.
    private func perdida(antes: (Sincronizador, Paciente) throws -> Void = { _, _ in }) async throws -> (otro: Sincronizador, s: Sincronizador, p: Paciente) {
        let respaldo = servidor.base
        let otro = try telefono("tel-otro"), s = try telefono("tel-este")
        try otro.repositorio.alta(datos, firma: .demo, texto: .demo)
        try await otro.sincronizar()
        try await s.prepararJornada(comunidad: "Prueba")
        try await s.sincronizar()
        let p = try XCTUnwrap(s.repositorio.pacientes().first)
        try antes(s, p)
        servidor.restaurar(respaldo)
        try await s.sincronizar()
        return (otro, s, p)
    }

    // MARK: 1 y 2. Se sabe, se dice y no se le captura nada

    func testLoQueEsperaAUnaPacienteQueElServidorPerdioDiceQueHacer() async throws {
        let (_, s, p) = try await perdida { try $0.repositorio.registrarVisita($1) }
        XCTAssertEqual(s.rechazados.map(\.motivo), ["paciente-pendiente"])
        let porQue = try XCTUnwrap(s.rechazados.first?.porQue)
        XCTAssertTrue(porQue.contains("Herminia Zacarías Luna") && porQue.contains("Vuelve a registrarla"), porQue)
        XCTAssertThrowsError(try s.repositorio.agregarEstudio(NuevoEstudio(tipo: .mastografia), a: p))
        XCTAssertThrowsError(try s.repositorio.actualizar(p, campos: ["municipio": .texto("Otro")]))
        XCTAssertEqual(s.pendientes, 1)
    }

    func testSoloUn404LaDaPorPerdidaYDejaDeEstarloSiVuelveAAparecer() async throws {
        servidor.estorbo = { [servidor] ruta, codigo, cuerpo in servidor.epoca != "epoca-1" && ruta.hasPrefix("pacientes/") ? (503, "{}") : (codigo, cuerpo) }
        let (otro, s, p) = try await perdida()
        XCTAssertTrue(p.porRevisar); XCTAssertFalse(p.noEsta)
        for codigo in [-1, -2, 403] {   // tiempo agotado, sin conexión, sin permiso
            servidor.estorbo = { ruta, antes, cuerpo in ruta.hasPrefix("pacientes/") ? (codigo, "") : (antes, cuerpo) }
            try await s.sincronizar()
            XCTAssertFalse(p.noEsta, "\(codigo)")
        }
        try s.repositorio.registrarVisita(p)   // en duda se le puede capturar

        servidor.estorbo = nil
        try await s.sincronizar()
        XCTAssertTrue(p.noEsta)
        XCTAssertEqual(s.rechazados.map(\.noEsta), [true])

        try await otro.sincronizar()   // el otro teléfono la vuelve a mandar
        try await s.sincronizar()
        XCTAssertFalse(p.noEsta); XCTAssertEqual(s.pendientes, 0)
        try s.repositorio.agregarEstudio(NuevoEstudio(tipo: .mastografia), a: p)

        // La marca es de una época: si vuelven a restaurar, otra vez no se sabe.
        servidor.restaurar(.init())
        servidor.estorbo = { ruta, codigo, cuerpo in ruta.hasPrefix("pacientes/") ? (503, "{}") : (codigo, cuerpo) }
        p.noEsta = true
        try await s.sincronizar()
        XCTAssertFalse(p.noEsta); XCTAssertTrue(p.porRevisar)
    }

    func testSiSuAltaEstaEnEsteTelefonoNoSeDaPorPerdida() async throws {
        let s = try telefono("tel-este")
        let p = try s.repositorio.alta(datos, firma: .demo, texto: .demo)
        try await s.sincronizar()
        servidor.restaurar(.init())
        servidor.rechazar = { _ in ("error-interno", true) }
        try await s.sincronizar()
        XCTAssertFalse(p.noEsta)
        try s.repositorio.registrarVisita(p)
        servidor.rechazar = nil
        try await s.sincronizar()
        XCTAssertEqual(s.pendientes, 0); XCTAssertFalse(p.noEsta || p.porRevisar)
    }

    func testUnaFichaQueNoSePuedeLeerNoDetieneALasDemas() async throws {
        let s = try telefono("tel-este"), otro = try telefono("tel-otro")
        let ids = try (1...3).map { try otro.repositorio.alta(NuevaPaciente(nombre: "Ana \($0)", apellidoPaterno: "Ficticia", edad: 40, comunidad: "Prueba"), firma: .demo, texto: .demo).id }
        try await otro.sincronizar()
        try await s.prepararJornada(comunidad: "Prueba")
        try await s.sincronizar()
        servidor.restaurar(.init())
        servidor.estorbo = { ruta, codigo, cuerpo in ruta == "pacientes/" + ids[1] ? (500, "{}") : (codigo, cuerpo) }
        try await s.sincronizar()
        XCTAssertEqual(try ids.map { try XCTUnwrap(try s.uniones.ficha($0)).noEsta }, [true, false, true])
    }

    // MARK: 3. Volver a registrarla

    func testVolverARegistrarlaMandaLoQueEsperabaEnOrdenYNoDejaDos() async throws {
        let (otro, s, p) = try await perdida {
            try $0.repositorio.agregarEstudio(NuevoEstudio(tipo: .mastografia), a: $1)
            try $0.repositorio.agregarEstudio(NuevoEstudio(tipo: .papanicolaou), a: $1)
        }
        let id = p.id, folio = p.folio, creada = p.creada
        XCTAssertEqual(try cola(s).map(\.tipo), ["visita", "estudio", "estudio"])
        let antes = servidor.recibidos.count

        let nueva = try s.repositorio.alta(NuevaPaciente(p), firma: .demo, texto: .demo, deNuevo: p)
        XCTAssertEqual([nueva.id, nueva.folio], [id, folio])
        XCTAssertGreaterThan(nueva.creada, creada); XCTAssertFalse(nueva.noEsta)
        XCTAssertEqual(try s.contexto.fetchCount(FetchDescriptor<Paciente>()), 1)
        XCTAssertThrowsError(try s.repositorio.alta(NuevaPaciente(p), firma: .demo, texto: .demo, deNuevo: p)) { XCTAssertEqual($0 as? Repositorio.Falla, .yaEsta) }

        try await s.sincronizar()
        XCTAssertEqual(s.pendientes, 0)
        XCTAssertEqual(servidor.recibidos.dropFirst(antes).suffix(3).map { $0["tipo"] as? String }, ["visita", "estudio", "estudio"])
        XCTAssertEqual(servidor.base.pacientes.keys.map { $0 }, [id])
        XCTAssertEqual(servidor.base.registros.values.count { $0["_tipo"] as? String == "estudio" }, 2)
        XCTAssertEqual(servidor.base.registros.values.count { $0["_tipo"] as? String == "consentimiento" }, 1)
        XCTAssertEqual(p.firmaGuardada, true)

        // El que la dio de alta la vuelve a mandar: es la misma y decide coordinación.
        let r = try await otro.sincronizar()
        XCTAssertEqual(r.conflictos, 1); XCTAssertEqual(servidor.base.pacientes.count, 1)
    }

    func testSinFirmaNoSeVuelveARegistrar() async throws {
        let (_, s, p) = try await perdida()
        XCTAssertThrowsError(try s.repositorio.alta(NuevaPaciente(p), firma: FirmaCapturada(dibujo: Data(), metodo: .dedo, trazos: []), texto: .demo, deNuevo: p)) {
            XCTAssertEqual($0 as? Repositorio.Falla, .sinFirma)
        }
        XCTAssertTrue(p.noEsta); XCTAssertEqual(s.pendientes, 0)
    }

    // MARK: 4. Datos de otra persona

    /// contrato/casos-volver-a-registrar.json, los mismos para todas las plataformas.
    func testSePuedeVolverARegistrarIgualQueElContrato() throws {
        struct Casos: Decodable {
            struct Ficha: Decodable {
                var nombre: String, apellidoPaterno: String, apellidoMaterno: String?, nacimiento: String?, edad: Int?, edadEn: String?
                var idExterno: String?, entidadNacimiento: String?
                var paciente: Paciente {
                    let p = Paciente(nombre: nombre, apellidoPaterno: apellidoPaterno, apellidoMaterno: apellidoMaterno, nacimiento: nacimiento,
                                     edad: edad, edadEn: edadEn, comunidad: "Prueba", creadaPor: "prueba")
                    p.idExterno = idExterno; p.entidadNacimiento = entidadNacimiento
                    return p
                }
            }
            struct Caso: Decodable { var que: String, guardada: Ficha, escrita: Ficha, puede: Bool }
            var casos: [Caso]
        }
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "casos-volver-a-registrar", withExtension: "json"))
        let casos = try JSONDecoder().decode(Casos.self, from: Data(contentsOf: url)).casos
        XCTAssertGreaterThan(casos.count, 10)
        for c in casos { XCTAssertEqual(Coincidencias.puedeSerElla(c.escrita.paciente, guardada: c.guardada.paciente), c.puede, c.que) }
    }

    func testConDatosDeOtraPersonaNoSeGuardaConEseIdYDiceQueHacer() async throws {
        let (_, s, p) = try await perdida { try $0.repositorio.registrarVisita($1) }
        var otra = NuevaPaciente(p)
        otra.nombre = "Josefina"; otra.apellidoPaterno = "Ramos"; otra.apellidoMaterno = "Cruz"
        XCTAssertThrowsError(try s.repositorio.alta(otra, firma: .demo, texto: .demo, deNuevo: p)) {
            XCTAssertEqual($0 as? Repositorio.Falla, .pareceOtra)
            XCTAssertTrue($0.localizedDescription.contains("corrígelo después") && $0.localizedDescription.contains("como nueva"))
        }
        XCTAssertEqual(p.nombre, "Herminia"); XCTAssertTrue(p.noEsta); XCTAssertEqual(s.pendientes, 1)
    }

    /// Un dato que la organización dejó de pedir no se enseña: ni estorba ni se pierde.
    func testUnDatoQueYaNoSeEnsenaSeConserva() async throws {
        let (_, s, p) = try await perdida()
        p.idExterno = "FIC-1"
        var repo = s.repositorio
        repo.formulario.idExterno = .oculto
        let escrita = DatosAlta(NuevaPaciente(p), formulario: repo.formulario).paciente
        XCTAssertNil(escrita.idExterno)
        try repo.alta(escrita, firma: .demo, texto: .demo, deNuevo: p)
        XCTAssertEqual(p.idExterno, "FIC-1")
        try await s.sincronizar()
        XCTAssertEqual(servidor.base.pacientes[p.id]?["idExterno"] as? String, "FIC-1")
    }

    // MARK: 5. Una corrección de antes

    func testUnaCorreccionDeAntesNoPisaLoQueAcabaDeFirmar() async throws {
        let (_, s, p) = try await perdida { try $0.repositorio.actualizar($1, campos: ["municipio": .texto("Juxtlahuaca"), "apellidoPaterno": .texto("Sacarías")]) }
        XCTAssertEqual(s.rechazados.map(\.motivo), ["paciente-pendiente"]); XCTAssertEqual(p.apellidoPaterno, "Sacarías")
        // Firma con el apellido como estaba antes de la corrección: el servidor no vería ningún choque.
        var dicho = NuevaPaciente(p)
        dicho.apellidoPaterno = "Zacarías"
        try s.repositorio.alta(dicho, firma: .demo, texto: .demo, deNuevo: p)
        try await s.sincronizar()
        XCTAssertEqual(s.pendientes, 0)
        let enServidor = try XCTUnwrap(servidor.base.pacientes[p.id])
        XCTAssertEqual(enServidor["apellidoPaterno"] as? String, "Zacarías"); XCTAssertEqual(enServidor["municipio"] as? String, "Juxtlahuaca")
        XCTAssertEqual(p.apellidoPaterno, "Zacarías")

        // Y la que se hace después sí entra.
        try s.repositorio.actualizar(p, campos: ["municipio": .texto("Tuxpan")])
        let r = try await s.sincronizar()
        XCTAssertEqual(r.aplicados, 1); XCTAssertEqual(r.conflictos, 0)
        XCTAssertEqual(servidor.base.pacientes[p.id]?["municipio"] as? String, "Tuxpan")
    }

    // MARK: Décima ronda

    /// La visita la bajó de otro teléfono y el servidor también la perdió: el estudio de hoy no puede colgar de ella.
    func testElEstudioDeHoyNoCuelgaDeUnaVisitaQueElServidorPerdio() async throws {
        let respaldo = servidor.base
        let otro = try telefono("tel-otro"), s = try telefono("tel-este")
        let suya = try otro.repositorio.alta(datos, firma: .demo, texto: .demo)
        let vieja = try otro.repositorio.registrarVisita(suya).id
        try await otro.sincronizar()
        try await s.prepararJornada(comunidad: "Prueba")
        try await s.sincronizar()
        let p = try XCTUnwrap(s.repositorio.pacientes().first)
        XCTAssertEqual(s.repositorio.visitas(de: p).map(\.id), [vieja])
        servidor.restaurar(respaldo)
        try await s.sincronizar()
        try s.repositorio.alta(NuevaPaciente(p), firma: .demo, texto: .demo, deNuevo: p)
        let e = try s.repositorio.agregarEstudio(NuevoEstudio(tipo: .mastografia), a: p)
        XCTAssertNotEqual(e.visitaId, vieja)
        try await s.sincronizar()
        XCTAssertEqual(s.pendientes, 0)
        XCTAssertNotNil(servidor.base.registros[try XCTUnwrap(e.visitaId)])
    }

    /// Un estudio que ya esperaba conserva su visita al volver a registrarla: dice en qué jornada fue.
    func testVolverARegistrarNoBorraLaVisitaDeUnEstudioQueEspera() async throws {
        let respaldo = servidor.base
        let otro = try telefono("tel-otro"), s = try telefono("tel-este")
        let vieja = try otro.repositorio.registrarVisita(try otro.repositorio.alta(datos, firma: .demo, texto: .demo)).id
        try await otro.sincronizar()
        try await s.prepararJornada(comunidad: "Prueba")
        try await s.sincronizar()
        let p = try XCTUnwrap(s.repositorio.pacientes().first)
        let e = try s.repositorio.agregarEstudio(NuevoEstudio(tipo: .papanicolaou), a: p)
        XCTAssertEqual(e.visitaId, vieja)
        servidor.restaurar(respaldo)
        try await s.sincronizar()
        try s.repositorio.alta(NuevaPaciente(p), firma: .demo, texto: .demo, deNuevo: p)
        XCTAssertEqual(s.repositorio.visitas(de: p).map(\.id), [vieja])
    }

    /// El respaldo sí tiene a la paciente, pero no la visita que registró otro teléfono después.
    func testSiSoloSePerdioLaVisitaElEstudioDeHoyLlevaOtraYLaViejaVuelveAServirSiReaparece() async throws {
        let otro = try telefono("tel-otro"), s = try telefono("tel-este")
        let suya = try otro.repositorio.alta(datos, firma: .demo, texto: .demo)
        try await otro.sincronizar()
        let respaldo = servidor.base
        let vieja = try otro.repositorio.registrarVisita(suya).id
        try await otro.sincronizar()
        try await s.prepararJornada(comunidad: "Prueba")
        try await s.sincronizar()
        let p = try XCTUnwrap(s.repositorio.pacientes().first)
        XCTAssertEqual(try s.repositorio.visita(de: p, dia: .now)?.id, vieja)
        servidor.restaurar(respaldo)
        try await s.sincronizar()
        XCTAssertFalse(p.noEsta)
        XCTAssertNil(try s.repositorio.visita(de: p, dia: .now))
        try await otro.sincronizar()   // quien la registró la vuelve a mandar
        try await s.prepararJornada(comunidad: "Prueba")
        XCTAssertEqual(try s.repositorio.visita(de: p, dia: .now)?.id, vieja)
    }

    /// Este teléfono solo había bajado la comunidad: todavía no hablaba de nada más con el servidor cuando lo restauraron.
    func testLaPrimeraDescargaYaSabeDeQueBaseEs() async throws {
        let otro = try telefono("tel-otro"), s = try telefono("tel-este")
        let suya = try otro.repositorio.alta(datos, firma: .demo, texto: .demo)
        try await otro.sincronizar()
        let respaldo = servidor.base
        try otro.repositorio.registrarVisita(suya)
        try await otro.sincronizar()
        servidor.estorbo = { $0 == "decisiones" ? (503, "{}") : ($1, $2) }   // solo alcanzó la señal para la lista
        try await s.prepararJornada(comunidad: "Prueba")
        servidor.estorbo = nil
        servidor.restaurar(respaldo)
        try await s.sincronizar()
        XCTAssertNil(try s.repositorio.visita(de: try XCTUnwrap(s.repositorio.pacientes().first), dia: .now))
    }

    /// Restauran, la brigada vuelve a preparar la comunidad y sale a trabajar sin haber sincronizado.
    func testPrepararLaComunidadYaNotaQueLaBaseEsOtra() async throws {
        let otro = try telefono("tel-otro"), s = try telefono("tel-este")
        let suya = try otro.repositorio.alta(datos, firma: .demo, texto: .demo)
        try await otro.sincronizar()
        let respaldo = servidor.base
        try otro.repositorio.registrarVisita(suya)
        try await otro.sincronizar()
        try await s.prepararJornada(comunidad: "Prueba")
        try await s.sincronizar()
        servidor.restaurar(respaldo)
        try await s.prepararJornada(comunidad: "Prueba")
        let p = try XCTUnwrap(s.repositorio.pacientes().first)
        XCTAssertFalse(p.porRevisar)
        XCTAssertNil(try s.repositorio.visita(de: p, dia: .now))
    }

    /// Lo recuperado se cuenta desde ese momento: con un cero, la brigada se va creyendo que ya mandó todo.
    func testSiAlPrepararVuelveLaColaElContadorLoDice() async throws {
        let s = try telefono("tel-este"), respaldo = servidor.base
        try s.repositorio.alta(datos, firma: .demo, texto: .demo)
        try await s.sincronizar()
        XCTAssertEqual(s.pendientes, 0)
        servidor.restaurar(respaldo)
        try await s.prepararJornada(comunidad: "Prueba")
        XCTAssertEqual(s.pendientes, 2)
    }

    /// La paciente vino dos veces el mismo día: lo de la tarde va con la visita de la tarde.
    func testConDosVisitasElMismoDiaElEstudioVaConLaMasReciente() throws {
        let s = try telefono("tel-este"), p = try s.repositorio.alta(datos, firma: .demo, texto: .demo)
        let dia = Calendar.current.startOfDay(for: .now)
        let temprano = Visita(pacienteId: p.id, fecha: dia.addingTimeInterval(1), comunidad: "Norte", registradaPor: "otra")
        let tarde = Visita(pacienteId: p.id, fecha: dia.addingTimeInterval(2), comunidad: "Sur", registradaPor: "otra")
        s.contexto.insert(temprano); s.contexto.insert(tarde)
        XCTAssertEqual(try s.repositorio.agregarEstudio(NuevoEstudio(tipo: .mastografia), a: p).visitaId, tarde.id)
    }

    /// Con una señal que solo alcanza para una consulta, en cada vuelta se avanza: las que ya se sabe que no están van al final.
    func testConPocaSenalSeAcabaDePreguntarPorTodas() async throws {
        let s = try telefono("tel-este"), otro = try telefono("tel-otro")
        for i in 1...4 { try otro.repositorio.alta(NuevaPaciente(nombre: "Ana \(i)", apellidoPaterno: "Ficticia", edad: 40, comunidad: "Prueba"), firma: .demo, texto: .demo) }
        try await otro.sincronizar()
        try await s.prepararJornada(comunidad: "Prueba")
        try await s.sincronizar()
        servidor.restaurar(.init())
        for _ in 1...5 {
            var quedan = 1
            servidor.estorbo = { ruta, codigo, cuerpo in
                guard ruta.hasPrefix("pacientes/") else { return (codigo, cuerpo) }
                quedan -= 1
                return quedan >= 0 ? (codigo, cuerpo) : (-1, "")
            }
            try await s.sincronizar()
        }
        XCTAssertEqual(s.repositorio.pacientes().map(\.noEsta), [true, true, true, true])
    }

    // MARK: 6. No se borra

    func testLaFichaMarcadaSigueEnElTelefonoYDespuesDeCerrarLaApp() async throws {
        let (_, s, p) = try await perdida { try $0.repositorio.registrarVisita($1) }
        try await s.prepararJornada(comunidad: "Prueba")
        try s.borrarSincronizado()   // salir de la cuenta: se queda por la visita que falta mandar
        let otra = try telefono("tel-este", s.contexto)
        try await otra.sincronizar()
        XCTAssertEqual(otra.repositorio.pacientes().map(\.id), [p.id])
        XCTAssertTrue(try XCTUnwrap(otra.repositorio.pacientes().first).noEsta)
        XCTAssertEqual(otra.pendientes, 1)
    }

    /// `almacen-v5.store` lo escribió el código de c179237: una ficha con su alta confirmada, una visita por mandar y un recibo.
    func testAbreLoQueGuardoLaVersion5() throws {
        let carpeta = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString), url = carpeta.appending(path: "default.store")
        try FileManager.default.createDirectory(at: carpeta, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: carpeta) }
        try FileManager.default.copyItem(at: try XCTUnwrap(Bundle(for: Self.self).url(forResource: "almacen-v5", withExtension: "store")), to: url)
        let almacen = Almacen(url: url), ctx = try XCTUnwrap(almacen.contenedor, almacen.falla ?? "").mainContext
        let p = try XCTUnwrap(try ctx.fetch(FetchDescriptor<Paciente>()).first)
        XCTAssertEqual(p.nombreCompleto, "Herminia Zacarías Luna"); XCTAssertFalse(p.noEsta || p.porRevisar)
        XCTAssertEqual(try ctx.fetch(FetchDescriptor<EventoPendiente>(sortBy: [SortDescriptor(\.creado)])).map(\.tipo), ["alta", "consentimiento", "visita"])
        XCTAssertEqual(try ctx.fetch(FetchDescriptor<ReciboEstudio>()).map(\.folio), [p.folio])
    }
}
