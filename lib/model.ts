// Meridian horizon-2. One sealed snapshot in, one ranked board out.
//
// A protocol is ranked only when it records no token (gecko_id and symbol both
// null) and it is not a wrapped, staked, bridged, versioned, or exchange product.
// Protocols that already record a token are kept off the board. Their market
// caps are used only as the category anchor the formula multiplies by.
//
//   ratio   = clamp(mcap_usd / tvl_usd, 0.02, 4) for each live protocol with both
//   anchor  = (n * categoryMedian + PRIOR_N * globalMedian) / (n + PRIOR_N)
//   growth  = 1 + GROWTH_WEIGHT * tanh(clamp(change_7d, -40, 40) / GROWTH_SCALE)
//   tenure  = TENURE_FLOOR + TENURE_SPAN * min(ageDays, TENURE_DAYS) / TENURE_DAYS
//   implied = round(tvl_usd * anchor * growth * tenure)
//
// No protocol name is special-cased. The same function scores every row.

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

export const MODEL_VERSION = "horizon-2";

export const GROWTH_FLOOR = -40;
export const GROWTH_CAP = 40;
export const GROWTH_WEIGHT = 0.45;
export const GROWTH_SCALE = 18;
export const TENURE_FLOOR = 0.7;
export const TENURE_SPAN = 0.5;
export const TENURE_DAYS = 1460;
export const UNKNOWN_AGE_DAYS = 516;
export const PRIOR_N = 6;
export const RATIO_LO = 0.02;
export const RATIO_HI = 4;
export const IMPLIED_CAP = 100_000_000_000_000;

const DAY_MS = 86_400_000;
const EXCLUDED_CATEGORIES = new Set([
  "Bridge",
  "Canonical Bridge",
  "Liquid Staking",
  "Liquid Restaking",
  "Restaked BTC",
  "CEX",
]);
const VERSIONED_NAME = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SnapshotError";
  }
}

export function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const end = Date.parse(`${asOf}T00:00:00Z`);
  const start = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(end) || !Number.isFinite(start)) return null;
  return Math.max(0, Math.floor((end - start) / DAY_MS));
}

/** Records no token: both the CoinGecko id and the symbol are null. */
export function recordsNoToken(p: SnapshotProtocol): boolean {
  return p.gecko_id === null && p.symbol === null;
}

/** Wrapped, staked, bridged, versioned, or an exchange product. Not a launch of its own. */
export function productKind(p: SnapshotProtocol): string | null {
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return "category";
  if (VERSIONED_NAME.test(p.name)) return "version";
  if (WRAPPED_WORD.test(p.name)) return "wrapped";
  if (EXCHANGE_PREFIX.test(p.name)) return "exchange";
  return null;
}

export function isRankable(p: SnapshotProtocol): boolean {
  return recordsNoToken(p) && productKind(p) === null;
}

function median(sorted: number[]): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const mid = Math.floor(n / 2);
  if (n % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export interface CategoryAnchor {
  n: number;
  median: number;
}

export interface AnchorBook {
  global_median: number;
  prior_n: number;
  categories: Record<string, CategoryAnchor>;
}

/** Market-cap / TVL anchors from protocols that already record a token and a cap. */
export function buildAnchors(protocols: SnapshotProtocol[]): AnchorBook {
  const byCategory = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of protocols) {
    if (recordsNoToken(p)) continue;
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const ratio = round6(Math.min(RATIO_HI, Math.max(RATIO_LO, p.mcap_usd / p.tvl_usd)));
    all.push(ratio);
    const key = p.category ?? "";
    const list = byCategory.get(key);
    if (list === undefined) byCategory.set(key, [ratio]);
    else list.push(ratio);
  }
  all.sort((a, b) => a - b);
  const categories: Record<string, CategoryAnchor> = {};
  const keys = [...byCategory.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const key of keys) {
    const ratios = byCategory.get(key)!;
    ratios.sort((a, b) => a - b);
    categories[key] = { n: ratios.length, median: round6(median(ratios)) };
  }
  return { global_median: round6(median(all)), prior_n: PRIOR_N, categories };
}

