import { useEffect, useState } from 'react'
import { MapContainer, TileLayer, Circle, CircleMarker, GeoJSON, Popup, Rectangle, Tooltip, useMap, useMapEvents } from 'react-leaflet'
import { apiGet } from '../services/api'
import { riskBand, riskColor } from '../services/stationData'
import MapLayers from './MapLayers'
import { illustrativeMarkerRadius } from '../digitalTwin/scenarioEngine'
import {
  GEOJSON_LAYERS,
  GEOJSON_LAYER_STYLES,
  INITIAL_GEOJSON_VISIBILITY,
  parseGeoJsonFeatureCollection,
} from './geoJsonLayers'

const KOCHI_STUDY_BOUNDS = [[9.8, 76.0], [10.1, 76.5]]
const WORLD_VIEW = [20, 0]

function FitKochiStudyBounds({ enabled }) {
  const map = useMap()

  useEffect(() => {
    if (enabled) {
      map.fitBounds(KOCHI_STUDY_BOUNDS, { padding: [20, 20] })
    }
  }, [enabled, map])

  return null
}

function FitSelectionBounds({ bounds, enabled }) {
  const map = useMap()

  useEffect(() => {
    if (enabled && bounds) {
      map.fitBounds(bounds, { padding: [20, 20] })
    }
  }, [bounds, enabled, map])

  return null
}

function FollowSelectedLocation({ location, enabled, scopeType }) {
  const map = useMap()

  useEffect(() => {
    if (enabled && location) {
      const zoom = scopeType === 'country' ? 4 : scopeType === 'administrative_area' ? 6 : 8
      map.setView([location.latitude, location.longitude], zoom)
    }
  }, [enabled, location?.latitude, location?.longitude, map, scopeType])

  return null
}

function MapPointSelector({ enabled, bounds, onSelect, allowAnyLocation = false }) {
  useMapEvents({
    click(event) {
      if (!enabled || typeof onSelect !== 'function') return
      const { lat, lng } = event.latlng
      const withinBounds = bounds && (
        lat >= bounds[0][0]
        && lat <= bounds[1][0]
        && lng >= bounds[0][1]
        && lng <= bounds[1][1]
      )
      if (allowAnyLocation || withinBounds) {
        onSelect({ latitude: lat, longitude: lng })
      }
    },
  })

  return null
}

function validPoint(latitude, longitude) {
  return Number.isFinite(latitude)
    && latitude >= -90
    && latitude <= 90
    && Number.isFinite(longitude)
    && longitude >= -180
    && longitude <= 180
}

function observationLabel(record) {
  const measurements = Object.entries(record.values || {})
    .filter(([, value]) => value != null)
    .map(([name, value]) => `${name}: ${value}${record.units?.[name] ? ` ${record.units[name]}` : ''}`)
  return measurements.length ? measurements.join(' · ') : 'Measurements unavailable'
}

