import Foundation

/// Errores de red y sincronización, con texto listo para mostrar en la UI.
enum ErrorSync: LocalizedError, Equatable {
    case sinSenal                    // NWPathMonitor dice que no hay red (o se simula)
    case sinConexion(String)         // hay red pero no se pudo llegar al servidor, o se cortó
    case sinServidor(String)         // contestó algo que no se entiende
    case tardo                       // el servidor no contestó a tiempo; pudo haber guardado lo que se mandó
    case rechazado(Int, String)      // el servidor contestó con error HTTP
    case otraEpoca(String)           // 409 de /sync: la base ya es otra y no aplicó nada
    case respuestaIncompleta         // la respuesta no cuadra con lo que se mandó
    case appVieja                    // 426: el servidor ya no habla el protocolo de esta app
    case servidorViejo               // 426: el servidor todavía no habla el protocolo de esta app
    case decisionNueva               // coordinación decidió algo que esta versión no sabe aplicar
    case enCurso                     // ya hay una sincronización corriendo
    case parInvalido                 // el par de duplicados no trae las dos pacientes
    case sesionVencida               // 401: la sesión venció o la cuenta se dio de baja
    case noEntro(String)             // usuario o contraseña equivocados, demasiados intentos…
    case otroServidor(String)        // lo que falta mandar es de otro servidor
    case conPendientes(Int)          // no se cambia de servidor con registros sin mandar
    case otraCuenta                  // volvió a entrar alguien más, o la misma con otro permiso
    case faltaComprobar              // un estudio perdido que hay que volver a buscar en el servidor
    case telefono(String)            // no se pudo leer o guardar en el teléfono

    var errorDescription: String? {
        switch self {
        case .sinSenal: "Sin señal. Lo capturado queda guardado en el teléfono."
        case .sinConexion(let d), .sinServidor(let d): "No se pudo llegar al servidor: \(d)"
        case .tardo: "El servidor tardó demasiado en contestar."
        case .rechazado(403, _): "Tu cuenta no tiene permiso para esto."
        case .rechazado(409, _): "Algo cambió mientras lo revisabas. Vuelve a verlo como quedó en el servidor."
        case .rechazado(429, _): "El servidor pidió esperar antes de volver a intentar."
        case .rechazado(let c, _) where c >= 500: "El servidor tuvo un problema (\(c))."
        case .rechazado(let c, _): "El servidor no aceptó lo que se mandó (\(c))."
        case .otraEpoca: "El servidor se está recuperando de un respaldo. Los registros siguen guardados en el teléfono."
        case .respuestaIncompleta: "La respuesta del servidor no cuadra con lo que se mandó. No se quitó nada de la cola."
        case .appVieja: "Esta versión de la app ya no puede mandar registros. Siguen guardados en el teléfono."
        case .servidorViejo: "El servidor es más viejo que esta app. Los registros siguen guardados en el teléfono."
        case .decisionNueva: "Coordinación decidió algo que esta versión no sabe aplicar. Actualiza la app para verlo."
        case .enCurso: "Ya se está sincronizando."
        case .parInvalido: "El par de duplicados está incompleto."
        case .sesionVencida: "La sesión ya no vale; vuelve a entrar. Tus registros siguen guardados en el teléfono."
        case .noEntro(let m): m
        case .otroServidor(let s): "Este teléfono tiene registros sin mandar que son de \(s). No se mandan a otro servidor."
        case .conPendientes(let n): "\(n == 1 ? "Falta 1 registro" : "Faltan \(n) registros") por mandar a este servidor. Mándalos antes de cambiar."
        case .otraCuenta: "Esa cuenta no es la que estaba usando el teléfono, o ya tiene otro permiso. Toca «Entrar con otra cuenta»."
        case .faltaComprobar: "Falta volver a comprobar si el servidor lo tiene."
        case .telefono(let d): "Falló algo en el teléfono: \(d)"
        }
    }

