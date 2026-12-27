-- Async friend duels: five questions, two players, played at different times. The server picks the
-- questions, scores each turn and decides the outcome.

CREATE TABLE duels (
    id                 bigserial PRIMARY KEY,
    invite             text UNIQUE CHECK (invite ~ '^[0-9a-z]{8}$'),   -- only for an open challenge; not the id
    challenger_id      bigint      NOT NULL REFERENCES users (id),
    opponent_id        bigint      REFERENCES users (id),               -- null while an open challenge is unclaimed
    open               boolean     NOT NULL DEFAULT false,
    category           text        NOT NULL,                            -- 'mixed' or a category id
    level              text        NOT NULL CHECK (level IN ('mixed', 'easy', 'medium', 'hard')),
    questions          jsonb       NOT NULL,                            -- five ids, in play order
    created_at         timestamptz NOT NULL,
    updated_at         timestamptz NOT NULL,
    expires_at         timestamptz NOT NULL,
    challenger_played  timestamptz,
    challenger_score   integer,
    challenger_answers jsonb,                                           -- [{pick, ms, mark, points}]
    opponent_played    timestamptz,
    opponent_score     integer,
    opponent_answers   jsonb,
    finished_at        timestamptz,                                     -- set when both have played
    voided_at          timestamptz,
    void_note          text        NOT NULL DEFAULT '',
    voided_by          bigint      REFERENCES users (id),
    CHECK (opponent_id IS NULL OR opponent_id <> challenger_id)
);
CREATE INDEX duels_challenger_idx ON duels (challenger_id, updated_at DESC);
CREATE INDEX duels_opponent_idx ON duels (opponent_id, updated_at DESC);

-- What a duel paid each player when they claimed. A row means "claimed". Voiding takes the coins back.
CREATE TABLE duel_claims (
    duel_id    bigint      NOT NULL REFERENCES duels (id) ON DELETE CASCADE,
    user_id    bigint      NOT NULL REFERENCES users (id),
    coins      integer     NOT NULL CHECK (coins >= 0),
    claimed_at timestamptz NOT NULL,
    taken_back integer     NOT NULL DEFAULT 0,
    PRIMARY KEY (duel_id, user_id)
);

CREATE TABLE duel_events (
    id         bigserial PRIMARY KEY,
    duel_id    bigint      NOT NULL REFERENCES duels (id) ON DELETE CASCADE,
    action     text        NOT NULL CHECK (action IN ('created', 'joined', 'played', 'claimed', 'voided')),
    actor_id   bigint      REFERENCES users (id),
    note       text        NOT NULL DEFAULT '',
    data       jsonb       NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL
);
CREATE INDEX duel_events_duel_idx ON duel_events (duel_id, id);
