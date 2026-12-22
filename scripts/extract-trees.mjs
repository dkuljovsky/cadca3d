// Extracts a handful of species from the "Gravel Rally tree pack" GLB into a
// small, self-contained GLB used at runtime to bake tree and shrub impostors.
//
// Usage:
//   node scripts/extract-trees.mjs <input.glb> [output.glb] [--season summer]
//
// The source pack (CC-BY-4.0, deni_spa / Sketchfab) contains 27 species x 3
// seasons laid out on a grid. Shipping all 38 MB in public/ would be wasteful,
// so this keeps only the species that make sense for Kysuce (trees + low
// summer shrubs for scrub) at the origin, ready to be rendered into billboards.

import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
let season = "summer";
const positional = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--season") season = args[++i];
  else positional.push(args[i]);
}

const input = positional[0];
const output = positional[1] || "public/models/trees.glb";
if (!input) {
  console.error(
    "Usage: node scripts/extract-trees.mjs <input.glb> [output.glb] [--season summer]",
  );
  process.exit(1);
}

// Which source trees map to the three tree kinds used by the city.
// (Kysuce is mostly spruce; the pack has no true spruce, so we use the tall,
// dark pines for the conifer silhouettes and beech/birch/oak for broadleaves.)
const PICKS = {
  spruce: ["Plantation pine", "Pine"],
  pine: ["Black pine", "Tall black pine"],
  deciduous: ["Beech", "Birch", "Oak"],
  // Low summer shrubs rendered as bushes in scrub / thicket polygons.
  bush: ["Hazel", "Thicket", "Bush", "Juniper", "Broom", "Scrub", "Bramble"],
};

function readGlb(file) {
  const buf = fs.readFileSync(file);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error("Not a GLB file: " + file);
  if (buf.readUInt32LE(4) !== 2) throw new Error("Only glTF 2.0 GLB is supported");
  let off = 12;
  let json = null;
  let bin = null;
  const total = buf.readUInt32LE(8);
  while (off < total) {
    const len = buf.readUInt32LE(off);
    const type = buf.readUInt32LE(off + 4);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(data.toString("utf8"));
    else if (type === 0x004e4942) bin = data;
    off += 8 + len;
  }
  if (!json || !bin) throw new Error("GLB is missing JSON or BIN chunk");
  return { json, bin };
}

