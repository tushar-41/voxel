-- Egress takes several seconds to start. Until this is set, nothing is being captured.
ALTER TABLE recordings ADD COLUMN capturing_since timestamptz;
ALTER TABLE broadcasts ADD COLUMN capturing_since timestamptz;
