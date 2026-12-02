// GidroAtlas MVP frontend: map, filters, search, object card, priority dashboard, guest/expert roles, RU/KK/EN.
const COLORS = { 1: '#2e9e44', 2: '#8bc34a', 3: '#f2c94c', 4: '#f2994a', 5: '#d32f2f' };
const KZ_BOUNDS = [[46.5, 40.5], [87.5, 55.5]];
const LANGS = ['ru', 'kk', 'en'];
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmtDate = (iso) => iso ? iso.split('-').reverse().join('.') : '—';
const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const store = { // storage can throw in private windows; the app works without it
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* ignore */ } },
};

// ---- language ---------------------------------------------------------------------------------
let lang = [store.get('ga_lang'), (navigator.language || '').slice(0, 2)].find((l) => LANGS.includes(l)) || 'ru';
const t = (key, vars = {}) => String(I18N[lang][key] ?? I18N.ru[key] ?? key).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
const label = (group, v) => (v == null ? '—' : t(`${group}.${v}`));
const regionName = (r) => (lang === 'ru' ? r : REGION_NAMES[r]?.[lang === 'kk' ? 0 : 1] ?? r);
const nameOf = (o) => (lang !== 'ru' && o[`name_${lang}`]) || o.name;
const RU_TAGS = Object.fromEntries(Object.entries(I18N.ru).filter(([k]) => k.includes('.')).map(([k, v]) => [v, k]));
const tagText = (tag) => (RU_TAGS[tag] ? t(RU_TAGS[tag]) : tag);

function applyStatic() {
  document.documentElement.lang = lang;
  document.title = `GidroAtlas — ${t('subtitle')}`;
  document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  document.querySelectorAll('[data-i18n-attr]').forEach((el) => el.dataset.i18nAttr.split(';').forEach((pair) => {
    const [attr, key] = pair.split(':'); el.setAttribute(attr, t(key));
  }));
  $('#lang').value = lang;
}

// ---- state & API --------------------------------------------------------------------------------
const state = { token: store.get('ga_token'), role: 'guest', login: null, regions: [],
  sort: 'name', order: 'asc', page: 1, pageSize: 25, selected: null };
const isExpert = () => state.role === 'expert';

async function api(path, opts = {}) {
  try {
    if (window.staticApi) return await window.staticApi(path, opts); // GitHub Pages build, see static-api.js
    const headers = { 'Content-Type': 'application/json', ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}) };
    const r = await fetch(path, { ...opts, headers });
    if (!r.ok) throw Object.assign(new Error(), { status: r.status });
    return await r.json();
  } catch (e) {
    throw Object.assign(new Error(t({ 401: 'err401', 403: 'err403', 404: 'err404' }[e.status] || 'errNet')), { status: e.status });
  }
}

// ---- filters -> query string ----------------------------------------------------------------
function filterParams() {
  const p = new URLSearchParams();
  const set = (k, v) => v && p.set(k, v);
  set('region', $('#f-region').value);
  set('water_type', $('#f-water').value);
  set('fauna', $('#f-fauna').value);
  set('date_from', $('#f-from').value);
  set('date_to', $('#f-to').value);
  if ($('#f-hazard').checked) p.set('hazard', 'true');
  for (const name of ['resource_type', 'condition', ...(isExpert() ? ['priority_level'] : [])])
    document.querySelectorAll(`input[name=${name}]:checked`).forEach((i) => p.append(name, i.value));
  return p;
}

function fillRegions() {
  const sel = $('#f-region'), current = sel.value;
  const sorted = [...state.regions].sort((a, b) => regionName(a).localeCompare(regionName(b), lang));
  sel.innerHTML = `<option value="">${esc(t('all_regions'))}</option>`
    + sorted.map((r) => `<option value="${esc(r)}">${esc(regionName(r))}</option>`).join('');
  sel.value = current;
}

// ---- auth --------------------------------------------------------------------------------------
function renderUser() {
  $('#user-label').textContent = isExpert() ? t('expert_label', { login: state.login }) : t('guest');
  $('#auth-btn').textContent = state.token ? t('logout') : t('login');
}
async function refreshUser() {
  const me = await api('api/me');
  if (state.token && me.role === 'guest') { state.token = null; store.set('ga_token', null); } // expired token
  Object.assign(state, { role: me.role, login: me.login });
  renderUser();
  document.querySelectorAll('.expert-only').forEach((el) => { el.hidden = !isExpert(); });
  if (!isExpert()) {
    document.querySelectorAll('input[name=priority_level]').forEach((i) => { i.checked = false; });
    if (state.sort === 'priority') state.sort = 'name';
    showView('map');
  }
}

