import SwiftUI
import VisionKit

/// Cámara de documentos: recorta y endereza la hoja. La imagen pasa directo a la app, sin guardarse en Fotos.
struct CamaraHoja: UIViewControllerRepresentable {
    /// La primera página y cuántas se tomaron. nil si se canceló.
    var alTerminar: (Result<(hoja: UIImage, paginas: Int)?, any Error>) -> Void

    /// false en el simulador y en aparatos sin cámara: ahí se elige una foto.
    @MainActor static var disponible: Bool { VNDocumentCameraViewController.isSupported }

    func makeUIViewController(context: Context) -> VNDocumentCameraViewController {
        let c = VNDocumentCameraViewController()
        c.delegate = context.coordinator
        return c
    }
    func updateUIViewController(_ c: VNDocumentCameraViewController, context: Context) {}
    func makeCoordinator() -> Coordinador { Coordinador(alTerminar) }

    final class Coordinador: NSObject, VNDocumentCameraViewControllerDelegate {
        let alTerminar: (Result<(hoja: UIImage, paginas: Int)?, any Error>) -> Void
        init(_ alTerminar: @escaping (Result<(hoja: UIImage, paginas: Int)?, any Error>) -> Void) { self.alTerminar = alTerminar }

        func documentCameraViewController(_ c: VNDocumentCameraViewController, didFinishWith tomadas: VNDocumentCameraScan) {
            alTerminar(.success(tomadas.pageCount > 0 ? (tomadas.imageOfPage(at: 0), tomadas.pageCount) : nil))
        }
        func documentCameraViewControllerDidCancel(_ c: VNDocumentCameraViewController) { alTerminar(.success(nil)) }
        func documentCameraViewController(_ c: VNDocumentCameraViewController, didFailWithError error: any Error) { alTerminar(.failure(error)) }
    }
}

extension View {
    /// Abre la cámara a pantalla completa y entrega la hoja. `alAvisar` recibe lo que hay que decirle a quien captura.
    func camaraHoja(abierta: Binding<Bool>, alAvisar: @escaping (String) -> Void, alLeer: @escaping (UIImage) -> Void) -> some View {
        fullScreenCover(isPresented: abierta) {
            CamaraHoja { resultado in
                abierta.wrappedValue = false
                switch resultado {
                case .success(let tomada?):
                    alLeer(tomada.hoja)
                    if tomada.paginas > 1 { alAvisar("Tomaste \(tomada.paginas) páginas y solo se leyó la primera. Escanea las demás una por una.") }
                case .success(nil): break
                case .failure: alAvisar("No se pudo abrir la cámara. Revisa el permiso en Ajustes o elige una foto.")
                }
            }
            .ignoresSafeArea()
        }
    }
}
