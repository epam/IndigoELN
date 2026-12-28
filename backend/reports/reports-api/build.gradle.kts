plugins {
    `java-library`
    `eln-conventions`
    id("io.quarkus")
}

dependencies {
    api(project(":common:common"))
    api(project(":eln:eln-api"))
}

group = "com.epam.indigoeln"
