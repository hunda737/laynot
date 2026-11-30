-- Game engine: per-player category play, the wallet, calibration stats and editor-scheduled daily sets.

-- --- Question metadata ---------------------------------------------------------------------
ALTER TABLE questions
    ADD COLUMN tags            text[]      NOT NULL DEFAULT '{}',   -- the first tag is the subtopic
    ADD COLUMN group_id        text,                                -- near-duplicates share one id
    ADD COLUMN expires_at      timestamptz,                         -- seasonal / event questions
    ADD COLUMN measured_level  text CHECK (measured_level IN ('easy', 'medium', 'hard')),
    ADD COLUMN level_locked    boolean     NOT NULL DEFAULT false,  -- the editor's level beats calibration
    ADD COLUMN last_daily_day  date;                                -- the latest daily set it appeared in

CREATE INDEX questions_group_idx ON questions (group_id) WHERE group_id IS NOT NULL;

-- Kept apart from questions so counting an answer never bumps a question's edit version.
CREATE TABLE question_stats (
    question_id    text PRIMARY KEY REFERENCES questions (id) ON DELETE CASCADE,
    shown          integer     NOT NULL DEFAULT 0,
    answered       integer     NOT NULL DEFAULT 0,
    correct        integer     NOT NULL DEFAULT 0,
    first_answered integer     NOT NULL DEFAULT 0,   -- first attempt per player: the honest difficulty signal
    first_correct  integer     NOT NULL DEFAULT 0,
    total_ms       bigint      NOT NULL DEFAULT 0,
    skips          integer     NOT NULL DEFAULT 0,
    updated_at     timestamptz NOT NULL DEFAULT now()
);

-- --- Daily sets: scheduled ahead, reviewed by editors --------------------------------------
ALTER TABLE daily_sets
    ADD COLUMN status      text        NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved')),
    ADD COLUMN built_at    timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN approved_by bigint REFERENCES users (id),
    ADD COLUMN approved_at timestamptz,
    ADD COLUMN warnings    jsonb       NOT NULL DEFAULT '[]';
-- Days served before this migration were already played, so they count as approved.
UPDATE daily_sets SET status = 'approved', approved_at = created_at;

ALTER TABLE daily_attempts ADD COLUMN total_ms integer NOT NULL DEFAULT 0;   -- tie-break on the board
DROP INDEX daily_attempts_day_idx;
CREATE INDEX daily_attempts_board_idx ON daily_attempts (day, score DESC, total_ms)
    WHERE finished_at IS NOT NULL AND NOT flagged;

ALTER TABLE daily_answers DROP CONSTRAINT IF EXISTS daily_answers_idx_check;
ALTER TABLE daily_answers ADD CONSTRAINT daily_answers_idx_check CHECK (idx BETWEEN 0 AND 19);
ALTER TABLE daily_answers
    ADD COLUMN level     text,      -- the level the question was served at; it sets the points
    ADD COLUMN client_ms integer,   -- what the phone reported
    ADD COLUMN server_ms integer;   -- what the server measured; elapsed_ms is the time that was scored

-- --- What each player has seen ---------------------------------------------------------------
CREATE TABLE player_seen (
    user_id       bigint      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    seen_key      text        NOT NULL,                    -- coalesce(group_id, question id)
    question_id   text        NOT NULL REFERENCES questions (id) ON DELETE CASCADE,
    first_seen_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at  timestamptz NOT NULL DEFAULT now(),
    times         integer     NOT NULL DEFAULT 1,
    last_correct  boolean     NOT NULL,
    source        text        NOT NULL CHECK (source IN ('daily', 'topic')),
    PRIMARY KEY (user_id, seen_key)
);
CREATE INDEX player_seen_recent_idx ON player_seen (user_id, last_seen_at);

