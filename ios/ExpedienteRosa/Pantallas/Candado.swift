import SwiftUI

/// Tapa la app mientras hay que volver a entrar. Es una ventana aparte, encima de todo: cubre también lo que esté
/// abierto en una hoja, y lo que se estaba escribiendo sigue ahí al entrar.
@MainActor
final class Candado {
    private var ventanas: [UIWindow] = []

    func poner(_ vista: some View) {
        guard ventanas.isEmpty else { return }
        ventanas = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.map { escena in
            escena.windows.forEach { $0.endEditing(true) }
            let v = UIWindow(windowScene: escena)
            v.windowLevel = .alert + 1
            v.rootViewController = UIHostingController(rootView: vista)
            v.accessibilityViewIsModal = true
            v.makeKeyAndVisible()
            return v
        }
    }

    func quitar() {
        ventanas.forEach { $0.isHidden = true }
        ventanas = []
    }
}
