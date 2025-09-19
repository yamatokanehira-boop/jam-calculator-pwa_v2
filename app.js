/* Jam Calculator PWA - 40°/pH<=3.7 edition - v2025.09.19 */
const APP_VERSION = '2025-09-19';
const CACHE_BUST = '?v=' + APP_VERSION;

/* ---- PWA registration ---- */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('service-worker.js' + CACHE_BUST).catch(console.error);
  });
}

/* ---- Presets (IHかくはん鍋 〜15kg前提の目安) ----
  brixGuess: 入力が空のときの糖度目安(°)
  phGuess:   入力が空のときのpH目安
  evapBase:  煮詰めによる蒸発率の基準（果物重量に対して）。ペクチンで自動減衰
  cookBaseMin: ~5kgバッチ時の基準加熱分数（かくはん鍋）
*/
const PRESETS = {
  strawberry:{ name:'イチゴ',     brixGuess:10.0, phGuess:3.5, evapBase:0.12, cookBaseMin:18 },
  blueberry: { name:'ブルーベリー', brixGuess:12.5, phGuess:3.3, evapBase:0.11, cookBaseMin:16 },
  raspberry: { name:'ラズベリー',   brixGuess:10.0, phGuess:3.3, evapBase:0.11, cookBaseMin:14 },
  apple:     { name:'りんご',       brixGuess:13.0, phGuess:3.5, evapBase:0.10, cookBaseMin:12 },
  peach:     { name:'もも',         brixGuess:12.0, phGuess:3.7, evapBase:0.13, cookBaseMin:20 },
  sumomo:    { name:'すもも',       brixGuess:12.0, phGuess:3.2, evapBase:0.11, cookBaseMin:16 },
  lafrance:  { name:'ラ・フランス', brixGuess:14.0, phGuess:3.7, evapBase:0.12, cookBaseMin:18 },
};

const TARGET_BRIX = 40.0;   // 目標糖度 40°
const TARGET_PH   = 3.7;    // 目標 pH ≤ 3.7

// DOM
const dom = {
  fruit: document.getElementById('fruit'),
  kg: document.getElementById('kg'),
  brix: document.getElementById('brix'),
  ph: document.getElementById('ph'),
  calcBtn: document.getElementById('calcBtn'),
  printBtn: document.getElementById('printBtn'),
  shareBtn: document.getElementById('shareBtn'),
  results: document.getElementById('results')
};

// init defaults
applyFruitDefaults();
dom.fruit.addEventListener('change', applyFruitDefaults);
dom.calcBtn.addEventListener('click', onCalc);
dom.printBtn.addEventListener('click', () => window.print());
dom.shareBtn.addEventListener('click', onShare);
dom.kg.addEventListener('keydown', e=>{ if(e.key==='Enter') onCalc(); });

function applyFruitDefaults(){
  const fkey = dom.fruit.value;
  const p = PRESETS[fkey];
  if (!dom.brix.value) dom.brix.value = p.brixGuess;
  if (!dom.ph.value) dom.ph.value = p.phGuess;
}

function onShare(){
  const text = document.getElementById('results')?.innerText || 'フルーツジャム計算結果';
  if (navigator.share) navigator.share({ title: 'ジャム計算（40°/pH≤3.7）', text, url: location.href }).catch(()=>{});
  else navigator.clipboard.writeText(text).then(()=>alert('結果をコピーしました'));
}

/* 主要ロジック
  与えられた果物正味重量(kg)=Wk、糖度=Bf(%)、pH=pf、
  ペクチン率=pp(% of Wk)。蒸発率はペクチン率で軽減。
  目標: 最終糖度 40°、最終 pH ≤ 3.7。
  未知：加糖量 S(g)、レモン果汁 L(ml)目安、煮詰め時間 t(min)。
  モデル：
   - 果物糖量 = Wg * (Bf/100)  (Wg = Wk*1000)
   - 蒸発量 = Wg * evapFactor   （pp=2%→-0.04, 1%→-0.02, 0.5%→±0）
   - 最終質量 Wf = Wg + S - 蒸発 + L(≒L g)
   - 目標糖度: (果物糖量 + S) / Wf = 0.40  → S を解く
   - pH調整: piecewiseで L を推定（ml/kg）
   - 煮詰め時間: 鍋容量・バッチ規模と pp で短縮
*/
function onCalc(){
  const fkey = dom.fruit.value;
  const preset = PRESETS[fkey];

  const Wk = num(dom.kg.value);
  const Bf = num(dom.brix.value);
  const pf = num(dom.ph.value);
  const pectinPct = getSelectedPectinPct(); // 0.5 / 1.0 / 2.0

  if (!isFinite(Wk) || Wk<=0 || !isFinite(Bf) || Bf<=0 || !isFinite(pf) || pf<=0){
    alert('正味重量(kg)・糖度(Brix)・pHを正しく入力してください'); return;
  }

  const Wg = Wk * 1000;                    // g
  const fruitSugar = Wg * (Bf/100.0);      // g
  // 蒸発率：基準からペクチンで軽減。上下限 6%〜18%
  let evapFactor = preset.evapBase;
  if (pectinPct >= 2.0) evapFactor -= 0.04;
  else if (pectinPct >= 1.0) evapFactor -= 0.02;
  evapFactor = clamp(evapFactor, 0.06, 0.18);
  const evap = Math.round(Wg * evapFactor);

  // pH調整：レモン果汁(=約1g/ml)の目安（ml/kg）
  const lemonPerKg = estimateLemonPerKg(pf, TARGET_PH);
  const L = Math.round(lemonPerKg * Wk);   // ml ≒ g

  // 目標糖度 40° にするための加糖量 S (g)
  // (fruitSugar + S) / (Wg + S - evap + L) = 0.40
  //  → 0.60 S = 0.40(Wg - evap) - fruitSugar + 0.40L
  const numer = 0.40*(Wg - evap) - fruitSugar + 0.40*L;
  let S = Math.ceil(numer / 0.60);
  if (S < 0) S = 0;

  // ペクチン量（g）
  const pectinG = Math.round(Wg * (pectinPct/100.0));

  // 最終質量・最終糖度の再確認
  const Wfinal = Wg + S - evap + L;
  const finalBrix = 100 * (fruitSugar + S) / Wfinal;

  // おおよその煮詰め時間（IHかくはん鍋 〜15kg）
  const cookMin = estimateCookMinutes(Wk, preset.cookBaseMin, pectinPct);

  render({
    fruitName: preset.name,
    Wk, Bf, pf,
    targetBrix: TARGET_BRIX,
    targetPh: TARGET_PH,
    pectinPct, pectinG,
    evapFactor, evap,
    lemonPerKg, L,
    sugarNeeded: S,
    Wfinal, finalBrix,
    cookMin
  });
}