    /// Qué puede hacer quien captura cuando la cola no se mandó.
    var queHacer: String {
        switch self {
        case .sesionVencida, .noEntro: "Vuelve a entrar para mandarlos."
        case .rechazado(403, _): "Avisa a coordinación para que revise tu cuenta."
        case .rechazado(429, _): "Espera unos minutos y toca «Sincronizar»."
        case .otroServidor: "Avisa a coordinación. No borres la app: se perdería lo que falta mandar."
        case .appVieja: "Actualiza la app y vuelve a abrirla. No la borres: se perdería lo que falta mandar."
        case .servidorViejo: "Avisa a coordinación para que actualicen el servidor."
        case .telefono: "Libera espacio y toca «Sincronizar». Si sigue igual, avisa a coordinación."
        default: "Se vuelven a mandar solos al abrir la app o al volver la señal. También puedes tocar «Sincronizar»."
        }
    }
}

/// Cliente HTTP de la API (api/src/index.ts). Sin estado: se puede usar desde cualquier hilo.
struct ClienteAPI: Sendable {
    var base: URL
    var sesion: URLSession
    var espera: TimeInterval
    /// Token de la sesión (Llavero). Se lee en cada petición para tomar el más nuevo.
    var token: @Sendable () -> String?
    /// El servidor contestó 401 a una petición con este token.
    var alVencer: (@MainActor @Sendable (_ token: String) -> Void)?

    /// Con las cookies del sistema, que duran entre arranques: ahí queda la de «dispositivo conocido» que da
    /// el servidor al entrar. Sin caché en disco, porque guardaría expedientes fuera del almacén.
    static func nuevaSesionHTTP() -> URLSession {
        let c = URLSessionConfiguration.default
        c.urlCache = nil
        return URLSession(configuration: c)
    }
    private static let sesionHTTP = nuevaSesionHTTP()

    init(base: URL = Config.apiURL, sesion: URLSession = Self.sesionHTTP, espera: TimeInterval = 30,
         token: (@Sendable () -> String?)? = nil) {
        self.base = base; self.sesion = sesion; self.espera = espera; self.token = token ?? { Sesion.token(de: base) }
    }

    // MARK: - Sesión

    struct Entrada: Decodable, Sendable { var token: String; var cuenta: Cuenta }

    /// POST /api/sesion. Errores con el texto del servidor, listo para mostrar.
    func entrar(usuario: String, contrasena: String) async throws -> Entrada {
        struct Cuerpo: Encodable { var usuario: String; var contrasena: String }
        do {
            let e = try await pedir(Entrada.self, ruta: "sesion", metodo: "POST", cuerpo: Cuerpo(usuario: usuario, contrasena: contrasena))
            olvidarCookieDeSesion()
            return e
        } catch ErrorSync.rechazado(_, let cuerpo) {
            struct Mensaje: Decodable { var error: String }
            let m = (try? JSONDecoder().decode(Mensaje.self, from: Data(cuerpo.utf8)))?.error
            throw ErrorSync.noEntro(m ?? "No se pudo entrar. Inténtalo otra vez.")
        }
    }

    /// La cookie `sesion` es para el panel. Aquí dejaría el token en disco fuera del Llavero, y quien saliera
    /// sin señal seguiría dentro.
    private func olvidarCookieDeSesion() {
        guard let almacen = sesion.configuration.httpCookieStorage else { return }
        for c in almacen.cookies(for: base.appending(path: "sesion")) ?? [] where c.name == "sesion" { almacen.deleteCookie(c) }
    }

    /// DELETE /api/sesion. Si no hay señal no importa: el token se borra igual del teléfono.
    func salir() async {
        struct Ok: Decodable { var ok: Bool }
        _ = try? await pedir(Ok.self, ruta: "sesion", metodo: "DELETE")
    }

    /// true si la API y Valkey contestan.
    func salud() async -> Bool {
        struct Salud: Decodable { var ok: Bool }
        return (try? await pedir(Salud.self, ruta: "salud"))?.ok ?? false
    }

