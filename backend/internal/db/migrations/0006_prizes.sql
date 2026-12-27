-- Weekly prizes: the sponsors who fund them, who won each finished week, and the manual payout trail.
-- Nothing here changes an existing table.

CREATE TABLE sponsors (
    id         bigserial   PRIMARY KEY,
    name       text        NOT NULL,
    tagline    jsonb       NOT NULL DEFAULT '{"en": "", "am": ""}', -- {"en": ..., "am": ...}
    color      text        NOT NULL DEFAULT '#4F46E5',
    logo_url   text        NOT NULL DEFAULT '',
    link_url   text        NOT NULL DEFAULT '',
    phones     jsonb       NOT NULL DEFAULT '[]', -- E.164 strings
    active     boolean     NOT NULL DEFAULT true, -- sponsors are never deleted: settled weeks point at them
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by bigint      REFERENCES users (id)
);

-- One row per week that has been given a sponsor/amounts by hand or has settled. A week with no row has
-- neither: it is shown with the rotation's sponsor and the default amounts until it settles.
CREATE TABLE prize_weeks (
    week_start  date        PRIMARY KEY, -- the Monday
    sponsor_id  bigint      REFERENCES sponsors (id), -- NULL until set by hand or by rotation at settle time
    amounts     jsonb       NOT NULL,                  -- [first, second, third] in Birr
    assigned_by bigint      REFERENCES users (id),
    assigned_at timestamptz,
    settled_at  timestamptz,                           -- NULL until the winners are locked in
    settled_by  bigint      REFERENCES users (id),     -- NULL when the system settled it
    skipped     jsonb       NOT NULL DEFAULT '[]'      -- players ranked above the last winner who weren't eligible, and why
);

CREATE TABLE weekly_prizes (
    id            bigserial   PRIMARY KEY,
    week_start    date        NOT NULL REFERENCES prize_weeks (week_start),
    place         smallint    NOT NULL CHECK (place BETWEEN 1 AND 3),
    user_id       bigint      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name_snapshot text        NOT NULL,
    amount        integer     NOT NULL CHECK (amount > 0),
    sponsor_id    bigint      REFERENCES sponsors (id),
    rank          integer     NOT NULL,
    score         integer     NOT NULL,
    correct       integer     NOT NULL,
    total_ms      integer     NOT NULL,
    days_played   integer     NOT NULL,
    status        text        NOT NULL DEFAULT 'awarded' CHECK (status IN ('awarded', 'claimed', 'paid')),
    claim_phone   text,
    claimed_at    timestamptz,
    paid_by       bigint      REFERENCES users (id),
    paid_at       timestamptz,
    paid_note     text        NOT NULL DEFAULT '',
    created_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (week_start, place),
    CHECK (status = 'awarded' OR claim_phone IS NOT NULL),
    CHECK (status <> 'paid' OR (paid_by IS NOT NULL AND paid_at IS NOT NULL))
);
CREATE INDEX weekly_prizes_user_idx ON weekly_prizes (user_id, week_start DESC);

-- Every state change, with who did it (NULL: the system) and when.
CREATE TABLE prize_events (
    id         bigserial   PRIMARY KEY,
    week_start date        NOT NULL,
    prize_id   bigint      REFERENCES weekly_prizes (id) ON DELETE SET NULL,
    action     text        NOT NULL CHECK (action IN ('assigned', 'settled', 'resettled', 'claimed', 'claim_updated', 'paid')),
    actor_id   bigint      REFERENCES users (id),
    note       text        NOT NULL DEFAULT '',
    data       jsonb       NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX prize_events_week_idx ON prize_events (week_start, id);