function getSelectedPectinPct(){
  const v = document.querySelector('input[name="pectin"]:checked')?.value || '1.0';
  return parseFloat(v);
}

// pH調整（目安）：pHを3.7以下に落とすためのレモン果汁 ml/kg（経験則）
function estimateLemonPerKg(pHnow, pHtarget){
  if (pHnow <= pHtarget) return 5;       // ほぼ不要、風味付け程度
  if (pHnow <= 3.9) return 12;           // 3.8〜3.9 → 少量
  if (pHnow <= 4.1) return 18;           // 4.0〜4.1
  if (pHnow <= 4.3) return 25;           // 4.2〜4.3
  return 32;                              // 4.4 以上は多めに
}

// バッチ規模・ペクチン率で時短（目安）。下限8分/上限40分。
function estimateCookMinutes(Wk, baseMin, pectinPct){
  // バッチ規模（5kg基準、最大15kg）で ±20% 程度
  const sizeFactor = clamp(0.8 + (Wk-5)*0.05, 0.7, 1.2);
  // ペクチンで短縮：2%→0.7倍、1%→0.85倍、0.5%→1.0倍
  let pectinFactor = 1.0;
  if (pectinPct >= 2.0) pectinFactor = 0.70;
  else if (pectinPct >= 1.0) pectinFactor = 0.85;
  const min = Math.round(baseMin * sizeFactor * pectinFactor);
  return clamp(min, 8, 40);
}

function render(d){
  const lines = [];
  lines.push(`<div class="big">${d.fruitName} の計算結果</div>`);
  lines.push(`<div>果物の正味重量: <span class="mono">${fmt(d.Wk)} kg</span>（= ${fmt(d.Wk*1000)} g）</div>`);
  lines.push(`<div>入力糖度(Brix): <span class="mono">${fmt(d.Bf,1)} °</span> / 入力pH: <span class="mono">${fmt(d.pf,1)}</span></div>`);
  lines.push(`<div>目標: 糖度 <b>${d.targetBrix}°</b>・pH <b>≤${d.targetPh}</b></div>`);
  lines.push(`<hr>`);

  lines.push(`<div>推奨グラニュー糖: <span class="mono" style="font-weight:700">${fmt(d.sugarNeeded)} g</span></div>`);
  lines.push(`<div>レモン果汁 目安: <span class="mono">${fmt(d.L)} ml</span>（${fmt(d.lemonPerKg)} ml/kg）</div>`);
  lines.push(`<div>ペクチン: <span class="mono">${fmt(d.pectinG)} g</span>（${d.pectinPct}%）</div>`);
  lines.push(`<div>想定蒸発量: <span class="mono">-${fmt(d.evap)} g</span>（蒸発率 ${Math.round(d.evapFactor*100)}%）</div>`);
  lines.push(`<div>仕上がり量の目安: <span class="mono">${fmt(d.Wfinal)} g</span>（最終糖度 ≈ <span class="mono">${fmt(d.finalBrix,1)}°</span>）</div>`);
  lines.push(`<div>煮詰め時間 目安: <span class="mono">${d.cookMin} 分</span>（IHかくはん鍋）</div>`);

  lines.push(`<hr>`);
  lines.push(`<div class="big">手順（要点）</div>`);
  lines.push(`<ul class="steps">
    <li>【下準備】果物 ${fmt(d.Wk)}kg を計量。ペクチン ${fmt(d.pectinG)}g を砂糖の一部と良く混合。</li>
    <li>【加熱開始】果物＋砂糖（合計 ${fmt(d.sugarNeeded)}g）＋レモン果汁 ${fmt(d.L)}ml を鍋へ。中～強で加熱、撹拌。</li>
    <li>【煮詰め】目安 ${d.cookMin}分。かくはんしながらアク取り。粘度が上がるので焦げ注意。</li>
    <li>【ジェルテスト】冷凍皿テスト／105℃付近で硬さ確認。狙いが薄い場合は微調整で砂糖/煮詰めを追加。</li>
    <li>【瓶詰め】熱いうちに清潔な瓶へ。保存は冷蔵。長期は減菌・脱気等の手順に従う。</li>
  </ul>`);
  lines.push(`<div class="hint">※ 数値は目安です。実測Brix/pH、鍋の形状・蒸発条件により調整してください。</div>`);
  dom.results.innerHTML = lines.join('\n');
}

function num(v){ return parseFloat(String(v).replace(',', '.')); }
function fmt(n, digits=0){
  const x = (typeof n === 'number') ? n : Number(n);
  return x.toLocaleString('ja-JP', { maximumFractionDigits: digits, minimumFractionDigits: digits });
}
function clamp(n,min,max){ return Math.max(min, Math.min(max, n)); }
