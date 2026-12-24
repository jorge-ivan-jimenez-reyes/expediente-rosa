import Foundation
import Security

/// La cuenta con la que entró la persona (sale del servidor, no de lo que se elija en la app).
struct Cuenta: Codable, Equatable, Sendable {
    var login: String
    var rol: String
    var nombre: String
    var cedula: String?

    /// Rol de la app. El servidor dice «coordinacion»; la app lo llama `.coordinadora`.
    /// Patología no usa el teléfono: nil.
    var rolApp: Rol? {
        switch rol {
        case "enfermeria": .enfermeria
        case "medico": .medico
        case "coordinacion": .coordinadora
        default: nil
        }
    }
}

/// Las dos escrituras del Llavero, para poder probar qué pasa cuando fallan.
struct Llavero: Sendable {
    var cambiar: @Sendable (CFDictionary, CFDictionary) -> OSStatus = { SecItemUpdate($0, $1) }
    var agregar: @Sendable (CFDictionary) -> OSStatus = { SecItemAdd($0, nil) }
}

/// Token de sesión en el Llavero, solo en este teléfono y disponible después del primer desbloqueo
/// (la sincronización en segundo plano también lo necesita). Nunca en UserDefaults.
/// Cada token es del servidor que lo dio: a otro no se le manda.
enum Sesion {
    private static let servicio = Config.identificador + ".sesion"
    /// El servidor ya no la acepta. Va aparte del Llavero por si de ahí no se pudo borrar.
    private static let llaveVencida = "sesion_vencida"

    static func token(de servidor: URL = Config.apiURL) -> String? {
        guard !UserDefaults.standard.bool(forKey: llaveVencida) else { return nil }
        var q = base(servidor)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var dato: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &dato) == errSecSuccess, let d = dato as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }

    /// Guarda el token y luego deja nombre y rol donde los leen las pantallas y la bitácora (`Config.autor`).
    /// Si el Llavero falla no cambia nada: ni el token ni la identidad que hubiera.
    static func guardar(token: String, cuenta c: Cuenta, de servidor: URL = Config.apiURL, llavero: Llavero = Llavero()) throws {
        let valor: [String: Any] = [kSecValueData as String: Data(token.utf8),
                                    kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        var r = llavero.cambiar(base(servidor) as CFDictionary, valor as CFDictionary)
        if r == errSecItemNotFound { r = llavero.agregar(base(servidor).merging(valor) { $1 } as CFDictionary) }
        guard r == errSecSuccess else { throw ErrorSync.telefono("no se pudo guardar la sesión (\(r)). Vuelve a intentar.") }
        let d = UserDefaults.standard
        d.set(c.nombre, forKey: "nombre")
        d.set(c.login, forKey: "login")
        if let r = c.rolApp { d.set(r.rawValue, forKey: "rol") }
        d.removeObject(forKey: llaveVencida)
    }

    /// El servidor contestó que ya no vale. Queda quién era, para que vuelva a entrar.
    static func vencer() {
        UserDefaults.standard.set(true, forKey: llaveVencida)
        borrar()
    }

    /// Sale: borra el token de cualquier servidor. Lo capturado en el teléfono no se toca.
    static func borrar() {
        SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: servicio] as CFDictionary)
    }

    private static func base(_ servidor: URL) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: servicio,
         kSecAttrAccount as String: servidor.absoluteString]
    }
}
