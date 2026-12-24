# Green land-cover overlay

`public/data/lcm.bin` is baked from the Copernicus land-cover GeoTIFF in `.cache/` (`coverage.tiff` / `lcm.tiff`), then corrected with manual overlays stored in `data/`. Both overlay files are optional and tracked in git; base data stays untouched.

The grid is `1024 × 1024` (~12.6 × 13.7 m per cell) and matches the terrain grid. Classes:

| Class | Name     | Colour    |
| ----- | -------- | --------- |
| 0     | none     | `#fa0000` |
| 1     | forest   | `#006400` |
| 2     | grass    | `#ffff4c` |
| 3     | scrub    | `#ffbb22` |
| 4     | farmland | `#f096ff` |

`lcm.bin` drives terrain green tinting / un-paving outside OSM urban polygons and tree scatter density; OSM forest/green polygons still take precedence for their own geometry and rendering.

## Rebuilding

```bash
npm run lcm      # rebuilds public/data/lcm.bin from cache + overlays
npm run fetch    # full pipeline; also runs the same land-cover step
```

Overlays are applied in this order: Copernicus base → `green-overlay.png` → `green-overlay.geojson` (later features win).

## Raster overlay: `data/green-overlay.png`

### Creating the mask

1. Export a pixel-aligned reference image of the current land-cover grid:

   ```bash
   npm run lcm:template     # writes data/green-overlay-reference.png (1024 × 1024)
   ```

   The reference shows the current `lcm.bin` using the class colours and has exactly the same grid alignment as the terrain, including the 300 m margin.

2. Open `data/green-overlay-reference.png` in GIMP / Krita / Photoshop.
3. Add a **new transparent layer** above it and paint your corrections on that layer. Use a hard brush/pencil (no anti-aliasing) and the exact class colours from the table. Leave everything you don't want to change transparent; use the eraser to remove paint.
4. Hide or delete the reference layer (keep only your transparent correction layer visible).
5. Export as `data/green-overlay.png` as `1024 × 1024`, 8-bit, preserving transparency (RGBA or indexed PNG).
6. Rebuild and reload:

   ```bash
   npm run lcm
   ```

   The log should show `lcm: overlay green-overlay.png: … painted cells (… changed)`. Reload the app to see the result in game. The reference image is disposable and git-ignored.

Alternatively, create the PNG from scratch as a `1024 × 1024` transparent canvas aligned to the terrain grid:

- Leave cells **transparent** (alpha below 128) to keep the base or earlier overlay value.
- Paint opaque pixels using the class colours above; each opaque pixel is matched to the nearest class colour, so hard edges / hard pixels are best.
- Any PNG colour type works (RGBA, RGB, grayscale, indexed palette), non-interlaced 8-bit.

Example: paint a dark-green (`#006400`) blob over a field Copernicus misclassified, or red (`#fa0000`) to clear a false forest patch.

## Vector overlay: `data/green-overlay.geojson`

A standard WGS84 (lon/lat) GeoJSON `FeatureCollection` — draw polygons in QGIS, geojson.io, etc. and export/overwrite this file. Supported geometry: `Polygon` and `MultiPolygon` (outer ring + holes).

Each feature needs a `properties.class` (also accepts `green` / `landcover`):

- names: `forest`, `grass`, `scrub`, `farmland`, `none`
- numeric codes: `0`–`4` (table above)

`none` clears green cells to class 0. Features are applied in file order, so later features override earlier ones.

Example feature:

```json
{
  "type": "Feature",
  "properties": { "class": "grass" },
  "geometry": {
    "type": "Polygon",
    "coordinates": [
      [
        [18.7870, 49.4385],
        [18.7890, 49.4385],
        [18.7890, 49.4375],
        [18.7870, 49.4375],
        [18.7870, 49.4385]
      ]
    ]
  }
}
```

Notes:

- Polygon coordinates are WGS84 `[longitude, latitude]`, projected by the pipeline to local metres.
- The raster grid is ~12.6 × 13.7 m; finer detail won't survive in `lcm.bin`.
- To add a proper park/lawn mesh (and minimap entry) inside the paved town fabric, use OSM green polygons / existing `city.greens`; `lcm` only tints unpaved terrain and scatters trees.
