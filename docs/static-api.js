// Static-hosting mode (GitHub Pages): answers app.js's /api/* calls in the browser from objects.json.
// Loaded only by the build of scripts/build_static.py. Mirrors backend/app.py; the score formula
// mirrors backend/priority.py (thresholds and labels come from meta.json, written from Python).
// shortcut: roles are checked in the browser only, so all data is public here; the FastAPI
// backend is the real access control. Use it for any deployment with real data.
(() => {
  const TOKEN = 'static-expert';
  const load = (f) => fetch(`data/${f}`).then((r) => r.json());
  const ready = Promise.all([load('objects.json'), load('meta.json')]);
  const fail = (status, msg) => { throw Object.assign(new Error(msg), { status }); };

  function ageYears(iso, t = new Date()) {
    const [y, m, d] = iso.split('-').map(Number);
    return t.getFullYear() - y - ((t.getMonth() + 1 < m || (t.getMonth() + 1 === m && t.getDate() < d)) ? 1 : 0);
  }
  const score = (o) => o.technical_condition * 3 + ageYears(o.passport_date); // = priority.priority_score

  window.staticApi = async (path, opts = {}) => {
    const [objects, meta] = await ready;
    const level = (s) => (s >= meta.thresholds.high ? 'high' : s >= meta.thresholds.medium ? 'medium' : 'low');
    const expert = localStorage.getItem('ga_token') === TOKEN;
    const present = (o) => {
      const r = { ...o };
      if (expert) Object.assign(r, { passport_age_years: ageYears(o.passport_date), priority: score(o), priority_level: level(score(o)) });
      else delete r.pdf_url;
      return r;
    };
    const url = new URL(path, location.href), p = url.searchParams, route = url.pathname.replace(/^.*\/api\//, '');
    const byId = (id) => objects.find((o) => o.id === +id) || fail(404, 'Объект не найден');
    const needExpert = () => expert || fail(403, 'Доступно только эксперту');

    function filtered() {
      const q = (p.get('q') || '').toLowerCase(), all = (k) => p.getAll(k);
      const inList = (k, v) => !all(k).length || all(k).includes(String(v));
      return objects.filter((o) => (!q || o.name.toLowerCase().includes(q) || o.tags.join(',').toLowerCase().includes(q))
        && (!p.get('region') || o.region === p.get('region'))
        && inList('resource_type', o.resource_type) && inList('object_kind', o.object_kind)
        && inList('condition', o.technical_condition) && inList('priority_level', level(score(o)))
        && (!p.get('water_type') || o.water_type === p.get('water_type'))
        && (!p.get('fauna') || o.fauna === (p.get('fauna') === 'true'))
        && (!p.get('hazard') || (o.hazard_item != null) === (p.get('hazard') === 'true'))
        && (!p.get('date_from') || o.passport_date >= p.get('date_from'))
        && (!p.get('date_to') || o.passport_date <= p.get('date_to')));
    }

    if (route === 'login') {
      const { login, password } = JSON.parse(opts.body || '{}');
      const hex = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(password)))]
        .map((b) => b.toString(16).padStart(2, '0')).join('');
      if (login !== 'expert' || hex !== meta.expert_sha256) fail(401, 'Неверный логин или пароль');
      return { token: TOKEN, role: 'expert', login };
    }
    if (route === 'logout') return { ok: true };
    if (route === 'me') return expert ? { login: 'expert', role: 'expert' } : { login: null, role: 'guest' };
    if (route === 'meta') return meta;
    if (route === 'objects') {
      const sort = p.get('sort') || 'name', desc = p.get('order') === 'desc';
      if (!expert && (sort === 'priority' || p.getAll('priority_level').length)) fail(403, 'Приоритеты доступны только эксперту');
      const key = sort === 'priority' ? score : (o) => o[sort];
      const rows = filtered().sort((a, b) => {
        const x = key(a), y = key(b);
        return (x < y ? -1 : x > y ? 1 : 0) * (desc ? -1 : 1) || a.id - b.id;
      });
      const page = Math.max(+p.get('page') || 1, 1), size = Math.min(Math.max(+p.get('page_size') || 50, 1), 5000);
      return { items: rows.slice((page - 1) * size, page * size).map(present), total: rows.length, page, page_size: size,
        pages: Math.ceil(rows.length / size) };
    }
    if (route === 'priority/summary') {
      needExpert();
      const levels = { high: 0, medium: 0, low: 0 }, regions = {};
      for (const o of filtered()) {
        const l = level(score(o)); levels[l]++;
        if (l === 'high') regions[o.region] = (regions[o.region] || 0) + 1;
      }
      const rows = filtered();
      return { total: levels.high + levels.medium + levels.low, levels, hazard: rows.filter((o) => o.hazard_item != null).length,
        formula: meta.formula, thresholds: meta.thresholds,
        high_by_region: Object.entries(regions).sort((a, b) => b[1] - a[1]) };
    }
    let m = route.match(/^objects\/(\d+)$/);
    if (m) return present(byId(m[1]));
    m = route.match(/^objects\/(\d+)\/passport$/);
    if (m) {
      needExpert();
      const o = present(byId(m[1]));
      return { object: o, pdf_url: o.pdf_url, number: `ГА-${String(o.id).padStart(5, '0')}`, placeholder: !o.pdf_url };
    }
    fail(404, 'Not found');
  };
})();
