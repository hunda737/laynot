-- Friends and private leagues.

-- A friendship is stored in both directions, so "my friends" is one indexed read and removing it is
-- two deletes in one transaction.
CREATE TABLE friendships (
    user_id    bigint      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    friend_id  bigint      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, friend_id),
    CHECK (user_id <> friend_id)
);

CREATE TABLE leagues (
    id          bigserial PRIMARY KEY,
    name        text        NOT NULL CHECK (char_length(name) BETWEEN 2 AND 24),
    invite      text        NOT NULL UNIQUE CHECK (invite ~ '^[0-9a-z]{8}$'),   -- what players share; not the id, so ids can't be guessed into
    owner_id    bigint      NOT NULL REFERENCES users (id),
    created_at  timestamptz NOT NULL DEFAULT now(),
    closed_at   timestamptz,
    closed_note text        NOT NULL DEFAULT ''
);
CREATE INDEX leagues_owner_idx ON leagues (owner_id);

CREATE TABLE league_members (
    league_id bigint      NOT NULL REFERENCES leagues (id) ON DELETE CASCADE,
    user_id   bigint      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    joined_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (league_id, user_id)
);
CREATE INDEX league_members_user_idx ON league_members (user_id);

CREATE TABLE league_events (
    id        bigserial PRIMARY KEY,
    league_id bigint      NOT NULL REFERENCES leagues (id) ON DELETE CASCADE,
    action    text        NOT NULL CHECK (action IN ('created', 'joined', 'left', 'removed', 'owner_changed', 'closed')),
    actor_id  bigint      REFERENCES users (id),   -- who did it; null when the system did
    user_id   bigint      REFERENCES users (id),   -- who it was done to, when that is someone else
    note      text        NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX league_events_league_idx ON league_events (league_id, id);
