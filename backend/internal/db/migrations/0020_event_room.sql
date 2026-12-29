-- Staff can also mark a room as the event room, and end the event. The game is '' when an event with no room open
-- is ended, and neither action asks for a note.
ALTER TABLE room_events DROP CONSTRAINT room_events_action_check;
ALTER TABLE room_events ADD CONSTRAINT room_events_action_check CHECK (action IN ('closed', 'kicked', 'event_marked', 'event_ended'));