    /// POST /api/sync con el protocolo 1. Máximo 500 eventos y 2 MB por llamada (el Sincronizador manda menos).
    func sincronizar(_ peticion: PeticionSync) async throws -> RespuestaSync {
        try await pedir(RespuestaSync.self, ruta: "sync", metodo: "POST", cuerpo: peticion)
    }

    /// GET /api/decisiones: uniones y separaciones después de `desde`.
    func decisiones(desde: String?) async throws -> RespuestaDecisiones {
        var q = [URLQueryItem(name: "limite", value: "500")]
        if let desde { q.append(URLQueryItem(name: "desde", value: desde)) }
        return try await pedir(RespuestaDecisiones.self, ruta: "decisiones", consulta: q)
    }

    /// GET /api/pacientes?comunidad= (con sus estudios). Con el `etag` de la bajada anterior, `lista` es nil si nada cambió.
    /// `epoca` dice de qué base es.
    func pacientes(comunidad: String?, etag: String? = nil) async throws -> (lista: [PacienteDTO]?, etag: String?, epoca: String?) {
        var q: [URLQueryItem] = []
        if let comunidad, !comunidad.isEmpty { q.append(URLQueryItem(name: "comunidad", value: comunidad)) }
        let (datos, r) = try await enviar(ruta: "pacientes", consulta: q, etag: etag)
        let epoca = r.value(forHTTPHeaderField: "X-Epoca")
        if r.statusCode == 304 { return (nil, etag, epoca) }
        return (try Self.leer([PacienteDTO].self, datos), r.value(forHTTPHeaderField: "ETag"), epoca)
    }

    /// GET /api/pacientes/:id. nil si el servidor no la tiene.
    func paciente(id: String) async throws -> PacienteDTO? {
        do { return try await pedir(PacienteDTO.self, ruta: "pacientes/\(id)") } catch ErrorSync.rechazado(404, _) { return nil }
    }

    /// GET /api/organizacion. No pide sesión.
    func organizacion() async throws -> Organizacion { try await pedir(Organizacion.self, ruta: "organizacion") }

    /// La imagen del logo: una ruta del mismo servidor o `data:image/…;base64,…`. nil si no se puede bajar o es enorme.
    func logo(_ ruta: String) async -> Data? {
        if ruta.hasPrefix("data:image/") { return ruta.split(separator: ",", maxSplits: 1).last.flatMap { Data(base64Encoded: String($0)) } }
        guard ruta.hasPrefix("/"), !ruta.hasPrefix("//"), let url = URL(string: ruta, relativeTo: base) else { return nil }
        guard let (d, r) = try? await sesion.data(for: URLRequest(url: url, timeoutInterval: espera)),
              (r as? HTTPURLResponse)?.statusCode == 200, d.count < 1_000_000 else { return nil }
        return d
    }

    /// GET /api/duplicados: una página de la cola de la coordinadora, el puntaje más alto primero.
    func duplicados(cursor: String? = nil, limite: Int = 50) async throws -> PaginaDuplicados {
        var q = [URLQueryItem(name: "limite", value: String(limite))]
        if let cursor { q.append(URLQueryItem(name: "cursor", value: cursor)) }
        return try await pedir(PaginaDuplicados.self, ruta: "duplicados", consulta: q)
    }

    /// POST /api/duplicados/resolver. unir = true pasa los estudios de b a a; false las marca como distintas.
    /// Van las versiones que se vieron en pantalla: si alguna ficha ya cambió, contesta 409 y se vuelve a revisar.
    func resolver(_ par: ParDuplicado, unir: Bool) async throws {
        guard let (a, b) = Self.ids(de: par) else { throw ErrorSync.parInvalido }
        struct Versiones: Encodable { var a: Int; var b: Int }
        struct Cuerpo: Encodable { var a: String; var b: String; var decision: String; var versiones: Versiones? }
        struct Ok: Decodable { var ok: Bool }
        let vistas = par.a?.version.flatMap { a in par.b?.version.map { Versiones(a: a, b: $0) } }
        _ = try await pedir(Ok.self, ruta: "duplicados/resolver", metodo: "POST",
                            cuerpo: Cuerpo(a: a, b: b, decision: unir ? "unir" : "separar", versiones: vistas))
    }

