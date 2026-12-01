// GidroAtlas MVP frontend: map, filters, search, object card, priority dashboard, guest/expert roles.
const COLORS = { 1: '#2e9e44', 2: '#8bc34a', 3: '#f2c94c', 4: '#f2994a', 5: '#e53935' };
const LEVEL_RU = { high: 'Высокий', medium: 'Средний', low: 'Низкий' };
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmtDate = (iso) => iso ? iso.split('-').reverse().join('.') : '—';

const state = {
  token: localStorage.getItem('ga_token'), role: 'guest', login: null,
  labels: {}, sort: 'name', order: 'asc', page: 1, pageSize: 25, selected: null,
};
const isExpert = () => state.role === 'expert';

async function api(path, opts = {}) {
  if (window.staticApi) return window.staticApi(path, opts); // GitHub Pages build, see static-api.js
  const headers = { 'Content-Type': 'application/json', ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}) };
  const r = await fetch(path, { ...opts, headers });
  if (!r.ok) {
    const body = await r.json().catch(() => ({}));
    throw Object.assign(new Error(typeof body.detail === 'string' ? body.detail : `Ошибка ${r.status}`), { status: r.status });
  }
  return r.json();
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
  for (const name of ['resource_type', 'condition', ...(isExpert() ? ['priority_level'] : [])])
    document.querySelectorAll(`input[name=${name}]:checked`).forEach((i) => p.append(name, i.value));
  return p;
}

// ---- auth --------------------------------------------------------------------------------------
async function refreshUser() {
  const me = await api('api/me');
  if (state.token && me.role === 'guest') { state.token = null; localStorage.removeItem('ga_token'); } // expired token
  Object.assign(state, { role: me.role, login: me.login });
  $('#user-label').textContent = isExpert() ? `Эксперт: ${me.login}` : 'Гость';
  $('#auth-btn').textContent = state.token ? 'Выйти' : 'Войти';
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
    state.token = null; localStorage.removeItem('ga_token');
    await refreshUser(); await reload();
  } else { $('#login-err').hidden = true; $('#login-dlg').showModal(); }
};
$('#login-cancel').onclick = () => $('#login-dlg').close();
$('#login-form').onsubmit = async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    const r = await api('api/login', { method: 'POST', body: JSON.stringify({ login: f.get('login'), password: f.get('password') }) });
    state.token = r.token; localStorage.setItem('ga_token', r.token);
    $('#login-dlg').close(); e.target.reset();
    await refreshUser(); await reload();
  } catch (err) { $('#login-err').textContent = err.message; $('#login-err').hidden = false; }
};

// ---- map ----------------------------------------------------------------------------------------
const map = new maplibregl.Map({
  container: 'map',
  style: {
    version: 8,
    sources: { osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256,
      attribution: '© OpenStreetMap contributors · контуры: HydroLAKES' } },
    layers: [{ id: 'osm', type: 'raster', source: 'osm', paint: { 'raster-saturation': -0.6, 'raster-opacity': 0.85 } }],
  },
  bounds: [[46.5, 40.5], [87.5, 55.5]],
  fitBoundsOptions: { padding: 20 },
});
map.addControl(new maplibregl.NavigationControl(), 'top-right');
map.addControl(new maplibregl.ScaleControl(), 'bottom-right');
const condColor = ['match', ['get', 'technical_condition'], 1, COLORS[1], 2, COLORS[2], 3, COLORS[3], 4, COLORS[4], COLORS[5]];
const hover = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 8 });

