// One-off: time the "shaping terrain" phases with the real dataset.
import fs from "node:fs";
import { createTerrain, paintTerrain } from "../src/terrain.js";
import { smoothRoadBeds } from "../src/roads/roadbeds.js";

const city = JSON.parse(fs.readFileSync("public/data/city.json", "utf8"));
const tbuf = fs.readFileSync("public/data/terrain.bin").buffer;
const lcmBuf = fs.readFileSync("public/data/lcm.bin");
const lcm = new Uint8Array(lcmBuf.buffer, lcmBuf.byteOffset, lcmBuf.byteLength);

const time = async (label, fn) => {
  const t0 = performance.now();
  const out = await fn();
  console.log(label.padEnd(28), (performance.now() - t0).toFixed(0) + " ms");
  return out;
};

const terrain = await time("createTerrain", () => createTerrain(city.meta, tbuf));
await time("smoothRoadBeds", () => smoothRoadBeds(terrain, city));
const summarise = (label, out) => {
  let mean = 0;
  for (let i = 0; i < out.colors.length; i++) mean += out.colors[i];
  mean /= out.colors.length;
  let farm = 0, forest = 0;
  for (let i = 0; i < out.farm.length; i++) {
    if (out.farm[i]) farm++;
    if (out.forest[i]) forest++;
  }
  let pave = 0;
  for (let i = 0; i < out.pave.length; i++) if (out.pave[i]) pave++;
  console.log(
    label.padEnd(28),
    `pave=${pave} farm=${farm} forestSum=${forest.toFixed(0)} meanColor=${mean.toFixed(5)}`,
  );
};
summarise(
  "stats (no lcm)",
  await time("paintTerrain (no lcm)", () => paintTerrain(terrain, city, {})),
);
summarise(
  "stats (lcm)",
  await time("paintTerrain (lcm)", () => paintTerrain(terrain, city, { lcm })),
);
