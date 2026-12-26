import { useEffect, useMemo, useState } from 'react'
import { apiDelete, apiGet, apiPatch, apiPost } from '../services/api'
import { filterResources } from '../services/resourcePresentation'

const EMPTY_RESOURCE = {
  name: '', resource_type: 'water', quantity: '', unit: 'litres', latitude: '', longitude: '', status: 'available',
}
const EMPTY_DEMAND = {
  resource_type: 'water', quantity: '', unit: 'litres', latitude: '', longitude: '', priority_score: 50,
}

export default function ResourceAllocation() {
  const [resources, setResources] = useState([])
  const [resourceForm, setResourceForm] = useState(EMPTY_RESOURCE)
  const [demand, setDemand] = useState(EMPTY_DEMAND)
  const [plan, setPlan] = useState(null)
  const [editingResourceId, setEditingResourceId] = useState(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [fieldErrors, setFieldErrors] = useState({})
  const [resourceSearch, setResourceSearch] = useState('')
  const [resourceTypeFilter, setResourceTypeFilter] = useState('all')
  const [resourceStatusFilter, setResourceStatusFilter] = useState('all')

  const resourceTypes = useMemo(
    () => [...new Set(resources.map(resource => resource.resource_type))].sort((a, b) => a.localeCompare(b)),
    [resources],
  )
  const visibleResources = useMemo(
    () => filterResources(resources, {
      query: resourceSearch,
      type: resourceTypeFilter,
      status: resourceStatusFilter,
    }),
    [resources, resourceSearch, resourceTypeFilter, resourceStatusFilter],
  )

  function showCoordinateError(field, minimum, maximum, event) {
    const input = event.currentTarget
    let message = ''
    if (input.validity.badInput) message = 'Enter a valid number.'
    else if (input.validity.valueMissing) message = 'This coordinate is required.'
    else if (!input.validity.valid) message = `Enter a coordinate between ${minimum} and ${maximum}.`
    setFieldErrors(current => ({ ...current, [field]: message }))
  }

  function clearFieldError(field) {
    setFieldErrors(current => ({ ...current, [field]: '' }))
  }

  async function refreshResources() {
    const rows = await apiGet('/resources')
    setResources(rows)
  }

  useEffect(() => {
    let active = true
    apiGet('/resources')
      .then(rows => { if (active) setResources(rows) })
      .catch(requestError => { if (active) setError(requestError.message || 'Could not load inventory.') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])

  async function addResource(event) {
    event.preventDefault()
    setError('')
    setSaving(true)
    try {
      const payload = {
        ...resourceForm,
        quantity: Number(resourceForm.quantity),
        latitude: Number(resourceForm.latitude),
        longitude: Number(resourceForm.longitude),
        status: resourceForm.status === 'depleted' ? 'available' : resourceForm.status,
      }
      if (editingResourceId == null) await apiPost('/resources', payload)
      else await apiPatch(`/resources/${editingResourceId}`, payload)
      setResourceForm(EMPTY_RESOURCE)
      setEditingResourceId(null)
      await refreshResources()
    } catch (requestError) {
      setError(requestError.message || 'Could not add inventory.')
    } finally {
      setSaving(false)
    }
  }

  function editResource(resource) {
    setEditingResourceId(resource.id)
    setResourceForm({
      name: resource.name,
      resource_type: resource.resource_type,
      quantity: String(resource.quantity),
      unit: resource.unit,
      latitude: String(resource.latitude),
      longitude: String(resource.longitude),
      status: resource.status === 'depleted' ? 'available' : resource.status,
    })
  }

  async function removeResource(resource) {
    if (!window.confirm(`Remove ${resource.name} from inventory?`)) return
    setError('')
    setSaving(true)
    try {
      await apiDelete(`/resources/${resource.id}`)
      if (editingResourceId === resource.id) {
        setEditingResourceId(null)
        setResourceForm(EMPTY_RESOURCE)
      }
      await refreshResources()
    } catch (requestError) {
      setError(requestError.message || 'Could not remove inventory.')
    } finally {
      setSaving(false)
    }
  }

  async function allocateDemand(event) {
    event.preventDefault()
    setError('')
    setSaving(true)
    try {
      const response = await apiPost('/resources/plan', {
        demands: [{
          id: 'current-request',
          ...demand,
          quantity: Number(demand.quantity),
          latitude: Number(demand.latitude),
          longitude: Number(demand.longitude),
          priority_score: Number(demand.priority_score),
        }],
      })
      setPlan(response)
      await refreshResources()
    } catch (requestError) {
      setError(requestError.message || 'Could not plan resource allocation.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div>
      <h2 className="title">Resource allocation</h2>
      <p className="sub">Plan requested supplies against saved inventory. Allocation prioritizes demand and nearby available depots; distances are straight-line estimates, not road routes or response times.</p>
      <p className="explain">Shared inventory: all authenticated users view and manage the same resource records. Changes and allocations affect the application-wide inventory.</p>
      {error && <div className="card" role="alert">{error}</div>}
      <div className="twocol">
        <form className="card" onSubmit={allocateDemand}>
          <div className="sectitle">Plan a demand</div>
          <label>Resource type</label>
          <input className="text-input" required value={demand.resource_type} onChange={event => setDemand(value => ({ ...value, resource_type: event.target.value }))} />
          <div className="formgrid">
            <div><label>Quantity</label><input className="text-input" required type="number" min="1" step="1" value={demand.quantity} onChange={event => setDemand(value => ({ ...value, quantity: event.target.value }))} /></div>
            <div><label>Unit</label><input className="text-input" required value={demand.unit} onChange={event => setDemand(value => ({ ...value, unit: event.target.value }))} /></div>
            <div><label htmlFor="demand-latitude">Latitude (-90 to 90)</label><input id="demand-latitude" aria-invalid={Boolean(fieldErrors.demandLatitude)} aria-describedby="demand-latitude-error" className="text-input" required type="number" step="any" min="-90" max="90" value={demand.latitude} onInvalid={event => showCoordinateError('demandLatitude', -90, 90, event)} onChange={event => { clearFieldError('demandLatitude'); setDemand(value => ({ ...value, latitude: event.target.value })) }} />{fieldErrors.demandLatitude && <small id="demand-latitude-error" className="error" role="alert">{fieldErrors.demandLatitude}</small>}</div>
            <div><label htmlFor="demand-longitude">Longitude (-180 to 180)</label><input id="demand-longitude" aria-invalid={Boolean(fieldErrors.demandLongitude)} aria-describedby="demand-longitude-error" className="text-input" required type="number" step="any" min="-180" max="180" value={demand.longitude} onInvalid={event => showCoordinateError('demandLongitude', -180, 180, event)} onChange={event => { clearFieldError('demandLongitude'); setDemand(value => ({ ...value, longitude: event.target.value })) }} />{fieldErrors.demandLongitude && <small id="demand-longitude-error" className="error" role="alert">{fieldErrors.demandLongitude}</small>}</div>
          </div>
          <label>Priority score (0-100) <span className="rangeval">{demand.priority_score}</span></label>
          <input type="range" min="0" max="100" value={demand.priority_score} onChange={event => setDemand(value => ({ ...value, priority_score: event.target.value }))} />
          <button className="btn" type="submit" disabled={saving}>{saving ? 'Planning...' : 'Plan and reserve stock'}</button>
        </form>

        <form className="card" onSubmit={addResource}>
          <div className="sectitle">{editingResourceId == null ? 'Add inventory' : 'Edit inventory'}</div>
          <label>Resource name</label>
          <input className="text-input" required value={resourceForm.name} onChange={event => setResourceForm(value => ({ ...value, name: event.target.value }))} />
          <div className="formgrid">
            <div><label>Type</label><input className="text-input" required value={resourceForm.resource_type} onChange={event => setResourceForm(value => ({ ...value, resource_type: event.target.value }))} /></div>
            <div><label>Quantity</label><input className="text-input" required type="number" min="0" step="1" value={resourceForm.quantity} onChange={event => setResourceForm(value => ({ ...value, quantity: event.target.value }))} /></div>
            <div><label>Unit</label><input className="text-input" required value={resourceForm.unit} onChange={event => setResourceForm(value => ({ ...value, unit: event.target.value }))} /></div>
            <div><label htmlFor="resource-latitude">Latitude (-90 to 90)</label><input id="resource-latitude" aria-invalid={Boolean(fieldErrors.resourceLatitude)} aria-describedby="resource-latitude-error" className="text-input" required type="number" step="any" min="-90" max="90" value={resourceForm.latitude} onInvalid={event => showCoordinateError('resourceLatitude', -90, 90, event)} onChange={event => { clearFieldError('resourceLatitude'); setResourceForm(value => ({ ...value, latitude: event.target.value })) }} />{fieldErrors.resourceLatitude && <small id="resource-latitude-error" className="error" role="alert">{fieldErrors.resourceLatitude}</small>}</div>
            <div><label htmlFor="resource-longitude">Longitude (-180 to 180)</label><input id="resource-longitude" aria-invalid={Boolean(fieldErrors.resourceLongitude)} aria-describedby="resource-longitude-error" className="text-input" required type="number" step="any" min="-180" max="180" value={resourceForm.longitude} onInvalid={event => showCoordinateError('resourceLongitude', -180, 180, event)} onChange={event => { clearFieldError('resourceLongitude'); setResourceForm(value => ({ ...value, longitude: event.target.value })) }} />{fieldErrors.resourceLongitude && <small id="resource-longitude-error" className="error" role="alert">{fieldErrors.resourceLongitude}</small>}</div>
          </div>
          <label htmlFor="resource-status">Availability</label>
          <select
            id="resource-status"
            value={resourceForm.status}
            onChange={event => setResourceForm(value => ({ ...value, status: event.target.value }))}
          >
            <option value="available">Available</option>
            <option value="unavailable">Unavailable</option>
          </select>
          <p className="explain">A quantity of zero is automatically marked depleted and cannot be allocated.</p>
          <button className="btn" type="submit" disabled={saving}>{saving ? 'Saving...' : editingResourceId == null ? 'Add to inventory' : 'Save inventory changes'}</button>
          {editingResourceId != null && <button className="btn-outline" type="button" onClick={() => { setEditingResourceId(null); setResourceForm(EMPTY_RESOURCE) }}>Cancel edit</button>}
        </form>
      </div>
      {plan && (
        <div className="card">
          <div className="sectitle">Allocation plan</div>
          {plan.allocations.map(item => (
            <div className="detailbox" key={item.demand_id}>
              <div className="kv"><span>{item.resource_type}: {item.allocated}/{item.requested} {item.sources[0]?.unit || demand.unit}</span><span>Shortage: {item.shortage}</span></div>
              {item.sources.map(source => <div className="kv" key={source.resource_id}><span>{source.name}</span><span>{source.quantity} {source.unit}, {source.distance_km} km straight-line estimate</span></div>)}
              {item.pickup_route?.stops.length > 0 && <p className="explain">Suggested pickup order: {item.pickup_route.stops.map(stop => stop.name).join(' -> ')} ({item.pickup_route.total_distance_km} km straight-line estimate).</p>}
            </div>
          ))}
          <p className="explain">{plan.note}</p>
        </div>
      )}
      <div className="card">
        <div className="sectitle">Saved inventory</div>
        {loading && <p>Loading inventory...</p>}
        {!loading && resources.length === 0 && <p>No inventory records yet. Add a resource above.</p>}
        {resources.length > 0 && (
          <div className="formgrid">
            <div>
              <label htmlFor="resource-search">Search inventory</label>
              <input id="resource-search" className="text-input" value={resourceSearch} onChange={event => setResourceSearch(event.target.value)} placeholder="Name, category, or unit" />
            </div>
            <div>
              <label htmlFor="resource-type-filter">Category</label>
              <select id="resource-type-filter" value={resourceTypeFilter} onChange={event => setResourceTypeFilter(event.target.value)}>
                <option value="all">All categories</option>
                {resourceTypes.map(type => <option key={type} value={type}>{type}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="resource-status-filter">Availability</label>
              <select id="resource-status-filter" value={resourceStatusFilter} onChange={event => setResourceStatusFilter(event.target.value)}>
                <option value="all">All statuses</option>
                <option value="available">Available</option>
                <option value="unavailable">Unavailable</option>
                <option value="depleted">Depleted</option>
              </select>
            </div>
          </div>
        )}
        <table>
          <thead>
            <tr>
              <th>Name</th><th>Type</th><th>Quantity</th><th>Location</th><th>Status</th><th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {visibleResources.map(resource => <tr key={resource.id}><td>{resource.name}</td><td>{resource.resource_type}</td><td>{resource.quantity} {resource.unit}</td><td>{resource.latitude}, {resource.longitude}</td><td>{resource.status}</td><td><button className="btn-outline" type="button" disabled={saving} onClick={() => editResource(resource)}>Edit</button> <button className="btn-outline" type="button" disabled={saving} onClick={() => removeResource(resource)}>Remove</button></td></tr>)}
          </tbody>
        </table>
        {!loading && resources.length > 0 && visibleResources.length === 0 && <p className="explain">No resources match the current search and filters.</p>}
      </div>
    </div>
  )
}
