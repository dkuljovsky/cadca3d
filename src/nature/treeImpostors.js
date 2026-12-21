// Bakes the extracted GLB tree pack into small alpha-tested billboard textures.
//
// The forest is rendered as 100k+ instanced trees, so real 5k-triangle meshes
// are not viable for the bulk canopy. Instead each source model is rendered
// once from the side into a square canvas texture (with transparent
// background), returning a few variants per tree kind that trees.js can map
// onto its existing crossed-plane instanced crowns.

import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const DEFAULT_URL = "models/trees.glb";
const DEFAULT_SIZE = 512;
// Matches the visual height of the old procedural crowns (~1.25-1.3 * h).
const IMPOSTOR_HEIGHT = 1.25;

function sourceNameOf(node) {
  const raw = node.userData?.name || node.name || "";
  return raw.startsWith("glTF") || raw === "Scene" ? node.name || "" : raw;
}

function parseKindAndName(node) {
  const raw = sourceNameOf(node);
  const sep = raw.indexOf("__");
  if (sep > 0) return { kind: raw.slice(0, sep), name: raw.slice(sep + 2) };
  const lower = raw.toLowerCase();
  if (lower.includes("pine")) return { kind: "pine", name: raw };
  if (lower.includes("spruce") || lower.includes("fir"))
    return { kind: "spruce", name: raw };
  return { kind: "deciduous", name: raw };
}

function toBakeMaterial(mesh) {
  const src = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  const alphaTest =
    src.alphaTest > 0 ? src.alphaTest : src.transparent ? 0.5 : 0;
  const mat = new THREE.MeshBasicMaterial({
    map: src.map || null,
    color: src.color ? src.color.clone() : new THREE.Color(0xffffff),
    side: src.side ?? THREE.FrontSide,
    alphaTest,
    transparent: false,
    depthWrite: true,
    vertexColors: !!mesh.geometry.attributes.color,
    toneMapped: false,
    fog: false,
  });
  mat.name = src.name;
  return mat;
}

// Soften the source albedo toward a painterly, slightly hazy palette: a little
// less saturation, lifted dark foliage and a warm bias. Runs once per bake on
// the 2D canvas (so the mip chain stays consistent).
function gradeBakedCanvas(ctx, size) {
  const img = ctx.getImageData(0, 0, size, size);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    const r = d[i] / 255,
      g = d[i + 1] / 255,
      b = d[i + 2] / 255;
    const l = r * 0.2126 + g * 0.7152 + b * 0.0722;
    const s = 0.82;
    let nr = l + (r - l) * s;
    let ng = l + (g - l) * s;
    let nb = l + (b - l) * s;
    const lift = 0.032 * (1 - l);
    nr = nr * 1.03 + lift;
    ng = ng * 1.0 + lift * 0.9;
    nb = nb * 0.9 + lift * 0.7;
    d[i] = Math.max(0, Math.min(255, nr * 255));
    d[i + 1] = Math.max(0, Math.min(255, ng * 255));
    d[i + 2] = Math.max(0, Math.min(255, nb * 255));
  }
  ctx.putImageData(img, 0, 0);
}

// The pack's foliage uses COLOR_0 as a VEC4 tint with alpha = 0. Three would
// multiply that alpha into the material (hiding every leaf), so keep only RGB
// and let the leaf texture's alpha channel drive the cutout.
function stripVertexAlpha(geometry) {
  const ca = geometry?.attributes?.color;
  if (!ca || ca.itemSize !== 4) return;
  const rgb = new Float32Array(ca.count * 3);
  for (let i = 0; i < ca.count; i++) {
    rgb[i * 3] = ca.getX(i);
    rgb[i * 3 + 1] = ca.getY(i);
    rgb[i * 3 + 2] = ca.getZ(i);
  }
  geometry.setAttribute("color", new THREE.BufferAttribute(rgb, 3));
}

/**
 * Loads the compact tree pack and bakes each model to a billboard texture.
 * Returns { byKind: { spruce: Variant[], pine: Variant[], deciduous: Variant[] } }.
 * Each Variant is { key, kind, sourceName, texture, side, baseY } where the
 * texture covers a square of `side` normalized units starting at `baseY`;
 * the visible tree spans y = 0 .. IMPOSTOR_HEIGHT.
 */
