import Foundation

/// Los datos del alta y la firma que los acompaña. La firma es de quien dicen los datos: si cambia el nombre, los
/// apellidos, el nacimiento o la edad, se quita y se pide otra vez.
struct CapturaAlta: Equatable {
    var datos = DatosAlta() {
        didSet {
            guard firma != nil, datos.quien != oldValue.quien else { return }
            firma = nil
            lienzo += 1
            seQuito = true
        }
    }
    var firma: FirmaCapturada? { didSet { if firma != nil { seQuito = false } } }
    /// Cambia para empezar con el lienzo en blanco.
    private(set) var lienzo = 0
    /// Se quitó una firma y hay que decirlo.
    private(set) var seQuito = false
}

private extension DatosAlta {
    var quien: [String?] {
        let p = paciente
        return [p.nombre, p.apellidoPaterno, p.apellidoMaterno, p.nacimiento, p.edad.map(String.init)]
    }
}

extension NuevaPaciente {
    /// Lo que se sabe de una ficha, para volver a registrarla. La edad es la de hoy.
    init(_ p: Paciente) {
        self.init(nombre: p.nombre, apellidoPaterno: p.apellidoPaterno, apellidoMaterno: p.apellidoMaterno, nacimiento: p.nacimiento,
                  edad: p.edadActual, comunidad: p.comunidad, municipio: p.municipio, entidadNacimiento: p.entidadNacimiento, idExterno: p.idExterno)
    }
}

/// Lo que leyó la hoja, ya como texto de los campos de la búsqueda.
struct DatosHoja: Equatable {
    var nombre, paterno, materno, edad, comunidad: String
    /// La búsqueda no los usa; pasan al alta si es nueva.
    var nacimiento, municipio: String?

    init(_ p: NuevaPaciente) {
        nombre = p.nombre; paterno = p.apellidoPaterno; materno = p.apellidoMaterno ?? ""; comunidad = p.comunidad
        nacimiento = p.nacimiento; municipio = p.municipio
        edad = (p.edad ?? Edad.mostrada(nacimiento: p.nacimiento, edad: nil, edadEn: nil)).map(String.init) ?? ""
    }

    /// Lo que se buscó, con lo que además decía la hoja. Lo que se cambió a mano manda, y con otro nombre o apellido no pasa
    /// nada: una hermana comparte casi todo.
    func completar(_ buscada: NuevaPaciente) -> NuevaPaciente {
        guard buscada.nombre.limpio == nombre.limpio, buscada.apellidoPaterno.limpio == paterno.limpio,
              (buscada.apellidoMaterno ?? "").limpio == materno.limpio else { return buscada }
        var p = buscada
        if p.edad.map(String.init) ?? "" == edad { p.nacimiento = nacimiento }
        if p.comunidad.limpio == comunidad.limpio || comunidad.limpio.isEmpty { p.municipio = municipio }
        return p
    }
}
