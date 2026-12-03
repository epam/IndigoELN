package com.epam.indigoeln.flyway.util;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.UUID;
import java.util.function.Function;

public final class JdbcUtil {

    private JdbcUtil() {
    }

    /**
     * Runs {@code selectSql}, which must return {@code (id UUID, value TEXT)}, and for each row runs
     * {@code updateSql} with parameters {@code (mapper(value), id)}.
     *
     * @return number of updated rows
     */
    public static int updateEach(Connection conn, String selectSql, String updateSql,
                                 Function<String, Object> mapper) throws SQLException {
        int count = 0;
        try (PreparedStatement stList = conn.prepareStatement(selectSql);
             PreparedStatement stUpdate = conn.prepareStatement(updateSql);
             ResultSet rs = stList.executeQuery()) {
            while (rs.next()) {
                UUID id = rs.getObject(1, UUID.class);
                Object value;
                try {
                    value = mapper.apply(rs.getString(2));
                } catch (RuntimeException e) {
                    throw new IllegalStateException("Failed to migrate row " + id, e);
                }
                stUpdate.setObject(1, value);
                stUpdate.setObject(2, id);
                stUpdate.executeUpdate();
                count++;
            }
        }
        return count;
    }
}
