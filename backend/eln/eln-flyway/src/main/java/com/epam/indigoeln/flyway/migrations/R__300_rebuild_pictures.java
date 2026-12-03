package com.epam.indigoeln.flyway.migrations;

import com.epam.indigoeln.eln.indigowrapper.IndigoAPI;
import com.epam.indigoeln.eln.indigowrapper.IndigoRendererAPI;
import io.quarkus.arc.Arc;
import lombok.extern.slf4j.Slf4j;
import org.flywaydb.core.api.migration.BaseJavaMigration;
import org.flywaydb.core.api.migration.Context;

import java.sql.Connection;

import static com.epam.indigoeln.flyway.util.JdbcUtil.updateEach;

/**
 * Re-renders stored compound and experiment pictures. Sizes match {@code CompoundService} and
 * {@code ExperimentModelHelperService}. Repeatable, so it always runs against the current schema.
 */
@Slf4j
public class R__300_rebuild_pictures extends BaseJavaMigration {

    /**
     * Bump to rebuild all pictures, e.g. after changing Indigo render options or upgrading Indigo.
     * 1: implicit hydrogens visible, extended stereo labels.
     */
    private static final int VERSION = 1;

    @Override
    public Integer getChecksum() {
        return VERSION;
    }

    @Override
    public void migrate(Context context) throws Exception {
        // Flyway instantiates migrations itself, so beans are looked up rather than injected
        IndigoAPI indigo = Arc.container().instance(IndigoAPI.class).get();
        IndigoRendererAPI renderer = Arc.container().instance(IndigoRendererAPI.class).get();
        Connection conn = context.getConnection();

        int compounds = updateEach(conn,
                "SELECT id, mol_file FROM Compound",
                "UPDATE Compound SET picture = ? WHERE id = ?",
                molFile -> {
                    renderer.setRenderOptions("svg", 300, 200);
                    return renderer.renderToBuffer(indigo.loadMolecule(molFile));
                });
        log.info("{} compound pictures rebuilt", compounds);

        int experiments = updateEach(conn,
                "SELECT id, model->'reactions'->0->>'rxnfile' FROM Experiment WHERE model->'reactions'->0->>'rxnfile' IS NOT NULL",
                "UPDATE Experiment SET picture = ? WHERE id = ?",
                rxnFile -> {
                    renderer.setRenderOptions("svg", 500, 200);
                    return renderer.renderToBuffer(indigo.loadReaction(rxnFile));
                });
        log.info("{} experiment pictures rebuilt", experiments);
    }
}
