# DisasterGuard AI — Project Architecture

This document describes the architecture reflected in the repository. Mermaid blocks are editable source diagrams. They describe the implemented software paths, not an operational flood-warning architecture.

## 1. Component architecture

```mermaid
flowchart LR
    Browser["React + Vite browser"]
    Pages["Pages and components"]
    FrontServices["API, location and provider services"]
    API["FastAPI /api routers"]
    Auth["Bearer-token authentication"]
    Schemas["Pydantic validation"]
    Services["Backend service layer"]
    ORM["SQLAlchemy ORM"]
    SQLite["SQLite local default"]
    PG["Optional PostgreSQL/PostGIS<br/>manual setup and schema alignment"]
    OpenMeteo["Open-Meteo<br/>weather and flood API"]
    Copernicus["Copernicus Data Space<br/>OAuth, Catalog, Process"]
    Feeds["GDACS RSS / USGS ComCat"]
    Ollama["Optional local Ollama"]

    Browser --> Pages --> FrontServices --> API
    API --> Auth
    API --> Schemas --> Services
    Services --> ORM --> SQLite
    ORM -. optional configured DB .-> PG
    Services --> OpenMeteo
    Services --> Copernicus
    Services --> Feeds
    Services -. optional local integration .-> Ollama
```

The browser location and request sequencing mechanisms are frontend state/services. Provider TTL caches and request budgets are backend process-local mechanisms. Database records are not a replacement for provider source records.

## 2. Environmental evidence data flow

```mermaid
sequenceDiagram
    actor User
    participant UI as Risk Prediction UI
    participant Location as Location/request services
    participant API as Authenticated FastAPI
    participant Weather as Open-Meteo weather
    participant River as Open-Meteo Flood API (GloFAS)
    participant Satellite as Copernicus Catalog/Process

    User->>UI: Select location (latitude, longitude)
    UI->>Location: Begin location-keyed requests
    Location->>API: Current weather/assessment
    Location->>API: River forecast
    Location->>API: Satellite observation
    API->>Weather: Request current + daily forecast
    Weather-->>API: Provider values, grid/time metadata
    API->>River: Request discharge forecast
    River-->>API: Forecast values and provider metadata
    API->>Satellite: Search catalog and request bounded raster
    Satellite-->>API: Catalog item and Process raster metadata/data
    API-->>UI: Validated source-specific responses
    UI->>UI: Display providers, units, times, freshness and limits separately
    Note over Location,UI: Abort or ignore obsolete responses after location changes
    Note over Satellite,UI: Low-backscatter candidates are not confirmed flood extent
    Note over UI: Flood ML prediction remains NOT_READY / HTTP 503
```

## 3. Authentication flow

```mermaid
sequenceDiagram
    actor User
    participant UI as Browser
    participant Auth as /api/auth
    participant DB as SQLAlchemy database
    participant Protected as Protected API route

    User->>UI: Submit registration or login
    UI->>Auth: Credentials over application API
    Auth->>DB: Read/create user record
    Auth->>Auth: Verify password hash / create configured JWT
    Auth-->>UI: Bearer token and user response
    UI->>Protected: Request with Authorization: Bearer token
    Protected->>Auth: Resolve and validate token
    Auth-->>Protected: Authenticated user
    Protected-->>UI: Route response or authorization error
```

Passwords are stored as PBKDF2-HMAC-SHA256 hashes; JWT signing configuration comes from backend environment configuration. Never include secret values in documentation, screenshots, logs, or commits.

## 4. Sentinel-1 processing flow

```mermaid
flowchart TD
    Start["Selected coordinate and date range"]
    Catalog["Search Sentinel-1 Catalog"]
    Select["Filter scene metadata and select candidate"]
    Process["Request bounded Sentinel Hub Process output"]
    Validate{"Validate GeoTIFF shape, bands,<br/>CRS, georeferencing and coverage"}
    QA["Calculate raster validity and no-data QA"]
    Convert["Select valid positive VV power; convert to dB"]
    Otsu["256-bin per-scene Otsu threshold"]
    Candidates["Pixels at or below threshold<br/>= experimental low-backscatter candidates"]
    Output["Return source metadata, timestamps, footprint,<br/>raster QA and candidate geometry"]
    Reject["Return unavailable/invalid/mismatch status"]

    Start --> Catalog --> Select --> Process --> Validate
    Validate -->|valid| QA --> Convert --> Otsu --> Candidates --> Output
    Validate -->|invalid| Reject
    Note["Exact Catalog item-ID pinning is not supported by the documented Process request.<br/>Identity remains UNVERIFIED; candidates are not confirmed water/flood extent."]
    Output -. disclaimer .-> Note
```

The service checks the returned acquisition time and a recognizable returned product-path identifier where available, alongside request/area constraints. Those checks do not prove exact item pinning. Otsu is an experimental scene-derived split; no permanent-water comparison or independent accuracy evaluation is performed.

## 5. Flood prediction readiness flow

```mermaid
flowchart TD
    Request["Authenticated flood prediction request"]
    Readiness["Check validated data and evaluation readiness"]
    Complete{"Required training and evaluation evidence complete?"}
    Blocked["Current state: NOT_READY"]
    Error["Return HTTP 503 / unavailable message"]
    Future["Future gate: review authorized labels, splits,<br/>baseline and independent evaluation"]
    Eligible["Only after documented readiness review"]

    Request --> Readiness --> Complete
    Complete -->|No — current project state| Blocked --> Error
    Complete -->|Future, not current| Future --> Eligible
    External["GloFAS remains an external discharge forecast"]
    Candidate["Sentinel output remains experimental candidates"]
    External -. does not satisfy ML gate .-> Readiness
    Candidate -. does not satisfy ML gate .-> Readiness
```

## 6. Data ownership and persistence notes

- **Browser state:** selected location, UI state, and request sequencing.
- **Provider evidence:** returned by Open-Meteo, Copernicus, GDACS, and USGS; source time and retrieval time must remain distinguishable.
- **Application records:** users, resources, alerts, simulations, reports/reviews, and collected observations use SQLAlchemy models.
- **Local database:** SQLite is the default when `DATABASE_URL` is unset.
- **Alternative database scripts:** PostgreSQL/PostGIS SQL scripts require manual application and explicit alignment with ORM models. The application does not automatically run those migrations.
- **Digital Twin:** frontend scenario frames are deterministic display state; not a hydrodynamic result.
