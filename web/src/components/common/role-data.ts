import type { RoleKey } from '../../types/navigation'

export interface LiveSource {
  title: string
  table: string
  columns: string
  orderBy?: { column: string; ascending?: boolean }
}

const sources: Record<string, LiveSource[]> = {
  'admin:verification': [
    { title: 'Driver registrations', table: 'drivers', columns: 'id,status,police_reviewed_at,verified_at,suspended_at,created_at', orderBy: { column: 'created_at' } },
    { title: 'Driver documents & photographs', table: 'driver_documents', columns: 'id,driver_id,document_type,storage_bucket,storage_path,status,document_number_last4,expires_on,reviewed_at,created_at', orderBy: { column: 'created_at' } },
    { title: 'Vehicle registrations', table: 'vehicles', columns: 'id,registration_number,vehicle_type,make_model,capacity,status,police_reviewed_at,verified_at,created_at', orderBy: { column: 'created_at' } },
    { title: 'Active and past vehicle assignments', table: 'vehicle_driver_assignments', columns: 'id,driver_id,vehicle_id,assigned_at,unassigned_at,created_at', orderBy: { column: 'assigned_at' } },
    { title: 'Driver review history', table: 'driver_review_history', columns: 'id,driver_id,reviewer_role,reviewed_at,review_remarks', orderBy: { column: 'reviewed_at' } },
    { title: 'Vehicle review history', table: 'vehicle_review_history', columns: 'id,vehicle_id,reviewer_role,reviewed_at,review_remarks', orderBy: { column: 'reviewed_at' } },
  ],
  'admin:fares': [{ title: 'District fare policies', table: 'fare_rules', columns: 'id,policy_version,base_fare,included_distance_km,night_surcharge_percent,night_window_start,night_window_end,timezone,max_route_distance_km,currency,status,effective_from,effective_until', orderBy: { column: 'policy_version' } }],
  'admin:stands': [{ title: 'Auto stands', table: 'auto_stands', columns: 'id,name,code,address,latitude,longitude,status,created_at', orderBy: { column: 'created_at' } }],
  'admin:rides': [
    { title: 'Fare receipts (admin oversight)', table: 'fare_records', columns: 'id,ride_booking_id,driver_id,vehicle_id,route_distance_km,ride_started_at,policy_version,night_surcharge_applied,amount,currency,issued_at', orderBy: { column: 'issued_at' } },
  ],
  'admin:cases': [
    { title: 'Complaints', table: 'grievances', columns: 'id,reference_number,category,subject,description,status,assigned_to,assigned_at,resolved_at,ride_booking_id,fare_record_id,related_driver_id,created_at', orderBy: { column: 'created_at' } },
    { title: 'Complaint updates', table: 'grievance_updates', columns: 'id,grievance_id,author_user_id,update_type,body,old_status,new_status,visibility,created_at', orderBy: { column: 'created_at' } },
    { title: 'Complaint evidence metadata', table: 'grievance_evidence', columns: 'id,grievance_id,media_type,byte_size,created_at', orderBy: { column: 'created_at' } },
    { title: 'Emergency reports', table: 'emergency_reports', columns: 'id,reference_number,ride_booking_id,report_type,description,latitude,longitude,status,assigned_responder_id,received_at,resolved_at,created_at', orderBy: { column: 'created_at' } },
    { title: 'Emergency evidence metadata', table: 'emergency_report_evidence', columns: 'id,emergency_report_id,media_type,byte_size,created_at', orderBy: { column: 'created_at' } },
  ],
  'admin:audit-logs': [
    { title: 'Audit events', table: 'audit_logs', columns: 'id,actor_role,action,entity_type,entity_id,created_at', orderBy: { column: 'created_at' } },
    { title: 'Security events', table: 'security_events', columns: 'id,actor_role,event_type,entity_type,severity,occurred_at', orderBy: { column: 'occurred_at' } },
    { title: 'Police document access grants', table: 'document_access_grants', columns: 'id,police_user_id,inspection_id,driver_document_id,vehicle_document_id,granted_at,expires_at,revoked_at', orderBy: { column: 'granted_at' } },
  ],
  'police:drivers': [
    { title: 'Driver registrations', table: 'drivers', columns: 'id,status,police_reviewed_at,verified_at,created_at', orderBy: { column: 'created_at' } },
    { title: 'Driver documents (grant-scoped)', table: 'driver_documents', columns: 'id,driver_id,document_type,storage_bucket,storage_path,status,document_number_last4,expires_on,reviewed_at,created_at', orderBy: { column: 'created_at' } },
    { title: 'Driver review history', table: 'driver_review_history', columns: 'id,driver_id,reviewer_role,reviewed_at,review_remarks', orderBy: { column: 'reviewed_at' } },
  ],
  'police:vehicles': [
    { title: 'Vehicle registrations', table: 'vehicles', columns: 'id,registration_number,vehicle_type,make_model,capacity,status,police_reviewed_at,verified_at,created_at', orderBy: { column: 'created_at' } },
    { title: 'Vehicle documents (grant-scoped)', table: 'vehicle_documents', columns: 'id,vehicle_id,document_type,status,document_number_last4,expires_on,reviewed_at,created_at', orderBy: { column: 'created_at' } },
    { title: 'Active vehicle assignments', table: 'vehicle_driver_assignments', columns: 'id,driver_id,vehicle_id,assigned_at', orderBy: { column: 'assigned_at' } },
    { title: 'Vehicle review history', table: 'vehicle_review_history', columns: 'id,vehicle_id,reviewer_role,reviewed_at,review_remarks', orderBy: { column: 'reviewed_at' } },
  ],
  'police:night-permits': [
    { title: 'Night permits', table: 'night_permits', columns: 'id,driver_id,vehicle_id,valid_from,valid_until,purpose,status,decision_at,created_at', orderBy: { column: 'created_at' } },
    { title: 'Permit review history', table: 'night_permit_review_history', columns: 'id,permit_id,officer_user_id,action,remarks,created_at', orderBy: { column: 'created_at' } },
  ],
  'police:qr-verification': [
    { title: 'QR verification history', table: 'night_permit_verifications', columns: 'id,permit_id,driver_id,vehicle_id,checked_at,local_time,result', orderBy: { column: 'checked_at' } },
  ],
  'police:inspections': [
    { title: 'Inspections', table: 'inspections', columns: 'id,officer_user_id,driver_id,vehicle_id,ride_booking_id,inspection_type,outcome,notes,inspected_at', orderBy: { column: 'inspected_at' } },
    { title: 'Document access grants', table: 'document_access_grants', columns: 'id,inspection_id,driver_document_id,vehicle_document_id,granted_at,expires_at,revoked_at', orderBy: { column: 'granted_at' } },
    { title: 'Violations', table: 'violations', columns: 'id,inspection_id,driver_id,vehicle_id,category,status,recorded_at', orderBy: { column: 'recorded_at' } },
    { title: 'Enforcement actions', table: 'enforcement_actions', columns: 'id,violation_id,inspection_id,driver_id,vehicle_id,action_type,status,effective_at,ends_at', orderBy: { column: 'effective_at' } },
    { title: 'Enforcement action history', table: 'enforcement_action_history', columns: 'id,enforcement_action_id,old_status,new_status,action,occurred_at', orderBy: { column: 'occurred_at' } },
    { title: 'Evidence metadata', table: 'evidence', columns: 'id,inspection_id,violation_id,enforcement_action_id,media_type,byte_size,created_at', orderBy: { column: 'created_at' } },
  ],
  'police:complaints': [
    { title: 'Assigned complaints', table: 'grievances', columns: 'id,reference_number,category,subject,description,status,assigned_to,assigned_at,resolved_at,ride_booking_id,created_at', orderBy: { column: 'created_at' } },
    { title: 'Assigned complaint updates', table: 'grievance_updates', columns: 'id,grievance_id,author_user_id,update_type,body,old_status,new_status,visibility,created_at', orderBy: { column: 'created_at' } },
    { title: 'Assigned emergency reports', table: 'emergency_reports', columns: 'id,reference_number,ride_booking_id,report_type,description,latitude,longitude,status,assigned_responder_id,received_at,resolved_at,created_at', orderBy: { column: 'created_at' } },
  ],
  'driver:': [
    { title: 'My driver profile', table: 'drivers', columns: 'id,license_state,status,police_reviewed_at,verified_at,suspended_at,created_at', orderBy: { column: 'created_at' } },
    { title: 'Incoming ride offers', table: 'ride_offers', columns: 'id,booking_id,offer_sequence,status,offered_at,response_deadline_at,passenger_confirmation_deadline_at', orderBy: { column: 'offered_at' } },
    { title: 'My rides', table: 'ride_bookings', columns: 'id,status,pickup_label,dropoff_label,route_distance_km,final_fare,currency,requested_at,ride_started_at', orderBy: { column: 'requested_at' } },
    { title: 'My notifications', table: 'notifications', columns: 'id,notification_type,title,body,entity_type,entity_id,read_at,created_at', orderBy: { column: 'created_at' } },
  ],
  'driver:profile': [
    { title: 'My driver profile', table: 'drivers', columns: 'id,license_state,status,police_reviewed_at,verified_at,suspended_at,created_at', orderBy: { column: 'created_at' } },
    { title: 'Vehicle assignment history', table: 'vehicle_driver_assignments', columns: 'id,driver_id,vehicle_id,assigned_at,unassigned_at', orderBy: { column: 'assigned_at' } },
    { title: 'Assigned vehicle details', table: 'vehicles', columns: 'id,registration_number,vehicle_type,make_model,capacity,status', orderBy: { column: 'created_at' } },
    { title: 'My notifications', table: 'notifications', columns: 'id,notification_type,title,body,entity_type,entity_id,read_at,created_at', orderBy: { column: 'created_at' } },
  ],
  'driver:documents': [
    { title: 'My driver documents', table: 'driver_documents', columns: 'id,document_type,storage_bucket,storage_path,status,document_number_last4,expires_on,reviewed_at,created_at', orderBy: { column: 'created_at' } },
    { title: 'My submitted vehicles', table: 'vehicles', columns: 'id,registration_number,vehicle_type,make_model,status,created_at', orderBy: { column: 'created_at' } },
    { title: 'My vehicle documents', table: 'vehicle_documents', columns: 'id,vehicle_id,document_type,storage_bucket,storage_path,status,document_number_last4,expires_on,reviewed_at,created_at', orderBy: { column: 'created_at' } },
  ],
  'driver:availability': [
    { title: 'My driver status', table: 'drivers', columns: 'id,status,verified_at,suspended_at', orderBy: { column: 'created_at' } },
    { title: 'My active vehicle assignment', table: 'vehicle_driver_assignments', columns: 'id,driver_id,vehicle_id,assigned_at,unassigned_at', orderBy: { column: 'assigned_at' } },
    { title: 'Active auto stands', table: 'auto_stands', columns: 'id,name,code,address,latitude,longitude,status', orderBy: { column: 'name', ascending: true } },
  ],
  'driver:ride-requests': [
    { title: 'My driver verification status', table: 'drivers', columns: 'id,status,verified_at', orderBy: { column: 'created_at' } },
    { title: 'Ride offers', table: 'ride_offers', columns: 'id,booking_id,offer_sequence,status,offered_at,response_deadline_at,passenger_confirmation_deadline_at,proximity_distance_km', orderBy: { column: 'offered_at' } },
  ],
  'driver:rides': [
    { title: 'My rides', table: 'ride_bookings', columns: 'id,status,pickup_label,pickup_latitude,pickup_longitude,dropoff_label,dropoff_latitude,dropoff_longitude,route_distance_km,final_fare,currency,requested_at,ride_started_at,ride_completed_at', orderBy: { column: 'requested_at' } },
    { title: 'Fare receipts', table: 'fare_records', columns: 'id,ride_booking_id,route_distance_km,ride_started_at,night_surcharge_applied,amount,currency,issued_at', orderBy: { column: 'issued_at' } },
    { title: 'Payment history', table: 'ride_payments', columns: 'id,ride_booking_id,method,amount,currency,status,created_at,collected_at', orderBy: { column: 'created_at' } },
    { title: 'Ride state timeline', table: 'ride_state_history', columns: 'id,booking_id,old_status,new_status,occurred_at', orderBy: { column: 'occurred_at' } },
    { title: 'My emergency reports', table: 'emergency_reports', columns: 'id,reference_number,ride_booking_id,report_type,status,created_at', orderBy: { column: 'created_at' } },
  ],
  'driver:night-permit': [
    { title: 'My night permits', table: 'night_permits', columns: 'id,vehicle_id,valid_from,valid_until,purpose,status,decision_at,created_at', orderBy: { column: 'created_at' } },
    { title: 'My vehicle assignments', table: 'vehicle_driver_assignments', columns: 'id,vehicle_id,assigned_at,unassigned_at', orderBy: { column: 'assigned_at' } },
  ],
  'passenger:book': [
    { title: 'Active auto stands (quick location reference)', table: 'auto_stands', columns: 'id,name,code,address,latitude,longitude,status', orderBy: { column: 'name', ascending: true } },
    { title: 'Active district fare policy', table: 'fare_rules', columns: 'id,policy_version,base_fare,included_distance_km,night_surcharge_percent,night_window_start,night_window_end,timezone,max_route_distance_km,currency,effective_from', orderBy: { column: 'policy_version' } },
  ],
  'passenger:bookings': [
    { title: 'My bookings', table: 'ride_bookings', columns: 'id,status,pickup_label,pickup_latitude,pickup_longitude,dropoff_label,dropoff_latitude,dropoff_longitude,route_distance_km,final_fare,currency,requested_at,passenger_confirmed_at,ride_started_at', orderBy: { column: 'requested_at' } },
    { title: 'Driver offers awaiting confirmation or confirmed', table: 'ride_offers', columns: 'id,booking_id,driver_id,vehicle_id,status,offered_at,passenger_confirmation_deadline_at,passenger_confirmed_at', orderBy: { column: 'offered_at' } },
    { title: 'Passenger QR checks', table: 'passenger_qr_verifications', columns: 'id,booking_id,driver_id,vehicle_id,checked_at,local_time,result', orderBy: { column: 'checked_at' } },
    { title: 'Booking state timeline', table: 'ride_state_history', columns: 'id,booking_id,old_status,new_status,occurred_at', orderBy: { column: 'occurred_at' } },
    { title: 'Fare receipts', table: 'fare_records', columns: 'id,ride_booking_id,route_distance_km,ride_started_at,night_surcharge_applied,amount,currency,issued_at', orderBy: { column: 'issued_at' } },
    { title: 'Notifications', table: 'notifications', columns: 'id,notification_type,title,body,entity_id,read_at,created_at', orderBy: { column: 'created_at' } },
  ],
  'passenger:history': [
    { title: 'Ride history', table: 'ride_bookings', columns: 'id,status,pickup_label,dropoff_label,route_distance_km,final_fare,currency,requested_at,ride_started_at,ride_completed_at,cancelled_at', orderBy: { column: 'requested_at' } },
    { title: 'Ride feedback', table: 'ride_feedback', columns: 'id,ride_booking_id,rating,comment,created_at', orderBy: { column: 'created_at' } },
    { title: 'Fare receipts', table: 'fare_records', columns: 'id,ride_booking_id,policy_version,route_distance_km,ride_started_at,night_surcharge_applied,amount,currency,issued_at', orderBy: { column: 'issued_at' } },
    { title: 'Payment history', table: 'ride_payments', columns: 'id,ride_booking_id,method,amount,currency,status,created_at,collected_at', orderBy: { column: 'created_at' } },
    { title: 'Cash disputes', table: 'payment_disputes', columns: 'id,payment_id,description,status,resolution,created_at', orderBy: { column: 'created_at' } },
    { title: 'Payment status history', table: 'payment_status_history', columns: 'id,payment_id,old_status,new_status,source,occurred_at', orderBy: { column: 'occurred_at' } },
  ],
  'passenger:complaints': [
    { title: 'My complaints', table: 'grievances', columns: 'id,reference_number,category,subject,status,created_at,resolved_at', orderBy: { column: 'created_at' } },
    { title: 'Complaint updates', table: 'grievance_updates', columns: 'id,grievance_id,update_type,body,old_status,new_status,created_at', orderBy: { column: 'created_at' } },
    { title: 'Complaint evidence metadata', table: 'grievance_evidence', columns: 'id,grievance_id,storage_bucket,storage_path,media_type,byte_size,created_at', orderBy: { column: 'created_at' } },
    { title: 'My emergency reports', table: 'emergency_reports', columns: 'id,reference_number,ride_booking_id,report_type,status,created_at', orderBy: { column: 'created_at' } },
  ],
  'passenger:profile': [
    { title: 'My profile', table: 'profiles', columns: 'id,display_name,phone,email,account_status,created_at', orderBy: { column: 'created_at' } },
  ],
  'passenger:': [
    { title: 'My bookings', table: 'ride_bookings', columns: 'id,status,pickup_label,dropoff_label,route_distance_km,final_fare,currency,requested_at,ride_started_at', orderBy: { column: 'requested_at' } },
    { title: 'My complaints', table: 'grievances', columns: 'id,reference_number,category,subject,status,created_at', orderBy: { column: 'created_at' } },
    { title: 'My payment history', table: 'ride_payments', columns: 'id,ride_booking_id,method,amount,currency,status,created_at', orderBy: { column: 'created_at' } },
    { title: 'My notifications', table: 'notifications', columns: 'id,notification_type,title,body,entity_type,entity_id,read_at,created_at', orderBy: { column: 'created_at' } },
  ],
}

const emptySources: LiveSource[] = []
export function getLiveSources(role: RoleKey, section: string): LiveSource[] {
  return sources[role + ':' + section] || emptySources
}
