import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import type { RoleKey } from '../../types/navigation'
import { withTimeout } from './edge-function-utils'

import type { LiveSource } from './role-data'

const LIVE_QUERY_TIMEOUT_MS = 12_000

interface MetricSource { label: string; table: string; status?: string; reason?: string }

const metricTables: Record<RoleKey, MetricSource[]> = {
  admin: [
    { label: 'Registered users', table: 'profiles', reason: 'M1 RLS exposes only your own profile.' },
    { label: 'Verified drivers', table: 'drivers', status: 'active' },
    { label: 'Pending driver verification', table: 'drivers', status: 'pending' },
    { label: 'Suspended drivers', table: 'drivers', status: 'suspended' },
    { label: 'Registered vehicles', table: 'vehicles' },
    { label: 'Night permits', table: 'night_permits' },
    { label: 'Active rides', table: 'ride_bookings', reason: 'No admin-wide ride read model is defined.' },
    { label: 'Fare receipts', table: 'fare_records' },
    { label: 'Pending complaints', table: 'grievances', status: 'submitted' },
    { label: 'Emergency reports', table: 'emergency_reports' },
    { label: 'Audit events', table: 'audit_logs' },
    { label: 'Payment summary', table: 'ride_payments', reason: 'No admin-wide payment read policy is defined.' },
  ],
  police: [
    { label: 'Driver registrations', table: 'drivers' },
    { label: 'Vehicle registrations', table: 'vehicles' },
    { label: 'Night permits', table: 'night_permits' },
    { label: 'QR checks', table: 'night_permit_verifications' },
    { label: 'Recorded violations', table: 'violations', status: 'recorded' },
    { label: 'Assigned complaints', table: 'grievances' },
    { label: 'Assigned emergencies', table: 'emergency_reports' },
  ],
  driver: [
    { label: 'Ride offers', table: 'ride_offers' },
    { label: 'My rides', table: 'ride_bookings' },
    { label: 'Payment records', table: 'ride_payments' },
    { label: 'Night permits', table: 'night_permits' },
    { label: 'Notifications', table: 'notifications' },
  ],
  passenger: [
    { label: 'My bookings', table: 'ride_bookings' },
    { label: 'Completed rides', table: 'ride_bookings', status: 'completed' },
    { label: 'My complaints', table: 'grievances' },
    { label: 'Payment records', table: 'ride_payments' },
    { label: 'Notifications', table: 'notifications' },
  ],
}

function formatCellValue(key: string, value: unknown): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'object') return JSON.stringify(value)
  const text = String(value)
  if ((key.endsWith('_at') || key === 'effective_from' || key === 'effective_until' || key === 'valid_from' || key === 'valid_until') && /^\d{4}-\d{2}-\d{2}T/.test(text)) {
    const parsed = new Date(text)
    if (Number.isFinite(parsed.getTime())) return parsed.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })
  }
  return text
}

export function LiveMetrics({ role, refreshToken = 0 }: { role: RoleKey; refreshToken?: number }) {
  const [values, setValues] = useState<Array<{ label: string; value: number | null; reason?: string }>>([])
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    let active = true
    const load = async () => {
      const client = supabase
      if (!client) {
        if (active) { setValues(metricTables[role].map((item) => ({ label: item.label, value: null, reason: item.reason || 'Supabase configuration is missing.' }))); setLoading(false) }
        return
      }
      try {
        const next = await Promise.all(metricTables[role].map(async (item) => {
          if (item.reason) return { label: item.label, value: null, reason: item.reason }
          try {
            let query = client.from(item.table).select('id', { count: 'exact', head: true })
            if (item.status) query = query.eq('status', item.status)
            const result = await withTimeout(query, LIVE_QUERY_TIMEOUT_MS, 'Metrics query timed out.')
            return { label: item.label, value: result.error ? null : result.count ?? 0, reason: result.error?.message }
          } catch (itemError) {
            return { label: item.label, value: null, reason: itemError instanceof Error ? itemError.message : 'Metrics query unavailable.' }
          }
        }))
        if (active) setValues(next)
      } catch (error) {
        if (active) setValues(metricTables[role].map((item) => ({ label: item.label, value: null, reason: error instanceof Error ? error.message : 'Authorized data could not be loaded.' })))
      } finally {
        if (active) setLoading(false)
      }
    }
    void load()
    return () => { active = false }
  }, [role, refreshToken])
  return <div className='desk-metric-grid'>{(loading ? metricTables[role].map((item) => ({ label: item.label, value: null, reason: 'Loading authorized data…' })) : values).map((item) =>
    <article className='desk-metric' key={item.label}><span>{item.label}</span><strong>{item.value === null ? '—' : item.value.toLocaleString()}</strong><small>{item.reason ? 'Unavailable · ' + item.reason : 'Authenticated RLS-scoped count'}</small></article>,
  )}</div>
}

