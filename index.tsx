import React, { useState, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { ChevronDown, ArrowLeftRight, Settings, X, Info } from 'lucide-react';
import './index.css';

const POPULAR_CURRENCIES = [
  { code: 'RUB', flag: '🇷🇺' },
  { code: 'USD', flag: '🇺🇸' },
  { code: 'BRL', flag: '🇧🇷' },
  { code: 'EUR', flag: '🇪🇺' },
  { code: 'THB', flag: '🇹🇭' },
  { code: 'UAH', flag: '🇺🇦' },
  { code: 'KZT', flag: '🇰🇿' },
  { code: 'TRY', flag: '🇹🇷' },
  { code: 'IDR', flag: '🇮🇩' },
  { code: 'UZS', flag: '🇺🇿' },
  { code: 'GEL', flag: '🇬🇪' },
  { code: 'BYN', flag: '🇧🇾' },
];

// Cloudflare Worker, source in worker/bybit-rates.js
const BYBIT_RATES_URL = 'https://p2p-rates.krasnovilya87.workers.dev/';
const BYBIT_REFRESH_MS = 60_000;

type BybitQuote = { price: number; ads: number; bankTransfer: boolean };
type BybitRates = { buy: BybitQuote | null; sell: BybitQuote | null; ts: number };

const formatTime = (ts: number) => {
  const date = new Date(ts);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString([], { day: '2-digit', month: '2-digit' });
};

const loadSaved = <T,>(key: string): T => {
  try {
    return JSON.parse(localStorage.getItem(key) || '{}');
  } catch {
    return {} as T;
  }
};

const App = () => {
  // --- STATE ---
  const [sourceCurr, setSourceCurr] = useState('RUB');
  const [targetCurr, setTargetCurr] = useState('THB');
  
  // Calculation Mode
  const [calcMode, setCalcMode] = useState<'bybit' | 'exact'>('bybit');
  const [showSettings, setShowSettings] = useState(false);

  // Per-Currency Spreads (Buy % and Sell %)
  const [spreads, setSpreads] = useState<Record<string, { buy: string; sell: string }>>(() => {
    const initial: Record<string, { buy: string; sell: string }> = {};
    POPULAR_CURRENCIES.forEach(c => {
      // Default: Buy +2.5%, Sell 0.0%
      initial[c.code] = { buy: '2.5', sell: '0.0' };
    });
    return { ...initial, ...loadSaved<typeof initial>('spreads') };
  });

  useEffect(() => {
    localStorage.setItem('spreads', JSON.stringify(spreads));
  }, [spreads]);

  // Rates (Strings to handle empty inputs gracefully)
  const [buyRate, setBuyRate] = useState<string>('96.50'); // Cost of 1 USDT in Source
  const [sellRate, setSellRate] = useState<string>('34.20'); // Value of 1 USDT in Target
  
  // Official CB/Market Rates
  const [apiRates, setApiRates] = useState<Record<string, number>>(() => loadSaved<Record<string, number>>('apiRates'));

  // Bybit P2P prices of 1 USDT, per currency
  const [bybitRates, setBybitRates] = useState<Record<string, BybitRates>>(() => loadSaved<Record<string, BybitRates>>('bybitRates'));

  // The amount typed last stays put when the rates refresh
  const lastEdited = useRef<'buy' | 'sale' | 'usdt'>('usdt');

  // Calculator Values
  const [amountSale, setAmountSale] = useState<string>('3 420'); // Target Currency (Result)
  const [amountBuy, setAmountBuy] = useState<string>('9 650');   // Source Currency (Invest)
  const [amountUsdt, setAmountUsdt] = useState<string>('100');  // USDT

  // --- HELPERS ---

  // Parse string to float
  const p = (val: string) => {
    if (!val) return 0;
    const cleaned = val.replace(/\s/g, '').replace(',', '.');
    return parseFloat(cleaned) || 0;
  };

  // Format string input (adds spaces)
  const formatInputString = (val: string) => {
    let clean = val.replace(/,/g, '.').replace(/[^\d.-]/g, ''); // Allow minus for spreads
    
    // Prevent multiple dots
    const parts = clean.split('.');
    if (parts.length > 2) {
       clean = parts[0] + '.' + parts.slice(1).join('');
    }
    
    // Handle formatting
    const dotIndex = clean.indexOf('.');
    if (dotIndex !== -1) {
       const intPart = clean.substring(0, dotIndex);
       const decPart = clean.substring(dotIndex + 1);
       // Only format integer part with spaces if it's not a tiny decimal usually
       return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, " ") + '.' + decPart;
    } else {
       return clean.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
    }
  };

  // Rates below 10 keep three decimals, like on Bybit
  const fmtRate = (num: number) => formatInputString(num.toFixed(num < 10 ? 3 : 2));

  // Format number to string
  const fmt = (num: number) => {
    if (!num && num !== 0) return '';
    if (isNaN(num)) return '';
    const str = Number.isInteger(num) ? num.toString() : num.toFixed(2);
    return formatInputString(str);
  };

  const getRateInfo = (rateStr: string, currency: string) => {
    const r = p(rateStr);
    const cb = apiRates[currency];
    if (!r || !cb) return null;
    const diff = ((r - cb) / cb) * 100;
    return {
        cb: cb.toFixed(2),
        set: r.toFixed(2),
        diff: (diff > 0 ? '+' : '') + diff.toFixed(2) + '%',
        diffVal: diff
    };
  };

  // --- EFFECTS ---
  
  // Fetch official rates
  useEffect(() => {
    fetch('https://open.er-api.com/v6/latest/USD')
      .then(res => res.json())
      .then(data => {
        if (data && data.rates) {
          setApiRates(data.rates);
          localStorage.setItem('apiRates', JSON.stringify(data.rates));
        }
      })
      .catch(e => console.error("Failed to fetch official rates", e));
  }, []);

  // Fetch Bybit P2P prices for the selected currencies
  useEffect(() => {
    if (calcMode !== 'bybit') return;
    const refresh = () => {
      if (document.hidden) return;
      new Set([sourceCurr, targetCurr]).forEach(code => {
        fetch(`${BYBIT_RATES_URL}?currency=${code}`)
          .then(res => res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`)))
          .then((data: BybitRates) => setBybitRates(prev => ({ ...prev, [code]: data })))
          .catch(e => console.error(`Failed to fetch Bybit P2P rates for ${code}`, e));
      });
    };
    refresh();
    const interval = setInterval(refresh, BYBIT_REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [calcMode, sourceCurr, targetCurr]);

  useEffect(() => {
    localStorage.setItem('bybitRates', JSON.stringify(bybitRates));
  }, [bybitRates]);

  // Bybit P2P price, or the CB rate plus the spread from settings if Bybit has no ads
  const getAutoRate = (code: string, side: 'buy' | 'sell') => {
    const rates = bybitRates[code];
    const quote = rates?.[side];
    if (quote) return { rate: quote.price, source: `Bybit ${formatTime(rates.ts)}` };
    const cb = apiRates[code];
    if (!cb) return null;
    const spread = parseFloat(spreads[code]?.[side] || '0') || 0;
    return { rate: cb * (1 + spread / 100), source: 'CB + %' };
  };

  const autoBuy = getAutoRate(sourceCurr, 'buy');
  const autoSell = getAutoRate(targetCurr, 'sell');
  const autoBuyRate = autoBuy?.rate;
  const autoSellRate = autoSell?.rate;

  // A new pair is recalculated from the USDT amount
  useEffect(() => {
    lastEdited.current = 'usdt';
  }, [sourceCurr, targetCurr]);

  // Apply the automatic rates
  useEffect(() => {
    if (calcMode !== 'bybit' || !autoBuyRate || !autoSellRate) return;
    setBuyRate(fmtRate(autoBuyRate));
    setSellRate(fmtRate(autoSellRate));

    const anchor = lastEdited.current;
    const usdt = anchor === 'buy' ? p(amountBuy) / autoBuyRate
      : anchor === 'sale' ? p(amountSale) / autoSellRate
      : p(amountUsdt);
    if (usdt > 0) {
      if (anchor !== 'usdt') setAmountUsdt(fmt(usdt));
      if (anchor !== 'buy') setAmountBuy(fmt(usdt * autoBuyRate));
      if (anchor !== 'sale') setAmountSale(fmt(usdt * autoSellRate));
    }
  }, [calcMode, sourceCurr, targetCurr, autoBuyRate, autoSellRate]);

  // --- HANDLERS ---

  const handleSaleChange = (val: string) => {
    lastEdited.current = 'sale';
    const formatted = formatInputString(val);
    setAmountSale(formatted);
    const sRate = p(sellRate);
    const bRate = p(buyRate);
    const targetVal = p(formatted);
    if (sRate > 0 && bRate > 0) {
      const usdt = targetVal / sRate;
      setAmountUsdt(fmt(usdt));
      setAmountBuy(fmt(usdt * bRate));
    }
  };

  const handleBuyChange = (val: string) => {
    lastEdited.current = 'buy';
    const formatted = formatInputString(val);
    setAmountBuy(formatted);
    const sRate = p(sellRate);
    const bRate = p(buyRate);
    const sourceVal = p(formatted);
    if (bRate > 0 && sRate > 0) {
      const usdt = sourceVal / bRate;
      setAmountUsdt(fmt(usdt));
      setAmountSale(fmt(usdt * sRate));
    }
  };

  const handleUsdtChange = (val: string) => {
    lastEdited.current = 'usdt';
    const formatted = formatInputString(val);
    setAmountUsdt(formatted);
    const sRate = p(sellRate);
    const bRate = p(buyRate);
    const usdtVal = p(formatted);
    if (sRate > 0 && bRate > 0) {
      setAmountBuy(fmt(usdtVal * bRate));
      setAmountSale(fmt(usdtVal * sRate));
    }
  };

  const updateRates = (newBuyRate: string, newSellRate: string) => {
    if (calcMode === 'bybit') return; // Should be blocked by UI, but safety check

    const formattedBuy = formatInputString(newBuyRate);
    const formattedSell = formatInputString(newSellRate);
    setBuyRate(formattedBuy);
    setSellRate(formattedSell);
    const usdt = p(amountUsdt);
    const b = p(formattedBuy);
    const s = p(formattedSell);
    if (usdt > 0) {
      setAmountBuy(fmt(usdt * b));
      setAmountSale(fmt(usdt * s));
    }
  };

  const handleSpreadChange = (code: string, type: 'buy' | 'sell', val: string) => {
      // Allow minus sign, digits, one dot
      const clean = val.replace(/[^0-9.-]/g, '');
      setSpreads(prev => ({
          ...prev,
          [code]: {
              ...prev[code],
              [type]: clean
          }
      }));
  };

  const swapCurrencies = () => {
    const oldSource = sourceCurr;
    const oldTarget = targetCurr;
    setSourceCurr(oldTarget);
    setTargetCurr(oldSource);
  };

  const getFlag = (code: string) => POPULAR_CURRENCIES.find(c => c.code === code)?.flag || '';

  const buyInfo = getRateInfo(buyRate, sourceCurr);
  const sellInfo = getRateInfo(sellRate, targetCurr);

  // --- CROSS RATE CALCULATIONS ---
  let cbCrossRate = 0;
  let p2pCrossRate = 0;
  let crossDiffPercent = 0;

  // 1. Calculate CB Cross Rate (Source per Target)
  const cbSource = apiRates[sourceCurr];
  const cbTarget = apiRates[targetCurr];
  if (cbSource && cbTarget) {
     // If 1 USD = 100 Source (cbSource), 1 USD = 50 Target (cbTarget).
     // Value of 1 Target in Source = 100 / 50 = 2.
     // Formula: Source_Per_USD / Target_Per_USD
     cbCrossRate = cbSource / cbTarget;
  }

  // 2. Calculate P2P Cross Rate based on Buy/Sell Rates
  // Requested: Buy Currency / Sell Currency
  // Buy Rate (Source/USDT) / Sell Rate (Target/USDT) = Source/Target
  const rBuy = p(buyRate);
  const rSell = p(sellRate);
  if (rSell > 0) {
      p2pCrossRate = rBuy / rSell;
  }

  // 3. Difference
  if (cbCrossRate > 0 && p2pCrossRate > 0) {
      crossDiffPercent = ((p2pCrossRate - cbCrossRate) / cbCrossRate) * 100;
  }

  return (
    <div className="min-h-screen w-full bg-[#F2F3F5] text-[#333333] flex flex-col font-sans relative">
      
      {/* HEADER */}
      <div className="flex-none px-4 py-4 flex justify-between items-center z-10 bg-[#F2F3F5] sticky top-0">
        <div className="w-[50px]"></div> 
        <span className="text-[17px] font-bold text-black">P2P Calculator</span>
        <button 
          onClick={() => setShowSettings(true)}
          className="w-[50px] flex justify-end text-[#2866E0] active:opacity-60 transition-opacity"
        >
          <Settings size={24} />
        </button>
      </div>

      {/* CURRENCY SELECTOR ROW */}
      <div className="flex-none flex items-center justify-center gap-6 pt-4 pb-4 px-4">
        {/* Source Currency */}
        <div className="relative group cursor-pointer flex items-center gap-2 bg-[#E5E7EB] rounded-full pl-2 pr-4 py-1.5 shadow-sm">
           <div className="w-8 h-8 rounded-full bg-white flex items-center justify-center overflow-hidden">
               <span className="text-2xl pt-0.5">{getFlag(sourceCurr)}</span>
           </div>
           <span className="text-[22px] font-bold tracking-tight">{sourceCurr}</span>
           <ChevronDown size={20} className="text-[#999999] mt-1" />
           <select 
              value={sourceCurr}
              onChange={(e) => setSourceCurr(e.target.value)}
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
            >
                {POPULAR_CURRENCIES.map(c => <option key={c.code} value={c.code}>{c.code}</option>)}
           </select>
        </div>

        {/* Swap Button */}
        <button 
          onClick={swapCurrencies}
          className="w-10 h-10 rounded-full bg-white flex items-center justify-center shadow-sm text-[#2866E0] hover:bg-blue-50 transition-colors active:scale-90 shrink-0"
        >
          <ArrowLeftRight size={20} />
        </button>

        {/* Target Currency */}
        <div className="relative group cursor-pointer flex items-center gap-2 bg-[#E5E7EB] rounded-full pl-2 pr-4 py-1.5 shadow-sm">
           <div className="w-8 h-8 rounded-full bg-white flex items-center justify-center overflow-hidden">
               <span className="text-2xl pt-0.5">{getFlag(targetCurr)}</span>
           </div>
           <span className="text-[22px] font-bold tracking-tight">{targetCurr}</span>
           <ChevronDown size={20} className="text-[#999999] mt-1" />
           <select 
              value={targetCurr}
              onChange={(e) => setTargetCurr(e.target.value)}
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
            >
                {POPULAR_CURRENCIES.map(c => <option key={c.code} value={c.code}>{c.code}</option>)}
           </select>
        </div>
      </div>

      {/* CALCULATION MODE SWITCHER */}
      <div className="px-4 pb-4">
        <div className="bg-[#E5E7EB] p-1 rounded-xl flex text-[14px] font-medium relative">
          <button 
            onClick={() => setCalcMode('bybit')}
            className={`flex-1 py-1.5 rounded-lg transition-all duration-200 ${calcMode === 'bybit' ? 'bg-white shadow-sm text-black' : 'text-[#999999]'}`}
          >
            Bybit P2P
          </button>
          <button 
            onClick={() => setCalcMode('exact')}
            className={`flex-1 py-1.5 rounded-lg transition-all duration-200 ${calcMode === 'exact' ? 'bg-white shadow-sm text-black' : 'text-[#999999]'}`}
          >
            Exact
          </button>
        </div>
      </div>

      {/* MAIN CONTENT AREA */}
      <div className="flex-1 px-4 pb-8 space-y-4">
        
        {/* BLOCK 1: RATES */}
        <div className="bg-white rounded-[24px] shadow-sm p-4 pt-5 relative overflow-hidden transition-all duration-300">
          <div className="grid grid-cols-2 gap-3">
            {/* Buy Rate */}
             <div className={`bg-[#F2F3F5] rounded-xl px-3 py-3 flex flex-col justify-center relative transition-all ${calcMode === 'bybit' ? 'opacity-90' : 'ring-2 ring-[#2866E0] bg-white'}`}>
                <span className="text-[11px] text-[#999999] mb-0.5 flex items-center gap-1">
                  Buy USDT 
                  {calcMode === 'bybit' && autoBuy && <span className="text-[9px] bg-gray-200 px-1 rounded text-gray-500">{autoBuy.source}</span>}
                </span>
                <input 
                   type="text" 
                   inputMode="decimal"
                   value={buyRate}
                   readOnly={calcMode === 'bybit'}
                   onChange={(e) => updateRates(e.target.value, sellRate)}
                   className={`bg-transparent text-[22px] font-semibold text-black outline-none w-full placeholder-gray-300 ${calcMode === 'bybit' ? 'cursor-default' : ''}`}
                   placeholder="0.00"
                />
                
                {/* Rate Details */}
                {buyInfo && (
                  <div className="mt-2 pt-2 border-t border-gray-200 text-[10px] space-y-0.5">
                     <div className="flex justify-between text-gray-500">
                        <span>CB Rate:</span>
                        <span>{buyInfo.cb}</span>
                     </div>
                     {/* Set Rate Removed */}
                     <div className="flex justify-between font-medium">
                        <span className="text-gray-500">Spread:</span>
                        <span className={buyInfo.diffVal > 0 ? 'text-emerald-600' : 'text-rose-500'}>
                           {buyInfo.diff}
                        </span>
                     </div>
                  </div>
                )}
             </div>

            {/* Sell Rate */}
             <div className={`bg-[#F2F3F5] rounded-xl px-3 py-3 flex flex-col justify-center relative transition-all ${calcMode === 'bybit' ? 'opacity-90' : 'ring-2 ring-[#2866E0] bg-white'}`}>
                 <span className="text-[11px] text-[#999999] mb-0.5 flex items-center gap-1">
                    Sell USDT
                    {calcMode === 'bybit' && autoSell && <span className="text-[9px] bg-gray-200 px-1 rounded text-gray-500">{autoSell.source}</span>}
                 </span>
                 <input 
                    type="text" 
                    inputMode="decimal"
                    value={sellRate}
                    readOnly={calcMode === 'bybit'}
                    onChange={(e) => updateRates(buyRate, e.target.value)}
                    className={`bg-transparent text-[22px] font-semibold text-black outline-none w-full placeholder-gray-300 ${calcMode === 'bybit' ? 'cursor-default' : ''}`}
                    placeholder="0.00"
                 />
                 
                 {/* Rate Details */}
                {sellInfo && (
                  <div className="mt-2 pt-2 border-t border-gray-200 text-[10px] space-y-0.5">
                     <div className="flex justify-between text-gray-500">
                        <span>CB Rate:</span>
                        <span>{sellInfo.cb}</span>
                     </div>
                     {/* Set Rate Removed */}
                     <div className="flex justify-between font-medium">
                        <span className="text-gray-500">Spread:</span>
                        <span className={sellInfo.diffVal > 0 ? 'text-emerald-600' : 'text-rose-500'}>
                           {sellInfo.diff}
                        </span>
                     </div>
                  </div>
                )}
             </div>
          </div>
          
          {/* CROSS RATE INFO */}
          <div className="mt-4 pt-3 border-t border-gray-100 flex flex-col gap-2">
             <div className="flex justify-between items-center text-xs text-gray-500">
                <span>CB Rate (1 {targetCurr}):</span>
                <span className="font-medium">
                  {cbCrossRate > 0 ? `${cbCrossRate.toFixed(4)} ${sourceCurr}` : '—'}
                </span>
             </div>
             <div className="flex justify-between items-center text-xs text-gray-500">
                <span>Your Rate (1 {targetCurr}):</span>
                <span className="font-medium text-gray-900">
                  {p2pCrossRate > 0 ? `${p2pCrossRate.toFixed(4)} ${sourceCurr}` : '—'}
                </span>
             </div>
             <div className="flex justify-between items-center text-xs font-medium">
                 <span className="text-gray-500">Spread:</span>
                 <span className={`${crossDiffPercent > 0 ? 'text-emerald-600' : 'text-rose-500'}`}>
                    {crossDiffPercent > 0 ? '+' : ''}{crossDiffPercent.toFixed(2)}%
                 </span>
             </div>
          </div>
        </div>

        {/* BLOCK 2: CALCULATOR */}
        <div className="bg-white rounded-[24px] shadow-sm p-4 pt-5 relative overflow-hidden">
          <div className="space-y-3">
            {/* Pay Input */}
            <div className="bg-[#F2F3F5] rounded-xl px-4 py-3 flex justify-between items-center gap-3 group focus-within:ring-2 focus-within:ring-[#2866E0] transition-all">
               <div className="flex flex-col flex-1 min-w-0">
                  <span className="text-[11px] text-[#999999] font-medium">Give</span>
                  <input 
                    type="text"
                    inputMode="decimal"
                    value={amountBuy}
                    onChange={(e) => handleBuyChange(e.target.value)}
                    className="bg-transparent text-[26px] font-semibold text-black outline-none w-full placeholder-gray-300"
                  />
               </div>
               <div className="flex items-center gap-2 shrink-0">
                    <div className="w-6 h-6 rounded-full bg-gray-200 flex items-center justify-center overflow-hidden">
                        <span className="text-[18px] pt-0.5">{getFlag(sourceCurr)}</span>
                    </div>
                    <span className="text-[17px] font-medium text-[#999999] opacity-70">{sourceCurr}</span>
               </div>
            </div>

            {/* Receive Input */}
             <div className="bg-[#F2F3F5] rounded-xl px-4 py-3 flex justify-between items-center gap-3 group focus-within:ring-2 focus-within:ring-[#2866E0] transition-all">
               <div className="flex flex-col flex-1 min-w-0">
                  <span className="text-[11px] text-[#999999] font-medium">Receive</span>
                  <input 
                    type="text"
                    inputMode="decimal"
                    value={amountSale}
                    onChange={(e) => handleSaleChange(e.target.value)}
                    className="bg-transparent text-[26px] font-semibold text-black outline-none w-full placeholder-gray-300"
                  />
               </div>
               <div className="flex items-center gap-2 shrink-0">
                    <div className="w-6 h-6 rounded-full bg-gray-200 flex items-center justify-center overflow-hidden">
                        <span className="text-[18px] pt-0.5">{getFlag(targetCurr)}</span>
                    </div>
                    <span className="text-[17px] font-medium text-[#999999] opacity-70">{targetCurr}</span>
               </div>
            </div>

            {/* USDT Input */}
            <div className="bg-[#F2F3F5] rounded-xl px-4 py-3 flex justify-between items-center gap-3 group focus-within:ring-2 focus-within:ring-[#2866E0] transition-all">
               <div className="flex flex-col flex-1 min-w-0">
                  <span className="text-[11px] text-[#999999] font-medium">Equivalent</span>
                  <input 
                    type="text"
                    inputMode="decimal"
                    value={amountUsdt}
                    onChange={(e) => handleUsdtChange(e.target.value)}
                    className="bg-transparent text-[26px] font-semibold text-black outline-none w-full placeholder-gray-300"
                  />
               </div>
               <div className="flex items-center gap-2 shrink-0">
                    <div className="w-6 h-6 rounded-full bg-teal-500/10 flex items-center justify-center overflow-hidden">
                        <span className="text-[14px] text-teal-600 font-bold">₮</span>
                    </div>
                    <span className="text-[17px] font-medium text-[#999999] opacity-70">USDT</span>
               </div>
            </div>
          </div>
        </div>
      </div>

      {/* SETTINGS MODAL */}
      {showSettings && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
           {/* Backdrop */}
           <div 
             className="absolute inset-0 bg-black/40 backdrop-blur-sm transition-opacity"
             onClick={() => setShowSettings(false)}
           ></div>
           
           {/* Modal Content */}
           <div className="bg-white w-full max-w-sm rounded-t-[24px] sm:rounded-[24px] p-6 relative z-10 animate-in slide-in-from-bottom-10 fade-in duration-200 shadow-xl max-h-[85vh] flex flex-col">
              <div className="flex justify-between items-center mb-4 flex-none">
                <h3 className="text-xl font-bold">Spread Settings</h3>
                <button 
                  onClick={() => setShowSettings(false)} 
                  className="w-8 h-8 rounded-full bg-[#F2F3F5] flex items-center justify-center text-[#999999] hover:bg-gray-200"
                >
                   <X size={20} />
                </button>
              </div>

              <div className="bg-[#F9FAFB] p-3 rounded-lg flex gap-3 text-sm text-gray-500 mb-4 flex-none">
                  <Info size={20} className="flex-shrink-0" />
                  <p className="text-xs">Added to the CB rate when Bybit P2P has no ads for the currency.</p>
               </div>

              {/* Table Header */}
              <div className="grid grid-cols-[1.5fr_1fr_1fr] gap-3 px-1 mb-2 flex-none">
                 <div className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Currency</div>
                 <div className="text-[10px] font-bold text-gray-400 uppercase tracking-wider text-center">Buy %</div>
                 <div className="text-[10px] font-bold text-gray-400 uppercase tracking-wider text-center">Sell %</div>
              </div>
              
              {/* Scrollable List */}
              <div className="overflow-y-auto pr-1 -mr-2 pb-4 space-y-2 flex-1">
                 {POPULAR_CURRENCIES.map(curr => (
                    <div key={curr.code} className="grid grid-cols-[1.5fr_1fr_1fr] gap-3 items-center bg-[#F9FAFB] p-2 rounded-xl border border-gray-100">
                       <div className="flex items-center gap-2">
                          <span className="text-xl">{curr.flag}</span>
                          <span className="font-bold text-sm text-gray-700">{curr.code}</span>
                       </div>
                       
                       <div className="relative">
                          <input 
                             type="text"
                             inputMode="decimal"
                             value={spreads[curr.code]?.buy || ''}
                             onChange={(e) => handleSpreadChange(curr.code, 'buy', e.target.value)}
                             className="w-full bg-white border border-gray-200 rounded-lg px-2 py-1.5 text-center font-medium text-sm focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none"
                             placeholder="0.0"
                          />
                       </div>

                       <div className="relative">
                          <input 
                             type="text"
                             inputMode="decimal"
                             value={spreads[curr.code]?.sell || ''}
                             onChange={(e) => handleSpreadChange(curr.code, 'sell', e.target.value)}
                             className="w-full bg-white border border-gray-200 rounded-lg px-2 py-1.5 text-center font-medium text-sm focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none"
                             placeholder="0.0"
                          />
                       </div>
                    </div>
                 ))}
              </div>

              <button 
                 onClick={() => { setShowSettings(false); }}
                 className="w-full mt-4 bg-[#2866E0] text-white font-semibold py-3.5 rounded-xl active:scale-[0.98] transition-transform flex-none shadow-lg shadow-blue-500/20"
              >
                 Save & Close
              </button>
           </div>
        </div>
      )}

    </div>
  );
};

const root = createRoot(document.getElementById('root')!);
root.render(<App />);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', async () => {
    await navigator.serviceWorker.register('./sw.js');
    const { active } = await navigator.serviceWorker.ready;
    const urls = performance.getEntriesByType('resource')
      .map((entry) => entry.name)
      .filter((url) => url.startsWith(location.origin) && !url.endsWith('/sw.js'));
    active?.postMessage({ type: 'CACHE_URLS', urls: [location.href, ...urls] });
  });
}
