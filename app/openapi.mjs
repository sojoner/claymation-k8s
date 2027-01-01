// The description agents and client generators read. The options match deploy/rgd/renderjob.yaml, and the
// styles match deploy/rgd/claystyle.yaml.
import { dump } from 'js-yaml';

// Upstream's own guides, which the image contains. guide.md is ours and comes first.
export const GUIDES = {
  scene: { file: 'SKILL.md', about: 'the full craft of clay scenes, with a checklist' },
  shapes: { file: 'references/shapes.md', about: 'every shape and operator, and recipes for faces, animals, food, plants, buildings' },
  motion: { file: 'references/motion.md', about: 'stop-motion timing, hops, walks, loops that close' },
  light: { file: 'references/set-light-lens.md', about: 'the set, the lights, framing, the lens' },
};

const describe = (api) => `Makes pictures, films and 3D models that look like stop-motion clay. Every render is a job: submit it, wait
for it, download the file.

## For agents: start here

**This service has no language model.** It does not take a prompt such as "a dancing cat". Either pick a bundled
scene, or write the scene yourself as a JavaScript module. \`GET /guide\` teaches that and has a template that works.

| The user wants | Do this |
|---|---|
| A quick clay picture or film, or a test | \`GET /scenes\`, then \`POST /jobs\` with \`scene\` |
| Something specific: their cat, a logo, a word, a greeting | \`GET /guide\`, write the scene, \`POST /jobs\` with \`source\` |
| A mood or a theme: rainbow, unicorn, cosy | \`GET /styles\`, choose one, add \`style\` |
| The same scene in other colours | The same job with another \`style\` |
| Smoother, or more handmade | \`finish\`: \`smooth\` or \`rough\` |
| A model for Blender, a game or AR | \`format\`: \`glb\` |
| A reel or story, a square post | \`size\`: \`reel\`, \`square\` or \`post\` |
| A picture with no background | \`format\`: \`png\` or \`webp\`, with \`clear\`: true |

## The three calls

\`\`\`sh
API=${api}
curl $API/jobs --json '{"scene": "breakfast", "style": "unicorn", "format": "png"}'   # 202, note the id
curl "$API/jobs/$ID?wait=30"                                                          # repeat until finished
curl $API/jobs/$ID/file -o breakfast.png
\`\`\`

1. \`POST /jobs\` answers at once with 202 and the job. Nothing has been rendered yet.
2. \`GET /jobs/{id}?wait=30\` answers when the job finishes, or after 30 seconds with its state at that time. Call it
   again while \`phase\` is \`Queued\` or \`Running\`. This needs no sleep in between. Allow your HTTP client more than 30 s.
3. When \`phase\` is \`Succeeded\`, download \`file_url\`. When it is \`Failed\`, read \`message\`.

## How long it takes

A render usually takes a few seconds, and the first after a pause a few more, because the renderer has to start.
**A long \`Queued\` is normal, not an error:** other services share the GPU, and jobs wait until it is free, for
hours if need be. \`message\` says what the job waits for. Do not submit it again: that only makes the queue longer. Tell the user it is
waiting and give them the \`status_url\`, or cancel it with \`DELETE /jobs/{id}\`.
Jobs run one at a time, oldest first. \`position\` is the place in the queue.

## Writing your own scene

1. Read \`GET /guide\`, and \`GET /guide/shapes\` for anything beyond simple forms. Look at a bundled scene with
   \`GET /scenes/{name}\`.
2. Choose a style and follow its \`guidance\`. In the scene, take the colours from \`kit.style\`, so that it works in
   every style.
3. Render a \`png\` first. **Download it and look at it.** Fix the biggest fault and render again. Two or three
   rounds are normal.
4. Render the film (\`mp4\`) last, in the final size.

Send the scene as the string \`source\` in JSON. Or send the file itself, which needs no escaping:

\`\`\`sh
curl "$API/jobs?format=png&at=0.5&style=forest" -H 'Content-Type: text/javascript' --data-binary @scene.js
\`\`\`

## Style, finish, detail, light

- \`style\` is a name from \`GET /styles\`. It sets the colours, the backdrop and usually the light and the finish.
  Scenes that read \`kit.style\` get exactly its colours. In all others, also the bundled ones, the colours are replaced
  by a good guess. White, grey and black stay.
- \`finish\` is how the clay is worked. It replaces the finish of the style.
- \`detail\` is how finely the shapes are sculpted. It makes edges cleaner. It adds no objects.
- \`light\` replaces the light of the scene and of the style.

Styles are read-only here. Whoever runs the cluster adds them as \`ClayStyle\` objects. For colours no style has, write them
into your own scene.

## When something goes wrong

| Answer | Meaning | What to do |
|---|---|---|
| 400 | An option is wrong; \`error\` names it | Correct it. Misspelled options are refused too |
| 404 | No such job, scene or style | Finished jobs are deleted after about a day. Submit it again |
| 409 | The file is not there yet, or the job failed | Ask for the job, not for the file |
| 413, 415 | Scene over 1 MiB, or a wrong Content-Type | Use \`application/json\` or \`text/javascript\` |
| 429, 503 | Too many jobs, or the API is starting | Wait as long as \`Retry-After\` says |
| \`Failed\` with an error and a line | Your scene has a mistake | Correct the scene and submit a new job |
| \`Failed\`: Stopped after 120 s | The scene is too heavy | Less \`detail\`, a smaller \`size\`, fewer \`seconds\` |

A failed job is never repeated by itself. Repeat one only after you changed something.

## Good manners

- Delete jobs you no longer need, such as drafts. Files are deleted about a day after the job finished, so save what the
  user wants to keep.
- A scene is a program that runs in the renderer, without network. Send only code that you wrote or have read.
- There is no authentication, and everyone who reaches the API sees all jobs. Put nothing secret into a scene. Do not cancel jobs
  that are not yours.

In the cluster, every job is a \`RenderJob\` object and every style a \`ClayStyle\`, so \`kubectl\` works as well.`;