$('#auth-btn').onclick = async () => {
  if (state.token) {
    await api('api/logout', { method: 'POST' }).catch(() => {});
    state.token = null; store.set('ga_token', null);
    await refreshUser(); await reload();
    if (state.selected) openObject(state.selected.id);
  } else { $('#login-err').hidden = true; $('#login-dlg').showModal(); }
};
$('#login-cancel').onclick = () => $('#login-dlg').close();
$('#login-form').onsubmit = async (e) => {
  e.preventDefault();
  const f = new FormData(e.target), submit = e.target.querySelector('[type=submit]');
  submit.disabled = true;
  try {
    const r = await api('api/login', { method: 'POST', body: JSON.stringify({ login: f.get('login'), password: f.get('password') }) });
    state.token = r.token; store.set('ga_token', r.token);
    $('#login-dlg').close(); e.target.reset();
    await refreshUser(); await reload();
    if (state.selected) openObject(state.selected.id);
  } catch (err) { $('#login-err').textContent = err.message; $('#login-err').hidden = false; }
  finally { submit.disabled = false; }
};

// ---- theme --------------------------------------------------------------------------------------
const isDark = () => document.documentElement.dataset.theme === 'dark'; // set in index.html before first paint
const mapTheme = () => (isDark()
  // dark: OSM tiles inverted, hue turned back so water stays blue
  ? { raster: { 'raster-brightness-min': 1, 'raster-brightness-max': 0, 'raster-hue-rotate': 180, 'raster-saturation': -0.4 },
    hazard: '#ff8a80', hts: '#e3e9ee', selected: '#4fb3e0' }
  : { raster: { 'raster-brightness-min': 0, 'raster-brightness-max': 1, 'raster-hue-rotate': 0, 'raster-saturation': -0.6 },
    hazard: '#8b1a1a', hts: '#17212b', selected: '#0b6e99' });
function renderTheme() {
  const btn = $('#theme-btn'), m = mapTheme();
  btn.setAttribute('aria-pressed', isDark());
  btn.querySelector('use').setAttribute('href', isDark() ? '#i-sun' : '#i-moon');
  if (!map.getLayer('hazard')) return; // layers not added yet: they read mapTheme() when added
  for (const [k, v] of Object.entries(m.raster)) map.setPaintProperty('osm', k, v);
  for (const id of ['hazard', 'hts', 'selected']) map.setPaintProperty(id, 'circle-stroke-color', m[id]);
}

// ---- map ----------------------------------------------------------------------------------------
const map = new maplibregl.Map({
  container: 'map',
  style: {
    version: 8,
    sources: { osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256,
      attribution: '© OpenStreetMap contributors · HydroLAKES' } },
    layers: [{ id: 'osm', type: 'raster', source: 'osm', paint: { ...mapTheme().raster, 'raster-opacity': 0.85 } }],
  },
  bounds: KZ_BOUNDS,
  fitBoundsOptions: { padding: 20 },
  // flat map only: no rotation or 3D tilt by mouse, touch or keyboard
  dragRotate: false, pitchWithRotate: false, touchPitch: false, maxPitch: 0,
});
map.touchZoomRotate.disableRotation();
map.keyboard.disableRotation();
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
map.addControl({ // back to the whole country
  onAdd() {
    const div = document.createElement('div');
    div.className = 'maplibregl-ctrl maplibregl-ctrl-group';
    div.innerHTML = `<button type="button" class="home-btn" data-i18n-attr="title:home;aria-label:home">${icon('home')}</button>`;
    div.firstChild.onclick = () => map.fitBounds(KZ_BOUNDS, { padding: 20 });
    return div;
  },
  onRemove() {},
}, 'top-right');
map.addControl(new maplibregl.ScaleControl(), 'bottom-right');
const condColor = ['match', ['get', 'technical_condition'], 1, COLORS[1], 2, COLORS[2], 3, COLORS[3], 4, COLORS[4], COLORS[5]];
const hover = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 8 });

