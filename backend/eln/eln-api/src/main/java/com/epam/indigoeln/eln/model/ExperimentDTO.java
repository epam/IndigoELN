package com.epam.indigoeln.eln.model;

import jakarta.validation.constraints.NotNull;
import lombok.Getter;
import lombok.Setter;
import org.jspecify.annotations.Nullable;

import java.util.List;

@Getter
@Setter
public class ExperimentDTO extends BaseExperimentDTO {

    @NotNull
    List<ACLEntryDTO> acl;

    @NotNull
    Integer aclCount;

    /** First reaction's scheme, for the thumbnail the frontend renders. */
    @Nullable
    String rxnfile;
}