-- --- Topic Play ------------------------------------------------------------------------------
CREATE TABLE player_category (
    user_id     bigint   NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    category_id text     NOT NULL REFERENCES categories (id),
    level       text     NOT NULL DEFAULT 'easy' CHECK (level IN ('easy', 'medium', 'hard')),
    recent_bits integer  NOT NULL DEFAULT 0,     -- last results at the player's own level, newest in bit 0
    recent_n    smallint NOT NULL DEFAULT 0,
    xp          integer  NOT NULL DEFAULT 0,
    answered    integer  NOT NULL DEFAULT 0,
    correct     integer  NOT NULL DEFAULT 0,
    streak      integer  NOT NULL DEFAULT 0,
    best_streak integer  NOT NULL DEFAULT 0,
    day         date,
    day_count   integer  NOT NULL DEFAULT 0,     -- answers in this category on `day`
    PRIMARY KEY (user_id, category_id)
);

CREATE TABLE topic_rounds (
    id          bigserial PRIMARY KEY,
    user_id     bigint      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    category_id text        NOT NULL REFERENCES categories (id),
    mode        text        NOT NULL CHECK (mode IN ('auto', 'easy', 'medium', 'hard')),
    items       jsonb       NOT NULL,            -- [{"questionId": "...", "level": "easy"}]
    cursor      integer     NOT NULL DEFAULT 0,
    correct     integer     NOT NULL DEFAULT 0,
    xp          integer     NOT NULL DEFAULT 0,
    coins       integer     NOT NULL DEFAULT 0,
    status      text        NOT NULL DEFAULT 'open'
                CHECK (status IN ('open', 'finished', 'abandoned', 'out_of_lives')),
    doubled     boolean     NOT NULL DEFAULT false,
    created_at  timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz
);
CREATE INDEX topic_rounds_open_idx ON topic_rounds (user_id, status, created_at DESC);

CREATE TABLE topic_answers (
    round_id    bigint      NOT NULL REFERENCES topic_rounds (id) ON DELETE CASCADE,
    idx         smallint    NOT NULL CHECK (idx BETWEEN 0 AND 29),
    question_id text        NOT NULL REFERENCES questions (id),
    answered_at timestamptz NOT NULL DEFAULT now(),
    pick        smallint CHECK (pick BETWEEN 0 AND 3),
    mark        text        NOT NULL CHECK (mark IN ('correct', 'wrong', 'timeout', 'skipped')),
    xp          integer     NOT NULL DEFAULT 0,
    coins       integer     NOT NULL DEFAULT 0,
    request_id  text,
    PRIMARY KEY (round_id, idx)
);
CREATE UNIQUE INDEX topic_answers_request_idx ON topic_answers (round_id, request_id) WHERE request_id IS NOT NULL;
CREATE INDEX topic_answers_time_idx ON topic_answers (answered_at);

-- --- Wallet ----------------------------------------------------------------------------------
CREATE TABLE wallets (
    user_id        bigint      PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    lives          integer     NOT NULL DEFAULT 5 CHECK (lives >= 0),
    lives_anchor   timestamptz NOT NULL DEFAULT now(),   -- when the next life started refilling
    coins          integer     NOT NULL DEFAULT 50 CHECK (coins >= 0),
    xp_total       integer     NOT NULL DEFAULT 0,
    ads_day        date,
    ads_used       integer     NOT NULL DEFAULT 0,
    sponsored_day  date,
    run_category   text,                                  -- the category of the current streak of play
    run_length     integer     NOT NULL DEFAULT 0,
    bonus_pending  integer     NOT NULL DEFAULT 0,        -- "try another category" coins waiting to be paid
    created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE wallet_ledger (
    id         bigserial PRIMARY KEY,
    user_id    bigint      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    kind       text        NOT NULL,
    d_coins    integer     NOT NULL DEFAULT 0,
    d_lives    integer     NOT NULL DEFAULT 0,
    ref        text        NOT NULL DEFAULT '',
    request_id text,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX wallet_ledger_request_idx ON wallet_ledger (user_id, request_id) WHERE request_id IS NOT NULL;
CREATE INDEX wallet_ledger_user_idx ON wallet_ledger (user_id, created_at DESC);

-- Daily sets served before this migration: remember when each question last appeared.
UPDATE questions SET last_daily_day = used.day
FROM (SELECT item->>'questionId' AS id, max(day) AS day
      FROM daily_sets, jsonb_array_elements(items) AS item GROUP BY 1) used
WHERE questions.id = used.id;
