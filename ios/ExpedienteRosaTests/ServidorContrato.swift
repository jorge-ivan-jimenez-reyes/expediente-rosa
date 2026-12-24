import CryptoKit
import Foundation
@testable import ExpedienteRosa

typealias Json = [String: Any]

/// Un servidor de mentira que cumple el «Contrato común» de SPEC.md en memoria, para probar la app sin levantar la API.
/// `ProtocoloTests.testElServidorDePruebaCumpleLosEjemplosDelContrato` lo compara con `protocolo-1.json`: si se
/// ablanda, falla esa prueba.
final class ServidorContrato: @unchecked Sendable {
    /// Lo que se pierde al restaurar un respaldo viejo.
    struct Base { var pacientes: [String: Json] = [:], registros: [String: Json] = [:], llaves: [String: (contenido: String, resultado: Json)] = [:]
                  var decisiones: [Json] = [], conflictos = 0 }
    var base = Base()
    var epoca = "epoca-1"
    var organizacion: Json = ServidorContrato.organizacionDePrueba
    var protocolos = 1...1
    var porPagina = 500
    /// Para forzar un resultado: recibe el evento y contesta el motivo y si se reintenta, o nil para seguir normal.
    var rechazar: ((Json) -> (motivo: String, reintentable: Bool)?)?
    /// Cambia la respuesta de una ruta antes de mandarla (o la corta, con un código).
    var estorbo: ((_ ruta: String, _ codigo: Int, _ cuerpo: String) -> (Int, String))?
    private(set) var peticiones: [(ruta: String, consulta: [String: String], etag: String?, cuerpo: Json)] = []

    nonisolated(unsafe) static let organizacionDePrueba: Json = [
        "nombre": "Brigada Ficticia", "nombreLegal": "Brigada Ficticia A.C.", "estados": ["Oaxaca", "Jalisco"],
        "etiquetas": ["idExterno": "Clave BF"],
        "consentimiento": ["version": "demo-1", "titulo": "Consentimiento", "ficticio": true,
                           "parrafos": ["Texto ficticio de prueba.", "No es un consentimiento válido."]] as Json,
        "formulario": ["municipio": "opcional", "entidadNacimiento": "opcional", "idExterno": "opcional"],
        "estudios": ["mastografia", "papanicolaou"], "reglas": ["version": "r1", "validadas": false] as Json,
    ]

    /// Lo atiende `ServidorFalso`, que es quien intercepta la red.
    func cliente(token: String? = "t") -> ClienteAPI {
        ServidorFalso.alPedir = { [self] in atender($0, $1) }
        return ServidorFalso.cliente(token: token)
    }

    func pedidas(_ ruta: String) -> Int { peticiones.count { $0.ruta == ruta } }
    /// Los eventos que han llegado a `/sync`, repetidos incluidos.
    var recibidos: [Json] { peticiones.filter { $0.ruta == "sync" }.flatMap { $0.cuerpo["eventos"] as? [Json] ?? [] } }

