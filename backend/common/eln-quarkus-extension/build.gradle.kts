plugins {
    `eln-conventions`
    id("io.quarkus.extension")
}

quarkusExtension {
    deploymentModule.set(":common:eln-quarkus-extension-deployment")
}

dependencies {
    implementation("io.quarkus:quarkus-arc")
    implementation("org.jspecify:jspecify")
}

group = "com.epam.indigoeln"
version = "3.0.0-SNAPSHOT"
