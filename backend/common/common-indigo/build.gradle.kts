plugins {
    `java-library`
    `eln-conventions`
}

dependencies {
    api(project(":common:common"))

    api("com.epam.indigo:indigo:1.49.0")
    api("com.epam.indigo:indigo-renderer:1.49.0")
}

group = "com.epam.indigoeln"
