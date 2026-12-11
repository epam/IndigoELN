-- structure pictures are rendered on demand (frontend, or eln for diffs and reports), not stored
ALTER TABLE Compound DROP COLUMN picture;
ALTER TABLE Experiment DROP COLUMN picture;
