pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "expediente-rosa-android"
include(":nucleo")
// El núcleo se prueba sin el SDK de Android: `probar.sh` pasa -PsoloNucleo.
if (!providers.gradleProperty("soloNucleo").isPresent) include(":app")
