import CoreGraphics
import Foundation
import FoundationModels
import ImageIO
import os
#if canImport(UIKit)
import UIKit
#endif

/// Lo que la enfermera revisa después de escanear una hoja. Los datos que no se leyeron van vacíos y la UI los señala.
struct HojaLeida: Sendable, Hashable {
    var textoCrudo: String
    var paciente: NuevaPaciente?
    var estudios: [EstudioDeHoja]
    /// true si los datos de la paciente los separó Foundation Models.
    var conModelo = false

    /// Lo que se leyó y no pasa al expediente. Se dice antes de seguir.
    var noSeGuarda: String? {
        var partes: [String] = []
        if !estudios.isEmpty {
            partes.append((estudios.count == 1 ? "No se va a guardar el estudio de esta hoja." : "No se van a guardar los \(estudios.count) estudios de esta hoja.")
                          + " Conserva el papel y avísale al médico para que los registre.")
        }
        if paciente?.nacimiento != nil { partes.append("De la fecha de nacimiento solo pasa la edad: si es nueva, escríbela en el alta.") }
        return partes.isEmpty ? nil : partes.joined(separator: "\n")
    }
}

enum ErrorInteligencia: Error, LocalizedError {
    case imagenIlegible
    var errorDescription: String? { "No se pudo leer la imagen." }
}

/// Vision + Foundation Models, todo dentro del teléfono: nada de esto usa red.
/// El modelo se usa en un solo lugar: separar nombre, edad y comunidad de una hoja de papel con cualquier formato.
/// Nunca escribe texto que alguien vaya a leer ni toca estudios, y si no está, la hoja se lee con reglas.
enum Inteligencia {
    private static let log = Logger(subsystem: Config.identificador, category: "Inteligencia")

    /// Mismo modelo del sistema, con la guardrail pensada para transformar texto que da el usuario
    /// (resumir, extraer). Los datos de salud de una hoja disparan menos falsos positivos así.
    private static var modelo: SystemLanguageModel { SystemLanguageModel(guardrails: .permissiveContentTransformations) }

    // MARK: D1

    static var disponible: Bool {
        let m = SystemLanguageModel.default
        guard case .available = m.availability else { return false }
        return m.supportedLanguages.contains { $0.languageCode == .spanish }
    }

    /// Para mostrar en Inicio o en logs por qué no hay modelo.
    static var motivo: String {
        let m = SystemLanguageModel.default
        switch m.availability {
        case .available:
            return m.supportedLanguages.contains { $0.languageCode == .spanish }
                ? "Modelo disponible" : "El modelo no tiene español en este dispositivo"
        case .unavailable(.deviceNotEligible): return "Este dispositivo no tiene Apple Intelligence"
        case .unavailable(.appleIntelligenceNotEnabled): return "Apple Intelligence está apagado"
        case .unavailable(.modelNotReady): return "El modelo se está descargando"
        case .unavailable: return "Modelo no disponible"
        }
    }

    /// Carga el modelo antes de usarlo (la primera respuesta en frío tarda ~30 s; después, ~3 s).
    /// Llamar al abrir Escanear. No hace nada si no hay modelo.
    static func precalentar() {
        guard disponible else { return }
        LanguageModelSession(model: modelo).prewarm()
    }

    // MARK: D2 leer hoja de papel

    #if canImport(UIKit)
    static func leerHoja(_ imagen: UIImage) async throws -> HojaLeida {
        if let cg = imagen.cgImage {
            return try await leerHoja(cg, orientacion: imagen.imageOrientation.orientacionCG)
        }
        guard let dibujada = imagen.cgParaVision else { throw ErrorInteligencia.imagenIlegible }
        return try await leerHoja(dibujada, orientacion: .up)
    }
    #endif

    /// Vision (es-MX) → texto → datos. Lanza solo si Vision falla.
    static func leerHoja(_ imagen: CGImage, orientacion: CGImagePropertyOrientation? = nil) async throws -> HojaLeida {
        let texto = try await LectorTexto.leer(imagen, orientacion: orientacion)
        return await interpretarHoja(texto: texto)
    }

    /// Segunda mitad de leerHoja, separada para probarla con texto.
    static func interpretarHoja(texto: String, conModelo: Bool = disponible) async -> HojaLeida {
        var hoja = HojaLeida(textoCrudo: texto, paciente: nil, estudios: RevisionHoja.estudios(en: texto))
        guard !TextoIA.limpio(texto).isEmpty else { return hoja }
        if conModelo {
            let sesion = LanguageModelSession(model: modelo, instructions: """
                Ayudas a capturar hojas de registro en papel de jornadas de tamizaje de cáncer de mama y \
                cervicouterino en comunidades rurales de México. Recibes el texto que leyó el OCR de una hoja; \
                puede traer errores de lectura. Copia solo los datos de la paciente que están escritos en la hoja. \
                No inventes datos: si algo no aparece, déjalo nulo. Copia las fechas tal como están escritas (día/mes/año).
                Los nombres en México son: uno o más nombres de pila, luego apellido paterno y luego materno. \
                Ejemplo: "Petra Ma. Ramírez Cruz" es nombre "Petra Ma.", paterno "Ramírez", materno "Cruz". \
                "Ana Luisa Morales" es nombre "Ana Luisa", paterno "Morales", sin materno.
                """)
            do {
                let r = try await sesion.respond(to: "Texto de la hoja:\n\(texto)", generating: PacienteGenerada.self,
                                                 options: GenerationOptions(sampling: .greedy))
                hoja.paciente = RevisionHoja.paciente(r.content, texto: texto)
                hoja.conModelo = true
            } catch {
                registrar(error, en: "leerHoja")
            }
        }
        if hoja.paciente?.nombre.isEmpty != false, let conReglas = RevisionHoja.pacienteSinModelo(texto) {
            hoja.paciente = conReglas
            hoja.conModelo = false
        }
        // Sin nombre ni apellido, la hoja no dice quién es: una comunidad suelta suele ser la dirección impresa.
        if let p = hoja.paciente, p.nombre.isEmpty, p.apellidoPaterno.isEmpty { hoja.paciente = nil; hoja.conModelo = false }
        return hoja
    }

    // MARK: - Apoyo

    /// Solo el tipo de error: nunca se registran datos de la paciente.
    private static func registrar(_ error: any Error, en funcion: String) {
        let tipo: String
        if let e = error as? LanguageModelSession.GenerationError {
            switch e {
            case .guardrailViolation: tipo = "guardrail"
            case .exceededContextWindowSize: tipo = "contexto excedido"
            case .unsupportedLanguageOrLocale: tipo = "idioma no soportado"
            case .assetsUnavailable: tipo = "modelo no disponible"
            case .decodingFailure: tipo = "no se pudo decodificar"
            case .refusal: tipo = "el modelo se negó"
            case .rateLimited, .concurrentRequests: tipo = "ocupado"
            default: tipo = "otro"
            }
        } else {
            tipo = String(describing: type(of: error))
        }
        log.error("\(funcion, privacy: .public) falló: \(tipo, privacy: .public)")
    }
}

