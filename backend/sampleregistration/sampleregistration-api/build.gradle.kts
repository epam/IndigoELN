plugins {
    `java-library`
    `eln-conventions`
    id("io.quarkus")
}

dependencies {
    api(project(":common:common"))
    testImplementation(project(":common:common-test"))
}

group = "com.epam.indigoeln"
