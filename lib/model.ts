// The token radar's model, radar-2: market-anchored implied value.
//
// radar-1 priced every pre-token protocol at one house multiple (0.25 x TVL). radar-2 anchors the
// multiple to the market's own pricing: for each category, the median mcap/TVL of the snapshot's
// live-token protocols in that category, shrunk toward the global median by sample size (a category
// with few live comparables borrows strength from the whole market instead of trusting a thin median).
//
//   anchor(cat)  = (n x median_cat + K x median_global) / (n + K),   K = 6
//   momentum     = 1 + 0.35 x tanh(change_7d / 40)      (damped: a +200% week cannot triple value)
//   window(age)  = launch-window curve: peaks near 2 years, eases for very young and very old
//   breadth      = 1 + 0.03 x min(chains - 1, 5)        (multi-chain distribution is a weak signal)
//   implied      = TVL x anchor x momentum x window x breadth
//
// Every row also carries a launch-readiness score (0-100: age window, TVL percentile, momentum sign,
// chain breadth) and an uncertainty band from the category's interquartile mcap/TVL range, so the
// board shows not just a number but how much the market itself disagrees about that number.
// No protocol name is special-cased: the same function scores every row.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface ModelConstants {
  shrink_k: number;
  momentum_weight: number;
  momentum_scale: number;
  window_peak_days: number;
  window_floor: number;
  breadth_step: number;
  breadth_cap: number;
  unknown_age_days: number;
}

export const MODEL: ModelConstants = {
  shrink_k: 6,
  momentum_weight: 0.35,
  momentum_scale: 40,
  window_peak_days: 730,
  window_floor: 0.72,
  breadth_step: 0.03,
  breadth_cap: 5,
  unknown_age_days: 365,
};

export const MODEL_VERSION = 'radar-2';
export const EARLY_ROWS = 160;
export const LIVE_ROWS = 24;

export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  implied_low_usd: number;
  implied_high_usd: number;
  readiness: number;
  model: {
    anchor_multiple: number;
    anchor_n: number;
    momentum_multiplier: number;
    window_multiplier: number;
    breadth_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  implied_low_usd: number;
  implied_high_usd: number;
  readiness: number;
  anchor_multiple: number;
  momentum_multiplier: number;
  window_multiplier: number;
  breadth_multiplier: number;
  watchlist: boolean;
  farm_steps: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  ratio: number | null;
}

