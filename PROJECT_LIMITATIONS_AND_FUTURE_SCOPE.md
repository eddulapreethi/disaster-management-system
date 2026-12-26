# Project Limitations and Future Scope

## Current project status

DisasterGuard AI is a software demonstration for environmental evidence, preparedness information, and resource workflows. It is not an operational flood warning system. Evidence labels must retain the distinctions below:

- **LIVE:** directly observed in a provider/browser run. Phase 9.3 observed positive Open-Meteo weather, GloFAS, and Sentinel-1 paths for Bengaluru and Kochi.
- **CACHED:** a previously fetched provider response returned by the process-local cache; its provider and retrieval times remain relevant. The Phase 9.3 report identifies a cached Kochi GloFAS result.
- **MOCKED:** automated tests using controlled provider responses. These establish tested code behavior, not live provider availability.
- **UNVERIFIED:** information that could not be established to the required level, including exact Sentinel Catalog product identity and tested GloFAS river/gauge identity.

The final project report summarizes the recorded live evidence and verification boundaries; this document distinguishes that evidence from mocked tests and unverified cases.

## 1. Flood ML readiness — blocking limitation

- DisasterGuard flood prediction remains **`NOT_READY`**.
- The authenticated flood prediction API returns **HTTP 503** rather than a prediction.
- Verified historical gauge data and coverage are incomplete for the intended task.
- Flood-event labels, non-flood labels, label provenance, and danger levels are incomplete.
- Independent training, validation, and test evidence is insufficient to support a model claim.
- No supported probability, accuracy, confidence, or operational performance metric is available.
- GloFAS is an external river-discharge forecast; it is not the DisasterGuard ML model and does not satisfy its training/evaluation gate.
- Sentinel-1 low-backscatter candidates are not flood labels and must not be treated as ground truth.

**Future work:** establish authorized, quality-controlled data and label governance; define reproducible temporal/spatial splits; compare transparent baselines; perform independent evaluation and calibration; document uncertainty and intended-use constraints; obtain domain review; and retain the readiness block until the evidence is approved.

## 2. Satellite interpretation and product identity

- The current thresholding method is experimental and per-scene. Otsu segmentation assumes a separable histogram distribution that has not been validated for the study locations.
- A low VV backscatter candidate can arise for reasons other than newly flooded land. A single SAR acquisition cannot distinguish permanent water from floodwater.
- No permanent-water reference removal, independent reference comparison, validated flood polygon, accuracy metric, or confidence score is provided.
- The Process API request does not expose a documented Catalog item-ID pinning selector. Returned acquisition-time and recognizable product-path checks provide evidence but do not prove that the pixels are the exact catalog item selected.
- Therefore, selected product identity remains **UNVERIFIED**, and the map must retain the wording **“Experimental low-backscatter candidates — not confirmed water or flood extent.”**

**Future work:** investigate supported provider identity mechanisms, preserve complete scene provenance, obtain suitable reference data, evaluate candidate behavior across multiple scenes and conditions, and perform independent geospatial validation before making stronger interpretation claims.

## 3. External provider identity, availability, and licensing

- GloFAS through Open-Meteo returned provider-grid forecasts in the live test, but river/catchment/gauge identity remained **UNVERIFIED**.
- Live no-scene behavior and a deliberate live stale-provider refresh were not induced in Phase 9.3.
- A first Kochi Sentinel image request failed with HTTP 502; a later separate request succeeded. This does not establish general provider reliability.
- Intended-use licensing eligibility for the project's planned use remains unresolved. No licensing approval is claimed.
- Provider availability, terms, rate limits, and service behavior can change.

**Future work:** confirm intended-use rights with the providers/institution, preserve attribution and applicable notices, verify geospatial identity where possible, and conduct controlled failure/stale/no-scene tests without exceeding configured request budgets.

## 4. Browser verification coverage

Phase 9.3 was a **PARTIAL PASS**:

- Seven requested pages rendered in the browser.
- Live positive environmental evidence was observed for Bengaluru and Kochi.
- Some non-Risk-Prediction requests were cancelled on navigation.
- No model chat request was submitted; the Assistant screenshot does not prove a successful completion.
- The full Alerts polling interval was not observed.
- Live no-scene, deliberate stale refresh, and several malformed-provider conditions were not induced.
- Browser viewport was 428×312 CSS pixels, with relevant evidence split across screenshots.

