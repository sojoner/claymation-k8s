// The description agents and client generators read. The options match deploy/rgd/renderjob.yaml.
const SKILL = 'https://github.com/fournarin/claymation/blob/main/skills/claymation/SKILL.md';
const DESCRIPTION = `Renders stop-motion clay scenes on a GPU, as jobs.

1. Submit a job with \`POST /jobs\`. The answer is immediate: 202 and the job.
2. Call \`GET /jobs/{id}?wait=30\` until \`phase\` is \`Succeeded\` or \`Failed\`. The call returns as soon as
   the job finishes, or after 30 seconds.
3. Download the file from \`file_url\`.

The renderer sleeps when there is no work and starts by itself. If other services use the GPU, jobs wait until
it is free; \`message\` says so. Jobs run one at a time, survive restarts, and are deleted with their file a day
after they finish. There is no authentication. In the cluster, every job is a \`RenderJob\` object.

How to write a scene: ${SKILL}`;

export function openapi(base, scenes) {
  const options = {
    format: { type: 'string', enum: ['mp4', 'webp', 'gif', 'png', 'glb'], default: 'mp4', description: 'What to make. png is one picture, glb a 3D model.' },
    size: { type: 'string', example: 'hd', description: 'hd, fullhd, 4k, square, post, reel, small or WIDTHxHEIGHT up to 3840. Default: what the scene asks for.' },
    at: { type: 'number', minimum: 0, maximum: 60, default: 0, description: 'For png: the moment to draw, in seconds.' },
    seconds: { type: 'number', minimum: 0.1, maximum: 60, description: 'Length of the film.' },
    fps: { type: 'number', minimum: 1, maximum: 60, description: 'Poses a second. Default: 12, as in stop motion.' },
    light: { type: 'string', pattern: '^[a-z]+$', description: 'Name of a light, such as studio or golden.' },
    clear: { type: 'boolean', default: false, description: 'Leave out the backdrop. Not possible in mp4.' },
  };
  const time = (description) => ({ type: ['string', 'null'], format: 'date-time', description });
  const job = {
    type: 'object',
    required: ['id', 'phase', 'message', 'position', 'scene', 'format', 'created_at', 'started_at', 'finished_at', 'status_url', 'file_url'],
    properties: {
      id: { type: 'string' },
      phase: { type: 'string', enum: ['Queued', 'Running', 'Succeeded', 'Failed'] },
      message: { type: 'string', description: 'What the job waits for. If it failed: the end of the render log.' },
      position: { type: ['integer', 'null'], description: 'Place in the queue, 1 is next or running. Null when finished.' },
      scene: { type: ['string', 'null'], description: 'Name of the bundled scene. Null for your own.' },
      format: options.format,
      created_at: { type: 'string', format: 'date-time' }, started_at: time('When the render started'), finished_at: time('When the job finished'),
      status_url: { type: 'string' },
      file_url: { type: ['string', 'null'], description: 'Download link, once the job has succeeded.' },
    },
  };
  const body = (description, schema) => ({ description, content: { 'application/json': { schema } } });
  const error = (description) => body(description, { type: 'object', properties: { error: { type: 'string' } } });
  const Job = { $ref: '#/components/schemas/Job' };
  const id = { name: 'id', in: 'path', required: true, schema: { type: 'string' } };
  const missing = { 404: error('There is no such job') };
  const file = { schema: { type: 'string', format: 'binary' } };
  return {
    openapi: '3.1.0',
    info: { title: 'claymation render API', version: '2', description: DESCRIPTION },
    servers: [{ url: `${base}/api` }],
    paths: {
      '/jobs': {
        post: {
          operationId: 'submitJob', summary: 'Submit a render',
          description: 'Send JSON, or the scene file itself as `text/javascript` with the options in the query.',
          parameters: Object.entries(options).map(([name, { description, ...schema }]) => ({ name, in: 'query', description: `${description} Only with \`text/javascript\`.`, schema })),
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object', additionalProperties: false, oneOf: [{ required: ['scene'] }, { required: ['source'] }],
                  properties: {
                    scene: { type: 'string', enum: scenes, description: 'A scene that ships with claymation.' },
                    source: { type: 'string', maxLength: 1048576, description: 'Your own scene: an ES module that exports meta and build(ctx).' },
                    ...options,
                  },
                },
                example: { scene: 'breakfast', format: 'mp4', size: 'hd' },
              },
              'text/javascript': { schema: { type: 'string', description: 'An ES module that exports meta and build(ctx). 1 MiB at most.' } },
            },
          },
          responses: {
            202: { ...body('The queued job', Job), headers: { Location: { description: 'The status_url of the job', schema: { type: 'string' } } } },
            400: error('An option is wrong'), 413: error('The scene is too large'),
            415: error('Content-Type is neither application/json nor text/javascript'), 429: error('Too many jobs are waiting'),
          },
        },
        get: { operationId: 'listJobs', summary: 'List all jobs, newest first', responses: { 200: body('Jobs', { type: 'array', items: Job }) } },
      },
      '/jobs/{id}': {
        get: {
          operationId: 'getJob', summary: 'Get the status of a job',
          parameters: [id, { name: 'wait', in: 'query', description: 'Wait up to this many seconds for the job to finish', schema: { type: 'number', minimum: 0, maximum: 60, default: 0 } }],
          responses: { 200: body('The job', Job), ...missing },
        },
        delete: { operationId: 'deleteJob', summary: 'Cancel a job, or delete it with its file', parameters: [id], responses: { 204: { description: 'Deleted' }, ...missing } },
      },
      '/jobs/{id}/file': {
        get: {
          operationId: 'getFile', summary: 'Download the file of a job that succeeded', parameters: [id],
          responses: {
            200: { description: 'The file', content: { 'video/mp4': file, 'image/webp': file, 'image/gif': file, 'image/png': file, 'model/gltf-binary': file } },
            ...missing, 409: error('There is no file: the job is not finished or has failed'),
          },
        },
      },
      '/scenes': { get: { operationId: 'listScenes', summary: 'Names of the bundled scenes', responses: { 200: body('Names', { type: 'array', items: { type: 'string' } }) } } },
    },
    components: { schemas: { Job: job } },
  };
}
