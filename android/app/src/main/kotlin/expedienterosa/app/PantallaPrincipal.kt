package expedienterosa.app

import android.app.KeyguardManager
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import expedienterosa.app.datos.haySenal
import expedienterosa.app.pantallas.Raiz

class PantallaPrincipal : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Datos de salud: ni en la vista de apps recientes ni en capturas de pantalla.
        if (!BuildConfig.PERMITE_CAPTURAS) window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)
        enableEdgeToEdge()
        val sinBloqueo = !getSystemService(KeyguardManager::class.java).isDeviceSecure
        val telefono = (application as AppRosa).telefono
        setContent { Raiz(telefono, applicationContext.haySenal(), sinBloqueo) }
    }
}
