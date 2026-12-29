export type RoleKey = 'admin' | 'police' | 'driver' | 'passenger'

export interface NavigationItem {
  label: string
  path: string
}

export interface RoleConfiguration {
  label: string
  shortLabel: string
  items: NavigationItem[]
}

export const roleNames: RoleKey[] = ['admin', 'police', 'driver', 'passenger']

export const roleConfig: Record<RoleKey, RoleConfiguration> = {
  admin: { label: 'System Administrator', shortLabel: 'Administrator', items: [
    { label: 'Overview', path: '' },
    { label: 'User Management', path: 'users' },
    { label: 'Driver & Vehicle Verification', path: 'verification' },
    { label: 'Fare Policy', path: 'fares' },
    { label: 'Auto Stands', path: 'stands' },
    { label: 'Rides & Payments', path: 'rides' },
    { label: 'Complaints & Emergencies', path: 'cases' },
    { label: 'Reports', path: 'reports' },
    { label: 'Audit Logs', path: 'audit-logs' },
  ] },
  police: { label: 'Traffic Police Officer', shortLabel: 'Traffic Police', items: [
    { label: 'Overview', path: '' }, { label: 'Driver Verification', path: 'drivers' }, { label: 'Vehicle Verification', path: 'vehicles' }, { label: 'Night Permits', path: 'night-permits' }, { label: 'QR Verification', path: 'qr-verification' }, { label: 'Inspections & Violations', path: 'inspections' }, { label: 'Complaints', path: 'complaints' },
  ] },
  driver: { label: 'Auto Driver', shortLabel: 'Auto Driver', items: [
    { label: 'Dashboard', path: '' }, { label: 'My Profile', path: 'profile' }, { label: 'Documents', path: 'documents' }, { label: 'Availability', path: 'availability' }, { label: 'Ride Requests', path: 'ride-requests' }, { label: 'My Rides', path: 'rides' }, { label: 'Night Permit', path: 'night-permit' },
  ] },
  passenger: { label: 'Citizen / Passenger', shortLabel: 'Citizen / Passenger', items: [
    { label: 'Dashboard', path: '' }, { label: 'Book a Ride', path: 'book' }, { label: 'My Bookings', path: 'bookings' }, { label: 'Ride History', path: 'history' }, { label: 'Complaints', path: 'complaints' }, { label: 'Profile', path: 'profile' },
  ] },
}
