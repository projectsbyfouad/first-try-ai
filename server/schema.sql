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

CREATE INDEX IF NOT EXISTS images_created_at_idx ON images (created_at DESC);

CREATE TABLE IF NOT EXISTS chat_threads (
  id uuid PRIMARY KEY,
  title text NOT NULL,
  archived boolean NOT NULL DEFAULT false,
  orientation text,
  survey_length integer NOT NULL DEFAULT 5,
  idea text,
  revision text,
  messages jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS idea text;
ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS revision text;
ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS messages jsonb NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS expert_batches (
  id uuid PRIMARY KEY,
  prompt text NOT NULL,
  last_generated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS collections (
  id uuid PRIMARY KEY,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS collection_prompts (
  id uuid PRIMARY KEY,
  collection_id uuid NOT NULL REFERENCES collections (id) ON DELETE CASCADE,
  body text NOT NULL,
  position integer NOT NULL
);

CREATE TABLE IF NOT EXISTS collection_images (
  collection_id uuid NOT NULL REFERENCES collections (id) ON DELETE CASCADE,
  image_id uuid NOT NULL REFERENCES images (id) ON DELETE CASCADE,
  PRIMARY KEY (collection_id, image_id)
);
