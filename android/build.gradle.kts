// Una sola versión de cada plugin para los dos módulos.
plugins {
    kotlin("jvm") version "2.4.21" apply false
    kotlin("plugin.serialization") version "2.4.21" apply false
    kotlin("plugin.compose") version "2.4.21" apply false
    id("com.android.application") version "9.5.3" apply false
    id("com.google.devtools.ksp") version "2.3.16" apply false
}
