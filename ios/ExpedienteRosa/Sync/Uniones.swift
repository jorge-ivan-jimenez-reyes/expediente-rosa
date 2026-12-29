import Foundation
import SwiftData

/// Uniones y separaciones sobre lo guardado en el teléfono. No guarda: quien llama hace un solo `save()` con todo.
/// Aplicar dos veces la misma decisión no cambia nada.
@MainActor
struct Uniones {
    let contexto: ModelContext

    func ficha(_ id: String) throws -> Paciente? {
        try contexto.fetch(FetchDescriptor<Paciente>(predicate: #Predicate { $0.id == id })).first
    }

    /// La ficha en la que quedó, siguiendo las uniones hasta la última que está en el teléfono.
    func viva(de id: String) throws -> Paciente? {
        guard var p = try ficha(id) else { return nil }
        var vistas: Set<String> = [p.id]
        while let otra = p.fusionadaEn, vistas.insert(otra).inserted, let sigue = try ficha(otra) { p = sigue }
        return p
    }

    /// Todas las que terminaron en `id`, con ella misma.
    func fichas(de id: String) throws -> Set<String> {
        let unidas = try contexto.fetch(FetchDescriptor<Paciente>(predicate: #Predicate { $0.fusionadaEn != nil }))
        return Set(try unidas.filter { try viva(de: $0.id)?.id == id }.map(\.id) + [id])
    }

    /// `b` pasa a `a`. Sin alguna de las dos en el teléfono no hace nada.
    func unir(_ b: String, en a: String) throws {
        guard a != b, let fb = try ficha(b), let fa = try ficha(a) else { return }
        // Al revés de como estaba: vale la decisión más nueva del servidor.
        if try viva(de: a)?.id == b { fa.fusionadaEn = nil }
        guard let viva = try viva(de: a), viva.id != b else { return }
        if try self.viva(de: b)?.id != viva.id { fb.fusionadaEn = a }
        try mover(de: b, a: viva.id)
    }

    /// Si estaban unidas, cada quien recupera lo suyo. Devuelve true si deshizo algo.
    func separar(_ a: String, _ b: String) throws -> Bool {
        var deshizo = false
        for (x, y) in [(a, b), (b, a)] {
            guard let f = try ficha(x), f.fusionadaEn == y else { continue }
            try soltar(f)
            deshizo = true
        }
        return deshizo
    }

    /// El servidor se restauró de un respaldo y puede no tener estas uniones: se vuelve a empezar con su lista.
    func soltarTodas() throws {
        for f in try contexto.fetch(FetchDescriptor<Paciente>(predicate: #Predicate { $0.fusionadaEn != nil })) { try soltar(f) }
    }

    /// También se lleva lo de las que se habían unido antes a ella.
    private func soltar(_ f: Paciente) throws {
        let id = f.id
        f.fusionadaEn = nil
        for origen in try fichas(de: id) {
            let queda = origen == id ? nil : origen
            for e in try contexto.fetch(FetchDescriptor<Estudio>(predicate: #Predicate { $0.fichaOriginal == origen })) { e.pacienteId = id; e.fichaOriginal = queda }
            for v in try contexto.fetch(FetchDescriptor<Visita>(predicate: #Predicate { $0.fichaOriginal == origen })) { v.pacienteId = id; v.fichaOriginal = queda }
        }
    }

    private func mover(de b: String, a: String) throws {
        for e in try contexto.fetch(FetchDescriptor<Estudio>(predicate: #Predicate { $0.pacienteId == b })) {
            e.fichaOriginal = e.fichaOriginal ?? b
            e.pacienteId = a
            if e.fichaOriginal == a { e.fichaOriginal = nil }
        }
        for v in try contexto.fetch(FetchDescriptor<Visita>(predicate: #Predicate { $0.pacienteId == b })) {
            v.fichaOriginal = v.fichaOriginal ?? b
            v.pacienteId = a
            if v.fichaOriginal == a { v.fichaOriginal = nil }
        }
    }
}
