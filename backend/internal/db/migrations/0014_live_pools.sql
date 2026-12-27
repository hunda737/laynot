-- Question pools for Live Rooms. A question in any pool is reserved for rooms: Topic Play, practice, duels and
-- the Daily Challenge leave it alone. At most one pool is active, and a room with no topic of its own uses it.
CREATE TABLE live_pools (
    id         bigserial PRIMARY KEY,
    name       text        NOT NULL,
    active     boolean     NOT NULL DEFAULT false,
    created_by bigint      NOT NULL REFERENCES users (id),
    created_at timestamptz NOT NULL,
    updated_by bigint      NOT NULL REFERENCES users (id),
    updated_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX live_pools_name_idx ON live_pools (lower(name));
CREATE UNIQUE INDEX live_pools_one_active ON live_pools (active) WHERE active;

CREATE TABLE live_pool_questions (
    pool_id     bigint      NOT NULL REFERENCES live_pools (id) ON DELETE CASCADE,
    question_id text        NOT NULL REFERENCES questions (id) ON DELETE CASCADE,
    added_by    bigint      NOT NULL REFERENCES users (id),
    added_at    timestamptz NOT NULL,
    PRIMARY KEY (pool_id, question_id)
);
CREATE INDEX live_pool_questions_q_idx ON live_pool_questions (question_id);
