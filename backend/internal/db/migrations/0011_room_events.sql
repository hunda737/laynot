-- Live rooms live in memory. The one thing worth keeping is what staff did to them: closing a room or
-- removing a player, with the written reason.
CREATE TABLE room_events (
    id         bigserial PRIMARY KEY,
    game_id    text        NOT NULL,                    -- the room's game id, e.g. "4821-lk3j9x"
    action     text        NOT NULL CHECK (action IN ('closed', 'kicked')),
    actor_id   bigint      NOT NULL REFERENCES users (id),
    user_id    bigint      REFERENCES users (id),       -- the player removed, for 'kicked'
    note       text        NOT NULL,
    created_at timestamptz NOT NULL
);
CREATE INDEX room_events_game_idx ON room_events (game_id, id);
