// Vercel Node function: forwards /api/* to the official SPV gateway.
//
// The origin is pinned by IP with an explicit SNI/Host so the function works
// even while an edge resolver still holds the old CDN address. Override the
// address with TRANSFUR_API_IP if the server moves.
import https from 'node:https';

const ORIGIN_HOST = process.env.TRANSFUR_API_HOST || 'hns.568131.xyz';
const ORIGIN_IP = process.env.TRANSFUR_API_IP || '186.241.68.236';

function forward(request, path, body) {
  return new Promise((resolve, reject) => {
    const headers = {};
    for (const [key, value] of Object.entries(request.headers)) {
      if (['host', 'origin', 'content-length', 'connection'].includes(key)) continue;
      headers[key] = value;
    }
    headers.host = ORIGIN_HOST;
    if (body) headers['content-length'] = body.length;
    const req = https.request({
      host: ORIGIN_IP,
      port: 443,
      path,
      method: request.method,
      servername: ORIGIN_HOST,
      headers,
      timeout: 20000
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks)}));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (body) req.end(body); else req.end();
  });
}

function requestPath(request) {
  // The rewrite puts the original tail in `upstream`; keep any other query.
  const query = {...(request.query || {})};
  const tail = query.upstream || query.path || '';
  delete query.upstream;
  delete query.path;
  const rest = new URLSearchParams(query).toString();
  return `/api${tail ? `/${tail}` : ''}${rest ? `?${rest}` : ''}`;
}

export default async function handler(request, response) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = chunks.length ? Buffer.concat(chunks) : null;
  try {
    const answer = await forward(request, requestPath(request), body);
    response.status(answer.status);
    response.setHeader('cache-control', 'no-store');
    const contentType = answer.headers['content-type'];
    if (contentType) response.setHeader('content-type', contentType);
    response.send(answer.body);
  } catch {
    response.status(502).json({error: 'Node unreachable from the serverless function.'});
  }
}
