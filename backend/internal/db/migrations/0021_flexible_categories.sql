-- Categories staff can add, rename, reorder, hide and recolour in the portal.
--
-- hidden: no new game uses the category. What was already started or played stays. shown_at is when players could
-- first see it; NULL means they never could, so the app is not told about it.
ALTER TABLE categories
    ADD COLUMN color      text        NOT NULL DEFAULT 'slate',
    ADD COLUMN hidden     boolean     NOT NULL DEFAULT false,
    ADD COLUMN shown_at   timestamptz,
    ADD COLUMN updated_by bigint REFERENCES users (id),
    ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();

UPDATE categories SET shown_at = now();

-- The colours the app has always drawn these in.
UPDATE categories c SET color = v.color
FROM (VALUES
    ('ethiopia', 'amber'), ('geography', 'blue'), ('football', 'green'), ('science', 'cyan'), ('movies', 'purple'),
    ('entertainment', 'pink'), ('general', 'slate'), ('books', 'teal'), ('flags', 'red'), ('capitals', 'lime')
) AS v (id, color)
WHERE c.id = v.id;

-- Checked at the end of a statement rather than row by row, so one UPDATE can put them all in a new order.
ALTER TABLE categories DROP CONSTRAINT categories_sort_order_key;
ALTER TABLE categories ADD CONSTRAINT categories_sort_order_key UNIQUE (sort_order) DEFERRABLE INITIALLY IMMEDIATE;
