const ASSETS = [
  { id: "BINANCE:BTCUSDT", label: "BTC/USDT", provider: "binance", binance: "BTCUSDT" },
  { id: "BINANCE:ETHUSDT", label: "ETH/USDT", provider: "binance", binance: "ETHUSDT" },
  { id: "OANDA:XAUUSD", label: "Gold (XAU/USD)", provider: "chart-only" },
  { id: "NASDAQ:NDX", label: "NASDAQ 100", provider: "chart-only" },
  { id: "NSE:NIFTY", label: "NIFTY 50", provider: "chart-only" }
];
const TIMEFRAMES = ["1m", "5m", "15m", "1h", "4h", "1d"];
const TF_TO_BINANCE = { "1m":"1m","5m":"5m","15m":"15m","1h":"1h","4h":"4h","1d":"1d" };

const state = { selectedAssets: new Set([ASSETS[0].id, ASSETS[1].id]), timeframes: new Set(["5m","15m","1h"]), setups: [] };

const el = (id) => document.getElementById(id);
const round = (v) => Number(v).toFixed(2);

initUI();
renderTradingView(ASSETS[0].id, "15");

function initUI() {
  el("assetList").innerHTML = ASSETS.map((a) => `
    <label class="asset-item"><input type="checkbox" ${state.selectedAssets.has(a.id) ? "checked" : ""} data-asset="${a.id}"/> ${a.label}</label>
  `).join("");

  el("timeframeList").innerHTML = TIMEFRAMES.map((tf)=>`<span class="chip ${state.timeframes.has(tf)?"active":""}" data-tf="${tf}">${tf}</span>`).join("");

  el("assetList").addEventListener("change", (e)=> {
    const id = e.target.dataset.asset; if (!id) return;
    e.target.checked ? state.selectedAssets.add(id) : state.selectedAssets.delete(id);
  });
  el("timeframeList").addEventListener("click", (e)=> {
    if (!e.target.dataset.tf) return;
    const tf = e.target.dataset.tf;
    if (state.timeframes.has(tf)) state.timeframes.delete(tf); else state.timeframes.add(tf);
    e.target.classList.toggle("active");
  });
  el("scanBtn").addEventListener("click", scanMarkets);
  el("alertBtn").addEventListener("click", enableAlerts);
}

async function scanMarkets() {
  setStatus("Scanning...");
  const selected = ASSETS.filter((a) => state.selectedAssets.has(a.id));
  const setups = [];
  for (const asset of selected) {
    if (asset.provider !== "binance") continue;
    for (const tf of state.timeframes) {
      const klines = await fetchBinanceKlines(asset.binance, TF_TO_BINANCE[tf], 220);
      const setup = analyze(asset, tf, klines);
      if (setup && setup.confidence >= 65) setups.push(setup);
    }
  }
  state.setups = setups.sort((a,b)=>b.confidence-a.confidence);
  renderSetups();
  if (state.setups[0]) {
    renderTradingView(state.setups[0].symbolId, tvInterval(state.setups[0].timeframe));
    drawOverlay(state.setups[0]);
    notifyIfStrong(state.setups[0]);
  }
  setStatus(`Scan complete • ${state.setups.length} setups`);
}

