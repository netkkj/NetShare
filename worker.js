// NetShare — Worker que entrega credenciais TEMPORÁRIAS de TURN para o site (rota /turn-credentials).
// Os segredos ficam só aqui (como Secret), nunca no index.html. Funciona com UM destes provedores:
//
//  A) Metered Open Relay (grátis, sem cartão), de um destes dois jeitos:
//     A1) Credencial criada no painel (Username + Password) -> cadastre:
//           METERED_USERNAME (texto) e METERED_PASSWORD (Secret)
//     A2) API de credenciais -> cadastre o Secret:
//           METERED_CREDENTIALS_URL = URL completa com a apiKey no final
//                                     (…/api/v1/turn/credentials?apiKey=SUA_CHAVE)
//  B) Cloudflare Realtime TURN (pede cartão) -> cadastre:
//       TURN_KEY_ID (texto) e TURN_KEY_API_TOKEN (Secret)
//
//  Opcional: ALLOWED_ORIGINS = sites autorizados, separados por vírgula
//            (padrão: https://netshare.foryoulittle.workers.dev)

const TTL = 86400; // 24 h

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Qualquer outra rota: entrega o site (arquivos estáticos), se houver binding ASSETS.
    if (url.pathname !== '/turn-credentials') {
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return new Response('Not found', { status: 404 });
    }

    const origin = request.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || 'https://netshare.foryoulittle.workers.dev')
      .split(',').map(s => s.trim()).filter(Boolean);
    const originOk = !origin || origin === url.origin || allowed.includes(origin);

    const cors = {
      'Access-Control-Allow-Origin': originOk && origin ? origin : allowed[0] || '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, apikey',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin',
    };
    const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
      status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors },
    });

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'GET') return json({ error: 'method' }, 405);
    if (!originOk) return json({ error: 'origin' }, 403);
    let list = [];
    try {
      if (env.METERED_CREDENTIALS_URL) {
        const r = await fetch(env.METERED_CREDENTIALS_URL, { cf: { cacheTtl: 0 } });
        if (!r.ok) return json({ error: 'metered', status: r.status }, 502);
        const d = await r.json();
        list = Array.isArray(d) ? d : Array.isArray(d.iceServers) ? d.iceServers : d.iceServers ? [d.iceServers] : [];
      } else if (env.METERED_USERNAME && env.METERED_PASSWORD) {
        const cred = { username: env.METERED_USERNAME, credential: env.METERED_PASSWORD };
        list = [
          { urls: 'stun:stun.relay.metered.ca:80' },
          { urls: 'turn:global.relay.metered.ca:80', ...cred },
          { urls: 'turn:global.relay.metered.ca:80?transport=tcp', ...cred },
          { urls: 'turn:global.relay.metered.ca:443', ...cred },
          { urls: 'turns:global.relay.metered.ca:443?transport=tcp', ...cred },
        ];
      } else if (env.TURN_KEY_ID && env.TURN_KEY_API_TOKEN) {
        const base = `https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials`;
        const init = {
          method: 'POST',
          headers: { Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ttl: TTL }),
        };
        let r = await fetch(base + '/generate-ice-servers', init);
        if (!r.ok) r = await fetch(base + '/generate', init);   // formato antigo da API
        if (!r.ok) return json({ error: 'cloudflare', status: r.status }, 502);
        const d = await r.json();
        list = Array.isArray(d.iceServers) ? d.iceServers : d.iceServers ? [d.iceServers] : [];
      } else {
        return json({ error: 'worker sem METERED_USERNAME + METERED_PASSWORD (ou METERED_CREDENTIALS_URL, ou TURN_KEY_ID + TURN_KEY_API_TOKEN)' }, 500);
      }
    } catch (e) {
      return json({ error: 'falha ao falar com o provedor de TURN' }, 502);
    }

    // a porta 53 é bloqueada por Chrome/Firefox e só atrasa a conexão: tira
    list = list
      .map(s => ({ ...s, urls: (Array.isArray(s.urls) ? s.urls : [s.urls]).filter(u => !/:53(\?|$)/.test(u)) }))
      .filter(s => s.urls.length);
    if (!list.length) return json({ error: 'sem iceServers' }, 502);

    return json({ iceServers: list, ttl: TTL });
  },
};
