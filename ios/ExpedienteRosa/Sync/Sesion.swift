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

/// Token de sesión en el Llavero, solo en este teléfono y disponible después del primer desbloqueo
/// (la sincronización en segundo plano también lo necesita). Nunca en UserDefaults.
enum Sesion {
    private static let servicio = "org.eira.expedienterosa.sesion"
    private static let cuenta = "token"

    static var token: String? {
        var q = base
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var dato: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &dato) == errSecSuccess, let d = dato as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }

    /// Guarda el token y deja nombre y rol donde los leen las pantallas y la bitácora (`Config.autor`).
    static func guardar(token: String, cuenta c: Cuenta) {
        SecItemDelete(base as CFDictionary)
        var q = base
        q[kSecValueData as String] = Data(token.utf8)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(q as CFDictionary, nil)
        let d = UserDefaults.standard
        d.set(c.nombre, forKey: "nombre")
        d.set(c.login, forKey: "login")
        if let r = c.rolApp { d.set(r.rawValue, forKey: "rol") }
    }

    /// Sale: borra el token. Lo capturado en el teléfono no se toca.
    static func borrar() {
        SecItemDelete(base as CFDictionary)
    }

    private static var base: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: servicio,
         kSecAttrAccount as String: cuenta]
    }
}
