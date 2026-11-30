// Cloudflare Worker: serves the built wallet and forwards /api/* to the
// official SPV gateway, so the hosted copy is same-origin for the browser.
const UPSTREAM = 'hns.568131.xyz';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      const target = new URL(request.url);
      target.protocol = 'https:';
      target.host = UPSTREAM;
      const headers = new Headers(request.headers);
      // The gateway compares Origin against its own configured origin and
      // refuses cross-origin calls; this proxy is the trusted server side.
      headers.delete('origin');
      headers.delete('host');
      const init = {method: request.method, headers, redirect: 'manual'};
      if (request.method !== 'GET' && request.method !== 'HEAD')
        init.body = request.body;
      let response;
      try {
        response = await fetch(target.toString(), init);
      } catch (error) {
        return Response.json({error: 'Node unreachable from the edge.'}, {status: 502});
      }
      const out = new Headers(response.headers);
      out.set('cache-control', 'no-store');
      return new Response(response.body, {status: response.status, headers: out});
    }
    return env.ASSETS.fetch(request);
  }
};