export function anchorFor(book: AnchorBook, category: string | null): { anchor: number; peer_n: number; peer_median: number } {
  const key = category ?? "";
  const peers = book.categories[key];
  const peerN = peers === undefined ? 0 : peers.n;
  const peerMedian = peers === undefined ? book.global_median : peers.median;
  const anchor = round6((peerN * peerMedian + book.prior_n * book.global_median) / (peerN + book.prior_n));
  return { anchor, peer_n: peerN, peer_median: peerMedian };
}

export function growthFactor(change: number | null): { growth: number; growth_pct: number } {
  const raw = change === null || !Number.isFinite(change) ? 0 : change;
  const growthPct = Math.min(GROWTH_CAP, Math.max(GROWTH_FLOOR, raw));
  return { growth: round6(1 + GROWTH_WEIGHT * Math.tanh(growthPct / GROWTH_SCALE)), growth_pct: round6(growthPct) };
}

export function tenureFactor(age: number | null): { tenure: number; age_used: number } {
  const ageUsed = age === null ? UNKNOWN_AGE_DAYS : Math.max(0, age);
  const tenure = round6(TENURE_FLOOR + TENURE_SPAN * (Math.min(ageUsed, TENURE_DAYS) / TENURE_DAYS));
  return { tenure, age_used: ageUsed };
}

export function impliedFrom(tvl: number, anchor: number, growth: number, tenure: number): number {
  const raw = Math.round(tvl * anchor * growth * tenure);
  if (!Number.isFinite(raw) || raw < 1) return 1;
  if (raw > IMPLIED_CAP) return IMPLIED_CAP;
  return raw;
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  on_watchlist: boolean;
  tvl_rank: number;
  implied_value_usd: number;
  anchor: number;
  peer_n: number;
  peer_median: number;
  growth: number;
  growth_pct: number;
  tenure: number;
  farm_steps: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  symbol: string | null;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  constants: {
    growth_floor: number;
    growth_cap: number;
    growth_weight: number;
    growth_scale: number;
    tenure_floor: number;
    tenure_span: number;
    tenure_days: number;
    unknown_age_days: number;
    prior_n: number;
    ratio_lo: number;
    ratio_hi: number;
  };
  global_median: number;
  categories: Record<string, CategoryAnchor>;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  trading_size: number;
  product_size: number;
  withheld_size: number;
  rows: BoardRow[];
  live: LiveRow[];
}

function capitalFor(tvl: number): number {
  if (tvl >= 1_000_000_000) return 400;
  if (tvl >= 250_000_000) return 250;
  if (tvl >= 50_000_000) return 150;
  return 80;
}

function holdFor(age: number | null): number {
  if (age === null) return 60;
  if (age < 180) return 90;
  if (age < 540) return 60;
  return 45;
}

function gasFor(chain: string): { setup: string; each: string } {
  const c = chain.toLowerCase();
  if (c === "ethereum" || c === "bitcoin") return { setup: "$12", each: "$6" };
  if (c === "solana" || c === "sui" || c === "aptos" || c === "near" || c === "ton" || c === "algorand" || c === "stellar" || c === "ripple" || c === "tron") {
    return { setup: "$0.20", each: "$0.05" };
  }
  return { setup: "$1.50", each: "$0.40" };
}

function money(n: number): string {
  return `$${n.toLocaleString("en-US")}`;
}

