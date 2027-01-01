// The description agents and client generators read.
const query = (name, description, schema) => ({ name, in: 'query', description, schema });

export function openapi(base, scenes) {
  const options = [
    query('format', 'What to make. png is one picture, glb a 3D model.', { type: 'string', enum: ['mp4', 'webp', 'gif', 'png', 'glb'], default: 'mp4' }),
    query('size', 'hd, fullhd, 4k, square, post, reel, small or WIDTHxHEIGHT. Default: what the scene asks for.', { type: 'string', example: 'hd' }),
    query('at', 'For png: the moment to draw, in seconds.', { type: 'number', default: 0, minimum: 0, maximum: 60 }),
    query('seconds', 'Length of the film.', { type: 'number', minimum: 0.1, maximum: 60 }),
    query('fps', 'Poses a second. Default: 12, as in stop motion.', { type: 'number', minimum: 1, maximum: 60 }),
    query('light', 'Name of a light, such as studio or golden.', { type: 'string' }),
    query('clear', 'Leave out the backdrop. Not possible in mp4.', { type: 'boolean', default: false }),
  ];
  const binary = { schema: { type: 'string', format: 'binary' } };
  const error = (description) => ({ description, content: { 'application/json': { schema: { type: 'object', properties: { error: { type: 'string' } } } } } });
  const responses = {
    200: { description: 'The file', content: { 'video/mp4': binary, 'image/webp': binary, 'image/gif': binary, 'image/png': binary, 'model/gltf-binary': binary } },
    400: error('An option is wrong'), 422: error('The scene failed. The error holds the end of the render log.'),
    503: error('Too many renders are waiting'), 504: error('The render took too long'),
  };
  return {
    openapi: '3.1.0',
    info: {
      title: 'claymation render API', version: '1',
      description: 'Renders stop-motion clay scenes on a GPU. The first request after a break waits while the service starts. '
        + 'How to write a scene: https://github.com/fournarin/claymation/blob/main/skills/claymation/SKILL.md',
    },
    servers: [{ url: `${base}/api` }],
    paths: {
      '/render': {
        get: {
          operationId: 'renderBundledScene', summary: 'Render a scene that ships with claymation',
          parameters: [{ ...query('scene', 'Name of the scene', { type: 'string', enum: scenes }), required: true }, ...options], responses,
        },
        post: {
          operationId: 'renderScene', summary: 'Render your own scene', parameters: options,
          requestBody: {
            required: true, description: 'An ES module that exports meta and build(ctx). 1 MiB at most.',
            content: { 'text/javascript': { schema: { type: 'string' } } },
          },
          responses: { ...responses, 413: error('The scene is too large'), 415: error('Content-Type is not text/javascript') },
        },
      },
      '/scenes': { get: { operationId: 'listScenes', summary: 'Names of the bundled scenes', responses: { 200: { description: 'Names', content: { 'application/json': { schema: { type: 'array', items: { type: 'string' } } } } } } } },
      '/info': { get: { operationId: 'info', summary: 'What WebGL draws with', responses: { 200: { description: 'Renderer', content: { 'application/json': { schema: { type: 'object' } } } } } } },
    },
  };
}
