import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'

export interface OperationalSummary {
  bookingsByStatus?: Record<string, number>
  paymentsByStatus?: Record<string, number>
  permitsByStatus?: Record<string, number>
  grievancesByStatus?: Record<string, number>
  driversByStatus?: Record<string, number>
}

function toChartData(map: Record<string, number> | undefined) {
  if (!map) return []
  return Object.entries(map).map(([name, count]) => ({
    name: name.replaceAll('_', ' '),
    count: Number(count) || 0,
  }))
}

function SummaryBarPanel({ title, subtitle, data }: { title: string; subtitle: string; data: Array<{ name: string; count: number }> }) {
  return (
    <section className='desk-panel'>
      <div className='desk-panel-head'>
        <div><h2>{title}</h2><p>{subtitle}</p></div>
        <span className='desk-status'>{data.reduce((sum, item) => sum + item.count, 0)} total</span>
      </div>
      {data.length === 0 ? (
        <div className='desk-empty'><strong>No records in database</strong><p>Live counts from the trusted summary RPC returned zero rows for this category.</p></div>
      ) : (
        <div className='ps5-chart-box'>
          <ResponsiveContainer width='100%' height={220}>
            <BarChart data={data} margin={{ top: 8, right: 12, left: -16, bottom: 8 }}>
              <CartesianGrid strokeDasharray='3 3' stroke='#e6eeeb' />
              <XAxis dataKey='name' tick={{ fontSize: 10, fill: '#5d6e73' }} />
              <YAxis allowDecimals={false} tick={{ fontSize: 10, fill: '#5d6e73' }} />
              <Tooltip />
              <Bar dataKey='count' fill='#17694f' radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  )
}

export function AdminCharts({ summary }: { summary: OperationalSummary }) {
  return (
    <div className='ps5-charts-grid'>
      <SummaryBarPanel title='Bookings by status' subtitle='Live district count via admin-operations' data={toChartData(summary.bookingsByStatus)} />
      <SummaryBarPanel title='Drivers by status' subtitle='Verification & suspension breakdown' data={toChartData(summary.driversByStatus)} />
      <SummaryBarPanel title='Night permits by status' subtitle='Police permit review breakdown' data={toChartData(summary.permitsByStatus)} />
      <SummaryBarPanel title='Complaints by status' subtitle='Grievance lifecycle breakdown' data={toChartData(summary.grievancesByStatus)} />
    </div>
  )
}
