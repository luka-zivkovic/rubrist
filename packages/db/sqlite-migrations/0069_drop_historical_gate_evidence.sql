-- Historical product-gate evidence had no writer, and its read routes are gone.
-- The rows have no reader left, so the tables, their indexes and their binding
-- triggers go with them. Eval runs, cases and golden entries are untouched.
DROP TABLE gate_check_items;
DROP TABLE gate_checks;
