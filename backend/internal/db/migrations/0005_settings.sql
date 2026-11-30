-- Editors now pick each day of the Daily Challenge by hand, and admins set how many questions a day has.

CREATE TABLE settings (
    key        text        PRIMARY KEY,
    value      jsonb       NOT NULL,
    updated_by bigint      REFERENCES users (id),
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- The earlier scheduler pre-built a draft for each coming day. Nothing is pre-made any more, so drop the
-- drafts nobody approved or played. Approved days, and every day that has attempts, stay.
DELETE FROM daily_sets d
WHERE d.status = 'draft'
  AND d.day >= (now() AT TIME ZONE 'Africa/Addis_Ababa')::date
  AND NOT EXISTS (SELECT 1 FROM daily_attempts a WHERE a.day = d.day);
