package com.epam.indigoeln.flyway;

import com.epam.indigoeln.eln.ELNBaseTest;
import com.epam.indigoeln.flyway.migrations.R__300_rebuild_pictures;
import com.epam.indigoeln.reaction.service.MutationsTestBase;
import io.quarkus.test.junit.QuarkusTest;
import io.quarkus.test.security.TestSecurity;
import org.flywaydb.core.api.configuration.Configuration;
import org.flywaydb.core.api.migration.Context;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

@QuarkusTest
@TestSecurity(user = ELNBaseTest.JOHN_USERNAME)
class RebuildPicturesMigrationTest extends MutationsTestBase {

    private static final String OLD = "old";

    @Test
    void rebuildsCompoundAndExperimentPictures() throws Exception {
        initExperiment("RebuildPicturesMigrationTest");
        experiment.mutateSetSchemeFromResource("/reaction-testCase1.rxn");

        try (Connection conn = databasePool.get().getConnection()) {
            Map<UUID, String> compounds = pictures(conn, "Compound");
            Map<UUID, String> experiments = pictures(conn, "Experiment");
            assertThat(compounds).hasSize(4);
            assertThat(experiments).containsKey(experiment.experiment().getId());

            try (Statement st = conn.createStatement()) {
                st.execute("UPDATE Compound SET picture = convert_to('" + OLD + "', 'UTF8')");
                st.execute("UPDATE Experiment SET picture = convert_to('" + OLD + "', 'UTF8')");
            }

            new R__300_rebuild_pictures().migrate(context(conn));

            // same pictures the application renders itself
            assertThat(pictures(conn, "Compound")).isEqualTo(compounds);
            assertThat(pictures(conn, "Experiment")).isEqualTo(experiments);
        }
    }

    private static Map<UUID, String> pictures(Connection conn, String table) throws SQLException {
        Map<UUID, String> result = new HashMap<>();
        try (Statement st = conn.createStatement();
             ResultSet rs = st.executeQuery("SELECT id, picture FROM " + table + " WHERE picture IS NOT NULL")) {
            while (rs.next()) {
                result.put(rs.getObject(1, UUID.class), new String(rs.getBytes(2), StandardCharsets.UTF_8));
            }
        }
        return result;
    }

    private static Context context(Connection conn) {
        return new Context() {
            @Override
            public Configuration getConfiguration() {
                throw new UnsupportedOperationException();
            }

            @Override
            public Connection getConnection() {
                return conn;
            }
        };
    }
}
