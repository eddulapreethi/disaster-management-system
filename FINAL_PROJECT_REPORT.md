# DisasterGuard AI
## Environmental Evidence, Preparedness and Resource Coordination

### Final-Year B.Tech Major Project Report

| Project detail | Information |
|---|---|
| Degree / Department | B.Tech / [Department — confirm] |
| Institution | [Institution name — confirm] |
| Student name(s) | [Student name(s) — confirm] |
| Register number(s) | [Register number(s) — confirm] |
| Project guide | [Supervisor name and designation — confirm] |
| Academic year | [Academic year — confirm] |
| Submission date | [Submission date — confirm] |

> **Scope statement:** DisasterGuard AI is a decision-support and demonstration application. It is not an operational flood-warning system. The flood-prediction capability is deliberately unavailable (`NOT_READY`, HTTP 503) because validated training and evaluation evidence is incomplete.

## Abstract

DisasterGuard AI is a web application developed to bring together location-specific environmental evidence, public event feeds, preparedness information, and emergency-resource inventory workflows. Its React and Vite frontend communicates with a Python FastAPI backend. SQLAlchemy provides persistence; local development defaults to SQLite, while separately maintained PostgreSQL/PostGIS SQL scripts describe a database option that requires explicit setup and schema alignment.

The application requests current weather and a seven-day weather forecast from Open-Meteo and displays an external GloFAS river-discharge forecast served through Open-Meteo. Its experimental Sentinel-1 workflow searches the Copernicus Data Space catalog, requests bounded imagery, validates a GeoTIFF, and screens VV backscatter using a per-scene Otsu threshold. The resulting low-backscatter candidate pixels are explicitly not confirmed water or flood extent. GDACS and USGS event feeds, a risk map, inventory and allocation workflows, a local-model assistant, and an illustrative Digital Twin interface provide additional demonstration modules.

DisasterGuard's flood ML endpoint is not presented as a completed model: it returns HTTP 503 while readiness remains `NOT_READY`. The GloFAS series is an external provider forecast, not an ML output. A Phase 9.3 verification report records positive live weather, GloFAS, and Sentinel-1 paths for Bengaluru and Kochi, a transient Copernicus HTTP 502, and a partial browser pass. The reported automated results were 648 backend tests passed and 1 skipped, 110 frontend tests passed, and a successful production build. These results do not establish flood-detection accuracy, licensing eligibility, or operational readiness.

**Keywords:** disaster preparedness, environmental evidence, Open-Meteo, GloFAS, Sentinel-1, GeoTIFF, FastAPI, React, flood-model readiness.

## 1. Introduction

Disaster response and preparedness depend on evidence from multiple sources whose spatial coverage, timestamps, units, and levels of certainty differ. This project provides a common interface for selected-location weather, an external river-discharge forecast, experimental satellite observations, public event feeds, general preparedness guidance, and resource inventory. The interface keeps these sources separate instead of collapsing them into an unsupported single hazard score.

The project is also a software engineering demonstration: it combines a browser client, authenticated API routes, provider integrations, persistence, geospatial display, and test coverage. Its name does not imply that it has been approved for operational use.

## 2. Problem Statement

Users and demonstrators need a way to inspect several forms of disaster-related information in one application without confusing:

- modelled weather forecasts with local observations;
- river-discharge forecasts with flood probability;
- experimental radar image candidates with validated flood extent; or
- general preparedness content with official alerts.

The system must also identify data provenance and freshness, handle unavailable providers, and avoid giving a flood prediction when a validated model and evaluation basis do not exist.

## 3. Existing System and Limitations

External weather, hydrology, satellite, and event providers publish data through separate interfaces and use different spatial grids, time conventions, units, and coverage. Satellite images require geospatial validation and interpretation; resource inventories require separate persistence and allocation logic. This application integrates selected sources but does not replace the providers or official emergency-management systems.

The project is limited by incomplete verified historical gauge and flood-label data, absent independent validation for satellite candidate screening, unresolved intended-use licensing eligibility, and incomplete provider identity evidence. DisasterGuard flood prediction is blocked. These limitations are detailed in [PROJECT_LIMITATIONS_AND_FUTURE_SCOPE.md](./PROJECT_LIMITATIONS_AND_FUTURE_SCOPE.md).

## 4. Proposed System

The proposed application offers authenticated pages and API operations for:

