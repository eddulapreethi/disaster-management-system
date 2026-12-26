import { useCallback, useEffect, useState } from 'react'
import WeatherCard from '../components/WeatherCard'
import LocationCoverage from '../components/LocationCoverage'
import EnvironmentalDataSummary from '../components/EnvironmentalDataSummary'
import EnvironmentalEvidenceAssessment from '../components/EnvironmentalEvidenceAssessment'
import SatelliteSceneCard from '../components/SatelliteSceneCard'
import SatelliteObservationCard from '../components/SatelliteObservationCard'
import RiverForecastCard from '../components/RiverForecastCard'
import LocationSearchField from '../components/LocationSearchField'
import { useSelectedLocation } from '../services/LocationContext'
import { environmentalEvidenceForLocation } from '../services/environmentalEvidenceService'
import { fetchPredictionReadiness } from '../services/predictionService'

export default function RiskPrediction() {
  const { selectedLocation, setSelectedLocation } = useSelectedLocation()
  const [readiness, setReadiness] = useState(null)
  const [readinessLoading, setReadinessLoading] = useState(true)
  const [readinessError, setReadinessError] = useState('')
  const [refreshVersion, setRefreshVersion] = useState(0)
  const [evidence, setEvidence] = useState({
    weather: { status: 'NOT_REQUESTED' },
    river: { status: 'NOT_REQUESTED' },
    satellite: { status: 'NOT_REQUESTED' },
  })
  const updateWeatherEvidence = useCallback(value => {
    setEvidence(current => ({ ...current, weather: value }))
  }, [])
  const updateRiverEvidence = useCallback(value => {
    setEvidence(current => ({ ...current, river: value }))
  }, [])
  const updateSatelliteEvidence = useCallback(value => {
    setEvidence(current => ({ ...current, satellite: value }))
  }, [])
  const visibleEvidence = environmentalEvidenceForLocation(evidence, selectedLocation)

  useEffect(() => {
    const status = selectedLocation ? 'LOADING' : 'NOT_REQUESTED'
    setEvidence({
      weather: { status },
      river: { status },
      satellite: { status },
    })
  }, [selectedLocation?.latitude, selectedLocation?.longitude])

  useEffect(() => {
    const controller = new AbortController()
    setReadiness(null)
    setReadinessLoading(true)
    setReadinessError('')
    fetchPredictionReadiness({ signal: controller.signal })
      .then(data => {
        if (!controller.signal.aborted) setReadiness(data)
      })
      .catch(error => {
        if (!controller.signal.aborted) {
          setReadinessError(error.status === 503
            ? 'The prediction-readiness service is temporarily unavailable. No flood prediction is available.'
            : error.message || 'Flood-prediction readiness could not be loaded.')
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setReadinessLoading(false)
      })
    return () => controller.abort()
  }, [refreshVersion])

  return (
    <div>
      <h2 className="title">Risk prediction</h2>
      <p className="sub">This page reports backend prediction readiness and shows weather and hydrology observations separately. It does not calculate a flood probability or issue warnings.</p>
      <div className="twocol">
        <div className="card">
          <div className="sectitle">Selected location</div>
          <LocationSearchField value={selectedLocation} onChange={location => {
            setSelectedLocation(location)
          }} label="Search for a city or place" />

          <div style={{ marginTop: '.9rem' }} className="formgrid">
            <div className="kv"><span>Selected place</span><span>{selectedLocation?.display_name || 'No location selected'}</span></div>
            <div className="kv"><span>Latitude</span><span>{selectedLocation ? selectedLocation.latitude.toFixed(5) : '—'}</span></div>
            <div className="kv"><span>Longitude</span><span>{selectedLocation ? selectedLocation.longitude.toFixed(5) : '—'}</span></div>
            <div className="kv"><span>Country</span><span>{selectedLocation?.country || 'Not identified for this selection'}</span></div>
          </div>
          <div style={{ marginTop: '.9rem' }}>
            <LocationCoverage location={selectedLocation} />
          </div>

          <p className="explain">The 20 model inputs are not shown as sliders: their units and data sources are not validated, so manually selected values would not be meaningful model features.</p>
          <button
            className="btn-outline"
            type="button"
            onClick={() => setRefreshVersion(version => version + 1)}
            disabled={readinessLoading}
          >
            {readinessLoading ? 'Checking prediction readiness…' : 'Refresh prediction status'}
          </button>
        </div>

        <div>
          <div style={{ marginTop: '1rem' }}>
            {selectedLocation
              ? <WeatherCard location={selectedLocation} includeForecast onEvidenceChange={updateWeatherEvidence} />
              : <div className="card explain">Select a place to view its current weather.</div>}
          </div>
          <div style={{ marginTop: '1rem' }}>
            <RiverForecastCard location={selectedLocation} onEvidenceChange={updateRiverEvidence} />
          </div>
          <div style={{ marginTop: '1rem' }}>
            <SatelliteObservationCard
              key={selectedLocation ? `${selectedLocation.latitude}:${selectedLocation.longitude}` : 'no-location'}
              location={selectedLocation}
              onEvidenceChange={updateSatelliteEvidence}
            />
          </div>
          <div style={{ marginTop: '1rem' }}>
            <EnvironmentalEvidenceAssessment evidence={visibleEvidence} />
          </div>
          <section className="card" aria-label="Flood prediction readiness">
            <div className="sectitle">DisasterGuard ML flood prediction readiness</div>
            {readinessLoading && <p role="status">Checking model, feature, and training-data readiness…</p>}
            {readinessError && (
              <p className="error" role="alert">
                Prediction status is unavailable: {readinessError}
              </p>
            )}
            {readiness && (
              <>
                <p className={`pill ${readiness.prediction.status === 'READY' ? 'low' : 'med'}`} role="status">
                  Flood prediction: {readiness.prediction.status}
                </p>
                <p className="explain">
                  {readiness.prediction.status === 'NOT_READY'
                    ? 'Flood prediction is currently unavailable because the validated training and evaluation evidence is incomplete.'
                    : readiness.prediction.message}
                </p>
                <p className="explain">No flood category or probability is calculated. Weather and hydrology observations remain separate from model readiness.</p>
                <details>
                  <summary>Readiness components and blockers</summary>
                  <div className="formgrid" style={{ marginTop: '.75rem' }}>
                    <div className="kv"><span>Model</span><span>{readiness.ml_model.status}</span></div>
                    <div className="kv"><span>Features</span><span>{readiness.features.status}</span></div>
                    <div className="kv"><span>Runtime feature builder</span><span>{readiness.features.runtime_builder_status}</span></div>
                    <div className="kv"><span>Training data</span><span>{readiness.flood_training_data.status}</span></div>
                    <div className="kv"><span>Readiness checked</span><span>{readiness.checked_at || 'Time unavailable'}</span></div>
                  </div>
                  <p className="explain">
                    Missing files refer to the validated training package. Existing raw exports are not treated as labels or features until their source, quality, time/location mapping, licensing, and observation coverage are verified.
                  </p>
                  {readiness.flood_training_data.target_definition && (
                    <p className="explain">Proposed target: {readiness.flood_training_data.target_definition}</p>
                  )}
                  {readiness.flood_training_data.missing_evidence?.length > 0 && (
                    <div>
                      <strong>Missing training evidence</strong>
                      <ul>
                        {readiness.flood_training_data.missing_evidence.map(key => {
                          const file = readiness.flood_training_data.files?.[key]
                          return <li key={key}>{key}{file?.path ? ` — ${file.path}` : ''}</li>
                        })}
                      </ul>
                    </div>
                  )}
                  {readiness.flood_training_data.blocking_requirements?.length > 0 && (
                    <div>
                      <strong>Blocking requirements</strong>
                      <ul>
                        {readiness.flood_training_data.blocking_requirements.map(key => (
                          <li key={key}>{readiness.flood_training_data.requirements?.[key]?.details || key}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </details>
              </>
            )}
          </section>
          <div style={{ marginTop: '1rem' }}>
            <EnvironmentalDataSummary location={selectedLocation} />
          </div>
          <div style={{ marginTop: '1rem' }}>
            <SatelliteSceneCard
              key={selectedLocation ? `${selectedLocation.latitude}:${selectedLocation.longitude}` : 'no-location'}
              location={selectedLocation}
            />
          </div>
        </div>
      </div>
    </div>
  )
}