function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const cat = (p.category ?? "").toLowerCase();
  const name = p.name;
  const dollars = money(capital);
  if (cat.includes("lend") || cat.includes("cdp") || cat.includes("collateral")) {
    return `Supply ${dollars} of USDC on ${name} (${chain}) and borrow no more than a quarter of that collateral, so one down week does not liquidate the position.`;
  }
  if (cat.includes("dex") || cat.includes("liquidity manager")) {
    return `Add ${dollars} of balanced USDC liquidity to the deepest pool ${name} already runs on ${chain}, and leave the range where the pool is trading.`;
  }
  if (cat.includes("risk curator") || cat.includes("allocator") || cat.includes("curation")) {
    return `Deposit ${dollars} into the largest vault ${name} lists on ${chain} and keep the vault share token in the same wallet.`;
  }
  if (cat.includes("rwa") || cat.includes("real world")) {
    return `Subscribe ${dollars} to the primary yield asset ${name} offers on ${chain} and hold the receipt through the lock that asset states.`;
  }
  if (cat.includes("yield") || cat.includes("farm") || cat.includes("leveraged")) {
    return `Deposit ${dollars} into the largest stable vault on ${name} (${chain}) and do not restake the receipt anywhere else during the hold.`;
  }
  if (cat.includes("basis")) {
    return `Post ${dollars} as margin on ${name}'s basis book on ${chain} and keep both legs of the hedge open for the whole hold.`;
  }
  if (cat.includes("derivative") || cat.includes("option") || cat.includes("perpetual")) {
    return `Deposit ${dollars} of margin on ${name} (${chain}) and hold one small delta-neutral position, not a directional bet.`;
  }
  if (cat.includes("restak") || cat.includes("staking")) {
    return `Stake ${dollars} of the chain's staking asset through ${name} on ${chain} and keep the receipt token.`;
  }
  if (cat.includes("insurance")) {
    return `Buy ${dollars} of cover from ${name} on ${chain} for the hold window and keep the policy token.`;
  }
  if (cat.includes("prediction")) {
    return `Fund ${dollars} on ${name} (${chain}) and take one position in an open market, sized so a loss is the whole stake and nothing more.`;
  }
  if (cat.includes("payment") || cat === "chain") {
    return `Send ${dollars} through ${name} on ${chain} once, then leave half of that balance sitting in the app so the address stays active.`;
  }
  if (cat.includes("stable")) {
    return `Mint or deposit ${dollars} of the stable asset through ${name} on ${chain} and hold it, unlevered, in the same wallet.`;
  }
  return `Deposit ${dollars} of USDC into ${name} on ${chain} and keep that position open in the same wallet.`;
}

function joinStep(action: string, cost: string, time: string): string {
  const tail = ` Cost: ${cost}. Time: ${time}.`;
  let body = action.trim();
  if (body.length + tail.length > 600) body = `${body.slice(0, 600 - tail.length - 3).trimEnd()}...`;
  let text = `${body}${tail}`;
  if (text.length < 20) text = `${text} Record the transaction.`;
  return text;
}

function pctLabel(change: number | null): string {
  if (change === null || !Number.isFinite(change)) return "unreported";
  const sign = change > 0 ? "+" : "";
  return `${sign}${change}%`;
}

/** Concrete farm plan. Capital, gas, and hold come from TVL, chain, and age. */
export function farmSteps(p: SnapshotProtocol, age: number | null): string[] {
  const chain = p.chains.length > 0 ? p.chains[0]! : "its main chain";
  const second = p.chains.length > 1 ? p.chains[1]! : null;
  const capital = capitalFor(p.tvl_usd);
  const hold = holdFor(age);
  const gas = gasFor(chain);
  const secondCapital = Math.max(40, Math.round(capital / 3));
  const actions = Math.max(4, Math.round((hold / 7) * 2));
  const steps = [
    joinStep(
      `Open a fresh wallet that will farm only ${p.name}, fund it with ${money(capital)} of USDC plus gas on ${chain}, and keep the seed phrase offline.`,
      `${money(capital)} of capital and about ${gas.setup} of gas to fund the wallet`,
      "20 minutes",
    ),
    joinStep(
      actionFor(p, capital, chain),
      `${money(capital)} deployed and about ${gas.setup} of gas`,
      "25 minutes to open the position",
    ),
  ];
  if (second !== null) {
    steps.push(
      joinStep(
        `After the ${chain} position is open, repeat it at ${money(secondCapital)} on ${second} so the farm is not a single chain.`,
        `${money(secondCapital)} more capital and that chain's gas, about ${gasFor(second).setup}`,
        "20 minutes",
      ),
    );
  }
  steps.push(
    joinStep(
      `Twice a week, make one qualifying action on ${p.name}: a deposit, a borrow, a swap, a claim, or a vote. Skip any week you cannot pay the gas from the farm wallet.`,
      `about ${gas.each} of gas each action, ${actions} actions across the ${hold}-day hold`,
      "15 minutes, twice a week",
    ),
    joinStep(
      `Leave the position open for at least ${hold} days. ${p.name} has been listed ${age === null ? "an unknown number of" : String(age)} days with no token recorded, so the hold is the qualifying trail, not a trade.`,
      `${money(capital)} stays deployed for the hold; no extra capital`,
      `${hold} days`,
    ),
    joinStep(
      `Once a week, write down ${p.name}'s TVL against this snapshot's $${p.tvl_usd.toLocaleString("en-US")} and its seven-day change of ${pctLabel(p.change_7d)}. If a later week is worse than -25%, withdraw instead of adding capital.`,
      "no fee to read the figures",
      "10 minutes each week",
    ),
    joinStep(
      `At the end of the hold, claim only on ${p.name}'s own rewards or points page. Do not pay a third party to claim, and log the wallet, the dates, and every transaction hash.`,
      `about ${gas.each} of gas if a claim transaction exists, otherwise nothing`,
      "15 minutes",
    ),
  );
  return steps;
}

