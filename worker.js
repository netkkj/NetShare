// NetShare — Worker que entrega credenciais de TURN para o site (rota /turn-credentials).
// Os dados ficam só aqui (como Secrets), nunca no index.html. Pode usar VÁRIOS provedores ao mesmo tempo:
// o navegador recebe todos e usa o que funcionar. Se a cota de um acabar, o outro continua.
//
//  1) ExpressTURN (grátis)      -> Secrets: EXPRESSTURN_USERNAME, EXPRESSTURN_PASSWORD
//                                  (opcional: EXPRESSTURN_HOST, padrão free.expressturn.com)
//  2) Metered Open Relay (grátis)-> Secrets: METERED_USERNAME, METERED_PASSWORD
//                                  (ou METERED_CREDENTIALS_URL com a apiKey)
//  3) Cloudflare Realtime TURN   -> TURN_KEY_ID e TURN_KEY_API_TOKEN (Secret)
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

    const asArray = d => Array.isArray(d) ? d : Array.isArray(d && d.iceServers) ? d.iceServers : d && d.iceServers ? [d.iceServers] : [];
    let list = [];
    let configured = 0;

    // 1) ExpressTURN (senha fixa do painel)
    if (env.EXPRESSTURN_USERNAME && env.EXPRESSTURN_PASSWORD) {
      configured++;
      const host = env.EXPRESSTURN_HOST || 'free.expressturn.com';
      const cred = { username: env.EXPRESSTURN_USERNAME, credential: env.EXPRESSTURN_PASSWORD };
      list.push(
        { urls: `turn:${host}:3478`, ...cred },
        { urls: `turn:${host}:3478?transport=tcp`, ...cred },
      );
    }

    // 2) Metered Open Relay
    if (env.METERED_CREDENTIALS_URL) {
      configured++;
      try {
        const r = await fetch(env.METERED_CREDENTIALS_URL, { cf: { cacheTtl: 0 } });
        if (r.ok) list = list.concat(asArray(await r.json()));
      } catch (e) { /* segue com os outros provedores */ }
    } else if (env.METERED_USERNAME && env.METERED_PASSWORD) {
      configured++;
      const cred = { username: env.METERED_USERNAME, credential: env.METERED_PASSWORD };
      list.push(
        { urls: 'stun:stun.relay.metered.ca:80' },
        { urls: 'turn:global.relay.metered.ca:80', ...cred },
        { urls: 'turn:global.relay.metered.ca:80?transport=tcp', ...cred },
        { urls: 'turn:global.relay.metered.ca:443', ...cred },
        { urls: 'turns:global.relay.metered.ca:443?transport=tcp', ...cred },
      );
    }

    // 3) Cloudflare Realtime TURN
    if (env.TURN_KEY_ID && env.TURN_KEY_API_TOKEN) {
      configured++;
      try {
        const base = `https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials`;
        const init = {
          method: 'POST',
          headers: { Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ttl: TTL }),
        };
        let r = await fetch(base + '/generate-ice-servers', init);
        if (!r.ok) r = await fetch(base + '/generate', init);   // formato antigo da API
        if (r.ok) list = list.concat(asArray(await r.json()));
      } catch (e) { /* segue com os outros provedores */ }
    }

    if (!configured) {
      return json({ error: 'worker sem provedor de TURN configurado (EXPRESSTURN_*, METERED_* ou TURN_KEY_*)' }, 500);
    }

    // a porta 53 é bloqueada por Chrome/Firefox e só atrasa a conexão: tira
    list = list
      .map(s => ({ ...s, urls: (Array.isArray(s.urls) ? s.urls : [s.urls]).filter(u => !/:53(\?|$)/.test(u)) }))
      .filter(s => s.urls.length);
    if (!list.length) return json({ error: 'nenhum provedor de TURN respondeu' }, 502);

    return json({ iceServers: list, ttl: TTL });
  },
};
