import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    kotlin("jvm")
    kotlin("plugin.serialization")
    `java-test-fixtures`
}

dependencies {
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.12.0")
    testFixturesImplementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.12.0")
    testImplementation("org.junit.jupiter:junit-jupiter:6.1.3")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
    testImplementation("com.networknt:json-schema-validator:3.0.9")
}

// Bytecode de Java 17: es el que acepta una app de Android.
kotlin { compilerOptions { jvmTarget = JvmTarget.JVM_17 } }
java { targetCompatibility = JavaVersion.VERSION_17 }

// Las pruebas leen los mismos casos y ejemplos que TypeScript y Swift.
sourceSets.test { resources.srcDir("../../contrato") }

tasks.test {
    useJUnitPlatform { excludeTags("api-real") }
    testLogging { events("failed"); setExceptionFormat("short") }
}

tasks.register<Test>("apiReal") {
    description = "Teléfonos completos contra una API de pruebas: -Papi=http://127.0.0.1:8787/api, y -Pcontrasena si no es la de la demo"
    testClassesDirs = sourceSets.test.get().output.classesDirs
    classpath = sourceSets.test.get().runtimeClasspath
    useJUnitPlatform { includeTags("api-real") }
    providers.gradleProperty("api").orNull?.let { systemProperty("api", it) }
    systemProperty("contrasena", providers.gradleProperty("contrasena").getOrElse("demo-rosa-2026"))
    outputs.upToDateWhen { false }
    testLogging { events("passed", "failed"); setExceptionFormat("full") }
}

tasks.register<JavaExec>("servidorFalso") {
    description = "Servidor con las reglas del contrato, para la app en desarrollo. Puerto: --args=8815"
    classpath = sourceSets["testFixtures"].runtimeClasspath
    mainClass = "expedienterosa.nucleo.ServidorFalso"
}
