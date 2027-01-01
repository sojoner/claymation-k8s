// Gives a scene a style: a colour for each role, a light, and how the clay is worked. The renderer wraps every
// scene in this. Scenes that read `kit.style` get exactly these colours. In others, the colours are replaced
// after the scene is built, as well as that can be guessed.
const DEFAULT = {
  name: null,
  colors: { hero: '#e2725b', second: '#5b8fd6', accent: '#f2b33d', ground: '#8fae5d', neutral: '#f4e9d6', backdrop: '#f0dcc0', more: [] },
};
// How much of each: 1 is what the scene asks for.
const FINISHES = {
  smooth: { marks: 0.3, prints: 0.2, lumps: 0.4, shine: 1.6 },
  handmade: { marks: 1, prints: 1, lumps: 1, shine: 1 },
  rough: { marks: 3, prints: 1.7, lumps: 1.5, shine: 0.5 },
};
const DETAILS = { low: 0.6, normal: 1, high: 1.7 };
const number = (hex) => parseInt(hex.slice(1), 16);

export function restyle(mod, { style, finish, detail } = {}) {
  const { colors: { more = [], ...roles }, name } = style ?? DEFAULT;
  const work = { ...FINISHES.handmade, ...style?.finish, ...FINISHES[finish] }, cells = DETAILS[detail] ?? 1;
  const colors = Object.fromEntries(Object.entries(roles).map(([role, hex]) => [role, number(hex)]));
  const palette = [colors.hero, colors.second, colors.accent, colors.ground, ...more.map(number)];
  let aware = false;

  const meta = { ...mod.meta };
  if (style) {
    meta.set = { ...meta.set, backdrop: colors.backdrop };
    if (style.light) meta.light = style.light;
  }

  // Lumps and detail belong to the sculpting, so they are set in the calls a scene makes. The defaults
  // are those of the kit; where `detail` is null, the kit chooses it.
  const sculpting = ({ lumps, dents, detail: d }, options = {}) => {
    const o = { ...options };
    if (lumps != null) { o.lumps = (o.lumps ?? lumps) * work.lumps; o.dents = Math.round((o.dents ?? dents) * work.lumps); }
    if (o.detail ?? d) o.detail = (o.detail ?? d) * cells;
    return o;
  };
  const wrapKit = (kit) => Object.defineProperty({
    ...kit,
    piece: (f, bounds, color, o) => kit.piece(f, bounds, color, sculpting({ lumps: 1, dents: 2, detail: 48 }, o)),
    sculpt: (f, bounds, o) => kit.sculpt(f, bounds, sculpting({ detail: 48 }, o)),
    text: (words, color, o) => kit.text(words, color, sculpting({ lumps: 0.8, dents: 1 }, o)),
    logo: (path, color, o) => kit.logo(path, color, sculpting({ lumps: 0.8, dents: 2 }, o)),
    critter: (o) => kit.critter(sculpting({ detail: 90 }, o)),
  }, 'style', { enumerable: true, get() { aware = true; return { name, ...colors, all: palette }; } });

  return {
    meta,
    async build(ctx) {
      const live = await mod.build({ ...ctx, kit: wrapKit(ctx.kit) });
      const clay = clayMeshes(ctx);
      for (const { material } of new Map(clay.map((mesh) => [mesh.material, mesh])).values()) finishClay(material, work);
      if (style && !aware) recolour(ctx.THREE, clay, palette);
      return live;
    },
  };
}

function clayMeshes({ scene, set }) {
  const found = [];
  scene.traverse((o) => { if (o !== set.backdrop && o.material?.userData?.clay) found.push(o); });
  return found;
}

function finishClay(m, { marks, prints, shine }) {
  const u = m.userData.clay;
  u.uClayDetail.value *= marks;
  u.uClayPrints.value = Math.min(1, u.uClayPrints.value * prints);
  m.roughness = Math.min(1, Math.max(0.3, m.roughness / shine ** 0.6));
  m.clearcoat = Math.min(1, m.clearcoat * shine ** 3);
}

// Finds the colours a scene uses, gives each a partner from the palette, and replaces them. White, grey and
// black keep their meaning: eyes, clouds, steam.
function recolour(THREE, meshes, palette) {
  const SRGB = THREE.SRGBColorSpace, hsl = (c) => c.getHSL({}, SRGB);
  const isColour = ({ s, l }) => s >= 0.25 && l >= 0.08 && l <= 0.92;
  const sources = [], materials = new Set(), geometries = new Set();
  const add = (color, size, apply) => {
    const own = hsl(color);
    // Nearly the same colour stays the same colour.
    const same = sources.find(({ own: o }) => hueDistance(o.h, own.h) < 0.02 && Math.abs(o.l - own.l) < 0.05);
    if (same) { same.size += size; same.apply.push(apply); } else sources.push({ own, size, apply: [apply] });
  };
  for (const mesh of meshes) {
    const { material: m, geometry: g } = mesh;
    if (!g.boundingSphere) g.computeBoundingSphere();
    const size = g.boundingSphere.radius ** 2;
    if (isColour(hsl(m.color))) {
      if (!materials.has(m)) add(m.color, size, (c) => { m.color.copy(c); m.sheenColor.copy(c).lerp(new THREE.Color(0xffffff), 0.55); });
      materials.add(m);
    } else if (m.vertexColors && g.attributes.color && !geometries.has(g)) { geometries.add(g); painted(g, size); }
  }

  // Colours painted on one piece are in its vertices, mixed with shading. Those of one hue change together and
  // keep their differences in brightness.
  function painted(g, size) {
    const col = g.attributes.color, hues = new Map(), c = new THREE.Color();
    const brightness = (x) => Math.max(x.r, x.g, x.b);
    for (let i = 0; i < col.count; i++) {
      c.fromBufferAttribute(col, i);
      const own = hsl(c);
      if (!isColour(own)) continue;
      const key = Math.round(own.h * 12) % 12, group = hues.get(key) ?? hues.set(key, { list: [], sum: new THREE.Color(0) }).get(key);
      group.list.push(i); group.sum.add(c);
    }
    for (const { list, sum } of hues.values()) {
      const mean = sum.multiplyScalar(1 / list.length), middle = brightness(mean);
      add(mean, size * list.length / col.count, (to) => {
        for (const i of list) {
          const k = Math.min(1.3, brightness(c.fromBufferAttribute(col, i)) / middle);
          col.setXYZ(i, to.r * k, to.g * k, to.b * k);
        }
        col.needsUpdate = true;
      });
    }
  }

  // The largest pieces choose first. A palette colour that is taken costs more, and its next user gets another
  // shade of it, so that pieces side by side stay apart.
  const choices = palette.map((n) => { const color = new THREE.Color(n); return { color, own: hsl(color), uses: 0 }; });
  for (const { own, apply } of sources.sort((a, b) => b.size - a.size)) {
    const cost = (p) => 2 * hueDistance(p.own.h, own.h) + 0.6 * Math.abs(p.own.l - own.l) + 0.4 * p.uses;
    const best = choices.reduce((a, b) => (cost(b) < cost(a) ? b : a));
    const shade = [0, -0.14, 0.08, -0.24][best.uses++ % 4], { h, s, l } = best.own;
    const color = new THREE.Color().setHSL(h, s, Math.min(0.93, Math.max(0.12, l + shade)), SRGB);
    for (const change of apply) change(color);
  }
}

function hueDistance(a, b) { const d = Math.abs(a - b); return Math.min(d, 1 - d); }
