import Foundation
#if canImport(UIKit)
import UIKit
#endif

/// Lo que se pudo leer del estudio de hoy, de la hoja de diagnóstico o de un dictado.
struct EstudioLeido: Sendable, Hashable {
    var tipo: TipoEstudio?
    var resultado: Resultado?    // solo del dictado
    var clasificacion: String?   // "BI-RADS 4" o "Bethesda: LSIL", como las opciones de la pantalla
    var nota: String?
    var referida = false
    /// El resultado dicho no cuadra con la clasificación dicha.
    var contradice = false
    /// Lo que no quedó claro y tiene que llenar la persona.
    var porRevisar: [String] = []
}

/// Reglas fijas, sin modelo: lo que no está dicho o escrito con todas sus letras no se llena, se señala.
/// El médico revisa siempre antes de guardar.
enum LecturaEstudio {
    /// Hoja de diagnóstico, leída por Vision.
    static func desdeTexto(_ texto: String) -> EstudioLeido {
        // Las listas impresas («1. Rutina 2. Mastografía de tamizaje…») y los antecedentes no son lo que se hizo hoy.
        let escrito = texto.split(whereSeparator: \.isNewline).map(String.init)
            .filter { !RevisionHoja.esLista($0) && !TextoClinico.palabras($0).contains(where: TextoClinico.esDeAntes) }.joined(separator: "\n")
        let t = TextoClinico.plegar(texto)
        var r = EstudioLeido()
        let citologia = t.contains("citologia cervical") || t.contains("reporte de citologia")
        let tipos = TextoClinico.tipos(en: escrito)
        r.tipo = citologia ? .papanicolaou : (tipos.count == 1 ? tipos.first : nil)
        // El formato de citología imprime toda la lista Bethesda: ahí la captura el médico.
        let traeLeyenda = t.contains("categoria del diagnostico") || t.contains("otro hallazgo")
        r.clasificacion = TextoClinico.birads(en: escrito) ?? (traeLeyenda ? nil : TextoClinico.bethesda(en: escrito))
        r.referida = TextoClinico.seRefiere(escrito)
        r.nota = notas(texto)
        if r.tipo == nil { r.porRevisar.append("tipo") }
        if r.clasificacion == nil { r.porRevisar.append("clasificación") }
        return r
    }

    /// «mastografía normal, regresa en un año». La nota es lo dictado, tal cual.
    static func desdeDictado(_ texto: String) -> EstudioLeido {
        var r = EstudioLeido()
        r.nota = texto.limpio.nilSiVacio
        if TextoClinico.diceQueNoSeHizo(texto) { r.porRevisar = ["dice que no se hizo"]; return r }
        let tipos = TextoClinico.tipos(en: texto)
        if tipos.count == 1 { r.tipo = tipos.first } else { r.porRevisar.append("tipo") }
        r.clasificacion = TextoClinico.birads(en: texto) ?? TextoClinico.bethesda(en: texto)
        if r.clasificacion == nil, TextoClinico.mencionaBirads(texto) || texto.localizedStandardContains("bethesda") { r.porRevisar.append("clasificación") }
        r.referida = TextoClinico.seRefiere(texto)
        r.resultado = tipos.count > 1 ? nil : TextoClinico.resultado(en: texto)
        // Con clasificación, la pantalla propone el resultado de su tabla; si lo dictado dice otro, decide la persona.
        let propuesto = r.clasificacion.flatMap(Clasificacion.sugerencia)?.resultado
        if let dicho = r.resultado, let propuesto, dicho != propuesto { r.resultado = nil; r.contradice = true }
        if r.contradice || (r.resultado == nil && propuesto == nil) { r.porRevisar.append("resultado") }
        return r
    }

    /// Renglones escritos después de «Notas:», hasta el pie de página.
    static func notas(_ texto: String) -> String? {
        let lineas = texto.split(whereSeparator: \.isNewline).map { String($0).trimmingCharacters(in: .whitespaces) }
        // «Notas:» puede quedar tapada por lo escrito: entonces se toma lo que sigue a «Motivo de referencia».
        guard let i = lineas.firstIndex(where: { TextoClinico.plegar($0).hasPrefix("notas") })
                ?? lineas.firstIndex(where: { TextoClinico.plegar($0).contains("motivo de referencia") }) else { return nil }
        var partes: [String] = []
        let enMismo = TextoClinico.plegar(lineas[i]).hasPrefix("notas")
            ? lineas[i].drop(while: { $0 != ":" }).dropFirst().trimmingCharacters(in: .whitespaces) : ""
        if !enMismo.isEmpty { partes.append(enMismo) }
        for l in lineas[(i + 1)...] {
            let p = TextoClinico.plegar(l)
            if p.hasPrefix("contacto") || p.contains("@") || p.contains("www") || p.contains("sello") { break }
            if !l.isEmpty { partes.append(l) }
        }
        let n = partes.joined(separator: " ")
        return n.nilSiVacio
    }

    #if canImport(UIKit)
    /// Foto de la hoja de diagnóstico → estudio de hoy.
    static func leer(_ imagen: UIImage) async throws -> EstudioLeido {
        let texto: String
        if let cg = imagen.cgImage {
            texto = try await LectorTexto.leer(cg, orientacion: imagen.imageOrientation.orientacionCG)
        } else if let dibujada = imagen.cgParaVision {
            texto = try await LectorTexto.leer(dibujada, orientacion: .up)
        } else {
            throw ErrorInteligencia.imagenIlegible
        }
        return desdeTexto(texto)
    }
    #endif
}