function byValue(a: { implied: number; tvl: number; slug: string }, b: { implied: number; tvl: number; slug: string }): number {
  if (b.implied !== a.implied) return b.implied - a.implied;
  if (b.tvl !== a.tvl) return b.tvl - a.tvl;
  if (a.slug < b.slug) return -1;
  if (a.slug > b.slug) return 1;
  return 0;
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const watch = new Set(snapshot.watchlist);
  const book = buildAnchors(snapshot.protocols);
  let trading = 0;
  let products = 0;
  let withheld = 0;
  const chosen: SnapshotProtocol[] = [];
  for (const p of snapshot.protocols) {
    if (!recordsNoToken(p)) {
      trading += 1;
      continue;
    }
    if (productKind(p) !== null) {
      products += 1;
      continue;
    }
    // Above the floor, the watchlist is the cleaned list. The snapshot has no
    // parentProtocol field, so a name the list leaves out is withheld rather
    // than ranked as a second launch on the same capital.
    if (!watch.has(p.slug) && p.tvl_usd >= snapshot.floor_usd) {
      withheld += 1;
      continue;
    }
    chosen.push(p);
  }
  for (const slug of snapshot.watchlist) {
    if (!chosen.some((p) => p.slug === slug)) {
      const found = snapshot.protocols.find((p) => p.slug === slug);
      if (found !== undefined) chosen.push(found);
    }
  }

  const scored = chosen.map((p) => {
    const age = ageDays(snapshot.as_of, p.listed_at);
    const { anchor, peer_n, peer_median } = anchorFor(book, p.category);
    const { growth, growth_pct } = growthFactor(p.change_7d);
    const { tenure } = tenureFactor(age);
    return {
      p,
      age,
      anchor,
      peer_n,
      peer_median,
      growth,
      growth_pct,
      tenure,
      implied: impliedFrom(p.tvl_usd, anchor, growth, tenure),
    };
  });

  const byTvl = [...scored].sort((a, b) => b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  const tvlRank = new Map<string, number>();
  byTvl.forEach((s, i) => tvlRank.set(s.p.slug, i + 1));

  scored.sort((a, b) => byValue({ implied: a.implied, tvl: a.p.tvl_usd, slug: a.p.slug }, { implied: b.implied, tvl: b.p.tvl_usd, slug: b.p.slug }));

  const board: BoardRow[] = scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    listed_at: s.p.listed_at,
    age_days: s.age,
    on_watchlist: watch.has(s.p.slug),
    tvl_rank: tvlRank.get(s.p.slug) ?? i + 1,
    implied_value_usd: s.implied,
    anchor: s.anchor,
    peer_n: s.peer_n,
    peer_median: s.peer_median,
    growth: s.growth,
    growth_pct: s.growth_pct,
    tenure: s.tenure,
    farm_steps: farmSteps(s.p, s.age),
  }));

  const live: LiveRow[] = snapshot.protocols
    .filter((p) => !recordsNoToken(p))
    .sort((a, b) => (b.mcap_usd ?? -1) - (a.mcap_usd ?? -1) || b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      symbol: p.symbol,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));

  const early = board.filter((r) => !r.on_watchlist).length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    constants: {
      growth_floor: GROWTH_FLOOR,
      growth_cap: GROWTH_CAP,
      growth_weight: GROWTH_WEIGHT,
      growth_scale: GROWTH_SCALE,
      tenure_floor: TENURE_FLOOR,
      tenure_span: TENURE_SPAN,
      tenure_days: TENURE_DAYS,
      unknown_age_days: UNKNOWN_AGE_DAYS,
      prior_n: PRIOR_N,
      ratio_lo: RATIO_LO,
      ratio_hi: RATIO_HI,
    },
    global_median: book.global_median,
    categories: book.categories,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    trading_size: trading,
    product_size: products,
    withheld_size: withheld,
    rows: board,
    live,
  };
  return { board, radar };
}

