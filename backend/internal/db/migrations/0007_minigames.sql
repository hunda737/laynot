-- The five daily mini-games earn and spend through the server wallet. Coins and lives move through
-- wallet_ledger; these tables keep each day's result per game and each practice session.
-- Nothing here changes an existing table.

CREATE TABLE game_results (
    id         bigserial   PRIMARY KEY,
    user_id    bigint      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    game       text        NOT NULL CHECK (game IN ('blitz', 'groups', 'player', 'wordle-en', 'wordle-am')),
    day        date        NOT NULL,                -- the server's day (DAILY_TZ) the result arrived on
    points     integer     NOT NULL CHECK (points >= 0), -- raw points; the daily cap is applied when they are added up
    solved     boolean     NOT NULL,
    coins      integer     NOT NULL CHECK (coins >= 0),   -- paid for this result
    request_id text        NOT NULL,                -- the client's request id, kept for tracing
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, game, day)                     -- only the first result of a game each day counts
);
CREATE INDEX game_results_day_idx ON game_results (user_id, day, id);

-- A practice game stakes a life when it starts; a win gives it back and pays coins.
CREATE TABLE game_practice (
    id          bigserial   PRIMARY KEY,
    user_id     bigint      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    game        text        NOT NULL CHECK (game IN ('blitz', 'groups', 'player', 'wordle-en', 'wordle-am')),
    day         date        NOT NULL,               -- the server's day it started on; the daily paid-win cap counts by it
    request_id  text        NOT NULL,               -- game-prefixed, so a retried start returns the same session
    status      text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'won', 'lost')),
    coins       integer     NOT NULL DEFAULT 0 CHECK (coins >= 0),
    capped      boolean     NOT NULL DEFAULT false, -- a win that hit the daily cap: life back, no coins
    started_at  timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz,
    UNIQUE (user_id, request_id)
);
CREATE INDEX game_practice_day_idx ON game_practice (user_id, day, status);
