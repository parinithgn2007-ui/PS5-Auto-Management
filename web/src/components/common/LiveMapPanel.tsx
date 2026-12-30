import { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'

export interface MapPoint {
  lat: number
  lon: number
  label?: string
}

export interface MapStand {
  id: string
  name: string
  code: string
  latitude: number
  longitude: number
}

const SHIVAMOGGA_CENTER: [number, number] = [13.9299, 75.5681]

function circleMarkerIcon(color: string, label: string) {
  return L.divIcon({
    className: 'ps5-map-pin-wrap',
    html: `<span class="ps5-map-pin" style="background:${color}">${label}</span>`,
    iconSize: [26, 26],
    iconAnchor: [13, 13],
  })
}

export function LiveMapPanel({
  title = 'Shivamogga live map',
  subtitle = 'OpenStreetMap view · authoritative road distance and >10 km validation are evaluated by the backend',
  pickup,
  dropoff,
  driverLocation,
  stands = [],
  pickTarget = null,
  onPickPoint,
  onSelectStand,
}: {
  title?: string
  subtitle?: string
  pickup?: MapPoint | null
  dropoff?: MapPoint | null
  driverLocation?: (MapPoint & { observedAt?: string }) | null
  stands?: MapStand[]
  pickTarget?: 'pickup' | 'dropoff' | null
  onPickPoint?: (target: 'pickup' | 'dropoff', lat: number, lon: number) => void
  onSelectStand?: (standId: string) => void
}) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<L.Map | null>(null)
  const layerGroupRef = useRef<L.LayerGroup | null>(null)
  const pickRef = useRef<{ pickTarget: 'pickup' | 'dropoff' | null; onPickPoint?: (target: 'pickup' | 'dropoff', lat: number, lon: number) => void }>({
    pickTarget,
    onPickPoint,
  })
  useEffect(() => {
    pickRef.current = { pickTarget, onPickPoint }
  }, [pickTarget, onPickPoint])

  useEffect(() => {
    const el = containerRef.current
    if (!el || mapRef.current) return
    const map = L.map(el, { center: SHIVAMOGGA_CENTER, zoom: 13, attributionControl: true })
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map)
    const group = L.layerGroup().addTo(map)
    map.on('click', (event: L.LeafletMouseEvent) => {
      const { pickTarget: target, onPickPoint: cb } = pickRef.current
      if (target && cb) cb(target, Number(event.latlng.lat.toFixed(6)), Number(event.latlng.lng.toFixed(6)))
    })
    mapRef.current = map
    layerGroupRef.current = group
    return () => {
      map.remove()
      mapRef.current = null
      layerGroupRef.current = null
    }
  }, [])

  useEffect(() => {
    const map = mapRef.current
    const group = layerGroupRef.current
    if (!map || !group) return
    group.clearLayers()

    const bounds: [number, number][] = []

    for (const stand of stands) {
      const marker = L.marker([stand.latitude, stand.longitude], { icon: circleMarkerIcon('#355c7d', 'S') })
      marker.bindTooltip(`${stand.name} (${stand.code})`)
      if (onSelectStand) {
        marker.on('click', () => onSelectStand(stand.id))
      }
      marker.addTo(group)
      bounds.push([stand.latitude, stand.longitude])
    }

    if (pickup && Number.isFinite(pickup.lat) && Number.isFinite(pickup.lon)) {
      L.marker([pickup.lat, pickup.lon], { icon: circleMarkerIcon('#17694f', 'P') })
        .bindTooltip(pickup.label ? `Pickup: ${pickup.label}` : 'Pickup')
        .addTo(group)
      bounds.push([pickup.lat, pickup.lon])
    }

    if (dropoff && Number.isFinite(dropoff.lat) && Number.isFinite(dropoff.lon)) {
      L.marker([dropoff.lat, dropoff.lon], { icon: circleMarkerIcon('#b85d19', 'D') })
        .bindTooltip(dropoff.label ? `Destination: ${dropoff.label}` : 'Destination')
        .addTo(group)
      bounds.push([dropoff.lat, dropoff.lon])
    }

    if (pickup && dropoff && Number.isFinite(pickup.lat) && Number.isFinite(dropoff.lat)) {
      L.polyline([[pickup.lat, pickup.lon], [dropoff.lat, dropoff.lon]], {
        color: '#17694f',
        weight: 3,
        dashArray: '6 6',
        opacity: 0.75,
      }).addTo(group)
    }

    if (driverLocation && Number.isFinite(driverLocation.lat) && Number.isFinite(driverLocation.lon)) {
      const observedLabel = driverLocation.label
        ? driverLocation.label
        : driverLocation.observedAt
          ? `Driver GPS (${new Date(driverLocation.observedAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })})`
          : 'Driver GPS'
      L.marker([driverLocation.lat, driverLocation.lon], { icon: circleMarkerIcon('#1d67b1', 'A') })
        .bindTooltip(observedLabel)
        .addTo(group)
      bounds.push([driverLocation.lat, driverLocation.lon])
    }

    if (bounds.length === 1) {
      map.setView(bounds[0], 15)
    } else if (bounds.length > 1) {
      map.fitBounds(bounds, { padding: [32, 32], maxZoom: 15 })
    }
  }, [pickup, dropoff, driverLocation, stands, onSelectStand])

  return (
    <section className='desk-panel' aria-label={title}>
      <div className='desk-panel-head'>
        <div>
          <h2>{title}</h2>
          <p>{subtitle}</p>
        </div>
        {pickTarget && <span className='desk-status'>Click map to set {pickTarget}</span>}
      </div>
      <div ref={containerRef} className='ps5-map-canvas' />
      <div className='ps5-map-legend'>
        <span><i style={{ background: '#17694f' }} />Pickup (P)</span>
        <span><i style={{ background: '#b85d19' }} />Destination (D)</span>
        <span><i style={{ background: '#1d67b1' }} />Driver (A)</span>
        <span><i style={{ background: '#355c7d' }} />Auto Stand (S)</span>
      </div>
    </section>
  )
}