map.once('style.load', async () => { // not 'load': that waits for every basemap tile
  map.addSource('outlines', { type: 'geojson', data: 'data/water_bodies.geojson' });
  map.addLayer({ id: 'outline-fill', type: 'fill', source: 'outlines', paint: { 'fill-color': '#4a90c2', 'fill-opacity': 0.18 } });
  map.addLayer({ id: 'outline-line', type: 'line', source: 'outlines', paint: { 'line-color': '#2f6f9f', 'line-width': 1 } });
  map.addSource('objects', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'hazard', type: 'circle', source: 'objects', filter: ['==', ['get', 'hazard'], true],
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 9, 9, 15], 'circle-color': 'rgba(0,0,0,0)',
      'circle-stroke-color': mapTheme().hazard, 'circle-stroke-width': 2 } });
  map.addLayer({ id: 'water', type: 'circle', source: 'objects', filter: ['==', ['get', 'object_kind'], 'water_body'],
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 4, 9, 8], 'circle-color': condColor,
      'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1.5 } });
  map.addLayer({ id: 'hts', type: 'circle', source: 'objects', filter: ['==', ['get', 'object_kind'], 'structure'],
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 6, 9, 11], 'circle-color': condColor,
      'circle-stroke-color': mapTheme().hts, 'circle-stroke-width': 2.5 } });
  map.addLayer({ id: 'selected', type: 'circle', source: 'objects', filter: ['==', ['get', 'id'], state.selected?.id ?? -1],
    paint: { 'circle-radius': 16, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': mapTheme().selected, 'circle-stroke-width': 3 } });

  for (const layer of ['water', 'hts']) {
    map.on('mousemove', layer, (e) => {
      map.getCanvas().style.cursor = 'pointer';
      const p = e.features[0].properties;
      hover.setLngLat(e.lngLat).setHTML(`<b>${esc(nameOf(p))}</b><br><span class="muted">${esc(regionName(p.region))}</span>`).addTo(map);
    });
    map.on('mouseleave', layer, () => { map.getCanvas().style.cursor = ''; hover.remove(); });
    map.on('click', layer, (e) => openObject(e.features[0].properties.id));
  }
  map.on('click', 'outline-fill', (e) => {
    if (map.queryRenderedFeatures(e.point, { layers: ['water', 'hts'] }).length) return;
    const p = e.features[0].properties;
    new maplibregl.Popup().setLngLat(e.lngLat).setHTML(`<b>${esc(nameOf(p))}</b><br>${esc(t('area', { v: p.area_km2 }))}<br>`
      + `${esc(t('volume', { v: p.volume_mcm }))}<br>${esc(t('depth', { v: p.depth_avg_m }))}<br><span class="muted small">${esc(p.source)}</span>`).addTo(map);
  });
  const toggle = (id, layers) => { $(id).onchange = (e) => layers.forEach((l) => map.setLayoutProperty(l, 'visibility', e.target.checked ? 'visible' : 'none')); };
  toggle('#l-water', ['water']); toggle('#l-hts', ['hts']); toggle('#l-outline', ['outline-fill', 'outline-line']);
  await loadMap();
});

async function loadMap() {
  const p = filterParams(); p.set('page_size', '5000');
  try {
    const data = await api(`api/objects?${p}`);
    $('#f-count').textContent = t('found', { n: data.total });
    $('#f-count').classList.remove('err');
    map.getSource('objects')?.setData({ type: 'FeatureCollection', features: data.items.map((o) => ({
      type: 'Feature', geometry: { type: 'Point', coordinates: [o.longitude, o.latitude] },
      properties: { id: o.id, name: o.name, name_kk: o.name_kk, name_en: o.name_en, region: o.region,
        object_kind: o.object_kind, technical_condition: o.technical_condition, hazard: o.hazard_item != null },
    })) });
  } catch (e) { $('#f-count').textContent = e.message; $('#f-count').classList.add('err'); }
}

// ---- object card ------------------------------------------------------------------------------
async function openObject(id, { fly = false } = {}) {
  let o;
  try { o = await api(`api/objects/${id}`); } catch (e) { $('#f-count').textContent = e.message; return; }
  state.selected = o;
  if (map.getLayer('selected')) map.setFilter('selected', ['==', ['get', 'id'], o.id]);
  if (fly) map.flyTo({ center: [o.longitude, o.latitude], zoom: Math.max(map.getZoom(), 8) });
  renderCard(o);
}

function renderCard(o) {
  const prio = isExpert() ? `<div class="prio"><b>${esc(t('prio_title'))}:</b>
      <span class="badge ${o.priority_level}">${esc(label('level', o.priority_level))}</span>
      <div class="small muted">${esc(t('prio_calc', { s: o.priority, c: o.technical_condition, a: o.passport_age_years }))}</div></div>` : '';
  const kind = label('object_kind', o.object_kind) + (o.structure_type ? ` · ${label('structure_type', o.structure_type)}` : '');
  const card = $('#card');
  card.innerHTML = `<div class="card-head"><div><h3>${esc(nameOf(o))}</h3><div class="muted">${esc(kind)}</div></div>
      <button class="icon-btn close" aria-label="${esc(t('close'))}" title="${esc(t('close'))}">${icon('close')}</button></div>
    ${o.hazard_item != null ? `<div class="hazard-box">${esc(t('hazard_card', { n: o.hazard_item }))}
      <a href="https://adilet.zan.kz/${lang === 'kk' ? 'kaz' : 'rus'}/docs/G25MA000228" target="_blank" rel="noopener">${esc(t('hazard_link'))}</a></div>` : ''}
    <dl>
      <dt>${esc(t('f_region'))}</dt><dd>${esc(regionName(o.region))}</dd>
      <dt>${esc(t('f_resource'))}</dt><dd>${esc(label('resource_type', o.resource_type))}</dd>
      <dt>${esc(t('f_water'))}</dt><dd>${esc(label('water_type', o.water_type))}</dd>
      <dt>${esc(t('f_fauna'))}</dt><dd>${esc(t(o.fauna ? 'yes' : 'no'))}</dd>
      <dt>${esc(t('f_date'))}</dt><dd>${fmtDate(o.passport_date)}</dd>
      <dt>${esc(t('f_condition'))}</dt><dd><span class="cond c${o.technical_condition}">${o.technical_condition}</span> ${esc(t('of5'))}</dd>
      <dt>${esc(t('f_coords'))}</dt><dd>${o.latitude.toFixed(5)}, ${o.longitude.toFixed(5)}</dd>
    </dl>
    ${prio}
    <div class="tags">${o.tags.filter((tag) => tag !== nameOf(o)).map((tag) => `<span>${esc(tagText(tag))}</span>`).join('')}</div>
    <div class="actions">
      <button class="btn" id="open-passport" ${isExpert() ? '' : `disabled title="${esc(t('passport_locked'))}"`}>${esc(t('open_passport'))}</button>
      <button class="btn ghost" id="show-on-map">${esc(t('show_on_map'))}</button>
    </div>
    ${isExpert() ? '' : `<p class="small muted note">${esc(t('guest_note'))}</p>`}
    <p class="small muted note">${esc(t('source', { s: o.source }))}${o.demo_attributes ? `. ${esc(t('demo_note'))}` : ''}</p>`;
  card.hidden = false;
  card.querySelector('.close').onclick = closeCard;
  card.querySelector('#show-on-map').onclick = () => {
    if (matchMedia('(max-width: 900px)').matches) card.hidden = true; // the card covers the map on phones
    showView('map'); map.resize(); map.flyTo({ center: [o.longitude, o.latitude], zoom: 9 });
  };
  card.querySelector('#open-passport').onclick = () => openPassport(o.id);
  setTimeout(() => map.resize(), 0);
}
function closeCard() {
  $('#card').hidden = true; state.selected = null;
  if (map.getLayer('selected')) map.setFilter('selected', ['==', ['get', 'id'], -1]);
  setTimeout(() => map.resize(), 0);
}

async function openPassport(id) {
  const ps = await api(`api/objects/${id}/passport`);
  if (ps.pdf_url) { window.open(ps.pdf_url, '_blank', 'noopener'); return; }
  const o = ps.object;
  const rows = [['p_name', nameOf(o)], ['p_kind', label('object_kind', o.object_kind)],
    ['p_structure', o.structure_type ? label('structure_type', o.structure_type) : '—'], ['p_region', regionName(o.region)],
    ['p_resource', label('resource_type', o.resource_type)], ['p_water', label('water_type', o.water_type)],
    ['p_fauna', t(o.fauna ? 'yes' : 'no')], ['p_date', fmtDate(o.passport_date)],
    ['p_condition', `${o.technical_condition} ${t('of5')}`], ['p_coords', `${o.latitude}, ${o.longitude}`],
    ['p_priority', `${label('level', o.priority_level)} (${t('score', { s: o.priority })})`], ['p_source', o.source]];
  $('#passport-body').innerHTML = `<h3>${esc(t('passport_title', { n: ps.number }))}</h3>
    <div class="stamp">${esc(t('passport_stub'))}</div>
    <table>${rows.map(([k, v]) => `<tr><td>${esc(t(k))}</td><td>${esc(v)}</td></tr>`).join('')}</table>
    <div class="actions" style="margin-top:14px"><button class="btn ghost" id="ps-print">${esc(t('print'))}</button>
      <button class="btn" id="ps-close">${esc(t('close'))}</button></div>`;
  $('#ps-print').onclick = () => window.print();
  $('#ps-close').onclick = () => $('#passport-dlg').close();
  $('#passport-dlg').showModal();
}

// ---- search -------------------------------------------------------------------------------------
let searchTimer, results = [], active = -1;
const searchBox = $('#search'), resultList = $('#search-results');
function showResults(show) { resultList.hidden = !show; searchBox.setAttribute('aria-expanded', String(show)); }
function highlight(i) {
  active = i;
  resultList.querySelectorAll('li[data-i]').forEach((li) => {
    const on = +li.dataset.i === i; li.classList.toggle('sel', on); li.setAttribute('aria-selected', String(on));
    if (on) li.scrollIntoView({ block: 'nearest' });
  });
}
searchBox.oninput = (e) => { clearTimeout(searchTimer); searchTimer = setTimeout(() => search(e.target.value.trim()), 250); };
searchBox.onkeydown = (e) => {
  if (e.key === 'ArrowDown' && results.length) { e.preventDefault(); highlight((active + 1) % results.length); }
  if (e.key === 'ArrowUp' && results.length) { e.preventDefault(); highlight((active - 1 + results.length) % results.length); }
  if (e.key === 'Enter' && results.length) pick(results[Math.max(active, 0)]);
  if (e.key === 'Escape') showResults(false);
};
async function search(q) {
  if (q.length < 2) { showResults(false); results = []; return; }
  try { results = (await api(`api/objects?${new URLSearchParams({ q, page_size: 10 })}`)).items; } catch { results = []; }
  active = -1;
  resultList.innerHTML = results.length
    ? results.map((o, i) => `<li data-i="${i}" role="option" aria-selected="false">${esc(nameOf(o))}<small>${esc(regionName(o.region))} · ${esc(label('resource_type', o.resource_type))}</small></li>`).join('')
    : `<li class="muted" role="option" aria-disabled="true">${esc(t('nothing_found'))}</li>`;
  showResults(true);
  resultList.querySelectorAll('li[data-i]').forEach((li) => { li.onclick = () => pick(results[li.dataset.i]); });
}
function pick(o) {
  showResults(false); searchBox.value = nameOf(o);
  showView('map'); openObject(o.id, { fly: true });
}
document.addEventListener('click', (e) => { if (!e.target.closest('.search')) showResults(false); });

// ---- priority dashboard --------------------------------------------------------------------------
async function loadTable() {
  if (!isExpert()) return;
  const p = filterParams();
  p.set('sort', state.sort); p.set('order', state.order); p.set('page', state.page); p.set('page_size', state.pageSize);
  let data, sum;
  try { [data, sum] = await Promise.all([api(`api/objects?${p}`), api(`api/priority/summary?${filterParams()}`)]); }
  catch (e) { $('#ptable tbody').innerHTML = `<tr><td colspan="8" class="err">${esc(e.message)}</td></tr>`; return; }
  $('#ptable tbody').innerHTML = data.items.map((o) => `<tr data-id="${o.id}" tabindex="0">
      <td>${esc(nameOf(o))}</td><td>${esc(regionName(o.region))}</td><td>${esc(label('resource_type', o.resource_type))}</td>
      <td>${esc(label('water_type', o.water_type))}</td><td>${esc(t(o.fauna ? 'yes' : 'no'))}</td><td>${fmtDate(o.passport_date)}</td>
      <td><span class="cond c${o.technical_condition}">${o.technical_condition}</span></td>
      <td><span class="badge ${o.priority_level}">${esc(label('level', o.priority_level))}</span> ${o.priority}</td></tr>`).join('')
    || `<tr><td colspan="8" class="muted">${esc(t('no_rows'))}</td></tr>`;
  $('#ptable tbody').querySelectorAll('tr[data-id]').forEach((tr) => {
    tr.onclick = () => openObject(+tr.dataset.id);
    tr.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openObject(+tr.dataset.id); } };
  });
  document.querySelectorAll('#ptable th').forEach((th) => {
    if (th.dataset.sort === state.sort) th.setAttribute('aria-sort', state.order === 'asc' ? 'ascending' : 'descending');
    else th.removeAttribute('aria-sort');
  });
  $('#p-info').textContent = t('page_info', { p: data.page, n: Math.max(data.pages, 1), t: data.total });
  $('#p-prev').disabled = data.page <= 1; $('#p-next').disabled = data.page >= data.pages;
  $('#k-total').textContent = sum.total;
  for (const l of ['high', 'medium', 'low']) $(`#k-${l}`).textContent = sum.levels[l];
  const top = sum.high_by_region.slice(0, 5), max = top[0]?.[1] || 1;
  $('#k-regions').innerHTML = top.map(([r, n]) => `<div><span title="${esc(regionName(r))}">${esc(regionName(r))}</span>`
    + `<i style="width:${(n / max) * 100}%"></i><b>${n}</b></div>`).join('') || `<span class="muted">${esc(t('none'))}</span>`;
  $('#hazard-count').textContent = t('kpi_hazard', { n: sum.hazard });
  $('#formula').textContent = t('formula', { h: sum.thresholds.high, m: sum.thresholds.medium, h1: sum.thresholds.high - 1 });
}
document.querySelectorAll('#ptable th button').forEach((b) => {
  b.onclick = () => {
    const f = b.parentElement.dataset.sort;
    // first click: names A→Я, dates newest first, condition and priority worst/highest first
    state.order = state.sort === f ? (state.order === 'asc' ? 'desc' : 'asc') : (['passport_date', 'technical_condition', 'priority'].includes(f) ? 'desc' : 'asc');
    state.sort = f; state.page = 1; loadTable();
  };
});
$('#p-prev').onclick = () => { state.page--; loadTable(); };
$('#p-next').onclick = () => { state.page++; loadTable(); };

