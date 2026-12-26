# Čadca 3D — walkable map

A first-person, walkable 3D map of **Čadca, Slovakia**, generated from real OpenStreetMap geometry and real elevation data. Built with [Three.js](https://threejs.org/) and [Vite](https://vite.dev/).

- **38,386 buildings** extruded from OSM footprints, with procedural facade + window textures
- **10,787 road ways** (roads, paths, tracks, steps), **325 rail ways**, **2,006 streams**, **53 water polygons**
- **2,219 green areas** (forests, parks, meadows, pitches, farmland, …)
- **Dense streamed forests**: instanced impostor trees (~180 trees/ha), generated in 250 m chunks around the camera; full-detail LOD only within 100 m
- Real terrain from **ÚGKK SR DMR 5.0 LiDAR** (~13 × 14 km, 375–907 m elevation, 1 m source resampled to 5 m)
- Day / sunset / night / sunrise lighting (real solar positions for Čadca), animated minimap, collision against every building

## Quick start

```bash
npm install
npm run dev        # http://localhost:5173
```

Open the page, click **Click to explore**, and walk around. (If the browser blocks pointer lock — e.g. inside an embedded frame — the game starts anyway and you look around by dragging with the mouse.)

## Controls

| Key                      | Action                                                                                    |
| ------------------------ | ----------------------------------------------------------------------------------------- |
| `W` `A` `S` `D` / arrows | Walk                                                                                      |
| Mouse                    | Look around (drag when pointer lock is unavailable)                                       |
| `Shift`                  | Sprint                                                                                    |
| `Space`                  | Jump (walk) / ascend (fly)                                                                |
| `C` / `Ctrl`             | Descend (fly)                                                                             |
| `F`                      | Toggle fly mode                                                                           |
| `V`                      | Toggle drive mode (arcade car: W/S throttle & brake, A/D steer, Space handbrake)          |
| `R`                      | Teleport the car to the nearest drivable road (drive mode)                                |
| `C`                      | Toggle chase / hood camera (drive mode)                                                   |
| `B`                      | Mute / unmute car sound (drive mode)                                                      |
| Mouse wheel              | Fly speed (in fly mode)                                                                   |
| `N`                      | Cycle time of day (Day → Sunset → Night → Sunrise)                                        |
| `L`                      | Toggle low performance mode                                                               |
| `P`                      | Copy a shareable link to the current view (position, height, look direction, time of day) |
| `H`                      | Hide / show the status panel                                                              |
| `M`                      | Open / close the full map                                                                 |
| `U`                      | Hide / show all UI                                                                       |
| `Esc`                    | Release the mouse                                                                         |

## How the map is made

All scene data is pre-baked into static files in `public/data/`, so the app boots without any runtime API calls:

- `city.json` — projected local-metre geometry for buildings, roads, rails, water, green areas, and `meta`
- `terrain.bin` — 1024 × 1024 height grid of `Int16` values (0.1 m units, little endian), ~12.6 × 13.7 m spacing
- `lcm.bin` / `chm.bin` — optional land-cover and canopy-height grids (when their sources are available)
- `data-manifest.json` — dataset id plus per-file byte length and SHA-256; written last by the pipeline as the commit marker, so a partial bake can never mix data generations. The app fetches data files versioned by dataset id and verifies them against the manifest
- `custom.json` — hand-maintained overlay (see below), never touched by the pipeline

### Regenerating the data

```bash
npm run fetch      # node scripts/fetch-city.mjs
```

The script:

1. Uses the cached OSM extract `.cache/zilinsky.osm.pbf` (Žilina region, from `download.openstreetmap.fr`) or downloads it via `scripts/download-pbf.mjs`.
2. Streams the PBF with `osm-pbf-parser`, keeping only ways/relations inside the Čadca bounding box.
3. Projects lat/lon to local metres, simplifies polygons/lines (Ramer–Douglas–Peucker), rounds coordinates for a compact file.
4. Downloads the **DMR 5.0** digital terrain model (ÚGKK SR, CC BY 4.0) from the national INSPIRE WCS as a 5 m mosaic over the bbox + 300 m margin (cached in `.cache/dmr5-mosaic.bin`), resamples it into the 1024² local grid, converts ellipsoidal ETRS89 heights to Bpv (subtracting the quasigeoid height), fills the small NoData area beyond the Slovak border in the north-west corner by smooth interpolation from the surrounding LiDAR heights, then sculpts road/rail beds and river channels into the heights before writing `terrain.bin`.
5. Picks the spawn point: the open street vertex nearest `SPAWN_HINT`, falling back to the densest cluster of buildings.

A full run takes about a minute when the LiDAR mosaic has to be fetched (the download is a single ~38 MB WCS response) and a few seconds from cache.

### Changing the city, area or spawn point

Edit the constants at the top of `scripts/fetch-city.mjs`:

```js
const BBOX = {
  minLat: 49.3807,
  maxLat: 49.5016,
  minLon: 18.713,
  maxLon: 18.8833,
};
const CITY_NAME = "Čadca";
const SPAWN_HINT = { lat: 49.4383, lon: 18.7895 }; // set to null for auto (densest cluster)
```

The PBF source (Žilina region) is `PBF_URL` in the same file. For a city in a different region, point it at the matching extract. Update the title / labels in `index.html` if you change the city.

Then run `npm run fetch` and restart (or let Vite reload) the dev server.

### Custom overlay and landmark models

`public/data/custom.json` can add or override buildings and place custom GLB models (put the `.glb` in `public/models/` and reference it from the overlay). It is fetched fresh on every boot and applied on top of the generated dataset, so hand-placed landmarks survive data regeneration.

### Tree impostor model

`public/models/trees.glb` holds the extracted tree/shrub models that are baked into billboard textures at startup. Regenerate and re-optimize it with:

```bash
npm run trees            # extract from .cache/vegetation.glb, then optimize
npm run optimize:trees   # just re-optimize (1024px WebP textures + meshopt geometry)
```

## Project structure

```
index.html              overlay, HUD, minimap, loading markup
src/
  main.js               boot, renderer, lighting presets, HUD, URL debug params, frame loop
  terrain.js            height sampler + terrain mesh + vertex-color land cover
  buildings/            merged wall/roof meshes, facade UVs, collision spatial hash
  player.js             first-person controller: walk, sprint, jump, fly, collision, mouse look
  car.js                arcade driving: physics, chase camera, engine audio
  minimap.js            vector top-down minimap + full map drawn live around the player
  customModels.js       custom.json overlay and landmark GLB placement
  postfx.js             bloom / FXAA / colour-grade chain
  touch.js              touch controls
  times.js / sun.js     time-of-day presets and solar position
  stars.js              night sky
  cadastral.js          cadastral parcel lookup for the status panel
  quality.js / perf.js  quality presets, adaptive resolution, stats overlay
  textures/             procedural asphalt, facade, window emissive textures
  geo.js                point-in-polygon, polyline helpers, spatial indices
  coop.js               cooperative yielding so loading stays responsive
  style.css             UI styling
  nature/               vegetation, water, surfaces and street furniture
    index.js            barrel re-exporting every nature builder
    greens.js           parks, pitches, gardens, cemeteries, landfills
    water.js            water polygons + stream ribbons
    surfaces.js         parking lots and paved squares
    trees.js            instanced forest and OSM-point trees
    treeImpostors.js    bakes trees.glb models into billboard textures
    landmarks.js        landmark ground dressing
    grounds.js          pools, running tracks, roof-only structures, stadiums
    transport.js        platforms, bus stops/stations, crossings, shelters, signals
    streetFurniture.js  gas stations, memorials, fountains, fences
    util.js             shared triangulation / distance / RNG helpers
  roads/
    index.js            barrel (subdivideFlat, addRibbon, bridgeDecks, buildRoads)
    ribbons.js          draped ribbon meshes, stairs, embankment skirts
    bridges.js          bridge deck height solver + bridge structure geometry
    decks.js            walkable deck / road-surface queries
    build.js            assembles the road, rail and bridge meshes
scripts/
  fetch-city.mjs        pipeline orchestrator: OSM + LiDAR → public/data/
  extract-trees.mjs     extracts tree/shrub species from the source pack GLB
  optimize-trees.mjs    shrinks trees.glb (WebP textures, meshopt geometry)
  download-pbf.mjs      parallel-chunk downloader for the OSM extract
  road-profile.mjs      smoothed design-grade profiles for roads/rails
  lib/
    config.mjs          paths, bbox, projection, terrain grid constants
    geo.mjs             simplification, area, point-in-polygon, clipping
    osm.mjs             PBF parsing, tag filtering, parsed-extract cache
    lidar.mjs           DMR 5.0 WCS download, NoData fill, grid sampling
    classify.mjs        road/green/water tables, building height/roof inference
    geometry.mjs        rings and polyline runs projected to local metres
    pipeline/
      layers.mjs        OSM elements → buildings/roads/greens/... layers
      sculpt.mjs        road & rail bed grading, river channel carving
      aux.mjs           optional canopy-height (CHM) and land-cover (LCM) grids
public/data/            generated dataset (city.json, terrain.bin, data-manifest.json, ...)
public/models/          trees.glb and custom landmark models
.cache/                 cached OSM extract and LiDAR mosaic (created by the fetch script)
```

## Production build

```bash
npm run build
npm run preview
```

## Debug URL parameters

Useful for screenshots and jumping around:

| Param                    | Meaning                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------- |
| `?shot=1`                | Hide overlay/HUD/minimap, skip pointer lock                                                       |
| `?x=<m>&z=<m>`           | Start at local map coordinates                                                                    |
| `?h=<m>`                 | Start at this height above ground (aerial view)                                                   |
| `?yaw=<rad>&pitch=<rad>` | Set initial look direction                                                                        |
| `?fly=1`                 | Start in fly mode                                                                                 |
| `?t=0\|1\|2\|3`          | Time of day: Day, Sunset, Night, Sunrise                                                          |
| `?nomap`                 | Hide the minimap                                                                                  |
| `?post=0`                | Disable the post-processing chain (bloom, FXAA, grade)                                            |
| `?low=1`                 | Low-performance mode: no post-fx, 1× pixel ratio, no shadows, fewer trees, shorter draw distances |
| `?adaptive=0`            | Disable adaptive resolution scaling                                                               |
| `?stats=1`               | Performance overlay: frame-time graph, draw calls, triangles, streamed tree counts                |
| `?debug`                 | Verbose console logging and the `window.__city` debug handle (also on in dev and `?shot`)         |

With `?debug`, `window.__city` exposes `{ city, terrain, player, scene, camera, renderer, applyTime, bld, roads, car, trees, surfaces, viewUrl }` for console tinkering. `viewUrl()` returns the same link that pressing `P` copies to the clipboard.

## Attribution

- Map data **© OpenStreetMap contributors**, available under the [Open Database License (ODbL)](https://www.openstreetmap.org/copyright).
- Elevation: **ÚGKK SR DMR 5.0** (1st ALS cycle digital terrain model), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), via the national INSPIRE WCS (`inspirews.skgeodesy.sk`, coverage `el__EL.GridCoverage`). Modified by 5 m resampling, conversion from ETRS89 ellipsoidal heights to Bpv and local channel/bed sculpting.
- Trees & shrubs: **Gravel Rally tree pack (27 trees, 3 seasons)** by **deni_spa** ([Sketchfab](https://sketchfab.com/3d-models/gravel-rally-tree-pack-27-trees-3-seasons-65da19fc1a4449a988f8dbaf2513ae59)), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Modified: a summer subset of trees (spruce/pine/beech/birch/oak) and low shrubs (hazel/thicket/bush/juniper/broom/scrub/bramble) is extracted to `public/models/trees.glb` and baked at runtime into billboard impostor textures for the instanced trees and scrub bushes.