export interface CategoryAnchor {
  category: string;
  n: number;
  median: number;
  anchor: number;
  p25: number;
  p75: number;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  global_median: number;
  live_count: number;
  anchors: CategoryAnchor[];
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: RadarRow[];
  live: LiveRow[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/** Market anchors: per-category median mcap/TVL of live-token protocols, shrunk to the global median. */
export function buildAnchors(snapshot: Snapshot, model: ModelConstants = MODEL): { globalMedian: number; globalP25: number; globalP75: number; byCategory: Map<string, CategoryAnchor>; liveCount: number } {
  const live = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && p.category !== 'CEX');
  const all = live.map((p) => p.mcap_usd! / p.tvl_usd).sort((a, b) => a - b);
  const globalMedian = quantile(all, 0.5);
  const byCategory = new Map<string, CategoryAnchor>();
  const groups = new Map<string, number[]>();
  for (const p of live) {
    const key = p.category ?? 'Uncategorized';
    const arr = groups.get(key) ?? [];
    arr.push(p.mcap_usd! / p.tvl_usd);
    groups.set(key, arr);
  }
  for (const [category, ratios] of groups) {
    ratios.sort((a, b) => a - b);
    const median = quantile(ratios, 0.5);
    const n = ratios.length;
    const anchor = (n * median + model.shrink_k * globalMedian) / (n + model.shrink_k);
    byCategory.set(category, { category, n, median: round4(median), anchor: round4(anchor), p25: round4(quantile(ratios, 0.25)), p75: round4(quantile(ratios, 0.75)) });
  }
  return { globalMedian: round4(globalMedian), globalP25: round4(quantile(all, 0.25)), globalP75: round4(quantile(all, 0.75)), byCategory, liveCount: live.length };
}

/** Launch-window curve: 1.0 at the peak age, easing to the floor far from it (log-age distance). */
export function windowMult(age: number, model: ModelConstants = MODEL): number {
  const d = Math.abs(Math.log(Math.max(age, 30) / model.window_peak_days));
  return round4(model.window_floor + (1 - model.window_floor) * Math.exp(-(d * d) / 1.2));
}

/** Damped momentum: tanh keeps a one-week spike from dominating the valuation. */
export function momentumMult(change7d: number | null, model: ModelConstants = MODEL): number {
  const g = finite(change7d, 0);
  return round4(1 + model.momentum_weight * Math.tanh(g / model.momentum_scale));
}

export function breadthMult(chains: string[], model: ModelConstants = MODEL): number {
  return round4(1 + model.breadth_step * Math.min(Math.max(chains.length - 1, 0), model.breadth_cap));
}

/** Readiness 0-100: is this protocol in the window where launches actually happen? */
export function readinessScore(p: SnapshotProtocol, age: number | null, tvlPercentile: number, model: ModelConstants = MODEL): number {
  const ageForModel = age ?? model.unknown_age_days;
  const windowPart = windowMult(ageForModel, model) * 40;
  const sizePart = tvlPercentile * 30;
  const mom = finite(p.change_7d, 0);
  const momentumPart = mom > 5 ? 15 : mom > 0 ? 11 : mom > -5 ? 7 : 3;
  const breadthPart = Math.min(p.chains.length, 5) * 3;
  return Math.round(clamp(windowPart + sizePart + momentumPart + breadthPart, 1, 100));
}

export interface Scored {
  implied: number;
  low: number;
  high: number;
  anchor: number;
  anchorN: number;
  momentum: number;
  window: number;
  breadth: number;
  age: number | null;
  readiness: number;
}

export function scoreProtocol(p: SnapshotProtocol, snapshot: Snapshot, anchors: ReturnType<typeof buildAnchors>, tvlPercentile: number, model: ModelConstants = MODEL): Scored {
  const age = ageDays(snapshot.as_of, p.listed_at);
  const cat = anchors.byCategory.get(p.category ?? 'Uncategorized');
  const anchor = cat ? cat.anchor : anchors.globalMedian;
  const anchorN = cat ? cat.n : 0;
  const p25 = cat ? cat.p25 : anchors.globalP25;
  const p75 = cat ? cat.p75 : anchors.globalP75;
  const momentum = momentumMult(p.change_7d, model);
  const window = windowMult(age ?? model.unknown_age_days, model);
  const breadth = breadthMult(p.chains, model);
  const base = p.tvl_usd * momentum * window * breadth;
  const implied = Math.max(1, Math.round(base * anchor));
  const low = Math.max(1, Math.round(base * Math.min(p25, anchor)));
  const high = Math.max(implied, Math.round(base * Math.max(p75, anchor)));
  return { implied, low, high, anchor, anchorN, momentum, window, breadth, age, readiness: readinessScore(p, age, tvlPercentile, model) };
}

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && p.category !== 'CEX' && !VERSIONED.test(p.name);
}

function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

export interface BoardSummary {
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
}

export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const index = bySlug(snapshot.protocols);
  const anchors = buildAnchors(snapshot, model);
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, EARLY_ROWS);
  for (const p of early) chosen.set(p.slug, p);

  const tvls = [...chosen.values()].map((p) => p.tvl_usd).sort((a, b) => a - b);
  const percentile = (v: number): number => (tvls.length <= 1 ? 1 : tvls.filter((t) => t <= v).length / tvls.length);

  const scored = [...chosen.values()].map((p) => ({ p, s: scoreProtocol(p, snapshot, anchors, percentile(p.tvl_usd), model) }));
  scored.sort((a, b) => b.s.implied - a.s.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map(({ p, s }, i) => ({
    rank: i + 1,
    slug: p.slug,
    name: p.name,
    category: p.category,
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    change_7d: p.change_7d,
    mcap_usd: p.mcap_usd,
    listed_at: p.listed_at,
    gecko_id: p.gecko_id,
    symbol: p.symbol,
    token_status: 'pre-token',
    age_days: s.age,
    implied_value_usd: s.implied,
    implied_low_usd: s.low,
    implied_high_usd: s.high,
    readiness: s.readiness,
    model: {
      anchor_multiple: s.anchor,
      anchor_n: s.anchorN,
      momentum_multiplier: s.momentum,
      window_multiplier: s.window,
      breadth_multiplier: s.breadth,
      age_days: s.age,
    },
    farm_steps: farmSteps(p, s).map(stepText),
  }));
}

