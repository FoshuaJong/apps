import { handleCpsatApiRequest } from './cpsat_api.js';
import { handleGlobeApiRequest } from './globe_api.js';
import { handleEdhApiRequest, EDHClock } from './edh_api.js';
import { handleLinkedinApiRequest } from './linkedin_api.js';
import { handleStaticRequest } from './static_proxy.js';
import { handleDraculaApiRequest } from './dracula_flow_api.js';
import { handleAramMetaApiRequest, scrapeAramMeta } from './aram_meta_api.js';
import { handleThirtySixRequest, isThirtySixPath, ThirtySixRoom } from './thirty_six_api.js';

// Named export required by Wrangler for Durable Object class resolution
export { EDHClock, ThirtySixRoom };

export async function handleRequest(request, env, ctx) {
  const url = new URL(request.url);
  if (url.pathname.startsWith('/cpsat/api/')) {
    return handleCpsatApiRequest(request, env);
  }
  if (url.pathname.startsWith('/globe/api/')) {
    return handleGlobeApiRequest(request, env);
  }
  if (url.pathname.startsWith('/edh/')) {
    return handleEdhApiRequest(request, env);
  }
  if (url.pathname.startsWith('/linkedin/api/')) {
    return handleLinkedinApiRequest(request, env);
  }
  if (url.pathname.startsWith('/dracula/api/')) {
    return handleDraculaApiRequest(request, env);
  }
  if (url.pathname.startsWith('/aram_meta/api/')) {
    return handleAramMetaApiRequest(request, env);
  }
  if (isThirtySixPath(url.pathname)) {
    return handleThirtySixRequest(request, env);
  }
  return handleStaticRequest(request, env, ctx);
}

export default {
  async fetch(request, env, ctx) {
    return handleRequest(request, env, ctx);
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(scrapeAramMeta(env));
  },
};