1. selecting a location and presenting environmental evidence;
2. viewing external weather, river-discharge, satellite, and event data with source-specific context;
3. checking data and model readiness;
4. maintaining and planning emergency-resource inventory;
5. accessing general preparedness guidance and an optional local-model assistant; and
6. exploring a bounded, explicitly illustrative Digital Twin scenario.

It does not produce a DisasterGuard flood probability or official hazard warning.

## 5. Project Objectives

- Integrate selected environmental providers through a backend API.
- Display source, timestamp, units, coordinates, freshness, and limitations alongside evidence where available.
- Keep location-dependent results associated with the selected location and ignore obsolete frontend requests.
- Validate downloaded satellite rasters before processing or display.
- Provide authenticated access to application APIs and persistence for selected modules.
- Support inventory updates and constrained resource allocation.
- expose readiness gaps and preserve the flood-prediction HTTP 503 safeguard.
- Verify the tested application paths through automated tests and a documented browser/provider run.

## 6. Scope of the Project

**Included:** React/Vite user interface; FastAPI API; SQLAlchemy persistence; account authentication; selected-location weather and forecast; GloFAS discharge forecast; Sentinel-1 catalog and bounded-image workflow; GDACS and USGS event data; risk map; resources; general preparedness/assistant interfaces; readiness reporting; and illustrative simulation interfaces.

**Excluded:** operational flood warning, verified flood probability, validated flood extent, independent satellite accuracy assessment, permanent-water removal, provider licensing approval, and a physically validated hydrodynamic model.

## 7. System Architecture

The browser client calls authenticated `/api` endpoints. The backend validates inputs, coordinates provider requests, performs selected transformations, and persists application records. External providers remain the source of their respective observations or forecasts. Additional system and data-flow diagrams are in [PROJECT_ARCHITECTURE.md](./PROJECT_ARCHITECTURE.md).

### High-level components

- **Frontend:** React application built with Vite; page and component layers; API, location, and provider-specific services.
- **Backend:** FastAPI route handlers; authentication dependencies; Pydantic schemas; service layer; SQLAlchemy ORM.
- **Persistence:** SQLite for local development by default. PostgreSQL/PostGIS schema scripts are separate and are not automatically applied by the application.
- **External services:** Open-Meteo weather and flood APIs; Copernicus Data Space OAuth, Catalog, and Process services; GDACS RSS; USGS ComCat/GeoJSON; and optional locally hosted Ollama for assistant generation.

## 8. Module Descriptions

### 8.1 Account and access

Account registration and login issue bearer tokens. Authenticated API dependencies protect application routes. A reviewer role is used for incident review operations; it is not a general claim that every resource has role-specific access control.

### 8.2 Environmental evidence and Risk Prediction

The page separates selected location, current weather, weather forecast, external river discharge, satellite observation, and model readiness. Location-dependent requests carry cancellation or sequencing safeguards so obsolete results should not replace evidence for a newer selection.

### 8.3 Weather

Open-Meteo supplies model-derived current conditions and a seven-day forecast. The separate background collector stores weather observations. The location assessment endpoint is not a flood-risk calculation.

### 8.4 River discharge

GloFAS forecast values are obtained through Open-Meteo and shown as an external discharge forecast with provider grid information and freshness metadata where available. River, catchment, or gauge identity is not verified by the reported browser run.

### 8.5 Satellite observation

The satellite workflow searches for a Sentinel-1 scene, retrieves a bounded Process API raster, validates its geospatial metadata and pixels, and derives low-backscatter candidates. Scene product identity is **UNVERIFIED**: exact Catalog item-ID pinning is unsupported by the documented Process request.

### 8.6 Risk Map and public event sources

The application presents available GDACS public notifications and USGS earthquake catalog events, plus configured GIS/reference layers. Feed records retain provider attribution and source context; they do not constitute a DisasterGuard flood forecast.

### 8.7 Alerts and preparedness

Alerts combine public feed information with application informational content. The UI polls on its existing five-minute interval. General preparedness responses explicitly avoid turning the supplied environmental context into a hazard score or official warning.

### 8.8 Resources

Authenticated API operations create, list, update, delete, and allocate inventory. Allocation checks availability and quantity. A planning operation uses existing resource-optimization modules and persists reservations within a transaction.

### 8.9 Assistant

The assistant has an optional Ollama-backed local-model integration. Its availability depends on local configuration and model service state. No cloud failover is claimed.

### 8.10 Digital Twin and simulations