    // MARK: - Revisión

    /// GET /api/bitacora: quién, qué, cuándo (sin datos clínicos), el más nuevo primero. limite 1–500.
    func bitacora(limite: Int = 50, pacienteId: String? = nil) async throws -> [EntradaBitacora] {
        var q = [URLQueryItem(name: "limite", value: String(min(max(limite, 1), 500)))]
        if let pacienteId { q.append(URLQueryItem(name: "pacienteId", value: pacienteId)) }
        return try await pedir([EntradaBitacora].self, ruta: "bitacora", consulta: q)
    }

    /// GET /api/seguimiento: estudios por atender, vencidos primero.
    func seguimiento(comunidad: String? = nil) async throws -> [SeguimientoDTO] {
        var q: [URLQueryItem] = []
        if let comunidad, !comunidad.isEmpty { q.append(URLQueryItem(name: "comunidad", value: comunidad)) }
        return try await pedir([SeguimientoDTO].self, ruta: "seguimiento", consulta: q)
    }

    /// GET /api/conflictos: correcciones que no se aplicaron, más viejas primero.
    func conflictos() async throws -> [ConflictoDTO] {
        try await pedir([ConflictoDTO].self, ruta: "conflictos")
    }

    /// POST /api/conflictos/:id/resolver. Devuelve la versión nueva de la paciente si se aceptó.
    /// Quién decidió lo pone el servidor, de la cuenta.
    @discardableResult
    func resolver(_ c: ConflictoDTO, aceptar: Bool) async throws -> Int? {
        // Al aceptar, la ficha y la versión que se vieron: si ya cambió contesta 409 y no guarda nada.
        struct Visto: Encodable { var pacienteId: String; var version: Int? }
        struct Cuerpo: Encodable { var decision: String; var visto: Visto? }
        struct Respuesta: Decodable { var ok: Bool; var version: Int? }
        let r = try await pedir(Respuesta.self, ruta: "conflictos/\(c.id)/resolver", metodo: "POST",
                                cuerpo: Cuerpo(decision: aceptar ? "aceptar" : "rechazar",
                                               visto: aceptar ? Visto(pacienteId: c.pacienteId, version: c.versionActual) : nil))
        return r.version
    }

    // MARK: - Jornadas programadas

    /// GET /api/jornadas?desde=YYYY-MM-DD&dias=N: lo que coordinación programó, desde hoy (zona del teléfono).
    /// Si el servidor no tiene el endpoint lanza `ErrorSync.rechazado(404, …)`.
    func jornadas(dias: Int = 7, desde: Date = .now) async throws -> [JornadaDTO] {
        let dia = Date.ISO8601FormatStyle(timeZone: .current).year().month().day().format(desde)
        return try await pedir([JornadaDTO].self, ruta: "jornadas", consulta: [
            URLQueryItem(name: "desde", value: dia),
            URLQueryItem(name: "dias", value: String(max(dias, 1))),
        ])
    }

    /// Ids del par: de las fichas, o de la llave "duplicado:<id1>|<id2>" si alguna ficha no vino.
    static func ids(de par: ParDuplicado) -> (String, String)? {
        if let a = par.a?.id, let b = par.b?.id { return (a, b) }
        guard par.llave.hasPrefix("duplicado:") else { return nil }
        let partes = par.llave.dropFirst("duplicado:".count).split(separator: "|").map(String.init)
        return partes.count == 2 ? (partes[0], partes[1]) : nil
    }

    // MARK: - HTTP

    private func pedir<T: Decodable>(_ tipo: T.Type, ruta: String, metodo: String = "GET",
                                     consulta: [URLQueryItem] = [], cuerpo: (any Encodable)? = nil) async throws -> T {
        try Self.leer(T.self, try await enviar(ruta: ruta, metodo: metodo, consulta: consulta, cuerpo: cuerpo).0)
    }

