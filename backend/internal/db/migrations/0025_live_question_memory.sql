-- Live rooms remember what they have played, so a question doesn't come back until the rest of its pool was used.

-- One draw is one game getting its questions, written when the room opens. Draw numbers only grow, so they, and not
-- the clock, say which question was used longest ago.
CREATE TABLE live_question_draws (
    draw        bigint      NOT NULL,
    question_id text        NOT NULL REFERENCES questions (id) ON DELETE CASCADE,
    drawn_at    timestamptz NOT NULL,
    PRIMARY KEY (draw, question_id)
);
CREATE INDEX live_question_draws_q_idx ON live_question_draws (question_id, draw);
CREATE SEQUENCE live_draw_seq;

-- Games played before this count too. Only the questions they asked are known.
INSERT INTO live_question_draws (draw, question_id, drawn_at)
SELECT DISTINCT ON (g.draw, a.question_id) g.draw, a.question_id, g.created_at
FROM (SELECT game_id, created_at, row_number() OVER (ORDER BY created_at, game_id) AS draw FROM room_games) g
JOIN room_game_questions a ON a.game_id = g.game_id
JOIN questions q ON q.id = a.question_id;
SELECT setval('live_draw_seq', (SELECT coalesce(max(draw), 0) + 1 FROM live_question_draws), false);

ALTER TABLE live_pools
    -- A question last drawn after round_draw has been played in the pool's current round.
    ADD COLUMN round_draw bigint NOT NULL DEFAULT 0,
    -- When an admin last reset the pool: what was drawn up to here counts as unplayed.
    ADD COLUMN reset_draw bigint NOT NULL DEFAULT 0;

-- A game can combine pools. pool_id is the first one, and pool_name all the names in one text, for older portals.
ALTER TABLE room_games
    ADD COLUMN pool_ids   bigint[] NOT NULL DEFAULT '{}',
    ADD COLUMN pool_names text[]   NOT NULL DEFAULT '{}';
UPDATE room_games SET pool_ids = ARRAY[pool_id], pool_names = ARRAY[pool_name] WHERE pool_id IS NOT NULL;