The browser Digital Twin's Stage 1 is a deterministic, Kochi-study-area illustration. User-supplied rainfall intensity and duration produce accumulated rainfall values over 25 timeline frames and drive a visual marker; this is not a physical flood model or forecast. A distinct backend persisted simulation endpoint must not be conflated with this UI demonstration.

## 9. Technology Stack

| Layer | Technologies |
|---|---|
| Frontend | React, Vite, JavaScript, CSS, browser Fetch/API services |
| Backend | Python, FastAPI, Pydantic, SQLAlchemy |
| Local database | SQLite by default |
| Optional database scripts | PostgreSQL/PostGIS SQL, manually applied; not automatically managed by the app |
| Satellite processing | Rasterio, NumPy, GeoTIFF, Sentinel Hub Catalog/Process APIs |
| Testing | pytest and frontend test runner (reported results below) |
| Local assistant option | Ollama-compatible local model provider |

## 10. Database Design and Data Flow

ORM models represent users, predictions, disasters/reviews, alerts, resources, simulations, weather observations, hydrological observations, and hydrology collection state. The selected location is browser state rather than a persistent location record in the evidence flow.

The `database/schemas/` SQL scripts describe a PostgreSQL/PostGIS setup, while default local execution uses SQLite and SQLAlchemy `create_all`. The scripts are not automatically applied and must be kept aligned with ORM models before a production database is considered. Spatial SQL examples use WGS 84/SRID 4326 and PostGIS geography columns.

Typical evidence flow: browser selects coordinates → frontend location service starts requests → authenticated API validates coordinate and query bounds → backend fetches or returns provider/cache data → provider response is validated and normalized → UI displays the result with provider timestamp, retrieval time, units, and limitations. Resource changes instead flow through authenticated CRUD/allocation endpoints into ORM persistence.

## 11. API Architecture

FastAPI routers are mounted under `/api`. The main route groups include:

| API group | Purpose |
|---|---|
| `/api/auth` | Registration, login, and current account |
| `/api/predictions` | Prediction/readiness interface; flood path remains unavailable |
| `/api/recommendations` | General preparedness response |
| `/api/alerts` | Public and informational alert data |
| `/api/assistant` | Assistant status and interaction |
| `/api/simulations` | Persisted backend simulation records/operations |
| `/api/resources` | Inventory, allocation, and planning |
| `/api/weather` | Stored weather, current location weather, assessment, status |
| `/api/river-forecast` | External GloFAS forecast via Open-Meteo |
| `/api/satellite` | Catalog search, observation, imagery, and provider operations |
| `/api/data-readiness` | Weather, hydrology, GIS, historical-data, and ML readiness |
| `/api/earthquake-events` | Bounded USGS ComCat query |
| Other groups | GIS, hydrology, historical data, geocoding, coverage, environmental data, incidents, and users |

Pydantic validation and route-level error mapping provide bounded inputs and provider-specific HTTP errors. Exact request/response contracts are defined in the source schemas and route modules.

## 12. External Data Source Integrations

### Open-Meteo

Used for current weather and a short daily weather forecast; the Flood API relays GloFAS-derived river-discharge forecasts. Values remain separate types of evidence. A selected user coordinate and provider grid coordinate may differ and are displayed separately when returned.

### Copernicus Data Space / Sentinel Hub

The backend obtains OAuth credentials from server configuration, requests and caches access tokens, searches the Catalog, and submits bounded Process API requests. Credentials and tokens are not part of this report. Provider attribution and the unresolved intended-use licensing question remain applicable.

### GDACS and USGS

The public event feed service reads GDACS RSS notifications and USGS past-day GeoJSON; the USGS ComCat API also supports bounded event queries. Provider data is attributed in the application.

### Local assistant provider

An optional local Ollama service may generate assistant responses. This integration is separate from the environmental provider pipeline and from ML flood prediction.

## 13. Satellite Processing Methodology

The Sentinel-1 observation service filters catalog results by coordinate/area, date, acquisition metadata, and supported mode/polarization/orbit conditions. It requests a bounded output and validates the returned GeoTIFF for expected two-band Float32 data, dimensions, WGS84 CRS/georeferencing, coordinate coverage, and valid pixels. Pixel validity and no-data fractions are reported from raster masks/metadata rather than invented.

For valid positive VV linear-power pixels, processing converts power to decibels and computes a 256-bin per-scene Otsu threshold. Pixels at or below that threshold form **experimental low-backscatter candidates**. Candidate geometry is a raster-derived visualization, not a confirmed water class.