export function openapi(base, scenes, host = '') {
  const url = `${host}${base}/api`;
  const options = {
    format: { type: 'string', enum: ['mp4', 'webp', 'gif', 'png', 'glb'], default: 'mp4', description: 'What to make. png is one picture and the best for drafts, mp4 a film, webp and gif an animation, glb a 3D model (without the finger marks).' },
    style: { type: 'string', maxLength: 63, pattern: '^[a-z0-9]([a-z0-9-]*[a-z0-9])?$', example: 'unicorn', description: 'Name of a style from GET /styles. Default: the colours of the scene.' },
    finish: { type: 'string', enum: ['smooth', 'handmade', 'rough'], description: 'How the clay is worked: smooth is careful and pearly, handmade is what the scene asks for, rough has deep marks and uneven shapes. Default: the finish of the style, otherwise handmade.' },
    detail: { type: 'string', enum: ['low', 'normal', 'high'], default: 'normal', description: 'How finely the shapes are sculpted. high gives cleaner edges and takes longer, low is for drafts and can break thin parts.' },
    size: { type: 'string', maxLength: 9, pattern: '^(hd|fullhd|4k|square|post|reel|small|[1-9]\\d{1,3}x[1-9]\\d{1,3})$', example: 'hd', description: 'hd (1280x720), fullhd, 4k, square, post (4:5), reel (9:16), small, or WIDTHxHEIGHT up to 3840. Default: what the scene asks for.' },
    at: { type: 'number', minimum: 0, maximum: 60, default: 0, description: 'For png: the moment to take, in seconds. Look at several moments of a film before you render it.' },
    seconds: { type: 'number', minimum: 0.1, maximum: 60, description: 'Length of the film. Default: one loop of the scene. Another length can cut the loop.' },
    fps: { type: 'number', minimum: 1, maximum: 60, description: 'Poses a second. Default: 12, as in stop motion. More looks less like clay.' },
    light: { type: 'string', maxLength: 30, pattern: '^[a-z]+$', example: 'golden', description: 'studio, morning, golden, dusk, overcast, rainy, underwater, night, candle or snow. Default: the light of the style, otherwise of the scene.' },
    clear: { type: 'boolean', default: false, description: 'Leave out the backdrop, for a transparent background. Only with png and webp.' },
  };
  const hex = (description) => ({ type: 'string', pattern: '^#[0-9a-fA-F]{6}$', description });
  const time = (description) => ({ type: ['string', 'null'], format: 'date-time', description });
  const orNull = (description) => ({ type: ['string', 'null'], description });
  const schemas = {
    Job: {
      type: 'object',
      required: ['id', 'phase', 'message', 'position', 'scene', 'style', 'finish', 'detail', 'format', 'created_at', 'started_at', 'finished_at', 'status_url', 'file_url'],
      properties: {
        id: { type: 'string' },
        phase: { type: 'string', enum: ['Queued', 'Running', 'Succeeded', 'Failed'], description: 'Succeeded and Failed are final.' },
        message: { type: 'string', description: 'What the job waits for. If it failed: the end of the render log, with the error.' },
        position: { type: ['integer', 'null'], description: 'Place in the queue, 1 is next or running. Null when finished.' },
        scene: orNull('Name of the bundled scene. Null for your own.'),
        style: orNull('The style you asked for.'), finish: orNull('The finish you asked for.'), detail: options.detail,
        format: options.format,
        created_at: { type: 'string', format: 'date-time' }, started_at: time('When the render started'), finished_at: time('When the job finished'),
        status_url: { type: 'string', description: 'Ask here for the state. Add ?wait=30.' },
        file_url: orNull('Download link, once the job has succeeded. It works for about a day.'),
      },
    },
    Style: {
      type: 'object', required: ['name', 'description', 'colors', 'guidance'],
      properties: {
        name: { type: 'string' },
        description: { type: 'string', description: 'One line to choose the style by.' },
        colors: {
          type: 'object', required: ['hero', 'second', 'accent', 'ground', 'neutral', 'backdrop'],
          description: 'A colour for each role. A scene reads them as numbers from kit.style, for example kit.style.hero.',
          properties: {
            hero: hex('The main subject'), second: hex('The next most important thing'), accent: hex('Small things that catch the eye'),
            ground: hex('What the subject stands on'), neutral: hex('Pale parts: bellies, clouds, plates'), backdrop: hex('The paper behind the set'),
            more: { type: 'array', items: hex('A further colour of the family'), description: 'kit.style.all holds hero, second, accent, ground and these.' },
          },
        },
        light: { type: 'string', description: 'The light it sets.' },
        finish: { type: 'object', description: 'How the clay is worked. 1 is what the scene asks for.', properties: Object.fromEntries(['marks', 'prints', 'lumps', 'shine'].map((k) => [k, { type: 'number' }])) },
        guidance: { type: 'string', description: 'Instructions for the author of a scene: shapes, props, mood, movement, what to avoid. Follow them when you write one.' },
      },
    },
    Error: { type: 'object', required: ['error'], properties: { error: { type: 'string', description: 'What is wrong, in words.' } } },
  };
  const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
  const body = (description, schema, example) => ({ description, content: { 'application/json': { schema, ...(example && { example }) } } });
  const error = (description) => body(description, ref('Error'));
  const textBody = (description, type) => ({ description, content: { [type]: { schema: { type: 'string' } } } });
  const inPath = (name, schema = {}) => ({ name, in: 'path', required: true, schema: { type: 'string', ...schema } });
  const missing = { 404: error('There is no such job. Finished jobs are deleted after about a day') };
  const file = { schema: { type: 'string', format: 'binary' } };
  const id = 'render-mk1x2y3z-a1b2c3';
  const queued = {
    id, phase: 'Queued', message: 'Waiting for GPU memory that another service is using', position: 1, scene: 'breakfast', style: 'unicorn', finish: null, detail: 'normal', format: 'png',
    created_at: '2027-01-01T18:00:00Z', started_at: null, finished_at: null, status_url: `${url}/jobs/${id}`, file_url: null,
  };
  const done = { ...queued, phase: 'Succeeded', message: 'The file is ready', position: null, started_at: '2027-01-01T18:00:05Z', finished_at: '2027-01-01T18:00:07Z', file_url: `${url}/jobs/${id}/file` };
  const failed = { ...queued, phase: 'Failed', message: 'file:///tmp/render-x/scene.js:12\nReferenceError: capsule is not defined', position: null, scene: null, started_at: done.started_at, finished_at: done.finished_at };

  return {
    openapi: '3.1.0',
    info: { title: 'claymation render API', version: '3', summary: 'Stop-motion clay pictures, films and 3D models, as jobs on a GPU', description: describe(url) },
    servers: [{ url }],
    tags: [
      { name: 'Jobs', description: 'Submit a render, follow it, download the file.' },
      { name: 'Looks', description: 'Styles: colours, light, finish and guidance.' },
      { name: 'Learning', description: 'How to write scenes, and scenes to learn from.' },
    ],
    paths: {
      '/jobs': {
        post: {
          operationId: 'submitJob', tags: ['Jobs'], summary: 'Submit a render',
          description: 'Answers at once; the render comes later. Send JSON with either `scene` or `source`. Or send the scene file itself as `text/javascript`, with the options in the query. Do not submit a waiting job a second time.',
          parameters: Object.entries(options).map(([name, { description, example, ...schema }]) => ({ name, in: 'query', description: `${description} Only with \`text/javascript\`; in JSON it belongs in the body.`, schema, ...(example && { example }) })),
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object', additionalProperties: false, oneOf: [{ required: ['scene'] }, { required: ['source'] }],
                  properties: {
                    scene: { type: 'string', enum: scenes, description: 'A scene that ships with claymation.' },
                    source: { type: 'string', maxLength: 1048576, description: 'Your own scene: an ES module that exports meta and build(ctx). GET /guide explains it.' },
                    ...options,
                  },
                },
                examples: {
                  draft: { summary: 'A picture to look at first', value: { scene: 'breakfast', style: 'unicorn', format: 'png', at: 0.5, size: 'hd' } },
                  film: { summary: 'The final film', value: { scene: 'breakfast', style: 'unicorn', format: 'mp4', size: 'fullhd', detail: 'high' } },
                  reel: { summary: 'A tall film for a phone, rough clay in evening light', value: { scene: 'giraffe', format: 'mp4', size: 'reel', finish: 'rough', light: 'golden' } },
                  cutout: { summary: 'A picture with no background', value: { scene: 'bunny', style: 'candy', format: 'png', clear: true } },
                  own: {
                    summary: 'Your own scene, with the colours of the style',
                    value: {
                      source: "export const meta = { seconds: 2 };\nexport function build({ kit, scene, camera, aspect }) {\n  kit.frame(camera, aspect, { target: [0, 0.5, 0], width: 3, height: 2 });\n  const ball = kit.piece(kit.sd.sphere(0, 0.5, 0, 0.5), [-0.7, -0.1, -0.7, 0.7, 1.2, 0.7], kit.style.hero);\n  scene.add(ball);\n  return { update(t) { const h = kit.hop(t, 1, 0.4); ball.position.y = h.y; kit.squash(ball, h.s); } };\n}\n",
                      style: 'rainbow', format: 'png', at: 0.3,
                    },
                  },
                },
              },
              'text/javascript': { schema: { type: 'string', description: 'An ES module that exports meta and build(ctx). 1 MiB at most.' } },
            },
          },
          responses: {
            202: {
              ...body('The job, queued. Ask for its state with status_url.', ref('Job'), queued),
              headers: { Location: { description: 'The status_url of the job', schema: { type: 'string' } } },
              links: { state: { operationId: 'getJob', parameters: { id: '$response.body#/id' } }, file: { operationId: 'getFile', parameters: { id: '$response.body#/id' } } },
            },
            400: error('An option is wrong, or there is no such scene or style. The error names it'), 413: error('The scene is too large'),
            415: error('Content-Type is neither application/json nor text/javascript'), 429: error('Too many jobs are waiting. Wait as long as Retry-After says'),
          },
        },
        get: { operationId: 'listJobs', tags: ['Jobs'], summary: 'List all jobs, newest first', description: 'The jobs of everyone, also finished ones of about the last day.', responses: { 200: body('Jobs', { type: 'array', items: ref('Job') }) } },
      },
      '/jobs/{id}': {
        get: {
          operationId: 'getJob', tags: ['Jobs'], summary: 'Get the state of a job, or wait for it',
          description: 'With `wait`, answers as soon as the job finishes, or when the time is over. The second case is a normal 200 with `phase` Queued or Running: call again.',
          parameters: [inPath('id'), { name: 'wait', in: 'query', description: 'Wait up to this many seconds for the job to finish. 30 is a good value.', schema: { type: 'number', minimum: 0, maximum: 60, default: 0 } }],
          responses: {
            200: { description: 'The job', content: { 'application/json': { schema: ref('Job'), examples: { waiting: { summary: 'Waiting for the GPU: call again', value: queued }, done: { summary: 'Done: download file_url', value: done }, failed: { summary: 'The scene has a mistake: correct it and submit a new job', value: failed } } } } },
            400: error('wait is not from 0 to 60'), ...missing,
          },
        },
        delete: { operationId: 'deleteJob', tags: ['Jobs'], summary: 'Cancel a job, or delete it with its file', description: 'Stops the render if it is running. Only for your own jobs.', parameters: [inPath('id')], responses: { 204: { description: 'Deleted' }, ...missing } },
      },
      '/jobs/{id}/file': {
        get: {
          operationId: 'getFile', tags: ['Jobs'], summary: 'Download the file of a job that succeeded', description: 'Supports range requests, so a browser can play the film from this address.', parameters: [inPath('id')],
          responses: {
            200: { description: 'The file, in the format of the job', content: { 'video/mp4': file, 'image/webp': file, 'image/gif': file, 'image/png': file, 'model/gltf-binary': file } },
            ...missing, 409: error('There is no file: the job is not finished or has failed'),
          },
        },
      },
      '/styles': {
        get: { operationId: 'listStyles', tags: ['Looks'], summary: 'List the styles, with colours and guidance', description: 'Read this before you choose a `style` or write a scene. The list can change at any time.', responses: { 200: body('Styles', { type: 'array', items: ref('Style') }) } },
      },
      '/styles/{name}': {
        get: { operationId: 'getStyle', tags: ['Looks'], summary: 'Get one style', parameters: [inPath('name')], responses: { 200: body('The style', ref('Style')), 404: error('There is no such style') } },
      },
      '/scenes': { get: { operationId: 'listScenes', tags: ['Learning'], summary: 'Names of the bundled scenes', responses: { 200: body('Names', { type: 'array', items: { type: 'string' } }, scenes) } } },
      '/scenes/{name}': {
        get: { operationId: 'getScene', tags: ['Learning'], summary: 'Source code of a bundled scene', description: 'To learn from, or to change and send back as `source`. starter and bunny are short.', parameters: [inPath('name', { enum: scenes })], responses: { 200: textBody('The ES module', 'text/javascript'), 404: error('There is no such scene') } },
      },
      '/guide': {
        get: { operationId: 'getGuide', tags: ['Learning'], summary: 'How to write a scene for this API', description: 'Read this first when you write a scene: the way of working, the contract, kit.style, a template that renders, and the usual faults.', responses: { 200: textBody('Markdown', 'text/markdown') } },
      },
      '/guide/{topic}': {
        get: {
          operationId: 'getGuideTopic', tags: ['Learning'], summary: 'Read more about one topic',
          description: `From the installed version of claymation. ${Object.entries(GUIDES).map(([name, { about }]) => `\`${name}\`: ${about}.`).join(' ')} Shell commands in them do not apply to this API.`,
          parameters: [inPath('topic', { enum: Object.keys(GUIDES) })], responses: { 200: textBody('Markdown', 'text/markdown'), 404: error('There is no such topic') },
        },
      },
    },
    components: { schemas },
  };
}

export const openapiYaml = (...args) => dump(openapi(...args), { noRefs: true, lineWidth: -1 });