// ---- views & wiring ---------------------------------------------------------------------------
function showView(v) {
  document.querySelectorAll('.view-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === v); b.setAttribute('aria-selected', String(b.dataset.view === v));
  });
  $('#view-map').hidden = v !== 'map'; $('#view-table').hidden = v !== 'table';
  if (v === 'map') setTimeout(() => map.resize(), 0); else loadTable();
}
document.querySelectorAll('.view-btn').forEach((b) => { b.onclick = () => showView(b.dataset.view); });
$('#filters-btn').onclick = (e) => e.currentTarget.setAttribute('aria-expanded', $('#filters').classList.toggle('open'));

async function reload() { state.page = 1; await Promise.all([loadMap(), $('#view-table').hidden ? null : loadTable()]); }
document.querySelectorAll('.filters select, .filters input').forEach((el) => { el.onchange = reload; });
$('#f-reset').onclick = () => {
  document.querySelectorAll('.filters select').forEach((s) => { s.value = ''; });
  document.querySelectorAll('.filters input').forEach((i) => { if (i.type === 'checkbox') i.checked = false; else i.value = ''; });
  reload();
};
$('#theme-btn').onclick = () => {
  document.documentElement.dataset.theme = isDark() ? 'light' : 'dark';
  store.set('ga_theme', document.documentElement.dataset.theme);
  renderTheme();
};
$('#lang').onchange = (e) => {
  lang = e.target.value; store.set('ga_lang', lang);
  applyStatic(); fillRegions(); renderUser(); showResults(false);
  if (state.selected) renderCard(state.selected);
  hover.remove();
  reload();
};

(async function init() {
  applyStatic(); renderTheme();
  $('#f-count').textContent = t('loading');
  if (matchMedia('(max-width: 900px)').matches) $('#legend').open = false;
  try {
    const meta = await api('api/meta');
    state.regions = meta.regions; fillRegions();
    await refreshUser();
  } catch (e) { $('#f-count').textContent = e.message; $('#f-count').classList.add('err'); return; }
  if (location.hash === '#priority' && isExpert()) showView('table');
  const deep = location.hash.match(/^#object=(\d+)$/); // shareable link to an object card
  if (deep) openObject(+deep[1], { fly: true });
  if (map.getSource('objects')) loadMap();
})();
