plugins {
    `java-library`
    `eln-conventions`
    id("io.quarkus")
}

dependencies {
    api(project(":sampleregistration:sampleregistration-core"))
    api("io.quarkus:quarkus-flyway")
}

group = "com.epam.indigoeln"
