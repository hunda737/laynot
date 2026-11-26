-- sort_order must match the app's CATEGORIES list: duel share codes store a category as its index.
CREATE TABLE categories (
    id         text PRIMARY KEY,
    sort_order integer NOT NULL UNIQUE,
    icon       text    NOT NULL DEFAULT '',
    name       jsonb   NOT NULL                    -- {"en": ..., "am": ...}
);

CREATE TABLE questions (
    id             text PRIMARY KEY,               -- "bks-001", "gen-26", ...
    category_id    text        NOT NULL REFERENCES categories (id),
    difficulty     text        NOT NULL CHECK (difficulty IN ('easy', 'medium', 'hard')),
    text           jsonb       NOT NULL,           -- {"en", "am"}
    choices        jsonb       NOT NULL,           -- four {"en", "am"}; the first is always correct
    fact           jsonb       NOT NULL,
    daily_eligible boolean     NOT NULL DEFAULT false,
    status         text        NOT NULL DEFAULT 'draft'
                               CHECK (status IN ('draft', 'in_review', 'published', 'retired')),
    ord            integer     NOT NULL,           -- bank order; the daily pick depends on it
    version        integer     NOT NULL DEFAULT 1,
    created_by     bigint REFERENCES users (id),
    updated_by     bigint REFERENCES users (id),
    reviewed_by    bigint REFERENCES users (id),
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    published_at   timestamptz,
    CHECK (jsonb_array_length(choices) = 4)
);
CREATE INDEX questions_pool_idx ON questions (status, category_id, difficulty);
CREATE UNIQUE INDEX questions_ord_idx ON questions (ord);

CREATE TABLE question_revisions (
    id          bigserial PRIMARY KEY,
    question_id text        NOT NULL REFERENCES questions (id) ON DELETE CASCADE,
    version     integer     NOT NULL,
    action      text        NOT NULL,             -- created, edited, submitted, approved, rejected, retired
    snapshot    jsonb       NOT NULL,
    actor_id    bigint REFERENCES users (id),
    note        text        NOT NULL DEFAULT '',
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX question_revisions_q_idx ON question_revisions (question_id, id);

CREATE TABLE question_reports (
    id          bigserial PRIMARY KEY,
    question_id text        NOT NULL REFERENCES questions (id) ON DELETE CASCADE,
    user_id     bigint      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    reason      text        NOT NULL CHECK (reason IN ('wrong_answer', 'typo', 'unclear', 'offensive', 'other')),
    note        text        NOT NULL DEFAULT '',
    status      text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
    created_at  timestamptz NOT NULL DEFAULT now(),
    resolved_by bigint REFERENCES users (id),
    resolved_at timestamptz
);
CREATE UNIQUE INDEX question_reports_one_open ON question_reports (question_id, user_id) WHERE status = 'open';
CREATE INDEX question_reports_status_idx ON question_reports (status, created_at);
