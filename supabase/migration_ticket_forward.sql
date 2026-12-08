-- Track whether an issued ticket or non-ticket outcome has been forwarded to the customer/user
ALTER TABLE public.tickets
  ADD COLUMN IF NOT EXISTS is_forwarded_to_user boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS forwarded_at timestamptz NULL;
