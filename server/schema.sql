-- Image metadata points to durable files in the mounted volume; source/source_id
-- associate generated assets with their originating chat without tying gallery
-- retention to chat-row lifetime.
CREATE TABLE IF NOT EXISTS images (
  id uuid PRIMARY KEY,
  relative_path text NOT NULL,
  mime_type text NOT NULL,
  vendor text,
  model text,
  prompt text,
  source text,
  source_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Gallery requests sort newest-first. The id tiebreaker keeps keyset pages
-- stable when two images share a timestamp and when earlier rows are deleted.
CREATE INDEX IF NOT EXISTS images_created_at_idx ON images (created_at DESC);
CREATE INDEX IF NOT EXISTS images_created_at_id_idx ON images (created_at DESC, id DESC);

-- A thread stores its complete resumable workflow as JSON plus the fields used
-- for list display and autosave. Images reference the thread through source_id.
CREATE TABLE IF NOT EXISTS chat_threads (
  id uuid PRIMARY KEY,
  title text NOT NULL,
  archived boolean NOT NULL DEFAULT false,
  orientation text,
  survey_length integer NOT NULL DEFAULT 3,
  idea text,
  revision text,
  messages jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Idempotent additions allow existing deployments to gain chat workflow fields
-- without dropping conversation data or requiring a separate migration runner.
ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS idea text;
ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS revision text;
ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS messages jsonb NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS expert_batches (
  id uuid PRIMARY KEY,
  prompt text NOT NULL,
  last_generated_at timestamptz NOT NULL DEFAULT now()
);

-- Idea collections organize prompt suggestions and gallery image references.
CREATE TABLE IF NOT EXISTS collections (
  id uuid PRIMARY KEY,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- The cascading foreign key keeps prompt rows from outliving their collection.
CREATE TABLE IF NOT EXISTS collection_prompts (
  id uuid PRIMARY KEY,
  collection_id uuid NOT NULL REFERENCES collections (id) ON DELETE CASCADE,
  body text NOT NULL,
  position integer NOT NULL
);

-- The composite key prevents duplicate image membership; both cascading
-- references clean up collection links if either parent record is removed.
CREATE TABLE IF NOT EXISTS collection_images (
  collection_id uuid NOT NULL REFERENCES collections (id) ON DELETE CASCADE,
  image_id uuid NOT NULL REFERENCES images (id) ON DELETE CASCADE,
  PRIMARY KEY (collection_id, image_id)
);
