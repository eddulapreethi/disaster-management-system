# DisasterGuard AI — Demonstration Script

**Suggested duration:** 10–15 minutes
**Purpose:** Demonstrate the implemented evidence, application workflows, and readiness limitations accurately. Do not present this as an operational warning demonstration.

## Before the demonstration

1. Follow the startup instructions in [README.md](./README.md), [backend/README.md](./backend/README.md), and [frontend/README.md](./frontend/README.md).
2. Configure secrets only in local backend environment configuration; do not screen-share `.env`, provider credentials, browser storage, or token values.
3. Confirm backend health, frontend reachability, and provider configuration. If live providers are unavailable, say so and do not substitute mocked data while calling it live.
4. If using the known verification locations, use Bengaluru (`12.9716, 77.5946`) and Kochi (`9.9312, 76.2673`). These are the locations recorded in the Phase 9.3 report; they do not promise that a future provider request will return the same data.
5. Keep [SCREENSHOT_INDEX.md](./SCREENSHOT_INDEX.md) available as the record of actual Phase 9.3 captures.

## 1. Introduction and safety framing — 1 minute

**Say:** “DisasterGuard AI brings together environmental evidence and preparedness/resource workflows. Weather and GloFAS are external provider outputs; the satellite layer is experimental; and the DisasterGuard flood prediction is not ready. This is a demonstration application, not an emergency warning service.”

Show the Dashboard and identify selected-location/readiness context without interpreting it as an official alert.

## 2. Risk Prediction and location — 2 minutes

1. Open Risk Prediction.
2. Show the selected location and its coordinates.
3. If making a live request, wait for the UI to report its actual state.
4. Change to a second location and observe the loading/empty/current state.
5. Explain that provider-grid coordinates may differ from selected coordinates, and offsets represent spatial distance only.

**Say:** “A result is displayed as evidence for its requested location. If a provider fails or data is cached, its state and source timestamps should be read rather than treating an old value as current.”

Do not claim a deliberate live stale-refresh test was completed; Phase 9.3 did not induce one.

## 3. Weather evidence — 1–2 minutes

Show current weather and daily forecast separately. Read units, provider, observation/model time, fetch time, and freshness labels where visible.

**Say:** “Open-Meteo provides these values. The forecast is model output, not observed rainfall and not a flood probability.”

## 4. GloFAS discharge forecast — 1–2 minutes

Show the separate river discharge panel, its units, forecast points/times, provider grid, and cache/freshness state.

**Say:** “This is an external GloFAS forecast relayed through Open-Meteo. River/catchment/gauge identity was not verified in the Phase 9.3 browser evidence. It is not the DisasterGuard ML model, a flood probability, or an official warning.”

## 5. Sentinel-1 observation — 2–3 minutes

Show scene metadata, acquisition timestamp, platform/instrument/orbit information, requested coordinates, footprint, raster CRS/dimensions/bands, pixel QA, and processed layer legend.

Read the exact interpretation: **“Experimental low-backscatter candidates — not confirmed water or flood extent.”**

**Say:** “The service validates a bounded GeoTIFF and applies a per-scene Otsu split to VV backscatter converted to dB. There is no permanent-water removal or independent flood-extent accuracy result. The Process API request does not pin the exact Catalog item ID, so product identity remains UNVERIFIED.”

If a new request fails, report its displayed provider state; do not show a past screenshot as though it were a new live result.

## 6. Prediction readiness — 1 minute

Show the ML readiness panel and, if demonstrated, the API's actual HTTP 503 behavior.

Read the required message: **“Flood prediction is currently unavailable because the validated training and evaluation evidence is incomplete.”**

**Say:** “The safeguard is intentional. Verified training/evaluation evidence is incomplete. No flood probability is produced.”

## 7. Risk Map and Alerts — 1–2 minutes

Show Risk Map and identify source layers and coverage limits. Open Alerts and distinguish public feeds from informational content. The application polling interval is five minutes; a short demo does not validate the full polling interval.

**Say:** “GDACS and USGS records are external event-feed information. Their presence does not imply a DisasterGuard flood forecast.”

## 8. Resources — 1 minute

Show inventory and planning screens. Avoid modifying or allocating real inventory during a presentation unless using an explicitly disposable demo database.

Explain that allocations check available quantity and that a resource plan is an inventory operation, not a hazard model.

## 9. Assistant — 1 minute

Show status only unless the local Ollama service and model are confirmed available. If unavailable, state that the optional local model provider is not running. Do not imply cloud failover.

## 10. Digital Twin — 1–2 minutes

Show the Kochi study-area disclaimer and the scenario inputs/timeline. If running a scenario, explain that the accumulated rainfall display is a deterministic calculation from user-entered intensity and elapsed time.

**Say:** “This is an illustrative input visualization. It is not a physical flood simulation, forecast, inundation map, or validated Digital Twin.”

## 11. Close — 30 seconds

Summarize verified scope: “The Phase 9.3 report records live positive provider paths for Bengaluru and Kochi, automated backend/frontend test results, a successful production build, and a partial browser pass. It did not verify live no-scene or deliberate stale-provider cases. ML validation and licensing remain blockers.”

## Known Phase 9.3 evidence (historical, not a promise of current availability)

- Live Open-Meteo weather/forecast and GloFAS forecast paths were observed for both locations.
- A real Sentinel-1 scene was retrieved and TIFF-processed for each location.
- The first Kochi Sentinel image request returned HTTP 502; a later separate request succeeded.
- The flood prediction endpoint returned HTTP 503 and readiness remained `NOT_READY`.
- Browser verdict was **PARTIAL PASS**; some interactions and live failure states were not verified.

## Stop conditions

Stop or qualify the demonstration if:

- provider response is unavailable, stale, or associated with another location;
- satellite metadata or imagery cannot be verified for the current request;
- the UI suggests candidates are confirmed flood extent or displays an unsupported flood probability;
- prediction readiness is not `NOT_READY` or the expected API safeguard is bypassed; or
- a screenshot is being mistaken for current live data.
