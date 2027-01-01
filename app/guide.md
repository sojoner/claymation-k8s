# Writing a clay scene for this API

You are the author: this service has no language model. You write a scene as a JavaScript module, send it as a
job, look at the picture, and improve it. The bundled scenes need no writing.

## The loop that works

1. `GET /styles`. Choose one, or none. Follow its `guidance` as if the user had written it. What the user said
   themselves comes first.
2. Write the brief in one sentence: subject, action, mood, screen shape.
3. Read `GET /guide/shapes` before you model anything beyond balls and rolls. `GET /scenes/{name}` returns the
   source of a bundled scene to learn from: `starter` and `bunny` are short, `snail-log` is rich.
4. Send a cheap still first: `{"source": ..., "style": ..., "format": "png", "at": 0.5, "size": "hd"}`.
5. **Download the picture and look at it.** The first one is never good enough. Check the list below, fix the
   biggest fault, and send it again. Expect two or three rounds. Look at two or three moments with `at`.
6. Only then ask for the film: `"format": "mp4"`, and the final `size`. Keep `"detail": "high"` for this last job.
7. Give the user the `file_url`, and say that it stops working after a day. Save the file if they need it longer.

## The contract

- One ES module, 1 MiB at most. It exports `meta` and `build(ctx)`. No imports: `ctx` has everything
  (`THREE`, `kit`, `scene`, `camera`, `aspect`, `set`). There is no network and no other file.
- `update(t)` gets the time in seconds, in steps of 1/12 s. For a loop it must depend on `t` alone, and
  `t = seconds` must look like `t = 0`.
- A render may take 120 s. If a job fails, `message` has the end of the log with your error and its line.

## Use the style

`kit.style` is always there, also in jobs without a style; it then holds plain, warm colours.

| Value | Use it for |
|---|---|
| `hero` | the main subject, and nothing else of that size |
| `second` | the next most important thing |
| `accent` | small things that catch the eye: a scarf, a berry, a star |
| `ground` | what the subject stands on |
| `neutral` | pale parts: bellies, clouds, plates |
| `backdrop` | the paper behind the set. It is set for you |
| `all` | a list: hero, second, accent, ground, then the further colours. For repeats, letters, stripes |
| `name` | the style's name, or `null` |

The values are numbers, such as `0xe8505b`. Take every colour from here, and the same scene works in every style.
Reading `kit.style` once turns the automatic recolouring off, so a colour you write yourself then stays as it is.
Use your own only where the thing demands it (a black pupil, a flame).

Style, `finish` and `detail` are applied on top of your numbers, so write `lumps`, `dents` and `detail`
as for a normal scene. Leave `light` and the backdrop out of `meta`, unless the scene is made for a certain light.

- `finish`: `smooth` is careful and pearly, `handmade` is normal, `rough` has deep marks and uneven shapes.
- `detail`: `low`, `normal` or `high` sets how finely shapes are sculpted: higher means cleaner edges
  where colours meet and rounder thin parts. It adds no objects. For a richer
  picture, add things: something blurred in front, something paler behind, small repeated things on the ground.

To use a scene outside this service too, write `kit.style ?? { hero: 0xe2725b, ... }`.

## A scene to start from

This renders as it is, in every style.

