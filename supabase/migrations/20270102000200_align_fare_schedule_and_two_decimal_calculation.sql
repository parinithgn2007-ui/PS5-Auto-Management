UPDATE public.fare_config
SET daytime_base = 40.00,
    daytime_included_km = 1.50,
    daytime_per_km = 80.00 / 3.00,
    night_base = 52.00,
    night_included_km = 1.50,
    night_per_km = 104.00 / 3.00,
    updated_at = now()
WHERE id = 'shivamogga-demo';

CREATE OR REPLACE FUNCTION public.ps05_create_ride_request(
  p_passenger_name text,
  p_passenger_phone text,
  p_pickup_label text,
  p_destination_label text,
  p_distance_km numeric,
  p_pickup_lat double precision DEFAULT NULL,
  p_pickup_lng double precision DEFAULT NULL,
  p_destination_lat double precision DEFAULT NULL,
  p_destination_lng double precision DEFAULT NULL
)
RETURNS public.ride_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  dist numeric(8,3);
  c public.fare_config%rowtype;
  is_night boolean;
  base_fare numeric(10,2);
  included_km numeric(6,2);
  per_km_rate numeric(12,6);
  extra_km numeric(8,3);
  extra_fare numeric(10,2);
  total_fare numeric(10,2);
  breakdown jsonb;
  result public.ride_requests%rowtype;
  local_time time;
BEGIN
  IF auth.uid() IS NULL OR NOT public.ps05_has_role('passenger') THEN
    RAISE EXCEPTION 'Passenger role required';
  END IF;

  IF nullif(trim(coalesce(p_passenger_name, '')), '') IS NULL
     OR nullif(trim(coalesce(p_pickup_label, '')), '') IS NULL
     OR nullif(trim(coalesce(p_destination_label, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Name, pickup and destination are required';
  END IF;

  IF nullif(trim(coalesce(p_passenger_phone, '')), '') IS NOT NULL
     AND trim(p_passenger_phone) !~ '^[0-9+() -]{7,20}$' THEN
    RAISE EXCEPTION 'Invalid phone';
  END IF;

  IF p_distance_km IS NULL OR p_distance_km <= 0 OR p_distance_km > 10 THEN
    RAISE EXCEPTION 'Distance must be greater than 0 and at most 10 km';
  END IF;

  IF (p_pickup_lat IS NULL) <> (p_pickup_lng IS NULL)
     OR (p_destination_lat IS NULL) <> (p_destination_lng IS NULL)
     OR (p_pickup_lat IS NULL) <> (p_destination_lat IS NULL) THEN
    RAISE EXCEPTION 'Both coordinate pairs or neither are required';
  END IF;

  IF p_pickup_lat IS NOT NULL AND (
    p_pickup_lat NOT BETWEEN -90 AND 90
    OR p_destination_lat NOT BETWEEN -90 AND 90
    OR p_pickup_lng NOT BETWEEN -180 AND 180
    OR p_destination_lng NOT BETWEEN -180 AND 180
  ) THEN
    RAISE EXCEPTION 'Coordinates out of range';
  END IF;

  SELECT * INTO c
  FROM public.fare_config
  WHERE active
  ORDER BY updated_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No active fare configuration';
  END IF;

  dist := round(p_distance_km, 3);
  IF dist > c.max_trip_km THEN
    RAISE EXCEPTION 'Distance exceeds configured limit';
  END IF;

  local_time := (now() AT TIME ZONE 'Asia/Kolkata')::time;
  is_night := (local_time >= c.night_start OR local_time < c.night_end);

  IF is_night THEN
    base_fare := c.night_base;
    included_km := c.night_included_km;
    per_km_rate := c.night_per_km;
  ELSE
    base_fare := c.daytime_base;
    included_km := c.daytime_included_km;
    per_km_rate := c.daytime_per_km;
  END IF;

  extra_km := greatest(0, dist - included_km);
  extra_fare := round(extra_km * per_km_rate, 2);
  total_fare := round(base_fare + extra_km * per_km_rate, 2);

  breakdown := jsonb_build_object(
    'distanceKm', dist,
    'isNight', is_night,
    'farePeriod', CASE WHEN is_night THEN 'Nighttime' ELSE 'Daytime' END,
    'baseFare', base_fare,
    'includedKm', included_km,
    'extraKm', extra_km,
    'perKmRate', per_km_rate,
    'extraFare', extra_fare,
    'totalFare', total_fare,
    'currency', 'INR',
    'timezone', 'Asia/Kolkata'
  );

  INSERT INTO public.ride_requests(
    passenger_user_id, passenger_name, passenger_phone,
    pickup_label, pickup_lat, pickup_lng,
    destination_label, destination_lat, destination_lng,
    distance_km, fare_breakdown, estimated_fare, status
  )
  VALUES (
    auth.uid(), trim(p_passenger_name),
    nullif(trim(coalesce(p_passenger_phone, '')), ''),
    trim(p_pickup_label), p_pickup_lat, p_pickup_lng,
    trim(p_destination_label), p_destination_lat, p_destination_lng,
    dist, breakdown, total_fare, 'REQUESTED'
  )
  RETURNING * INTO result;

  RETURN result;
END;
$function$;

REVOKE ALL ON FUNCTION public.ps05_create_ride_request(text,text,text,text,numeric,double precision,double precision,double precision,double precision) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ps05_create_ride_request(text,text,text,text,numeric,double precision,double precision,double precision,double precision) TO authenticated, service_role;