    private func atender(_ r: URLRequest, _ cuerpo: Data) -> (Int, String, [String: String]) {
        let ruta = String(r.url!.path.dropFirst("/api/".count))
        let q = Dictionary(uniqueKeysWithValues: (URLComponents(url: r.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []).map { ($0.name, $0.value ?? "") })
        let etag = r.value(forHTTPHeaderField: "If-None-Match")
        let json = (try? JSONSerialization.jsonObject(with: cuerpo)) as? Json ?? [:]
        peticiones.append((ruta, q, etag, json))
        var (codigo, salida) = responder(ruta, q, json)
        if let e = estorbo { (codigo, salida) = e(ruta, codigo, salida) }
        var cabeceras: [String: String] = ruta.hasPrefix("pacientes") ? ["X-Epoca": epoca] : [:]
        if ruta == "pacientes", codigo == 200 {
            let suyo = "\"" + SHA256.hash(data: Data(salida.utf8)).prefix(8).map { String(format: "%02x", $0) }.joined() + "\""
            cabeceras["ETag"] = suyo
            if etag == suyo { return (304, "", cabeceras) }
        }
        return (codigo, salida, cabeceras)
    }

    private func responder(_ ruta: String, _ q: [String: String], _ json: Json) -> (Int, String) {
        switch ruta {
        case "organizacion": return (200, Self.texto(organizacion))
        case "sync": return sync(json)
        case "decisiones":
            var lista = base.decisiones
            if let d = q["desde"] {
                guard let i = lista.firstIndex(where: { $0["cursor"] as? String == d }) else {
                    return (400, Self.texto(["error": "Ese cursor no sirve", "reiniciar": true]))
                }
                lista = Array(lista[(i + 1)...])
            }
            let pagina = Array(lista.prefix(min(porPagina, Int(q["limite"] ?? "") ?? 500)))
            return (200, Self.texto(["epoca": epoca, "decisiones": pagina, "cursor": pagina.last?["cursor"] ?? q["desde"] ?? NSNull(),
                                     "hayMas": pagina.count < lista.count]))
        case "pacientes":
            // La misma comunidad con o sin acentos ni mayúsculas es una sola, como en la API.
            let igual = { (a: Any?, b: String) in (a as? String)?.compare(b, options: [.caseInsensitive, .diacriticInsensitive]) == .orderedSame }
            let lista = base.pacientes.values.filter { p in p["fusionadaEn"] == nil && q["comunidad"].map { igual(p["comunidad"], $0) } != false }
            return (200, Self.texto(lista.map { completa($0) }.sorted { ($0["id"] as! String) < ($1["id"] as! String) }))
        case let r where r.hasPrefix("pacientes/"):
            guard let p = base.pacientes[String(r.dropFirst("pacientes/".count))] else { return (404, #"{"error":"no existe"}"#) }
            return (200, Self.texto(completa(p)))
        case "jornadas": return (200, "[]")
        default: return (404, "{}")
        }
    }

    private func completa(_ p: Json) -> Json {
        var p = p
        let suyos = { (tipo: String) in
            self.base.registros.values.filter { $0["pacienteId"] as? String == p["id"] as? String && $0["_tipo"] as? String == tipo }
                .map { r in r.filter { !$0.key.hasPrefix("_") } }.sorted { ($0["id"] as! String) < ($1["id"] as! String) }
        }
        p["estudios"] = suyos("estudio"); p["visitas"] = suyos("visita")
        return p
    }

    private func sync(_ json: Json) -> (Int, String) {
        guard let v = json["protocolo"] as? Int, protocolos.contains(v) else {
            return (426, Self.texto(["error": "protocolo", "minimo": protocolos.lowerBound, "maximo": protocolos.upperBound]))
        }
        guard let eventos = json["eventos"] as? [Json], eventos.count <= 500 else { return (400, "{}") }
        // Es otra base: no se aplica nada.
        if let suya = json["epoca"] as? String, suya != epoca { return (409, Self.texto(["error": "El servidor se restauró de un respaldo.", "epoca": epoca])) }
        let resultados = eventos.map { ev -> Json in
            var r = resultado(ev)
            r["llave"] = ev["llave"]
            return r
        }
        return (200, Self.texto(["protocolo": 1, "epoca": epoca, "resultados": resultados, "posiblesDuplicados": []]))
    }

    private func resultado(_ ev: Json) -> Json {
        if let (motivo, reintentable) = rechazar?(ev) { return ["estado": "rechazado", "motivo": motivo, "reintentable": reintentable] }
        if let motivo = Self.falla(ev) { return ["estado": "rechazado", "motivo": motivo, "reintentable": false] }
        let tipo = ev["tipo"] as! String, dato = ev[tipo == "alta" ? "paciente" : tipo] as! Json, contenido = Self.texto(dato), llave = ev["llave"] as! String
        if let ya = base.llaves[llave] { return ya.contenido == contenido ? (ya.resultado["estado"] as? String == "conflicto" ? ya.resultado : ["estado": "repetido"]) : conflicto() }

        var r: Json = ["estado": "aplicado"]
        if tipo == "alta" {
            let id = dato["id"] as! String
            if base.pacientes[id] != nil { r = conflicto() } else {
                var p = dato
                p["version"] = 1
                base.pacientes[id] = p
            }
        } else {
            guard var p = base.pacientes[dato["pacienteId"] as! String] else {
                return ["estado": "rechazado", "motivo": "paciente-pendiente", "reintentable": true]
            }
            while let otra = p["fusionadaEn"] as? String { p = base.pacientes[otra]!; r["redirigidoA"] = otra }
            let id = p["id"] as! String
            if tipo == "actualizacion" {
                if p["version"] as? Int != dato["versionBase"] as? Int || Self.cambio(p, desde: dato) { r.merge(conflicto()) { $1 } } else {
                    p.merge(dato["campos"] as! Json) { $1 }
                    p["version"] = (p["version"] as! Int) + 1
                    base.pacientes[id] = p
                }
            } else if let ya = base.registros[dato["id"] as! String] {
                // El mismo id con otro contenido no reemplaza al que estaba.
                if ya["_contenido"] as? String == contenido { r["estado"] = "repetido" } else { r.merge(conflicto()) { $1 } }
            } else {
                var x = dato
                x["_tipo"] = tipo
                x["_contenido"] = contenido
                if r["redirigidoA"] != nil { x["fichaOriginal"] = x["pacienteId"]; x["pacienteId"] = id }
                base.registros[dato["id"] as! String] = x
            }
        }
        base.llaves[llave] = (contenido, r)
        return r
    }

    /// Hoy hay otro valor que el que vio quien corrigió, aunque la versión coincida. La edad se compara por el año en que nació.
    private static func cambio(_ p: Json, desde dato: Json) -> Bool {
        guard let visto = dato["visto"] as? Json else { return false }
        func valor(_ d: Json, _ k: String) -> String? {
            guard k == "edad" else { return d[k].flatMap { $0 is NSNull ? nil : "\($0)" } }
            let anio = Int((d["edadEn"] as? String ?? Dia.hoy).prefix(4))!
            return (d["edad"] as? Int).map { String(anio - $0) }
        }
        return (dato["campos"] as! Json).keys.contains { $0 != "edadEn" && valor(p, $0) != valor(visto, $0) }
    }

    private func conflicto() -> Json { base.conflictos += 1; return ["estado": "conflicto", "conflictoId": "conflicto-\(base.conflictos)"] }

    /// Como `POST /duplicados/resolver`: mueve lo suyo y lo apunta en la lista de decisiones.
    func unir(_ b: String, en a: String) {
        base.pacientes[b]?["fusionadaEn"] = a
        for (k, r) in base.registros where r["pacienteId"] as? String == b { base.registros[k]!["fichaOriginal"] = b; base.registros[k]!["pacienteId"] = a }
        decidir("unir", a, b)
    }
    func separar(_ a: String, _ b: String) { decidir("separar", a, b) }
    private func decidir(_ tipo: String, _ a: String, _ b: String) {
        base.decisiones.append(["cursor": "\(epoca)-\(base.decisiones.count + 1)", "tipo": tipo, "a": a, "b": b, "cuando": "2026-12-23T14:26:40.000Z"])
    }

    /// Vuelve a un respaldo. La base restaurada estrena época.
    func restaurar(_ respaldo: Base) { base = respaldo; epoca += "-r" }

    // MARK: Lo que acepta

    private nonisolated static let campos: [String: (obligatorios: Set<String>, otros: Set<String>)] = [
        "paciente": (["id", "folio", "nombre", "apellidoPaterno", "comunidad", "consentimiento", "creadaPor", "creada"],
                     ["apellidoMaterno", "nacimiento", "edad", "edadEn", "municipio", "entidadNacimiento", "idExterno"]),
        "consentimiento": (["id", "pacienteId", "version", "huellaTexto", "aceptado", "registradoPor", "firma"], []),
        "estudio": (["id", "pacienteId", "tipo", "fecha", "resultado", "registradoPor"], ["nota", "visitaId", "clasificacion", "conducta", "etapa"]),
        "visita": (["id", "pacienteId", "fecha", "comunidad", "registradaPor"], ["motivo", "estado", "jornada"]),
        "actualizacion": (["pacienteId", "campos", "versionBase", "autor"], ["visto"]),
    ]
    private static let corregibles: Set<String> = ["nombre", "apellidoPaterno", "apellidoMaterno", "nacimiento", "edad", "edadEn", "comunidad",
                                                   "municipio", "entidadNacimiento", "idExterno"]

    /// El motivo por el que no se acepta, o nil.
    static func falla(_ ev: Json) -> String? {
        guard let tipo = ev["tipo"] as? String else { return "dato-invalido:tipo" }
        let donde = tipo == "alta" ? "paciente" : tipo
        if let k = ev.keys.first(where: { !["tipo", "llave", donde].contains($0) }) { return "campo-desconocido:\(k)" }
        guard let (obligatorios, otros) = campos[donde], let dato = ev[donde] as? Json else { return "dato-invalido:\(donde)" }
        if let k = dato.keys.sorted().first(where: { !obligatorios.contains($0) && !otros.contains($0) }) { return "campo-desconocido:\(k)" }
        if let k = obligatorios.sorted().first(where: { dato[$0] == nil }) { return "dato-invalido:\(donde).\(k)" }
        func fecha(_ d: Json, _ ruta: String) -> String? {
            guard let en = d["edadEn"] else { return nil }
            return (en as? String)?.wholeMatch(of: /\d{4}-\d{2}-\d{2}/) == nil ? "dato-invalido:\(ruta).edadEn" : nil
        }
        switch donde {
        case "paciente": return fecha(dato, donde)
        case "actualizacion":
            let c = dato["campos"] as? Json ?? [:]
            for d in [c, dato["visto"] as? Json ?? [:]] { if let k = d.keys.sorted().first(where: { !corregibles.contains($0) }) { return "campo-desconocido:\(k)" } }
            return c.isEmpty ? "dato-invalido:actualizacion.campos" : fecha(c, "actualizacion.campos")
        case "consentimiento":
            if (dato["huellaTexto"] as? String)?.wholeMatch(of: /[0-9a-f]{64}/) == nil { return "dato-invalido:consentimiento.huellaTexto" }
            guard let firma = dato["firma"] as? Json, Set(firma.keys) == ["metodo", "trazos"], ["dedo", "lapiz", "mouse"].contains(firma["metodo"] as? String) else {
                return "dato-invalido:consentimiento.firma"
            }
            let trazos = firma["trazos"] as? [[[Double]]] ?? []
            for (i, t) in trazos.enumerated() { for (j, p) in t.enumerated() { for (k, v) in p.enumerated() where !(0...1).contains(v) {
                return "dato-invalido:consentimiento.firma.trazos.\(i).\(j).\(k)"
            } } }
            let sirve = trazos.count <= 200 && trazos.reduce(0) { $0 + $1.count } <= 5000 && trazos.contains { $0.count >= 2 }
                && trazos.allSatisfy { $0.allSatisfy { $0.count == 2 } }
            return sirve ? nil : "dato-invalido:consentimiento.firma.trazos"
        default: return nil
        }
    }

    static func texto(_ x: Any) -> String {
        String(decoding: try! JSONSerialization.data(withJSONObject: x, options: [.sortedKeys, .withoutEscapingSlashes]), as: UTF8.self)
    }
}