export default function RiskMap({
  points = [],
  selected = null,
  onSelect = () => {},
  simulationFrame = null,
  comparisonFrame = null,
  simulationCenter = null,
  selectionBounds = null,
  onSimulationCenterChange,
  locationSelectionMode = false,
  location = null,
  onLocationSelect,
  regionalLayers = {},
  locationScope = null,
  compactLayers = false,
  onAlertSelect = () => {},
}) {
  const [active, setActive] = useState({ high: true, medium: true, low: true })
  const [regionalActive, setRegionalActive] = useState({
    weather: true,
    stored_weather: true,
    hydrology: true,
    earthquakes: true,
    satellite: true,
    global_alerts: true,
  })
  const [geoActive, setGeoActive] = useState(() => ({ ...INITIAL_GEOJSON_VISIBILITY }))
  const [geoData, setGeoData] = useState({})
  const [geoLoading, setGeoLoading] = useState({})
  const [geoErrors, setGeoErrors] = useState({})
  const toggle = key => setActive(a => ({ ...a, [key]: !a[key] }))
  const toggleRegional = key => setRegionalActive(current => ({ ...current, [key]: !current[key] }))
  const visible = points.filter(point => active[riskBand(point.risk)])
  const geoAvailable = Boolean(location) && (
    location.latitude >= KOCHI_STUDY_BOUNDS[0][0]
    && location.latitude <= KOCHI_STUDY_BOUNDS[1][0]
    && location.longitude >= KOCHI_STUDY_BOUNDS[0][1]
    && location.longitude <= KOCHI_STUDY_BOUNDS[1][1]
  )
  const anyGeoLayerActive = geoAvailable && GEOJSON_LAYERS.some(layer => geoActive[layer.key])
  const isSimulationMap = Boolean(onSimulationCenterChange)
  const hasLocationSelection = typeof onLocationSelect === 'function'
  const isLocationSelector = locationSelectionMode && hasLocationSelection
  const center = simulationCenter
    ? [simulationCenter.latitude, simulationCenter.longitude]
    : (locationSelectionMode || hasLocationSelection) && location
      ? [location.latitude, location.longitude]
      : locationSelectionMode || hasLocationSelection
        ? WORLD_VIEW
        : [22.5, 80]

  useEffect(() => {
    if (!geoAvailable) setGeoActive({ ...INITIAL_GEOJSON_VISIBILITY })
  }, [geoAvailable])

  const loadGeoLayer = key => {
    if (geoData[key] || geoLoading[key]) return
    setGeoLoading(current => ({ ...current, [key]: true }))
    setGeoErrors(current => ({ ...current, [key]: '' }))
    apiGet(`/gis/layers/${key}`, { timeoutMs: 60000 })
      .then(parseGeoJsonFeatureCollection)
      .then(data => setGeoData(current => ({ ...current, [key]: data })))
      .catch(error => {
        setGeoErrors(current => ({
          ...current,
          [key]: error.message || 'Could not load this reference GIS layer.',
        }))
      })
      .finally(() => setGeoLoading(current => ({ ...current, [key]: false })))
  }

  const toggleGeoLayer = key => {
    if (!geoAvailable) return
    const enabled = !geoActive[key]
    setGeoActive(current => ({ ...current, [key]: enabled }))
    if (enabled) loadGeoLayer(key)
  }

  return (
    <div className="card">
      {!isLocationSelector && <MapLayers
        active={active}
        onToggle={toggle}
        geoActive={geoActive}
        onGeoToggle={toggleGeoLayer}
        geoLoading={geoLoading}
        geoErrors={geoErrors}
        onGeoRetry={loadGeoLayer}
        regionalLayers={regionalLayers}
        regionalActive={regionalActive}
        onRegionalToggle={toggleRegional}
        geoAvailable={geoAvailable}
        compact={compactLayers}
      />}
      <MapContainer
        center={center}
        zoom={isSimulationMap ? 8 : (locationSelectionMode || hasLocationSelection) ? (location
          ? (locationScope?.type === 'country' ? 4 : locationScope?.type === 'administrative_area' ? 6 : 8)
          : 2) : 4.3}
        scrollWheelZoom={true}
        className="leaflet-map"
      >
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        <FitKochiStudyBounds enabled={!isSimulationMap && (!hasLocationSelection || !location) && anyGeoLayerActive} />
        <FitSelectionBounds bounds={selectionBounds} enabled={isSimulationMap} />
        <FollowSelectedLocation
          location={location}
          enabled={hasLocationSelection && Boolean(location)}
          scopeType={locationScope?.type}
        />
        <MapPointSelector
          enabled={isSimulationMap || hasLocationSelection}
          bounds={isSimulationMap ? selectionBounds : null}
          onSelect={hasLocationSelection ? onLocationSelect : onSimulationCenterChange}
          allowAnyLocation={hasLocationSelection}
        />
        {hasLocationSelection && location && (
          <CircleMarker
            center={[location.latitude, location.longitude]}
            radius={8}
            pathOptions={{ color: '#0e7c8c', fillColor: '#37c2d1', fillOpacity: 0.8, weight: 2 }}
          >
            <Tooltip direction="top">Selected coordinates — not a gauge or hazard location</Tooltip>
          </CircleMarker>
        )}
        {hasLocationSelection && location && ['city', 'point'].includes(locationScope?.type) && (
          <Circle
            center={[location.latitude, location.longitude]}
            radius={25000}
            pathOptions={{ color: '#0e7c8c', fillOpacity: 0.02, weight: 1.5, dashArray: '5 4' }}
          >
            <Tooltip direction="top">25 km source-event search radius — not a city or hazard boundary</Tooltip>
          </Circle>
        )}
        {GEOJSON_LAYERS.map(layer => (
          geoAvailable && geoActive[layer.key] && geoData[layer.key] && (
            <GeoJSON
              key={layer.key}
              data={geoData[layer.key]}
              style={GEOJSON_LAYER_STYLES[layer.key]}
            />
          )
        ))}
        {regionalLayers.earthquakes?.bounds && (
          (regionalLayers.earthquakes.bounds.west <= regionalLayers.earthquakes.bounds.east
            ? [regionalLayers.earthquakes.bounds]
            : [
                {
                  ...regionalLayers.earthquakes.bounds,
                  east: 180,
                },
                {
                  ...regionalLayers.earthquakes.bounds,
                  west: -180,
                },
              ]
          ).map((bounds, index) => (
            <Rectangle
              key={`earthquake-query-area-${index}`}
              bounds={[[bounds.south, bounds.west], [bounds.north, bounds.east]]}
              pathOptions={{ color: '#f97316', weight: 1.5, fillOpacity: 0.02, dashArray: '5 4' }}
            >
              <Tooltip direction="top">Selected USGS query area — not a hazard zone</Tooltip>
            </Rectangle>
          ))
        )}
        {regionalActive.weather && regionalLayers.weather?.available && validPoint(
          regionalLayers.weather.record?.latitude,
          regionalLayers.weather.record?.longitude,
        ) && (
          <CircleMarker
            key="regional-current-weather"
            center={[regionalLayers.weather.record.latitude, regionalLayers.weather.record.longitude]}
            radius={8}
            pathOptions={{ color: '#2563eb', fillColor: '#60a5fa', fillOpacity: 0.8, weight: 2 }}
          >
            <Tooltip direction="top">
              {`Open-Meteo current provider estimate · ${regionalLayers.weather.status} · observed ${regionalLayers.weather.record.observationTime || 'time unavailable'} · fetched ${regionalLayers.weather.record.fetchedAt || 'time unavailable'}`}
            </Tooltip>
          </CircleMarker>
        )}
        {regionalActive.stored_weather && regionalLayers.stored_weather?.available
          && (regionalLayers.stored_weather.records || []).filter(record => validPoint(record.latitude, record.longitude)).map(record => (
            <CircleMarker
              key={`stored-weather-${record.record_id}`}
              center={[record.latitude, record.longitude]}
              radius={6}
              pathOptions={{ color: '#1d4ed8', fillColor: '#93c5fd', fillOpacity: 0.65, weight: 1 }}
            >
              <Tooltip direction="top">
                {`Stored model-derived weather · ${record.freshness_status} · ${record.observation_time || 'time unavailable'} · ${observationLabel(record)}`}
              </Tooltip>
            </CircleMarker>
          ))}
        {regionalActive.hydrology && regionalLayers.hydrology?.available
          && (regionalLayers.hydrology.records || []).filter(record => validPoint(record.latitude, record.longitude)).map(record => (
            <CircleMarker
              key={`hydrology-${record.category}-${record.record_id}`}
              center={[record.latitude, record.longitude]}
              radius={7}
              pathOptions={{ color: '#0f766e', fillColor: '#2dd4bf', fillOpacity: 0.75, weight: 2 }}
            >
              <Tooltip direction="top">
                {`${record.geographic_metadata?.name || 'Hydrological station'} · ${record.freshness_status} · observed ${record.observation_time || 'time unavailable'} · ${observationLabel(record)} · source NWDP/NWIC CWC`}
              </Tooltip>
            </CircleMarker>
          ))}
        {regionalActive.earthquakes && regionalLayers.earthquakes?.available
          && (regionalLayers.earthquakes.events || []).filter(event => validPoint(event.latitude, event.longitude)).map(event => (
            <CircleMarker
              key={`earthquake-${event.id}`}
              center={[event.latitude, event.longitude]}
              radius={6}
              pathOptions={{ color: '#7c2d12', fillColor: '#f97316', fillOpacity: 0.8, weight: 2 }}
            >
              <Tooltip direction="top">
                {`${event.title || event.place || `USGS event ${event.id}`} · magnitude ${event.magnitude ?? 'unavailable'} · event ${event.eventTime?.toISOString?.() || 'time unavailable'} · retrieved ${event.retrievalTime?.toISOString?.() || 'time unavailable'} · ${event.attribution || 'USGS ComCat'}`}
              </Tooltip>
            </CircleMarker>
          ))}
        {regionalActive.global_alerts && regionalLayers.global_alerts?.available
          && (regionalLayers.global_alerts.records || []).filter(event => validPoint(event.latitude, event.longitude)).map(event => (
            <CircleMarker
              key={event.id}
              center={[event.latitude, event.longitude]}
              radius={event.source === 'USGS' ? 6 : 8}
              pathOptions={{
                color: event.source === 'USGS' ? '#7c2d12' : '#9a3412',
                fillColor: event.source === 'USGS' ? '#f97316' : '#fb923c',
                fillOpacity: 0.82,
                weight: 2,
              }}
              eventHandlers={{ click: () => onAlertSelect(event) }}
            >
              <Popup>
                <strong>{event.title}</strong>
                <div>{event.source} · {event.hazard_type || 'event'}</div>
                <div>{event.location || event.country || 'Location unavailable'}</div>
                <div>Event time: {event.event_time || 'Unavailable'}</div>
                <div>Source alert level: {event.source_alert_level || 'Not supplied'}</div>
                {event.source_url && (
                  <a href={event.source_url} target="_blank" rel="noreferrer">Open source event</a>
                )}
              </Popup>
            </CircleMarker>
          ))}
        {regionalActive.satellite && regionalLayers.satellite?.available
          && (regionalLayers.satellite.features || []).filter(feature => feature?.geometry).map(feature => (
            <GeoJSON
              key={`satellite-${feature.id}`}
              data={feature}
              style={{ color: '#7c3aed', weight: 2, fillColor: '#a78bfa', fillOpacity: 0.12, dashArray: '4 3' }}
              onEachFeature={(item, layer) => {
                const properties = item.properties || {}
                layer.bindTooltip(
                  `Copernicus Catalog item ${item.id || 'ID unavailable'} · acquired ${properties.datetime || properties.acquisition_time || 'time unavailable'}`,
                )
              }}
            />
          ))}
        {simulationFrame && simulationCenter && (
          <CircleMarker
            center={center}
            radius={illustrativeMarkerRadius(simulationFrame)}
            pathOptions={{
              color: '#8b5cf6',
              fillColor: '#a78bfa',
              fillOpacity: 0.22,
              weight: 3,
              dashArray: '5 4',
            }}
          >
            <Tooltip direction="top" permanent>
              Illustrative scenario symbol — not water spread
            </Tooltip>
          </CircleMarker>
        )}
        {comparisonFrame && simulationCenter && (
          <CircleMarker
            center={center}
            radius={illustrativeMarkerRadius(comparisonFrame) + 10}
            pathOptions={{
              color: '#e879f9',
              fillColor: '#e879f9',
              fillOpacity: 0.05,
              weight: 2,
              dashArray: '2 5',
            }}
          >
            <Tooltip direction="bottom" permanent>
              Comparison scenario symbol — not water spread
            </Tooltip>
          </CircleMarker>
        )}
        {!isLocationSelector && visible.map(point => (
          <CircleMarker
            key={point.id}
            center={[point.lat, point.lng]}
            radius={point.id === selected?.id ? 12 : 9}
            pathOptions={{ color: riskColor(point.risk), fillColor: riskColor(point.risk), fillOpacity: 0.75, weight: 2 }}
            eventHandlers={{ click: () => onSelect(point) }}
          >
            <Tooltip direction="top">{point.name} — saved, unverified legacy score {point.risk}; not current hazard monitoring</Tooltip>
          </CircleMarker>
        ))}
      </MapContainer>
    </div>
  )
}
