import Network
import XCTest
@testable import ExpedienteRosa

/// El servidor da dos cookies al entrar: `sesion`, que es para el panel, y la de «dispositivo conocido».
/// El teléfono conserva solo la segunda; su sesión vive en el Llavero.
final class CookiesTests: XCTestCase {
    func testConservaLaDelDispositivoYOlvidaLaDeSesion() async throws {
        let servidor = try MiniServidor()
        let base = try await servidor.url()
        // También antes: una corrida contra la API local deja la suya, y las cookies no distinguen puerto.
        let limpiar = { @Sendable in
            for c in HTTPCookieStorage.shared.cookies(for: base.appending(path: "sesion")) ?? [] { HTTPCookieStorage.shared.deleteCookie(c) }
        }
        limpiar()
        addTeardownBlock { servidor.parar(); limpiar() }
        let api = ClienteAPI(base: base, espera: 5, token: { nil })
        _ = try await api.entrar(usuario: "enfermera", contrasena: "ficticia")
        XCTAssertNil(servidor.ultimaCookie)
        // Otra sesión de red, como en otro arranque: las cookies salen del almacén, no de la conexión.
        let otra = ClienteAPI(base: base, sesion: ClienteAPI.nuevaSesionHTTP(), espera: 5, token: { nil })
        _ = try await otra.entrar(usuario: "enfermera", contrasena: "ficticia")
        XCTAssertEqual(servidor.ultimaCookie, "dispositivo-ab12=conocido")
    }

    func testNoGuardaExpedientesEnLaCacheDelDisco() {
        XCTAssertNil(ClienteAPI().sesion.configuration.urlCache)
    }
}

/// HTTP mínimo en localhost: URLProtocol no pasa por el manejo de cookies de URLSession.
private final class MiniServidor: @unchecked Sendable {
    private let oyente: NWListener
    private let cola = DispatchQueue(label: "mini-servidor")
    private var cookie: String?
    var ultimaCookie: String? { cola.sync { cookie } }

    init() throws {
        oyente = try NWListener(using: .tcp, on: .any)
        oyente.newConnectionHandler = { [weak self] c in
            guard let self else { return }
            c.start(queue: cola)
            leer(c, Data())
        }
    }

    func url() async throws -> URL {
        await withCheckedContinuation { listo in
            oyente.stateUpdateHandler = { if case .ready = $0 { listo.resume() } }
            oyente.start(queue: cola)
        }
        oyente.stateUpdateHandler = nil
        return URL(string: "http://127.0.0.1:\(try XCTUnwrap(oyente.port).rawValue)/api")!
    }

    func parar() { oyente.cancel() }

    private func leer(_ c: NWConnection, _ antes: Data) {
        c.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { [self] d, _, _, _ in
            let todo = antes + (d ?? Data()), texto = String(decoding: todo, as: UTF8.self)
            guard texto.hasSuffix("}") else { if d != nil { leer(c, todo) }; return }   // el cuerpo es un JSON
            cookie = texto.components(separatedBy: "\r\n").first { $0.lowercased().hasPrefix("cookie:") }
                .map { $0.dropFirst("cookie:".count).trimmingCharacters(in: .whitespaces) }
            let cuerpo = #"{"token":"t","cuenta":{"login":"enfermera","rol":"enfermeria","nombre":"Ficticia"}}"#
            let r = ["HTTP/1.1 200 OK", "Content-Type: application/json", "Content-Length: \(cuerpo.utf8.count)",
                     "Set-Cookie: sesion=t; Max-Age=604800; Path=/api; HttpOnly; SameSite=Strict",
                     "Set-Cookie: dispositivo-ab12=conocido; Max-Age=31536000; Path=/api/sesion; HttpOnly; SameSite=Strict",
                     "Connection: close", "", cuerpo].joined(separator: "\r\n")
            c.send(content: Data(r.utf8), completion: .contentProcessed { _ in c.cancel() })
        }
    }
}
