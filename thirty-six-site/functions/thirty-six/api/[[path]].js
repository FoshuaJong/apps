// Forwards every /thirty-six/api/* request (room creation and the room WebSocket)
// to the `apps` Worker over a service binding. The Worker owns the routes, the
// rate limiter and the ThirtySixRoom Durable Object, so both sites share one
// implementation. WebSocket upgrades pass straight through a service binding.

export async function onRequest({ request, env }) {
  if (!env.APPS) {
    console.error('thirty-six-site: APPS service binding is missing');
    return new Response(JSON.stringify({ error: 'UNAVAILABLE' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  }
  return env.APPS.fetch(request);
}