export function LiveRecords({
  items,
  refreshToken = 0,
  onSelectRow,
  onRowsLoaded,
  selectedId,
}: {
  items: LiveSource[]
  refreshToken?: number
  onSelectRow?: (table: string, row: Record<string, unknown>) => void
  onRowsLoaded?: (rowsByTable: Record<string, Record<string, unknown>[]>) => void
  selectedId?: string
}) {
  const [results, setResults] = useState<Array<{ source: LiveSource; rows: Record<string, unknown>[]; error?: string; loading: boolean }>>([])
  const [refreshKey, setRefreshKey] = useState(0)
  const onRowsLoadedRef = useRef(onRowsLoaded)
  const hasLoadedRef = useRef(false)
  const requestSeqRef = useRef(0)
  const uniqueItems = useMemo(() => {
    const seen = new Set<string>()
    return items.filter((source) => {
      const key = `${source.table}:${source.title}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }, [items])

  useEffect(() => {
    onRowsLoadedRef.current = onRowsLoaded
  }, [onRowsLoaded])
  useEffect(() => {
    hasLoadedRef.current = false
  }, [uniqueItems])
  useEffect(() => {
    let active = true
    const requestSeq = ++requestSeqRef.current
    if (!uniqueItems.length) {
      return () => { active = false }
    }
    const load = async () => {
      const client = supabase
      if (!client) {
        if (active && requestSeq === requestSeqRef.current) {
          setResults(uniqueItems.map((source) => ({ source, rows: [], error: 'Supabase is not configured.', loading: false })))
          onRowsLoadedRef.current?.({})
        }
        return
      }
      if (active && requestSeq === requestSeqRef.current) {
        setResults((current) => {
          if (!hasLoadedRef.current || current.length !== uniqueItems.length) {
            return uniqueItems.map((source) => ({ source, rows: [], loading: true }))
          }
          return current.map((entry) => ({ ...entry, loading: true }))
        })
      }
      try {
        const grouped: Record<string, Record<string, unknown>[]> = {}
        const settled = await Promise.all(uniqueItems.map(async (source, index) => {
          let entry: { source: LiveSource; rows: Record<string, unknown>[]; error?: string; loading: boolean }
          try {
            let query = client.from(source.table).select(source.columns)
            if (source.orderBy) query = query.order(source.orderBy.column, { ascending: source.orderBy.ascending ?? false })
            const { data, error } = await withTimeout(
              query.limit(25),
              LIVE_QUERY_TIMEOUT_MS,
              `Loading ${source.title} timed out.`,
            )
            entry = { source, rows: (data ?? []) as unknown as Record<string, unknown>[], error: error?.message, loading: false }
          } catch (sourceError) {
            entry = {
              source,
              rows: [],
              error: sourceError instanceof Error ? sourceError.message : 'Authorized records could not be loaded.',
              loading: false,
            }
          }
          if (active && requestSeq === requestSeqRef.current) {
            if (!entry.error) {
              grouped[entry.source.table] = entry.rows
              onRowsLoadedRef.current?.({ ...grouped })
            }
            setResults((current) => {
              const base = current.length === uniqueItems.length
                ? [...current]
                : uniqueItems.map((item) => ({ source: item, rows: [], loading: true }))
              base[index] = entry
              return base
            })
          }
          return entry
        }))
        if (active && requestSeq === requestSeqRef.current) {
          hasLoadedRef.current = true
          setResults(settled)
          if (onRowsLoadedRef.current) {
            const finalGrouped: Record<string, Record<string, unknown>[]> = {}
            for (const entry of settled) {
              if (!entry.error) finalGrouped[entry.source.table] = entry.rows
            }
            onRowsLoadedRef.current(finalGrouped)
          }
        }
      } catch (error) {
        if (active && requestSeq === requestSeqRef.current) {
          setResults(uniqueItems.map((source) => ({ source, rows: [], error: error instanceof Error ? error.message : 'Authorized records could not be loaded.', loading: false })))
        }
      } finally {
        if (active && requestSeq === requestSeqRef.current) {
          setResults((current) => (current.some((entry) => entry.loading) ? current.map((entry) => ({ ...entry, loading: false })) : current))
        }
      }
    }
    void load()
    return () => { active = false }
  }, [uniqueItems, refreshKey, refreshToken])
  if (!uniqueItems.length) return <div className='desk-empty'><strong>No live read endpoint</strong><p>This module has no approved client-readable source. Demo mode is isolated from Supabase.</p></div>
  return <div className='desk-record-stack'>{results.map((result) =>
    <section className='desk-panel' key={`${result.source.table}:${result.source.title}`}>
      <div className='desk-panel-head'><div><h2>{result.source.title}</h2><p>Authenticated query · PostgreSQL RLS applies</p></div><div className='desk-panel-tools'><button type='button' className='desk-refresh' onClick={() => setRefreshKey((key) => key + 1)}>Refresh</button><span className='desk-status'>{result.loading ? (result.rows.length ? 'refreshing' : 'loading') : result.error ? 'unavailable' : String(result.rows.length) + ' rows'}</span></div></div>
      {result.loading && result.rows.length === 0 ? <p className='desk-muted'>Loading records…</p> : result.error ? <div className='desk-inline-error'><strong>Data unavailable</strong><span>{result.error}. Confirm migration deployment and role read permissions.</span><button type='button' className='desk-refresh' onClick={() => setRefreshKey((key) => key + 1)}>Retry</button></div> : result.rows.length === 0 ? <div className='desk-empty'><strong>No visible records</strong><p>RLS returned no records for this account. This does not mean no district records exist.</p></div> : <div className='desk-table-wrap'><table><thead><tr>{onSelectRow && <th>Action</th>}{Object.keys(result.rows[0]).map((column) => <th key={column}>{column.replaceAll('_', ' ')}</th>)}</tr></thead><tbody>{result.rows.map((row, index) => {
        const rowId = typeof row.id === 'string' ? row.id : ''
        const isSelected = Boolean(selectedId && rowId && selectedId === rowId)
        return <tr key={rowId || index} className={isSelected ? 'desk-row-selected' : undefined}>
          {onSelectRow && <td><button type='button' className='desk-row-select' onClick={() => onSelectRow(result.source.table, row)}>{isSelected ? 'Selected' : 'Use ID'}</button></td>}
          {Object.entries(row).map(([key, value]) => <td key={key} title={typeof value === 'string' ? value : undefined}>{key === 'status' && typeof value === 'string' ? <span className='desk-status'>{value.replaceAll('_', ' ')}</span> : formatCellValue(key, value)}</td>)}
        </tr>
      })}</tbody></table></div>}
    </section>,
  )}</div>
}

