// Čadca 3D — entry point: loads the baked city data, assembles the scene,
// and runs the render loop with first-person controls, time-of-day and HUD.

import * as THREE from "three";
import { Sky } from "three/addons/objects/Sky.js";
import { createStars } from "./stars.js";
import { TIMES } from "./times.js";
import { applyCustomOverlay, loadCustomModels } from "./customModels.js";
import { createDprController, createStatsOverlay } from "./perf.js";
import { qualityPreset } from "./quality.js";
import {
  createTerrain,
  paintTerrain,
  buildTerrainMesh,
  flattenPitches,
} from "./terrain.js";
import { buildBuildings } from "./buildings/index.js";
import {
  buildRoads,
  prepareBridgeDecks,
  designRoads,
  settleRailBeds,
} from "./roads/index.js";
import { PATH_CLASSES } from "./roads/ribbons.js";
import { carveWater } from "./nature/riverbed.js";
import { levelLots } from "./nature/lots.js";
import { fillRoadBanks } from "./roads/banks.js";
import {
  buildGreens,
  buildGrass,
  buildWater,
  buildSurfaces,
  buildTrees,
  setTreeLowTier,
  buildPointTrees,
  prepareTreeImpostors,
  buildLandmarkGrounds,
  buildGasStations,
  buildTrafficSignals,
  buildCemeteries,
  buildBusStops,
  buildFountains,
  buildMarketplaces,
  buildMemorials,
  buildCrossings,
  buildShelters,
  buildPlatforms,
  buildCatenary,
  buildRoofOnly,
  buildBusStationAreas,
  buildFences,
  buildSwimmingPools,
  buildStreetLights,
  buildPowerLines,
  buildChimneys,
  buildCommTowers,
  buildHuntingStands,
  buildWaysideCrosses,
  buildWaysideShrines,
  buildSmallFurniture,
  buildFirepits,
} from "./nature/index.js";
import { buildForestCanopy } from "./nature/canopy.js";
import { buildGrandstands, buildRunningTracks } from "./nature/stadiums.js";
import { buildObservationTowers } from "./nature/observationTowers.js";
import { Player } from "./player.js";
import { Car, ChaseCamera, CarAudio } from "./car.js";
import { createMinimap } from "./minimap.js";
import { createCadastralLocator } from "./cadastral.js";
import { buildPlaceIndex, searchPlaces } from "./search.js";
import { installHeightFog } from "./heightFog.js";
import { buildTrains } from "./trains.js";

installHeightFog();
import {
  makePavementTexture,
  makeFarmlandTexture,
  makeForestFloorTexture,
  makeRubbleTexture,
} from "./textures/index.js";
import { smoothRoadBeds } from "./roads/roadbeds.js";
import { demoteTrivialTunnels } from "./roads/tunnels.js";
import { createPostFX } from "./postfx.js";
import { solarPosition, sunVector, CADCA } from "./sun.js";
import { setupTouch } from "./touch.js";
import { yieldToBrowser } from "./coop.js";

const $ = (s) => document.querySelector(s);
const params = new URLSearchParams(location.search);
const SHOT = params.has("shot"); // debug/screenshot mode: no overlay, no pointer lock
const LOW = params.get("low") === "1"; // low-performance mode: drop the expensive extras
const POST = params.get("post") !== "0" && !LOW; // ?post=0 disables the post chain
const DEBUG = params.has("debug") || SHOT || import.meta.env.DEV;
if (!DEBUG) {
  // Keep the production console clean; warnings/errors still surface.
  // Add ?debug to the URL for the full log and window.__city.
  console.log = console.info = console.debug = () => {};
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
function finiteParam(name, fallback, lo = -Infinity, hi = Infinity) {
  if (!params.has(name)) return fallback;
  const v = Number(params.get(name));
  return Number.isFinite(v) ? clamp(v, lo, hi) : fallback;
}

// Dataset manifest: written last by scripts/fetch-city.mjs after every data
// file is in place. It versions the generated files (cache-busting via ?v=)
// and lets the loader verify byte length / SHA-256, so a stale or partial
// deploy fails loudly instead of mixing city/terrain/raster generations.
async function sha256Hex(buffer) {
  if (!globalThis.crypto?.subtle) return null;
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
async function loadDataManifest() {
  let r;
  try {
    r = await fetch("data/data-manifest.json", { cache: "no-store" });
  } catch {
    return null; // offline without a service-worker copy: legacy paths below
  }
  if (r.status === 404) return null; // dataset generated before manifests
  if (!r.ok) throw new Error("data/data-manifest.json: HTTP " + r.status);
  const m = await r.json();
  if (
    !m ||
    typeof m !== "object" ||
    typeof m.datasetId !== "string" ||
    !m.datasetId ||
    !m.files ||
    typeof m.files !== "object" ||
    !m.files["city.json"] ||
    !m.files["terrain.bin"]
  )
    throw new Error("data/data-manifest.json: invalid manifest");
  return m;
}
function dataUrl(manifest, name) {
  return manifest
    ? `data/${name}?v=${encodeURIComponent(manifest.datasetId)}`
    : `data/${name}`;
}
async function fetchDataBuffer(manifest, name) {
  const r = await fetch(dataUrl(manifest, name));
  if (!r.ok) throw new Error(`data/${name}: HTTP ` + r.status);
  const buf = await r.arrayBuffer();
  const expected = manifest?.files?.[name];
  if (expected?.bytes != null && buf.byteLength !== expected.bytes)
    throw new Error(
      `data/${name}: expected ${expected.bytes} bytes, got ${buf.byteLength} (stale or partial dataset?)`,
    );
  if (expected?.sha256) {
    const actual = await sha256Hex(buf);
    if (actual && actual !== expected.sha256)
      throw new Error(
        `data/${name}: checksum mismatch (stale or partial dataset?)`,
      );
  }
  return buf;
}
function validateCityData(city) {
  const meta = city?.meta;
  const t = meta?.terrain;
  const finitePair = (a) =>
    Array.isArray(a) && a.length >= 2 && a.every((v) => Number.isFinite(v));
  if (!meta || typeof meta.name !== "string" || !meta.name)
    throw new Error("data/city.json: missing meta.name");
  if (
    !t ||
    !Number.isInteger(t.nx) ||
    t.nx < 2 ||
    !Number.isInteger(t.nz) ||
    t.nz < 2 ||
    ![t.x0, t.z0, t.stepX, t.stepZ, t.base, t.scale].every(Number.isFinite) ||
    t.stepX <= 0 ||
    t.stepZ <= 0 ||
    t.scale === 0
  )
    throw new Error("data/city.json: invalid terrain metadata");
  if (!finitePair(meta.spawn))
    throw new Error("data/city.json: invalid spawn point");
  for (const key of ["buildings", "roads", "greens", "waters"])
    if (!Array.isArray(city[key]))
      throw new Error(`data/city.json: missing ${key} array`);
  const b = meta.bounds;
  if (
    b &&
    (![b.x0, b.z0, b.x1, b.z1].every(Number.isFinite) ||
      b.x1 <= b.x0 ||
      b.z1 <= b.z0)
  )
    throw new Error("data/city.json: invalid bounds");
}

const loadingFill = $("#loading-fill");
const loadingDetail = $("#loading-detail");
function setLoading(pct, text) {
  loadingFill.style.width = pct + "%";
  if (text) loadingDetail.textContent = text;
}
// Let the browser paint the loading screen between build phases. Background
// tabs can pause requestAnimationFrame indefinitely, so fall back to a timer
// rather than stalling startup on a paint that cannot happen.
const nextFrame = () =>
  new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    requestAnimationFrame(() => setTimeout(finish, 0));
    setTimeout(finish, 100);
  });

// ---------------------------------------------------------- menu & settings
// The town is not built until the user presses Start. States:
// menu -> building -> ready -> playing <-> paused (Esc). Settings persist
// in localStorage and apply live once the game exists.
const SETTINGS_KEY = "cadca3d-settings";
const settings = {
  quality: LOW ? "low" : "full",
  time: 0,
  sens: 100, // percent
  fov: 70,
  minimap: !params.has("nomap"),
  status: true,
  sound: true,
};
try {
  const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    // Validate every persisted value: an old schema or a hand-edited /
    // corrupted entry must never turn into NaN FOV, sensitivity or time.
    if (raw.quality === "full" || raw.quality === "low")
      settings.quality = raw.quality;
    if (Number.isFinite(raw.time))
      settings.time = clamp(Math.trunc(raw.time), 0, TIMES.length - 1);
    if (Number.isFinite(raw.sens)) settings.sens = clamp(raw.sens, 50, 200);
    if (Number.isFinite(raw.fov)) settings.fov = clamp(raw.fov, 60, 90);
    for (const key of ["minimap", "status", "sound"])
      if (typeof raw[key] === "boolean") settings[key] = raw[key];
  }
} catch {
  /* private mode etc: defaults are fine */
}
if (LOW) settings.quality = "low";
if (params.has("nomap")) settings.minimap = false;
const saveSettings = () => {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* ignore */
  }
};

let uiState = SHOT ? "playing" : "menu";
const TOUCH_UI = window.matchMedia("(hover: none)").matches;
let paused = false;
let game = null; // filled in by boot() once player/car/UI hooks exist

const overlayEl = $("#overlay");
const startBtn = $("#start-btn");
const settingsBtn = $("#settings-btn");
const settingsEl = $("#settings");
const progressEl = $("#menu-progress");
const eyebrowEl = $("#menu-eyebrow");
const fineEl = $("#menu-fine");