map.once('style.load', async () => { // not 'load': that waits for every basemap tile
  map.addSource('outlines', { type: 'geojson', data: 'data/water_bodies.geojson' });
  map.addLayer({ id: 'outline-fill', type: 'fill', source: 'outlines', paint: { 'fill-color': '#4a90c2', 'fill-opacity': 0.18 } });
  map.addLayer({ id: 'outline-line', type: 'line', source: 'outlines', paint: { 'line-color': '#2f6f9f', 'line-width': 1 } });
  map.addSource('objects', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'water', type: 'circle', source: 'objects', filter: ['==', ['get', 'object_kind'], 'water_body'],
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 4, 9, 8], 'circle-color': condColor,
      'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1.5 } });
  map.addLayer({ id: 'hts', type: 'circle', source: 'objects', filter: ['==', ['get', 'object_kind'], 'structure'],
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 6, 9, 11], 'circle-color': condColor,
      'circle-stroke-color': '#17212b', 'circle-stroke-width': 2.5 } });
  map.addLayer({ id: 'selected', type: 'circle', source: 'objects', filter: ['==', ['get', 'id'], -1],
    paint: { 'circle-radius': 16, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#0b6e99', 'circle-stroke-width': 3 } });

  for (const layer of ['water', 'hts']) {
    map.on('mousemove', layer, (e) => {
      map.getCanvas().style.cursor = 'pointer';
      const p = e.features[0].properties;
      hover.setLngLat(e.lngLat).setHTML(`<b>${esc(p.name)}</b><br><span class="muted">${esc(p.region)}</span>`).addTo(map);
    });
    map.on('mouseleave', layer, () => { map.getCanvas().style.cursor = ''; hover.remove(); });
    map.on('click', layer, (e) => openObject(e.features[0].properties.id));
  }
  map.on('click', 'outline-fill', (e) => {
    if (map.queryRenderedFeatures(e.point, { layers: ['water', 'hts'] }).length) return;
    const p = e.features[0].properties;
    new maplibregl.Popup().setLngLat(e.lngLat).setHTML(`<b>${esc(p.name)}</b><br>Площадь: ${esc(p.area_km2)} км²<br>`
      + `Объём: ${esc(p.volume_mcm)} млн м³<br>Ср. глубина: ${esc(p.depth_avg_m)} м<br><span class="muted small">${esc(p.source)}</span>`).addTo(map);
  });
  const toggle = (id, layers) => { $(id).onchange = (e) => layers.forEach((l) => map.setLayoutProperty(l, 'visibility', e.target.checked ? 'visible' : 'none')); };
  toggle('#l-water', ['water']); toggle('#l-hts', ['hts']); toggle('#l-outline', ['outline-fill', 'outline-line']);
  await loadMap();
});

async function loadMap() {
  const p = filterParams(); p.set('page_size', '5000');
  const data = await api(`api/objects?${p}`);
  $('#f-count').textContent = `Найдено объектов: ${data.total}`;
  map.getSource('objects')?.setData({ type: 'FeatureCollection', features: data.items.map((o) => ({
    type: 'Feature', geometry: { type: 'Point', coordinates: [o.longitude, o.latitude] },
    properties: { id: o.id, name: o.name, region: o.region, object_kind: o.object_kind, technical_condition: o.technical_condition },
  })) });
}

// ---- object card ------------------------------------------------------------------------------
const label = (group, v) => state.labels[group]?.[v] ?? v ?? '—';

async function openObject(id, { fly = false } = {}) {
  const o = await api(`api/objects/${id}`);
  state.selected = o;
  if (map.getLayer('selected')) map.setFilter('selected', ['==', ['get', 'id'], o.id]);
  if (fly) map.flyTo({ center: [o.longitude, o.latitude], zoom: Math.max(map.getZoom(), 8) });
  const prio = isExpert() ? `<div class="prio"><b>Приоритет обследования:</b> <span class="badge ${o.priority_level}">${LEVEL_RU[o.priority_level]}</span>
      <div class="small muted">Балл ${o.priority} = состояние ${o.technical_condition} × 3 + возраст паспорта ${o.passport_age_years} лет</div></div>` : '';
  const card = $('#card');
  card.innerHTML = `<button class="close" aria-label="Закрыть">×</button>
    <h3>${esc(o.name)}</h3><div class="muted">${esc(label('object_kind', o.object_kind))}${o.structure_type ? ' · ' + esc(label('structure_type', o.structure_type)) : ''}</div>
    <dl>
      <dt>Область</dt><dd>${esc(o.region)}</dd>
      <dt>Тип ресурса</dt><dd>${esc(label('resource_type', o.resource_type))}</dd>
      <dt>Тип воды</dt><dd>${esc(label('water_type', o.water_type))}</dd>
      <dt>Наличие фауны</dt><dd>${o.fauna ? 'Да' : 'Нет'}</dd>
      <dt>Дата паспорта</dt><dd>${fmtDate(o.passport_date)}</dd>
      <dt>Техсостояние</dt><dd><span class="cond c${o.technical_condition}">${o.technical_condition}</span> из 5</dd>
      <dt>Координаты</dt><dd>${o.latitude.toFixed(5)}, ${o.longitude.toFixed(5)}</dd>
    </dl>
    ${prio}
    <div class="tags">${o.tags.map((t) => `<span>${esc(t)}</span>`).join('')}</div>
    <div class="actions">
      <button class="btn" id="open-passport" ${isExpert() ? '' : 'disabled title="Паспорт доступен эксперту — войдите"'}>Открыть паспорт</button>
      <button class="btn ghost" id="show-on-map">На карте</button>
    </div>
    ${isExpert() ? '' : '<p class="small muted">Приоритеты и паспорта доступны после входа эксперта.</p>'}
    <p class="small muted">Источник: ${esc(o.source)}${o.demo_attributes ? '. Техсостояние, дата паспорта и фауна — демо-значения.' : ''}</p>`;
  card.hidden = false;
  card.querySelector('.close').onclick = closeCard;
  card.querySelector('#show-on-map').onclick = () => { showView('map'); map.resize(); map.flyTo({ center: [o.longitude, o.latitude], zoom: 9 }); };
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
  const rows = [['Наименование', o.name], ['Вид объекта', label('object_kind', o.object_kind)],
    ['Тип сооружения', o.structure_type ? label('structure_type', o.structure_type) : '—'], ['Область', o.region],
    ['Тип водного ресурса', label('resource_type', o.resource_type)], ['Тип воды', label('water_type', o.water_type)],
    ['Наличие фауны', o.fauna ? 'Да' : 'Нет'], ['Дата паспорта', fmtDate(o.passport_date)],
    ['Техническое состояние', `${o.technical_condition} из 5`], ['Координаты', `${o.latitude}, ${o.longitude}`],
    ['Приоритет обследования', `${LEVEL_RU[o.priority_level]} (балл ${o.priority})`], ['Источник данных', o.source]];
  $('#passport-body').innerHTML = `<h3>Паспорт объекта № ${esc(ps.number)}</h3>
    <div class="stamp">Заглушка: PDF-паспорт для этого объекта не загружен. Показаны данные из реестра GidroAtlas.
      Реальные паспорта подключаются полем pdf_url.</div>
    <table>${rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>
    <div class="actions" style="margin-top:12px"><button class="btn ghost" id="ps-print">Печать / PDF</button><button class="btn" id="ps-close">Закрыть</button></div>`;
  $('#ps-print').onclick = () => window.print();
  $('#ps-close').onclick = () => $('#passport-dlg').close();
  $('#passport-dlg').showModal();
}

// ---- search -------------------------------------------------------------------------------------
let searchTimer, results = [];
$('#search').oninput = (e) => { clearTimeout(searchTimer); searchTimer = setTimeout(() => search(e.target.value.trim()), 250); };
$('#search').onkeydown = (e) => {
  if (e.key === 'Enter' && results[0]) pick(results[0]);
  if (e.key === 'Escape') $('#search-results').hidden = true;
};
async function search(q) {
  const ul = $('#search-results');
  if (q.length < 2) { ul.hidden = true; results = []; return; }
  results = (await api(`api/objects?${new URLSearchParams({ q, page_size: 10 })}`)).items;
  ul.innerHTML = results.length ? results.map((o, i) => `<li data-i="${i}">${esc(o.name)}<small>${esc(o.region)} · ${esc(label('resource_type', o.resource_type))}</small></li>`).join('')
    : '<li class="muted">Ничего не найдено</li>';
  ul.hidden = false;
  ul.querySelectorAll('li[data-i]').forEach((li) => { li.onclick = () => pick(results[li.dataset.i]); });
}
function pick(o) {
  $('#search-results').hidden = true; $('#search').value = o.name;
  showView('map'); openObject(o.id, { fly: true });
}
document.addEventListener('click', (e) => { if (!e.target.closest('.search')) $('#search-results').hidden = true; });

// ---- priority dashboard --------------------------------------------------------------------------
async function loadTable() {
  if (!isExpert()) return;
  const p = filterParams();
  p.set('sort', state.sort); p.set('order', state.order); p.set('page', state.page); p.set('page_size', state.pageSize);
  const [data, sum] = await Promise.all([api(`api/objects?${p}`), api(`api/priority/summary?${filterParams()}`)]);
  $('#ptable tbody').innerHTML = data.items.map((o) => `<tr data-id="${o.id}">
      <td>${esc(o.name)}</td><td>${esc(o.region)}</td><td>${esc(label('resource_type', o.resource_type))}</td>
      <td>${esc(label('water_type', o.water_type))}</td><td>${o.fauna ? 'Да' : 'Нет'}</td><td>${fmtDate(o.passport_date)}</td>
      <td><span class="cond c${o.technical_condition}">${o.technical_condition}</span></td>
      <td><span class="badge ${o.priority_level}">${LEVEL_RU[o.priority_level]}</span> ${o.priority}</td></tr>`).join('')
    || '<tr><td colspan="8" class="muted">Нет объектов под выбранные фильтры</td></tr>';
  $('#ptable tbody').querySelectorAll('tr[data-id]').forEach((tr) => { tr.onclick = () => openObject(+tr.dataset.id); });
  document.querySelectorAll('#ptable th').forEach((th) => {
    th.classList.remove('asc', 'desc');
    if (th.dataset.sort === state.sort) th.classList.add(state.order);
  });
  $('#p-info').textContent = `Стр. ${data.page} из ${Math.max(data.pages, 1)} · ${data.total} объектов`;
  $('#p-prev').disabled = data.page <= 1; $('#p-next').disabled = data.page >= data.pages;
  $('#k-total').textContent = sum.total;
  for (const l of ['high', 'medium', 'low']) $(`#k-${l}`).textContent = sum.levels[l];
  const top = sum.high_by_region.slice(0, 5), max = top[0]?.[1] || 1;
  $('#k-regions').innerHTML = top.map(([r, n]) => `<div><span>${esc(r)}</span><i style="width:${(n / max) * 100}%"></i><b>${n}</b></div>`).join('') || '<span class="muted">нет</span>';
  $('#formula').textContent = `Формула: ${sum.formula}. Высокий ≥ ${sum.thresholds.high}, средний ${sum.thresholds.medium}–${sum.thresholds.high - 1}, низкий < ${sum.thresholds.medium}.`;
}
document.querySelectorAll('#ptable th').forEach((th) => {
  th.onclick = () => {
    const f = th.dataset.sort;
    // first click: names A→Я, dates newest first, condition and priority worst/highest first
    state.order = state.sort === f ? (state.order === 'asc' ? 'desc' : 'asc') : (['passport_date', 'technical_condition', 'priority'].includes(f) ? 'desc' : 'asc');
    state.sort = f; state.page = 1; loadTable();
  };
});
$('#p-prev').onclick = () => { state.page--; loadTable(); };
$('#p-next').onclick = () => { state.page++; loadTable(); };

// ---- views & wiring ---------------------------------------------------------------------------
function showView(v) {
  document.querySelectorAll('.view-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === v));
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

(async function init() {
  const meta = await api('api/meta');
  state.labels = meta.labels;
  $('#f-region').insertAdjacentHTML('beforeend', meta.regions.map((r) => `<option>${esc(r)}</option>`).join(''));
  await refreshUser();
  if (location.hash === '#priority' && isExpert()) showView('table');
  const deep = location.hash.match(/^#object=(\d+)$/); // shareable link to an object card
  if (deep) openObject(+deep[1], { fly: true });
  if (map.getSource('objects')) loadMap();
})();
