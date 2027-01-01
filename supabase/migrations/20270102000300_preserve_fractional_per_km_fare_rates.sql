ALTER TABLE public.fare_config
  ALTER COLUMN daytime_per_km TYPE numeric(12,6) USING daytime_per_km::numeric(12,6),
  ALTER COLUMN night_per_km TYPE numeric(12,6) USING night_per_km::numeric(12,6);

UPDATE public.fare_config
SET daytime_per_km = 80.00 / 3.00,
    night_per_km = 104.00 / 3.00,
    updated_at = now()
WHERE id = 'shivamogga-demo';
