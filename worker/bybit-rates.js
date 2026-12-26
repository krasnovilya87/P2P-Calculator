// Cloudflare Worker "p2p-rates": GET /?currency=RUB -> Bybit P2P prices of 1 USDT.
//
// Browsers cannot call Bybit directly (no CORS). Most currencies come from the public ad
// list. It hides RUB and BYN, so those use the official API with a read-only key from the
// secrets BYBIT_API_KEY and BYBIT_API_SECRET.

const ALLOWED_ORIGINS = ['https://krasnovilya87.github.io', 'http://localhost:3000'];
const CURRENCIES = ['RUB', 'USD', 'BRL', 'EUR', 'THB', 'UAH', 'KZT', 'TRY', 'IDR', 'UZS', 'GEL', 'BYN'];

const KEY_ONLY_CURRENCIES = ['RUB', 'BYN'];

const AMOUNT_USDT = 1000;
const BANK_TRANSFER = '14';
const MIN_EXECUTE_RATE = 90;
const MIN_RECENT_ORDERS = 20;
const MIN_ADS = 3; // fewer Bank Transfer ads than this: use every payment method
const TOP_ADS = 5;
const PAGE_SIZE = 300;
const MAX_PAGES = 6; // the real RUB prices start on page 5
const CACHE_MS = 60_000;
const MAX_ATTEMPTS = 5;

const SELL_ADS = '1'; // advertisers sell USDT: the price I buy at
const BUY_ADS = '0'; // advertisers buy USDT: the price I sell at

const cache = new Map(); // currency -> { at, promise }
const lastGood = new Map(); // currency -> rates, served with their own time when Bybit fails

export const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

const sign = async (secret, message) => {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const digest = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
};

const fetchPage = async (env, currency, side, page) => {
  const body = JSON.stringify({
    tokenId: 'USDT', currencyId: currency, side, page: String(page), size: String(PAGE_SIZE),
  });
  const signed = KEY_ONLY_CURRENCIES.includes(currency) && env.BYBIT_API_KEY && env.BYBIT_API_SECRET;
  const url = signed
    ? 'https://api.bybit.com/v5/p2p/item/online'
    : 'https://api2.bybit.com/fiat/otc/item/online';

  for (let attempt = 1; ; attempt++) {
    const headers = { 'Content-Type': 'application/json' };
    if (signed) {
      const timestamp = String(Date.now());
      const window = '10000';
      headers['X-BAPI-API-KEY'] = env.BYBIT_API_KEY;
      headers['X-BAPI-TIMESTAMP'] = timestamp;
      headers['X-BAPI-RECV-WINDOW'] = window;
      headers['X-BAPI-SIGN'] = await sign(
        env.BYBIT_API_SECRET, timestamp + env.BYBIT_API_KEY + window + body);
    }
    const response = await fetch(url, { method: 'POST', headers, body });
    const data = await response.json().catch(() => ({}));
    const code = data.ret_code ?? data.retCode;
    if (response.ok && code === 0) return data.result?.items ?? [];
    if (attempt === MAX_ATTEMPTS) {
      throw new Error(`Bybit HTTP ${response.status}, code ${code}: ${data.ret_msg ?? data.retMsg ?? ''}`);
    }
    // 10006 is the rate limit. A 403 depends on the outgoing IP, so it is retried right away.
    const delay = code === 10006 ? 1000 * attempt : 200;
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
};

// Ads that take the whole amount, from advertisers who are online and complete their orders.
export const selectAds = (ads) => {
  // Bybit hides the order counts for some currencies (RUB, BYN).
  const hasOrderCounts = ads.some((ad) => Number(ad.recentOrderNum) > 0);
  const suitable = ads.filter((ad) => {
    const fiat = AMOUNT_USDT * Number(ad.price);
    return ad.isOnline
      && Number(ad.minAmount) <= fiat && fiat <= Number(ad.maxAmount)
      && Number(ad.lastQuantity) >= AMOUNT_USDT
      && Number(ad.recentExecuteRate) >= MIN_EXECUTE_RATE
      && (!hasOrderCounts || Number(ad.recentOrderNum) >= MIN_RECENT_ORDERS);
  });
  const bank = suitable.filter((ad) => (ad.payments ?? []).map(String).includes(BANK_TRANSFER));
  const bankTransfer = bank.length >= MIN_ADS;
  return { bankTransfer, prices: (bankTransfer ? bank : suitable).map((ad) => Number(ad.price)) };
};

const quote = (prices, bankTransfer) => prices.length
  ? { price: Number(median(prices.slice(0, TOP_ADS)).toPrecision(8)), ads: prices.length, bankTransfer }
  : null;

export const buyQuote = (ads) => {
  const { prices, bankTransfer } = selectAds(ads);
  prices.sort((a, b) => a - b);
  // Bait ads below the market (USD at 0.80) never complete.
  const floor = prices.length ? median(prices.slice(0, 20)) * 0.96 : 0;
  return quote(prices.filter((price) => price >= floor), bankTransfer);
};

// Nobody really pays more for USDT than it costs on the same market, so such ads are bait.
export const sellQuote = (ads, buyPrice) => {
  const ceiling = buyPrice ?? Infinity;
  const { prices, bankTransfer } = selectAds(ads.filter((ad) => Number(ad.price) <= ceiling));
  return quote(prices.sort((a, b) => b - a), bankTransfer);
};

const loadRates = async (env, currency) => {
  const buy = buyQuote(await fetchPage(env, currency, SELL_ADS, 1));

  // Highest prices come first, so the bait can fill whole pages.
  const ads = [];
  let sell = null;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const items = await fetchPage(env, currency, BUY_ADS, page);
    ads.push(...items);
    sell = sellQuote(ads, buy?.price);
    if (items.length < PAGE_SIZE || sell?.ads >= TOP_ADS * 2) break;
  }
  return { currency, buy, sell, ts: Date.now() };
};

const getRates = (env, currency) => {
  const cached = cache.get(currency);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.promise;
  const promise = loadRates(env, currency);
  cache.set(currency, { at: Date.now(), promise });
  promise.then((rates) => lastGood.set(currency, rates), () => cache.delete(currency));
  return promise;
};

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    const headers = {
      'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
      'Cache-Control': 'no-store',
      Vary: 'Origin',
    };
    if (request.method !== 'GET') return new Response(null, { status: 405, headers });

    const currency = new URL(request.url).searchParams.get('currency');
    if (!CURRENCIES.includes(currency)) {
      return Response.json({ error: 'Unknown currency' }, { status: 400, headers });
    }
    try {
      return Response.json(await getRates(env, currency), { headers });
    } catch (error) {
      console.error(currency, error.message);
      if (lastGood.has(currency)) return Response.json(lastGood.get(currency), { headers });
      return Response.json({ error: 'Bybit is unavailable' }, { status: 502, headers });
    }
  },
};