**Future work:** repeat controlled browser verification at supported desktop/mobile sizes; complete key interactions per page; observe full polling behavior where necessary; and verify location changes, stale/offline states, and no-scene cases with controlled test infrastructure. Label live and mocked results separately.

## 5. Data and geographic limitations

- Provider grid coordinates may differ from user-selected coordinates. Displayed offsets are geometric distances, not proof of a gauge, river, or watershed connection.
- A gridded forecast does not necessarily identify a specific river reach at a selected point.
- Weather forecasts are model outputs and not local sensor measurements.
- Missing values must remain missing/unavailable; they must not be converted to zero, low risk, or no hazard.
- Coverage and regional event feeds may be incomplete or differ in time window and geographic extent.

**Future work:** document coverage and spatial matching assumptions, add authoritative gauge/catchment mapping where licensed, and validate selected-location semantics with domain users.

## 6. Digital Twin and simulation limitations

- The frontend Stage 1 Digital Twin is a deterministic, Kochi-only illustrative input visualization.
- It computes accumulated scenario rainfall from user-entered intensity and elapsed time and animates a marker.
- It does not calculate infiltration, runoff, channel flow, terrain hydraulics, inundation, or flood extent.
- The separate backend persisted simulation path must not be presented as a validated physical model.

**Future work:** any physical simulation would require authoritative terrain/hydraulic inputs, calibrated equations, boundary conditions, validation observations, uncertainty evaluation, and expert review. Until then, preserve the illustrative disclaimer.

## 7. Risk categories, preparedness and alerts

- Existing non-flood risk categories and rule logic are demonstrator behavior, not validated hazard predictions.
- Preparedness text is general guidance and explicitly not an official warning.
- External event feeds describe provider records; they do not establish a DisasterGuard flood forecast.
- Application alert polling is five minutes, but Phase 9.3 did not observe a complete polling interval.

**Future work:** obtain documented authoritative warning thresholds and source agreements before considering localized actionable alerts; validate alert completeness, freshness, and delivery behavior.

## 8. Persistence and deployment

- SQLite is the default local database.
- PostgreSQL/PostGIS schema files are manually applied; the backend does not automatically execute them or manage schema migrations.
- The project documentation states that SQL scripts and ORM models must be aligned before production use.
- Process-local caches/budgets are not distributed coordination or durable provider history.
- The Phase 9.3 run was local development verification, not production-scale availability or security testing.

**Future work:** align schemas, add reviewed migration management, deployment and backup plans, operational monitoring, rate-budget coordination, threat modeling, privacy review, and disaster-recovery tests before deployment.

## 9. Verification results and what they do not prove

Recorded Phase 9.3 checks:

| Check | Result | Boundary |
|---|---|---|
| Backend test suite | 648 passed, 1 skipped | Automated test result; includes mocked provider paths |
| Frontend test suite | 110 passed | Does not establish live service availability |
| Production frontend build | Passed | Build success is not scientific or operational validation |
| Browser run | Partial pass | Seven pages rendered, but some interactions/states were not verified |
| Live providers | Positive paths for Open-Meteo weather, GloFAS, Sentinel-1 at two locations | Does not prove future availability or every failure path |
| Prediction safeguard | `NOT_READY`, HTTP 503 | Correctly blocks current flood output; no flood model result exists |

These are software verification results, not evidence of flood-detection accuracy, public-safety readiness, licensing approval, or a complete browser acceptance test.

## 10. Future-work sequence

1. Keep prediction and warning safeguards unchanged while evidence is incomplete.
2. Resolve institutional/provider licensing and data governance.
3. Establish authorized, quality-controlled historical datasets and documented labels.
4. Define independent evaluation design before model training.
5. Establish satellite reference truth and spatial validation before interpreting candidates as water.
6. Verify provider identity and location-matching assumptions.
7. Expand live browser and provider failure-state tests, preserving request budgets.
8. Align database schemas and operationalize migrations/security/reliability controls.
9. Conduct domain-expert and end-user review before any operational claim.

No future step should be described as completed until its evidence is recorded and independently reviewed.
