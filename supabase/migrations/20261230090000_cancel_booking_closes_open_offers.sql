-- PS-5 Migration 17: close open 'offered' driver offers when a passenger
-- cancels a booking before driver acceptance, and surface an explicit message
-- when attempting to cancel a completed ride.

CREATE OR REPLACE FUNCTION public.cancel_ps5_booking(
  p_booking_id uuid, p_actor_user_id uuid, p_reason text
)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_booking public.ride_bookings%ROWTYPE;
  v_offer public.ride_offers%ROWTYPE;
  v_driver_id uuid;
  v_role text;
BEGIN
  SELECT ur.role INTO v_role FROM public.user_roles ur
    WHERE ur.user_id = p_actor_user_id AND ur.revoked_at IS NULL LIMIT 1;
  IF v_role IS NULL OR v_role NOT IN ('passenger', 'driver') THEN
    RAISE EXCEPTION 'Active passenger or driver role is required';
  END IF;
  IF p_reason IS NULL OR pg_catalog.btrim(p_reason) = '' THEN RAISE EXCEPTION 'Cancellation reason is required'; END IF;
  SELECT b.* INTO v_booking FROM public.ride_bookings b WHERE b.id = p_booking_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found'; END IF;

  IF v_role = 'passenger' THEN
    IF v_booking.passenger_user_id <> p_actor_user_id THEN
      RAISE EXCEPTION 'Passenger cancellation is allowed only for your own booking';
    END IF;
    IF v_booking.status = 'completed' THEN
      RAISE EXCEPTION 'Completed rides cannot be cancelled';
    END IF;
    IF v_booking.status NOT IN ('requested', 'offering')
      OR EXISTS (SELECT 1 FROM public.ride_offers o WHERE o.booking_id = p_booking_id
        AND o.status = 'awaiting_passenger_confirmation') THEN
      RAISE EXCEPTION 'Passenger cancellation is allowed only before driver acceptance';
    END IF;

    UPDATE public.ride_offers
    SET status = 'cancelled'
    WHERE booking_id = p_booking_id
      AND status = 'offered';

    UPDATE public.ride_bookings SET status = 'cancelled', cancelled_at = pg_catalog.now(),
      cancelled_by = p_actor_user_id, cancellation_reason = p_reason WHERE id = p_booking_id;
    INSERT INTO public.ride_cancellations (booking_id, actor_user_id, actor_role, reason)
      VALUES (p_booking_id, p_actor_user_id, 'passenger', p_reason);
    INSERT INTO public.ride_state_history (booking_id, old_status, new_status, actor_user_id)
      VALUES (p_booking_id, v_booking.status, 'cancelled', p_actor_user_id);
    RETURN 'booking_cancelled';
  END IF;

  SELECT d.id INTO v_driver_id FROM public.drivers d
    WHERE d.user_id = p_actor_user_id AND d.status = 'active';
  SELECT o.* INTO v_offer FROM public.ride_offers o
    WHERE o.booking_id = p_booking_id AND o.driver_id = v_driver_id
      AND o.status = 'awaiting_passenger_confirmation' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Driver cancellation is allowed only before passenger confirmation'; END IF;
  UPDATE public.ride_offers SET status = 'cancelled' WHERE id = v_offer.id;
  UPDATE public.ride_bookings SET status = 'offering' WHERE id = p_booking_id;
  INSERT INTO public.ride_cancellations (booking_id, actor_user_id, actor_role, reason)
    VALUES (p_booking_id, p_actor_user_id, 'driver', p_reason);
  INSERT INTO public.ride_state_history (booking_id, old_status, new_status, actor_user_id)
    VALUES (p_booking_id, v_booking.status, 'offering', p_actor_user_id);
  RETURN 'offer_cancelled';
END;
$function$;
REVOKE ALL ON FUNCTION public.cancel_ps5_booking(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_ps5_booking(uuid, uuid, text) TO service_role;
