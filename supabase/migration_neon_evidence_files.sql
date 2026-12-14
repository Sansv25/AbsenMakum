-- Migration: Simpan file bukti foto absen di Neon PostgreSQL (menggantikan Supabase Storage)
CREATE TABLE IF NOT EXISTS public.evidence_files (
  path text PRIMARY KEY,
  user_id uuid NOT NULL,
  content_type text NOT NULL DEFAULT 'image/jpeg',
  size_bytes integer NOT NULL DEFAULT 0,
  data_base64 text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_evidence_files_user_id ON public.evidence_files(user_id);
CREATE INDEX IF NOT EXISTS idx_evidence_files_created_at ON public.evidence_files(created_at);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.evidence_files TO authenticated;
