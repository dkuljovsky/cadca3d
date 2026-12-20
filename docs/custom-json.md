# custom.json

`public/data/custom.json` is loaded at startup (`main.js`) and merged into the generated city data. Use it for manual additions/overrides without editing the generated `public/data/city.json`.

Coordinates use the app's local map coordinates (meters), the same `x`/`z` values shown in the URL (`?x=...&z=...`).

## Top-level structure

```json
{
  "buildings": [],
  "removeBuildings": [],
  "fences": [],
  "models": []
}
```

All sections are optional. Missing/invalid sections are ignored.

## Models (`models`)

Loads GLTF/GLB files via `THREE.GLTFLoader` (`loadCustomModels` in `src/main.js`).

```json
{
  "models": [
    {
      "name": "Mestsky urad Cadca",
      "url": "models/mestsky-urad-cadca.glb",
      "pos": [-660.9, 433.5],
      "yOffset": 0,
      "rot": 0,
      "scale": 1,
      "collision": { "type": "box", "w": 20, "d": 12 },
      "castShadow": true,
      "receiveShadow": true
    }
  ]
}
```

Fields:

- `url` (required): model URL/path. Files placed in `public/` are served from app root (e.g. `public/models/foo.glb` -> `"url": "models/foo.glb"`).
- `name` (optional): scene object name.
- `pos` (required): position.
  - `[x, z]` - places model on terrain at `terrain.heightAt(x, z) + yOffset`.
  - `[x, y, z]` - uses explicit world Y (no terrain auto-height).
- `yOffset` (optional, default `0`): vertical offset in meters when using `[x, z]` form.
- `rot` / `ry` (optional, degrees): yaw rotation around Y.
- `rx`, `rz` (optional, degrees): pitch/roll rotations.
- `scale` (optional, default `1`): uniform number or `[sx, sy, sz]`.
- `castShadow` / `receiveShadow` (optional, default `true`).
- `collision` (optional): adds a player collision shape.
  - `true` - default box/circle behavior.
  - `{ "type": "box", "w": 20, "d": 12, "ox": 0, "oz": 0 }` - axis box in model-local footprint, rotated by `rot`.
  - `{ "type": "circle", "radius": 5, "sides": 12 }` - polygonal circle.

Notes:

- Model load failures are logged to console (`[custom-model] failed ...`) and do not stop app boot.
- The entry is added to `city.models`; existing generated models are kept.

## Buildings (`buildings`)

Custom building entries are appended to `city.buildings`. They use the same shape as generated buildings (flat footprint `p`, height/levels/material fields, etc.).

```json
{
  "buildings": [
    {
      "p": [100, 200, 110, 200, 110, 210, 100, 210],
      "h": 12,
      "levels": 3,
      "wall": "#d8d2c8",
      "roof": "#8a6a5a",
      "roofShape": "gabled"
    }
  ]
}
```

### Replace an existing building

Add `replace` with a matching rule; the matching building is removed before the custom one is added.

```json
{
  "buildings": [
    {
      "replace": { "name": "Mestsky urad" },
      "p": [ ... ],
      "h": 15
    }
  ]
}
```

## Remove buildings (`removeBuildings`)

Removes generated/custom-matched buildings before custom buildings are appended.

```json
{
  "removeBuildings": [
    { "name": "Exact landmark name" },
    { "lmType": "church" },
    { "near": [-660.9, 433.5], "r": 25 }
  ]
}
```

Rule fields:

- `name`: matches `building.lm.n` exactly.
- `lmType`: matches `building.lm.t` (used when `name` is not set).
- `near`: `[x, z]` map point; `r`/`radius` defaults to `20` meters (matches building centroid within radius).

A rule matches if any provided condition matches.

## Fences / walls (`fences`)

Custom fences are appended to `city.fences` and rendered by `buildFences()` (`src/nature/streetFurniture.js`).

```json
{
  "fences": [
    {
      "t": "fence",
      "h": 1.5,
      "p": [-100, 200, -120, 220, -140, 230]
    }
  ]
}
```

Fields:

- `p` (required): flat polyline `[x1,z1,x2,z2,...]`.
- `t` (optional, default `fence`): type. Supported visual types include `fence`, `wall`, `retaining_wall`, `city_wall`, `hedge`, `handrail`, `guard_rail`, `cable_barrier`, `chain`. `ditch` is ignored (not a visible 3D barrier).
- `h` (optional): height in meters (clamped by renderer).

## Workflow tips

- Start dev server (`npm run dev`) and use URL coords to pick positions.
- Keep asset files under `public/` so they are served by Vite.
- After changing `custom.json`, reload the page.
- For GLB placement, set a rough `pos` first, then fine-tune `rot`, `scale`, and `yOffset`.