function setUiState(state) {
  uiState = state;
  paused = state === "paused";
  if (state === "menu") {
    startBtn.textContent = "Štart";
    startBtn.disabled = false;
    if (fineEl) fineEl.textContent = "Svet sa stavia až po stlačení Štart.";
  } else if (state === "building") {
    startBtn.textContent = "Staviam…";
    startBtn.disabled = true;
    progressEl.classList.remove("hidden");
    if (fineEl) fineEl.textContent = "Generujem budovy, ulice, lesy a terén.";
  } else if (state === "ready") {
    $("#place-search").classList.remove("hidden");
    startBtn.textContent = "Vstúpiť";
    startBtn.disabled = false;
    progressEl.classList.add("hidden");
    if (fineEl)
      fineEl.textContent = TOUCH_UI
        ? "Ťuknutím na Vstúpiť začnite. MENU otvorí nastavenia."
        : "Kurzor myši sa uzamkne. Esc otvorí menu.";
    if (TOUCH_UI) setTimeout(() => game?.resume(), 60);
  } else if (state === "paused") {
    $("#place-search").classList.remove("hidden");
    eyebrowEl.textContent = "Pozastavené";
    startBtn.textContent = "Pokračovať";
    startBtn.disabled = false;
    settingsEl.classList.remove("hidden");
    settingsBtn.setAttribute("aria-expanded", "true");
    if (fineEl)
      fineEl.textContent = TOUCH_UI
        ? "V hre ťuknite na MENU a vrátite sa sem."
        : "V hre stlačte Esc a vrátite sa sem.";
  } else if (state === "error") {
    eyebrowEl.textContent = "Načítanie zlyhalo";
    startBtn.textContent = "Skúsiť znova";
    startBtn.disabled = false;
  } else if (state === "playing") {
    eyebrowEl.textContent = "3D mapa · OpenStreetMap";
  }
}

settingsBtn.addEventListener("click", () => {
  const open = settingsEl.classList.toggle("hidden") === false;
  settingsBtn.setAttribute("aria-expanded", String(open));
});

// --- place search: index is built in boot() from the city data; choosing a
// result teleports there and resumes. Diacritics-insensitive ("oscadnica").
// A native <datalist> renders the suggestions as a browser overlay, so the
// menu panel never reflows/resizes while typing. Options are repopulated
// from our ranked matches on each keystroke; the option value carries the
// type label so same-name places stay distinguishable.
const searchInput = $("#place-search-input");
const searchList = $("#place-search-list");
let searchMatches = [];
const searchOptionValue = (place) => `${place.name} — ${place.label}`;
function chooseSearchPlace(place) {
  if (!place || !game) return;
  searchMatches = [];
  searchList.innerHTML = "";
  searchInput.value = "";
  game.teleportTo(place);
  game.resume();
}
searchInput.addEventListener("input", () => {
  // Picking a datalist option sets the input to its exact value.
  const picked = searchMatches.find(
    (place) => searchOptionValue(place) === searchInput.value,
  );
  if (picked) {
    chooseSearchPlace(picked);
    return;
  }
  searchMatches = game ? game.searchPlaces(searchInput.value) : [];
  searchList.innerHTML = "";
  for (const place of searchMatches) {
    const opt = document.createElement("option");
    opt.value = searchOptionValue(place);
    searchList.appendChild(opt);
  }
});
searchInput.addEventListener("keydown", (e) => {
  if (e.code === "Enter") {
    e.preventDefault();
    chooseSearchPlace(searchMatches[0]);
  }
  e.stopPropagation();
});

// --- settings controls
const timeSelect = $("#set-time");
TIMES.forEach((t, i) => {
  const opt = document.createElement("option");
  opt.value = String(i);
  opt.textContent = t.name;
  timeSelect.appendChild(opt);
});
function syncSettingsUi() {
  document
    .querySelectorAll("#set-quality button")
    .forEach((b) =>
      b.classList.toggle("active", b.dataset.quality === settings.quality),
    );
  timeSelect.value = String(settings.time);
  $("#set-sens").value = String(settings.sens);
  $("#set-fov").value = String(settings.fov);
  $("#set-minimap").checked = settings.minimap;
  $("#set-status").checked = settings.status;
  $("#set-mute").checked = !settings.sound;
}
function applySettings() {
  saveSettings();
  syncSettingsUi();
  if (!game) return;
  game.player.lookSens = 0.0022 * (settings.sens / 100);
  game.camera.fov = settings.fov;
  game.camera.updateProjectionMatrix();
  game.player._baseFov = settings.fov;
  game.chaseCam.baseFov = settings.fov;
  game.carAudio.muted = !settings.sound;
  game.hud.classList.toggle(
    "hidden",
    !settings.status || uiState !== "playing",
  );
  if (uiState === "playing")
    game.mmWrap.classList.toggle("hidden", !settings.minimap);
  if (game.qualityReady && (settings.quality === "low") !== game.isLowQuality())
    game.applyQuality(settings.quality === "low");
  if (game.timeIndex() !== settings.time) game.applyTime(settings.time);
}
document.querySelectorAll("#set-quality button").forEach((b) =>
  b.addEventListener("click", () => {
    settings.quality = b.dataset.quality;
    applySettings();
  }),
);
timeSelect.addEventListener("change", () => {
  settings.time = parseInt(timeSelect.value, 10) || 0;
  applySettings();
});
$("#set-sens").addEventListener("input", (e) => {
  settings.sens = parseInt(e.target.value, 10) || 100;
  applySettings();
});
$("#set-fov").addEventListener("input", (e) => {
  settings.fov = parseInt(e.target.value, 10) || 70;
  applySettings();
});
for (const [id, key] of [
  ["#set-minimap", "minimap"],
  ["#set-status", "status"],
])
  $(id).addEventListener("change", (e) => {
    settings[key] = e.target.checked;
    applySettings();
  });
$("#set-mute").addEventListener("change", (e) => {
  settings.sound = !e.target.checked;
  applySettings();
});
const fullscreenEl = document.documentElement;
const fullscreenCheck = $("#set-fullscreen");
const fullscreenRow = $("#set-fullscreen-row");
const canFullscreen =
  !!(fullscreenEl.requestFullscreen || fullscreenEl.webkitRequestFullscreen) &&
  document.fullscreenEnabled !== false;
const isFullscreen = () =>
  !!(document.fullscreenElement || document.webkitFullscreenElement);
const syncFullscreenUi = () => {
  fullscreenCheck.checked = isFullscreen();
};
if (!canFullscreen) {
  fullscreenRow.classList.add("hidden");
} else {
  fullscreenCheck.addEventListener("change", async (e) => {
    const want = e.target.checked;
    try {
      if (want) {
        if (fullscreenEl.requestFullscreen)
          await fullscreenEl.requestFullscreen();
        else fullscreenEl.webkitRequestFullscreen();
      } else if (isFullscreen()) {
        if (document.exitFullscreen) await document.exitFullscreen();
        else document.webkitExitFullscreen?.();
      }
    } catch {
      /* browser refused full screen */
    }
    syncFullscreenUi();
  });
  document.addEventListener("fullscreenchange", syncFullscreenUi);
  document.addEventListener("webkitfullscreenchange", syncFullscreenUi);
  syncFullscreenUi();
}
syncSettingsUi();

// Esc toggles: it pauses via pointer-lock exit, and pressing it again
// in the pause menu resumes.
window.addEventListener("keydown", (e) => {
  if (e.code === "Escape" && !e.repeat && uiState === "paused" && game)
    game.resume();
});

startBtn.addEventListener("click", () => {
  if (uiState === "error") {
    // A failed boot may have half-built the scene and registered listeners,
    // so retry from a clean page; the flag re-enters boot automatically.
    try {
      sessionStorage.setItem("cadca3d-autostart-once", "1");
    } catch {
      /* reload still works, user just presses Start again */
    }
    location.reload();
  } else if (uiState === "menu") {
    setUiState("building");
    startBoot();
  } else if ((uiState === "ready" || uiState === "paused") && game) {
    game.resume();
  }
});
if (SHOT) overlayEl.classList.add("hidden");

const BOOT_LOG = params.get("bootlog") === "1";
const __bootStart = performance.now();
if (BOOT_LOG && typeof PerformanceObserver !== "undefined") {
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        console.info(
          `[boot] longtask ${e.duration.toFixed(0)} ms at ${(e.startTime - __bootStart).toFixed(0)} ms`,
        );
      }
    }).observe({ type: "longtask", buffered: true });
  } catch {
    /* longtask timing unavailable */
  }
}

