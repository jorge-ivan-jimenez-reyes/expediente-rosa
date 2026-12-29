import SwiftData
import XCTest
@testable import ExpedienteRosa

/// Lo que protege al teléfono cuando cambia el servidor, la cuenta o la sesión.
@MainActor
final class SesionYServidorTests: XCTestCase {
    private let servidor = ServidorContrato()
    private let cuenta = Cuenta(login: "enfermera", rol: "enfermeria", nombre: "Ficticia", cedula: nil)
    private var antes: [String: Any?] = [:]

    override func setUp() async throws {
        ServidorFalso.alRecibir = nil
        for k in ["login", "nombre", "rol", "sesion_vencida", Sincronizador.llaveJornadas] { antes[k] = UserDefaults.standard.object(forKey: k) }
    }
    override func tearDown() async throws {
        ServidorFalso.alPedir = nil
        Sesion.borrar()
        for (k, v) in antes { UserDefaults.standard.set(v, forKey: k) }
    }

    private func contexto() throws -> ModelContext {
        let c = try ModelContainer(for: Schema(Esquema.modelos), configurations: ModelConfiguration(isStoredInMemoryOnly: true))
        addTeardownBlock { _ = c }
        return c.mainContext
    }

    private func telefono(_ ctx: ModelContext, _ api: ClienteAPI) -> Sincronizador {
        let s = Sincronizador(contexto: ctx, api: api, autor: "tel-sesion", vigilarRed: false)
        s.prepararAlVolver = false
        return s
    }

    @discardableResult
    private func alta(en s: Sincronizador) throws -> Paciente {
        try s.repositorio.alta(NuevaPaciente(nombre: "Herminia", apellidoPaterno: "Zacarías", edad: 47, comunidad: "Prueba"), firma: .demo, texto: .demo)
    }

    private let otro = URL(string: "https://otro.example/api")!

