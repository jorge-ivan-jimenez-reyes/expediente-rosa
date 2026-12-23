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
