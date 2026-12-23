package expedienterosa.app.datos

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import expedienterosa.nucleo.Falla
import expedienterosa.nucleo.Secretos
import expedienterosa.nucleo.TipoFalla
import java.security.GeneralSecurityException
import java.security.KeyStore
import java.security.ProviderException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * El token de la sesión, cifrado con una llave que no sale del Keystore del teléfono. No pide huella ni código:
 * la sincronización en segundo plano también lo necesita.
 */
class SecretosCifrados(contexto: Context, private val clave: () -> SecretKey = ::claveDelTelefono) : Secretos {
    private val archivo: SharedPreferences = contexto.getSharedPreferences("secretos", Context.MODE_PRIVATE)

    @Synchronized
    override fun leer(llave: String): String? {
        val guardado = archivo.getString(llave, null) ?: return null
        return try {
            val bytes = Base64.decode(guardado, Base64.NO_WRAP)
            val cifra = Cipher.getInstance(TRANSFORMACION)
            cifra.init(Cipher.DECRYPT_MODE, clave(), GCMParameterSpec(128, bytes, 0, IV))
            // Con la llave como dato extra, un secreto no se puede poner en el lugar de otro.
            cifra.updateAAD(llave.toByteArray())
            cifra.doFinal(bytes, IV, bytes.size - IV).decodeToString()
        } catch (_: GeneralSecurityException) {
            null // Sin token se vuelve a entrar. Lo capturado no depende de esto.
        } catch (_: IllegalArgumentException) {
            null
        } catch (_: ProviderException) {
            null // El Keystore de algunos teléfonos falla así. Al volver a abrir se intenta otra vez.
        }
    }

    @Synchronized
    override fun guardar(llave: String, valor: String?) {
        val editor = archivo.edit()
        if (valor == null) {
            editor.remove(llave)
        } else {
            val cifra = Cipher.getInstance(TRANSFORMACION)
            cifra.init(Cipher.ENCRYPT_MODE, clave())
            cifra.updateAAD(llave.toByteArray())
            editor.putString(llave, Base64.encodeToString(cifra.iv + cifra.doFinal(valor.toByteArray()), Base64.NO_WRAP))
        }
        if (!editor.commit()) throw Falla(TipoFalla.TELEFONO_LLENO)
    }

    private companion object {
        const val TRANSFORMACION = "AES/GCM/NoPadding"
        const val IV = 12
    }
}

private fun claveDelTelefono(): SecretKey {
    val almacen = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (almacen.getKey("sesion", null) as? SecretKey)?.let { return it }
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
        init(
            KeyGenParameterSpec.Builder("sesion", KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        generateKey()
    }
}
