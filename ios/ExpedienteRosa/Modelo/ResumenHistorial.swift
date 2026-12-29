import Foundation

/// El historial en pocos renglones, con plantilla: el más reciente de cada tipo y, de los anteriores, los anormales,
/// los pendientes y los que no traen resultado. Copia lo guardado; no concluye ni recomienda.
@MainActor
enum ResumenHistorial {
    static func renglones(_ estudios: [Estudio]) -> [String] {
        var vistos: Set<String> = []
        var recientes: [String] = [], anteriores: [String] = []
        for e in estudios.sorted(by: { ($0.fecha, $0.id) > ($1.fecha, $1.id) }) {
            if vistos.insert(e.tipoRaw).inserted {
                recientes.append(renglon(e, "más reciente"))
            } else if e.resultado != .normal {
                anteriores.append(renglon(e, "anterior"))
            }
        }
        return recientes + anteriores
    }

    private static func renglon(_ e: Estudio, _ cual: String) -> String {
        let dia = Fechas.dia(e.fecha, .dateTime.day().month(.abbreviated).year().locale(Locale(identifier: "es_MX")))
        let dice = e.resultadoSinBajar
            ? "ya tiene resultado, pero no está en este teléfono"
            : [e.resultado.rawValue, e.clasificacion].compactMap { $0?.nilSiVacio }.joined(separator: ", ")
        return "\(e.tipoNombre) \(cual), \(dia): \(dice)"
    }
}
