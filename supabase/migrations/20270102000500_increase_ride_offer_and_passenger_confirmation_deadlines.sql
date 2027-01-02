create or replace function public.offer_next_driver(p_booking_id uuid)
returns public.ride_offers
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_booking public.ride_bookings%rowtype;
  v_candidate record;
  v_offer public.ride_offers%rowtype;
  v_sequence integer;
begin
  select b.* into v_booking from public.ride_bookings b where b.id = p_booking_id for update;
  if not found or v_booking.status not in ('requested', 'offering') then
    raise exception 'Booking is not eligible for driver dispatch';
  end if;
  select o.* into v_offer from public.ride_offers o where o.booking_id = p_booking_id
    and o.status in ('offered', 'awaiting_passenger_confirmation') limit 1;
  if found then return v_offer; end if;
  select c.* into v_candidate from public.list_next_driver_candidates(p_booking_id) c limit 1;
  if not found then
    update public.ride_bookings set status = 'no_driver_available' where id = p_booking_id;
    insert into public.ride_state_history (booking_id, old_status, new_status, actor_user_id)
    values (p_booking_id, v_booking.status, 'no_driver_available', null);
    return null;
  end if;
  select coalesce(pg_catalog.max(o.offer_sequence), 0) + 1 into v_sequence
    from public.ride_offers o where o.booking_id = p_booking_id;
  insert into public.ride_offers (booking_id, driver_id, vehicle_id, assignment_id,
    offer_sequence, proximity_distance_km, offered_at, response_deadline_at)
  values (p_booking_id, v_candidate.driver_id, v_candidate.vehicle_id, v_candidate.assignment_id,
    v_sequence, v_candidate.proximity_distance_km, pg_catalog.now(), pg_catalog.now() + interval '5 minutes')
  returning * into v_offer;
  update public.ride_bookings set status = 'offering' where id = p_booking_id;
  insert into public.ride_state_history (booking_id, old_status, new_status, actor_user_id)
  values (p_booking_id, v_booking.status, 'offering', null);
  return v_offer;
end;
$function$;

create or replace function public.respond_to_ride_offer(p_offer_id uuid, p_driver_user_id uuid, p_accept boolean)
returns text
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_offer public.ride_offers%rowtype;
  v_booking public.ride_bookings%rowtype;
  v_driver_id uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
begin
  if not exists (select 1 from public.user_roles ur
    where ur.user_id = p_driver_user_id and ur.role = 'driver' and ur.revoked_at is null) then
    raise exception 'Active driver role is required';
  end if;
  select d.id into v_driver_id from public.drivers d
    where d.user_id = p_driver_user_id and d.status = 'active';
  if not found then raise exception 'Active verified driver record is required'; end if;
  select o.* into v_offer from public.ride_offers o where o.id = p_offer_id for update;
  if not found or v_offer.driver_id <> v_driver_id or v_offer.status <> 'offered' then
    raise exception 'Offer is not open for this driver';
  end if;
  select b.* into v_booking from public.ride_bookings b where b.id = v_offer.booking_id for update;
  if not found or v_booking.status not in ('requested', 'offering') then
    update public.ride_offers set status = 'cancelled' where id = p_offer_id and status = 'offered';
    raise exception 'Booking is no longer open for driver acceptance';
  end if;
  if v_now > v_offer.response_deadline_at then
    update public.ride_offers set status = 'expired' where id = p_offer_id;
    update public.ride_bookings set status = 'offering' where id = v_booking.id;
    return 'expired';
  end if;
  if not p_accept then
    update public.ride_offers set status = 'declined', driver_response = 'rejected', driver_responded_at = v_now
      where id = p_offer_id;
    return 'declined';
  end if;
  if not exists (select 1 from public.drivers d where d.id = v_driver_id and d.is_online)
    or not exists (select 1 from public.vehicles v where v.id = v_offer.vehicle_id and v.status = 'active')
    or not exists (select 1 from public.vehicle_driver_assignments a where a.id = v_offer.assignment_id
      and a.driver_id = v_driver_id and a.vehicle_id = v_offer.vehicle_id and a.unassigned_at is null) then
    raise exception 'Active online driver and vehicle assignment required to accept';
  end if;
  update public.ride_offers set status = 'awaiting_passenger_confirmation',
    driver_response = 'accepted', driver_responded_at = v_now,
    passenger_confirmation_deadline_at = v_now + interval '3 minutes' where id = p_offer_id;
  update public.ride_bookings set status = 'awaiting_passenger_confirmation' where id = v_booking.id;
  insert into public.ride_state_history (booking_id, old_status, new_status, actor_user_id)
    values (v_booking.id, v_booking.status, 'awaiting_passenger_confirmation', p_driver_user_id);
  return 'accepted';
end;
$function$;
