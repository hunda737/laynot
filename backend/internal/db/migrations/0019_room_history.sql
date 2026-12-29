-- Open Live Rooms live in memory. A game that was started is written here once, when it ends, so staff can look
-- at it afterwards. Names and question texts are copied as they were in the game.
CREATE TABLE room_games (
    game_id        text        PRIMARY KEY,             -- the room's game id, e.g. "4821-lk3j9x"
    code           text        NOT NULL,
    host_id        bigint      NOT NULL REFERENCES users (id),
    host_name      text,                                -- NULL when the host had not set a name
    category       text        NOT NULL DEFAULT '',     -- the topic the host chose, if any
    pool_id        bigint,                              -- no foreign key: a pool can be deleted
    pool_name      text        NOT NULL DEFAULT '',
    max_players    int         NOT NULL,
    question_count int         NOT NULL,
    created_at     timestamptz NOT NULL,
    started_at     timestamptz NOT NULL,
    ended_at       timestamptz NOT NULL,
    ended          text        NOT NULL CHECK (ended IN ('finished', 'closed', 'abandoned', 'shutdown')),
    player_count   int         NOT NULL                 -- everyone who was in the game when it started
);
CREATE INDEX room_games_started_idx ON room_games (started_at DESC, game_id DESC);

CREATE TABLE room_game_players (
    game_id    text    NOT NULL REFERENCES room_games (game_id) ON DELETE CASCADE,
    user_id    bigint  NOT NULL REFERENCES users (id),
    name       text,
    host       boolean NOT NULL,
    left_early boolean NOT NULL,
    rank       int,                                     -- NULL for a player who left
    score      int     NOT NULL,
    correct    int     NOT NULL,
    coins      int     NOT NULL,
    join_order int     NOT NULL,
    PRIMARY KEY (game_id, user_id)
);

-- One row for each question that was asked.
CREATE TABLE room_game_questions (
    game_id         text  NOT NULL REFERENCES room_games (game_id) ON DELETE CASCADE,
    idx             int   NOT NULL,
    question_id     text  NOT NULL,                     -- no foreign key: the record outlives the question
    text            jsonb NOT NULL,
    right_count     int   NOT NULL,
    wrong_count     int   NOT NULL,
    no_answer_count int   NOT NULL,
    PRIMARY KEY (game_id, idx)
);