export async function prepareTreeImpostors(opts = {}) {
  const {
    url = DEFAULT_URL,
    size = DEFAULT_SIZE,
    maxAnisotropy = 4,
  } = typeof opts === "number" ? { maxAnisotropy: opts } : opts || {};

  const gltf = await new GLTFLoader().loadAsync(url);
  const root = gltf.scene || gltf.scenes?.[0];
  if (!root) throw new Error("Tree model GLB has no scene");
  root.updateMatrixWorld(true);

  const sources = [];
  for (const child of [...root.children]) {
    if (!child.isGroup && !child.isObject3D) continue;
    const { kind, name } = parseKindAndName(child);
    if (!["spruce", "pine", "deciduous"].includes(kind)) continue;
    sources.push({ node: child, kind, name });
  }
  if (!sources.length) throw new Error("No tree models found in " + url);

  // Offscreen renderer: renders directly to a 2D-readable canvas with the
  // correct sRGB output (render targets would be linear and easy to get wrong).
  const glCanvas = document.createElement("canvas");
  glCanvas.width = size;
  glCanvas.height = size;
  const renderer = new THREE.WebGLRenderer({
    canvas: glCanvas,
    alpha: true,
    antialias: true,
    preserveDrawingBuffer: true,
  });
  renderer.setPixelRatio(1);
  renderer.setSize(size, size, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  scene.background = null;
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 400);
  camera.position.set(0, 0, 100);
  camera.lookAt(0, 0, 0);

  const geometries = new Set();
  const sourceTextures = new Set();
  const basicMats = [];

  const byKind = { spruce: [], pine: [], deciduous: [] };
  const counts = {};

  for (const src of sources) {
    const { node, kind, name } = src;

    // Replace the source PBR materials with unlit albedo equivalents so the
    // bake stores clean texture colour (the scene lighting shades it later),
    // and collect resources for cleanup.
    node.traverse((n) => {
      if (!n.isMesh) return;
      geometries.add(n.geometry);
      stripVertexAlpha(n.geometry);
      const m = toBakeMaterial(n);
      if (m.map) sourceTextures.add(m.map);
      n.material = m;
      n.frustumCulled = false;
      n.castShadow = false;
      n.receiveShadow = false;
      basicMats.push(m);
    });

    const box = new THREE.Box3().setFromObject(node);
    const h = Math.max(0.001, box.max.y - box.min.y);
    const w = Math.max(0.001, box.max.x - box.min.x);
    const cx = (box.min.x + box.max.x) * 0.5;
    const cz = (box.min.z + box.max.z) * 0.5;

    // Normalize so the model is centred in X/Z with its base at y = 0.
    node.position.set(-cx, -box.min.y, -cz);
    node.updateMatrixWorld(true);

    const sideWorld = Math.max(w, h) * 1.06;
    const marginWorld = (sideWorld - h) * 0.5;

    camera.left = -sideWorld * 0.5;
    camera.right = sideWorld * 0.5;
    camera.top = sideWorld * 0.5;
    camera.bottom = -sideWorld * 0.5;
    camera.position.set(0, h * 0.5, 100);
    camera.lookAt(0, h * 0.5, 0);
    camera.updateProjectionMatrix();

    scene.add(node);
    renderer.clear();
    renderer.render(scene, camera);

    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(glCanvas, 0, 0);
    gradeBakedCanvas(ctx, size);

    // Average linear albedo of the visible crown: the far canopy uses it to
    // match the colour the near trees actually render as.
    const px = ctx.getImageData(0, 0, size, size).data;
    let ar = 0,
      ag = 0,
      ab = 0,
      an = 0;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3] < 128) continue;
      ar += px[i];
      ag += px[i + 1];
      ab += px[i + 2];
      an++;
    }
    const toLin = (v) => {
      v /= 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    const avgColor = an
      ? [toLin(ar / an), toLin(ag / an), toLin(ab / an)]
      : [0.05, 0.09, 0.03];

    const texture = new THREE.CanvasTexture(canvas);
    texture.name = `tree-impostor-${kind}-${name}`;
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = maxAnisotropy;
    texture.needsUpdate = true;

    // The plane maps the square render view; visible tree height is IMPOSTOR_HEIGHT.
    const scale = IMPOSTOR_HEIGHT / h;
    const index = byKind[kind].length;
    byKind[kind].push({
      key: `${kind}-${index}`,
      kind,
      sourceName: name,
      texture,
      avgColor,
      side: sideWorld * scale,
      baseY: -marginWorld * scale,
    });

    scene.remove(node);
    node.position.set(0, 0, 0);
    counts[kind] = (counts[kind] || 0) + 1;
  }

  renderer.dispose();
  renderer.forceContextLoss?.();
  for (const m of basicMats) m.dispose();
  for (const g of geometries) g.dispose();
  for (const t of sourceTextures) t.dispose();

  // One representative crown colour for the far canopy, blended across the
  // variants with the rough forest mix around Čadca (spruce dominates).
  const kindWeight = { spruce: 0.6, pine: 0.15, deciduous: 0.25 };
  const crownColor = [0, 0, 0];
  let wsum = 0;
  for (const [kind, list] of Object.entries(byKind)) {
    if (!list.length) continue;
    const w = (kindWeight[kind] ?? 0.2) / list.length;
    for (const v of list) {
      crownColor[0] += v.avgColor[0] * w;
      crownColor[1] += v.avgColor[1] * w;
      crownColor[2] += v.avgColor[2] * w;
      wsum += w;
    }
  }
  if (wsum > 0) for (let i = 0; i < 3; i++) crownColor[i] /= wsum;

  console.log(
    "[trees] baked impostors:",
    Object.entries(byKind)
      .map(([k, v]) => `${k}=${v.length}`)
      .join(", "),
    "crown",
    crownColor.map((v) => v.toFixed(3)).join(" "),
  );
  return { byKind, url, counts, crownColor };
}
