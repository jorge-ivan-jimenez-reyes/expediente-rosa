import Foundation

/// Un día sin hora, «AAAA-MM-DD», en la zona del teléfono y siempre en calendario gregoriano.
enum Dia {
    static func texto(_ d: Date, zona: TimeZone = .current) -> String {
        Date.ISO8601FormatStyle(timeZone: zona).year().month().day().format(d)
    }
    static var hoy: String { texto(.now) }

    /// nil si no es un día escrito «AAAA-MM-DD».
    static func partes(_ s: String?) -> (anio: Int, mesDia: String)? {
        guard let s, s.wholeMatch(of: /\d{4}-\d{2}-\d{2}/) != nil, let a = Int(s.prefix(4)), a > 0 else { return nil }
        return (a, String(s.suffix(5)))
    }

    /// Años completos de un día a otro.
    static func anios(desde: String, hasta: String) -> Int? {
        guard let d = partes(desde), let h = partes(hasta) else { return nil }
        return h.anio - d.anio - (h.mesDia < d.mesDia ? 1 : 0)
    }
}

/// `edad` es la que tenía en `edadEn`. Casos compartidos con las otras plataformas: contrato/casos-edad.json.
enum Edad {
    /// La cumplida hoy. Con el reloj del teléfono atrasado nunca da menos que la registrada.
    static func mostrada(nacimiento: String?, edad: Int?, edadEn: String?, hoy: String = Dia.hoy) -> Int? {
        if let nacimiento, let a = Dia.anios(desde: nacimiento, hasta: hoy) { return max(0, a) }
        guard let edad else { return nil }
        return edad + max(0, edadEn.flatMap { Dia.anios(desde: $0, hasta: hoy) } ?? 0)
    }

    /// Con esto se comparan pacientes: no depende del día en que se compara.
    /// `nil` donde TypeScript da un valor falso (undefined, NaN, 0).
    static func anioEstimado(nacimiento: String?, edad: Int?, edadEn: String?, hoy: String = Dia.hoy) -> Int? {
        let anio: Int?
        if let nacimiento, !nacimiento.isEmpty {
            // «+198» no es un año, aunque Int lo entienda.
            let cifras = nacimiento.prefix(4).drop(while: \.isWhitespace)
            anio = cifras.allSatisfy { ("0"..."9").contains($0) } ? Int(cifras) : nil
        } else if let edad, let en = Dia.partes(edadEn ?? hoy) {
            anio = en.anio - edad
        } else {
            anio = nil
        }
        return anio == 0 ? nil : anio
    }
}
