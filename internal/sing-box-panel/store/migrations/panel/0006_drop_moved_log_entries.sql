-- The panel keeps no log of its own any more. Log entries that an earlier
-- upgrade set aside to move to the log database, and that were never moved,
-- go with it.
DROP TABLE IF EXISTS log_entries_to_move;
