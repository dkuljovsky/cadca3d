// Real solar geometry for the map: low-precision NOAA algorithm, accurate to a
// few tenths of a degree — plenty to place the sun and its shadows at the
// right compass bearing and height for Čadca.

const RAD = Math.PI / 180;

/** Observer for the town centre of Čadca (matches SPAWN_HINT in the data build). */
export const CADCA = { lat: 49.4383, lon: 18.7895 };

/**
 * Solar position at a UTC instant.
 * @returns {{ elev: number, azim: number }} elevation above the horizon and
 *   compass azimuth (degrees clockwise from true north) in degrees.
 */
export function solarPosition(date, latDeg = CADCA.lat, lonDeg = CADCA.lon) {
  const n = date.getTime() / 86400000 + 2440587.5 - 2451545.0;
  const meanLon = (280.46 + 0.9856474 * n) % 360;
  const meanAnom = ((357.528 + 0.9856003 * n) % 360) * RAD;
  const eclLon =
    (meanLon + 1.915 * Math.sin(meanAnom) + 0.02 * Math.sin(2 * meanAnom)) *
    RAD;
  const obliquity = (23.439 - 0.0000004 * n) * RAD;

  const decl = Math.asin(Math.sin(obliquity) * Math.sin(eclLon));
  const ra = Math.atan2(
    Math.cos(obliquity) * Math.sin(eclLon),
    Math.cos(eclLon),
  );
  const gmst = (((18.697374558 + 24.06570982441908 * n) % 24) + 24) % 24;
  const hourAngle = (gmst * 15 + lonDeg) * RAD - ra;

  const phi = latDeg * RAD;
  const east = -Math.cos(decl) * Math.sin(hourAngle);
  const north =
    Math.cos(phi) * Math.sin(decl) -
    Math.sin(phi) * Math.cos(decl) * Math.cos(hourAngle);
  const up =
    Math.sin(phi) * Math.sin(decl) +
    Math.cos(phi) * Math.cos(decl) * Math.cos(hourAngle);

  let azim = Math.atan2(east, north) / RAD;
  if (azim < 0) azim += 360;
  return {
    elev: Math.asin(Math.max(-1, Math.min(1, up))) / RAD,
    azim,
  };
}

/**
 * Convert elevation/azimuth to a world-space unit vector. The city data is
 * projected with +X east and +Z south (north is -Z), so:
 *   x = east, y = up, z = -north.
 */
export function sunVector(elevDeg, azimDeg, out) {
  const e = elevDeg * RAD;
  const a = azimDeg * RAD;
  const c = Math.cos(e);
  return out.set(Math.sin(a) * c, Math.sin(e), -Math.cos(a) * c);
}