function writeGlb(file, json, bin) {
  const jsonBuf = Buffer.from(JSON.stringify(json), "utf8");
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  const binPad = (4 - (bin.length % 4)) % 4;
  const jsonLen = jsonBuf.length + jsonPad;
  const binLen = bin.length + binPad;
  const out = Buffer.alloc(12 + 8 + jsonLen + 8 + binLen);
  out.writeUInt32LE(0x46546c67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(out.length, 8);
  out.writeUInt32LE(jsonLen, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  jsonBuf.copy(out, 20);
  out.fill(0x20, 20 + jsonBuf.length, 20 + jsonLen);
  const binStart = 20 + jsonLen;
  out.writeUInt32LE(binLen, binStart);
  out.writeUInt32LE(0x004e4942, binStart + 4);
  bin.copy(out, binStart + 8);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, out);
}

const { json: src, bin: srcBin } = readGlb(input);
const srcBuffers = src.buffers || [];
if (srcBuffers.length !== 1) throw new Error("Expected a single embedded GLB buffer");

const out = {
  asset: {
    version: "2.0",
    generator: "city/scripts/extract-trees.mjs",
    extras: {
      ...(src.asset?.extras || {}),
      extractedFrom: src.asset?.extras?.title || "Gravel Rally tree pack",
      season,
    },
  },
  scene: 0,
  scenes: [{ name: "tree-impostor-sources", nodes: [] }],
  nodes: [],
  meshes: [],
  materials: [],
  textures: [],
  images: [],
  samplers: (src.samplers || []).map((s) => ({ ...s })),
  accessors: [],
  bufferViews: [],
  buffers: [],
};

const accMap = new Map();
const bvMap = new Map();
const matMap = new Map();
const texMap = new Map();
const imgMap = new Map();
const meshMap = new Map();
const chunks = [];
let binLength = 0;

function addRawBufferView(bytes, extra = {}) {
  const pad = (4 - (binLength % 4)) % 4;
  if (pad) {
    chunks.push(Buffer.alloc(pad));
    binLength += pad;
  }
  const copy = Buffer.from(bytes);
  const offset = binLength;
  chunks.push(copy);
  binLength += copy.length;
  const next = { ...extra, buffer: 0, byteOffset: offset, byteLength: copy.length };
  return out.bufferViews.push(next) - 1;
}

function addBufferView(srcIndex) {
  if (bvMap.has(srcIndex)) return bvMap.get(srcIndex);
  const bv = src.bufferViews[srcIndex];
  if (bv.buffer !== 0) throw new Error("Expected buffer 0");
  const start = bv.byteOffset || 0;
  const bytes = srcBin.subarray(start, start + bv.byteLength);
  const extra = {};
  if (bv.target != null) extra.target = bv.target;
  if (bv.name) extra.name = bv.name;
  const idx = addRawBufferView(bytes, extra);
  bvMap.set(srcIndex, idx);
  return idx;
}

const COMPONENT_BYTES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const TYPE_COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

function addAccessor(srcIndex) {
  if (accMap.has(srcIndex)) return accMap.get(srcIndex);
  const srcAcc = src.accessors[srcIndex];
  const a = { ...srcAcc };
  if (srcAcc.bufferView != null) {
    // The source pack stores all geometry in four giant shared bufferViews, so
    // copying the whole view for every accessor would drag in all 81 trees.
    // Copy only this accessor's byte range into its own compact bufferView.
    const bv = src.bufferViews[srcAcc.bufferView];
    if (bv.buffer !== 0) throw new Error("Expected buffer 0");
    const elemSize = COMPONENT_BYTES[srcAcc.componentType] * TYPE_COMPONENTS[srcAcc.type];
    const stride = bv.byteStride && bv.byteStride !== elemSize ? bv.byteStride : 0;
    const start = (bv.byteOffset || 0) + (srcAcc.byteOffset || 0);
    const length = stride
      ? stride * Math.max(0, srcAcc.count - 1) + elemSize
      : elemSize * srcAcc.count;
    const bytes = srcBin.subarray(start, start + length);
    const bvExtra = {};
    if (bv.target != null) bvExtra.target = bv.target;
    if (stride) bvExtra.byteStride = stride;
    a.bufferView = addRawBufferView(bytes, bvExtra);
    a.byteOffset = 0;
  }
  if (a.sparse) {
    const sp = { ...a.sparse };
    if (sp.indices?.bufferView != null)
      sp.indices = { ...sp.indices, bufferView: addBufferView(sp.indices.bufferView) };
    if (sp.values?.bufferView != null)
      sp.values = { ...sp.values, bufferView: addBufferView(sp.values.bufferView) };
    a.sparse = sp;
  }
  delete a.extensions;
  const idx = out.accessors.push(a) - 1;
  accMap.set(srcIndex, idx);
  return idx;
}

function addImage(srcIndex) {
  if (imgMap.has(srcIndex)) return imgMap.get(srcIndex);
  const im = { ...src.images[srcIndex] };
  if (im.bufferView != null) im.bufferView = addBufferView(im.bufferView);
  delete im.extensions;
  const idx = out.images.push(im) - 1;
  imgMap.set(srcIndex, idx);
  return idx;
}

function addTexture(srcIndex) {
  if (texMap.has(srcIndex)) return texMap.get(srcIndex);
  const t = src.textures[srcIndex];
  const copy = {};
  if (t.sampler != null) copy.sampler = t.sampler;
  if (t.source != null) copy.source = addImage(t.source);
  if (t.name) copy.name = t.name;
  if (t.extensions) copy.extensions = t.extensions;
  const idx = out.textures.push(copy) - 1;
  texMap.set(srcIndex, idx);
  return idx;
}

function remapTexRef(ref) {
  if (ref && ref.index != null) ref.index = addTexture(ref.index);
}

function addMaterial(srcIndex) {
  if (srcIndex == null) return undefined;
  if (matMap.has(srcIndex)) return matMap.get(srcIndex);
  const mat = structuredClone(src.materials[srcIndex]);
  const targets = [
    mat,
    mat.pbrMetallicRoughness || {},
  ];
  for (const obj of targets) {
    for (const key of [
      "baseColorTexture",
      "metallicRoughnessTexture",
      "normalTexture",
      "occlusionTexture",
      "emissiveTexture",
    ]) {
      remapTexRef(obj[key]);
    }
  }
  const idx = out.materials.push(mat) - 1;
  matMap.set(srcIndex, idx);
  return idx;
}

function addMesh(srcIndex) {
  if (meshMap.has(srcIndex)) return meshMap.get(srcIndex);
  const m = src.meshes[srcIndex];
  const copy = { name: m.name, primitives: [] };
  for (const pr of m.primitives) {
    const p = { attributes: {}, mode: pr.mode ?? 4 };
    for (const [k, v] of Object.entries(pr.attributes)) p.attributes[k] = addAccessor(v);
    if (pr.indices != null) p.indices = addAccessor(pr.indices);
    if (pr.material != null) p.material = addMaterial(pr.material);
    if (pr.targets) p.targets = pr.targets.map((t) => Object.fromEntries(Object.entries(t).map(([k, v]) => [k, addAccessor(v)])));
    copy.primitives.push(p);
  }
  const idx = out.meshes.push(copy) - 1;
  meshMap.set(srcIndex, idx);
  return idx;
}

function cloneNode(srcIndex, { stripTransform = false } = {}) {
  const n = src.nodes[srcIndex];
  const copy = { name: n.name };
  if (!stripTransform) {
    for (const k of ["matrix", "translation", "rotation", "scale"]) {
      if (n[k] != null) copy[k] = [...n[k]];
    }
  }
  if (n.mesh != null) copy.mesh = addMesh(n.mesh);
  if (n.children?.length) copy.children = n.children.map((c) => cloneNode(c));
  return out.nodes.push(copy) - 1;
}

const usedTextures = new Set();
let modelCount = 0;
for (const [kind, names] of Object.entries(PICKS)) {
  for (const base of names) {
    const needle = `${base} (${season})_`;
    const srcIndex = src.nodes.findIndex((n) => (n.name || "").startsWith(needle));
    if (srcIndex < 0) throw new Error(`Tree not found in pack: ${needle}*`);
    const n = src.nodes[srcIndex];
    const node = { name: `${kind}__${base}`, children: [] };
    let tris = 0;
    for (const cIdx of n.children || []) {
      const childSrc = src.nodes[cIdx];
      // Children are plain mesh holders; keep any extra transform if present.
      const child = { name: childSrc.name };
      for (const k of ["matrix", "translation", "rotation", "scale"]) {
        if (childSrc[k] != null) child[k] = [...childSrc[k]];
      }
      if (childSrc.mesh != null) {
        child.mesh = addMesh(childSrc.mesh);
        const mesh = src.meshes[childSrc.mesh];
        for (const pr of mesh.primitives) {
          const count =
            pr.indices != null
              ? src.accessors[pr.indices].count
              : src.accessors[pr.attributes.POSITION].count;
          tris += count / 3;
        }
      }
      if (childSrc.children?.length)
        child.children = childSrc.children.map((c) => cloneNode(c));
      node.children.push(out.nodes.push(child) - 1);
    }
    const nodeIdx = out.nodes.push(node) - 1;
    out.scenes[0].nodes.push(nodeIdx);
    modelCount++;
    console.log(
      `  ${kind.padEnd(9)} <- ${base} (${season}): ${Math.round(tris)} tris`,
    );
  }
}

for (let i = 0; i < out.textures.length; i++) usedTextures.add(out.textures[i].source);
const bin = Buffer.concat(chunks);
out.buffers.push({ byteLength: bin.length });

writeGlb(output, out, bin);
const srcSize = fs.statSync(input).size;
const outSize = fs.statSync(output).size;
console.log(
  `Extracted ${modelCount} models (trees + shrubs), ${out.meshes.length} meshes, ${out.materials.length} materials, ${out.images.length} textures`,
);
console.log(
  `  ${path.basename(input)} (${(srcSize / 1048576).toFixed(1)} MB) -> ${output} (${(outSize / 1024).toFixed(0)} KB)`,
);
