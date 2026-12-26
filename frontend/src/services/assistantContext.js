function normalized(value) {
  return String(value || '').trim().toLocaleLowerCase()
}

export function shouldAttachRegionalContext(question, location) {
  if (!location) return false
  const text = normalized(question)
  const observationTopic = /\b(weather|rain(?:fall|ing|s)?|precipitation|temperature|wind|hydrology|river|water level|discharge|earthquake|cyclone|storm|wildfire|flood|hazard|alert|event)\b/.test(text)
  const currentDataIntent = /\b(current|currently|latest|recent|today|now|live|observation|observed|reading|data|status|record|alert|event|level|flow)\b/.test(text)
    || /\b(?:weather|rain(?:fall|ing|s)?|precipitation|temperature|wind)\b/.test(text)
  if (!observationTopic || !currentDataIntent) return false

  const selectedNames = [location.name, location.admin1, location.country]
    .map(normalized)
    .filter(name => name.length >= 2)
  const namesMentioned = selectedNames.some(name => text.includes(name))
  const refersToSelection = /\b(here|there|nearby|this area|this location|this place|selected location|selected place|at this point)\b/.test(text)
  const areaReference = text.match(/\b(?:in|near|around|for)\s+([a-z][a-z'-]*)\b/)
  const genericAreaWords = new Set([
    'the', 'a', 'an', 'my', 'our', 'your', 'this', 'that', 'here', 'there', 'nearby',
    'the area', 'this area', 'this location', 'selected location',
  ])
  const referencedName = areaReference?.[1]
  const conflictingPlace = Boolean(
    referencedName
    && !genericAreaWords.has(referencedName)
    && !namesMentioned
    && !refersToSelection,
  )

  return !conflictingPlace && (namesMentioned || refersToSelection || !referencedName)
}
