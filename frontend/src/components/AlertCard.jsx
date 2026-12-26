import { alertLocation, alertTimestamp } from '../services/alertPresentation'

export default function AlertCard({ alert, onAcknowledge, onResolve, disabled = false }) {
  const severe = alert.severity === 'high' || alert.severity === 'critical'
  const userNote = alert.source === 'User-created informational update'
  return (
    <div className={`alert-card ${severe ? 'high' : 'medium'}`}>
      <div className="alert-card-top">
        <span className="pill">Informational update</span>
        <span className={`pill ${severe ? 'high' : 'med'}`}>
          {userNote ? 'Category: information' : `Estimate severity: ${alert.severity}`}
        </span>
        <span className="pill">Status: {alert.status}</span>
        <span className="alert-card-region">{alert.disaster_type} · {alertLocation(alert)}</span>
      </div>
      <h3>{alert.title}</h3>
      <p className="alert-card-msg">{alert.message}</p>
      <div className="alert-card-time">Created {alertTimestamp(alert)} · Updated {alertTimestamp(alert, 'updated_at')}</div>
      <p className="explain">
        Source: {alert.source || 'DisasterGuard saved application estimate'}.
        {alert.acknowledged_at && ` Acknowledged ${alertTimestamp(alert, 'acknowledged_at')}.`}
        {alert.resolved_at && ` Resolved ${alertTimestamp(alert, 'resolved_at')}.`}
      </p>
      <p className="explain">In-app informational record only; not live hazard monitoring, an official warning, or an external notification.</p>
      {alert.status !== 'resolved' && (
        <div className="alert-card-actions">
          {alert.status === 'active' && (
            <button type="button" className="btn-outline" disabled={disabled} onClick={() => onAcknowledge?.(alert)}>
              Acknowledge
            </button>
          )}
          <button type="button" className="btn-outline" disabled={disabled} onClick={() => onResolve?.(alert)}>
            Resolve
          </button>
        </div>
      )}
    </div>
  )
}
