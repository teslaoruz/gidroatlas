// Check that the static GitHub Pages build (docs/static-api.js) answers like the FastAPI server.
// Run with the server up:  .venv/bin/uvicorn app:app --app-dir backend --port 8765 &  node scripts/check_static.mjs
import fs from 'node:fs';
import path from 'node:path';

const DOCS = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'docs') + '/';
const API = process.env.API || 'http://localhost:8765/';
const store = {};
globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; }, removeItem: (k) => { delete store[k]; } };
globalThis.location = { href: 'https://example.github.io/gidroatlas/' };
globalThis.window = globalThis;
const realFetch = globalThis.fetch;
globalThis.fetch = (u) => (u.startsWith('data/') ? Promise.resolve({ json: async () => JSON.parse(fs.readFileSync(DOCS + u)) }) : realFetch(u));
eval(fs.readFileSync(DOCS + 'static-api.js', 'utf8'));

const live = async (p, token, opts = {}) => {
  const r = await realFetch(API + p, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  return r.ok ? r.json() : { status: r.status };
};
const local = (p, opts) => window.staticApi(p, opts).catch((e) => ({ status: e.status }));
const norm = (x) => JSON.stringify(x, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v));
const enc = encodeURIComponent;
const login = { method: 'POST', body: JSON.stringify({ login: 'expert', password: process.env.GIDROATLAS_EXPERT_PASSWORD || 'expert2026' }) };
const token = (await live('api/login', null, login)).token;
const queries = ['api/objects?page_size=5000', `api/objects?q=${enc('капч')}`, 'api/objects?q=dam&page_size=7&page=2',
  `api/objects?region=${enc('Алматинская область')}&condition=4&condition=5`,
  'api/objects?resource_type=canal&water_type=fresh&fauna=true&date_from=2019-01-01&date_to=2022-12-31',
  'api/objects?sort=passport_date&order=desc&page_size=30', 'api/objects?sort=region&page_size=40&page=3',
  'api/objects?sort=priority&order=desc&page_size=50', 'api/objects?priority_level=high&priority_level=low&sort=technical_condition',
  'api/priority/summary?condition=3', 'api/priority/summary', 'api/objects/17', 'api/objects/17/passport', 'api/objects/99999', 'api/meta', 'api/me',
  'api/objects?hazard=true&sort=name', 'api/objects?hazard=false&page_size=20', 'api/priority/summary?hazard=true'];
let bad = 0;
for (const role of ['guest', 'expert']) {
  if (role === 'expert') localStorage.setItem('ga_token', (await local('api/login', login)).token);
  for (const q of queries) {
    let a = await live(q, role === 'expert' ? token : null), b = await local(q);
    if (q === 'api/meta') { a = { regions: a.regions }; b = { regions: b.regions }; }
    if (norm(a) !== norm(b)) { bad++; console.log('DIFF', role, q, norm(a).slice(0, 160), '|', norm(b).slice(0, 160)); }
  }
}
if ((await local('api/login', { method: 'POST', body: '{"login":"expert","password":"x"}' })).status !== 401) { bad++; console.log('bad password accepted'); }
console.log(bad ? `${bad} differences` : `all ${queries.length * 2} queries match`);
process.exit(bad ? 1 : 0);
