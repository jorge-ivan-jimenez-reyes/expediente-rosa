import SwiftUI
import UIKit
import XCTest
@testable import ExpedienteRosa

/// Contraste WCAG AA (4.5:1) del texto sobre los fondos de la app, en claro y en oscuro.
@MainActor
final class TemaTests: XCTestCase {
    func testElTextoSeLeeSobreTodosLosFondos() {
        let textos: [(String, Color)] = [("secundario", Tema.secundario), ("rosa", Tema.rosa), ("verde", Tema.verde), ("ámbar", Tema.ambar), ("rojo", Tema.rojo)]
        let fondos: [(String, Color)] = [("fondo", Tema.fondo), ("superficie", Tema.superficie), ("campo", Tema.campo)]
        for estilo in [UIUserInterfaceStyle.light, .dark] {
            for (t, texto) in textos {
                for (f, fondo) in fondos {
                    let c = Self.contraste(texto, sobre: [fondo], estilo)
                    XCTAssertGreaterThanOrEqual(c, 4.5, "\(t) sobre \(f), \(estilo == .dark ? "oscuro" : "claro"): \(c)")
                }
                // Chip: el mismo color al 14 % sobre la tarjeta.
                let c = Self.contraste(texto, sobre: [Tema.superficie, texto.opacity(0.14)], estilo)
                XCTAssertGreaterThanOrEqual(c, 4.5, "chip \(t), \(estilo == .dark ? "oscuro" : "claro"): \(c)")
            }
        }
    }

    private static func contraste(_ texto: Color, sobre capas: [Color], _ estilo: UIUserInterfaceStyle) -> Double {
        let rasgos = UITraitCollection(userInterfaceStyle: estilo)
        func rgba(_ c: Color) -> [Double] {
            var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
            UIColor(c).resolvedColor(with: rasgos).getRed(&r, green: &g, blue: &b, alpha: &a)
            return [r, g, b, a].map(Double.init)
        }
        func encima(_ arriba: [Double], _ abajo: [Double]) -> [Double] {
            (0..<3).map { arriba[$0] * arriba[3] + abajo[$0] * (1 - arriba[3]) } + [1]
        }
        func luz(_ c: [Double]) -> Double {
            let l = c.prefix(3).map { $0 <= 0.03928 ? $0 / 12.92 : pow(($0 + 0.055) / 1.055, 2.4) }
            return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2]
        }
        let fondo = capas.map(rgba).reduce([0, 0, 0, 1]) { encima($1, $0) }
        let a = luz(encima(rgba(texto), fondo)), b = luz(fondo)
        return (max(a, b) + 0.05) / (min(a, b) + 0.05)
    }
}
