-- The day's 10 questions and their answer order, frozen the first time the day is requested,
-- so later edits to the pool can't change a day that has already been played.
CREATE TABLE daily_sets (
    day        date PRIMARY KEY,
    items      jsonb       NOT NULL,              -- [{"questionId": "...", "order": [0..3]}]
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE daily_attempts (
    id          bigserial PRIMARY KEY,
    user_id     bigint      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    day         date        NOT NULL,
    started_at  timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz,
    score       integer     NOT NULL DEFAULT 0,
    correct     integer     NOT NULL DEFAULT 0,
    flagged     boolean     NOT NULL DEFAULT false,
    flag_reason text        NOT NULL DEFAULT '',
    UNIQUE (user_id, day)
);
CREATE INDEX daily_attempts_day_idx ON daily_attempts (day, score DESC);

CREATE TABLE daily_answers (
    attempt_id  bigint      NOT NULL REFERENCES daily_attempts (id) ON DELETE CASCADE,
    idx         smallint    NOT NULL CHECK (idx BETWEEN 0 AND 9),
    question_id text        NOT NULL REFERENCES questions (id),
    served_at   timestamptz NOT NULL DEFAULT now(),
    answered_at timestamptz,
    pick        smallint CHECK (pick BETWEEN 0 AND 3),   -- display index the player chose; null = no pick
    mark        text CHECK (mark IN ('correct', 'wrong', 'timeout')),
    points      integer     NOT NULL DEFAULT 0,
    elapsed_ms  integer,
    PRIMARY KEY (attempt_id, idx)
);
