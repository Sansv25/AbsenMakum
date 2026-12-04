-- Enable realtime replication for public.ticketing_settings (used by /schedule & settings sync)
ALTER TABLE public.ticketing_settings REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND tablename = 'ticketing_settings'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.ticketing_settings;
    END IF;
  END IF;
END $$;