    private static func leer<T: Decodable>(_ tipo: T.Type, _ datos: Data) throws -> T {
        do {
            return try JSONDecoder().decode(T.self, from: datos)
        } catch {
            // Un wifi con página de entrada contesta 200 con su propio HTML.
            throw ErrorSync.sinServidor("contestó algo que no es de Expediente Rosa. Revisa si el wifi pide entrar en una página.")
        }
    }

    private func enviar(ruta: String, metodo: String = "GET", consulta: [URLQueryItem] = [], cuerpo: (any Encodable)? = nil,
                        etag: String? = nil) async throws -> (Data, HTTPURLResponse) {
        var url = base.appending(path: ruta)
        if !consulta.isEmpty, var c = URLComponents(url: url, resolvingAgainstBaseURL: true) {
            c.queryItems = consulta
            // URLComponents deja «+» tal cual y el servidor lo lee como espacio.
            c.percentEncodedQuery = c.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
            url = c.url ?? url
        }
        var req = URLRequest(url: url, timeoutInterval: espera)
        req.httpMethod = metodo
        let llevaba = token()
        if let t = llevaba { req.setValue("Bearer \(t)", forHTTPHeaderField: "Authorization") }
        if let etag { req.setValue(etag, forHTTPHeaderField: "If-None-Match") }
        if let cuerpo {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONEncoder().encode(cuerpo)
        }
        let datos: Data, respuesta: URLResponse
        do {
            (datos, respuesta) = try await sesion.data(for: req)
        } catch let e as URLError where e.code == .timedOut {
            throw ErrorSync.tardo
        } catch let e as URLError {
            throw ErrorSync.sinConexion(e.localizedDescription)
        }
        guard let r = respuesta as? HTTPURLResponse else { throw ErrorSync.rechazado(0, "") }
        let codigo = r.statusCode
        // 401 al entrar es contraseña mala; en cualquier otra ruta, la sesión ya no vale.
        if codigo == 401 && !(ruta == "sesion" && metodo == "POST") {
            if let llevaba { await alVencer?(llevaba) }
            throw ErrorSync.sesionVencida
        }
        if codigo == 426 {
            struct Rango: Decodable { var maximo: Int }
            let maximo = (try? JSONDecoder().decode(Rango.self, from: datos))?.maximo
            throw maximo.map { $0 < PeticionSync.protocolo } == true ? ErrorSync.servidorViejo : ErrorSync.appVieja
        }
        if codigo == 409, ruta == "sync" {
            struct Otra: Decodable { var epoca: String }
            if let e = try? JSONDecoder().decode(Otra.self, from: datos).epoca, !e.isEmpty { throw ErrorSync.otraEpoca(e) }
        }
        guard (200..<300).contains(codigo) || (codigo == 304 && etag != nil) else {
            throw ErrorSync.rechazado(codigo, String(decoding: datos.prefix(300), as: UTF8.self))
        }
        return (datos, r)
    }
}

/// Lee las fechas que manda el servidor: ISO 8601 con o sin milisegundos, o solo "YYYY-MM-DD".
enum Fechas {
    /// Para un estudio o una visita cuya fecha no se pudo leer: la más vieja, para que nunca pase por la de hoy.
    static let sinLeer = Date.distantPast

    static func dia(_ d: Date, _ formato: Date.FormatStyle) -> String { d <= sinLeer + 86_400 ? "Fecha sin leer" : d.formatted(formato) }

    static func leer(_ s: String?) -> Date? {
        guard let s, !s.isEmpty else { return nil }
        if let d = try? Date.ISO8601FormatStyle().parse(s) { return d }
        if let d = try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(s) { return d }
        // Solo día: se toma en la zona del teléfono para que no se muestre un día antes.
        if let d = try? Date.ISO8601FormatStyle(timeZone: .current).year().month().day().parse(s) { return d }
        return nil
    }
}
