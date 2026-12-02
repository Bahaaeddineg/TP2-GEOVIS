/* =========================================================
   DATA
   Teaching dataset. Values are ILLUSTRATIVE, not official
   statistics (same as the starter file of the practical work).
   ========================================================= */

// TP dataset: the 8 starter wilayas + 2 added wilayas (Task 1).
window.TP_DATA = [
  { wilaya: "Algiers",     longitude:  3.0588, latitude: 36.7538, population: 3.00, unemployment: 11.0 },
  { wilaya: "Oran",        longitude: -0.6417, latitude: 35.6971, population: 1.60, unemployment: 12.5 },
  { wilaya: "Constantine", longitude:  6.6147, latitude: 36.3650, population: 0.95, unemployment: 13.0 },
  { wilaya: "Annaba",      longitude:  7.7667, latitude: 36.9000, population: 0.65, unemployment: 10.5 },
  { wilaya: "Tlemcen",     longitude: -1.3167, latitude: 34.8828, population: 0.75, unemployment: 14.0 },
  { wilaya: "Bejaia",      longitude:  5.0667, latitude: 36.7500, population: 0.90, unemployment:  9.5 },
  { wilaya: "Setif",       longitude:  5.4000, latitude: 36.1900, population: 1.00, unemployment: 12.0 },
  { wilaya: "Ghardaia",    longitude:  3.6736, latitude: 32.4902, population: 0.45, unemployment:  8.5 },
  // Task 1: new wilayas (city-centre coordinates; illustrative values).
  { wilaya: "Batna",       longitude:  6.1741, latitude: 35.5559, population: 1.20, unemployment: 12.0, added: true },
  { wilaya: "Blida",       longitude:  2.8277, latitude: 36.4703, population: 1.00, unemployment: 10.0, added: true }
];

/* Scale test: every wilaya of the boundary file (48).
   TP wilayas keep their values; the others get SYNTHETIC values
   (deterministic, for testing the interface with many wilayas). */
window.buildScaleData = function (boundaries) {
  const key = s => s.normalize("NFKD").replace(/[^\x00-\x7F]/g, "").toLowerCase().replace(/[^a-z]/g, "");
  const tp = new Map(window.TP_DATA.map(d => [key(d.wilaya), d]));
  let seed = 7;
  const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  return boundaries.features.map(f => {
    const p = f.properties;
    const known = tp.get(p.key);
    if (known) return { ...known, synthetic: false };
    const north = p.cy > 34.5;
    return {
      wilaya: p.name,
      longitude: p.cx,
      latitude: p.cy,
      population: +(north ? 0.45 + rand() * 0.9 : 0.1 + rand() * 0.45).toFixed(2),
      unemployment: +(7 + rand() * 9).toFixed(1),
      synthetic: true
    };
  });
};
