export function filterResources(resources, { query = '', type = 'all', status = 'all' } = {}) {
  const normalizedQuery = String(query).trim().toLocaleLowerCase()
  return (Array.isArray(resources) ? resources : []).filter(resource => {
    const matchesText = !normalizedQuery
      || [resource.name, resource.resource_type, resource.unit]
        .some(value => String(value || '').toLocaleLowerCase().includes(normalizedQuery))
    return matchesText
      && (type === 'all' || resource.resource_type === type)
      && (status === 'all' || resource.status === status)
  })
}