export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain}, then borrow a small amount against it so both sides of the market record your wallet.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return `Provide $${capital} of liquidity to ${name}'s deepest pool on ${chain} and leave it earning; avoid pools whose volume is near zero.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${name}, then make one real transaction with the bridged funds inside its app.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt token in the same wallet.`;
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('basis')) return `Deposit $${capital} of USDC as margin on ${name} and open one small, hedged position; close it before funding turns against you.`;
  if (c.includes('prediction')) return `Fund $${capital} and take one real market position on ${name}; a position you never resolve teaches the snapshot nothing.`;
  if (c.includes('curator') || c.includes('allocator') || c.includes('aggregator')) return `Deposit $${capital} into a ${name} vault on ${chain} and keep the vault shares; pick the vault with the most depositors, not the highest APY.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain} and hold it rather than swapping out the same day.`;
  if (c.includes('rwa') || c.includes('indexes')) return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it through at least one rebalance or payout.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy active to its expiry.`;
  if (c.includes('nft')) return `Make one genuine purchase or listing through ${name} on ${chain} with $${capital} of budget; wash trades are filtered out of snapshots.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/**
 * A farm plan tuned by the row's own readiness: high-readiness protocols get a longer, deeper plan;
 * low-readiness ones get a cheap scouting plan. Every step names its cost and time.
 */
export function farmSteps(p: SnapshotProtocol, s: Scored): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = s.readiness >= 70 ? 60 : s.readiness >= 45 ? 45 : 30;
  const steps: FarmStep[] = [
    {
      text: `Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline. One wallet per protocol keeps each snapshot clean.`,
      cost: 'under $3 of gas for the first transaction',
      time: '5 minutes',
    },
    {
      text: actionFor(p, capital, chain),
      cost: `$${capital} of capital and about $${capital >= 150 ? 8 : 4} of gas`,
      time: '15 minutes to set up',
    },
  ];
  if (p.chains.length > 1) {
    steps.push({
      text: `Repeat a smaller version of the same action on ${p.chains[1]}, the protocol's second chain, so your activity is not tied to one network's snapshot.`,
      cost: 'about $3 of gas plus the bridge fee',
      time: '15 minutes',
    });
  }
  steps.push(
    {
      text: `Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote. Steady weeks beat one large day: most snapshots weight duration.`,
      cost: 'about $2 of gas a week',
      time: '10 minutes a week',
    },
    {
      text: `Hold the position for at least ${hold} days. This protocol's readiness score is ${s.readiness}/100, so ${s.readiness >= 70 ? 'it sits in the window where launches cluster; depth matters more than speed' : s.readiness >= 45 ? 'keep the position alive while its window approaches' : 'treat this as a cheap scout position and do not add capital until its signals improve'}.`,
      cost: `the $${capital} stays in the position`,
      time: `${hold} days`,
    },
    {
      text: `Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes. A claim that asks you to pay first is a scam, every time.`,
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: `Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it. If the protocol announces a snapshot, the log is your proof of what you held and when.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  );
  return steps.slice(0, 12);
}

export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      ratio: p.mcap_usd !== null && p.tvl_usd > 0 ? round4(p.mcap_usd / p.tvl_usd) : null,
    }));
}

export function radarRow(row: BoardRow, watchlist: Set<string>): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    implied_low_usd: row.implied_low_usd,
    implied_high_usd: row.implied_high_usd,
    readiness: row.readiness,
    anchor_multiple: row.model.anchor_multiple,
    momentum_multiplier: row.model.momentum_multiplier,
    window_multiplier: row.model.window_multiplier,
    breadth_multiplier: row.model.breadth_multiplier,
    watchlist: watchlist.has(row.slug),
    farm_steps: row.farm_steps,
  };
}

export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const anchors = buildAnchors(snapshot, model);
  const watchlist = new Set(snapshot.watchlist);
  const early = board.filter((r) => !watchlist.has(r.slug)).length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    global_median: anchors.globalMedian,
    live_count: anchors.liveCount,
    anchors: [...anchors.byCategory.values()].sort((a, b) => b.n - a.n),
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    rows: board.map((r) => radarRow(r, watchlist)),
    live,
  };
  return { board, radar };
}

export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
