plugins {
    java
    `eln-conventions`
    `eln-licenses`
    id("io.quarkus")
}

dependencies {
    implementation(project(":common:common-aws-service"))
    implementation(project(":reports:reports-core"))
}

group = "com.epam.indigoeln"

val buildDocker = tasks.register<Exec>("buildDocker") {
    outputs.upToDateWhen { false }
    commandLine("docker", "build", "-f", "src/main/docker/Dockerfile.jvm", "-t", "indigoeln/reports-aws:built", ".")
    standardOutput = System.out
    errorOutput = System.err
}

tasks.named("assemble") {
    finalizedBy("buildDocker")
}
