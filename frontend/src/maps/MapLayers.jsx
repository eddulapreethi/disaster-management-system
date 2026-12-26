import { GEOJSON_LAYERS, GEOJSON_LAYER_STYLES } from './geoJsonLayers'
import { regionalLayerControlState } from '../services/regionalAnalysisService'

// Simple legend/layer-toggle control shown alongside the Leaflet map.
const RISK_LAYERS = [
  { key: 'high', label: 'High legacy score', color: '#d2452c' },
  { key: 'medium', label: 'Medium legacy score', color: '#d68b1f' },
  { key: 'low', label: 'Low legacy score', color: '#1f9d6b' },
]

export default function MapLayers({
  active,
  onToggle,
  geoActive,
  onGeoToggle,
  geoLoading,
  geoErrors,
  onGeoRetry,
  regionalLayers = {},
  regionalActive = {},
  onRegionalToggle = () => {},
  geoAvailable = true,
  compact = false,
}) {
  const regionalControls = Object.values(regionalLayers).filter(layer => (
    !compact || layer.key !== 'global_alerts'
  ))
  const globalEvents = regionalLayers.global_alerts
  const globalEventControl = globalEvents
    ? regionalLayerControlState(globalEvents, regionalActive.global_alerts)
    : null

  return (
    <div>
      {compact && (
        <fieldset className="gis-layer-controls">
          <legend>Visible map layers</legend>
          <div className="map-layers" aria-label="Map layer filters">
            {RISK_LAYERS.map(layer => (
              <label key={layer.key} className="map-layer-item">
                <input type="checkbox" checked={active[layer.key]} onChange={() => onToggle(layer.key)} />
                <span className="dot" style={{ background: layer.color }} />
                {layer.label}
              </label>
            ))}
            {globalEvents && (
              <label className="map-layer-item">
                <input
                  type="checkbox"
                  checked={globalEventControl.checked}
                  disabled={globalEventControl.disabled}
                  onChange={() => onRegionalToggle('global_alerts')}
                />
                <span className="dot" style={{ background: '#fb923c' }} />
                Global GDACS and USGS events
              </label>
            )}
          </div>
          <p className="explain">Saved score markers are historical and unverified; provider events are source records, not local authority warnings.</p>
          {globalEvents && (
            <p className="explain" role="status">
              {globalEvents.loading ? 'Loading global event feeds…' : `${globalEvents.status || 'NOT_CHECKED'} · ${globalEvents.records?.length || 0} event coordinates`}
            </p>
          )}
        </fieldset>
      )}
      <details className="detailbox" open={!compact}>
        <summary>{compact ? 'Advanced layers and source details' : 'Map layers and source details'}</summary>
        {!compact && (
          <>
            <div className="map-layers" aria-label="Saved legacy score marker filters">
              {RISK_LAYERS.map(layer => (
                <label key={layer.key} className="map-layer-item">
                  <input type="checkbox" checked={active[layer.key]} onChange={() => onToggle(layer.key)} />
                  <span className="dot" style={{ background: layer.color }} />
                  {layer.label}
                </label>
              ))}
            </div>
            <p className="explain">Saved score markers are historical and unverified; they do not show current hazard conditions.</p>
          </>
        )}
      <fieldset className="gis-layer-controls">
        <legend>Reference GIS layers · Kochi study area only · not flood predictions</legend>
        <div className="gis-layer-list">
          {GEOJSON_LAYERS.map(layer => (
            <div className="gis-layer-row" key={layer.key}>
              <label className="map-layer-item">
                <input
                  type="checkbox"
                  checked={Boolean(geoAvailable && geoActive[layer.key])}
                  disabled={!geoAvailable}
                  onChange={() => onGeoToggle(layer.key)}
                />
                <span className="dot" style={{ background: GEOJSON_LAYER_STYLES[layer.key].color }} />
                {layer.label}
                {layer.heavy && <span className="gis-layer-heavy"> (load on demand)</span>}
              </label>
              {geoLoading[layer.key] && <span role="status">Loading…</span>}
              {geoErrors[layer.key] && (
                <div className="gis-layer-error" role="alert">
                  <span>{geoErrors[layer.key]}</span>
                  <button type="button" onClick={() => onGeoRetry(layer.key)}>Retry</button>
                </div>
              )}
            </div>
          ))}
        </div>
        <p className="gis-layer-attribution">
          Recorded sources: © OpenStreetMap contributors (ODbL) for OSM-derived layers; HydroSHEDS for watersheds.
          Confirm applicable terms before redistribution. These layers are reference geography only.
        </p>
        {!geoAvailable && (
          <p className="explain" role="status">Kochi-only reference layers are disabled until a selected point falls within their configured study-area extent.</p>
        )}
      </fieldset>
      <fieldset className="gis-layer-controls">
        <legend>Regional information layers</legend>
        <div className="gis-layer-list">
          {regionalControls.map(layer => {
            const control = regionalLayerControlState(layer, regionalActive[layer.key])
            return (
              <div className="gis-layer-row" key={layer.key}>
                <label className="map-layer-item">
                  <input
                    type="checkbox"
                    checked={control.checked}
                    disabled={control.disabled}
                    onChange={() => onRegionalToggle(layer.key)}
                  />
                  {layer.legendColor && (
                    <span className="dot" style={{ background: layer.legendColor }} />
                  )}
                  {layer.label}
                </label>
                <span className="explain">
                  {layer.loading ? 'Loading…' : layer.status || 'NOT_CHECKED'}
                  {layer.observedAt ? ` · ${layer.observedAt}` : ''}
                </span>
                {layer.error && <div className="gis-layer-error" role="alert">{layer.error}</div>}
                {layer.attribution && <small className="gis-layer-attribution">{layer.attribution}</small>}
              </div>
            )
          })}
        </div>
        <p className="explain">
          Historical EM-DAT data is available only as country aggregates in this application; it has no regional event-point layer.
          The separate USGS event page provides a bounded map-viewport query; the global overview has no hazard boundary overlay.
        </p>
      </fieldset>
      </details>
    </div>
  )
}