async function boot() {
  let __t = __bootStart;
  const __mark = BOOT_LOG
    ? (label) => {
        const now = performance.now();
        console.info(`[boot] ${label}: ${(now - __t).toFixed(0)} ms`);
        __t = now;
      }
    : () => {};
  const pauseFrame = async () => {
    await nextFrame();
    __t = performance.now();
  };
  // ---------------------------------------------------------- renderer
  const canvas = $("#scene");
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: "high-performance",
  });
  const MAX_DPR = Math.min(
    window.devicePixelRatio || 1,
    LOW ? 1 : POST ? 1.5 : 2,
  );
  const ADAPTIVE_DPR = params.get("adaptive") !== "0" && !SHOT;
  renderer.setPixelRatio(MAX_DPR);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.shadowMap.enabled = !LOW;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 0.74;
  const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0xd3dde4, 0.00024);

  // Near/far are adjusted at runtime (updateCameraPlanes): a fixed
  // 0.2..20000 range wastes depth precision and invites z-fighting on
  // roads/markings at ground level, where most of the game is played.
  const camera = new THREE.PerspectiveCamera(
    70,
    window.innerWidth / window.innerHeight,
    0.25,
    9000,
  );

  let postfx = null;
  if (POST) {
    try {
      postfx = createPostFX(renderer, scene, camera);
    } catch (err) {
      console.warn("[postfx] disabled:", err);
    }
  }

  // ---------------------------------------------------------- load data
  setLoading(6, "načítavam dáta mapy");
  // Start downloading/baking tree impostors now, in parallel with the map
  // data and scene build, instead of serially at 78% of the loading bar.
  // The bake yields between variants, so it doesn't freeze the build.
  const treeImpostorsPromise = prepareTreeImpostors({
    maxAnisotropy: maxAniso,
    size: LOW ? 256 : 512,
  }).catch((err) => {
    console.warn("[trees] impostor bake failed, using procedural trees:", err);
    return null;
  });
  const manifest = await loadDataManifest();
  const [cityBuf, tbuf] = await Promise.all([
    fetchDataBuffer(manifest, "city.json"),
    fetchDataBuffer(manifest, "terrain.bin"),
  ]);
  let city;
  try {
    city = JSON.parse(new TextDecoder().decode(cityBuf));
  } catch {
    throw new Error("data/city.json: invalid JSON");
  }
  validateCityData(city);
  try {
    const r = await fetch("data/custom.json", { cache: "no-store" });
    if (r.ok) {
      const custom = await r.json();
      applyCustomOverlay(city, custom);
    }
  } catch {
    /* optional */
  }
  document.title = `${city.meta.name} 3D – prechádzateľná mapa`;
  __mark("load map data");

  setLoading(15, "tvarujem terén");
  await pauseFrame();
  const terrain = createTerrain(city.meta, tbuf);
  __mark("createTerrain");
  demoteTrivialTunnels(city, terrain);
  await smoothRoadBeds(terrain, city);
  __mark("smoothRoadBeds");
  // network-wide road design: smooth, grade-limited profiles; terrain is cut/filled to match.
  // The numeric solver runs in a Web Worker so the loading screen stays responsive.
  const roadPre = await prepareBridgeDecks(city, terrain);
  __mark("prepareBridgeDecks");
  setLoading(16, "navrhujem ulice a svahy");
  const roadDesign = await designRoads(terrain, city, roadPre, {
    onProgress: (f) => setLoading(16 + f * 15),
  });
  __mark("designRoads");
  roadPre.design = roadDesign;
  // the terrain always adapts to the road: embankments instead of drops beside a raised road
  if (roadDesign) {
    await fillRoadBanks(terrain, city, roadDesign, roadPre);
    __mark("roadBanks");
  }
  // rivers/streams/ponds: dig real channels (after the road design; road corridors stay untouched)
  terrain.waterModel = await carveWater(terrain, city);
  __mark("carveWater");
  // Older generated data classified most building=chapel outlines as
  // lm.t "church" (the pipeline church pattern matched the building
  // value itself), giving tiny chapels a full church tower. The
  // pipeline is fixed; normalise here too so existing city.json
  // renders chapels with the small turret without a rerun.
  let chapelFixes = 0;
  for (const b of city.buildings || []) {
    if (b.k === "chapel" && b.lm?.t === "church") {
      b.lm = { ...b.lm, t: "chapel" };
      chapelFixes++;
    }
  }
  if (chapelFixes)
    console.info(
      `[landmarks] ${chapelFixes} chapels normalised from church towers to chapel turrets`,
    );
  await levelLots(terrain, city, { planes: roadDesign?.lotPlanes });
  flattenPitches(terrain, city);
  __mark("levelLots");
  // Final railway bed pass: terrain under rails is smoothed and kept below
  // fixed rail decks/ramps; ground rails are then drawn on this exact profile.
  await settleRailBeds(terrain, city, roadPre);
  __mark("railBeds");
  if (roadDesign)
    console.info("road design", {
      ways: roadDesign.ways,
      nodes: roadDesign.nodes,
      rounds: roadDesign.rounds,
      maxGrade: +roadDesign.worst.toFixed(3),
      overLimit: +(roadDesign.overFrac * 100).toFixed(2) + "%",
    });
  let chm = null;
  try {
    if (manifest?.files?.["chm.bin"]) {
      const buf = await fetchDataBuffer(manifest, "chm.bin");
      const { nx, nz, x0, z0, stepX, stepZ } = terrain;
      const data = new Float32Array(buf);
      if (data.length === nx * nz) {
        chm = {
          sample(x, z) {
            const gx = (x - x0) / stepX;
            const gz = (z - z0) / stepZ;
            if (gx < 0 || gz < 0 || gx > nx - 1 || gz > nz - 1) return 0;
            const x0i = Math.floor(gx),
              z0i = Math.floor(gz);
            const x1i = Math.min(nx - 1, x0i + 1),
              z1i = Math.min(nz - 1, z0i + 1);
            const tx = gx - x0i,
              tz = gz - z0i;
            const a = data[z0i * nx + x0i],
              b = data[z0i * nx + x1i],
              c = data[z1i * nx + x0i],
              d = data[z1i * nx + x1i];
            const v =
              a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz;
            return Number.isFinite(v) ? v : 0;
          },
        };
        console.log(`[chm] loaded ${nx}x${nz} canopy height grid`);
      }
    }
  } catch {
    /* optional */
  }
  let lcm = null;
  try {
    if (!manifest || manifest.files?.["lcm.bin"]) {
      const buf = await fetchDataBuffer(manifest, "lcm.bin");
      const { nx, nz } = terrain;
      const data = new Uint8Array(buf);
      if (data.length === nx * nz) {
        lcm = data;
        console.log(`[lcm] loaded ${nx}x${nz} land-cover grid`);
      }
    }
  } catch {
    /* optional */
  }
  __mark("fetch history/lcm");
  const {
    colors: terrainColors,
    pave: paveMask,
    farm: farmMask,
    forest: forestMask,
    landfill: landfillMask,
  } = await paintTerrain(terrain, city, { lcm });
  __mark("paintTerrain");
  terrain.colors = terrainColors;
  terrain.pave = paveMask;
  terrain.farm = farmMask;
  terrain.forest = forestMask;
  terrain.landfill = landfillMask;
  const terrainMesh = await buildTerrainMesh(
    terrain,
    terrainColors,
    paveMask,
    farmMask,
    forestMask,
    landfillMask,
  );
  __mark("buildTerrainMesh");
  // Ground material: vertex colours pick the hue, five tiled detail maps
  // supply the surface — grass blades/patches for meadows, concrete
  // grain/joints for paved town ground, ploughed furrows on farmland, leaf
  // litter with fallen branches under the woods, and dirt on landfills.
  // aPave / aFarm / aForest / aLfill (0..1 per vertex) blend between them.
  const grassTex = terrainMesh.material.map; // already built by buildTerrainMesh
  grassTex.anisotropy = maxAniso;
  const paveTex = makePavementTexture(maxAniso);
  const farmTex = makeFarmlandTexture(maxAniso);
  const forestTex = makeForestFloorTexture(maxAniso);
  const lfillTex = makeRubbleTexture(maxAniso);
  __mark("ground textures");
  const terrainMat = terrainMesh.material;
  terrainMat.map = grassTex;
  terrainMat.onBeforeCompile = (shader) => {
    shader.uniforms.grassMap = { value: grassTex };
    shader.uniforms.paveMap = { value: paveTex };
    shader.uniforms.farmMap = { value: farmTex };
    shader.uniforms.forestMap = { value: forestTex };
    shader.uniforms.lfillMap = { value: lfillTex };
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nattribute float aPave;\nattribute float aFarm;\nattribute float aForest;\nattribute float aLfill;\nvarying float vPave;\nvarying float vFarm;\nvarying float vForest;\nvarying float vLfill;\nvarying vec3 vWorldPos;",
      )
      .replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvPave = aPave;\nvFarm = aFarm;\nvForest = aForest;\nvLfill = aLfill;\nvWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;",
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nuniform sampler2D grassMap;\nuniform sampler2D paveMap;\nuniform sampler2D farmMap;\nuniform sampler2D forestMap;\nuniform sampler2D lfillMap;\nvarying float vPave;\nvarying float vFarm;\nvarying float vForest;\nvarying float vLfill;\nvarying vec3 vWorldPos;",
      )
      .replace(
        "#include <map_fragment>",
        `vec4 gCol = texture2D(grassMap, vMapUv);
         vec4 pCol = texture2D(paveMap, vMapUv * 0.5);
         vec4 fCol = texture2D(farmMap, vMapUv * 0.75);
         vec4 foCol = texture2D(forestMap, vMapUv);
         vec4 lfCol = texture2D(lfillMap, vMapUv);
         vec3 groundDetail = mix(gCol.rgb, pCol.rgb, clamp(vPave, 0.0, 1.0));
         groundDetail = mix(groundDetail, fCol.rgb, clamp(vFarm, 0.0, 1.0));
         groundDetail = mix(groundDetail, foCol.rgb, clamp(vForest, 0.0, 1.0));
         groundDetail = mix(groundDetail, lfCol.rgb, clamp(vLfill, 0.0, 1.0));
         diffuseColor.rgb *= groundDetail;`,
      );
  };
  terrainMat.customProgramCacheKey = () => "cadca-terrain-blend";
  terrainMat.needsUpdate = true;
  scene.add(terrainMesh);
  // World edge indicator: dashed orange border following the terrain,
  // matching the minimap rectangle.
  if (city.meta.bounds) {
    const b = city.meta.bounds;
    const pts = [];
    const edge = (x0, z0, x1, z1) => {
      const steps = 220;
      for (let i = 0; i <= steps; i++) {
        const x = x0 + ((x1 - x0) * i) / steps;
        const z = z0 + ((z1 - z0) * i) / steps;
        pts.push(new THREE.Vector3(x, terrain.heightAt(x, z) + 2.5, z));
      }
    };
    edge(b.x0, b.z0, b.x1, b.z0);
    edge(b.x1, b.z0, b.x1, b.z1);
    edge(b.x1, b.z1, b.x0, b.z1);
    edge(b.x0, b.z1, b.x0, b.z0);
    const edgeGeo = new THREE.BufferGeometry().setFromPoints(pts);
    const edgeLine = new THREE.Line(
      edgeGeo,
      new THREE.LineDashedMaterial({
        color: 0xffb454,
        dashSize: 26,
        gapSize: 18,
        linewidth: 2,
      }),
    );
    edgeLine.computeLineDistances();
    edgeLine.frustumCulled = false;
    scene.add(edgeLine);
  }

  // far ground plane so the horizon is never empty in fly mode
  const farGround = new THREE.Mesh(
    new THREE.PlaneGeometry(90000, 90000),
    new THREE.MeshLambertMaterial({ color: 0x82977b }),
  );
  farGround.rotation.x = -Math.PI / 2;
  farGround.position.y = terrain.minElev - 35;
  scene.add(farGround);

  setLoading(
    32,
    `vytváram ${city.buildings.length.toLocaleString("sk")} budov`,
  );
  await pauseFrame();
  const bld = await buildBuildings(city, terrain, maxAniso);
  __mark("buildBuildings");
  for (const m of bld.wallMeshes || (bld.wallMesh ? [bld.wallMesh] : []))
    scene.add(m);
  for (const m of bld.roofMeshes || (bld.roofMesh ? [bld.roofMesh] : []))
    scene.add(m);
  if (bld.detailMesh) scene.add(bld.detailMesh);
  const detailChunks = bld.detailChunkMeshes || [];
  for (const m of detailChunks) scene.add(m);
  const buildingLodChunks = bld.lodChunks || [];
  for (const chunk of buildingLodChunks) {
    if (chunk.farMesh) scene.add(chunk.farMesh);
  }
  if (bld.landmarkMesh) scene.add(bld.landmarkMesh);

  setLoading(58, "ukladám ulice a koľaje");
  await pauseFrame();
  // Groups with distance-LOD tiers register here; updated per frame.
  const lodUpdaters = [terrainMesh];
  const roads = await buildRoads(city, terrain, maxAniso, roadPre);
  __mark("buildRoads");
  scene.add(roads.group);
  lodUpdaters.push(roads.group);
  // Tunnel bore walls join the building collision hash so you can't walk
  // through the lining into the hillside.
  roads.tunnels?.addCollision?.(bld.collision);
  // Cut out terrain mesh inside tunnel corridors so portals & bores are never blocked by ground.
  // Sample the same smoothed floor profile as the tunnel mesh/query (coarsely enough to fit the
  // 256-segment shader buffer), so a dipping/curving floor never leaves terrain poking through it.
  if (roads.tunnels?.cutoutSegments?.length) {
    const segs = roads.tunnels.cutoutSegments;
    const maxSegs = Math.min(segs.length, 256);
    const data = new Float32Array(maxSegs * 8);
    for (let i = 0; i < maxSegs; i++) {
      const s = segs[i];
      // Pixel 0: (ax, az, yA, halfW)
      data[i * 8 + 0] = s.ax;
      data[i * 8 + 1] = s.az;
      data[i * 8 + 2] = s.yA;
      data[i * 8 + 3] = s.halfW;
      // Pixel 1: (bx, bz, yB, ceil)
      data[i * 8 + 4] = s.bx;
      data[i * 8 + 5] = s.bz;
      data[i * 8 + 6] = s.yB;
      data[i * 8 + 7] = s.ceil;
    }
    const segTex = new THREE.DataTexture(
      data,
      2,
      maxSegs,
      THREE.RGBAFormat,
      THREE.FloatType,
    );
    segTex.minFilter = THREE.NearestFilter;
    segTex.magFilter = THREE.NearestFilter;
    segTex.needsUpdate = true;
    terrainMat.onBeforeCompile = (shader) => {
      shader.uniforms.grassMap = { value: grassTex };
      shader.uniforms.paveMap = { value: paveTex };
      shader.uniforms.farmMap = { value: farmTex };
      shader.uniforms.forestMap = { value: forestTex };
      shader.uniforms.lfillMap = { value: lfillTex };
      shader.uniforms.uTunnelTex = { value: segTex };
      shader.uniforms.uTunnelCount = { value: maxSegs };
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          "#include <common>\nattribute float aPave;\nattribute float aFarm;\nattribute float aForest;\nattribute float aLfill;\nvarying float vPave;\nvarying float vFarm;\nvarying float vForest;\nvarying float vLfill;\nvarying vec3 vWorldPos;",
        )
        .replace(
          "#include <begin_vertex>",
          "#include <begin_vertex>\nvPave = aPave;\nvFarm = aFarm;\nvForest = aForest;\nvLfill = aLfill;\nvWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;",
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          "#include <common>\nuniform sampler2D grassMap;\nuniform sampler2D paveMap;\nuniform sampler2D farmMap;\nuniform sampler2D forestMap;\nuniform sampler2D lfillMap;\nuniform sampler2D uTunnelTex;\nuniform int uTunnelCount;\nvarying float vPave;\nvarying float vFarm;\nvarying float vForest;\nvarying float vLfill;\nvarying vec3 vWorldPos;",
        )
        .replace(
          "#include <map_fragment>",
          `for (int i = 0; i < 256; i++) {
             if (i >= uTunnelCount) break;
             float row = (float(i) + 0.5) / float(uTunnelCount);
             vec4 pA = texture2D(uTunnelTex, vec2(0.25, row));
             vec4 pB = texture2D(uTunnelTex, vec2(0.75, row));
             vec2 a = pA.xy;
             vec2 b = pB.xy;
             vec2 ab = b - a;
             float l2 = max(dot(ab, ab), 1e-4);
             float t = clamp(dot(vWorldPos.xz - a, ab) / l2, 0.0, 1.0);
             vec2 proj = a + ab * t;
             float d = length(vWorldPos.xz - proj);
             float roadY = mix(pA.z, pB.z, t);
             float halfW = pA.w;
             float ceilH = pB.w;
             float nx = clamp(d / max(halfW, 0.001), 0.0, 1.0);
              float archH = mix(ceilH * 0.45, ceilH, sqrt(max(0.0, 1.0 - nx * nx)));
              if (d < halfW && vWorldPos.y > roadY - 1.2 && vWorldPos.y < roadY + archH) discard;
           }
           vec4 gCol = texture2D(grassMap, vMapUv);
           vec4 pCol = texture2D(paveMap, vMapUv * 0.5);
           vec4 fCol = texture2D(farmMap, vMapUv * 0.75);
           vec4 foCol = texture2D(forestMap, vMapUv);
           vec4 lfCol = texture2D(lfillMap, vMapUv);
           vec3 groundDetail = mix(gCol.rgb, pCol.rgb, clamp(vPave, 0.0, 1.0));
           groundDetail = mix(groundDetail, fCol.rgb, clamp(vFarm, 0.0, 1.0));
           groundDetail = mix(groundDetail, foCol.rgb, clamp(vForest, 0.0, 1.0));
           groundDetail = mix(groundDetail, lfCol.rgb, clamp(vLfill, 0.0, 1.0));
           diffuseColor.rgb *= groundDetail;`,
        );
    };
    terrainMat.customProgramCacheKey = () => "cadca-terrain-tunnel-cutout-v2";
    terrainMat.needsUpdate = true;
  }

  setLoading(70, "sadím parky, rieky a lesy");
  await pauseFrame();
  const greens = await buildGreens(city, terrain, maxAniso);
  if (greens) {
    scene.add(greens);
    lodUpdaters.push(greens);
  }
  __mark("greens");
  // Grass tufts removed: alpha overdraw cost more frame time than the
  // carpet was worth. buildGrass stays in nature/grass.js if revisited.
  const grass = null;
  __mark("grass");
  const grandstands = buildGrandstands(city, terrain);
  if (grandstands) {
    scene.add(grandstands);
    lodUpdaters.push(grandstands);
  }
  const observationTowers = buildObservationTowers(
    city,
    terrain,
    bld.collision,
  );
  if (observationTowers) {
    scene.add(observationTowers);
    lodUpdaters.push(observationTowers);
  }
  const runningTracks = buildRunningTracks(city, terrain);
  if (runningTracks) {
    scene.add(runningTracks);
    lodUpdaters.push(runningTracks);
  }
  const water = await buildWater(city, terrain);
  if (water) {
    scene.add(water);
    lodUpdaters.push(water);
  }
  __mark("water");
  const surfaces = await buildSurfaces(city, terrain, maxAniso);
  if (surfaces) {
    scene.add(surfaces);
    lodUpdaters.push(surfaces);
  }
  __mark("surfaces");
  const streetLights = buildStreetLights(city, terrain, {
    roadAt: roads.roadAt,
    offRoad: roads.offCarriageway,
    lightCount: LOW ? 4 : 8,
  });
  if (streetLights) scene.add(streetLights);
  __mark("streetLights");
  const powerLines = buildPowerLines(city, terrain);
  if (powerLines) scene.add(powerLines);
  __mark("powerLines");
  const chimneys = buildChimneys(city, terrain);
  if (chimneys) scene.add(chimneys);
  __mark("chimneys");
  const commTowers = buildCommTowers(city, terrain);
  if (commTowers) scene.add(commTowers);
  __mark("commTowers");
  const huntingStands = await buildHuntingStands(city, terrain);
  if (huntingStands) scene.add(huntingStands);
  __mark("huntingStands");
  const waysideCrosses = await buildWaysideCrosses(city, terrain);
  if (waysideCrosses) {
    scene.add(waysideCrosses);
    lodUpdaters.push(waysideCrosses);
  }
  __mark("waysideCrosses");
  const waysideShrines = await buildWaysideShrines(city, terrain);
  if (waysideShrines) {
    scene.add(waysideShrines);
    lodUpdaters.push(waysideShrines);
  }
  __mark("waysideShrines");
  console.info(
    `wayside crosses ${city.waysideCrosses?.length ?? 0}, shrines ${city.waysideShrines?.length ?? 0}, street furniture ${city.furniture?.length ?? 0} (rerun fetch-city.mjs if 0)`,
  );
  const smallFurniture = await buildSmallFurniture(city, terrain);
  if (smallFurniture) {
    scene.add(smallFurniture);
    lodUpdaters.push(smallFurniture);
  }
  __mark("smallFurniture");
  const firepits = buildFirepits(city, terrain);
  if (firepits) {
    scene.add(firepits);
    lodUpdaters.push(firepits);
  }
  __mark("firepits");
  setLoading(78, "pripravujem textúry stromov");
  await pauseFrame();
  const treeImpostors = await treeImpostorsPromise;
  __mark("prepareTreeImpostors");
  setLoading(80, "generujem lesy");
  await pauseFrame();
  const trees = buildTrees(city, terrain, {
    collision: bld.collision,
    tunnelExclusion: roads.tunnelExclusion,
    maxTrees: LOW ? 45000 : 100000,
    loadRadius: LOW ? 900 : undefined,
    lcm,
    chm,
    impostors: treeImpostors,
  });

  if (trees) scene.add(trees);
  // Stream the spawn ring of forest chunks in slices: the page stays
  // responsive and the loading bar moves while the first forests are made.
  if (trees?.userData.update) {
    const [sx, sz] = city.meta.spawn;
    const cam = {
      position: { x: sx, y: terrain.heightAt(sx, sz) + 1.7, z: sz },
    };
    let lastChunks = -1;
    for (let i = 0; i < 2000; i++) {
      trees.userData.update(cam, 24);
      const n = trees.userData.chunks;
      if (n === lastChunks) break;
      lastChunks = n;
      setLoading(80 + Math.min(5, n / 12), `generujem lesy (${n} dielov)`);
      await yieldToBrowser();
    }
  }
  __mark("stream forest chunks");
  const osmTrees = buildPointTrees(city, terrain, {
    collision: bld.collision,
    tunnelExclusion: roads.tunnelExclusion,
    maxTrees: LOW ? 4000 : 12000,
    chm,
    impostors: treeImpostors,
  });
  if (osmTrees) scene.add(osmTrees);
  __mark("buildPointTrees");
  // The far canopy is fully removed in low-performance mode. It is built on
  // demand: at boot only when not low, or in the background when the quality
  // toggle goes back up.
  let lowQuality = LOW;
  let forestCanopy = null;
  let canopyBuilding = false;
  const CANOPY_MAX = 2600;
  async function growCanopy() {
    if (forestCanopy || canopyBuilding) return;
    canopyBuilding = true;
    try {
      const g = await buildForestCanopy(city, terrain, {
        onProgress: (f) => setLoading(86 + f * 4, "stíňujem vzdialený les"),
        maxDist: CANOPY_MAX,
        crown: treeImpostors?.crownColor,
      });
      if (g) {
        forestCanopy = g;
        g.visible = !lowQuality;
        scene.add(g);
      }
    } finally {
      canopyBuilding = false;
    }
  }
  if (!LOW) await growCanopy();
  __mark("canopy");
  await pauseFrame();
  // const forestCanopy = null;
  const addBuilt = async (label, make) => {
    const t0 = BOOT_LOG ? performance.now() : 0;
    const obj = await make();
    if (BOOT_LOG)
      console.info(
        `[boot]   ${label}: ${(performance.now() - t0).toFixed(0)} ms`,
      );
    if (obj) {
      scene.add(obj);
      if (obj.userData?.update) lodUpdaters.push(obj);
    }
  };
  await addBuilt("cemeteries", () => buildCemeteries(city, terrain));
  await addBuilt("gas stations", () =>
    buildGasStations(city, terrain, { collision: bld.collision }),
  );
  await addBuilt("signals", () => buildTrafficSignals(city, terrain));
  await addBuilt("bus stops", () => buildBusStops(city, terrain));
  await addBuilt("fountains", () => buildFountains(city, terrain));
  await addBuilt("marketplaces", () => buildMarketplaces(city, terrain));
  await addBuilt("memorials", () => buildMemorials(city, terrain));
  await addBuilt("crossings", () =>
    buildCrossings(city, terrain, roads.roadAt),
  );
  __mark("misc A");
  await pauseFrame();
  await addBuilt("fences", () =>
    buildFences(city, terrain, {
      roadAt: roads.roadAt,
      deckYAt: roads.deckSurfaceAt,
      groundYAt: roads.groundSurfaceAt,
      tunnelExclusion: roads.tunnelExclusion,
      deckAt: roads.bridgeInterior,
      deckEdgeAt: roads.deckEdgeAt,
    }),
  );
  await addBuilt("shelters", () => buildShelters(city, terrain));
  await addBuilt("platforms", () =>
    buildPlatforms(city, terrain, bld.collision),
  );
  await addBuilt("catenary", () =>
    buildCatenary(city, terrain, roads.deckEdgeAt),
  );
  const trains = buildTrains(city, terrain, scene);
  await addBuilt("bus station areas", () =>
    buildBusStationAreas(city, terrain),
  );
  await addBuilt("roof only", () => buildRoofOnly(city, terrain));
  await addBuilt("swimming pools", () => buildSwimmingPools(city, terrain));
  __mark("misc B");
  // Church-yard custom fence/trees removed by request.
  // const grounds = buildLandmarkGrounds(city, terrain, bld.collision);
  // if (grounds) scene.add(grounds);

  setLoading(90, "načítavam vlastné modely");
  await loadCustomModels(city, terrain, scene, bld.collision);

  setLoading(93, "kreslím minimapu");
  await pauseFrame();
  const minimap = createMinimap(city, terrain, null, undefined, {
    headingUp: true,
    north: $("#minimap-wrap .north"),
  });
  const fullmap = createMinimap(city, terrain, $("#fullmap-canvas"), 1050);
  let fullmapOpen = false;
  __mark("minimap");

  // ---------------------------------------------------------- sky & lights
  const sky = new Sky();
  sky.scale.setScalar(4000);

  // Keep the depth range as tight as the view allows: near grows and far
  // shrinks at ground level (where z-fighting bites), both relax when
  // flying high. The sky dome scales with far so it never clips.
  function updateCameraPlanes() {
    const h = Math.max(
      0,
      camera.position.y - terrain.heightAt(camera.position.x, camera.position.z),
    );
    const near = Math.min(2, Math.max(0.25, h / 400));
    const far = Math.min(18000, Math.max(9000, 9000 + h * 4));
    if (
      Math.abs(camera.near - near) / near > 0.1 ||
      Math.abs(camera.far - far) / far > 0.05
    ) {
      camera.near = near;
      camera.far = far;
      camera.updateProjectionMatrix();
      sky.scale.setScalar(far * 0.45);
    }
  }
  scene.add(sky);
  const skyU = sky.material.uniforms;
  skyU.mieCoefficient.value = 0.006;
  skyU.mieDirectionalG.value = 0.82;

  const stars = createStars();
  scene.add(stars.points);

  const hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1);
  scene.add(hemi);
  const ambient = new THREE.AmbientLight(0x8899cc, 0);
  scene.add(ambient);

  const sunLight = new THREE.DirectionalLight(0xffffff, 3);
  sunLight.castShadow = !LOW;
  sunLight.shadow.mapSize.set(1024, 1024);
  const sc = sunLight.shadow.camera;
  sc.left = -150;
  sc.right = 150;
  sc.top = 150;
  sc.bottom = -150;
  sc.near = 20;
  sc.far = 1000;
  sunLight.shadow.bias = -0.0005;
  sunLight.shadow.normalBias = 0.8;
  scene.add(sunLight);
  scene.add(sunLight.target);
  // Shadow map is expensive at this scene size; refresh only when the player
  // moves enough or occasionally for time-of-day changes.
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;

  const sunVec = new THREE.Vector3();
  const lightDir = new THREE.Vector3(0.3, 0.7, 0.4).normalize();
  let timeIndex = 0;

  // HUD elements (looked up early: applyTime() refreshes them)
  const badge = $("#mode-badge"),
    speedEl = $("#status-speed"),
    elevEl = $("#status-elev"),
    timeEl = $("#status-time"),
    statusEl = $("#status");

  // Time-of-day changes move the sun, so the (otherwise move-triggered) shadow
  // map must refresh once even if the player stands still.
  let shadowDirty = true;

  function applyTime(index) {
    timeIndex = ((index % TIMES.length) + TIMES.length) % TIMES.length;
    const P = TIMES[timeIndex];
    const sol = P.at
      ? solarPosition(new Date(P.at), CADCA.lat, CADCA.lon)
      : { elev: P.elev, azim: P.azim };
    sunVector(sol.elev, sol.azim, sunVec);
    skyU.sunPosition.value.copy(sunVec);
    skyU.rayleigh.value = P.rayleigh;
    skyU.turbidity.value = P.turbidity;
    stars.setSunDirection(sunVec);
    stars.setVisibility(P.stars ?? 0);

    sunLight.color.setHex(P.sunCol);
    sunLight.intensity = P.sun;
    hemi.color.setHex(P.hemiSky);
    hemi.groundColor.setHex(P.hemiGround);
    hemi.intensity = P.hemi;
    ambient.color.setHex(P.ambCol);
    ambient.intensity = P.amb;
    scene.fog.color.setHex(P.fog);
    scene.fog.density = P.fogD;
    for (const mat of bld.wallMats || (bld.wallMat ? [bld.wallMat] : []))
      mat.emissiveIntensity = P.emissive;
    for (const list of Object.values(treeImpostors?.byKind || {}))
      for (const v of list) {
        if (v.loMat) v.loMat.emissiveIntensity = P.treeEmissive ?? 0.24;
        if (v.hiMat) v.hiMat.emissiveIntensity = P.treeEmissive ?? 0.24;
      }
    renderer.toneMappingExposure = P.exposure;

    // Above the horizon the key light comes from the real sun; at night a
    // fixed soft moon direction keeps the town readable.
    if (sunVec.y > 0.005) lightDir.copy(sunVec);
    else lightDir.set(-0.25, 0.6, -0.3).normalize(); // moonlight direction at night
    streetLights?.userData.setNight?.(P.lamp ?? 0);
    car.setNight(P.lamp ?? 0);
    shadowDirty = true;
    updateHud();
  }

  // ---------------------------------------------------------- player
  const player = new Player({
    camera,
    dom: canvas,
    terrain,
    collision: bld.collision,
    spawn: city.meta.spawn,
    lookAt: city.meta.lookAt,
    // road decks and ground roads, plus the drawn surface of parking lots (the terrain is graded below it)
    bridgeAt: (x, z, yRef) =>
      Math.max(
        roads.bridgeAt(x, z, yRef),
        surfaces?.lotAt ? surfaces.lotAt(x, z, yRef) : -Infinity,
      ),
    tunnelAt: roads.tunnelAt,
  });
  player.bounds = city.meta.bounds;
  // touch joystick / buttons / drag-look (visible only on hover-less devices)
  const touchCtl = setupTouch({
    player,
    canvas,
    onMenu: () => {
      document.exitPointerLock?.();
      player._setFallback(false);
    },
  });

  // ---------------------------------------------------------- car
  // Simcade driving mode (V): the car is a real object in the scene, the
  // camera chases it, and the walker waits where you left it.
  const car = new Car({
    scene,
    surfaceAt: (x, z, yRef) => player.surfaceAt(x, z, yRef),
    blocked: (x, z, yRef) => player.blocked(x, z, yRef, 1.0),
    roadAt: roads.roadAt,
    tunnelAt: roads.tunnelAt,
  });
  car.setLowQuality(LOW);
  // chase / hood camera, engine + tyre sound (B mutes), headlights at night
  const chaseCam = new ChaseCamera(camera, (x, z, yRef) =>
    player.surfaceAt(x, z, yRef),
  );
  // In drive mode, mouse/touch look orbits the chase camera around the car
  // instead of rotating the on-foot player. After inactivity the camera eases
  // back behind the car (handled inside ChaseCamera).
  player.onLook = (dx, dy) => {
    if (!driveMode) return false;
    const sens = (player.lookSens * 0.55) / (1 + player.zoom * 3.2); // orbit is calmer than FPS look
    // FPS convention, same as walking: mouse right = look right (camera
    // swings left around the car), mouse up = look up. The previous
    // negated signs orbited the camera the way the mouse moved, which
    // pans the view the opposite way and feels inverted.
    chaseCam.orbitBy(dx * sens, dy * sens);
    return true;
  };
  const carAudio = new CarAudio();
  let driveMode = false;
  function resetCarToRoad() {
    const classes = city.meta.roadClasses;
    let bestD2 = Infinity,
      best = null;
    for (const r of city.roads) {
      if (r.tu) continue;
      const name = classes[r.k]?.name;
      if (!name || PATH_CLASSES.has(name)) continue;
      const p = r.p;
      for (let i = 0; i + 3 < p.length; i += 2) {
        const ax = p[i],
          az = p[i + 1],
          bx = p[i + 2],
          bz = p[i + 3];
        const dx = bx - ax,
          dz = bz - az;
        const l2 = dx * dx + dz * dz || 1e-9;
        let t = ((car.position.x - ax) * dx + (car.position.z - az) * dz) / l2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const px = ax + dx * t,
          pz = az + dz * t;
        const d2 = (car.position.x - px) ** 2 + (car.position.z - pz) ** 2;
        if (d2 < bestD2) {
          bestD2 = d2;
          best = { x: px, z: pz, dx, dz, bridge: !!r.b };
        }
      }
    }
    if (!best) {
      toast("Cesta sa nenašla");
      return;
    }
    let y = best.bridge
      ? roads.deckSurfaceAt(best.x, best.z, Infinity)
      : roads.groundSurfaceAt(best.x, best.z, Infinity);
    if (!Number.isFinite(y)) y = roads.bridgeAt(best.x, best.z, Infinity);
    if (!Number.isFinite(y)) y = terrain.heightAt(best.x, best.z);
    const dir =
      Math.sin(car.rotation) * best.dx + Math.cos(car.rotation) * best.dz;
    const rot =
      dir >= 0 ? Math.atan2(best.dx, best.dz) : Math.atan2(-best.dx, -best.dz);
    car.reset(best.x, y, best.z, rot);
    chaseCam.resetOrbit();
    chaseCam.snap();
    toast("Auto presunuté na najbližšiu cestu");
  }
  function toggleDrive() {
    driveMode = !driveMode;
    touchCtl?.setDriveMode(driveMode);
    if (driveMode) {
      // car forward is +z at rotation 0; the player's is -z, hence the PI
      car.reset(player.pos.x, player.pos.y, player.pos.z, player.yaw + Math.PI);
      chaseCam.snap();
      carAudio.start();
    } else {
      chaseCam.release();
      carAudio.update(car, false);
      car.clearSmoke();
      player.pos.copy(car.position);
      player.yaw = car.rotation + Math.PI;
      player.vy = 0;
      player.onGround = true;
    }
  }

  // Place search: index the named places in the data, teleport above the
  // chosen one in fly mode looking down at it (ground level would often
  // land inside the building itself).
  const placeIndex = buildPlaceIndex(city);
  function teleportTo(place) {
    if (driveMode) toggleDrive();
    const back = 45;
    player.pos.x = place.x;
    player.pos.z = place.z + back;
    player.pos.y =
      Math.max(
        terrain.heightAt(place.x, place.z),
        terrain.heightAt(player.pos.x, player.pos.z),
      ) + 35;
    player.yaw = 0;
    player.pitch = -0.65;
    player.fly = true;
    player.vy = 0;
    toast(place.name);
  }

  // optional URL overrides: ?x=..&z=..&h=..&yaw=..&pitch=..&fly=1&t=0|1|2
  // Invalid values fall back to the spawn/default instead of NaN-poisoning
  // the player position, and coordinates are clamped to the map bounds.
  const bounds = city.meta.bounds;
  player.pos.x = finiteParam(
    "x",
    player.pos.x,
    bounds?.x0 ?? -Infinity,
    bounds?.x1 ?? Infinity,
  );
  player.pos.z = finiteParam(
    "z",
    player.pos.z,
    bounds?.z0 ?? -Infinity,
    bounds?.z1 ?? Infinity,
  );
  if (params.has("h")) {
    player.pos.y =
      terrain.heightAt(player.pos.x, player.pos.z) +
      finiteParam("h", 0, 0, 3000);
    player.fly = true;
  } else if (params.has("x") || params.has("z")) {
    player.pos.y = terrain.heightAt(player.pos.x, player.pos.z);
  }
  player.yaw = finiteParam("yaw", player.yaw);
  player.pitch = finiteParam("pitch", player.pitch, -1.55, 1.55);
  if (params.get("fly") === "1") player.fly = true;
  if (params.has("t"))
    applyTime(clamp(Math.trunc(finiteParam("t", 0)), 0, TIMES.length - 1));
  else applyTime(settings.time);
  if (player.fly && !params.has("h")) player.pos.y += 40;

  // ---------------------------------------------------------- shareable view links
  // Rebuilds a debug URL that recreates the current view: position, height
  // (when flying), look direction and time of day. Press P in game to copy it.
  function viewUrl() {
    const p = player.pos;
    const q = new URLSearchParams();
    q.set("x", p.x.toFixed(1));
    q.set("z", p.z.toFixed(1));
    if (player.fly) {
      q.set("h", Math.max(0, p.y - terrain.heightAt(p.x, p.z)).toFixed(1));
      q.set("fly", "1");
    }
    q.set("yaw", player.yaw.toFixed(3));
    q.set("pitch", player.pitch.toFixed(3));
    q.set("t", String(timeIndex));
    return `${location.origin}${location.pathname}?${q.toString()}`;
  }

  let toastTimer = null;
  function toast(msg) {
    const el = $("#toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
  }

  function copyView() {
    const url = viewUrl();
    const short =
      `x=${player.pos.x.toFixed(1)} z=${player.pos.z.toFixed(1)}` +
      (player.fly
        ? ` h=${Math.max(0, player.pos.y - terrain.heightAt(player.pos.x, player.pos.z)).toFixed(1)}`
        : "");
    const ok = () => toast("Skopírované: " + short);
    const fallback = () => {
      // Clipboard API unavailable (permissions, focus, insecure context):
      // log it and select it in a temporary field so Ctrl+C still works.
      console.log("[view]", url);
      const ta = document.createElement("textarea");
      ta.value = url;
      ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
      document.body.appendChild(ta);
      ta.select();
      let copied = false;
      try {
        copied = document.execCommand("copy");
      } catch {
        copied = false;
      }
      ta.remove();
      if (copied) ok();
      else toast("Schránka nedostupná – " + short + " (zapísané do konzoly)");
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(url).then(ok, fallback);
    } else {
      fallback();
    }
  }
  window.addEventListener("keydown", (e) => {
    if (e.code === "KeyP" && !e.repeat) copyView();
  });

  // ---------------------------------------------------------- UI
  const overlay = $("#overlay");
  const hud = $("#hud");
  const mmWrap = $("#minimap-wrap");
  const intertitle = $("#intertitle");
  const intertitleName = $("#intertitle-name");

  // Cadastral crossing: quiet on the initial territory, then briefly title the
  // newly entered territory whenever a boundary=cadastral polygon changes.
  let intertitleTimer = null;
  function showIntertitle(name) {
    if (!intertitle || !intertitleName || !name) return;
    intertitleName.textContent = name;
    intertitle.classList.add("show");
    clearTimeout(intertitleTimer);
    intertitleTimer = setTimeout(
      () => intertitle.classList.remove("show"),
      3200,
    );
  }
  const cadastralAt = createCadastralLocator(city.cadastrals);
  let currentCadastral = cadastralAt(player.pos.x, player.pos.z);
  function updateCadastral() {
    const focus = driveMode ? car.position : player.pos;
    const next = cadastralAt(focus.x, focus.z);
    if (next === currentCadastral) return;
    currentCadastral = next;
    if (next?.name && !paused && uiState === "playing")
      showIntertitle(next.name);
  }

  function showPlaying() {
    setUiState("playing");
    overlay.classList.add("hidden");
    hud.classList.toggle("hidden", !settings.status);
    document.body.classList.add("playing");
    mmWrap.classList.toggle("hidden", !settings.minimap);
  }
  function showPaused() {
    // Esc (pointer-lock exit) lands here: simulation pauses, menu shows
    setUiState("paused");
    overlay.classList.remove("hidden");
    hud.classList.add("hidden");
    document.body.classList.remove("playing");
    mmWrap.classList.add("hidden");
    fullmapOpen = false;
    $("#fullmap").classList.add("hidden");
    carAudio.update(car, false);
  }

  player.onLockChange = (locked) => (locked ? showPlaying() : showPaused());
  canvas.addEventListener("click", () => {
    if (SHOT || player.fallbackActive || uiState !== "playing") return;
    if (document.pointerLockElement !== canvas) player.requestLock();
  });

  player.onAction = (code) => {
    if (paused) return;
    if (code === "KeyN") {
      applyTime(timeIndex + 1);
      settings.time = timeIndex;
      applySettings();
    } else if (code === "KeyH") {
      settings.status = !settings.status;
      applySettings();
    } else if (code === "KeyM") {
      fullmapOpen = !fullmapOpen;
      $("#fullmap").classList.toggle("hidden", !fullmapOpen);
      if (fullmapOpen) fullmap.invalidate();
    } else if (code === "KeyU") {
      document.body.classList.toggle("ui-hidden");
    } else if (code === "KeyL") {
      settings.quality = lowQuality ? "full" : "low";
      applySettings();
    } else if (code === "KeyV") toggleDrive();
    else if (code === "KeyR" && driveMode) resetCarToRoad();
    else if (code === "KeyC" && driveMode)
      chaseCam.toggle(); // chase <-> hood view
    else if (code === "KeyB" && driveMode) {
      settings.sound = !carAudio.toggleMute();
      applySettings();
    }
  };

  // hand the menu/settings layer its hooks into the running game
  game = {
    player,
    car,
    carAudio,
    chaseCam,
    camera,
    hud,
    mmWrap,
    applyTime,
    applyQuality,
    isLowQuality: () => lowQuality,
    timeIndex: () => timeIndex,
    resume: () => player.requestLock(),
    searchPlaces: (q) => searchPlaces(placeIndex, q),
    teleportTo,
    qualityReady: false, // applyQuality needs the DPR controller (below)
  };
  applySettings();

  function updateHud() {
    badge.textContent = driveMode ? "JAZDA" : player.fly ? "LET" : "CHÔDZA";
    statusEl.classList.toggle("flying", player.fly && !driveMode);
    speedEl.textContent = driveMode
      ? Math.round(car.speedMs * 3.6) +
        " km/h · " +
        (car.gear < 0 ? "R" : car.gear + 1)
      : player.speed.toFixed(1) + " m/s";
    elevEl.textContent =
      Math.round(driveMode ? car.position.y : player.pos.y) + " m";
    timeEl.textContent = TIMES[timeIndex].name;
  }

  // ---------------------------------------------------------- resize
  function onResize() {
    const w = window.innerWidth,
      h = window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    if (postfx) postfx.setSize(w, h);
  }
  window.addEventListener("resize", onResize);

  const dpr = createDprController({
    renderer,
    maxDpr: MAX_DPR,
    getPostfx: () => postfx,
  });

  // ---------------------------------------------------------- quality toggle
  // L switches between full quality and a low-performance mode at runtime:
  // post-fx off, 1x pixel ratio, no far canopy, shorter draw distances, a
  // smaller streamed forest ring and rarer shadow refreshes. (?low=1 at boot
  // additionally disables shadows entirely.)
  let shadowStep = qualityPreset(LOW, MAX_DPR).shadowStep;
  let DETAIL_DISTANCE = qualityPreset(LOW, MAX_DPR).detail;
  let BUILDING_NEAR_DISTANCE = qualityPreset(LOW, MAX_DPR).buildingNear;
  let BUILDING_DISTANCE = qualityPreset(LOW, MAX_DPR).buildings;
  function applyQuality(low) {
    lowQuality = low;
    const q = qualityPreset(low, MAX_DPR);
    dpr.apply(q.dpr);
    DETAIL_DISTANCE = q.detail;
    BUILDING_NEAR_DISTANCE = q.buildingNear;
    BUILDING_DISTANCE = q.buildings;
    shadowStep = q.shadowStep;
    if (forestCanopy) forestCanopy.visible = !low;
    else if (!low) growCanopy(); // built in the background, added when ready
    trees?.userData.setLoadRadius?.(q.trees);
    grass?.userData.setQuality?.(low);
    // Tree shadows are a full-quality extra: off in low-perf mode.
    if (trees) trees.userData.shadows = !low;
    setTreeLowTier(trees, low);
    setTreeLowTier(osmTrees, low);
    for (const root of [trees, osmTrees]) {
      root?.traverse?.((o) => {
        if (o.isInstancedMesh && /crowns|trunks/.test(o.name || "")) {
          o.userData.castFull ??= o.castShadow;
          o.castShadow = low ? false : o.userData.castFull;
        }
      });
    }
    car.setLowQuality(low);
    // the post chain is created lazily: it may never have existed in ?low=1
    if (!low && !postfx) {
      try {
        postfx = createPostFX(renderer, scene, camera);
      } catch (err) {
        console.warn("[postfx] disabled:", err);
        postfx = null;
      }
    }
    dpr.reset();
    toast(low ? "Nízkovýkonový režim" : "Plná kvalita");
  }
  if (game) {
    game.qualityReady = true;
    applySettings();
  }

  // ---------------------------------------------------------- loop
  let lastTime = performance.now();
  let hudTimer = 0;
  let shadowX = NaN,
    shadowZ = NaN;
  let prevFocusX = NaN,
    prevFocusZ = NaN;
  const _shadowUp = new THREE.Vector3();
  const _shadowRight = new THREE.Vector3();
  const _shadowFwd = new THREE.Vector3();
  const _shadowCentre = new THREE.Vector3();

  // Ornamental building detail (trim, chimneys, parapets, balconies) and the
  // building walls/roofs are merged into spatial buckets; only buckets near
  // the camera are drawn. This keeps the nearby streets rich while the distant
  // town stays cheap - and makes frustum culling effective.
  let buildingNearCount = 0;
  let buildingFarCount = 0;
  let buildingHiddenCount = 0;

  function updateBuildingLod(cam) {
    buildingNearCount = 0;
    buildingFarCount = 0;
    buildingHiddenCount = 0;
    const px = cam.position.x,
      py = cam.position.y,
      pz = cam.position.z;
    for (const chunk of buildingLodChunks) {
      const c = chunk.center;
      const dx = c.x - px,
        dy = c.y - py,
        dz = c.z - pz;
      const edgeDistance =
        Math.sqrt(dx * dx + dy * dy + dz * dz) - chunk.radius;
      // Small hysteresis prevents chunks flickering at the LOD boundary.
      const wasNear = chunk.mode === "near";
      const nearLimit = BUILDING_NEAR_DISTANCE + (wasNear ? 90 : -90);
      const near = edgeDistance < nearLimit;
      const far = !near && edgeDistance < BUILDING_DISTANCE;
      const mode = near ? "near" : far ? "far" : "hidden";
      if (mode !== chunk.mode) {
        chunk.mode = mode;
        for (const mesh of chunk.nearMeshes) mesh.visible = near;
        chunk.farMesh.visible = far;
      }
      if (near) buildingNearCount++;
      else if (far) buildingFarCount++;
      else buildingHiddenCount++;
    }
  }

  function cullByDistance(list, distance, cam) {
    const cx = cam.position.x,
      cy = cam.position.y,
      cz = cam.position.z;
    for (let i = 0; i < list.length; i++) {
      const mesh = list[i];
      const c = mesh.userData.center;
      if (!c) continue;
      const dx = c.x - cx,
        dy = c.y - cy,
        dz = c.z - cz;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) - mesh.userData.radius;
      const limit = mesh.visible ? distance + 45 : distance;
      mesh.visible = d < limit;
    }
  }
  function updateDetailChunks(cam) {
    if (detailChunks.length) cullByDistance(detailChunks, DETAIL_DISTANCE, cam);
    if (buildingLodChunks.length) updateBuildingLod(cam);
  }

  // ---------------------------------------------------------- perf overlay (?stats=1)
  const stats = params.has("stats")
    ? createStatsOverlay(
        renderer,
        () =>
          `trees ${(trees?.userData.count ?? 0).toLocaleString("en")} / ${trees?.userData.chunks ?? 0} chunks` +
          `\nbuildings near/far/hidden ${buildingNearCount}/${buildingFarCount}/${buildingHiddenCount}` +
          `\ngrass ${grass?.userData.visibleChunks ?? 0}/${grass?.userData.builtChunks ?? 0} visible/cached chunks, ${(grass?.userData.visibleInstances ?? 0).toLocaleString("en")} tufts` +
          `\nterrain chunks ${terrainMesh.userData.chunkCount} · ${(terrainMesh.userData.triangleCount / 1e6).toFixed(2)}M tris`,
      )
    : null;

  function frame() {
    const now = performance.now();
    const dt = Math.min((now - lastTime) / 1000, 0.05);
    lastTime = now;

    if (paused) {
      // menu open: keep rendering the scene behind it, freeze gameplay
    } else if (driveMode) {
      const k = player.keys;
      car.update(dt, {
        throttle:
          (k.has("KeyW") || k.has("ArrowUp") ? 1 : 0) -
          (k.has("KeyS") || k.has("ArrowDown") ? 1 : 0),
        handbrake: k.has("Space"),
        steerTarget:
          (k.has("KeyA") || k.has("ArrowLeft") ? 1 : 0) -
          (k.has("KeyD") || k.has("ArrowRight") ? 1 : 0),
      });
      if (city.meta.bounds) {
        const b = city.meta.bounds,
          m = 3;
        car.position.x = Math.max(b.x0 + m, Math.min(b.x1 - m, car.position.x));
        car.position.z = Math.max(b.z0 + m, Math.min(b.z1 - m, car.position.z));
      }
      chaseCam.update(dt, car);
      carAudio.update(car, true);
    } else {
      player.update(dt);
      car.fadeSkidMarks(dt);
    }
    if (!paused) updateCadastral();

    // adaptive pixel ratio (paused while the manual quality toggle owns
    // the pixel ratio)
    dpr.update(dt, ADAPTIVE_DPR && !lowQuality);

    updateCameraPlanes();
    trains?.update(dt);

    // sky dome and star field follow the camera
    sky.position.copy(camera.position);
    stars.points.position.copy(camera.position);
    stars.update(
      now * 0.001,
      renderer.getPixelRatio() *
        Math.min(2.2, Math.max(0.8, window.innerHeight / 1080)),
    );
    streetLights?.userData.update?.(
      camera.position,
      renderer.domElement.height,
      camera.projectionMatrix.elements[5],
    );
    powerLines?.userData.update?.(camera.position);
    huntingStands?.userData.update?.(camera.position);
    commTowers?.userData.update?.(camera.position);
    for (const o of lodUpdaters) o.userData.update?.(camera.position);

    // Shadow box follows the active view, biased toward where it looks.
    // The map is cached (autoUpdate off) and re-rendered when the box has
    // moved enough — but anything that MOVES (the car, the player in fly
    // mode) casts a shadow from the cached map, so while driving or moving
    // fast it must refresh every frame or the car's shadow lags seconds
    // behind and jumps. The box centre is snapped to the shadow texel grid
    // in light space so edges don't shimmer as it follows.
    const focus = driveMode ? car.position : player.pos;
    const fx = driveMode ? Math.sin(car.rotation) : -Math.sin(player.yaw),
      fz = driveMode ? Math.cos(car.rotation) : -Math.cos(player.yaw);
    const tx = focus.x + fx * 70,
      tz = focus.z + fz * 70;
    const sdx = tx - shadowX,
      sdz = tz - shadowZ;
    const focusSpeed =
      dt > 0 && Number.isFinite(prevFocusX)
        ? Math.hypot(focus.x - prevFocusX, focus.z - prevFocusZ) / dt
        : 0;
    prevFocusX = focus.x;
    prevFocusZ = focus.z;
    const movingFast = driveMode || focusSpeed > 8;
    if (
      shadowDirty ||
      !Number.isFinite(shadowX) ||
      movingFast ||
      sdx * sdx + sdz * sdz > shadowStep * shadowStep
    ) {
      // snap the target to the texel grid (300 m box / 1024 texels)
      const texel = 300 / 1024;
      const up =
        Math.abs(lightDir.y) > 0.95
          ? _shadowUp.set(1, 0, 0)
          : _shadowUp.set(0, 1, 0);
      const right = _shadowRight.crossVectors(up, lightDir).normalize();
      const fwd = _shadowFwd.crossVectors(lightDir, right).normalize();
      const centre = _shadowCentre.set(tx, focus.y, tz);
      const ru =
        Math.round(centre.dot(right) / texel) * texel - centre.dot(right);
      const fv = Math.round(centre.dot(fwd) / texel) * texel - centre.dot(fwd);
      centre.addScaledVector(right, ru).addScaledVector(fwd, fv);
      sunLight.target.position.copy(centre);
      sunLight.position.copy(centre).addScaledVector(lightDir, 420);
      sunLight.target.updateMatrixWorld();
      renderer.shadowMap.needsUpdate = true;
      shadowX = tx;
      shadowZ = tz;
      shadowDirty = false;
    }

    if (fullmapOpen)
      fullmap.update(
        focus.x,
        focus.z,
        driveMode ? car.rotation + Math.PI : player.yaw,
      );
    if (!mmWrap.classList.contains("hidden"))
      minimap.update(
        focus.x,
        focus.z,
        driveMode ? car.rotation + Math.PI : player.yaw,
      );

    if (trees?.userData.update) trees.userData.update(camera, 5, 150);
    if (forestCanopy?.userData.update) forestCanopy.userData.update(camera);
    updateDetailChunks(camera);
    stats?.begin();
    if (postfx && !lowQuality) postfx.render(dt);
    else renderer.render(scene, camera);
    stats?.update(dt);

    hudTimer -= dt;
    if (hudTimer <= 0) {
      hudTimer = 0.12;
      updateHud();
    }
  }
  renderer.setAnimationLoop(frame);
  __mark("setup+first frame");

  // ---------------------------------------------------------- warm-up
  // Compile shaders + upload textures behind the loading screen so the
  // first seconds in-game don't hitch: render a few frames looking
  // around from spawn before showing Enter.
  setLoading(98, "zahrievam shadery");
  await pauseFrame();
  try {
    renderer.compile(scene, camera);
    const yaw0 = camera.rotation.y;
    for (let i = 0; i < 4; i++) {
      camera.rotation.y = yaw0 + (i * Math.PI) / 2;
      renderer.render(scene, camera);
      await pauseFrame();
    }
    camera.rotation.y = yaw0;
  } catch {
    /* warm-up is best-effort */
  }

  // ---------------------------------------------------------- done
  setLoading(100, "hotovo");
  if (SHOT) {
    overlay.classList.add("hidden");
    hud.classList.add("hidden");
    mmWrap.classList.add("hidden");
  } else {
    setUiState("ready");
  }
  await pauseFrame();

  // expose for debugging / console tinkering (?debug, ?shot, or dev server)
  if (DEBUG) window.__city = {
    city,
    terrain,
    player,
    scene,
    camera,
    renderer,
    applyTime,
    stars,
    bld,
    roads,
    car,
    trees,
    treeImpostors,
    grass,
    surfaces,
    postfx,
    cadastralAt,
    currentCadastral: () => currentCadastral,
    viewUrl,
  };
  const treeCount = trees ? trees.userData.count : 0;
  console.log(
    `[city] ${city.meta.name}: ${bld.stats.buildings} buildings, ${city.roads.length} road ways, ` +
      `${city.greens.length} green areas, ${city.waters.length} water polygons, ` +
      `${city.parkings?.length || 0} parking lots, ${roads.stats.bridgeWays} bridge ways, ` +
      `${treeCount.toLocaleString("en")} trees in ${trees ? trees.userData.chunks : 0} chunks; wall verts ${bld.stats.wallVertices}`,
  );
}

let bootStarted = false;
function startBoot() {
  if (bootStarted) return;
  bootStarted = true;
  boot().catch((err) => {
    console.error(err);
    bootStarted = false;
    overlayEl.classList.remove("hidden");
    progressEl.classList.remove("hidden");
    const detail = $("#loading-detail");
    if (detail) {
      detail.textContent =
        "Načítanie zlyhalo: " + (err?.message || String(err));
      detail.style.color = "#f2f2f2";
      detail.style.fontWeight = "700";
    }
    setUiState("error");
  });
}
// Screenshot/debug and explicit autostart skip the menu; otherwise the
// town is only built after the user presses Start.
let retryAutostart = false;
try {
  retryAutostart = sessionStorage.getItem("cadca3d-autostart-once") === "1";
  if (retryAutostart) sessionStorage.removeItem("cadca3d-autostart-once");
} catch {
  /* private mode: no retry flag */
}
if (SHOT || params.has("autostart") || retryAutostart) {
  if (!SHOT) setUiState("building");
  startBoot();
}