```js
// "A small round creature hops on a mossy mound, under two clouds and a few stars."
export const meta = { size: [1280, 720], fps: 12, seconds: 2, loop: true, set: { size: 6 }, lens: { focus: 0.45, band: 0.25, blur: 2.5 } };

export function build({ kit, scene, camera, aspect }) {
  const { sd, op, piece, eye } = kit, s = kit.style;
  const fit = (a) => kit.frame(camera, a, { target: [0, 0.95, 0], dir: [0.1, 0.35, 1], width: 4.6, height: 2.8, tallWidth: 2.8 });
  fit(aspect);

  // A piece is a shape, the box that holds it with a little air (two corners), and a colour.
  scene.add(piece(sd.ellipsoid(0, 0, 0, 1.7, 0.32, 1.1), [-1.9, -0.05, -1.3, 1.9, 0.5, 1.3], s.ground, { seed: 1, detail: 32 }));

  const hero = piece(op.blend(0.1, sd.ellipsoid(0, 0.45, 0, 0.45, 0.45, 0.4), sd.capsule([-0.2, 0.75, 0], [-0.3, 1.1, 0], 0.11, 0.07),
    sd.capsule([0.2, 0.75, 0], [0.3, 1.1, 0], 0.11, 0.07)), [-0.65, -0.1, -0.6, 0.65, 1.35, 0.6], s.hero, { seed: 2 });
  for (const x of [-0.15, 0.15]) { const e = eye(0.1); e.position.set(x, 0.6, 0.34); hero.add(e); }
  // A patch of another colour is a thin skin over the same shape. Small parts are pieces of their own, pressed in.
  hero.add(piece(op.skin(sd.ellipsoid(0, 0.45, 0, 0.45, 0.45, 0.4), sd.ellipsoid(0, 0.2, 0.4, 0.22, 0.2, 0.3), 0.045, 0.04),
    [-0.4, -0.05, 0, 0.4, 0.65, 0.6], s.neutral, { seed: 3, lumps: 0.4, dents: 0, detail: 64, floor: null }));
  const nose = piece(sd.ellipsoid(0, 0, 0, 0.06, 0.045, 0.05), [-0.1, -0.08, -0.09, 0.1, 0.08, 0.09], s.accent, { seed: 4, detail: 90, dents: 0, floor: null });
  nose.position.set(0, 0.52, 0.41); hero.add(nose);
  scene.add(hero);

  // Small repeated things: sculpt one for each colour, then clone it.
  const ball = s.all.map((c, i) => piece(sd.ellipsoid(0, 0, 0, 0.1, 0.085, 0.1), [-0.15, -0.13, -0.15, 0.15, 0.13, 0.15], c, { seed: 10 + i, detail: 70, dents: 1 }));
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 + 0.2, b = ball[i % ball.length].clone();
    b.position.set(Math.cos(a) * 1.25, 0.24, Math.sin(a) * 0.8); b.rotation.y = a; scene.add(b);
  }

  const puff = piece(op.blend(0.1, sd.sphere(-0.3, 0, 0, 0.2), sd.sphere(0, 0.08, 0, 0.28), sd.sphere(0.32, 0, 0, 0.18)),
    [-0.6, -0.3, -0.4, 0.6, 0.45, 0.4], s.neutral, { seed: 30, floor: null });
  const clouds = [[-1.5, 1.6, -0.8], [1.55, 1.45, -1]].map((p, i) => { const c = i ? puff.clone() : puff; c.position.set(...p); scene.add(c); return c; });
  const star = kit.logo('M12 2 L15 9 L22 9.5 L16.5 14 L18.5 21 L12 17 L5.5 21 L7.5 14 L2 9.5 L9 9Z', s.accent, { size: 0.32, depth: 0.1 });
  for (const [x, y, r] of [[-0.75, 1.5, 0.2], [0.75, 1.75, -0.2], [-2, 1.05, 0.1]]) { const c = star.clone(); c.position.set(x, y, -1); c.rotation.z = r; scene.add(c); }

  return {
    update(t) {
      const h = kit.hop(t % 1, 1, 0.3);
      hero.position.y = 0.25 + h.y; kit.squash(hero, h.s);
      clouds.forEach((c, i) => { c.position.y = [1.6, 1.45][i] + 0.05 * Math.sin(Math.PI * t + i * 2); });
    },
    resize: fit,
  };
}
```

## Look for these faults

- **Cut-off pieces:** flat sides or holes. The box of the piece is too small.
- **Floating or sunken things,** and hard gaps between parts that should touch.
- **Thin parts that vanish or look like stairs.** A part needs 4 cells across: raise `detail` on that piece.
- **An unclear subject.** Squint: is the hero the first thing you see? Does its face look at the camera?
- **Empty space.** No bare corner, no empty strip in front, and nothing that matters in the blur.
- **Too many colours of the same size.** One is large, one is medium, the rest are small.
- **Plastic.** If it looks like smooth CG, use `finish: "handmade"` or `"rough"`.
- **The loop jumps.** Compare the pictures `at` 0 and just before the end.

## More

`GET /guide/scene` (the full craft, with a checklist; its shell commands do not apply here), `/guide/shapes`,
`/guide/motion` and `/guide/light` (set, light, lens). These come with the installed version of claymation.
