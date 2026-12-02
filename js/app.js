/* =========================================================
   Algerian wilayas — ArcGIS Maps SDK 5.2 + D3.js v7

   Visualization pipeline (course):
   1. Data analysis  : js/data.js + js/boundaries.js (48 wilaya polygons)
   2. Visual mapping : map  -> circle AREA = population, bar HEIGHT = unemployment
                       donut-> share of the total population
                       bars -> ranking (position / length = most accurate channel)
                       bubbles -> x = population, y = unemployment, AREA = population
   3. Interactions   : overview -> zoom & filter -> details on demand
                       (Shneiderman), linked views, drag a slice to compare,
                       force layout against overlaps, fisheye lens on the map.
   ========================================================= */

(async function main() {
  "use strict";

  // ---------------------------------------------------------
  // 0. LOAD THE ARCGIS MODULES (dynamic import works with Live Server
  //    and also when index.html is opened directly)
  // ---------------------------------------------------------
  const CDN = "https://js.arcgis.com/5.2/@arcgis/core/";
  const [
    { default: EsriMap },
    { default: MapView },
    { default: GraphicsLayer },
    { default: Graphic },
    { default: Polygon },
    { default: Point },
    { default: Extent },
    reactiveUtils
  ] = await Promise.all([
    import(CDN + "Map.js"),
    import(CDN + "views/MapView.js"),
    import(CDN + "layers/GraphicsLayer.js"),
    import(CDN + "Graphic.js"),
    import(CDN + "geometry/Polygon.js"),
    import(CDN + "geometry/Point.js"),
    import(CDN + "geometry/Extent.js"),
    import(CDN + "core/reactiveUtils.js")
  ]);

  const d3 = window.d3;
  const BOUNDARIES = window.WILAYA_BOUNDARIES;

  // ---------------------------------------------------------
  // 1. SMALL HELPERS
  // ---------------------------------------------------------
  const $ = s => document.querySelector(s);
  const keyOf = s => s.normalize("NFKD").replace(/[^\x00-\x7F]/g, "").toLowerCase().replace(/[^a-z]/g, "");
  const rem = () => parseFloat(getComputedStyle(document.documentElement).fontSize);
  const fmtPop = v => v.toFixed(1) + " M";
  const fmtUn = v => v.toFixed(1) + " %";
  const ctx = document.createElement("canvas").getContext("2d");
  const textW = (t, size, weight = 600) => {
    ctx.font = `${weight} ${size}px Inter, system-ui, sans-serif`;
    return ctx.measureText(t).width;
  };
  const overlap = (a, b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

  // ---------------------------------------------------------
  // 2. COLOURS (Task 2)
  //    <= 10 wilayas : one distinct colour per wilaya (Tableau 10 family),
  //                    the SAME colour in the map, the donut and the bars.
  //    >  10 wilayas : too many colours for short-term memory, so the
  //                    colour switches to 4 regions (legend shown).
  // ---------------------------------------------------------
  const WILAYA_COLORS = {
    algiers: "#4e79a7", oran: "#f28e2b", constantine: "#e15759", annaba: "#76b7b2",
    tlemcen: "#59a14f", bejaia: "#edc948", setif: "#b07aa1", ghardaia: "#9c755f",
    batna: "#ff9da7", blida: "#5f6b7a"
  };
  const REGION_COLORS = { Centre: "#4e79a7", East: "#e15759", West: "#f28e2b", South: "#b08b5b" };
  const regionOf = d => d.latitude < 34 ? "South" : d.longitude < 1.8 ? "West" : d.longitude > 4.6 ? "East" : "Centre";

  // ---------------------------------------------------------
  // 3. STATE (one place, every view reads from it)
  // ---------------------------------------------------------
  const state = {
    dataset: "tp",
    data: [],
    byKey: new Map(),
    many: false,
    metric: "population",
    selected: null,     // clicked wilaya
    hover: null,        // hovered wilaya (temporary)
    compare: [],        // wilayas dropped in the compare tray (max 3)
    lens: false,        // fisheye lens on the map
    lensAt: null,       // [x, y] in map pixels
    story: false,
    step: 0
  };

  function loadDataset(name) {
    state.dataset = name;
    const rows = name === "tp"
      ? window.TP_DATA.map(d => ({ ...d }))
      : window.buildScaleData(BOUNDARIES);
    rows.forEach(d => { d.key = keyOf(d.wilaya); d.region = regionOf(d); });
    state.many = rows.length > 10;
    const fallback = d3.schemeTableau10;
    rows.forEach((d, i) => {
      d.color = state.many ? REGION_COLORS[d.region] : (WILAYA_COLORS[d.key] || fallback[i % 10]);
    });
    state.data = rows;
    state.byKey = new Map(rows.map(d => [d.key, d]));
    state.selected = null;
    state.hover = null;
    state.compare = [];
  }

  const value = (d, m = state.metric) => (m === "population" ? d.population : d.unemployment);
  const totalPop = () => d3.sum(state.data, d => d.population);
  const avgUn = () => d3.mean(state.data, d => d.unemployment);
  const focusSet = () => {
    const s = new Set(state.compare);
    if (state.selected) s.add(state.selected);
    return s;
  };
  const isDim = key => {
    const f = focusSet();
    return f.size > 0 && !f.has(key) && state.hover !== key;
  };

  loadDataset("tp");

  // ---------------------------------------------------------
  // 4. ARCGIS MAP: light grey basemap + wilaya BORDERS
  // ---------------------------------------------------------
  const boundaryLayer = new GraphicsLayer({ title: "Wilaya boundaries" });

  const map = new EsriMap({
    basemap: "gray-vector",          // quiet background: the data stands out
    layers: [boundaryLayer]
  });

  // No basemap labels: our own labels are the only text on the map (less noise)
  map.basemap.load().then(b => b.referenceLayers.removeAll()).catch(() => {});

  const view = new MapView({
    container: "viewDiv",
    map,
    center: [3, 35],
    zoom: 5,
    popupEnabled: false,
    constraints: { minZoom: 3, maxZoom: 11, rotationEnabled: false },
    // Selection = black halo on the wilaya polygon (SDK highlights, v4.32+)
    highlights: [
      { name: "default", color: "#12161c", haloOpacity: 0.95, fillOpacity: 0.06 },
      { name: "temporary", color: "#12161c", haloOpacity: 0.4, fillOpacity: 0.02 }
    ]
  });

  const polyByKey = new Map();
  BOUNDARIES.features.forEach(f => {
    polyByKey.set(f.properties.key, new Graphic({
      geometry: new Polygon({ rings: f.geometry.coordinates, spatialReference: { wkid: 4326 } }),
      attributes: { key: f.properties.key, name: f.properties.name }
    }));
  });
  boundaryLayer.addMany([...polyByKey.values()]);

  // Wilayas WITH data: white fill + darker border. Others: border only.
  function restyleBoundaries() {
    polyByKey.forEach((g, key) => {
      const has = state.byKey.has(key);
      g.symbol = {
        type: "simple-fill",
        color: has ? [255, 255, 255, 0.55] : [0, 0, 0, 0],
        outline: { color: has ? [92, 99, 110, 0.9] : [140, 146, 155, 0.55], width: has ? 0.9 : 0.5 }
      };
    });
  }
  restyleBoundaries();

  let layerView = null;
  let selHandle = null;
  let hovHandle = null;
  view.whenLayerView(boundaryLayer).then(lv => { layerView = lv; syncHighlights(); });

  function syncHighlights() {
    if (!layerView) return;
    selHandle?.remove();
    hovHandle?.remove();
    selHandle = hovHandle = null;
    const focus = [...focusSet()].map(k => polyByKey.get(k)).filter(Boolean);
    if (focus.length) selHandle = layerView.highlight(focus);
    if (state.hover && !focusSet().has(state.hover) && polyByKey.has(state.hover)) {
      hovHandle = layerView.highlight(polyByKey.get(state.hover), { name: "temporary" });
    }
  }

  // Overview = the extent of the wilaya locations (+ margin for the symbols)
  function goHome(animate = true) {
    const lons = state.data.map(d => d.longitude);
    const lats = state.data.map(d => d.latitude);
    const ext = new Extent({
      xmin: d3.min(lons), xmax: d3.max(lons), ymin: d3.min(lats), ymax: d3.max(lats),
      spatialReference: { wkid: 4326 }
    }).expand(1.3);
    return view.goTo(ext, { duration: animate ? 900 : 0, easing: "ease-in-out" }).catch(() => {});
  }

  function zoomTo(key) {
    const d = state.byKey.get(key);
    if (!d) return Promise.resolve();
    return view.goTo(
      { center: [d.longitude, d.latitude], zoom: Math.max(view.zoom, state.many ? 6.2 : 6.6) },
      { duration: 900, easing: "ease-in-out" }
    ).catch(() => {});
  }

  // ---------------------------------------------------------
  // 5. D3 OVERLAY ON TOP OF THE MAP
  //    The D3 projection is aligned on the ArcGIS view (Web Mercator),
  //    so D3 can draw symbols, the force layout and the fisheye lens.
  // ---------------------------------------------------------
  const overlay = d3.select("#overlay");
  const gLens = overlay.append("g");
  const gLeaders = overlay.append("g");
  const gSyms = overlay.append("g");
  const gLabels = overlay.append("g");
  const gRing = overlay.append("g");

  let proj = null;
  let W = 0;
  let H = 0;
  let nodes = [];
  const offsets = new Map();       // force-layout displacement per wilaya (pixels)
  let pointerInMap = false;

  function syncProjection() {
    W = view.width;
    H = view.height;
    if (!W || !H || !view.ready) return false;
    const a = view.toScreen(new Point({ longitude: 0, latitude: 30 }));
    const b = view.toScreen(new Point({ longitude: 10, latitude: 30 }));
    if (!a || !b) return false;
    const k = ((b.x - a.x) / 10) * (180 / Math.PI);
    proj = d3.geoMercator()
      .scale(k)
      .translate([a.x, a.y + k * Math.log(Math.tan(Math.PI / 4 + Math.PI / 12))]);
    overlay.attr("viewBox", `0 0 ${W} ${H}`);
    return true;
  }

  function sizes() {
    const m = Math.min(W, H);
    const maxPop = d3.max(state.data, d => d.population);
    const maxUn = d3.max(state.data, d => d.unemployment);
    return {
      // AREA proportional to population (radius ~ square root)
      r: v => Math.sqrt(v / maxPop) * m / (state.many ? 24 : 16),
      bw: Math.max(7, m / (state.many ? 70 : 44)),
      bh: v => (v / maxUn) * m / (state.many ? 8.5 : 6)
    };
  }

  // FORCE LAYOUT (course: force-directed graphs):
  // every symbol is pulled to its true location (forceX / forceY) and
  // pushed away from the others (forceCollide) -> no overlap, even with 48.
  function layout(ticks) {
    const S = sizes();
    const pop = state.metric === "population";
    nodes = state.data.map(d => {
      const [tx, ty] = proj([d.longitude, d.latitude]);
      const o = offsets.get(d.key) || [0, 0];
      const r = S.r(d.population);
      return {
        d, tx, ty, r,
        x: tx + o[0], y: ty + o[1],
        bw: S.bw, bh: S.bh(d.unemployment),
        cr: pop ? r : S.bw * 0.85
      };
    });
    const sim = d3.forceSimulation(nodes).stop().alpha(0.9)
      .force("x", d3.forceX(n => n.tx).strength(0.3))
      .force("y", d3.forceY(n => n.ty).strength(0.3))
      .force("collide", d3.forceCollide(n => n.cr + 1.5).strength(0.9).iterations(2));
    for (let i = 0; i < ticks; i++) sim.tick();
    nodes.forEach(n => offsets.set(n.d.key, [n.x - n.tx, n.y - n.ty]));
  }

  // FISHEYE (Sarkar & Brown; D3 circular fisheye by M. Bostock):
  // inside the lens, points move away from the focus and grow;
  // outside the lens nothing changes (continuous at the border).
  const lensR = () => Math.min(W, H) * 0.27;
  function fisheye(x, y) {
    if (!state.lens || !state.lensAt) return { x, y, z: 1 };
    const [fx, fy] = state.lensAt;
    const R = lensR();
    const dist = 3.2;
    const dx = x - fx;
    const dy = y - fy;
    const dd = Math.hypot(dx, dy);
    if (dd >= R) return { x, y, z: 1 };
    if (dd < 1e-6) return { x, y, z: 2.5 };
    const k0 = Math.exp(dist);
    const k = (k0 / (k0 - 1)) * R * (1 - Math.exp(-dd / R * dist)) / dd * 0.75 + 0.25;
    return { x: fx + dx * k, y: fy + dy * k, z: Math.min(k, 2.5) };
  }
  // The borders inside the lens are drawn by D3 with the same distortion.
  const lensPath = d3.geoPath(d3.geoTransform({
    point(lon, lat) {
      const p = proj([lon, lat]);
      const f = fisheye(p[0], p[1]);
      this.stream.point(f.x, f.y);
    }
  }));

  function drawLens() {
    const on = state.lens && state.lensAt;
    $("#mapWrap").classList.toggle("lens-on", Boolean(on && pointerInMap));
    gLens.selectAll("*").remove();
    gRing.selectAll("*").remove();
    if (!on) return;
    const [fx, fy] = state.lensAt;
    const R = lensR();
    const focus = focusSet();
    gLens.append("clipPath").attr("id", "lensClip")
      .append("circle").attr("cx", fx).attr("cy", fy).attr("r", R);
    const g = gLens.append("g").attr("clip-path", "url(#lensClip)");
    g.append("circle").attr("cx", fx).attr("cy", fy).attr("r", R).attr("fill", "#cbcdcf");
    g.selectAll("path").data(BOUNDARIES.features).join("path")
      .attr("d", lensPath)
      .attr("fill", f => state.byKey.has(f.properties.key) ? "#fafafa" : "#ececec")
      .attr("stroke", f => focus.has(f.properties.key) ? "#12161c" : "#878d95")
      .attr("stroke-width", f => focus.has(f.properties.key) ? 2.2 : 0.8);
    gRing.append("circle").attr("cx", fx).attr("cy", fy).attr("r", R)
      .attr("fill", "none").attr("stroke", "#12161c").attr("stroke-width", 2);
    gRing.append("circle").attr("cx", fx).attr("cy", fy).attr("r", 3).attr("fill", "#12161c");
  }

  function drawSymbols(animate) {
    const pop = state.metric === "population";
    const focus = focusSet();
    const P = nodes.map(n => {
      const f = fisheye(n.x, n.y);
      const t = fisheye(n.tx, n.ty);
      // positions spread a lot, sizes grow only a little -> symbols separate
      return { ...n, fx: f.x, fy: f.y, z: 1 + (f.z - 1) * 0.3, ftx: t.x, fty: t.y };
    });

    // Leader line from the true location to the displaced symbol
    gLeaders.selectAll("g").data(P.filter(p => Math.hypot(p.fx - p.ftx, p.fy - p.fty) > 3), p => p.d.key)
      .join(enter => {
        const g = enter.append("g");
        g.append("line").attr("class", "leader");
        g.append("circle").attr("r", 2).attr("fill", "#6b7280");
        return g;
      })
      .attr("opacity", p => isDim(p.d.key) ? 0.25 : 0.85)
      .call(g => g.select("line").attr("x1", p => p.ftx).attr("y1", p => p.fty).attr("x2", p => p.fx).attr("y2", p => p.fy))
      .call(g => g.select("circle").attr("cx", p => p.ftx).attr("cy", p => p.fty));

    const T = sel => (animate ? sel.transition().duration(450) : sel);
    const sym = gSyms.selectAll("g.sym").data(P, p => p.d.key)
      .join(enter => {
        const g = enter.append("g").attr("class", "sym");
        g.append("circle").attr("class", "c").attr("r", 0);
        g.append("rect").attr("class", "b").attr("height", 0);
        g.append("circle").attr("class", "ring").attr("fill", "none").attr("stroke", "#12161c").attr("stroke-dasharray", "3 2");
        return g;
      })
      .on("pointerenter", (e, p) => setHover(p.d.key, e))
      .on("pointermove", e => moveTip(e))
      .on("pointerleave", () => setHover(null))
      .on("click", (e, p) => (e.shiftKey ? toggleCompare(p.d.key) : select(p.d.key)));

    // big symbols first, small ones on top
    sym.sort((a, b) => (pop ? b.r - a.r : a.fy - b.fy));
    T(sym).attr("transform", p => `translate(${p.fx},${p.fy})`).attr("opacity", p => (isDim(p.d.key) ? 0.22 : 1));

    T(sym.select("circle.c"))
      .attr("r", p => (pop ? p.r * p.z : 0))
      .attr("fill", p => p.d.color).attr("fill-opacity", 0.9)
      .attr("stroke", p => (focus.has(p.d.key) ? "#12161c" : "#fff"))
      .attr("stroke-width", p => (focus.has(p.d.key) ? 2.5 : 1.2));

    T(sym.select("rect.b"))
      .attr("x", p => -p.bw * p.z / 2).attr("width", p => p.bw * p.z)
      .attr("y", p => (pop ? 0 : -p.bh * p.z)).attr("height", p => (pop ? 0 : p.bh * p.z))
      .attr("fill", p => p.d.color)
      .attr("stroke", p => (focus.has(p.d.key) ? "#12161c" : "#fff"))
      .attr("stroke-width", p => (focus.has(p.d.key) ? 2 : 1));

    sym.select("circle.ring")
      .attr("cy", p => (pop ? 0 : -p.bh * p.z / 2))
      .attr("r", p => (pop ? p.r * p.z : Math.max(p.bh * p.z / 2, p.bw)) + 4)
      .attr("opacity", p => (state.hover === p.d.key && !focus.has(p.d.key) ? 1 : 0));

    drawLabels(P);
  }

  // LABEL DECONFLICTION (course: removing overlaps / dynamic map labeling):
  // labels are placed by priority (selected, hovered, then biggest value);
  // a label that would overlap another label or symbol is not drawn.
  function drawLabels(P) {
    const fs = Math.max(11, rem() * 0.8);
    const pop = state.metric === "population";
    const focus = focusSet();
    const symBox = p => (pop
      ? { x0: p.fx - p.r * p.z, x1: p.fx + p.r * p.z, y0: p.fy - p.r * p.z, y1: p.fy + p.r * p.z, k: p.d.key }
      : { x0: p.fx - p.bw * p.z / 2, x1: p.fx + p.bw * p.z / 2, y0: p.fy - p.bh * p.z, y1: p.fy, k: p.d.key });
    const symBoxes = P.map(symBox);
    const prio = p => (focus.has(p.d.key) || state.hover === p.d.key ? 1e6 : 0) + value(p.d);
    const placed = [];
    const out = [];
    P.slice().sort((a, b) => prio(b) - prio(a)).forEach(p => {
      const w = textW(p.d.wilaya, fs, 700) + 2;
      const h = fs * 1.25;
      const sb = symBox(p);
      const cy = (sb.y0 + sb.y1) / 2;
      const cands = [
        { x: sb.x1 + 4, y: cy, a: "start" },
        { x: sb.x0 - 4, y: cy, a: "end" },
        { x: p.fx, y: sb.y0 - h * 0.6, a: "middle" },
        { x: p.fx, y: sb.y1 + h * 0.6, a: "middle" }
      ];
      for (const c of cands) {
        const x0 = c.a === "start" ? c.x : c.a === "end" ? c.x - w : c.x - w / 2;
        const box = { x0, x1: x0 + w, y0: c.y - h / 2, y1: c.y + h / 2 };
        if (box.x0 < 2 || box.x1 > W - 2 || box.y0 < 2 || box.y1 > H - 2) continue;
        if (placed.some(b => overlap(b, box))) continue;
        if (symBoxes.some(s => s.k !== p.d.key && overlap(s, box))) continue;
        placed.push(box);
        out.push({ p, c });
        break;
      }
    });
    gLabels.selectAll("text").data(out, o => o.p.d.key)
      .join("text")
      .attr("class", "label")
      .attr("x", o => o.c.x).attr("y", o => o.c.y).attr("dy", "0.35em")
      .attr("text-anchor", o => o.c.a)
      .attr("font-size", fs)
      .attr("opacity", o => (isDim(o.p.d.key) ? 0.3 : 1))
      .text(o => o.p.d.wilaya);
  }

  // Redraw scheduling (many extent changes per second while panning)
  let mapRequest = null;
  function scheduleMap(ticks = 8, animate = false) {
    if (mapRequest) {
      mapRequest.ticks = Math.max(mapRequest.ticks, ticks);
      mapRequest.animate = mapRequest.animate || animate;
      return;
    }
    mapRequest = { ticks, animate };
    requestAnimationFrame(() => {
      const { ticks: t, animate: a } = mapRequest;
      mapRequest = null;
      if (!syncProjection()) return;
      layout(t);
      drawLens();
      drawSymbols(a);
    });
  }
  function redrawMapLight() {          // no new layout (hover, lens move)
    if (!proj || !nodes.length) return;
    drawLens();
    drawSymbols(false);
  }

  reactiveUtils.watch(() => [view.extent, view.width, view.height], () => scheduleMap(8));
  reactiveUtils.watch(() => view.stationary, s => { if (s) scheduleMap(90); });

  // ---------------------------------------------------------
  // 6. MAP INTERACTIONS: hover / click on wilaya polygons, lens follows pointer
  // ---------------------------------------------------------
  const mapWrap = $("#mapWrap");
  let hitPending = false;
  mapWrap.addEventListener("pointermove", e => {
    pointerInMap = true;
    const r = mapWrap.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    if (state.lens) { state.lensAt = [x, y]; redrawMapLight(); }
    if (e.target.closest && e.target.closest(".sym")) return;  // symbols handle their own hover
    if (hitPending) return;
    hitPending = true;
    view.hitTest({ x, y }, { include: boundaryLayer }).then(res => {
      hitPending = false;
      const key = res.results[0]?.graphic?.attributes?.key;
      setHover(key && state.byKey.has(key) ? key : null, e);
    }).catch(() => { hitPending = false; });
  });
  mapWrap.addEventListener("pointerleave", () => {
    pointerInMap = false;
    $("#mapWrap").classList.remove("lens-on");
    setHover(null);
  });
  view.on("click", async event => {
    const res = await view.hitTest(event, { include: boundaryLayer });
    const key = res.results[0]?.graphic?.attributes?.key;
    if (key && state.byKey.has(key)) {
      if (event.native.shiftKey) toggleCompare(key); else select(key);
    }
  });

  // ---------------------------------------------------------
  // 7. DONUT: share of the population + DRAG A SLICE TO COMPARE (Task 3)
  // ---------------------------------------------------------
  const donutEl = $("#donut");
  let dragging = null;

  function donutItems() {
    const sorted = state.data.slice().sort((a, b) => b.population - a.population);
    const asItem = d => ({ key: d.key, label: d.wilaya, v: d.population, color: d.color, d });
    if (sorted.length <= 10) return sorted.map(asItem);
    // Many wilayas: top 7 + the focused ones + one grey "others" slice
    const focus = focusSet();
    const keep = sorted.filter((d, i) => i < 7 || focus.has(d.key));
    const rest = sorted.filter(d => !keep.includes(d));
    return keep.map(asItem).concat([{
      key: "__others", label: `${rest.length} others`, v: d3.sum(rest, d => d.population), color: "#d3d7dd", others: true
    }]);
  }

  function renderDonut() {
    const w = donutEl.clientWidth;
    const h = donutEl.clientHeight;
    if (!w || !h) return;
    const fs = Math.max(11, rem() * 0.78);
    const items = donutItems();
    const tot = d3.sum(items, i => i.v);
    const share = v => v / tot;
    // Labels = percentages only: the names are already written in the ranking
    // (same colours), so the donut does not repeat them.
    const labelW = textW("00%", fs, 600);
    let R = Math.min(h / 2 - fs * 1.1, w / 2 - labelW - 10);
    let labels = true;
    if (R < Math.min(w, h) * 0.25) { R = Math.min(w, h) / 2 - 8; labels = false; }
    const r0 = R * 0.6;
    const focus = focusSet();
    const arcs = d3.pie().sort(null).value(i => i.v)(items);
    const arc = d3.arc().innerRadius(r0).outerRadius(R).padAngle(0.004);
    const lift = a => (state.hover === a.data.key || focus.has(a.data.key) ? R * 0.07 : 0);
    const mid = a => (a.startAngle + a.endAngle) / 2;

    const svg = d3.select(donutEl).selectAll("svg").data([0]).join("svg").attr("width", w).attr("height", h);
    const g = svg.selectAll("g.root").data([0]).join("g").attr("class", "root").attr("transform", `translate(${w / 2},${h / 2})`);

    g.selectAll("path.slice").data(arcs, a => a.data.key)
      .join("path")
      .attr("class", a => (a.data.others ? "slice" : "slice donut-slice"))
      .attr("d", arc)
      .attr("transform", a => `translate(${Math.sin(mid(a)) * lift(a)},${-Math.cos(mid(a)) * lift(a)})`)
      .attr("fill", a => a.data.color)
      .attr("opacity", a => (dragging && dragging.key === a.data.key ? 0.25 : isDim(a.data.key) ? 0.25 : 1))
      .attr("stroke", a => (focus.has(a.data.key) ? "#12161c" : "#fff"))
      .attr("stroke-width", a => (focus.has(a.data.key) ? 2 : 1.5))
      .on("pointerenter", (e, a) => (a.data.others ? showOthersTip(a.data, e) : setHover(a.data.key, e)))
      .on("pointermove", e => moveTip(e))
      .on("pointerleave", () => setHover(null))
      .on("click", (e, a) => { if (a.data.others) return; e.shiftKey ? toggleCompare(a.data.key) : select(a.data.key); })
      .call(sliceDrag, { arc, cx: w / 2, cy: h / 2 });

    // Direct labels (no legend to remember)
    const lab = labels ? arcs.filter(a => share(a.data.v) >= 0.06) : [];
    const pos = lab.map(a => {
      const m = mid(a);
      const rr = R + fs * 0.7 + lift(a);
      return { a, x: Math.sin(m) * rr, y: -Math.cos(m) * rr, side: Math.sin(m) >= 0 ? 1 : -1 };
    });
    [1, -1].forEach(side => {                       // push labels apart vertically
      const col = pos.filter(p => p.side === side).sort((p, q) => p.y - q.y);
      for (let i = 1; i < col.length; i++) {
        if (col[i].y - col[i - 1].y < fs * 1.15) col[i].y = col[i - 1].y + fs * 1.15;
      }
    });
    g.selectAll("text.dl").data(pos, p => p.a.data.key)
      .join("text").attr("class", "dl")
      .attr("x", p => p.x).attr("y", p => p.y).attr("dy", "0.35em")
      .attr("text-anchor", p => (Math.abs(p.x) < fs ? "middle" : p.side > 0 ? "start" : "end"))
      .attr("font-size", fs)
      .attr("fill", "#12161c")
      .attr("opacity", p => (isDim(p.a.data.key) ? 0.35 : 1))
      .attr("font-weight", 600)
      .text(p => `${Math.round(share(p.a.data.v) * 100)}%`);

    // Centre: total, or the share of the selected wilaya
    const sel = state.selected ? state.byKey.get(state.selected) : null;
    const big = sel ? `${(share(sel.population) * 100).toFixed(1)} %` : `${totalPop().toFixed(1)} M`;
    const small = sel ? sel.wilaya : "people";
    const bf = Math.min(r0 * 0.46, fs * 2.3);
    const sf = Math.min(r0 * 0.22, fs * 0.95);
    g.selectAll("text.c1").data([big]).join("text").attr("class", "c1")
      .attr("text-anchor", "middle").attr("y", bf * 0.2).attr("font-size", bf).attr("font-weight", 700).attr("fill", "#12161c").text(t => t);
    g.selectAll("text.c2").data([small]).join("text").attr("class", "c2")
      .attr("text-anchor", "middle").attr("y", bf * 0.2 + sf * 1.5).attr("font-size", sf).attr("fill", "#4b5563").text(t => t);
  }

  // d3.drag on a slice: a copy of the slice follows the pointer;
  // dropped on the compare tray -> added; dropped elsewhere -> flies back.
  function sliceDrag(selection, geo) {
    selection.each(function (a) {
      if (a.data.others) { d3.select(this).on(".drag", null); return; }
      d3.select(this).call(
        d3.drag().clickDistance(5)
          .on("start", e => {
            dragging = { key: a.data.key, x0: e.sourceEvent.clientX, y0: e.sourceEvent.clientY, ghost: null, hot: false };
          })
          .on("drag", e => {
            const se = e.sourceEvent;
            if (!dragging.ghost) {
              const box = donutEl.getBoundingClientRect();
              dragging.base = [box.left + geo.cx, box.top + geo.cy];
              dragging.ghost = d3.select("#dragLayer").append("path")
                .attr("d", geo.arc(a)).attr("fill", a.data.color)
                .attr("stroke", "#12161c").attr("stroke-width", 2).attr("opacity", 0.92)
                .attr("transform", `translate(${dragging.base})`);
              hideTip();
              renderDonut();
            }
            const dx = se.clientX - dragging.x0;
            const dy = se.clientY - dragging.y0;
            dragging.ghost.attr("transform", `translate(${dragging.base[0] + dx},${dragging.base[1] + dy})`);
            const r = $("#compare").getBoundingClientRect();
            dragging.hot = se.clientX >= r.left && se.clientX <= r.right && se.clientY >= r.top && se.clientY <= r.bottom;
            $("#compare").classList.toggle("hot", dragging.hot);
          })
          .on("end", () => {
            const dg = dragging;
            dragging = null;
            $("#compare").classList.remove("hot");
            if (!dg || !dg.ghost) { renderDonut(); return; }
            if (dg.hot) {
              dg.ghost.remove();
              addCompare(dg.key);
            } else {
              dg.ghost.transition().duration(350).ease(d3.easeCubicOut)
                .attr("transform", `translate(${dg.base})`).remove();
              setTimeout(() => dg.ghost.remove(), 450);   // safety net
              renderDonut();
            }
          })
      );
    });
  }

  // ---------------------------------------------------------
  // 8. COMPARE TRAY (external memory: values side by side)
  // ---------------------------------------------------------
  function renderCompare() {
    const el = $("#compare");
    const list = state.compare.map(k => state.byKey.get(k)).filter(Boolean);
    if (!list.length) {
      el.className = "compare empty";
      el.innerHTML = '<span class="arrow">⇣</span><b>Drag a slice here</b><span>to compare wilayas</span>';
      return;
    }
    el.className = "compare full";
    const maxP = d3.max(state.data, d => d.population);
    const maxU = d3.max(state.data, d => d.unemployment);
    const block = (title, get, max, fmt) =>
      `<div class="cmp-metric">${title}</div>` +
      list.map(d => `<div class="cmp-row"><span>${d.wilaya}</span><span class="cmp-bar"><i style="width:${(get(d) / max) * 100}%;background:${d.color}"></i></span><b>${fmt(get(d))}</b></div>`).join("");
    el.innerHTML =
      `<div class="cmp-head"><b>Compare</b><button type="button" data-clear>Clear ✕</button></div>` +
      block("Population", d => d.population, maxP, fmtPop) +
      block("Unemployment", d => d.unemployment, maxU, fmtUn) +
      (list.length === 1 ? '<div class="cmp-metric" style="text-transform:none;letter-spacing:0">Drop another slice…</div>' : "");
    el.querySelector("[data-clear]").onclick = () => { state.compare = []; leaveStory(); update(); };
  }

  // ---------------------------------------------------------
  // 9. RANKING BARS (Task 4) — horizontal, sorted, value at the end
  // ---------------------------------------------------------
  const barsEl = $("#bars");
  function renderBars(animate) {
    const w = barsEl.clientWidth;
    const h = barsEl.clientHeight;
    if (!w || !h) return;
    const fs = Math.max(11, rem() * 0.8);
    const un = state.metric === "unemployment";
    const sorted = state.data.slice().sort((a, b) => value(b) - value(a));
    const rank = new Map(sorted.map((d, i) => [d.key, i + 1]));
    const top = un ? fs * 1.7 : 2;
    const maxRows = Math.max(3, Math.floor((h - top) / (fs * 1.55)));
    let rows = sorted.slice(0, maxRows);
    // Many wilayas: keep the focused ones visible, with their rank
    const extra = [...focusSet()].map(k => state.byKey.get(k)).filter(d => d && !rows.includes(d));
    if (extra.length) rows = rows.slice(0, Math.max(1, rows.length - extra.length)).concat(extra);
    const cut = rows.length < sorted.length;
    $("#rankNote").textContent = cut ? `top ${rows.length - extra.length} of ${sorted.length}` : "";
    const name = d => (cut ? `${rank.get(d.key)}. ` : "") + d.wilaya;
    const left = d3.max(rows, d => textW(name(d), fs, 600)) + 10;
    const right = textW("00.0 M", fs, 600) + 8;
    const y = d3.scaleBand().domain(rows.map(d => d.key)).range([top, h - 2]).paddingInner(0.3).paddingOuter(0.1);
    const x = d3.scaleLinear().domain([0, d3.max(state.data, d => value(d))]).range([0, Math.max(10, w - left - right)]);
    const bh = Math.min(y.bandwidth(), fs * 1.5);
    const focus = focusSet();
    const T = sel => (animate ? sel.transition().duration(500).ease(d3.easeCubicInOut) : sel);

    const svg = d3.select(barsEl).selectAll("svg").data([0]).join("svg").attr("width", w).attr("height", h);
    const row = svg.selectAll("g.row").data(rows, d => d.key)
      .join(enter => {
        const g = enter.append("g").attr("class", "row").attr("transform", d => `translate(0,${y(d.key)})`).style("cursor", "pointer");
        g.append("rect").attr("class", "hit").attr("fill", "transparent");
        g.append("text").attr("class", "n").attr("text-anchor", "end");
        g.append("rect").attr("class", "bar").attr("rx", 2).attr("width", 0);
        g.append("text").attr("class", "v");
        return g;
      })
      .on("pointerenter", (e, d) => setHover(d.key, e))
      .on("pointermove", e => moveTip(e))
      .on("pointerleave", () => setHover(null))
      .on("click", (e, d) => (e.shiftKey ? toggleCompare(d.key) : select(d.key)));

    T(row).attr("transform", d => `translate(0,${y(d.key)})`).attr("opacity", d => (isDim(d.key) ? 0.3 : 1));
    row.select("rect.hit").attr("x", 0).attr("width", w).attr("height", y.bandwidth());
    row.select("text.n")
      .attr("x", left - 8).attr("y", y.bandwidth() / 2).attr("dy", "0.35em")
      .attr("font-size", fs).attr("font-weight", d => (focus.has(d.key) ? 700 : 500)).attr("fill", "#12161c")
      .text(name);
    T(row.select("rect.bar"))
      .attr("x", left).attr("y", (y.bandwidth() - bh) / 2).attr("height", bh)
      .attr("width", d => x(value(d)))
      .attr("fill", d => d.color)
      .attr("stroke", d => (focus.has(d.key) ? "#12161c" : state.hover === d.key ? "#12161c" : "none"))
      .attr("stroke-width", d => (focus.has(d.key) ? 2 : 1))
      .attr("stroke-dasharray", d => (!focus.has(d.key) && state.hover === d.key ? "3 2" : null));
    T(row.select("text.v"))
      .attr("x", d => left + x(value(d)) + 5).attr("y", y.bandwidth() / 2).attr("dy", "0.35em")
      .attr("font-size", fs).attr("font-weight", 600).attr("fill", "#374151")
      .text(d => (un ? fmtUn(d.unemployment) : fmtPop(d.population)));

    // Context: national average line (unemployment only)
    const avg = un ? [avgUn()] : [];
    const ax = v => left + x(v);
    const gl = svg.selectAll("g.avg").data(avg).join(enter => {
      const g = enter.append("g").attr("class", "avg");
      g.append("line").attr("stroke", "#12161c").attr("stroke-width", 1.3).attr("stroke-dasharray", "5 4");
      g.append("text").attr("text-anchor", "middle").attr("font-weight", 600).attr("fill", "#12161c");
      return g;
    });
    gl.raise();
    gl.select("line").attr("x1", ax).attr("x2", ax).attr("y1", top - 3).attr("y2", h - 2);
    gl.select("text").attr("x", ax).attr("y", fs * 0.95).attr("font-size", fs * 0.9).text(v => `average ${fmtUn(v)}`);
  }

  // ---------------------------------------------------------
  // 9b. FORCE BUBBLE CHART — population AND unemployment
  //     bubble = wilaya, AREA = population (same as the map circles)
  //     "By unemployment": forceX pulls each bubble to its unemployment rate
  //     "By region"      : forceX/forceY pull each bubble to its region centre
  //     forceCollide: bubbles never overlap. Drag a bubble: the others react.
  // ---------------------------------------------------------
  const bubblesEl = $("#bubbles");
  const bubSvg = d3.select(bubblesEl).append("svg");
  const bubAxis = bubSvg.append("g").attr("class", "axis");
  const bubAvg = bubSvg.append("g");
  const bubLinks = bubSvg.append("g");
  const bubDots = bubSvg.append("g");
  const bubHubs = bubSvg.append("g");                 // region names stay on top
  const bubTitle = bubSvg.append("text").attr("font-weight", 600).attr("fill", "#4b5563");
  let bubMode = "unemp";
  let bubDataset = null;
  let bubNodes = [];
  let bubDragging = false;
  let bubGeo = { w: 0, h: 0, m: null, x: null, fs: 12 };
  const REGION_SPOT = { West: [0.2, 0.45], Centre: [0.5, 0.33], East: [0.8, 0.45], South: [0.5, 0.78] };
  const nodeOf = new Map();

  const bubSim = d3.forceSimulation()
    .force("x", d3.forceX())
    .force("y", d3.forceY())
    .force("collide", d3.forceCollide(n => n.r + 1.5).iterations(3))
    .alphaDecay(0.03)
    .on("tick", bubTick)
    .stop();

  // Targets of the forces, depending on the mode
  function setBubForces() {
    const { w, h, m, x } = bubGeo;
    if (!m) return;
    const midY = m.top + (h - m.top - m.bottom) / 2;
    const spot = n => REGION_SPOT[n.d.region] || [0.5, 0.5];
    if (bubMode === "unemp") {
      bubSim.force("x").x(n => x(n.d.unemployment)).strength(0.9);   // position = the value
      bubSim.force("y").y(midY).strength(0.07);
    } else {
      bubSim.force("x").x(n => m.left + spot(n)[0] * (w - m.left - m.right)).strength(0.25);
      bubSim.force("y").y(n => m.top + spot(n)[1] * (h - m.top - m.bottom)).strength(0.25);
    }
  }

  function keepInside(n) {
    const { w, h, m } = bubGeo;
    n.x = Math.max(m.left + n.r, Math.min(w - m.right - n.r, n.x));
    n.y = Math.max(m.top + n.r, Math.min(h - m.bottom - n.r, n.y));
  }

  function bubTick() {
    if (!bubGeo.m) return;
    bubNodes.forEach(keepInside);
    bubDots.selectAll("g.bub").attr("transform", n => `translate(${n.x},${n.y})`);
    if (bubMode === "region") {
      bubLinks.selectAll("line")
        .attr("x2", n => n.x).attr("y2", n => n.y);
    }
  }

  // Drag (d3.drag): the bubble is fixed under the pointer (fx, fy),
  // the others are pushed away; released, it goes back to its place.
  const bubDrag = d3.drag()
    .clickDistance(4)
    .on("start", (e, n) => {
      bubDragging = true;
      hideTip();
      if (!e.active) bubSim.alphaTarget(0.3).restart();
      n.fx = n.x; n.fy = n.y;
    })
    .on("drag", (e, n) => { n.fx = e.x; n.fy = e.y; })
    .on("end", (e, n) => {
      bubDragging = false;
      if (!e.active) bubSim.alphaTarget(0);
      n.fx = null; n.fy = null;
    });

  function renderBubbles(animate) {
    const w = bubblesEl.clientWidth;
    const h = bubblesEl.clientHeight;
    if (!w || !h) return;
    const fs = Math.max(11, rem() * 0.76);
    const unemp = bubMode === "unemp";
    const m = { top: fs * 0.6, right: fs * 0.8, bottom: unemp ? fs * 2.6 : fs * 0.6, left: fs * 0.8 };
    const iw = w - m.left - m.right, ih = h - m.top - m.bottom;
    const rows = state.data;
    const maxPop = d3.max(rows, d => d.population);
    // bubbles must fit: total area about 24 % of the plot
    const area = d3.sum(rows, d => d.population / maxPop);
    const rMax = Math.min(Math.sqrt((iw * ih * 0.24) / (Math.PI * area)), Math.min(iw, ih) * 0.16);
    const [u0, u1] = d3.extent(rows, d => d.unemployment);
    const x = d3.scaleLinear().domain([u0 - 0.5, u1 + 0.5]).range([m.left + rMax * 0.5, w - m.right - rMax * 0.5]);
    const geoChanged = bubGeo.w !== w || bubGeo.h !== h || bubGeo.mode !== bubMode;
    bubGeo = { w, h, m, x, fs, mode: bubMode };

    // Nodes: one per wilaya (kept between renders so the layout does not jump)
    let settleNow = false;
    if (bubDataset !== state.dataset) {
      bubDataset = state.dataset;
      nodeOf.clear();
      bubNodes = rows.map(d => {
        const n = { d, key: d.key, x: x(d.unemployment), y: m.top + ih / 2 + (Math.random() - 0.5) * 20 };
        nodeOf.set(d.key, n);
        return n;
      });
      bubNodes.forEach(n => { n.r = Math.sqrt(n.d.population / maxPop) * rMax; });
      bubSim.nodes(bubNodes);
      setBubForces();
      settleNow = true;
    } else {
      bubNodes.forEach(n => { n.r = Math.sqrt(n.d.population / maxPop) * rMax; });
      if (geoChanged) {
        setBubForces();
        bubSim.alpha(0.8).restart();                      // the bubbles MOVE to the new layout
      }
    }
    const lf = fs * 0.8;
    bubNodes.forEach(n => {
      n.lsize = Math.min(lf, (lf * (n.r * 2 - 4)) / textW(n.d.wilaya, lf, 700));
      n.inside = n.lsize >= 8.5;
    });
    // a name written under a bubble needs room too
    bubSim.force("collide").radius(n => n.r + (n.inside || state.many ? 1.5 : lf * 1.2));
    if (settleNow) {                                     // first time: settled at once, no shaking
      bubSim.alpha(1);
      for (let i = 0; i < 160; i++) { bubSim.tick(); bubNodes.forEach(keepInside); }
      bubSim.alpha(0);
    }

    const focus = focusSet();
    bubSvg.attr("width", w).attr("height", h);

    // "By unemployment": an axis and the average line give the scale
    if (unemp) {
      bubAxis.attr("display", null).attr("transform", `translate(0,${h - m.bottom + 2})`)
        .call(d3.axisBottom(x).ticks(Math.max(3, Math.floor(iw / 60))).tickFormat(v => `${v} %`));
      bubAxis.selectAll("text").attr("font-size", fs * 0.85);
      const avg = avgUn();
      const ga = bubAvg.attr("display", null).selectAll("g").data([avg]).join(enter => {
        const g = enter.append("g");
        g.append("line").attr("stroke", "#12161c").attr("stroke-width", 1.2).attr("stroke-dasharray", "5 4");
        g.append("text").attr("text-anchor", "middle").attr("font-weight", 600).attr("fill", "#12161c")
          .style("paint-order", "stroke").style("stroke", "rgba(255,255,255,.9)").style("stroke-width", "3px");
        return g;
      });
      ga.select("line").attr("x1", x(avg)).attr("x2", x(avg)).attr("y1", m.top).attr("y2", h - m.bottom + 2);
      ga.select("text").attr("x", x(avg)).attr("y", m.top + fs * 0.6).attr("font-size", fs * 0.8).text(`average ${fmtUn(avg)}`);
      bubTitle.attr("display", null).attr("x", w - m.right).attr("y", h - fs * 0.25).attr("text-anchor", "end")
        .attr("font-size", fs * 0.8).text("unemployment →  ·  bubble area = population");
      bubLinks.selectAll("line").remove();
      bubHubs.selectAll("*").remove();
    } else {
      bubAxis.attr("display", "none");
      bubAvg.attr("display", "none");
      bubTitle.attr("display", "none");
      // region nodes (graph): each bubble is linked to its region
      const hubs = Object.entries(REGION_SPOT).filter(([r]) => rows.some(d => d.region === r))
        .map(([r, [fx, fy]]) => ({ r, x: m.left + fx * iw, y: m.top + fy * ih }));
      const hubOf = new Map(hubs.map(hb => [hb.r, hb]));
      bubLinks.selectAll("line").data(bubNodes, n => n.key).join("line")
        .attr("stroke", "#c3c8d0").attr("stroke-width", 1)
        .attr("x1", n => hubOf.get(n.d.region).x).attr("y1", n => hubOf.get(n.d.region).y)
        .attr("x2", n => n.x).attr("y2", n => n.y)
        .attr("opacity", n => (isDim(n.key) ? 0.3 : 1));
      const hg = bubHubs.selectAll("g").data(hubs, hb => hb.r).join(enter => {
        const g = enter.append("g");
        g.append("circle").attr("r", 4).attr("fill", "#fff").attr("stroke", "#6b7280").attr("stroke-width", 1.5);
        g.append("text").attr("text-anchor", "middle").attr("font-weight", 700).attr("fill", "#6b7280")
          .style("paint-order", "stroke").style("stroke", "rgba(255,255,255,.9)").style("stroke-width", "3px");
        return g;
      });
      hg.attr("transform", hb => `translate(${hb.x},${hb.y})`);
      hg.select("text").attr("y", -8).attr("font-size", fs * 0.75).text(hb => hb.r.toUpperCase());
    }

    // Bubbles: biggest first, small ones on top
    const sorted = bubNodes.slice().sort((a, b) => b.r - a.r);
    const bub = bubDots.selectAll("g.bub").data(sorted, n => n.key)
      .join(enter => {
        const g = enter.append("g").attr("class", "bub").attr("transform", n => `translate(${n.x},${n.y})`);
        g.append("circle").attr("class", "c");
        g.append("circle").attr("class", "ring").attr("fill", "none").attr("stroke", "#12161c").attr("stroke-dasharray", "3 2");
        g.append("text").attr("class", "blabel").attr("text-anchor", "middle").attr("dy", "0.35em");
        return g;
      })
      .on("pointerenter", (e, n) => { if (!bubDragging) setHover(n.key, e); })
      .on("pointermove", e => { if (!bubDragging) moveTip(e); })
      .on("pointerleave", () => { if (!bubDragging) setHover(null); })
      .on("click", (e, n) => (e.shiftKey ? toggleCompare(n.key) : select(n.key)))
      .call(bubDrag);
    bub.order();
    bub.attr("opacity", n => (isDim(n.key) ? 0.22 : 1));
    bub.select("circle.c")
      .attr("r", n => n.r)
      .attr("fill", n => n.d.color).attr("fill-opacity", 0.9)
      .attr("stroke", n => (focus.has(n.key) ? "#12161c" : "#fff"))
      .attr("stroke-width", n => (focus.has(n.key) ? 2.5 : 1.2));
    bub.select("circle.ring")
      .attr("r", n => n.r + 4)
      .attr("opacity", n => (state.hover === n.key && !focus.has(n.key) ? 1 : 0));
    // Name inside the bubble (smaller font if needed). If it does not fit:
    // under the bubble with 10 wilayas, only on hover / selection with 48.
    bub.select("text.blabel")
      .attr("font-size", n => (n.inside ? n.lsize : lf))
      .attr("dy", n => (n.inside ? "0.35em" : n.r + lf * 0.95))
      .text(n => (n.inside || !state.many || focus.has(n.key) || state.hover === n.key ? n.d.wilaya : ""));
    bubTick();
  }

  document.querySelectorAll("[data-bubmode]").forEach(btn => btn.addEventListener("click", () => {
    bubMode = btn.dataset.bubmode;
    document.querySelectorAll("[data-bubmode]").forEach(b => b.setAttribute("aria-pressed", String(b === btn)));
    renderBubbles(true);
  }));

  // ---------------------------------------------------------
  // 10. LINKED SELECTION (Task 5): hover = temporary, click = selection
  // ---------------------------------------------------------
  const tip = $("#tooltip");
  function showTip(d, e) {
    tip.innerHTML = `<b>${d.wilaya}</b><br>${fmtPop(d.population)} people<br>${fmtUn(d.unemployment)} unemployment` +
      (d.synthetic ? '<br><span class="m">synthetic value (scale test)</span>' : "");
    tip.hidden = false;
    moveTip(e);
  }
  function showOthersTip(o, e) {
    tip.innerHTML = `<b>${o.label}</b><br>${fmtPop(o.v)} people`;
    tip.hidden = false;
    moveTip(e);
  }
  function moveTip(e) {
    if (!e || tip.hidden) return;
    const pad = 14;
    const r = tip.getBoundingClientRect();
    let x = e.clientX + pad;
    let y = e.clientY + pad;
    if (x + r.width > innerWidth - 4) x = e.clientX - r.width - pad;
    if (y + r.height > innerHeight - 4) y = e.clientY - r.height - pad;
    tip.style.left = `${x}px`;
    tip.style.top = `${y}px`;
  }
  function hideTip() { tip.hidden = true; }

  function setHover(key, e) {
    if (dragging && dragging.ghost) return;
    if (key === state.hover) { if (key) moveTip(e); return; }
    state.hover = key;
    if (key && e) showTip(state.byKey.get(key), e); else hideTip();
    syncHighlights();
    redrawMapLight();
    renderDonut();
    renderBars(false);
    renderBubbles(false);
  }

  function select(key) {
    leaveStory();
    state.selected = state.selected === key ? null : key;
    update();
    if (state.selected) zoomTo(state.selected);
  }
  function addCompare(key) {
    leaveStory();
    if (!state.compare.includes(key)) {
      state.compare.push(key);
      if (state.compare.length > 3) state.compare.shift();
    }
    update();
  }
  function toggleCompare(key) {
    if (state.compare.includes(key)) {
      leaveStory();
      state.compare = state.compare.filter(k => k !== key);
      update();
    } else {
      addCompare(key);
    }
  }

  // ---------------------------------------------------------
  // 11. STORY MODE: one message per step, the presenter presses →
  // ---------------------------------------------------------
  const byPop = () => state.data.slice().sort((a, b) => b.population - a.population);
  const byUn = () => state.data.slice().sort((a, b) => b.unemployment - a.unemployment);
  const pct = d => `${Math.round((d.population / totalPop()) * 100)} %`;

  function densestPoint() {
    if (!syncProjection()) return [W / 2, H / 2];
    const R = lensR() * 0.7;
    const pts = state.data.map(d => proj([d.longitude, d.latitude]));
    let best = pts[0];
    let bestN = -1;
    pts.forEach(p => {
      const n = pts.filter(q => Math.hypot(q[0] - p[0], q[1] - p[1]) < R).length;
      if (n > bestN) { bestN = n; best = p; }
    });
    return best;
  }

  const STORY = [
    {
      msg: () => `${state.data.length} wilayas, ${totalPop().toFixed(1)} million people: where do they live?`,
      run: () => { setStory("population", null, [], false); return goHome(); }
    },
    {
      msg: () => `${byPop()[0].wilaya} alone holds ${pct(byPop()[0])} of these people`,
      run: () => { setStory("population", byPop()[0].key, [], false); return zoomTo(byPop()[0].key); }
    },
    {
      msg: () => "Unemployment does not follow population",
      run: () => { setStory("unemployment", byUn()[0].key, [], false); return goHome(); }
    },
    {
      msg: () => {
        const u = byUn();
        const hi = u[0];
        const lo = u[u.length - 1];
        return `${hi.wilaya} vs ${lo.wilaya}: ${hi.unemployment} % vs ${lo.unemployment} % unemployment`;
      },
      run: () => {
        const u = byUn();
        setStory("unemployment", null, [u[0].key, u[u.length - 1].key], false);
        return goHome();
      }
    },
    {
      msg: () => "Crowded areas? The fisheye lens spreads them out",
      run: () => {
        setStory("population", null, [], true);
        return goHome().then(() => { state.lensAt = densestPoint(); redrawMapLight(); });
      }
    },
    {
      msg: () => "Your turn: hover, click, or drag a slice to compare",
      run: () => { setStory("population", null, [], false); return goHome(); }
    }
  ];

  function setStory(metric, selected, compare, lens) {
    state.metric = metric;
    state.selected = selected;
    state.compare = compare;
    state.lens = lens;
    if (!lens) state.lensAt = null;
  }
  function goStep(i) {
    state.story = true;
    state.step = Math.max(0, Math.min(STORY.length - 1, i));
    STORY[state.step].run();
    update(true);
  }
  function leaveStory() {
    if (!state.story) return;
    state.story = false;
    state.lens = false;
    state.lensAt = null;
  }

  // ---------------------------------------------------------
  // 12. HEADER, LEGEND, STORY BAR
  // ---------------------------------------------------------
  function headlineText() {
    if (state.story) return STORY[state.step].msg();
    const sel = state.selected && state.byKey.get(state.selected);
    if (sel) return `${sel.wilaya}: ${fmtPop(sel.population)} people, ${fmtUn(sel.unemployment)} unemployment`;
    if (state.compare.length > 1) return `Comparing ${state.compare.map(k => state.byKey.get(k).wilaya).join(", ")}`;
    return state.metric === "population"
      ? `Where do ${totalPop().toFixed(1)} million people live?`
      : `Unemployment ranges from ${fmtUn(d3.min(state.data, d => d.unemployment))} to ${fmtUn(d3.max(state.data, d => d.unemployment))}`;
  }
  let lastHeadline = "";
  function renderHeadline() {
    const t = headlineText();
    if (t === lastHeadline) return;
    lastHeadline = t;
    const h1 = $("#headline");
    h1.classList.add("swap");
    setTimeout(() => { h1.textContent = t; h1.classList.remove("swap"); }, 160);
  }

  function renderLegend() {
    const el = $("#mapLegend");
    const fs = rem();
    if (state.many) {
      el.innerHTML = Object.entries(REGION_COLORS)
        .map(([n, c]) => `<span class="chip"><i style="background:${c}"></i>${n}</span>`).join("");
      return;
    }
    el.innerHTML = state.metric === "population"
      ? `<svg width="${fs * 1.6}" height="${fs * 1.2}"><circle cx="${fs * 0.6}" cy="${fs * 0.6}" r="${fs * 0.55}" fill="none" stroke="#6b7280"/><circle cx="${fs * 0.6}" cy="${fs * 0.83}" r="${fs * 0.3}" fill="none" stroke="#6b7280"/></svg>circle area = population`
      : `<svg width="${fs * 0.9}" height="${fs * 1.1}"><rect x="${fs * 0.2}" y="${fs * 0.1}" width="${fs * 0.45}" height="${fs}" fill="#8a929e"/></svg>bar height = unemployment`;
  }

  function renderStoryBar() {
    const el = $("#story");
    const scale = `<button type="button" class="ghost" data-scale aria-pressed="${state.dataset !== "tp"}" title="Test the interface with all 48 wilayas (synthetic values)">${state.dataset === "tp" ? "Scale test: 48 wilayas" : "Back to TP data"}</button>`;
    if (!state.story) {
      el.innerHTML = `<button type="button" class="play" data-play>▶ Story</button><span class="spacer"></span>${scale}`;
    } else {
      const dots = STORY.map((_, i) =>
        `<button type="button" data-step="${i}" class="${i < state.step ? "done" : i === state.step ? "cur" : ""}" aria-label="Step ${i + 1}"></button>`).join("");
      el.innerHTML = `<div class="dots">${dots}</div><span class="count">${state.step + 1} / ${STORY.length}</span><span class="spacer"></span>${scale}` +
        `<button type="button" class="nav" data-prev aria-label="Previous step">‹</button><button type="button" class="nav" data-next aria-label="Next step">›</button>`;
    }
  }
  $("#story").addEventListener("click", e => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.hasAttribute("data-play")) goStep(0);
    else if (b.hasAttribute("data-prev")) goStep(state.step - 1);
    else if (b.hasAttribute("data-next")) (state.step === STORY.length - 1 ? endStory() : goStep(state.step + 1));
    else if (b.dataset.step) goStep(+b.dataset.step);
    else if (b.hasAttribute("data-scale")) switchDataset();
  });
  function endStory() { leaveStory(); update(); }

  function switchDataset() {
    loadDataset(state.dataset === "tp" ? "all" : "tp");
    leaveStory();
    restyleBoundaries();
    offsets.clear();
    update(true);
    goHome();
  }

  // ---------------------------------------------------------
  // 13. CONTROLS + KEYBOARD
  // ---------------------------------------------------------
  document.querySelectorAll(".seg button").forEach(b => b.addEventListener("click", () => setMetric(b.dataset.metric)));
  function setMetric(m) {
    if (m === state.metric) return;
    leaveStory();
    state.metric = m;
    update(true);
  }
  $("#lensBtn").addEventListener("click", toggleLens);
  function toggleLens() {
    const was = state.lens;
    leaveStory();
    state.lens = !was;
    state.lensAt = state.lens ? (state.lensAt || densestPoint()) : null;
    update();
  }
  $("#resetBtn").addEventListener("click", reset);
  function reset() {
    leaveStory();
    state.selected = null;
    state.compare = [];
    state.hover = null;
    state.lens = false;
    state.lensAt = null;
    hideTip();
    update();
    goHome();
  }
  document.querySelectorAll(".tabs button").forEach(b => b.addEventListener("click", () => { $("#app").dataset.tab = b.dataset.tab; }));

  document.addEventListener("keydown", e => {
    if (e.target.closest && e.target.closest("input, textarea, select")) return;
    if (e.key === "ArrowRight") { e.preventDefault(); state.story ? (state.step === STORY.length - 1 ? endStory() : goStep(state.step + 1)) : goStep(0); }
    else if (e.key === "ArrowLeft" && state.story) { e.preventDefault(); goStep(state.step - 1); }
    else if (e.key === "Escape") reset();
    else if (e.key === "l" || e.key === "L") toggleLens();
    else if (e.key === "1") setMetric("population");
    else if (e.key === "2") setMetric("unemployment");
    else if (e.key === "f" || e.key === "F") {
      if (!document.fullscreenElement) document.documentElement.requestFullscreen?.(); else document.exitFullscreen?.();
    }
  });

  // ---------------------------------------------------------
  // 14. UPDATE EVERYTHING FROM THE STATE
  // ---------------------------------------------------------
  function update(animate = false) {
    document.querySelectorAll(".seg button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.metric === state.metric)));
    $("#lensBtn").setAttribute("aria-pressed", String(state.lens));
    renderHeadline();
    renderLegend();
    renderStoryBar();
    renderCompare();
    renderDonut();
    renderBars(animate);
    renderBubbles(animate);
    syncHighlights();
    scheduleMap(90, animate);
  }

  // New screen size (projector, rotation...): back to a well-framed overview
  let resizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (!state.selected && view.ready) goHome(false); }, 250);
  });

  // Charts are redrawn at their real size (text never shrinks)
  new ResizeObserver(() => { renderDonut(); renderBars(false); renderLegend(); }).observe(donutEl);
  new ResizeObserver(() => renderBars(false)).observe(barsEl);
  new ResizeObserver(() => renderBubbles(false)).observe(bubblesEl);

  update();
  await view.when();
  await goHome(false);
  goStep(0);
})().catch(err => {
  console.error(err);
  const h = document.getElementById("headline");
  if (h) h.textContent = "The map could not load (check the internet connection).";
});
