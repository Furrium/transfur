// Vercel Node function: forwards /api/* to the official SPV gateway so the
// hosted copy is same-origin for the browser.
const UPSTREAM = process.env.TRANSFUR_API_ORIGIN || 'https://hns.568131.xyz';

export default async function handler(request, response) {
  const path = request.url || '/api/status';
  const target = new URL(path, UPSTREAM);
  const headers = {...request.headers};
  // The gateway refuses cross-origin callers; this function is the server side.
  delete headers.origin;
  delete headers.host;
  delete headers['content-length'];
  const init = {method: request.method, headers, redirect: 'manual'};
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    if (chunks.length) init.body = Buffer.concat(chunks);
  }
  try {
    const upstream = await fetch(target, init);
    const body = Buffer.from(await upstream.arrayBuffer());
    response.status(upstream.status);
    response.setHeader('cache-control', 'no-store');
    const type = upstream.headers.get('content-type');
    if (type) response.setHeader('content-type', type);
    response.send(body);
  } catch {
    response.status(502).json({error: 'Node unreachable from the serverless function.'});
  }
}
