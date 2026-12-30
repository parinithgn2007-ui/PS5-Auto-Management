-- PS-5 Migration 18: allow passenger cancellation throughout every pre-ride
-- status ('requested', 'offering', 'awaiting_passenger_confirmation'), including
-- after the 2-minute confirmation window expires, closing all outstanding
-- offers transactionally while rejecting confirmed/in_progress/completed rides
-- and blocking driver acceptance of cancelled bookings.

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
    IF v_booking.status IN ('confirmed', 'in_progress') THEN
      RAISE EXCEPTION 'Confirmed or active rides cannot be cancelled by passenger';
    END IF;
    IF v_booking.status NOT IN ('requested', 'offering', 'awaiting_passenger_confirmation') THEN
      RAISE EXCEPTION 'Booking can no longer be cancelled';
    END IF;

    UPDATE public.ride_offers
    SET status = 'cancelled'
    WHERE booking_id = p_booking_id
      AND status IN ('offered', 'awaiting_passenger_confirmation');

    UPDATE public.ride_bookings SET status = 'cancelled', cancelled_at = pg_catalog.now(),
      cancelled_by = p_actor_user_id, cancellation_reason = pg_catalog.btrim(p_reason)
    WHERE id = p_booking_id;
    INSERT INTO public.ride_cancellations (booking_id, actor_user_id, actor_role, reason)
      VALUES (p_booking_id, p_actor_user_id, 'passenger', pg_catalog.btrim(p_reason));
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
    VALUES (p_booking_id, p_actor_user_id, 'driver', pg_catalog.btrim(p_reason));
  INSERT INTO public.ride_state_history (booking_id, old_status, new_status, actor_user_id)
    VALUES (p_booking_id, v_booking.status, 'offering', p_actor_user_id);
  RETURN 'offer_cancelled';
END;
$function$;
REVOKE ALL ON FUNCTION public.cancel_ps5_booking(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_ps5_booking(uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.respond_to_ride_offer(
  p_offer_id uuid, p_driver_user_id uuid, p_accept boolean
)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_offer public.ride_offers%ROWTYPE;
  v_booking public.ride_bookings%ROWTYPE;
  v_driver_id uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_driver_user_id AND ur.role = 'driver' AND ur.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'Active driver role is required';
  END IF;
  SELECT d.id INTO v_driver_id FROM public.drivers d
    WHERE d.user_id = p_driver_user_id AND d.status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'Active verified driver record is required'; END IF;
  SELECT o.* INTO v_offer FROM public.ride_offers o WHERE o.id = p_offer_id FOR UPDATE;
  IF NOT FOUND OR v_offer.driver_id <> v_driver_id OR v_offer.status <> 'offered' THEN
    RAISE EXCEPTION 'Offer is not open for this driver';
  END IF;
  SELECT b.* INTO v_booking FROM public.ride_bookings b WHERE b.id = v_offer.booking_id FOR UPDATE;
  IF NOT FOUND OR v_booking.status NOT IN ('requested', 'offering') THEN
    UPDATE public.ride_offers SET status = 'cancelled' WHERE id = p_offer_id AND status = 'offered';
    RAISE EXCEPTION 'Booking is no longer open for driver acceptance';
  END IF;
  IF v_now > v_offer.response_deadline_at THEN
    UPDATE public.ride_offers SET status = 'expired' WHERE id = p_offer_id;
    UPDATE public.ride_bookings SET status = 'offering' WHERE id = v_booking.id;
    RETURN 'expired';
  END IF;
  IF NOT p_accept THEN
    UPDATE public.ride_offers SET status = 'declined', driver_response = 'rejected', driver_responded_at = v_now
      WHERE id = p_offer_id;
    RETURN 'declined';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.drivers d WHERE d.id = v_driver_id AND d.is_online)
    OR NOT EXISTS (SELECT 1 FROM public.vehicles v WHERE v.id = v_offer.vehicle_id AND v.status = 'active')
    OR NOT EXISTS (SELECT 1 FROM public.vehicle_driver_assignments a WHERE a.id = v_offer.assignment_id
      AND a.driver_id = v_driver_id AND a.vehicle_id = v_offer.vehicle_id AND a.unassigned_at IS NULL) THEN
    RAISE EXCEPTION 'Active online driver and vehicle assignment required to accept';
  END IF;
  UPDATE public.ride_offers SET status = 'awaiting_passenger_confirmation',
    driver_response = 'accepted', driver_responded_at = v_now,
    passenger_confirmation_deadline_at = v_now + interval '2 minutes' WHERE id = p_offer_id;
  UPDATE public.ride_bookings SET status = 'awaiting_passenger_confirmation' WHERE id = v_booking.id;
  INSERT INTO public.ride_state_history (booking_id, old_status, new_status, actor_user_id)
    VALUES (v_booking.id, v_booking.status, 'awaiting_passenger_confirmation', p_driver_user_id);
  RETURN 'accepted';
END;
$function$;
REVOKE ALL ON FUNCTION public.respond_to_ride_offer(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.respond_to_ride_offer(uuid, uuid, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.expire_ride_offer(p_offer_id uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_offer public.ride_offers%ROWTYPE;
  v_booking public.ride_bookings%ROWTYPE;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SELECT o.* INTO v_offer FROM public.ride_offers o WHERE o.id = p_offer_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT b.* INTO v_booking FROM public.ride_bookings b WHERE b.id = v_offer.booking_id FOR UPDATE;
  IF NOT FOUND OR v_booking.status NOT IN ('requested', 'offering', 'awaiting_passenger_confirmation') THEN
    IF v_offer.status IN ('offered', 'awaiting_passenger_confirmation') THEN
      UPDATE public.ride_offers SET status = 'expired' WHERE id = p_offer_id;
    END IF;
    RETURN NULL;
  END IF;
  IF v_offer.status = 'offered' AND v_offer.response_deadline_at <= v_now THEN
    UPDATE public.ride_offers SET status = 'expired' WHERE id = p_offer_id;
    UPDATE public.ride_bookings SET status = 'offering' WHERE id = v_offer.booking_id;
    RETURN v_offer.booking_id;
  ELSIF v_offer.status = 'awaiting_passenger_confirmation'
    AND v_offer.passenger_confirmation_deadline_at <= v_now THEN
    UPDATE public.ride_offers SET status = 'expired' WHERE id = p_offer_id;
    UPDATE public.ride_bookings SET status = 'offering' WHERE id = v_offer.booking_id;
    RETURN v_offer.booking_id;
  END IF;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.expire_ride_offer(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_ride_offer(uuid) TO service_role;
