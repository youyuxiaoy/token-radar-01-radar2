'use strict';
const R = window.RADAR;
const $ = (id) => document.getElementById(id);
const money = (v) => {
  if (v === null || v === undefined) return '—';
  const a = Math.abs(v);
  if (a >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
  if (a >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'K';
  return '$' + Math.round(v);
};
const pct = (v) => (v === null || v === undefined ? '—' : (v > 0 ? '+' : '') + v.toFixed(1) + '%');
const age = (d) => (d === null || d === undefined ? 'unknown' : d >= 365 ? (d / 365).toFixed(1) + 'y' : d + 'd');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

$('meta').innerHTML = [
  '<span class="chip">Snapshot <b>' + esc(R.as_of) + '</b></span>',
  '<span class="chip">Board <b>' + R.board_size + ' protocols</b></span>',
  '<span class="chip">Watchlist <b>' + R.watchlist_size + '</b></span>',
  '<span class="chip">Early radar <b>' + R.early_size + '</b></span>',
  '<span class="chip">Model <b>' + esc(R.model_version) + '</b></span>',
].join('');

$('method').innerHTML =
  '<h2>How this radar prices a launch that has not happened</h2>' +
  '<p>radar-1 priced every pre-token protocol at one house multiple. <b>radar-2 anchors the multiple to the market itself</b>: for each category, the median market-cap-to-TVL ratio of the ' + R.live_count + ' live-token protocols in this snapshot (global median <code>' + R.global_median.toFixed(3) + '×</code>), shrunk toward that global median when a category has few comparables, so a thin category cannot hijack the ranking.</p>' +
  '<p>Three adjustments then shape the anchor: <b>damped momentum</b> (a +200% week moves value by at most 35%, never triples it), a <b>launch-window curve</b> peaking near two years of age, and a small <b>chain-breadth</b> term. Every row also carries a <b>readiness score</b> — is this protocol in the window where launches cluster? — and an <b>uncertainty band</b> from its category\u2019s interquartile range.</p>' +
  '<div class="formula"><span><b>Implied value</b> = TVL × anchor × momentum × window × breadth</span><span><b>Anchor</b> = (n × category median + 6 × global median) ÷ (n + 6)</span><span><b>Momentum</b> = 1 + 0.35 × tanh(7d% ÷ 40)</span></div>';

const top5 = [...R.rows].sort((a, b) => a.rank - b.rank).slice(0, 5);
$('cards').innerHTML = top5.map((r) =>
  '<article class="card" data-slug="' + esc(r.slug) + '"><div class="rk">RANK ' + r.rank + ' · READINESS ' + r.readiness + '</div>' +
  '<h3>' + esc(r.name) + '</h3><div class="cat">' + esc(r.category || 'Uncategorized') + ' · ' + esc(r.chains.slice(0, 3).join(', ')) + '</div>' +
  '<div class="val">' + money(r.implied_value_usd) + '</div><div class="band">band ' + money(r.implied_low_usd) + ' – ' + money(r.implied_high_usd) + ' · TVL ' + money(r.tvl_usd) + '</div></article>'
).join('');

const cats = [...new Set(R.rows.map((r) => r.category || 'Uncategorized'))].sort();
$('cat').innerHTML += cats.map((c) => '<option value="' + esc(c) + '">' + esc(c) + '</option>').join('');
const chains = [...new Set(R.rows.flatMap((r) => r.chains))].sort();
$('chain').innerHTML += chains.map((c) => '<option value="' + esc(c) + '">' + esc(c) + '</option>').join('');

let selected = top5[0] ? top5[0].slug : null;

function filtered() {
  const q = $('q').value.trim().toLowerCase();
  const cat = $('cat').value;
  const chain = $('chain').value;
  const watchOnly = $('watchOnly').checked;
  let rows = R.rows.filter((r) => {
    if (watchOnly && !r.watchlist) return false;
    if (cat && (r.category || 'Uncategorized') !== cat) return false;
    if (chain && !r.chains.includes(chain)) return false;
    if (q) {
      const hay = (r.name + ' ' + (r.category || '') + ' ' + r.chains.join(' ')).toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const sort = $('sort').value;
  if (sort === 'readiness') rows.sort((a, b) => b.readiness - a.readiness || a.rank - b.rank);
  else if (sort === 'tvl') rows.sort((a, b) => b.tvl_usd - a.tvl_usd);
  else if (sort === 'growth') rows.sort((a, b) => (b.change_7d ?? -1e9) - (a.change_7d ?? -1e9));
  else rows.sort((a, b) => a.rank - b.rank);
  return rows;
}

function render() {
  const rows = filtered();
  $('count').textContent = rows.length + ' of ' + R.rows.length + ' shown';
  $('empty').hidden = rows.length > 0;
  $('tbody').innerHTML = rows.map((r) => {
    const cls = r.change_7d === null ? 'flat' : r.change_7d > 0 ? 'up' : r.change_7d < 0 ? 'down' : 'flat';
    return '<tr data-slug="' + esc(r.slug) + '"' + (r.slug === selected ? ' class="sel"' : '') + '>' +
      '<td>' + r.rank + '</td>' +
      '<td><span class="pname">' + esc(r.name) + '</span>' + (r.watchlist ? '<span class="wtag">WATCHLIST</span>' : '') + '<div class="pcat">' + esc(r.category || 'Uncategorized') + ' · ' + esc(r.chains.slice(0, 2).join(', ')) + '</div></td>' +
      '<td class="val">' + money(r.implied_value_usd) + '</td>' +
      '<td class="band">' + money(r.implied_low_usd) + ' – ' + money(r.implied_high_usd) + '</td>' +
      '<td><span class="rbar"><i style="width:' + r.readiness + '%"></i></span><span class="rnum">' + r.readiness + '</span></td>' +
      '<td class="val">' + money(r.tvl_usd) + '</td>' +
      '<td class="' + cls + '">' + pct(r.change_7d) + '</td>' +
      '<td>' + age(r.age_days) + '</td></tr>';
  }).join('');
  document.querySelectorAll('#tbody tr').forEach((tr) => tr.addEventListener('click', () => { selected = tr.dataset.slug; render(); }));
  renderDetail();
}

function bar(label, value, max) {
  const w = Math.max(2, Math.min(100, (value / max) * 100));
  return '<div class="row"><span>' + label + '</span><span class="track"><i style="width:' + w + '%"></i></span><span>' + value.toFixed(2) + '×</span></div>';
}

function renderDetail() {
  const r = R.rows.find((x) => x.slug === selected) || R.rows[0];
  if (!r) { $('detail').innerHTML = ''; return; }
  const lo = Math.log(Math.max(r.implied_low_usd, 1));
  const hi = Math.log(Math.max(r.implied_high_usd, 2));
  const mid = Math.log(Math.max(r.implied_value_usd, 1));
  const pos = hi > lo ? ((mid - lo) / (hi - lo)) * 100 : 50;
  $('detail').innerHTML =
    '<h3>#' + r.rank + ' ' + esc(r.name) + '</h3>' +
    '<div class="cat">' + esc(r.category || 'Uncategorized') + ' · ' + esc(r.chains.join(', ')) + (r.watchlist ? ' · watchlist' : ' · early radar') + '</div>' +
    '<div class="kv">' +
    '<div><span>Implied value</span><b>' + money(r.implied_value_usd) + '</b></div>' +
    '<div><span>Readiness</span><b>' + r.readiness + ' / 100</b></div>' +
    '<div><span>TVL</span><b>' + money(r.tvl_usd) + '</b></div>' +
    '<div><span>7d change</span><b>' + pct(r.change_7d) + '</b></div>' +
    '<div><span>Age</span><b>' + age(r.age_days) + '</b></div>' +
    '<div><span>Listed</span><b>' + esc(r.listed_at || 'unknown') + '</b></div>' +
    '</div>' +
    '<div><span style="color:var(--muted);font-size:12px">UNCERTAINTY BAND ' + money(r.implied_low_usd) + ' – ' + money(r.implied_high_usd) + '</span>' +
    '<div class="bandbar"><i style="left:0;width:100%"></i><em style="left:' + pos.toFixed(1) + '%"></em></div></div>' +
    '<div class="bars"><h4 style="margin:12px 0 4px">Model breakdown</h4>' +
    bar('Category anchor', r.anchor_multiple, 1.5) +
    bar('Momentum', r.momentum_multiplier, 1.5) +
    bar('Launch window', r.window_multiplier, 1.5) +
    bar('Chain breadth', r.breadth_multiplier, 1.5) +
    '</div>' +
    '<h4 style="margin:14px 0 4px">Farm plan</h4>' +
    '<ol class="steps">' + r.farm_steps.map((s) => '<li>' + esc(s) + '</li>').join('') + '</ol>';
}

$('atable').innerHTML = '<table><thead><tr><th>Category</th><th>Live comparables</th><th>Median mcap/TVL</th><th>Anchor used</th><th>Interquartile band</th></tr></thead><tbody>' +
  R.anchors.map((a) => '<tr><td>' + esc(a.category) + '</td><td>' + a.n + '</td><td>' + a.median.toFixed(3) + '×</td><td><b>' + a.anchor.toFixed(3) + '×</b></td><td>' + a.p25.toFixed(3) + '× – ' + a.p75.toFixed(3) + '×</td></tr>').join('') +
  '</tbody></table>';

$('ltable').innerHTML = '<table><thead><tr><th>Protocol</th><th>Category</th><th>Market cap</th><th>TVL</th><th>mcap/TVL</th><th>7d</th></tr></thead><tbody>' +
  R.live.map((l) => '<tr><td>' + esc(l.name) + '</td><td>' + esc(l.category || '—') + '</td><td class="val">' + money(l.mcap_usd) + '</td><td class="val">' + money(l.tvl_usd) + '</td><td>' + (l.ratio === null ? '—' : l.ratio.toFixed(3) + '×') + '</td><td>' + pct(l.change_7d) + '</td></tr>').join('') +
  '</tbody></table>';

$('foot').textContent = 'Snapshot ' + R.as_of + ' · source ' + R.source + ' · watchlist floor ' + money(R.floor_usd) + ' TVL · model ' + R.model_version + ' (market-anchored, K=6 shrinkage, damped momentum, launch-window curve).';

document.querySelectorAll('.card').forEach((c) => c.addEventListener('click', () => { selected = c.dataset.slug; render(); document.querySelector('.board').scrollIntoView({ behavior: 'smooth' }); }));
['q', 'cat', 'chain', 'sort', 'watchOnly'].forEach((id) => $(id).addEventListener('input', render));
// Deep links: #slug=<slug> opens a protocol, #cat=<category> pre-filters, #sort=readiness re-sorts.
const params = new URLSearchParams(location.hash.replace(/^#/, ''));
if (params.get('slug') && R.rows.some((r) => r.slug === params.get('slug'))) selected = params.get('slug');
if (params.get('cat')) $('cat').value = params.get('cat');
if (params.get('q')) $('q').value = params.get('q');
if (params.get('sort')) $('sort').value = params.get('sort');
if (params.get('watch') === '1') $('watchOnly').checked = true;
render();