The Process API request does not offer a documented exact Catalog item-ID selector. The implementation applies the strongest available checks documented in source: acquisition-time and area/request consistency, returned tile-time checks, and requiring a recognizable returned product-path ID to match the Catalog item when present. This does not guarantee exact source-item pinning; product identity remains **UNVERIFIED**. One SAR acquisition cannot distinguish permanent water from newly flooded surfaces, and no independent flood reference or accuracy score is available.

## 14. Algorithms and Implementation

### 14.1 Satellite low-backscatter screening

1. Validate scene metadata and the bounded raster response.
2. Identify valid VV pixels using raster validity/no-data handling.
3. Convert positive VV linear power to decibels.
4. Build a 256-bin scene histogram and calculate an Otsu split.
5. Mark valid pixels whose dB values are at or below the threshold.
6. Convert candidate regions to display geometry and retain raster QA and source metadata.

The result is a threshold-derived candidate layer only. It is not flood classification, permanent-water subtraction, or independently validated flood extent.

### 14.2 Weather and provider data

Weather and GloFAS values are provider outputs, not locally trained DisasterGuard algorithms. The backend validates response shape, coordinate/time/unit fields and supported ranges before returning structured provider evidence. Provider timestamps and retrieval/freshness state are kept distinct. Missing provider values are not interpreted as zero.

### 14.3 Location and distance calculations

The application validates latitude/longitude ranges. Where provider grids are returned, distance from selected coordinates is calculated with a Haversine great-circle calculation and reported as a provider-grid offset. Regional environmental coverage checks also use a spherical distance calculation. These calculations describe spatial separation, not hydrological connectivity or gauge identity.

### 14.4 Cache and request sequencing

Backend provider services use bounded process-local TTL caches and request budgets where configured. Cache entries preserve provider and fetch timestamps; a failed refresh must not relabel old data as current. Frontend services associate results with the requested location and use abort/sequence handling to ignore obsolete responses. Cache lifetime and request budget are runtime implementation safeguards, not guarantees of provider availability.

### 14.5 Risk categories and alerts

The repository includes non-flood demonstration heuristics/risk categories and rule-based alert processing. These are not validated hazard models and must not be presented as operational warnings. The flood prediction path is blocked instead of returning a fabricated score. Preparedness guidance is general and states that it is not a forecast or official warning.

### 14.6 Digital Twin logic

The browser simulation validates rainfall intensity, duration, optional river-level input, and a focus point in its Kochi study area. It creates 25 frames; accumulated rainfall is input intensity multiplied by elapsed scenario hours. A visual intensity marker is derived from the configured input range and timeline progress. This deterministic visualization does not simulate runoff, terrain hydraulics, inundation, or flood extent.

## 15. Security and Authentication

The backend uses password hashing with PBKDF2-HMAC-SHA256 at 310,000 iterations and bearer JWT authentication with a configured signing secret, algorithm, and expiration. The repository requires a configured JWT secret at backend startup. Secrets belong in local environment configuration and are not included here.

Authenticated dependencies protect application API routes. Reviewer access is used for incident review actions. Input schemas constrain account and API fields, and provider errors are mapped to safe messages. These controls do not constitute a penetration test or a complete production security certification. Never publish `.env` files, tokens, credentials, or personal account information.

## 16. Testing Methodology and Results

The Phase 9.3 verification report records:

| Verification | Result |
|---|---|
| Backend full suite | **648 passed, 1 skipped** |
| Frontend full suite | **110 passed, 0 failed** |
| Production frontend build | **Passed**; Vite reported a 571.51 kB minified chunk advisory |
| Browser verification | **PARTIAL PASS** |
| `git diff --check` | Passed in project and parent worktrees at that verification |

Automated tests cover application logic and mocked provider scenarios; a mocked pass is not live provider evidence. The browser run exercised all seven requested pages but did not complete every interaction or induce live provider failures.

## 17. Demonstration Results

The live browser/provider verification reported:

- **Bengaluru** (`12.9716, 77.5946`): Open-Meteo weather/forecast, GloFAS forecast, and one real Sentinel-1 scene were observed and processed.
- **Kochi** (`9.9312, 76.2673`): Open-Meteo weather/forecast, GloFAS forecast, and one real Sentinel-1 scene were observed and processed.
- The first Kochi Sentinel image request returned HTTP 502; a later separate request succeeded. The report does not describe this as automatic retry.
- The authenticated flood prediction remained `NOT_READY`; the prediction endpoint returned HTTP 503 and no flood probability was displayed.
- Sentinel raster reports included EPSG:4326, 256×256 dimensions, VV/VH bands, and pixel QA for the tested responses. Exact catalog-item identity remains unverified.
- Dashboard, Risk Prediction, Risk Map, Alerts, Resources, Assistant, and Digital Twin pages rendered. Some interactions were not exercised, and some requests were cancelled during navigation.

Real browser captures are indexed in [SCREENSHOT_INDEX.md](./SCREENSHOT_INDEX.md) and stored in [`docs/phase9.3-evidence/`](./docs/phase9.3-evidence/).

## 18. Known Limitations

- DisasterGuard flood prediction is `NOT_READY` and returns HTTP 503.
- Verified historical gauge data, positive/negative flood labels, danger levels, and independent evaluation evidence are incomplete.
- GloFAS is external forecast data, not the DisasterGuard model.
- Sentinel-1 candidate pixels are not confirmed water/flood extent; no permanent-water subtraction or independent accuracy evaluation exists.
- Exact Catalog item-ID pinning is unsupported; product identity remains `UNVERIFIED`.
- River/gauge identity in the tested GloFAS responses remains `UNVERIFIED`.
- Provider licensing eligibility is unresolved.
- Live no-scene and deliberate stale/provider-failure cases were not induced in Phase 9.3.
- Browser verification was partial and used a constrained 428×312 CSS-pixel viewport; evidence was captured in separate screenshots.
- Local SQLite is the default; PostgreSQL/PostGIS schema scripts are manual and not migration-managed by the application.

## 19. Future Enhancements

Subject to data permission, scientific review, and engineering validation:

1. Acquire authorized, provenance-preserving historical gauge and event records.
2. Define reproducible event and non-event labels, temporal/spatial splits, baselines, and independent evaluation protocols.
3. Develop a flood model only after data readiness gates are met; publish metrics and uncertainty with external review.
4. Compare satellite candidates against independent reference data and a defensible permanent-water baseline.
5. Resolve provider licensing and intended-use eligibility before deployment or redistribution.
6. Improve exact scene identity proof if a supported provider mechanism becomes available.
7. Complete live failure/staleness and broader desktop-browser verification.
8. Align ORM/database schemas and establish explicit, reviewed production migrations.
9. Assess accessibility, privacy, threat model, reliability, and disaster-response usability with domain stakeholders.

## 20. Conclusion

DisasterGuard AI demonstrates integration and presentation of multiple disaster-related information sources, a bounded experimental satellite processing path, authenticated application workflows, and resource-inventory operations. Its principal integrity decision is to keep external forecasts and experimental imagery distinct from an unready flood ML prediction. Phase 9.3 verified selected live provider paths and automated suites, but the result is a **partial demonstration pass**, not proof of scientific validity, operational flood detection, or licensing approval.

## 21. References

### Project materials

1. [Project README](./README.md).
2. [Backend README](./backend/README.md).
3. [Database README](./database/README.md).
4. [ML readiness README](./ml/README.md).
5. [Project architecture and editable diagrams](./PROJECT_ARCHITECTURE.md).

### Provider and technical references

10. Open-Meteo, [Weather API](https://open-meteo.com/en/docs).
11. Open-Meteo, [Flood API](https://open-meteo.com/en/docs/flood-api).
12. Copernicus Data Space Ecosystem, [Documentation](https://documentation.dataspace.copernicus.eu/).
13. Sentinel Hub, [Catalog API](https://docs.sentinel-hub.com/api/latest/api/catalog/).
14. Sentinel Hub, [Process API](https://docs.sentinel-hub.com/api/latest/api/process/).
15. USGS, [ComCat earthquake catalog](https://earthquake.usgs.gov/data/comcat/).
16. GDACS, [Global Disaster Alert and Coordination System](https://www.gdacs.org/).
17. FastAPI, [Documentation](https://fastapi.tiangolo.com/).
18. React, [Documentation](https://react.dev/).
19. Rasterio, [Documentation](https://rasterio.readthedocs.io/).
20. NumPy, [Documentation](https://numpy.org/doc/).

> Provider endpoints, terms, and licensing conditions can change. Consult current provider documentation and obtain institutional review before using or redistributing data.
