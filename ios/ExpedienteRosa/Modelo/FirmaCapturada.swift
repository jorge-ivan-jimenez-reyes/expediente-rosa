import CoreGraphics
import Foundation
import PencilKit

/// La firma como viaja al servidor: trazos de puntos `[x, y]` entre 0 y 1, más el dibujo original,
/// que se queda en el teléfono hasta que el servidor la tenga.
struct FirmaCapturada: Sendable, Equatable {
    enum Metodo: String, Codable, Sendable { case dedo, lapiz, mouse }
    static let maxTrazos = 200, maxPuntos = 5000

    var dibujo: Data
    var metodo: Metodo
    var trazos: [[[Double]]]

    /// Lo que pide el contrato: hasta 200 trazos y 5,000 puntos, y al menos un trazo que avance
    /// 0.02 en un eje: puros toques no son una firma.
    var vale: Bool {
        !dibujo.isEmpty && trazos.count <= Self.maxTrazos && trazos.reduce(0) { $0 + $1.count } <= Self.maxPuntos
            && trazos.contains(where: Self.avanza) && trazos.allSatisfy { t in !t.isEmpty && t.allSatisfy { p in p.count == 2 && p.allSatisfy((0...1).contains) } }
    }
}

extension FirmaCapturada {
    /// Con un poco menos de 0.02, por el redondeo, como el servidor.
    private static func avanza(_ trazo: [[Double]]) -> Bool {
        (0...1).contains { eje in
            let v = trazo.compactMap { $0.count == 2 ? $0[eje] : nil }
            return (v.max() ?? 0) - (v.min() ?? 0) >= 0.0199
        }
    }

    /// nil si todavía no hay firma (nada, o solo toques).
    init?(_ dibujo: PKDrawing, lienzo: CGSize, metodo: Metodo) {
        let curvas = dibujo.strokes.map { trazo in
            // El último punto va aparte: la interpolación puede quedarse un paso antes.
            (trazo.path.interpolatedPoints(by: .distance(1)).map(\.location)
                + (trazo.path.isEmpty ? [] : [trazo.path.interpolatedLocation(at: CGFloat(trazo.path.count - 1))]))
                .map { $0.applying(trazo.transform) }
        }
        guard let trazos = Self.normalizar(curvas, lienzo: lienzo) else { return nil }
        self.init(dibujo: dibujo.dataRepresentation(), metodo: metodo, trazos: trazos)
        guard vale else { return nil }
    }

    /// Pasa los puntos al cuadro de 0 a 1 con la misma escala en los dos ejes, para que la firma no se estire.
    /// Si un trazo se salió del lienzo, el cuadro crece hasta incluirlo: recortarlo la cambiaría.
    /// Al final quita puntos que casi no se notan, y más solo si hace falta para caber en el límite.
    static func normalizar(_ curvas: [[CGPoint]], lienzo: CGSize) -> [[[Double]]]? {
        let curvas = losMasLargos(curvas.filter { !$0.isEmpty })
        guard !curvas.isEmpty else { return nil }
        var cuadro = CGRect(origin: .zero, size: lienzo)
        for p in curvas.joined() { cuadro = cuadro.union(CGRect(origin: p, size: .zero)) }
        let lado = max(cuadro.width, cuadro.height)
        guard lado > 0, lado.isFinite else { return nil }
        let unidad = curvas.map { $0.map { CGPoint(x: ($0.x - cuadro.minX) / lado, y: ($0.y - cuadro.minY) / lado) } }

        var tolerancia = 0.0005   // medio punto en un lienzo de mil
        var trazos = unidad.map { simplificar($0, tolerancia: tolerancia) }
        while trazos.reduce(0, { $0 + $1.count }) > maxPuntos {
            tolerancia *= 1.5
            trazos = unidad.map { simplificar($0, tolerancia: tolerancia) }
        }
        // Sin repetidos seguidos: un toque es un punto, no un trazo.
        return trazos.map { t in
            t.reduce(into: [[Double]]()) { r, p in
                let q = [redondo(p.x), redondo(p.y)]
                if r.last != q { r.append(q) }
            }
        }
    }

    /// El contrato acepta 200 trazos. Si hay más se quitan los más cortos, que son toques sueltos, en vez de pedir
    /// otra firma. El dibujo completo sigue en el teléfono.
    private static func losMasLargos(_ curvas: [[CGPoint]]) -> [[CGPoint]] {
        guard curvas.count > maxTrazos else { return curvas }
        let largo = curvas.map { c in zip(c, c.dropFirst()).reduce(0.0) { $0 + hypot($1.1.x - $1.0.x, $1.1.y - $1.0.y) } }
        let quedan = Set(curvas.indices.sorted { (largo[$0], $1) > (largo[$1], $0) }.prefix(maxTrazos))
        return curvas.indices.filter(quedan.contains).map { curvas[$0] }
    }

    private static func redondo(_ v: CGFloat) -> Double { min(1, max(0, (Double(v) * 10_000).rounded() / 10_000)) }

    /// Ramer-Douglas-Peucker: ningún punto quitado queda a más de `tolerancia` de la línea que lo sustituye.
    static func simplificar(_ p: [CGPoint], tolerancia: Double) -> [CGPoint] {
        guard p.count > 2 else { return p }
        var queda = [Bool](repeating: false, count: p.count)
        queda[0] = true; queda[p.count - 1] = true
        var tramos = [(0, p.count - 1)]
        while let (i, j) = tramos.popLast() {
            guard j > i + 1 else { continue }
            var lejos = 0.0, cual = i
            for k in (i + 1)..<j {
                let d = distancia(p[k], p[i], p[j])
                if d > lejos { lejos = d; cual = k }
            }
            if lejos > tolerancia { queda[cual] = true; tramos.append((i, cual)); tramos.append((cual, j)) }
        }
        return zip(p, queda).filter(\.1).map(\.0)
    }

    /// Del punto `p` al segmento `a`–`b`.
    static func distancia(_ p: CGPoint, _ a: CGPoint, _ b: CGPoint) -> Double {
        let dx = b.x - a.x, dy = b.y - a.y, largo = dx * dx + dy * dy
        let t = largo == 0 ? 0 : min(1, max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / largo))
        return Double(hypot(p.x - a.x - t * dx, p.y - a.y - t * dy))
    }
}
