import Foundation

/// El modelo a veces inventa: con una sola mastografía llegó a «resumir» análisis de sangre y de orina.
/// Un resumen solo se muestra si cada renglón se puede comprobar con el historial.
enum RevisionResumen {
    static func esFiel(_ resumen: String, a datos: [EstudioParaResumen]) -> Bool {
        let renglones = resumen.split(whereSeparator: \.isNewline)
        guard !renglones.isEmpty else { return false }
        // Callar un resultado anormal es tan malo como inventarlo.
        if datos.contains(where: { $0.resultado == .anormal }), !palabras(resumen).contains("anormal") { return false }
        return renglones.allSatisfy { renglon in
            let dichas = palabras(String(renglon))
            let aludidos = datos.filter { dichas.contains(palabras($0.tipo.nombre)[0]) }
            guard !aludidos.isEmpty else { return false }
            let numeros = Set(aludidos.flatMap { palabras(FechasIA.texto($0.fecha) + " " + ($0.nota ?? "")) }.compactMap { Int($0) })
            let resultados = Set(aludidos.map(\.resultado.rawValue))
            return dichas.allSatisfy { p in
                if let n = Int(p) { return numeros.contains(n) }
                return Resultado(rawValue: p) == nil || resultados.contains(p)
            }
        }
    }

    private static func palabras(_ s: String) -> [String] {
        s.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: nil)
            .split { !$0.isLetter && !$0.isNumber }.map(String.init)
    }
}
