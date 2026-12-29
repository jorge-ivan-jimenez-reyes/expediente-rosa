import Foundation

/// Reglas para leer un texto clínico, de una hoja o de un dictado, sin interpretarlo: o lo dice con todas sus
/// letras y de una sola forma, o se queda en nil para que lo llene una persona.
enum TextoClinico {
    static func plegar(_ s: String) -> String {
        s.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier: "es_MX")).lowercased()
    }

    static func palabras(_ s: String) -> [String] {
        plegar(s).split { !$0.isLetter && !$0.isNumber }.map(String.init)
    }

    /// El valor como está escrito en el texto: sus palabras completas, juntas, en orden y en un mismo renglón. nil si no está.
    static func copia(de valor: String, en texto: String) -> String? {
        let busca = palabras(valor)
        guard !busca.isEmpty else { return nil }
        for renglon in texto.split(whereSeparator: \.isNewline) {
            let hay = renglon.split { !$0.isLetter && !$0.isNumber }
            guard hay.count >= busca.count else { continue }
            for i in 0...(hay.count - busca.count) where zip(hay[i...], busca).allSatisfy({ plegar(String($0)) == $1 }) {
                var fin = hay[i + busca.count - 1].endIndex
                if valor.limpio.hasSuffix("."), fin < renglon.endIndex, renglon[fin] == "." { fin = renglon.index(after: fin) }   // «Ma.»
                return renglon[hay[i].startIndex..<fin].split(separator: " ").joined(separator: " ")
            }
        }
        return nil
    }

    /// Partes separadas por renglón, coma, punto y coma, paréntesis o punto.
    static func frases(_ texto: String) -> [String] {
        plegar(texto).replacing(#/\.\s/#, with: "\n").split { "\n,;()".contains($0) }.map(String.init)
    }

    // MARK: Tipo

    private static let raices: [(String, TipoEstudio)] = [
        ("mastograf", .mastografia), ("mamograf", .mastografia), ("ultrason", .ultrasonido), ("usg", .ultrasonido), ("ecograf", .ultrasonido),
        ("papanicol", .papanicolaou), ("citolog", .papanicolaou), ("explorac", .exploracion),
    ]

    static func tipo(palabra p: String) -> TipoEstudio? {
        p == "pap" ? .papanicolaou : raices.first { p.hasPrefix($0.0) }?.1
    }

    static func tipos(en texto: String) -> Set<TipoEstudio> { Set(palabras(texto).compactMap(tipo(palabra:))) }

    /// «No se hizo mastografía», «sin mastografía», «mastografía no realizada».
    static func diceQueNoSeHizo(_ texto: String) -> Bool {
        frases(texto).contains { f in
            let p = palabras(f)
            guard let i = p.firstIndex(where: { tipo(palabra: $0) != nil }) else { return false }
            return niega(p[..<i]) || f.contains(#/\bno\s+(?:se\s+)?(?:le\s+)?(?:hizo|hicieron|realiz|tomo|pudo|acepto|quiso|hay|hubo)/#)
        }
    }

    private static func niega(_ antes: ArraySlice<String>) -> Bool {
        antes.contains { ["no", "sin", "ni", "nunca", "niega", "falta", "falto"].contains($0) || $0.hasPrefix("descart") }
    }

    /// «Última mastografía», «antecedente de…»: habla de un estudio anterior, no del de hoy.
    static func esDeAntes(_ p: String) -> Bool {
        p == "antes" || ["ultim", "previ", "anterior", "antecedente"].contains { p.hasPrefix($0) }
    }

    // MARK: Resultado

    private static let nexos: Set<String> = ["resultado", "resultados", "estudio", "de", "del", "la", "el", "con", "es", "fue", "salio", "sale", "hoy",
                                             "mama", "mamas", "mamario", "mamaria", "bilateral", "clinica", "cervical", "bi", "rads", "birads"]
    private static let matices: Set<String> = ["o", "pero", "salvo", "excepto", "menos"]

    /// Solo «normal», «anormal» o «pendiente», escrito y sin nada que lo matice. «No es anormal», «mama derecha
    /// normal» o dos resultados distintos no se resuelven aquí.
    static func resultado(en texto: String) -> Resultado? {
        var hallados: Set<Resultado> = []
        for f in frases(texto) {
            let p = palabras(f)
            for (i, palabra) in p.enumerated() {
                guard let r = Resultado(rawValue: palabra) else { continue }
                guard !f.contains("?"), p[..<i].allSatisfy({ nexos.contains($0) || Int($0) != nil || tipo(palabra: $0) != nil }) else { return nil }
                hallados.insert(r)
            }
        }
        // «Normal, izquierda con nódulo»: hablar de un solo lado también lo matiza.
        let todas = palabras(texto)
        guard hallados.count == 1, !todas.contains(where: { matices.contains($0) || $0.hasPrefix("izquierd") || $0.hasPrefix("derech") }) else { return nil }
        return hallados.first
    }

    // MARK: Clasificación

    static func mencionaBirads(_ texto: String) -> Bool { plegar(texto).contains(#/bi\s?-?\s?rads/#) }

    /// «BI-RADS 4». Se ignora la leyenda impresa «BIRADS 0. Estudio no concluyente 1. Mama normal…», y con dos
    /// distintos o con «4 o 5» no se escoge; el de un estudio anterior solo cuenta si se piden previos.
    static func birads(en texto: String, previo: Bool = false) -> String? {
        var hallados: Set<Int> = []
        for f in texto.split(whereSeparator: \.isNewline).map({ plegar(String($0)) }) {
            for m in f.matches(of: #/bi\s?-?\s?rads\s*:?\s*(\d+)/#) {
                let resto = f[m.range.upperBound...]
                if resto.starts(with: #/\s*\.\s*[a-z]*\s*(?:estudio|est\b)/#) || (resto.hasPrefix(".") && resto.contains(#/\d\s*[.,]\s*[a-z]/#)) { continue }
                let antes = palabras(frases(String(f[..<m.range.lowerBound])).last ?? "")
                guard let n = Int(m.1), (0...5).contains(n), !resto.starts(with: #/\s?[abc]?\s*(?:o|a|y|-|\/)\s*\d/#),
                      !niega(antes[...]), previo || !antes.contains(where: esDeAntes) else { return nil }
                hallados.insert(n)
            }
        }
        return hallados.count == 1 ? "BI-RADS \(hallados.first!)" : nil
    }

    private static let categorias: [(clave: String, nombre: String)] = [
        ("asc h", "ASC-H"), ("asch", "ASC-H"), ("asc us", "ASC-US"), ("ascus", "ASC-US"), ("hsil", "HSIL"), ("lsil", "LSIL"), ("agc", "AGC"),
        ("nilm", "NILM"), ("lesion de alto grado", "HSIL"), ("lesion de bajo grado", "LSIL"), ("negativa para lesion", "NILM"),
    ]

    /// Una sola categoría Bethesda. «Negativo» a secas no basta: puede ser el VPH.
    static func bethesda(en texto: String) -> String? {
        var hallados: Set<String> = []
        for f in frases(texto) {
            let p = palabras(f)
            let junta = " " + p.joined(separator: " ") + " "
            for c in categorias {
                guard let r = junta.range(of: " \(c.clave) ") else { continue }
                if !niega(palabras(String(junta[..<r.lowerBound]))[...]) { hallados.insert(c.nombre) }
            }
        }
        return hallados.count == 1 ? "Bethesda: \(hallados.first!)" : nil
    }

    static func seRefiere(_ texto: String) -> Bool {
        frases(texto).contains { f in
            guard let m = f.firstMatch(of: #/\b(?:referid[ao]s?|referir\w*|se refiere|reenvi\w*)\b(?!\s+(?:por|de|del|desde)\b)/#) else { return false }
            return !niega(palabras(String(f[..<m.range.lowerBound]))[...])
        }
    }
}
