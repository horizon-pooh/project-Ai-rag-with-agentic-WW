-- 0015: store.ss_group_txt = the store's group / format (DESIGN §4 "0015"), e.g. "Mall" / "Express".
-- NULL = not set. Nothing in the app reads it yet.

ALTER TABLE store ADD COLUMN ss_group_txt text
    CHECK (ss_group_txt <> '' AND ss_group_txt = btrim(ss_group_txt));