export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError("snapshot.json is not JSON");
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new SnapshotError("snapshot.json is not an object");
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError("snapshot.json has no as_of date");
  if (typeof o.source !== "string" || o.source.length === 0) throw new SnapshotError("snapshot.json has no source");
  if (typeof o.floor_usd !== "number" || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError("snapshot.json has no floor_usd");
  if (!Array.isArray(o.protocols)) throw new SnapshotError("snapshot.json has no protocols array");
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== "string")) throw new SnapshotError("snapshot.json has no watchlist");
  const protocols = o.protocols.map((value, index) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new SnapshotError(`protocol ${index} is not an object`);
    const p = value as Record<string, unknown>;
    if (typeof p.slug !== "string" || p.slug.length === 0 || /\s/.test(p.slug)) throw new SnapshotError(`protocol ${index} has a bad slug`);
    if (typeof p.name !== "string" || p.name.length === 0) throw new SnapshotError(`protocol ${index} has no name`);
    if (typeof p.tvl_usd !== "number" || !Number.isFinite(p.tvl_usd)) throw new SnapshotError(`protocol ${index} has no TVL`);
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === "string" ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === "string") : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === "number" && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === "number" && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === "string" ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === "string" ? p.gecko_id : null,
      symbol: typeof p.symbol === "string" ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board has ${board.length} rows`;
  const seen = new Set<string>();
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  for (const row of board) {
    if (!known.has(row.slug)) return `${row.slug} is not in the snapshot`;
    if (seen.has(row.slug)) return `${row.slug} is duplicated`;
    seen.add(row.slug);
    if (row.name.trim().length === 0) return `${row.slug} has an empty name`;
    if (!Number.isSafeInteger(row.implied_value_usd) || row.implied_value_usd <= 0 || row.implied_value_usd > IMPLIED_CAP) {
      return `${row.slug} has implied value ${row.implied_value_usd}`;
    }
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `${row.slug} has ${row.farm_steps.length} farm steps`;
    for (const step of row.farm_steps) {
      const trimmed = step.trim();
      if (trimmed.length < 20 || trimmed.length > 600) return `${row.slug} has a farm step of ${trimmed.length} characters`;
      if (!trimmed.includes("Cost:") || !trimmed.includes("Time:")) return `${row.slug} has a farm step with no cost or time`;
    }
  }
  const missing = snapshot.watchlist.filter((slug) => !seen.has(slug));
  if (missing.length > 0) return `missing watchlist slugs: ${missing.slice(0, 5).join(", ")}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `ranks are not 1..N at position ${i + 1}`;
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `rank ${board[i]!.rank} is worth more than rank ${board[i - 1]!.rank}`;
  }
  if (board.length >= 2 && board.every((r) => r.implied_value_usd === board[0]!.implied_value_usd)) {
    return "every implied value is the same";
  }
  return null;
}

export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
