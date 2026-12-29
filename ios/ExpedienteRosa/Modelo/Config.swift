import Foundation

enum Config {
    /// De aquí salen los nombres del Llavero, la tarea en segundo plano y los registros.
    static let identificador = Bundle.main.bundleIdentifier ?? "expediente-rosa"

    /// URL de la API, de Info.plist, que la toma de la configuración de build (ios/Config/*.xcconfig). Solo en Debug se puede cambiar desde la app (llave "api_url"): en la que se
    /// entrega, mandaría los expedientes y la sesión a donde alguien escriba.
    static var apiURL: URL {
        #if DEBUG
        if let s = UserDefaults.standard.string(forKey: "api_url"), !s.isEmpty, let u = URL(string: s) { return u }
        #endif
        #if targetEnvironment(simulator)
        let llave = "API_URL"               // el simulador llega a la Mac por localhost
        #else
        let llave = "API_URL_DISPOSITIVO"   // un iPhone/iPad real no: usa el servidor publicado
        #endif
        let s = (Bundle.main.object(forInfoDictionaryKey: llave) as? String)?.nilSiVacio
            ?? (Bundle.main.object(forInfoDictionaryKey: "API_URL") as? String)?.nilSiVacio
        // Sin servidor configurado no se inventa uno: la app sigue sirviendo sin señal y no sincroniza.
        return s.flatMap(URL.init(string:)) ?? URL(string: "https://sin-servidor.invalid/api")!
    }
    /// Identificador del teléfono para la bitácora de sincronización.
    static var dispositivo: String {
        if let d = UserDefaults.standard.string(forKey: "dispositivo") { return d }
        let d = "ios-" + UUID().uuidString.prefix(8).lowercased()
        UserDefaults.standard.set(d, forKey: "dispositivo")
        return d
    }

    /// La cuenta con la que se entró.
    static var login: String? { UserDefaults.standard.string(forKey: "login")?.nilSiVacio }
    /// Esta cuenta no puede ver resultados, así que tampoco se le quedan guardados.
    static var sinResultados: Bool { UserDefaults.standard.string(forKey: "rol") == Rol.enfermeria.rawValue }

    static var coordina: Bool { UserDefaults.standard.string(forKey: "rol") == Rol.coordinadora.rawValue }

    /// Quién captura, para la bitácora: «Rocío (Enfermería)». Sin nombre: «Enfermería · a1b2».
    static var autor: String {
        let d = UserDefaults.standard
        let rol = Rol(rawValue: d.string(forKey: "rol") ?? "") ?? .enfermeria
        let nombre = (d.string(forKey: "nombre") ?? "").trimmingCharacters(in: .whitespaces)
        return nombre.isEmpty ? "\(rol.nombre) · \(dispositivo.suffix(4))" : "\(nombre) (\(rol.nombre))"
    }
}