async function fetchBinanceKlines(symbol, interval, limit) {
  const url = `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;
  const res = await fetch(url);
  const data = await res.json();
  return data.map(k => ({ o:+k[1], h:+k[2], l:+k[3], c:+k[4], v:+k[5] }));
}

function analyze(asset, timeframe, candles) {
  if (!candles || candles.length < 120) return null;
  const closes = candles.map(c=>c.c), highs = candles.map(c=>c.h), lows = candles.map(c=>c.l), vols = candles.map(c=>c.v);
  const p = closes.at(-1), pPrev = closes.at(-2);
  const ema20 = ema(closes,20), ema50 = ema(closes,50), r = rsi(closes,14), m = macd(closes);
  const recentHigh = Math.max(...highs.slice(-30)), recentLow = Math.min(...lows.slice(-30));
  const avgVol = avg(vols.slice(-20)), volNow = vols.at(-1);

  let score = 50; const reasons=[]; let side="NEUTRAL";
  if (ema20 > ema50 && p > ema20) { score += 12; reasons.push("Trend following bullish (EMA20 > EMA50)"); side="BUY"; }
  if (ema20 < ema50 && p < ema20) { score += 12; reasons.push("Trend following bearish (EMA20 < EMA50)"); side="SELL"; }
  if (p > recentHigh * 0.998) { score += 10; reasons.push("Breakout near resistance"); }
  if (p < recentLow * 1.002) { score += 10; reasons.push("Breakdown near support"); }
  if (r > 52 && r < 72) { score += 8; reasons.push("RSI momentum confirmation"); }
  if (r < 48 && r > 28) { score += 8; reasons.push("RSI bearish momentum confirmation"); }
  if (m.hist > 0 && m.signal < m.macd) { score += 7; reasons.push("MACD bullish expansion"); }
  if (m.hist < 0 && m.signal > m.macd) { score += 7; reasons.push("MACD bearish expansion"); }
  if (volNow > avgVol * 1.4) { score += 10; reasons.push("Volume expansion supports move"); }
  if (Math.abs(p - recentHigh) / p < 0.006 || Math.abs(p - recentLow) / p < 0.006) { score += 6; reasons.push("Smart-money liquidity zone proximity"); }

  const rr = 2.2;
  const atr = averageTrueRange(candles.slice(-14));
  if (side === "NEUTRAL") return null;
  const entry = p;
  const stop = side === "BUY" ? entry - atr * 1.2 : entry + atr * 1.2;
  const take = side === "BUY" ? entry + (entry - stop) * rr : entry - (stop - entry) * rr;

  const perf = JSON.parse(localStorage.getItem("strategyPerf") || "{}");
  const bias = perf[side] ? Math.max(-6, Math.min(6, perf[side])) : 0;
  score = Math.max(0, Math.min(99, Math.round(score + bias)));

  return {
    symbolId: asset.id, asset: asset.label, timeframe, side, confidence: score,
    entry, stop, take, rr, reasons,
    strategy: "Multi-factor confluence (trend + S/R breakout + momentum + volume + liquidity)",
    risk: "News shocks, sudden liquidity sweeps, and correlation with broader risk sentiment can invalidate this setup quickly."
  };
}

function renderSetups() {
  const target = el("suggestions");
  if (!state.setups.length) { target.innerHTML = `<p class='muted'>No high-quality setups yet. Try more assets/timeframes.</p>`; return; }
  target.innerHTML = state.setups.map((s, i)=>`
    <article class="setup-card" data-i="${i}">
      <h4>${s.asset} • ${s.timeframe} • <span class="${s.side === "BUY" ? "buy":"sell"}">${s.side}</span></h4>
      <div class="row">
        <div class="kpi">Entry: ${round(s.entry)}</div><div class="kpi">Stop: ${round(s.stop)}</div>
        <div class="kpi">Take Profit: ${round(s.take)}</div><div class="kpi">R:R ${s.rr}:1</div>
        <div class="kpi">Confidence: ${s.confidence}%</div><div class="kpi">Strategy: Confluence</div>
      </div>
      <p class="small"><strong>Why:</strong> ${s.reasons.join(" • ")}</p>
      <p class="small"><strong>Market reasoning:</strong> ${s.strategy}</p>
      <p class="small"><strong>Risk factors:</strong> ${s.risk}</p>
      <p class="small"><strong>Beginner note:</strong> Entry is near current price, stop goes beyond invalidation, take-profit targets ~${s.rr}x risk.</p>
      <button class="ghost" data-action="win" data-side="${s.side}">Mark Win</button>
      <button class="ghost" data-action="loss" data-side="${s.side}">Mark Loss</button>
    </article>
  `).join("");

  target.querySelectorAll(".setup-card").forEach((card) => card.addEventListener("click", (e) => {
    const idx = Number(card.dataset.i); const s = state.setups[idx];
    renderTradingView(s.symbolId, tvInterval(s.timeframe)); drawOverlay(s);
    if (e.target.dataset.action) updatePerformance(e.target.dataset.side, e.target.dataset.action === "win" ? 1 : -1);
  }));
  refreshPerf();
}

function renderTradingView(symbol, interval) {
  el("tvChart").innerHTML = "";
  new TradingView.widget({
    autosize: true, symbol, interval, timezone: "Etc/UTC", theme: "dark", style: "1",
    locale: "en", container_id: "tvChart", hide_top_toolbar: false, allow_symbol_change: true
  });
}

function drawOverlay(s) {
  const c = el("overlay"), ctx = c.getContext("2d");
  ctx.clearRect(0,0,c.width,c.height);
  const lines = [
    { y: 140, text: `Take Profit ${round(s.take)}`, color: "#2bd88f" },
    { y: 250, text: `Entry ${round(s.entry)}`, color: "#56a3ff" },
    { y: 360, text: `Stop Loss ${round(s.stop)}`, color: "#ff5c76" }
  ];
  lines.forEach((line) => {
    ctx.strokeStyle = line.color; ctx.lineWidth = 2; ctx.setLineDash([8,8]);
    ctx.beginPath(); ctx.moveTo(40, line.y); ctx.lineTo(c.width-40, line.y); ctx.stroke();
    ctx.fillStyle = line.color; ctx.font = "16px Inter"; ctx.fillText(line.text, 45, line.y - 8);
  });
  ctx.setLineDash([]);
}

function enableAlerts() {
  if (!("Notification" in window)) return alert("Browser notifications not supported.");
  Notification.requestPermission().then((p)=> alert(`Alerts ${p === "granted" ? "enabled" : "not enabled"}`));
}
function notifyIfStrong(s) {
  if (Notification.permission !== "granted" || s.confidence < 80) return;
  new Notification(`Strong setup: ${s.asset} ${s.side}`, { body: `${s.timeframe} • Confidence ${s.confidence}% • RR ${s.rr}:1` });
  const audio = new Audio("data:audio/wav;base64,UklGRoQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YWAAAAA=");
  audio.play().catch(()=>{});
}

function setStatus(t){ el("status").textContent=t; }
function tvInterval(tf){ return tf === "1d" ? "D" : tf.replace("m","").replace("h","60"); }
function avg(a){ return a.reduce((x,y)=>x+y,0)/a.length; }
function ema(arr, period){ const k=2/(period+1); let v=arr.slice(0,period).reduce((x,y)=>x+y,0)/period; for(let i=period;i<arr.length;i++) v=arr[i]*k + v*(1-k); return v; }
function rsi(arr, period){ let gains=0, losses=0; for(let i=arr.length-period;i<arr.length;i++){ const d=arr[i]-arr[i-1]; if(d>=0) gains+=d; else losses-=d; } const rs=(gains/period)/((losses/period)||1e-9); return 100-100/(1+rs); }
function macd(arr){ const fast=ema(arr,12), slow=ema(arr,26); const macd=fast-slow; const signal=macd*0.85; return { macd, signal, hist: macd-signal }; }
function averageTrueRange(c){ const trs=[]; for(let i=1;i<c.length;i++){ trs.push(Math.max(c[i].h-c[i].l, Math.abs(c[i].h-c[i-1].c), Math.abs(c[i].l-c[i-1].c))); } return avg(trs); }
function updatePerformance(side, delta){ const perf = JSON.parse(localStorage.getItem("strategyPerf")||"{}"); perf[side]=(perf[side]||0)+delta; localStorage.setItem("strategyPerf", JSON.stringify(perf)); refreshPerf(); }
function refreshPerf(){ const p=JSON.parse(localStorage.getItem("strategyPerf")||"{}"); el("performance").textContent=`Bias BUY: ${p.BUY||0}, SELL: ${p.SELL||0} (used for confidence calibration)`; }
refreshPerf();