    private func entra(como login: String, rol: String = "enfermeria") {
        servidor.estorbo = { ruta, codigo, cuerpo in
            ruta == "sesion" ? (200, #"{"token":"nuevo","cuenta":{"login":"\#(login)","rol":"\#(rol)","nombre":"\#(login)"}}"#) : (codigo, cuerpo)
        }
    }

    private func falla(_ esperada: ErrorSync, _ que: () async throws -> Void, linea: UInt = #line) async {
        do { try await que(); XCTFail("debía fallar", line: linea) } catch { XCTAssertEqual(error as? ErrorSync, esperada, line: linea) }
    }

    // MARK: 1. Otro servidor

    func testElTokenDeUnServidorNoVaAOtro() throws {
        try Sesion.guardar(token: "del-primero", cuenta: cuenta)
        XCTAssertEqual(ClienteAPI().token(), "del-primero")
        XCTAssertNil(ClienteAPI(base: URL(string: "https://otro.example/api")!).token())
    }

    /// También si la dirección cambió con la app cerrada: el siguiente arranque no manda la cola a otro lado.
    func testLaColaDeUnServidorNoVaAOtro() async throws {
        let ctx = try contexto()
        let uno = telefono(ctx, servidor.cliente())
        try await uno.sincronizar()
        try alta(en: uno)

        var otra = servidor.cliente(); otra.base = URL(string: "https://otro.example/api")!
        let recibidos = servidor.recibidos.count, pedidas = servidor.peticiones.count
        let dos = telefono(ctx, otra)
        _ = try? await dos.sincronizar()
        XCTAssertEqual(servidor.recibidos.count, recibidos)
        XCTAssertEqual(servidor.peticiones.count, pedidas)
        XCTAssertEqual(dos.pendientes, 2)
        XCTAssertNotNil(dos.fallaEnvio)
    }

    func testConRegistrosSinMandarNoSeCambiaDeServidor() throws {
        try Sesion.guardar(token: "bueno", cuenta: cuenta)
        let s = telefono(try contexto(), servidor.cliente())
        try alta(en: s)
        XCTAssertThrowsError(try s.cambiarServidor(a: otro)) { XCTAssertEqual($0 as? ErrorSync, .conPendientes(2)) }
        XCTAssertEqual(s.api.base.host(), "falso.local")
        XCTAssertEqual(Sesion.token(), "bueno")
        XCTAssertEqual(UserDefaults.standard.string(forKey: "login"), "enfermera")
    }

    func testAlCambiarDeServidorSeEmpiezaDeCeroYSePideEntrar() async throws {
        try Sesion.guardar(token: "del-primero", cuenta: cuenta)
        let ctx = try contexto(), s = telefono(ctx, servidor.cliente())
        await s.bajarOrganizacion()
        try alta(en: s)
        try await s.sincronizar()
        XCTAssertEqual(s.organizacion.nombre, "Brigada Ficticia")

        try s.cambiarServidor(a: otro)
        XCTAssertEqual(s.api.base, otro)
        XCTAssertNil(Sesion.token()); XCTAssertNil(s.api.token())
        XCTAssertEqual(UserDefaults.standard.string(forKey: "login"), "")
        XCTAssertEqual(s.organizacion.nombre, Organizacion.neutra.nombre)
        entra(como: "enfermera")
        try await s.entrar(usuario: "enfermera", contrasena: "ficticia")
        XCTAssertEqual(try ctx.fetchCount(FetchDescriptor<Paciente>()), 0, "lo del otro servidor no se queda")
        // Al abrir otra vez sigue siendo del nuevo.
        XCTAssertNil(telefono(ctx, s.api).servidorAjeno)
    }

    /// La dirección cambió con la app cerrada y no faltaba nada por mandar.
    func testOtroServidorSinPendientesBorraLoDelAnterior() async throws {
        let ctx = try contexto(), uno = telefono(ctx, servidor.cliente())
        try alta(en: uno); try await uno.sincronizar()
        var otra = servidor.cliente(); otra.base = otro
        let dos = telefono(ctx, otra)
        XCTAssertNil(dos.servidorAjeno)
        XCTAssertEqual(try ctx.fetchCount(FetchDescriptor<Paciente>()), 0)
    }

    /// Ni la contraseña se manda mientras haya registros de otro.
    func testConRegistrosDeOtroServidorNoSeEntra() async throws {
        let ctx = try contexto()
        try alta(en: telefono(ctx, servidor.cliente()))
        var otra = servidor.cliente(); otra.base = otro
        let s = telefono(ctx, otra)
        await falla(.otroServidor("https://falso.local/api")) { try await s.entrar(usuario: "enfermera", contrasena: "ficticia") }
        XCTAssertEqual(servidor.peticiones.count, 0)
    }

    // MARK: 3. El Llavero falla

    func testSiElLlaveroFallaNoSeEntraNiCambiaLaIdentidad() async throws {
        try Sesion.guardar(token: "de-la-primera", cuenta: cuenta)
        let s = telefono(try contexto(), servidor.cliente())
        entra(como: "otra")
        for llavero in [Llavero(cambiar: { _, _ in errSecInteractionNotAllowed }),
                        Llavero(cambiar: { _, _ in errSecItemNotFound }, agregar: { _ in errSecNotAvailable })] {
            do { try await s.entrar(usuario: "otra", contrasena: "ficticia", llavero: llavero); XCTFail("debía fallar") } catch {
                guard case ErrorSync.telefono = error else { return XCTFail("\(error)") }
            }
            XCTAssertEqual(UserDefaults.standard.string(forKey: "login"), "enfermera")
            XCTAssertEqual(UserDefaults.standard.string(forKey: "nombre"), "Ficticia")
            XCTAssertEqual(Sesion.token(), "de-la-primera")
        }
        XCTAssertEqual(servidor.pedidas("sesion"), 4, "la que el servidor alcanzó a abrir se cierra")
    }

    // MARK: 2. La sesión ya no vale

    /// Debajo del candado siguen abiertos los expedientes de quien estaba: otra persona, u otro permiso, no los hereda.
    func testAlReentrarSoloSirveLaMismaCuentaConElMismoPermiso() async throws {
        try Sesion.guardar(token: "vencido", cuenta: cuenta)
        var api = servidor.cliente(); api.token = { Sesion.token(de: URL(string: "https://falso.local/api")!) }
        let s = telefono(try contexto(), api)
        try Sesion.guardar(token: "vencido", cuenta: cuenta, de: api.base)
        try alta(en: s)
        servidor.estorbo = { _, _, _ in (401, "{}") }
        _ = try? await s.sincronizar()
        XCTAssertTrue(s.necesitaEntrar)

        entra(como: "otra")
        await falla(.otraCuenta) { try await s.entrar(usuario: "otra", contrasena: "ficticia", reentrar: true) }
        entra(como: "enfermera", rol: "medico")
        await falla(.otraCuenta) { try await s.entrar(usuario: "enfermera", contrasena: "ficticia", reentrar: true) }
        XCTAssertTrue(s.necesitaEntrar); XCTAssertNil(s.api.token())

        entra(como: "enfermera")
        try await s.entrar(usuario: "enfermera", contrasena: "ficticia", reentrar: true)
        XCTAssertFalse(s.necesitaEntrar); XCTAssertEqual(s.api.token(), "nuevo")
        servidor.estorbo = nil
        try await s.sincronizar()
        XCTAssertEqual(s.pendientes, 0)
    }

    /// Un 401 tardío, de una petición hecha con la sesión anterior, no saca a quien acaba de entrar.
    func testUn401DeLaSesionAnteriorNoCierraLaNueva() async throws {
        try Sesion.guardar(token: "nuevo", cuenta: cuenta)
        var api = servidor.cliente(); api.token = { Sesion.token() }
        let s = telefono(try contexto(), api)
        var vieja = s.api; vieja.token = { "viejo" }
        servidor.estorbo = { _, _, _ in (401, "{}") }
        _ = try? await vieja.bitacora()
        XCTAssertFalse(s.necesitaEntrar)
        XCTAssertEqual(Sesion.token(), "nuevo")
    }

    func testUn401CierraLaSesionYConservaLaCola() async throws {
        try Sesion.guardar(token: "vencido", cuenta: cuenta)
        var api = servidor.cliente(); api.token = { Sesion.token() }
        let s = telefono(try contexto(), api)
        try alta(en: s)
        servidor.estorbo = { _, _, _ in (401, #"{"error":"Necesitas entrar de nuevo."}"#) }
        _ = try? await s.sincronizar()
        XCTAssertTrue(s.necesitaEntrar)
        XCTAssertNil(Sesion.token(), "al abrir la app otra vez, aunque sea sin señal, tiene que pedir entrar")
        XCTAssertEqual(s.pendientes, 2)
    }

    /// Cualquier pantalla que pida algo, no solo la sincronización.
    func testUn401EnCualquierRutaPideEntrar() async throws {
        try Sesion.guardar(token: "vencido", cuenta: cuenta)
        var api = servidor.cliente(); api.token = { Sesion.token() }
        let s = telefono(try contexto(), api)
        servidor.estorbo = { _, _, _ in (401, "{}") }
        _ = try? await s.api.bitacora()
        XCTAssertTrue(s.necesitaEntrar)
    }

    func testSinSenalLaSesionSigue() async throws {
        try Sesion.guardar(token: "bueno", cuenta: cuenta)
        var api = servidor.cliente(); api.token = { Sesion.token() }
        let s = telefono(try contexto(), api)
        try alta(en: s)
        s.simularSinSenal = true
        _ = try? await s.sincronizar()
        XCTAssertFalse(s.necesitaEntrar)
        XCTAssertEqual(Sesion.token(), "bueno")
    }

    // MARK: 4 y 5. Lo que el servidor no pudo leer

    private let sinDescifrar = "[no se pudo descifrar: revisa CLAVE_DATOS]"

    private func bajada(consentimiento: String, nota: String? = nil) -> PacienteDTO {
        PacienteDTO(id: "p-1", folio: "ER-1", nombre: "Herminia", apellidoPaterno: "Zacarías", comunidad: "Prueba",
                    consentimiento: consentimiento, creadaPor: "enf-1", creada: "2026-11-18T09:12:00-06:00",
                    estudios: nota.map { [EstudioDTO(id: "e-1", pacienteId: "p-1", tipo: "mastografia", fecha: "2026-11-18T09:12:00-06:00",
                                                     resultado: "normal", nota: $0, registradoPor: "enf-1")] })
    }

    func testUnaFechaDeFirmaQueNoSeLeeNoEsLaDeHoy() throws {
        let s = telefono(try contexto(), servidor.cliente())
        try s.importar([bajada(consentimiento: sinDescifrar)])
        let p = try XCTUnwrap(try s.uniones.ficha("p-1"))
        let firma: Date? = p.consentimiento
        XCTAssertNil(firma)
        // Si después se puede leer, entra; y si se deja de leer, se queda la que ya se sabía.
        try s.importar([bajada(consentimiento: "2026-11-18T09:12:00-06:00")])
        try s.importar([bajada(consentimiento: sinDescifrar)])
        let queda: Date? = p.consentimiento
        XCTAssertEqual(queda, Fechas.leer("2026-11-18T09:12:00-06:00"))
    }

    func testUnaNotaQueElServidorNoPudoLeerNoPisaLaDelTelefono() throws {
        let s = telefono(try contexto(), servidor.cliente())
        let fecha = "2026-11-18T09:12:00-06:00"
        try s.importar([bajada(consentimiento: fecha, nota: "ficticia legible")])
        try s.importar([bajada(consentimiento: fecha, nota: sinDescifrar)])
        let e = try XCTUnwrap(try s.contexto.fetch(FetchDescriptor<Estudio>()).first)
        XCTAssertEqual(e.nota, "ficticia legible")
        try s.importar([bajada(consentimiento: fecha, nota: "corregida")])
        XCTAssertEqual(e.nota, "corregida")
    }
}
