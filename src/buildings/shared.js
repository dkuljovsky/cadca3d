// Shared layout constants and material palettes for the building builder.

import * as THREE from "three";

export const C = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
export const FASCIA_COLS = [C(0xd8d2c4), C(0xc9c1b2), C(0xb7a892)];
export const SOFFIT_COL = C(0x7c7468);
export const CHIMNEY_COLS = [C(0x9c6b58), C(0xb8b0a2), C(0x8d7666), C(0xa89a8a)];
export const CHIMNEY_CAP = C(0x6e6a64);
export const PARAPET_CAP = C(0xb9b3a7);
export const SKYLIGHT_FRAME = C(0x5c5e60);
export const SKYLIGHT_GLASS = C(0x4f6474);
export const ROOF_UNIT_COLS = [C(0xb8bcc0), C(0x9aa0a6), C(0xcfd0cc), C(0x8f9499)];
export const BALCONY_COLS = [C(0xcac4b8), C(0xd2cdc3), C(0xb9c0c4), C(0xbfb8ab)];
export const AWNING_COLS = [C(0x5d6f62), C(0x8a5a4f), C(0xb1a184), C(0x65717f), C(0x9a8c78), C(0x6f5c6b)];

export const BAY = 4;               // metres per window bay
export const BAYS_PER_TILE = 4;     // facade texture holds 4 bays × 4 floors
export const FLOORS_PER_TILE = 4;
export const FLOOR = 3.1;           // metres per floor
export const U_TILE = BAY * BAYS_PER_TILE;    // 16 m
