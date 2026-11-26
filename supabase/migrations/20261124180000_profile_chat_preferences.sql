-- Assistant preferences belong to the person, not the browser.
--   chat_voice         how the assistant words its answers (was a per-browser switch in the chat window)
--   chat_instructions  free text the person writes about who they are and what they focus on;
--                      added to every assistant turn for that person only.
ALTER TABLE tenancy.profiles
    ADD COLUMN IF NOT EXISTS chat_voice TEXT NOT NULL DEFAULT 'business',
    ADD COLUMN IF NOT EXISTS chat_instructions TEXT;

ALTER TABLE tenancy.profiles
    DROP CONSTRAINT IF EXISTS profiles_chat_voice_check,
    ADD CONSTRAINT profiles_chat_voice_check CHECK (chat_voice IN ('business', 'steward', 'technical'));

ALTER TABLE tenancy.profiles
    DROP CONSTRAINT IF EXISTS profiles_chat_instructions_check,
    ADD CONSTRAINT profiles_chat_instructions_check CHECK (chat_instructions IS NULL OR char_length(chat_instructions) <= 2000);

COMMENT ON COLUMN tenancy.profiles.chat_voice IS 'Assistant voice: business, steward or technical.';
COMMENT ON COLUMN tenancy.profiles.chat_instructions IS 'The person''s own notes to the assistant: who they are, what they focus on, how they like answers. At most 2000 characters.';
