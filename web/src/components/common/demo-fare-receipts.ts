export interface DemoAdminFareReceipt {
  readonly receiptId: 'PS5-DEMO-001' | 'PS5-DEMO-002'
  readonly demoLabel: 'DEMO'
  readonly isDemo: true
  readonly tariffWindowLabel: string
  readonly distanceKm: number
  readonly baseFareInr: number
  readonly nightSurchargeInr: number
  readonly nightSurchargePercent: number
  readonly totalFareInr: number
  readonly passengerName: string
  readonly driverDisplay: string
  readonly paymentMethod: 'UPI' | 'Cash'
  readonly paymentStatus: 'Paid'
  readonly rideStatus: 'Completed'
}

export const DEMO_ADMIN_FARE_RECEIPTS: readonly DemoAdminFareReceipt[] = [
  {
    receiptId: 'PS5-DEMO-001',
    demoLabel: 'DEMO',
    isDemo: true,
    tariffWindowLabel: 'Daytime ride (6:00 AM – 10:00 PM IST)',
    distanceKm: 6,
    baseFareInr: 160,
    nightSurchargeInr: 0,
    nightSurchargePercent: 0,
    totalFareInr: 160,
    passengerName: 'Ananya Rao (Demo)',
    driverDisplay: 'Ramesh Gowda · KA14AB1234 (Demo)',
    paymentMethod: 'UPI',
    paymentStatus: 'Paid',
    rideStatus: 'Completed',
  },
  {
    receiptId: 'PS5-DEMO-002',
    demoLabel: 'DEMO',
    isDemo: true,
    tariffWindowLabel: 'Night ride (10:00 PM – 6:00 AM IST)',
    distanceKm: 3,
    baseFareInr: 80,
    nightSurchargeInr: 24,
    nightSurchargePercent: 30,
    totalFareInr: 104,
    passengerName: 'Karthik Kulkarni (Demo)',
    driverDisplay: 'Suresh Shetty · KA14CD5678 (Demo)',
    paymentMethod: 'Cash',
    paymentStatus: 'Paid',
    rideStatus: 'Completed',
  },
] as const
