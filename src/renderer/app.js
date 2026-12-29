/* ExileVault v3.0 — Complete Renderer Controller */

const api = window.exileVault;

const state = {
  settings: {},
  watchlist: [],
  activeOrders: [],
  trades: [],
  journalMode: 'real', // 'real' | 'paper' | 'all'
  dumpItems: [], // { apiId, name, iconUrl, qty, unitEx, unitDiv, bestSellText }
  leagues: [],
  market: null,
  arbLoops: [],
  goldPlan: null,
  selectedLoopId: null,
  selectedCategories: new Set(),
  bridges: { direct: null, bridges: [] },
  recipes: [],
  standardComp: [],
  standardLoaded: false,
  spreads: { crossSpreads: [], marketMaking: [] },
  momentum: [],
  momentumLoaded: false,
  selectedMarketItem: null,
  chartMode: '48h', // '48h' | 'heatmap'
  companionSession: null,
  ocr: { img: null, crop: null, dragging: false, startX: 0, startY: 0 },
  alertedIds: new Set(),
  autoRefreshTimer: null,
  clockTimer: null,
};

// ==================== FORMATTERS ====================
function fmtNum(n, dec = 2) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '0';
  if (Math.abs(num) >= 1000000) return `${(num / 1000000).toFixed(2)}M`;
  if (Math.abs(num) >= 10000) return `${(num / 1000).toFixed(1)}k`;
  if (Math.abs(num) >= 100) return num.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
  return num.toLocaleString('pt-BR', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

function fmtExact(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '0';
  if (num >= 100) return Math.round(num).toString();
  if (num >= 10) return Number(num.toFixed(1)).toString();
  if (num >= 1) return Number(num.toFixed(2)).toString();
  return Number(num.toFixed(3)).toString();
}

function fmtGold(g) {
  const num = Math.round(Number(g) || 0);
  if (num >= 1000000) return `${(num / 1000000).toFixed(2)}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
  return num.toLocaleString('pt-BR');
}

function escHtml(str) {
  return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function iconImg(url, cls = 'curr-icon') {
  return url ? `<img src="${escHtml(url)}" class="${cls}" alt="" loading="lazy" />` : '';
}

function shortCurrName(name) {
  return (name || '').replace(' Orb', '').replace('Orb of ', '').replace('Omen of ', 'Omen: ').replace("Gemcutter's Prism", 'GCP');
}

let toastTimer = null;
function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2800);
}

function playAlertBeep() {
  if (!state.settings.soundAlerts) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(1320, ctx.currentTime + 0.16);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.36);
  } catch { /* ignore */ }
}

// ==================== INIT ====================
async function init() {
  const saved = await api.getState();
  hydrateFromState(saved);
  bindEvents();
  renderJournal();
  renderDumpTab();
  renderOnboarding();
  loadClientLogStatus();

  try {
    const { leagues } = await api.getLeagues(false);
    state.leagues = leagues;
    renderLeagueDropdown();
    await loadMarket(false);
  } catch (err) {
    document.getElementById('lastUpdateText').textContent = 'Erro API';
    showToast(`Erro ao conectar API: ${err.message}`);
  }

  startAutoRefresh();
  startSnapshotClock();
}

function hydrateFromState(saved) {
  state.settings = saved.settings || {};
  state.watchlist = saved.watchlist || [];
  state.trades = saved.trades || [];
  state.ocr.crop = state.settings.ocrCropBox || null;
  applySettingsToInputs();
}

function applySettingsToInputs() {
  const s = state.settings;
  document.documentElement.setAttribute('data-theme', s.theme || 'obsidian');
  document.getElementById('cfgTheme').value = s.theme || 'obsidian';
  document.getElementById('cfgUiScale').value = String(s.uiScale ?? 1);
  document.getElementById('cfgFocusAutoHide').checked = Boolean(s.focusAutoHide);

  document.getElementById('opacitySlider').value = Math.round((s.opacity ?? 0.94) * 100);
  document.getElementById('arbBaseCurrency').value = s.baseCurrency || 'divine';
  document.getElementById('arbCapital').value = s.capital ?? 10;
  document.getElementById('arbGoldBudget').value = s.goldBudget ?? 250000;
  document.getElementById('gbGoldPerHour').value = s.goldFarmPerHour ?? 250000;
  document.getElementById('arbMaxHops').value = String(s.maxHops ?? 3);
  document.getElementById('arbMinVol').value = s.minVolumeEx ?? 3000;
  document.getElementById('arbSlippage').value = s.slippagePctPerHop ?? 0.25;
  document.getElementById('arbGoldCostEx').value = s.goldValueExPer10k ?? 0;
  document.getElementById('chkClipboardWatch').checked = s.clipboardWatch !== false;
  document.getElementById('chkDumpAutoAdd').checked = s.clipboardDumpAutoAdd !== false;
  document.getElementById('chkSoundAlerts').checked = s.soundAlerts !== false;
  document.getElementById('jGoalInput').value = s.divineGoal ?? 100;

  const hk = s.hotkeys || {};
  document.getElementById('cfgHkToggle').value = hk.toggleOverlay || 'Alt+Q';
  document.getElementById('cfgHkMini').value = hk.toggleMini || 'Alt+W';
  document.getElementById('cfgHkClick').value = hk.toggleClickThrough || 'Alt+E';
  document.getElementById('cfgHkClip').value = hk.inspectClipboard || 'Alt+D';
  document.getElementById('cfgHkOcr').value = hk.ocrCapture || 'Alt+S';
  updateHotkeyLabels(hk);

  const al = s.alerts || {};
  document.getElementById('cfgDesktopNotif').checked = al.desktopNotifications !== false;
  document.getElementById('cfgNotifyHighArb').checked = Boolean(al.notifyHighScoreArb);
  document.getElementById('cfgDiscordWebhook').value = al.discordWebhook || '';
  document.getElementById('cfgTgToken').value = al.telegramBotToken || '';
  document.getElementById('cfgTgChatId').value = al.telegramChatId || '';
}

function updateHotkeyLabels(hk) {
  document.getElementById('hkLblToggle').textContent = hk.toggleOverlay || 'Alt+Q';
  document.getElementById('hkLblMini').textContent = hk.toggleMini || 'Alt+W';
  document.getElementById('hkLblClick').textContent = hk.toggleClickThrough || 'Alt+E';
  document.getElementById('hkLblClip').textContent = hk.inspectClipboard || 'Alt+D';
  document.getElementById('hkLblOcr').textContent = hk.ocrCapture || 'Alt+S';
  document.getElementById('ctHotkeyHint').textContent = hk.toggleClickThrough || 'Alt+E';
}

// ==================== ONBOARDING (#13) ====================
const ONB_DEFS = [
  { key: 'setBudget', label: '1. Definir Capital & Gold' },
  { key: 'usedPreset', label: '2. Testar um Preset' },
  { key: 'openedCompanion', label: '3. Abrir Cartão Flutuante' },
  { key: 'usedInspectorOrOcr', label: '4. Usar Ctrl+C ou OCR' },
  { key: 'loggedTrade', label: '5. Registrar 1º Lucro' },
];

function markOnboardingStep(key) {
  const onb = state.settings.onboarding || { dismissed: false, steps: {} };
  if (onb.steps?.[key]) return;
  onb.steps = { ...(onb.steps || {}), [key]: true };
  state.settings.onboarding = onb;
  api.updateSettings({ onboarding: { steps: { [key]: true } } });
  renderOnboarding();
}

function renderOnboarding() {
  const onb = state.settings.onboarding || { dismissed: false, steps: {} };
  const steps = onb.steps || {};
  const doneCount = ONB_DEFS.filter((d) => steps[d.key]).length;
  document.getElementById('onbProgressMini').textContent = `${doneCount}/5`;
  document.getElementById('onbProgressLabel').textContent = `${doneCount}/5`;

  const banner = document.getElementById('onboardingBanner');
  banner.classList.toggle('hidden', Boolean(onb.dismissed) || doneCount === 5);

  document.getElementById('onbStepsList').innerHTML = ONB_DEFS.map(
    (d) => `<span class="onb-pill ${steps[d.key] ? 'done' : ''}">${steps[d.key] ? '✓ ' : '○ '}${escHtml(d.label)}</span>`
  ).join('');
}

function renderLeagueDropdown() {
  const sel = document.getElementById('leagueSelect');
  sel.innerHTML = '';
  const active = state.settings.league || state.leagues.find((l) => l.isCurrent)?.name || 'Standard';
  for (const l of state.leagues) {
    const opt = document.createElement('option');
    opt.value = l.name;
    opt.textContent = `${l.isCurrent ? '★ ' : ''}${l.name}`;
    if (l.name === active) opt.selected = true;
    sel.appendChild(opt);
  }
}

function startSnapshotClock() {
  if (state.clockTimer) clearInterval(state.clockTimer);
  const update = () => {
    const el = document.getElementById('snapshotClock');
    const epoch = state.market?.snapshotEpoch;
    if (!epoch) { el.textContent = '⏱ Snap: —'; return; }
    const elapsedMin = Math.max(0, Math.floor((Date.now() - epoch * 1000) / 60000));
    const nextInMin = Math.max(0, 60 - (elapsedMin % 60));
    el.textContent = `⏱ Snap: há ${elapsedMin}m • Próx: ~${nextInMin}m`;
  };
  update();
  state.clockTimer = setInterval(update, 15000);
}

function renderApiHealth(health) {
  const box = document.getElementById('apiHealthBox');
  if (!health) return;
  const fmtProv = (name, h) => {
    const badge = h.status === 'ok' ? '<b class="text-green">ONLINE</b>' : h.status === 'error' ? '<b class="text-red">ERRO</b>' : '<span class="text-dim">Aguardando</span>';
    return `<b>${name}:</b> ${badge} (${h.latencyMs || 0}ms)${h.lastError ? ` <span class="text-red">• ${escHtml(h.lastError)}</span>` : ''}`;
  };
  box.innerHTML = `${fmtProv('poe2scout', health.poe2scout)}<br/>${fmtProv('poe.ninja', health.poeNinja)}${health.usingFallback ? '<br/><b class="text-amber">⚠️ Operando em Modo Fallback (poe.ninja)</b>' : ''}`;
  document.getElementById('fallbackBadge').classList.toggle('hidden', !health.usingFallback);
}

async function loadMarket(forceRefresh = false) {
  const btn = document.getElementById('btnRefresh');
  const txt = document.getElementById('lastUpdateText');
  btn.disabled = true;
  txt.textContent = 'Atualizando...';

  try {
    const leagueName = document.getElementById('leagueSelect').value || state.settings.league || undefined;
    const market = await api.refreshMarket({ leagueName, forceRefresh });
    state.market = market;

    renderApiHealth(market.health);

    document.getElementById('hdrDivEx').textContent = fmtNum(market.divinePriceEx, 1);
    document.getElementById('hdrDivChaos').textContent = fmtNum(market.chaosPerDivine, 2);
    document.getElementById('hdrChaosEx').textContent = fmtNum(market.chaosPriceEx, 2);
    document.getElementById('miniDivEx').textContent = fmtNum(market.divinePriceEx, 1);
    document.getElementById('miniDivChaos').textContent = fmtNum(market.chaosPerDivine, 1);

    const timeStr = new Date(market.fetchedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    txt.textContent = `Ao vivo ${timeStr}`;
    document.getElementById('marketMetaStats').textContent = `${market.pairCount.toLocaleString('pt-BR')} pares • ${market.itemCount} itens`;

    populateCategories();
    populateItemDropdowns();

    await Promise.all([
      runArbitrageScan(),
      runBridgeScan(),
      runRecipeScan(),
      runSpreadScan(),
      refreshActiveOrders(),
      renderMarketList(),
    ]);

    recalcGoldBalance();
    checkWatchlistAlerts();
    renderWatchlist();
    renderGoldOverridesList();
    if (forceRefresh) showToast(`Cotações de ${market.leagueName} atualizadas!`);
  } catch (err) {
    txt.textContent = 'Falha (Tentar)';
    showToast(`Erro: ${err.message}`);
  } finally {
    btn.disabled = false;
  }
}

function startAutoRefresh() {
  if (state.autoRefreshTimer) clearInterval(state.autoRefreshTimer);
  const mins = Math.max(2, Number(state.settings.autoRefreshMinutes) || 3);
  state.autoRefreshTimer = setInterval(() => loadMarket(false), mins * 60 * 1000);
}

// ==================== CATEGORIES & DROPDOWNS ====================
function populateCategories() {
  const cats = state.market?.categories || [];
  const pillsWrap = document.getElementById('arbCategoryPills');
  const marketCatSel = document.getElementById('marketCatFilter');

  const featured = [
    { id: 'all', label: 'Todas' }, { id: 'currency', label: 'Currency' }, { id: 'ritual', label: 'Omens' },
    { id: 'essences', label: 'Essences' }, { id: 'ultimatum', label: 'Soul Cores' }, { id: 'fragments', label: 'Fragments' },
    { id: 'delirium', label: 'Delirium' }, { id: 'lineagesupportgems', label: 'Lineage Gems' }, { id: 'breach', label: 'Breach' }, { id: 'runes', label: 'Runes' },
  ];

  pillsWrap.innerHTML = featured.map((c) => {
    const active = c.id === 'all' ? state.selectedCategories.size === 0 : state.selectedCategories.has(c.id);
    return `<button class="cat-pill ${active ? 'active' : ''}" data-cat="${c.id}">${escHtml(c.label)}</button>`;
  }).join('');

  pillsWrap.querySelectorAll('.cat-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cat = btn.dataset.cat;
      if (cat === 'all') state.selectedCategories.clear();
      else if (state.selectedCategories.has(cat)) state.selectedCategories.delete(cat);
      else state.selectedCategories.add(cat);
      populateCategories();
      runArbitrageScan();
    });
  });

  const prevVal = marketCatSel.value || 'all';
  marketCatSel.innerHTML = '<option value="all">Todas Categorias</option>';
  for (const c of cats) {
    const opt = document.createElement('option');
    opt.value = c.id;
    opt.textContent = c.label;
    if (c.id === prevVal) opt.selected = true;
    marketCatSel.appendChild(opt);
  }
}

function populateItemDropdowns() {
  const sorted = [...(state.market?.items || [])].sort((a, b) => b.totalVolumeEx - a.totalVolumeEx).slice(0, 160);
  const optsHtml = sorted.map((it) => `<option value="${escHtml(it.apiId)}">${escHtml(it.text)} (${fmtNum(it.priceEx, 1)} Ex)</option>`).join('');

  for (const selId of ['calcItemSelect', 'ordItemSelect', 'cfgGoldItemSelect']) {
    const sel = document.getElementById(selId);
    const prev = sel.value;
    sel.innerHTML = optsHtml;
    if (prev && sorted.some((i) => i.apiId === prev)) sel.value = prev;
    else {
      const def = sorted.find((i) => i.apiId === 'omen-of-light') || sorted.find((i) => i.apiId === 'annul') || sorted[0];
      if (def) sel.value = def.apiId;
    }
  }
  onCalcItemChanged(true);
}

// ==================== TAB 1: ARBITRAGE ====================
function applyStrategyPreset(presetKey) {
  markOnboardingStep('usedPreset');
  document.querySelectorAll('.preset-btn').forEach((b) => b.classList.toggle('active', b.dataset.preset === presetKey));
  state.selectedCategories.clear();

  if (presetKey === 'safe') {
    document.getElementById('arbMaxHops').value = '3';
    document.getElementById('arbMinVol').value = '25000';
    document.getElementById('arbSlippage').value = '0.35';
    document.getElementById('arbGoldCostEx').value = '0';
    document.getElementById('arbSortBy').value = 'score';
  } else if (presetKey === 'balanced') {
    document.getElementById('arbMaxHops').value = '3';
    document.getElementById('arbMinVol').value = '3000';
    document.getElementById('arbSlippage').value = '0.25';
    document.getElementById('arbGoldCostEx').value = '0';
    document.getElementById('arbSortBy').value = 'score';
  } else if (presetKey === 'lowgold') {
    document.getElementById('arbMaxHops').value = '3';
    document.getElementById('arbMinVol').value = '3000';
    document.getElementById('arbSlippage').value = '0.25';
    document.getElementById('arbGoldCostEx').value = '15';
    document.getElementById('arbSortBy').value = 'goldEfficiency';
  } else if (presetKey === 'highprofit') {
    document.getElementById('arbMaxHops').value = '4';
    document.getElementById('arbMinVol').value = '1500';
    document.getElementById('arbSlippage').value = '0.25';
    document.getElementById('arbGoldCostEx').value = '0';
    document.getElementById('arbSortBy').value = 'profitEx';
    ['currency', 'ritual', 'essences', 'ultimatum', 'delirium'].forEach((c) => state.selectedCategories.add(c));
  }

  populateCategories();
  runArbitrageScan();
}

async function runArbitrageScan() {
  if (!state.market) return;
  const opts = {
    baseCurrency: document.getElementById('arbBaseCurrency').value,
    capital: Number(document.getElementById('arbCapital').value) || 10,
    goldBudget: Number(document.getElementById('arbGoldBudget').value) || 250000,
    maxHops: Number(document.getElementById('arbMaxHops').value) || 3,
    minVolumeEx: Number(document.getElementById('arbMinVol').value) || 0,
    minStockEx: Math.round((Number(document.getElementById('arbMinVol').value) || 0) * 0.25),
    slippagePctPerHop: Number(document.getElementById('arbSlippage').value) || 0,
    goldValueExPer10k: Number(document.getElementById('arbGoldCostEx').value) || 0,
    sortBy: document.getElementById('arbSortBy').value,
    categories: Array.from(state.selectedCategories),
    minProfitPct: 0.4,
    maxProfitPct: 65,
    limit: 45,
  };

  api.updateSettings({
    baseCurrency: opts.baseCurrency, capital: opts.capital, goldBudget: opts.goldBudget,
    maxHops: opts.maxHops, minVolumeEx: opts.minVolumeEx, slippagePctPerHop: opts.slippagePctPerHop, goldValueExPer10k: opts.goldValueExPer10k,
  });

  const { loops, goldPlan } = await api.scanArbitrage(opts);
  state.arbLoops = loops || [];
  state.goldPlan = goldPlan;

  document.getElementById('arbResultCount').textContent = state.arbLoops.length;
  document.getElementById('badgeArbCount').textContent = state.arbLoops.length;

  renderGoldBudgetPlan();

  const miniBest = document.getElementById('miniBestText');
  if (state.arbLoops.length > 0) {
    const top = state.arbLoops[0];
    miniBest.innerHTML = `${escHtml(top.pathNames.map(shortCurrName).join(' → '))} <b class="text-green">+${top.profitPct.toFixed(1)}%</b> (+${fmtNum(top.profitDiv, 2)} Div)`;

    // Optional High-Score Arbitrage Alert (#9)
    const al = state.settings.alerts || {};
    if (al.notifyHighScoreArb && top.safetyScore >= 85 && top.profitPct >= (al.highScoreArbMinPct || 12)) {
      const aKey = `arb:${top.id}:${Math.round(top.profitPct)}`;
      if (!state.alertedIds.has(aKey)) {
        state.alertedIds.add(aKey);
        api.dispatchAlert({
          title: `⚡ Arbitragem Elite (+${top.profitPct.toFixed(1)}%)`,
          body: `${top.pathNames.join(' → ')} | Lucro: +${fmtNum(top.profitDiv, 2)} Div | Score ${top.safetyScore}`,
        });
      }
    }
  } else {
    miniBest.textContent = 'Nenhuma rota acima dos filtros';
  }

  renderArbitrageList();
  if (state.arbLoops.length > 0) {
    selectArbitrageLoop(state.arbLoops.find((l) => l.id === state.selectedLoopId) || state.arbLoops[0]);
  } else {
    document.getElementById('arbPlaybook').innerHTML = `<div class="empty-state"><div class="empty-icon">🔍</div><h3>Nenhuma rota nesses filtros</h3><p>Reduza o Volume Mínimo ou clique em <b>⚖️ Balanceado</b>.</p></div>`;
  }
}

function renderGoldBudgetPlan() {
  const banner = document.getElementById('goldPlanBanner');
  const plan = state.goldPlan;
  if (!plan || !plan.allocations?.length) {
    banner.innerHTML = `<div class="text-dim">Sem alocação ótima disponível.</div>`;
    return;
  }
  const slotsHtml = plan.allocations.map((a, idx) => `
    <div class="gold-plan-slot" data-loop-id="${escHtml(a.loopId)}">
      <div style="font-weight:700;color:var(--gold-bright);font-size:11px">#${idx + 1} ${escHtml(a.pathNames.map(shortCurrName).join(' → '))}</div>
      <div style="display:flex;justify-content:space-between;margin-top:3px;font-size:11px">
        <span>Alocar: <b>${fmtExact(a.allocatedCapital)} ${escHtml(shortCurrName(a.baseName))}</b></span>
        <span class="text-div"><b>+${fmtNum(a.estProfitDiv, 2)} Div</b></span>
        <span class="text-amber">~${fmtGold(a.goldUsed)} Gold</span>
      </div>
    </div>`).join('');

  banner.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center">
      <span>🧠 <b>Plano Ótimo p/ seu Gold (${fmtGold(plan.goldBudget)}):</b> Usa <b>${fmtGold(plan.totalGoldUsed)} Gold</b> → <b class="text-div">+${fmtNum(plan.totalProfitDiv, 2)} Div</b> (<b class="text-green">+${fmtNum(plan.totalProfitEx, 0)} Ex</b>)</span>
    </div>
    <div class="gold-plan-grid">${slotsHtml}</div>`;

  banner.querySelectorAll('.gold-plan-slot').forEach((el) => {
    el.addEventListener('click', () => {
      const loop = state.arbLoops.find((l) => l.id === el.dataset.loopId);
      if (loop) selectArbitrageLoop(loop);
    });
  });
}

function renderArbitrageList() {
  const wrap = document.getElementById('arbList');
  wrap.innerHTML = state.arbLoops.map((loop) => {
    const scoreClass = loop.safetyScore >= 75 ? 'score-high' : loop.safetyScore >= 45 ? 'score-mid' : 'score-low';
    const chainHtml = loop.steps.map((st, idx) => {
      const head = idx === 0 ? `<span class="curr-inline">${iconImg(st.fromIcon)}<span>${escHtml(shortCurrName(st.fromName))}</span></span>` : '';
      return `${head}<span class="arrow">→</span><span class="curr-inline">${iconImg(st.toIcon)}<span>${escHtml(shortCurrName(st.toName))}</span></span>`;
    }).join('');
    const pump = loop.pumpRisk || { level: 'clean', label: '🛡️ Limpo', color: '#22c55e', reason: '' };

    return `
      <div class="route-card ${loop.id === state.selectedLoopId ? 'selected' : ''}" data-loop-id="${escHtml(loop.id)}">
        <div class="route-top">
          <div class="route-chain">${chainHtml}</div>
          <div class="route-profit-badge">+${loop.profitPct.toFixed(2)}%</div>
        </div>
        <div class="route-metrics">
          <span class="score-pill ${scoreClass}">Score ${loop.safetyScore}</span>
          <span style="color:${pump.color};font-weight:700" title="${escHtml(pump.reason)}">${escHtml(pump.label)}</span>
          <span><b class="text-div">+${fmtNum(loop.profitDiv, 2)} Div</b> (<b class="text-green">+${fmtNum(loop.profitEx, 0)} Ex</b>)</span>
          <span>Gold: <b style="color:${loop.goldEfficiency.color}">~${fmtGold(loop.totalGold)}</b> (${fmtNum(loop.exPer10kGold, 0)}/10k)</span>
        </div>
      </div>`;
  }).join('');

  wrap.querySelectorAll('.route-card').forEach((card) => {
    card.addEventListener('click', () => {
      const loop = state.arbLoops.find((l) => l.id === card.dataset.loopId);
      if (loop) selectArbitrageLoop(loop);
    });
  });
}

function selectArbitrageLoop(loop) {
  state.selectedLoopId = loop.id;
  document.querySelectorAll('#arbList .route-card').forEach((el) => el.classList.toggle('selected', el.dataset.loopId === loop.id));

  const panel = document.getElementById('arbPlaybook');
  const pumpWarn = loop.pumpRisk && loop.pumpRisk.level !== 'clean'
    ? `<div class="verdict-banner ${loop.pumpRisk.level === 'danger' ? 'verdict-trap' : 'verdict-moderate'}" style="margin-top:0">${escHtml(loop.pumpRisk.label)}: ${escHtml(loop.pumpRisk.reason)}</div>`
    : '';
  const capitalWarn = loop.capital > loop.maxSafeBase * 1.15
    ? `<div class="verdict-banner verdict-moderate" style="margin-top:0">⚠️ Capital alto p/ liquidez! Seguro recomendado: até <b>${fmtNum(loop.maxSafeBase, 1)} ${escHtml(shortCurrName(loop.baseName))}</b>/ciclo.</div>`
    : '';

  const stepsHtml = loop.steps.map((st, i) => `
    <div class="step-card">
      <div class="step-header">
        <span class="step-num">PASSO ${i + 1} DE ${loop.hops}</span>
        <span class="text-dim">Taxa: <b>${escHtml(st.angeRatio)}</b></span>
      </div>
      <div class="step-ange-grid">
        <div class="ange-box">
          <div class="ange-box-label">EU TENHO (I HAVE)</div>
          <div class="ange-box-val">
            <span class="curr-inline">${iconImg(st.fromIcon)} ${fmtExact(st.inQty)} ${escHtml(shortCurrName(st.fromName))}</span>
            <button class="copy-btn" data-copy="${fmtExact(st.inQty)}">Copiar</button>
          </div>
        </div>
        <div class="arrow" style="font-size:15px">➜</div>
        <div class="ange-box">
          <div class="ange-box-label">EU QUERO (I WANT)</div>
          <div class="ange-box-val">
            <span class="curr-inline">${iconImg(st.toIcon)} ${fmtExact(st.outQty)} ${escHtml(shortCurrName(st.toName))}</span>
            <button class="copy-btn" data-copy="${fmtExact(st.outQty)}">Copiar</button>
          </div>
        </div>
      </div>
      <div class="step-foot">
        <span>Gold: <b class="text-amber">~${fmtGold(st.goldCost)}</b> (${st.goldPerUnit}/un) <button class="copy-btn btn-edit-gold" data-api-id="${escHtml(st.toId)}" data-cur="${st.goldPerUnit}">✏️</button></span>
        <span>Estoque: <b>${fmtNum(st.targetStockUnits, 0)} un</b> (${fmtNum(st.targetStockEx, 0)} Ex)</span>
      </div>
    </div>`).join('');

  panel.innerHTML = `
    <div class="pane-header">
      <span>🎯 Playbook da Ange</span>
      <span style="color:${loop.consistency.color};font-size:11px">${escHtml(loop.consistency.label)} • ${escHtml(loop.goldEfficiency.label)}</span>
    </div>
    <div class="playbook-wrap">
      ${pumpWarn}
      ${capitalWarn}
      <div class="playbook-summary">
        <div class="kpi-card"><div class="kpi-label">Lucro Estimado</div><div class="kpi-val text-div">+${fmtNum(loop.profitDiv, 2)} Div</div><div class="text-green" style="font-size:10.5px">+${fmtNum(loop.profitEx, 0)} Ex (+${loop.profitPct.toFixed(2)}%)</div></div>
        <div class="kpi-card"><div class="kpi-label">Gold Total Est.</div><div class="kpi-val text-amber">~${fmtGold(loop.totalGold)}</div><div style="font-size:10.5px;color:${loop.goldEfficiency.color}">${fmtNum(loop.exPer10kGold, 1)} Ex/10k</div></div>
        <div class="kpi-card"><div class="kpi-label">No seu Gold Disp.</div><div class="kpi-val text-gold">+${fmtNum(loop.budgetProfitDiv, 2)} Div</div><div class="text-dim" style="font-size:10.5px">Ótimo: ${fmtExact(loop.optimalCapitalBase)} ${escHtml(shortCurrName(loop.baseName))}</div></div>
      </div>
      <div style="display:flex;gap:6px">
        <button id="btnLaunchCompanion" class="btn-secondary" style="flex:1">🎯 Cartão Flutuante</button>
        <button id="btnLogLoopTrade" class="btn-primary" style="flex:1">✓ Registrar Real</button>
        <button id="btnLogLoopPaper" class="btn-chip" title="Salvar como Simulação (Paper Trading)">🧪 Simular</button>
      </div>
      ${stepsHtml}
    </div>`;

  panel.querySelectorAll('.copy-btn[data-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => { await api.copyText(btn.dataset.copy); showToast(`Copiado: ${btn.dataset.copy}`); });
  });

  panel.querySelectorAll('.btn-edit-gold').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const val = window.prompt(`Taxa exata de Gold/un para "${btn.dataset.apiId}":`, btn.dataset.cur);
      if (val === null || val === '') return;
      const num = Math.max(0, Math.round(Number(val)));
      if (!Number.isFinite(num)) return;
      state.settings.goldOverrides = await api.setGoldOverride({ apiId: btn.dataset.apiId, goldPerUnit: num });
      renderGoldOverridesList();
      runArbitrageScan();
      showToast(`Gold atualizado para ${num}/un!`);
    });
  });

  document.getElementById('btnLaunchCompanion')?.addEventListener('click', () => {
    markOnboardingStep('openedCompanion');
    launchCompanionSession({
      title: `Arbitragem: ${loop.pathNames.map(shortCurrName).join(' → ')}`,
      steps: loop.steps, profitDiv: loop.profitDiv, profitEx: loop.profitEx, totalGold: loop.totalGold,
    });
  });

  const logLoop = async (isPaper) => {
    const res = await api.addTrade({
      label: `Arbitragem: ${loop.pathNames.map(shortCurrName).join(' → ')}`,
      itemKey: loop.steps[1]?.toName || loop.pathNames[1],
      type: 'arbitrage', isPaper,
      profitEx: loop.profitEx, profitDiv: loop.profitDiv, goldSpent: loop.totalGold,
    });
    state.trades = res.trades;
    if (!isPaper) markOnboardingStep('loggedTrade');
    renderJournal();
    showToast(`${isPaper ? '🧪 Simulação' : '💰 Lucro Real'} +${fmtNum(loop.profitDiv, 2)} Div registrado!`);
  };
  document.getElementById('btnLogLoopTrade')?.addEventListener('click', () => logLoop(false));
  document.getElementById('btnLogLoopPaper')?.addEventListener('click', () => logLoop(true));
}

// ==================== COMPANION HUD ====================
function launchCompanionSession(session) {
  state.companionSession = { ...session, stepIdx: 0 };
  renderCompanionStep();
  api.setMode('companion');
}

function renderCompanionStep() {
  const s = state.companionSession;
  if (!s || !s.steps?.length) return;
  const st = s.steps[s.stepIdx];
  document.getElementById('compStepPill').textContent = `Passo ${s.stepIdx + 1} / ${s.steps.length}`;
  document.getElementById('compRouteProfit').textContent = `+${fmtNum(s.profitDiv, 2)} Div (+${fmtNum(s.profitEx, 0)} Ex)`;
  document.getElementById('btnCompNext').textContent = s.stepIdx >= s.steps.length - 1 ? '✓ Concluir & Salvar' : 'Próximo →';
  document.getElementById('btnCompPrev').disabled = s.stepIdx === 0;

  const body = document.getElementById('compBody');
  body.innerHTML = `
    <div style="font-size:11px;color:var(--text-dim);display:flex;justify-content:space-between">
      <span>Taxa: <b class="text-gold">${escHtml(st.angeRatio)}</b></span>
      <span>Gold: <b class="text-amber">~${fmtGold(st.goldCost)}</b></span>
    </div>
    <div class="ange-box">
      <div class="ange-box-label">EU TENHO (I HAVE)</div>
      <div class="ange-box-val" style="font-size:13.5px">
        <span class="curr-inline">${iconImg(st.fromIcon)} ${fmtExact(st.inQty)} ${escHtml(shortCurrName(st.fromName))}</span>
        <button class="copy-btn" data-copy="${fmtExact(st.inQty)}" style="padding:4px 9px;font-size:11px">Copiar</button>
      </div>
    </div>
    <div class="ange-box" style="border-color:rgba(34,197,94,0.4)">
      <div class="ange-box-label">EU QUERO (I WANT)</div>
      <div class="ange-box-val" style="font-size:13.5px">
        <span class="curr-inline">${iconImg(st.toIcon)} ${fmtExact(st.outQty)} ${escHtml(shortCurrName(st.toName))}</span>
        <button class="copy-btn" data-copy="${fmtExact(st.outQty)}" style="padding:4px 9px;font-size:11px">Copiar</button>
      </div>
    </div>`;
  body.querySelectorAll('.copy-btn').forEach((btn) => btn.addEventListener('click', async () => { await api.copyText(btn.dataset.copy); showToast(`Copiado: ${btn.dataset.copy}`); }));
}

// ==================== TAB 2: BRIDGES, RECIPES & MULTI-LEAGUE STANDARD (#6) ====================
async function runBridgeScan() {
  if (!state.market) return;
  const res = await api.findBridges({
    fromId: document.getElementById('brFromCurrency').value,
    toId: document.getElementById('brToCurrency').value,
    amount: Number(document.getElementById('brAmount').value) || 1000,
    minVolumeEx: Number(document.getElementById('brMinVol').value) || 0,
    slippagePct: 0.25,
  });
  state.bridges = res;
  document.getElementById('bridgeDirectSummary').innerHTML = res.direct
    ? `Troca Direta: <b>${fmtExact(res.direct.outQty)} ${escHtml(shortCurrName(res.direct.toName))}</b> <span class="text-dim">(~${fmtGold(res.direct.goldCost)} Gold)</span>`
    : 'Selecione moedas diferentes';

  const tbody = document.getElementById('bridgeTableBody');
  tbody.innerHTML = (res.bridges || []).map((b, idx) => `
    <tr>
      <td><span class="curr-inline">${iconImg(b.bridgeIcon)} <b>${escHtml(b.bridgeName)}</b></span></td>
      <td>${fmtExact(b.steps[0].inQty)} → <b>${fmtExact(b.steps[0].outQty)}</b></td>
      <td>${fmtExact(b.steps[1].inQty)} → <b class="text-div">${fmtExact(b.steps[1].outQty)}</b></td>
      <td class="text-gold"><b>${fmtExact(b.finalQty)} ${escHtml(shortCurrName(res.direct.toName))}</b></td>
      <td class="text-green"><b>+${b.gainPct.toFixed(1)}%</b> (+${fmtNum(b.extraDiv, 2)} Div)</td>
      <td class="text-amber">~${fmtGold(b.totalGold)}</td>
      <td>${fmtNum(b.bottleneckVolumeEx, 0)} Ex</td>
      <td><button class="copy-btn btn-run-bridge" data-idx="${idx}">🎯 Executar</button></td>
    </tr>`).join('') || '<tr><td colspan="8" style="text-align:center;padding:24px;color:var(--text-dim)">Nenhuma ponte melhor que a troca direta.</td></tr>';

  tbody.querySelectorAll('.btn-run-bridge').forEach((btn) => btn.addEventListener('click', () => {
    const b = state.bridges.bridges[Number(btn.dataset.idx)];
    if (!b) return;
    markOnboardingStep('openedCompanion');
    launchCompanionSession({
      title: `Ponte Stash: ${shortCurrName(b.steps[0].fromName)} → ${shortCurrName(b.bridgeName)} → ${shortCurrName(b.steps[1].toName)}`,
      steps: b.steps, profitDiv: b.extraDiv, profitEx: b.extraEx, totalGold: b.totalGold,
    });
  }));
}

async function runRecipeScan() {
  if (!state.market) return;
  state.recipes = (await api.scanRecipes({ minVolumeEx: Number(document.getElementById('recMinVol').value) || 0 })) || [];
  document.getElementById('badgeRecipeCount').textContent = state.recipes.filter((r) => r.profitEx > 0).length;
  renderRecipesTable();
}

function renderRecipesTable() {
  const typeF = document.getElementById('recTypeFilter').value;
  const profitOnly = document.getElementById('recProfitOnly').value === 'profit';
  const filtered = state.recipes.filter((r) => (typeF === 'all' || r.type === typeF) && (!profitOnly || r.profitEx > 0));
  const tbody = document.getElementById('recipesTableBody');
  tbody.innerHTML = filtered.slice(0, 60).map((r, idx) => `
    <tr>
      <td><span class="pill">${escHtml(r.label)}</span></td>
      <td><span class="curr-inline">${iconImg(r.inputIcon)} <b>${r.inputQty}x</b> ${escHtml(r.inputName)}</span></td>
      <td><span class="curr-inline">${iconImg(r.outputIcon)} <b>${r.outputQty}x</b> ${escHtml(r.outputName)}</span></td>
      <td>${fmtNum(r.totalCostEx, 1)} Ex</td>
      <td class="text-gold">${fmtNum(r.totalRevEx, 1)} Ex</td>
      <td class="${r.profitEx >= 0 ? 'text-green' : 'text-red'}"><b>${r.profitEx >= 0 ? '+' : ''}${fmtNum(r.profitEx, 1)} Ex</b></td>
      <td class="${r.profitPct >= 0 ? 'text-green' : 'text-red'}"><b>${r.profitPct >= 0 ? '+' : ''}${r.profitPct.toFixed(1)}%</b></td>
      <td style="color:${r.goldEfficiency.color};font-weight:700">${fmtNum(r.exPer10kGold, 0)}</td>
      <td><button class="copy-btn btn-log-recipe" data-idx="${idx}">+ Diário</button></td>
    </tr>`).join('') || '<tr><td colspan="9" style="text-align:center;padding:24px;color:var(--text-dim)">Nenhuma receita lucrativa.</td></tr>';

  tbody.querySelectorAll('.btn-log-recipe').forEach((btn) => btn.addEventListener('click', async () => {
    const r = filtered[Number(btn.dataset.idx)];
    if (!r) return;
    const res = await api.addTrade({ label: `Receita: ${r.inputQty}x ${r.inputName} → ${r.outputName}`, itemKey: r.outputName, type: 'recipe', profitEx: r.profitEx, profitDiv: r.profitDiv, goldSpent: r.totalGold });
    state.trades = res.trades; markOnboardingStep('loggedTrade'); renderJournal(); showToast(`Receita salva (+${fmtNum(r.profitEx, 1)} Ex)!`);
  }));
}

async function loadStandardComparison() {
  const tbody = document.getElementById('standardTableBody');
  tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--gold-bright)">⏳ Comparando preços da liga atual com Standard...</td></tr>';
  try {
    const res = await api.compareStandard({ minVolumeEx: 2000 });
    if (res.isAlreadyStandard) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--text-dim)">Você já está visualizando a liga Standard. Selecione a liga ativa no topo para comparar!</td></tr>';
      return;
    }
    state.standardComp = res.items || [];
    state.standardLoaded = true;
    tbody.innerHTML = state.standardComp.map((it) => `
      <tr>
        <td><span class="curr-inline">${iconImg(it.iconUrl)} <b>${escHtml(it.name)}</b></span></td>
        <td class="text-dim">${escHtml(it.category)}</td>
        <td class="text-gold">${fmtNum(it.leaguePriceDiv, 2)} Div</td>
        <td class="text-div"><b>${fmtNum(it.standardPriceDiv, 2)} Div</b></td>
        <td class="text-green"><b>${it.multiplier.toFixed(2)}x</b> (+${it.roiPct.toFixed(0)}%)</td>
        <td class="text-green">+${fmtNum(it.profitPerUnitDiv, 2)} Div</td>
        <td>${fmtNum(it.leagueVolumeEx, 0)} Ex/h</td>
      </tr>`).join('') || '<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--text-dim)">Nenhum item com multiplicador ≥ 1.15x encontrado.</td></tr>';
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--red)">Erro: ${escHtml(err.message)}</td></tr>`;
  }
}

// ==================== TAB 3: SPREADS ====================
async function runSpreadScan() {
  if (!state.market) return;
  const res = await api.scanSpreads({ minVolumeEx: Number(document.getElementById('spreadMinVol').value) || 0 });
  state.spreads = res;
  document.getElementById('badgeSpreadCount').textContent = res.crossSpreads.length;
  renderSpreads();
}

function renderSpreads() {
  const crossBody = document.getElementById('spreadCrossBody');
  crossBody.innerHTML = state.spreads.crossSpreads.map((s) => `
    <tr>
      <td><span class="curr-inline">${iconImg(s.iconUrl)} <b>${escHtml(s.name)}</b></span></td>
      <td><span class="curr-inline">${iconImg(s.buyWithIcon)} ${fmtExact(s.buyPriceInQuote)} ${escHtml(shortCurrName(s.buyWithName))}</span></td>
      <td><span class="curr-inline">${iconImg(s.sellForIcon)} ${fmtExact(s.sellPriceInQuote)} ${escHtml(shortCurrName(s.sellForName))}</span></td>
      <td class="text-green"><b>+${s.spreadPct.toFixed(1)}%</b></td>
      <td class="text-gold">+${fmtNum(s.profitPerUnitEx, 1)} Ex</td>
      <td class="text-amber">~${fmtGold(s.totalGoldPerUnit)}</td>
      <td style="color:${s.goldEfficiency.color};font-weight:700">${fmtNum(s.exPer10kGold, 0)}</td>
      <td>${fmtNum(s.minLegVolEx, 0)} Ex</td>
      <td>
        <button class="copy-btn btn-open-chart" data-api-id="${escHtml(s.apiId)}">Gráfico</button>
        <button class="copy-btn btn-cross-order" data-api-id="${escHtml(s.apiId)}" data-quote="${escHtml(s.buyWithId)}" data-price="${s.buyPriceInQuote}" data-profit="${s.profitPerUnitEx}" data-gold="${s.totalGoldPerUnit}">+ Ordem</button>
      </td>
    </tr>`).join('') || '<tr><td colspan="9" style="text-align:center;padding:24px;color:var(--text-dim)">Nenhum spread nesse filtro.</td></tr>';

  const mmBody = document.getElementById('spreadMmBody');
  mmBody.innerHTML = state.spreads.marketMaking.map((m) => `
    <tr>
      <td><span class="curr-inline">${iconImg(m.iconUrl)} <b>${escHtml(m.name)}</b></span></td>
      <td><span class="curr-inline">${iconImg(m.quoteIcon)} ${escHtml(shortCurrName(m.quoteName))}</span></td>
      <td class="text-div"><b>${fmtExact(m.suggestedBid)}</b></td>
      <td class="text-green"><b>${fmtExact(m.suggestedAsk)}</b></td>
      <td class="text-gold">~${m.targetSpreadPct.toFixed(1)}%</td>
      <td class="text-green">+${fmtNum(m.estProfitPerUnitEx, 1)} Ex</td>
      <td style="color:${m.goldEfficiency.color};font-weight:700">${fmtNum(m.exPer10kGold, 0)}</td>
      <td><b>${m.turnover.toFixed(1)}x</b>/h</td>
      <td>
        <button class="copy-btn btn-send-calc" data-api-id="${escHtml(m.apiId)}" data-quote="${escHtml(m.quoteId)}" data-bid="${m.suggestedBid}" data-ask="${m.suggestedAsk}">Simular</button>
        <button class="copy-btn btn-mm-order" data-api-id="${escHtml(m.apiId)}" data-quote="${escHtml(m.quoteId)}" data-bid="${m.suggestedBid}" data-profit="${m.estProfitPerUnitEx}" data-gold="${m.roundTripGold}">+ Ordem</button>
      </td>
    </tr>`).join('');

  crossBody.querySelectorAll('.btn-open-chart').forEach((btn) => btn.addEventListener('click', () => {
    const it = state.market.items.find((x) => x.apiId === btn.dataset.apiId);
    if (it) { switchTab('market'); openItemChart(it); }
  }));
  crossBody.querySelectorAll('.btn-cross-order').forEach((btn) => btn.addEventListener('click', () => prefillOrderForm(btn.dataset.apiId, 'buy', btn.dataset.quote, Number(btn.dataset.price), Number(btn.dataset.profit), Number(btn.dataset.gold))));
  mmBody.querySelectorAll('.btn-send-calc').forEach((btn) => btn.addEventListener('click', () => {
    switchTab('calculator');
    document.getElementById('calcItemSelect').value = btn.dataset.apiId;
    document.getElementById('calcQuoteSelect').value = btn.dataset.quote;
    onCalcItemChanged(false);
    document.getElementById('calcBuyPrice').value = Number(btn.dataset.bid).toFixed(2);
    document.getElementById('calcSellPrice').value = Number(btn.dataset.ask).toFixed(2);
    recalcManualFlip();
  }));
  mmBody.querySelectorAll('.btn-mm-order').forEach((btn) => btn.addEventListener('click', () => prefillOrderForm(btn.dataset.apiId, 'buy', btn.dataset.quote, Number(btn.dataset.bid), Number(btn.dataset.profit), Number(btn.dataset.gold))));
}

// ==================== TAB 4: ACTIVE ORDERS ====================
function prefillOrderForm(apiId, side, quoteId, price, profitPerUnitEx, goldPerUnit) {
  switchTab('orders');
  document.getElementById('ordItemSelect').value = apiId;
  document.getElementById('ordSide').value = side;
  document.getElementById('ordQuote').value = quoteId;
  document.getElementById('ordPrice').value = Number(price).toFixed(price >= 10 ? 2 : 3);
  document.getElementById('ordQty').value = '5';
  document.getElementById('ordEstProfitEx').value = Math.round((profitPerUnitEx || 0) * 5);
  document.getElementById('ordGold').value = Math.round((goldPerUnit || 0) * 5);
  showToast('Ordem pré-preenchida!');
}

async function refreshActiveOrders() {
  state.activeOrders = await api.listOrders();
  renderActiveOrders();
}

function renderActiveOrders() {
  const list = state.activeOrders || [];
  document.getElementById('badgeOrdersCount').textContent = `${list.length}/10`;
  document.getElementById('ordersSlotLabel').textContent = `${list.length} / 10`;

  const wrap = document.getElementById('activeOrdersList');
  if (!list.length) {
    wrap.innerHTML = '<div class="empty-state small"><p>Nenhuma ordem monitorada.</p></div>';
    return;
  }

  wrap.innerHTML = list.map((o) => {
    const sideBadge = o.side === 'buy'
      ? '<span class="score-pill score-high">BID</span>'
      : '<span class="score-pill" style="background:rgba(96,165,250,0.2);color:#93c5fd">ASK</span>';
    const paperBadge = o.isPaper ? '<span class="score-pill score-mid">🧪 PAPER</span>' : '';
    return `
      <div class="route-card" style="cursor:default;border-left:3px solid ${o.status.color}">
        <div class="route-top">
          <div class="route-chain">${sideBadge}${paperBadge} ${iconImg(o.itemIcon)} <b>${escHtml(o.itemName)}</b> <span class="text-dim">x${o.quantity}</span></div>
          <span style="color:${o.status.color};font-weight:800;font-size:11px">${escHtml(o.status.label)}</span>
        </div>
        <div class="route-metrics" style="justify-content:space-between;align-items:center">
          <div>Ordem: <b class="text-gold">${fmtExact(o.targetPrice)} ${escHtml(shortCurrName(o.quoteName))}</b> • Mercado: <b>${o.liveRate ? fmtExact(o.liveRate) : '—'}</b></div>
          <div style="display:flex;gap:5px">
            <button class="copy-btn btn-ord-fill" data-id="${escHtml(o.id)}" style="background:rgba(34,197,94,0.2);color:#4ade80;border-color:rgba(34,197,94,0.4)">✓ Fechou</button>
            <button class="icon-btn btn-ord-del" data-id="${escHtml(o.id)}" style="width:22px;height:22px;font-size:10px">✕</button>
          </div>
        </div>
      </div>`;
  }).join('');

  wrap.querySelectorAll('.btn-ord-del').forEach((btn) => btn.addEventListener('click', async () => { state.activeOrders = await api.deleteOrder(btn.dataset.id); renderActiveOrders(); }));
  wrap.querySelectorAll('.btn-ord-fill').forEach((btn) => btn.addEventListener('click', async () => {
    const ord = state.activeOrders.find((x) => x.id === btn.dataset.id);
    if (!ord) return;
    const pEx = ord.expectedProfitEx || 0;
    const pDiv = ord.expectedProfitDiv || (pEx / (state.market?.divinePriceEx || 350));
    const res = await api.addTrade({ label: `Ordem Ange: ${ord.itemName} x${ord.quantity}`, itemKey: ord.itemName, type: 'order', isPaper: Boolean(ord.isPaper), profitEx: pEx, profitDiv: pDiv, goldSpent: ord.goldSpent || 0 });
    state.trades = res.trades;
    state.activeOrders = await api.deleteOrder(ord.id);
    if (!ord.isPaper) markOnboardingStep('loggedTrade');
    renderActiveOrders(); renderJournal(); showToast('Ordem lançada no Diário!');
  }));
}

// ==================== TAB 5: MARKET, 48H CHART, HEATMAP 7D (#4) & MOMENTUM ====================
async function renderMarketList() {
  if (!state.market) return;
  const items = await api.getOverview({
    category: document.getElementById('marketCatFilter').value,
    search: document.getElementById('marketSearch').value,
    sortBy: document.getElementById('marketSortBy').value,
    limit: 90,
  });

  const wrap = document.getElementById('marketList');
  wrap.innerHTML = items.map((it) => {
    const chg = it.change7d;
    const chgHtml = chg !== null && chg !== undefined
      ? `<span class="${chg >= 0 ? 'text-green' : 'text-red'}" style="font-size:10.5px;font-weight:700">${chg >= 0 ? '+' : ''}${chg.toFixed(1)}% (7d)</span>`
      : `<span class="text-dim" style="font-size:10px">${escHtml(it.category)}</span>`;
    const riskBadge = it.pumpRisk && it.pumpRisk.level !== 'clean'
      ? ` <span style="color:${it.pumpRisk.color};font-size:10px;font-weight:700" title="${escHtml(it.pumpRisk.reason)}">${escHtml(it.pumpRisk.label)}</span>`
      : '';
    return `
      <div class="market-row ${state.selectedMarketItem?.apiId === it.apiId ? 'selected' : ''}" data-api-id="${escHtml(it.apiId)}">
        <div style="display:flex;align-items:center;gap:8px;min-width:0">
          ${iconImg(it.iconUrl, 'curr-icon-lg')}
          <div style="min-width:0">
            <div style="font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(it.text)}${riskBadge}</div>
            <div>${chgHtml} • <span class="text-dim" style="font-size:10px">Vol: ${fmtNum(it.totalVolumeEx, 0)} Ex/h</span></div>
          </div>
        </div>
        <div style="text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums">
          <div class="text-gold" style="font-weight:800">${fmtNum(it.priceEx, it.priceEx >= 10 ? 1 : 2)} Ex</div>
          <div class="text-div" style="font-size:10.5px">${it.priceDiv >= 0.01 ? `${fmtNum(it.priceDiv, 2)} Div` : `${fmtNum(it.priceDiv, 4)} Div`}</div>
        </div>
      </div>`;
  }).join('');

  wrap.querySelectorAll('.market-row').forEach((row) => row.addEventListener('click', () => {
    const it = state.market.items.find((x) => x.apiId === row.dataset.apiId);
    if (it) openItemChart(it);
  }));
}

async function openItemChart(item, mode = state.chartMode) {
  state.selectedMarketItem = item;
  state.chartMode = mode;
  document.querySelectorAll('#marketList .market-row').forEach((r) => r.classList.toggle('selected', r.dataset.apiId === item.apiId));

  const box = document.getElementById('itemChartPanel');
  box.innerHTML = `<div class="empty-state small"><p>Carregando ${mode === 'heatmap' ? 'Heatmap 7d (168h)' : 'gráfico 48h'} de <b>${escHtml(item.text)}</b>...</p></div>`;

  const headerHtml = (subtitle) => `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px;gap:6px">
      <div style="display:flex;align-items:center;gap:7px;min-width:0">
        ${iconImg(item.iconUrl, 'curr-icon-lg')}
        <div style="min-width:0">
          <div style="font-weight:800;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(item.text)}</div>
          <div style="font-size:10.5px;color:var(--text-dim)">${subtitle}</div>
        </div>
      </div>
      <div style="display:flex;gap:4px">
        <button id="btnToggleChartMode" class="btn-chip">${mode === 'heatmap' ? '📈 Ver 48h' : '🌡️ Heatmap 7d'}</button>
        <button id="btnAddWatch" class="btn-chip">+ Alerta</button>
      </div>
    </div>`;

  try {
    if (mode === 'heatmap') {
      const hm = await api.getHeatmap({ leagueName: state.market.leagueName, itemId: item.itemId });
      if (!hm.valid) {
        box.innerHTML = `${headerHtml('Dados insuficientes para 7d')}<div class="empty-state small"><p>Histórico menor que 12h para gerar Heatmap.</p></div>`;
      } else {
        const cells = hm.hours.map((h) => {
          const clamped = Math.max(-6, Math.min(6, h.diffPct));
          const bg = clamped < 0
            ? `rgba(34, 197, 94, ${0.12 + Math.abs(clamped) / 10})`
            : `rgba(239, 68, 68, ${0.12 + clamped / 10})`;
          return `<div class="hm-cell" style="background:${bg}" title="${String(h.hour).padStart(2, '0')}h: Média ${fmtNum(h.avg, 1)} Ex (${h.diffPct >= 0 ? '+' : ''}${h.diffPct.toFixed(1)}%)">
            <div style="font-weight:700">${String(h.hour).padStart(2, '0')}h</div>
            <div style="font-size:8.5px;color:${h.diffPct <= 0 ? '#86efac' : '#fca5a5'}">${h.diffPct >= 0 ? '+' : ''}${h.diffPct.toFixed(1)}%</div>
          </div>`;
        }).join('');

        const buyH = hm.bestBuyHour ? `${String(hm.bestBuyHour.hour).padStart(2, '0')}h (${hm.bestBuyHour.diffPct.toFixed(1)}%)` : '—';
        const sellH = hm.bestSellHour ? `${String(hm.bestSellHour.hour).padStart(2, '0')}h (+${hm.bestSellHour.diffPct.toFixed(1)}%)` : '—';

        box.innerHTML = `
          ${headerHtml(`Média 7d: <b class="text-gold">${fmtNum(hm.overallAvg, 1)} Ex</b> (${hm.sampleCount}h)`)}
          <div style="display:flex;justify-content:space-between;font-size:11px;margin-bottom:4px">
            <span>🟢 Melhor Hora COMPRAR: <b class="text-green">${buyH}</b></span>
            <span>🔵 Melhor Hora VENDER: <b class="text-div">${sellH}</b></span>
          </div>
          <div class="heatmap-grid">${cells}</div>
          <div style="font-size:10px;color:var(--text-dim);margin-top:5px">Horário local do seu PC • Verde = preço abaixo da média (barato) • Vermelho = pico (caro).</div>`;
      }
    } else {
      const { history } = await api.getItemHistory({ leagueName: state.market.leagueName, itemId: item.itemId, logCount: 48, referenceCurrency: 'exalted' });
      if (!history.length) {
        box.innerHTML = `${headerHtml('Sem histórico')}<div class="empty-state small"><p>Sem pontos recentes.</p></div>`;
      } else {
        const prices = history.map((h) => h.price);
        const minP = Math.min(...prices), maxP = Math.max(...prices);
        const pctChg = prices[0] > 0 ? ((prices[prices.length - 1] - prices[0]) / prices[0]) * 100 : 0;
        const W = 440, H = 122, pad = 10, span = maxP - minP || 1;
        const pts = history.map((pt, idx) => `${(pad + (idx / Math.max(1, history.length - 1)) * (W - pad * 2)).toFixed(1)},${(H - pad - ((pt.price - minP) / span) * (H - pad * 2)).toFixed(1)}`);
        const lineColor = pctChg >= 0 ? '#22c55e' : '#ef4444';
        const areaPts = `${pad},${H - pad} ${pts.join(' ')} ${W - pad},${H - pad}`;

        box.innerHTML = `
          ${headerHtml(`Agora: <b class="text-gold">${fmtNum(item.priceEx, 1)} Ex</b> • 48h: <b class="${pctChg >= 0 ? 'text-green' : 'text-red'}">${pctChg >= 0 ? '+' : ''}${pctChg.toFixed(1)}%</b>`)}
          <svg class="svg-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
            <defs><linearGradient id="chartGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${lineColor}" stop-opacity="0.32" /><stop offset="100%" stop-color="${lineColor}" stop-opacity="0.02" /></linearGradient></defs>
            <polygon points="${areaPts}" fill="url(#chartGrad)" />
            <polyline points="${pts.join(' ')}" fill="none" stroke="${lineColor}" stroke-width="2.2" />
          </svg>
          <div style="display:flex;justify-content:space-between;font-size:10.5px;color:var(--text-dim);margin-top:4px">
            <span>Mín 48h: <b>${fmtNum(minP, 1)} Ex</b></span><span>Máx 48h: <b>${fmtNum(maxP, 1)} Ex</b></span>
            <span>Giro: <b>${item.turnoverRatio.toFixed(2)}x/h</b></span><span>Gold: <b>~${item.estGoldPerUnit}/un</b></span>
          </div>`;
      }
    }

    document.getElementById('btnToggleChartMode')?.addEventListener('click', () => openItemChart(item, mode === 'heatmap' ? '48h' : 'heatmap'));
    document.getElementById('btnAddWatch')?.addEventListener('click', async () => {
      const target = Number((item.priceEx * 0.95).toFixed(1));
      state.watchlist.unshift({ apiId: item.apiId, name: item.text, alertType: 'below', targetPriceEx: target, enabled: true });
      await api.setWatchlist(state.watchlist); renderWatchlist(); showToast(`Alerta criado para ${item.text}!`);
    });
  } catch (err) {
    box.innerHTML = `<div class="empty-state small"><p>Erro: ${escHtml(err.message)}</p></div>`;
  }
}

async function loadMomentumScanner(forceRefresh = false) {
  const tbody = document.getElementById('momentumTableBody');
  tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:24px;color:var(--gold-bright)">⏳ Escaneando momentum 1h/6h/24h...</td></tr>';
  try {
    const res = await api.getMomentum(forceRefresh);
    state.momentum = res.items || [];
    state.momentumLoaded = true;
    renderMomentumTable();
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="9" style="text-align:center;padding:24px;color:var(--red)">Erro: ${escHtml(err.message)}</td></tr>`;
  }
}

function miniSparkSvg(values, color) {
  if (!values || values.length < 2) return '—';
  const min = Math.min(...values), max = Math.max(...values), span = max - min || 1;
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * 74).toFixed(1)},${(22 - ((v - min) / span) * 18).toFixed(1)}`).join(' ');
  return `<svg width="76" height="24" viewBox="0 0 76 24"><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="1.8" /></svg>`;
}

function renderMomentumTable() {
  const tbody = document.getElementById('momentumTableBody');
  const fmtPct = (v) => `<b class="${v >= 0 ? 'text-green' : 'text-red'}">${v >= 0 ? '+' : ''}${v.toFixed(1)}%</b>`;
  tbody.innerHTML = state.momentum.map((m) => `
    <tr>
      <td><span class="curr-inline">${iconImg(m.iconUrl)} <b>${escHtml(m.name)}</b></span></td>
      <td style="color:${m.signal.color};font-weight:800">${escHtml(m.signal.label)}</td>
      <td><b class="text-gold">${fmtNum(m.priceEx, 1)} Ex</b></td>
      <td>${fmtPct(m.chg1h)}</td><td>${fmtPct(m.chg6h)}</td><td>${fmtPct(m.chg24h)}</td>
      <td><div class="range-bar"><div class="range-dot" style="left:${Math.max(4, Math.min(96, m.rangePos))}%"></div></div> <span class="text-dim" style="font-size:10px">${Math.round(m.rangePos)}%</span></td>
      <td>${miniSparkSvg(m.spark, m.chg24h >= 0 ? '#22c55e' : '#ef4444')}</td>
      <td><button class="copy-btn btn-mom-chart" data-api-id="${escHtml(m.apiId)}">7d</button></td>
    </tr>`).join('');
  tbody.querySelectorAll('.btn-mom-chart').forEach((btn) => btn.addEventListener('click', () => {
    const it = state.market.items.find((x) => x.apiId === btn.dataset.apiId);
    if (it) { document.querySelector('[data-msub="catalog"]').click(); openItemChart(it, 'heatmap'); }
  }));
}

function checkWatchlistAlerts() {
  if (!state.market) return;
  let hits = 0;
  for (const w of state.watchlist) {
    if (!w.enabled) continue;
    const item = state.market.items.find((i) => i.apiId === w.apiId);
    if (!item) continue;
    const hit = w.alertType === 'below' ? item.priceEx <= w.targetPriceEx : item.priceEx >= w.targetPriceEx;
    if (hit) {
      hits++;
      const key = `wl:${w.apiId}:${w.alertType}:${w.targetPriceEx}`;
      if (!state.alertedIds.has(key)) {
        state.alertedIds.add(key);
        playAlertBeep();
        showToast(`🔔 ALERTA: ${w.name} atingiu ${fmtNum(item.priceEx, 1)} Ex!`);
        api.dispatchAlert({ title: `🔔 Alerta de Preço: ${w.name}`, body: `${w.name} atingiu ${fmtNum(item.priceEx, 1)} Ex (${fmtNum(item.priceDiv, 2)} Div) — Alvo: ${w.alertType === 'below' ? '≤' : '≥'} ${w.targetPriceEx} Ex.` });
      }
    }
  }
  const badge = document.getElementById('badgeAlertHit');
  badge.classList.toggle('hidden', hits === 0);
  badge.textContent = hits > 0 ? String(hits) : '!';
}

function renderWatchlist() {
  const wrap = document.getElementById('watchlistItems');
  if (!state.watchlist.length) { wrap.innerHTML = '<div class="empty-state small"><p>Sem alertas ativos.</p></div>'; return; }
  wrap.innerHTML = state.watchlist.map((w, idx) => {
    const live = state.market?.items?.find((i) => i.apiId === w.apiId);
    const curEx = live ? live.priceEx : 0;
    const triggered = w.enabled && live && (w.alertType === 'below' ? curEx <= w.targetPriceEx : curEx >= w.targetPriceEx);
    return `
      <div class="watch-row ${triggered ? 'triggered' : ''}">
        <input type="checkbox" class="watch-toggle" data-idx="${idx}" ${w.enabled ? 'checked' : ''} />
        <span style="flex:1;font-weight:600">${escHtml(w.name)} <span class="text-dim">(${fmtNum(curEx, 1)} Ex)</span></span>
        <select class="watch-dir" data-idx="${idx}" style="background:#0c0f17;color:#eceff4;border:1px solid #334155;border-radius:4px;padding:2px;font-size:10.5px">
          <option value="below" ${w.alertType === 'below' ? 'selected' : ''}>≤</option>
          <option value="above" ${w.alertType === 'above' ? 'selected' : ''}>≥</option>
        </select>
        <input type="number" class="watch-target" data-idx="${idx}" value="${w.targetPriceEx}" style="width:62px;background:#0c0f17;color:#f4d684;border:1px solid #334155;border-radius:4px;padding:2px 4px;font-size:10.5px" />
        <button class="icon-btn watch-del" data-idx="${idx}" style="width:19px;height:19px;font-size:9.5px">✕</button>
      </div>`;
  }).join('');
  wrap.querySelectorAll('.watch-toggle').forEach((el) => el.addEventListener('change', async () => { state.watchlist[el.dataset.idx].enabled = el.checked; await api.setWatchlist(state.watchlist); checkWatchlistAlerts(); renderWatchlist(); }));
  wrap.querySelectorAll('.watch-dir').forEach((el) => el.addEventListener('change', async () => { state.watchlist[el.dataset.idx].alertType = el.value; await api.setWatchlist(state.watchlist); checkWatchlistAlerts(); renderWatchlist(); }));
  wrap.querySelectorAll('.watch-target').forEach((el) => el.addEventListener('change', async () => { state.watchlist[el.dataset.idx].targetPriceEx = Number(el.value) || 0; await api.setWatchlist(state.watchlist); checkWatchlistAlerts(); renderWatchlist(); }));
  wrap.querySelectorAll('.watch-del').forEach((el) => el.addEventListener('click', async () => { state.watchlist.splice(Number(el.dataset.idx), 1); await api.setWatchlist(state.watchlist); checkWatchlistAlerts(); renderWatchlist(); }));
}

// ==================== TAB 6: CALCULATOR, PASSIVE OCR (#1) & GOLD BALANCE (#5) ====================
function onCalcItemChanged(updatePrices = true) {
  if (!state.market) return;
  const item = state.market.items.find((i) => i.apiId === document.getElementById('calcItemSelect').value);
  const quote = state.market.items.find((i) => i.apiId === document.getElementById('calcQuoteSelect').value);
  if (!item || !quote) return;
  document.getElementById('calcItemGold').value = item.estGoldPerUnit || 200;
  document.getElementById('calcQuoteGold').value = quote.estGoldPerUnit || 160;
  if (updatePrices && quote.priceEx > 0) {
    const fair = item.priceEx / quote.priceEx;
    document.getElementById('calcBuyPrice').value = Number((fair * 0.965).toFixed(fair >= 10 ? 2 : 3));
    document.getElementById('calcSellPrice').value = Number((fair * 1.035).toFixed(fair >= 10 ? 2 : 3));
  }
  recalcManualFlip();
}

let lastCalcResult = null;
async function recalcManualFlip() {
  if (!state.market) return;
  const quoteId = document.getElementById('calcQuoteSelect').value;
  const quote = state.market.items.find((i) => i.apiId === quoteId);
  const res = await api.calculateManualFlip({
    buyPrice: Number(document.getElementById('calcBuyPrice').value) || 0,
    sellPrice: Number(document.getElementById('calcSellPrice').value) || 0,
    quantity: Number(document.getElementById('calcQty').value) || 0,
    quotePriceEx: quote?.priceEx || 1,
    itemGoldPerUnit: Number(document.getElementById('calcItemGold').value) || 0,
    quoteGoldPerUnit: Number(document.getElementById('calcQuoteGold').value) || 0,
    goldValueExPer10k: Number(document.getElementById('calcGoldOpp').value) || 0,
  });
  lastCalcResult = res;
  document.getElementById('calcResSpread').textContent = `${res.spreadPct >= 0 ? '+' : ''}${res.spreadPct.toFixed(2)}%`;
  document.getElementById('calcResDiv').textContent = `${res.profitDiv >= 0 ? '+' : ''}${fmtNum(res.profitDiv, 2)} Div`;
  document.getElementById('calcResEx').textContent = `${res.profitEx >= 0 ? '+' : ''}${fmtNum(res.profitEx, 1)} Ex`;
  document.getElementById('calcResGold').textContent = `${fmtGold(res.totalGold)} Gold`;
  document.getElementById('calcResEff').textContent = `${fmtNum(res.exPer10kGold, 1)} Ex / 10k`;
  document.getElementById('calcResNetEx').textContent = `${res.netProfitEx >= 0 ? '+' : ''}${fmtNum(res.netProfitEx, 1)} Ex`;
  const v = document.getElementById('calcVerdict');
  v.className = `verdict-banner verdict-${res.efficiency.tier}`;
  const icon = res.efficiency.tier === 'elite' ? '🟢' : res.efficiency.tier === 'good' ? '🟡' : res.efficiency.tier === 'moderate' ? '🟠' : '🔴';
  v.textContent = `${icon} ${res.efficiency.label.toUpperCase()}`;
  const qLabel = shortCurrName(quote?.text || quoteId);
  document.getElementById('calcBreakdown').innerHTML = `<b>Investimento:</b> ${fmtExact(res.totalCostQuote)} ${escHtml(qLabel)} • <b>Retorno:</b> ${fmtExact(res.totalRevenueQuote)} ${escHtml(qLabel)}<br/><b>Gold:</b> Compra ${fmtGold(res.buyGold)} + Venda ${fmtGold(res.sellGold)} = <b>${fmtGold(res.totalGold)} Gold</b>`;
}

async function recalcGoldBalance() {
  if (!state.market) return;
  const goldFarmPerHour = Number(document.getElementById('gbGoldPerHour').value) || 250000;
  const mapLootDivPerHour = Number(document.getElementById('gbMapLootDiv').value) || 0;
  const exPer10kGold = Number(document.getElementById('gbFlipEff').value) || 0;
  const res = await api.calculateGoldBalance({ goldFarmPerHour, mapLootDivPerHour, exPer10kGold });

  document.getElementById('gbResGoldDiv').textContent = `+${fmtNum(res.goldValueDivPerHr, 2)} Div/h`;
  document.getElementById('gbResCombined').textContent = `${fmtNum(res.combinedDivPerHour, 2)} Div/h`;
  document.getElementById('gbResUplift').textContent = `${res.flipUpliftPct >= 0 ? '+' : ''}${res.flipUpliftPct.toFixed(0)}%`;
  document.getElementById('gbResMinutes').textContent = `${res.mapMinutesPerFlipHour} min`;
  document.getElementById('gbExplanation').innerHTML = `
    Cada <b>1 hora de mapa</b> gera <b>${fmtGold(res.goldPerHr)} Gold</b>, que convertido em flips de <b>${fmtNum(res.eff, 0)} Ex/10k Gold</b> rende <b>+${fmtNum(res.goldValueExPerHr, 0)} Ex (+${fmtNum(res.goldValueDivPerHr, 2)} Div)</b> extras!<br/>
    Seu ritmo ativo puro na Ange chega a <b class="text-div">${fmtNum(res.pureFlipDivPerHour, 2)} Div/h</b> enquanto tiver Gold.
  `;
}

// OCR Capture & Interactive Crop Modal (#1)
function openOcrModalWithCapture(cap) {
  if (!cap?.ok || !cap.pngDataUrl) {
    showToast(`Falha ao capturar tela: ${cap?.error || 'desconhecido'}`);
    return;
  }
  switchTab('calculator');
  document.querySelector('[data-csub="orderbook"]').click();
  const modal = document.getElementById('ocrModal');
  modal.classList.remove('hidden');
  document.getElementById('ocrStatusText').textContent = 'Arraste sobre o Order Book da Ange e clique em Ler Números.';

  const img = new Image();
  img.onload = () => {
    state.ocr.img = img;
    if (!state.ocr.crop) {
      // Default center-right Ange crop area (normalized 0..1)
      state.ocr.crop = { x: 0.3, y: 0.25, w: 0.4, h: 0.4 };
    }
    drawOcrCanvas();
  };
  img.src = cap.pngDataUrl;
}

function drawOcrCanvas() {
  const canvas = document.getElementById('ocrCanvas');
  const wrap = document.getElementById('ocrCanvasWrap');
  const img = state.ocr.img;
  if (!img) return;

  const scale = Math.min(wrap.clientWidth / img.width, wrap.clientHeight / img.height);
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);

  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  if (state.ocr.crop) {
    const c = state.ocr.crop;
    const rx = c.x * canvas.width;
    const ry = c.y * canvas.height;
    const rw = c.w * canvas.width;
    const rh = c.h * canvas.height;

    ctx.fillStyle = 'rgba(0, 0, 0, 0.52)';
    ctx.fillRect(0, 0, canvas.width, ry);
    ctx.fillRect(0, ry + rh, canvas.width, canvas.height - (ry + rh));
    ctx.fillRect(0, ry, rx, rh);
    ctx.fillRect(rx + rw, ry, canvas.width - (rx + rw), rh);

    ctx.strokeStyle = '#f4d684';
    ctx.lineWidth = 2;
    ctx.strokeRect(rx, ry, rw, rh);
  }
}

async function runOcrOnSelectedCrop() {
  const img = state.ocr.img;
  const c = state.ocr.crop;
  if (!img || !c || c.w < 0.02 || c.h < 0.02) {
    showToast('Arraste uma região válida sobre os números da Ange.');
    return;
  }

  const statusEl = document.getElementById('ocrStatusText');
  statusEl.textContent = '⏳ Rodando OCR local (tesseract.js)...';
  document.getElementById('btnOcrRun').disabled = true;

  try {
    // Save crop box for future 1-click captures
    api.updateSettings({ ocrCropBox: c });

    // Extract cropped region at native resolution with 2x upscale + contrast boost for crisp OCR
    const off = document.createElement('canvas');
    const sx = Math.round(c.x * img.width);
    const sy = Math.round(c.y * img.height);
    const sw = Math.max(10, Math.round(c.w * img.width));
    const sh = Math.max(10, Math.round(c.h * img.height));
    off.width = sw * 2;
    off.height = sh * 2;
    const octx = off.getContext('2d');
    octx.filter = 'contrast(160%) grayscale(100%)';
    octx.drawImage(img, sx, sy, sw, sh, 0, 0, off.width, off.height);

    const res = await api.recognizeOcrCrop(off.toDataURL('image/png'));
    if (!res.ok) throw new Error(res.error);

    markOnboardingStep('usedInspectorOrOcr');
    if (res.suggestedBid !== null && res.suggestedAsk !== null) {
      document.getElementById('calcBuyPrice').value = res.suggestedBid;
      document.getElementById('calcSellPrice').value = res.suggestedAsk;
      recalcManualFlip();
      document.getElementById('ocrModal').classList.add('hidden');
      showToast(`📸 OCR (${res.confidence}%): Bid ${res.suggestedBid} / Ask ${res.suggestedAsk} preenchidos!`);
    } else {
      statusEl.innerHTML = `<span class="text-amber">Nenhum par de números claro encontrado (${res.confidence}%). Detectado: "${escHtml(res.rawText.slice(0, 60))}" — tente selecionar mais perto dos números.</span>`;
    }
  } catch (err) {
    statusEl.innerHTML = `<span class="text-red">Erro OCR: ${escHtml(err.message)}</span>`;
  } finally {
    document.getElementById('btnOcrRun').disabled = false;
  }
}

// ==================== TAB 7: CLIPBOARD & DUMP TAB COUNTER (#8) ====================
function addToDumpTab(data) {
  if (!data?.matched || !data.item) return;
  const bestSell = data.bestSellPairs?.[0];
  const bestTarget = bestSell ? state.market?.items?.find((x) => x.apiId === bestSell.toId)?.text : '';
  const existing = state.dumpItems.find((d) => d.apiId === data.item.apiId);
  if (existing) {
    existing.qty += data.valuation.stackSize;
  } else {
    state.dumpItems.unshift({
      apiId: data.item.apiId,
      name: data.item.text,
      iconUrl: data.item.iconUrl,
      qty: data.valuation.stackSize,
      unitEx: data.valuation.unitEx,
      unitDiv: data.valuation.unitDiv,
      bestSellText: bestTarget ? shortCurrName(bestTarget) : 'Divine/Ex',
    });
  }
  renderDumpTab();
}

function renderDumpTab() {
  const list = state.dumpItems;
  const totalEx = list.reduce((s, d) => s + d.qty * d.unitEx, 0);
  const totalDiv = list.reduce((s, d) => s + d.qty * d.unitDiv, 0);

  document.getElementById('dumpItemCount').textContent = list.length;
  document.getElementById('dumpTotalDiv').textContent = `${fmtNum(totalDiv, 2)} Divines`;
  document.getElementById('dumpTotalEx').textContent = `${fmtNum(totalEx, 0)} Exalted`;

  const badge = document.getElementById('badgeDumpCount');
  badge.classList.toggle('hidden', list.length === 0);
  badge.textContent = String(list.length);

  const wrap = document.getElementById('dumpItemsList');
  if (!list.length) {
    wrap.innerHTML = '<div class="empty-state small"><p>Vá apertando <b>Ctrl+C</b> nos itens do seu stash para acumular o total aqui!</p></div>';
    return;
  }
  wrap.innerHTML = list.map((d, idx) => `
    <div class="watch-row">
      <span class="curr-inline" style="flex:1;min-width:0">${iconImg(d.iconUrl)} <b>${d.qty}x</b> ${escHtml(d.name)}</span>
      <span class="text-dim" style="font-size:10px">→ ${escHtml(d.bestSellText)}</span>
      <span class="text-div" style="font-weight:700">${fmtNum(d.qty * d.unitDiv, 2)} Div</span>
      <button class="icon-btn btn-dump-del" data-idx="${idx}" style="width:19px;height:19px;font-size:9.5px">✕</button>
    </div>`).join('');

  wrap.querySelectorAll('.btn-dump-del').forEach((btn) => btn.addEventListener('click', () => {
    state.dumpItems.splice(Number(btn.dataset.idx), 1);
    renderDumpTab();
  }));
}

function renderClipboardResult(data) {
  const area = document.getElementById('clipboardResult');
  if (!data) { area.innerHTML = `<div class="empty-state"><div class="empty-icon">❓</div><h3>Sem item PoE 2 no clipboard</h3></div>`; return; }
  if (!data.matched) { area.innerHTML = `<div class="empty-state"><div class="empty-icon">📦</div><h3>${escHtml(data.parsed.name)} (x${data.parsed.stackSize})</h3><p>Não negociável no Currency Exchange.</p></div>`; return; }

  markOnboardingStep('usedInspectorOrOcr');
  const { item, valuation, bestSellPairs = [], relatedLoops = [] } = data;
  const pairsHtml = bestSellPairs.map((p) => {
    const target = state.market?.items?.find((i) => i.apiId === p.toId);
    return `<tr>
      <td><span class="curr-inline">${iconImg(target?.iconUrl)} <b>${escHtml(target?.text || p.toId)}</b></span></td>
      <td>${fmtExact(p.rate)}/un</td><td class="text-gold"><b>${fmtExact(p.rate * valuation.stackSize)}</b></td>
      <td class="${p.edgeAdvantagePct >= 0 ? 'text-green' : 'text-red'}"><b>${p.edgeAdvantagePct >= 0 ? '+' : ''}${p.edgeAdvantagePct.toFixed(1)}%</b></td>
    </tr>`;
  }).join('');

  const loopsHtml = relatedLoops.length
    ? relatedLoops.map((l) => `<div style="padding:5px 8px;background:rgba(34,197,94,0.1);border:1px solid rgba(34,197,94,0.3);border-radius:6px;font-size:11px">⚡ <b>${escHtml(l.pathNames.map(shortCurrName).join(' → '))}</b> <b class="text-green">+${l.profitPct.toFixed(1)}%</b></div>`).join('')
    : '<div class="text-dim" style="font-size:11px">Sem rotas ativas.</div>';

  area.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px">
      <div style="display:flex;align-items:center;gap:8px">
        ${iconImg(item.iconUrl, 'curr-icon-lg')}
        <div><h3 style="color:var(--gold-bright);font-size:14.5px">${escHtml(item.text)} <span class="text-dim">x${valuation.stackSize}</span></h3></div>
      </div>
      <div style="text-align:right">
        <div class="text-div" style="font-size:16px;font-weight:800">${fmtNum(valuation.stackDiv, 2)} Div</div>
        <div class="text-gold" style="font-size:12px;font-weight:700">${fmtNum(valuation.stackEx, 1)} Ex</div>
      </div>
    </div>
    <h4 style="color:var(--gold);margin-bottom:4px;font-size:11px">💎 MELHOR MOEDA PARA VENDER AGORA</h4>
    <table class="data-table" style="margin-bottom:10px"><thead><tr><th>Vender Por</th><th>/un</th><th>Total</th><th>Vantagem</th></tr></thead><tbody>${pairsHtml}</tbody></table>
    <h4 style="color:var(--gold);margin-bottom:4px;font-size:11px">⚡ ROTAS COM ESTE ITEM</h4>
    <div style="display:flex;flex-direction:column;gap:4px">${loopsHtml}</div>`;
}

// ==================== TAB 8: JOURNAL & PAPER TRADING (#10) ====================
function renderJournal() {
  const allTrades = state.trades || [];
  const realTrades = allTrades.filter((t) => !t.isPaper);
  const filtered = state.journalMode === 'real' ? realTrades : state.journalMode === 'paper' ? allTrades.filter((t) => t.isPaper) : allTrades;

  const totalEx = filtered.reduce((acc, t) => acc + (Number(t.profitEx) || 0), 0);
  const totalDiv = filtered.reduce((acc, t) => acc + (Number(t.profitDiv) || 0), 0);
  const totalGold = filtered.reduce((acc, t) => acc + (Number(t.goldSpent) || 0), 0);

  let hours = 1;
  if (filtered.length > 0) hours = Math.max(0.25, (Date.now() - filtered[filtered.length - 1].timestamp) / 3600000);
  const divPerHour = filtered.length > 0 ? totalDiv / hours : 0;
  const exPer10kGold = totalGold > 0 ? (totalEx / totalGold) * 10000 : 0;

  document.getElementById('jTotalDiv').textContent = `${totalDiv >= 0 ? '+' : ''}${fmtNum(totalDiv, 2)} Div`;
  document.getElementById('jTotalEx').textContent = `${totalEx >= 0 ? '+' : ''}${fmtNum(totalEx, 0)} Ex`;
  document.getElementById('jDivPerHour').textContent = `${fmtNum(divPerHour, 2)} Div/h`;
  document.getElementById('jGoldEff').textContent = totalGold > 0 ? `${fmtNum(exPer10kGold, 1)} Ex/10k` : '—';
  document.getElementById('jTradeCount').textContent = filtered.length;

  // Real-account Goal & Mini HUD Profit
  const realDivTotal = realTrades.reduce((a, t) => a + (Number(t.profitDiv) || 0), 0);
  document.getElementById('miniSessionProfit').textContent = `${realDivTotal >= 0 ? '+' : ''}${fmtNum(realDivTotal, 2)} Div`;
  const goal = Math.max(1, Number(state.settings.divineGoal) || 100);
  const pct = Math.max(0, Math.min(100, (realDivTotal / goal) * 100));
  document.getElementById('jGoalLabel').textContent = `${fmtNum(realDivTotal, 2)} / ${goal} Divines (${pct.toFixed(1)}%)`;
  document.getElementById('jGoalBar').style.width = `${pct}%`;

  const eqWrap = document.getElementById('jEquityChart');
  if (filtered.length < 2) {
    eqWrap.innerHTML = '<span class="text-dim" style="font-size:11px">Registre 2+ operações para gerar a curva.</span>';
  } else {
    const chrono = [...filtered].reverse();
    let cum = 0;
    const ptsVal = [0];
    for (const t of chrono) { cum += Number(t.profitDiv) || 0; ptsVal.push(cum); }
    const minV = Math.min(...ptsVal), maxV = Math.max(...ptsVal), span = maxV - minV || 1;
    const W = 380, H = 90, pad = 8;
    const coords = ptsVal.map((v, i) => `${(pad + (i / (ptsVal.length - 1)) * (W - pad * 2)).toFixed(1)},${(H - pad - ((v - minV) / span) * (H - pad * 2)).toFixed(1)}`);
    const lineCol = state.journalMode === 'paper' ? '#f59e0b' : '#60a5fa';
    eqWrap.innerHTML = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:100%" preserveAspectRatio="none">
      <polygon points="${pad},${H - pad} ${coords.join(' ')} ${W - pad},${H - pad}" fill="${lineCol}" fill-opacity="0.18" />
      <polyline points="${coords.join(' ')}" fill="none" stroke="${lineCol}" stroke-width="2.2" />
    </svg>`;
  }

  const rankMap = new Map();
  for (const t of filtered) {
    const k = t.itemKey || t.label;
    const prev = rankMap.get(k) || { label: k, div: 0, count: 0 };
    prev.div += Number(t.profitDiv) || 0; prev.count += 1;
    rankMap.set(k, prev);
  }
  const top5 = Array.from(rankMap.values()).sort((a, b) => b.div - a.div).slice(0, 5);
  document.getElementById('jTopRanking').innerHTML = top5.length
    ? top5.map((r, i) => `<div class="rank-row"><span><b>#${i + 1}</b> ${escHtml(r.label)} <span class="text-dim">(${r.count}x)</span></span><b class="text-div">+${fmtNum(r.div, 2)} Div</b></div>`).join('')
    : '<div class="text-dim" style="font-size:11px">Sem ranking ainda.</div>';

  const list = document.getElementById('jTradeList');
  if (!filtered.length) { list.innerHTML = '<div class="empty-state small"><p>Nenhum registro nesse modo.</p></div>'; return; }
  list.innerHTML = filtered.map((t) => {
    const dt = new Date(t.timestamp).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const pBadge = t.isPaper ? '<span class="score-pill score-mid" style="margin-right:5px">🧪 PAPER</span>' : '';
    return `
      <div class="route-card" style="cursor:default">
        <div class="route-top">
          <div><div style="font-weight:700">${pBadge}${escHtml(t.label)}</div><div class="text-dim" style="font-size:10.5px">${dt} ${t.goldSpent ? `• Gold: ${fmtGold(t.goldSpent)}` : ''}</div></div>
          <div style="display:flex;align-items:center;gap:7px">
            <div style="text-align:right"><div class="text-div" style="font-weight:800">+${fmtNum(t.profitDiv, 2)} Div</div><div class="text-green" style="font-size:10.5px">+${fmtNum(t.profitEx, 0)} Ex</div></div>
            <button class="icon-btn btn-del-trade" data-id="${escHtml(t.id)}">✕</button>
          </div>
        </div>
      </div>`;
  }).join('');
  list.querySelectorAll('.btn-del-trade').forEach((btn) => btn.addEventListener('click', async () => { state.trades = await api.deleteTrade(btn.dataset.id); renderJournal(); }));
}

// ==================== SETTINGS HELPERS ====================
async function loadClientLogStatus() {
  const st = await api.getClientLogStatus();
  document.getElementById('cfgClientLogEnabled').checked = st.enabled;
  document.getElementById('cfgClientLogPath').value = st.path || st.detectedPath || '';
  document.getElementById('cfgAutoShowHub').checked = st.autoShowInHideout;
  document.getElementById('cfgAutoHideMap').checked = st.autoClickThroughInMap;
  if (st.lastZone) updateZonePill(st.lastZone);
}

function updateZonePill(z) {
  const el = document.getElementById('zoneStatusPill');
  el.classList.remove('hidden');
  el.textContent = `${z.isSafeHub ? '🏠' : '⚔️'} ${z.zoneName}`;
}

function renderGoldOverridesList() {
  const entries = Object.entries(state.settings.goldOverrides || {});
  const wrap = document.getElementById('goldOverridesList');
  if (!entries.length) { wrap.innerHTML = '<div class="empty-state small"><p>Usando modelo padrão de Gold.</p></div>'; return; }
  wrap.innerHTML = entries.map(([apiId, val]) => {
    const it = state.market?.items?.find((x) => x.apiId === apiId);
    return `<div class="watch-row"><span><b>${escHtml(it?.text || apiId)}</b></span><span class="text-amber"><b>${val} Gold/un</b></span><button class="icon-btn btn-del-gov" data-id="${escHtml(apiId)}" style="width:19px;height:19px;font-size:9.5px">✕</button></div>`;
  }).join('');
  wrap.querySelectorAll('.btn-del-gov').forEach((btn) => btn.addEventListener('click', async () => {
    state.settings.goldOverrides = await api.setGoldOverride({ apiId: btn.dataset.id, goldPerUnit: null });
    renderGoldOverridesList(); runArbitrageScan();
  }));
}

// ==================== EVENTS ====================
function switchTab(tabName) {
  document.querySelectorAll('.nav-item').forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === tabName));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabName}`));
}

function bindEvents() {
  document.querySelectorAll('.nav-item').forEach((btn) => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));

  // Onboarding
  document.getElementById('btnShowOnboarding').addEventListener('click', () => {
    switchTab('arbitrage');
    state.settings.onboarding = { ...(state.settings.onboarding || {}), dismissed: false };
    api.updateSettings({ onboarding: { dismissed: false } });
    document.getElementById('onboardingBanner').classList.remove('hidden');
  });
  document.getElementById('btnDismissOnboarding').addEventListener('click', () => {
    state.settings.onboarding = { ...(state.settings.onboarding || {}), dismissed: true };
    api.updateSettings({ onboarding: { dismissed: true } });
    document.getElementById('onboardingBanner').classList.add('hidden');
  });

  // Presets & Gold Plan
  document.querySelectorAll('.preset-btn').forEach((btn) => btn.addEventListener('click', () => applyStrategyPreset(btn.dataset.preset)));
  document.getElementById('btnToggleGoldPlan').addEventListener('click', () => document.getElementById('goldPlanBanner').classList.toggle('hidden'));

  // Subtabs: Bridges / Recipes / Standard
  document.querySelectorAll('[data-bsub]').forEach((btn) => btn.addEventListener('click', () => {
    document.querySelectorAll('[data-bsub]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    const v = btn.dataset.bsub;
    document.getElementById('bridgeSubView').classList.toggle('hidden', v !== 'bridge');
    document.getElementById('recipesSubView').classList.toggle('hidden', v !== 'recipes');
    document.getElementById('standardSubView').classList.toggle('hidden', v !== 'standard');
    if (v === 'standard' && !state.standardLoaded) loadStandardComparison();
  }));
  document.getElementById('btnRefreshStandard').addEventListener('click', () => loadStandardComparison());

  // Subtabs: Spreads
  document.querySelectorAll('[data-subtab]').forEach((btn) => btn.addEventListener('click', () => {
    document.querySelectorAll('[data-subtab]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    const isCross = btn.dataset.subtab === 'cross';
    document.getElementById('spreadCrossView').classList.toggle('hidden', !isCross);
    document.getElementById('spreadMmView').classList.toggle('hidden', isCross);
  }));

  // Subtabs: Market / Momentum
  document.querySelectorAll('[data-msub]').forEach((btn) => btn.addEventListener('click', () => {
    document.querySelectorAll('[data-msub]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    const isMom = btn.dataset.msub === 'momentum';
    document.getElementById('marketCatalogView').classList.toggle('hidden', isMom);
    document.getElementById('marketMomentumView').classList.toggle('hidden', !isMom);
    document.getElementById('btnRefreshMomentum').classList.toggle('hidden', !isMom);
    if (isMom && !state.momentumLoaded) loadMomentumScanner(false);
  }));
  document.getElementById('btnRefreshMomentum').addEventListener('click', () => loadMomentumScanner(true));

  // Subtabs: Calculator / Gold Balance
  document.querySelectorAll('[data-csub]').forEach((btn) => btn.addEventListener('click', () => {
    document.querySelectorAll('[data-csub]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    const isOb = btn.dataset.csub === 'orderbook';
    document.getElementById('calcOrderbookView').classList.toggle('hidden', !isOb);
    document.getElementById('calcGoldBalanceView').classList.toggle('hidden', isOb);
    if (!isOb) recalcGoldBalance();
  }));

  // Subtabs: Journal Mode (Real / Paper / All)
  document.querySelectorAll('[data-jmode]').forEach((btn) => btn.addEventListener('click', () => {
    document.querySelectorAll('[data-jmode]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.journalMode = btn.dataset.jmode;
    renderJournal();
  }));

  // Titlebar & Window Controls
  document.getElementById('leagueSelect').addEventListener('change', async (e) => {
    await api.updateSettings({ league: e.target.value });
    state.momentumLoaded = false; state.standardLoaded = false;
    loadMarket(true);
  });
  document.getElementById('btnRefresh').addEventListener('click', () => loadMarket(true));
  document.getElementById('opacitySlider').addEventListener('input', (e) => api.setOpacity(Number(e.target.value) / 100));
  document.getElementById('btnMiniMode').addEventListener('click', () => api.toggleMini());
  document.getElementById('btnMiniExpand').addEventListener('click', () => api.setMode('full'));
  document.getElementById('miniBestRoute').addEventListener('click', () => api.setMode('full'));
  document.getElementById('btnClickThrough').addEventListener('click', () => api.toggleClickThrough());
  document.getElementById('btnMiniLock').addEventListener('click', () => api.toggleClickThrough());
  document.getElementById('btnMinimize').addEventListener('click', () => api.minimize());
  document.getElementById('btnMiniHide').addEventListener('click', () => api.minimize());
  document.getElementById('btnClose').addEventListener('click', () => api.close());

  // Companion HUD
  document.getElementById('btnCompExpand').addEventListener('click', () => api.setMode('full'));
  document.getElementById('btnCompHide').addEventListener('click', () => api.minimize());
  document.getElementById('btnCompPrev').addEventListener('click', () => { if (state.companionSession?.stepIdx > 0) { state.companionSession.stepIdx--; renderCompanionStep(); } });
  document.getElementById('btnCompNext').addEventListener('click', async () => {
    const s = state.companionSession;
    if (!s) return;
    if (s.stepIdx < s.steps.length - 1) { s.stepIdx++; renderCompanionStep(); }
    else {
      const res = await api.addTrade({ label: s.title, type: 'arbitrage', profitEx: s.profitEx, profitDiv: s.profitDiv, goldSpent: s.totalGold });
      state.trades = res.trades; markOnboardingStep('loggedTrade'); renderJournal(); api.setMode('full');
      showToast(`Rota finalizada! +${fmtNum(s.profitDiv, 2)} Div salvo!`);
    }
  });

  // Arbitrage filters
  ['arbBaseCurrency', 'arbCapital', 'arbGoldBudget', 'arbMaxHops', 'arbMinVol', 'arbSlippage', 'arbGoldCostEx', 'arbSortBy'].forEach((id) => {
    document.getElementById(id).addEventListener('change', () => {
      if (id === 'arbCapital' || id === 'arbGoldBudget') markOnboardingStep('setBudget');
      runArbitrageScan();
    });
  });

  // Bridges & Recipes
  ['brFromCurrency', 'brToCurrency', 'brAmount', 'brMinVol'].forEach((id) => document.getElementById(id).addEventListener('change', () => runBridgeScan()));
  document.getElementById('btnSwapBridgeDir').addEventListener('click', () => {
    const f = document.getElementById('brFromCurrency'), t = document.getElementById('brToCurrency');
    const tmp = f.value; f.value = t.value; t.value = tmp; runBridgeScan();
  });
  document.getElementById('recTypeFilter').addEventListener('change', () => renderRecipesTable());
  document.getElementById('recProfitOnly').addEventListener('change', () => renderRecipesTable());
  document.getElementById('recMinVol').addEventListener('change', () => runRecipeScan());
  document.getElementById('spreadMinVol').addEventListener('change', () => runSpreadScan());

  // Orders
  document.getElementById('btnSaveOrder').addEventListener('click', async () => {
    if (state.activeOrders.length >= 10) return showToast('Limite de 10 slots da Ange atingido.');
    const itemId = document.getElementById('ordItemSelect').value;
    const item = state.market?.items?.find((x) => x.apiId === itemId);
    const quoteId = document.getElementById('ordQuote').value;
    const quote = state.market?.items?.find((x) => x.apiId === quoteId);
    const estEx = Number(document.getElementById('ordEstProfitEx').value) || 0;
    const res = await api.addOrder({
      itemApiId: itemId, itemName: item?.text || itemId, itemIcon: item?.iconUrl || '',
      side: document.getElementById('ordSide').value, quoteApiId: quoteId, quoteName: quote?.text || quoteId,
      targetPrice: Number(document.getElementById('ordPrice').value) || 0,
      quantity: Number(document.getElementById('ordQty').value) || 1,
      expectedProfitEx: estEx, expectedProfitDiv: estEx / (state.market?.divinePriceEx || 350),
      goldSpent: Number(document.getElementById('ordGold').value) || 0,
      isPaper: document.getElementById('ordIsPaper').checked,
    });
    state.activeOrders = res.activeOrders; renderActiveOrders(); showToast('Ordem adicionada!');
  });

  // Market & Alerts
  document.getElementById('marketSearch').addEventListener('input', () => renderMarketList());
  document.getElementById('marketCatFilter').addEventListener('change', () => renderMarketList());
  document.getElementById('marketSortBy').addEventListener('change', () => renderMarketList());
  document.getElementById('chkSoundAlerts').addEventListener('change', (e) => { state.settings.soundAlerts = e.target.checked; api.updateSettings({ soundAlerts: e.target.checked }); });

  // Calculator & Gold Balance
  document.getElementById('calcItemSelect').addEventListener('change', () => onCalcItemChanged(true));
  document.getElementById('calcQuoteSelect').addEventListener('change', () => onCalcItemChanged(true));
  ['calcQty', 'calcBuyPrice', 'calcSellPrice', 'calcItemGold', 'calcQuoteGold', 'calcGoldOpp'].forEach((id) => document.getElementById(id).addEventListener('input', () => recalcManualFlip()));
  document.getElementById('btnCalcSaveGold').addEventListener('click', async () => {
    const apiId = document.getElementById('calcItemSelect').value;
    const goldPerUnit = Number(document.getElementById('calcItemGold').value) || 0;
    state.settings.goldOverrides = await api.setGoldOverride({ apiId, goldPerUnit });
    renderGoldOverridesList(); runArbitrageScan(); showToast(`Gold salvo: ${goldPerUnit}/un!`);
  });
  document.getElementById('btnCalcToOrder').addEventListener('click', () => {
    const qty = Math.max(1, Number(document.getElementById('calcQty').value) || 1);
    prefillOrderForm(document.getElementById('calcItemSelect').value, 'buy', document.getElementById('calcQuoteSelect').value, Number(document.getElementById('calcBuyPrice').value) || 0, (lastCalcResult?.profitEx || 0) / qty, (lastCalcResult?.totalGold || 0) / qty);
  });
  document.getElementById('btnCalcLogTrade').addEventListener('click', async () => {
    if (!lastCalcResult) return;
    const itemId = document.getElementById('calcItemSelect').value;
    const item = state.market?.items?.find((i) => i.apiId === itemId);
    const res = await api.addTrade({ label: `Flip Ange: ${item?.text || itemId}`, itemKey: item?.text || itemId, type: 'spread', profitEx: lastCalcResult.profitEx, profitDiv: lastCalcResult.profitDiv, goldSpent: lastCalcResult.totalGold });
    state.trades = res.trades; markOnboardingStep('loggedTrade'); renderJournal(); showToast('Flip registrado!');
  });

  ['gbGoldPerHour', 'gbMapLootDiv', 'gbFlipEff'].forEach((id) => document.getElementById(id).addEventListener('input', () => {
    if (id === 'gbGoldPerHour') api.updateSettings({ goldFarmPerHour: Number(document.getElementById(id).value) || 250000 });
    recalcGoldBalance();
  }));
  document.getElementById('btnGbUseTopRoute').addEventListener('click', () => {
    if (state.arbLoops[0]) {
      document.getElementById('gbFlipEff').value = Math.round(state.arbLoops[0].exPer10kGold);
      recalcGoldBalance();
      showToast(`Eficiência da Top #1 Rota aplicada (${Math.round(state.arbLoops[0].exPer10kGold)} Ex/10k Gold)!`);
    }
  });

  // OCR Modal Events (#1)
  document.getElementById('btnOpenOcr').addEventListener('click', async () => openOcrModalWithCapture(await api.captureScreenOcr()));
  document.getElementById('btnOcrRecapture').addEventListener('click', async () => openOcrModalWithCapture(await api.captureScreenOcr()));
  document.getElementById('btnCloseOcrModal').addEventListener('click', () => document.getElementById('ocrModal').classList.add('hidden'));
  document.getElementById('btnOcrRun').addEventListener('click', () => runOcrOnSelectedCrop());

  const ocrCanvas = document.getElementById('ocrCanvas');
  ocrCanvas.addEventListener('mousedown', (e) => {
    const r = ocrCanvas.getBoundingClientRect();
    state.ocr.dragging = true;
    state.ocr.startX = (e.clientX - r.left) / r.width;
    state.ocr.startY = (e.clientY - r.top) / r.height;
  });
  ocrCanvas.addEventListener('mousemove', (e) => {
    if (!state.ocr.dragging) return;
    const r = ocrCanvas.getBoundingClientRect();
    const cx = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    const cy = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
    state.ocr.crop = { x: Math.min(state.ocr.startX, cx), y: Math.min(state.ocr.startY, cy), w: Math.abs(cx - state.ocr.startX), h: Math.abs(cy - state.ocr.startY) };
    drawOcrCanvas();
  });
  window.addEventListener('mouseup', () => { state.ocr.dragging = false; });

  // Clipboard & Dump Tab
  document.getElementById('chkClipboardWatch').addEventListener('change', (e) => { state.settings.clipboardWatch = e.target.checked; api.updateSettings({ clipboardWatch: e.target.checked }); });
  document.getElementById('chkDumpAutoAdd').addEventListener('change', (e) => { state.settings.clipboardDumpAutoAdd = e.target.checked; api.updateSettings({ clipboardDumpAutoAdd: e.target.checked }); });
  document.getElementById('btnInspectClipNow').addEventListener('click', async () => {
    const res = await api.inspectClipboard();
    renderClipboardResult(res);
    if (res?.matched && state.settings.clipboardDumpAutoAdd !== false) addToDumpTab(res);
  });
  document.getElementById('btnTestClipSample').addEventListener('click', async () => {
    await api.copyText(`Item Class: Stackable Currency\nRarity: Currency\nOmen of Light\n--------\nStack Size: 5/10`);
    const res = await api.inspectClipboard();
    renderClipboardResult(res);
    if (res?.matched && state.settings.clipboardDumpAutoAdd !== false) addToDumpTab(res);
    showToast('Exemplo de Omen of Light avaliado!');
  });
  document.getElementById('btnClearDump').addEventListener('click', () => { state.dumpItems = []; renderDumpTab(); });
  document.getElementById('btnLogDumpToJournal').addEventListener('click', async () => {
    if (!state.dumpItems.length) return showToast('Carrinho vazio.');
    const totalEx = state.dumpItems.reduce((s, d) => s + d.qty * d.unitEx, 0);
    const totalDiv = state.dumpItems.reduce((s, d) => s + d.qty * d.unitDiv, 0);
    const res = await api.addTrade({ label: `Loot Dump Tab (${state.dumpItems.length} tipos)`, itemKey: 'Dump Tab Loot', type: 'loot', profitEx: totalEx, profitDiv: totalDiv, goldSpent: 0 });
    state.trades = res.trades; state.dumpItems = []; markOnboardingStep('loggedTrade'); renderDumpTab(); renderJournal();
    showToast(`Loot de +${fmtNum(totalDiv, 2)} Div registrado!`);
  });

  // Journal
  document.getElementById('jGoalInput').addEventListener('change', async (e) => { state.settings.divineGoal = Math.max(1, Number(e.target.value) || 100); await api.updateSettings({ divineGoal: state.settings.divineGoal }); renderJournal(); });
  document.getElementById('btnExportCsv').addEventListener('click', async () => { const r = await api.exportJournalCsv(); if (r?.saved) showToast('CSV exportado!'); });
  document.getElementById('btnAddManualTrade').addEventListener('click', async () => {
    const label = document.getElementById('jNewLabel').value.trim() || 'Flip de Currency';
    const divInput = Number(document.getElementById('jNewDiv').value) || 0;
    const exInput = Number(document.getElementById('jNewEx').value) || 0;
    const goldSpent = Number(document.getElementById('jNewGold').value) || 0;
    const isPaper = document.getElementById('jNewPaper').checked;
    const divRate = state.market?.divinePriceEx || 350;
    const profitEx = exInput !== 0 ? exInput : divInput * divRate;
    const profitDiv = divInput !== 0 ? divInput : exInput / divRate;
    if (profitEx === 0 && profitDiv === 0) return showToast('Informe o lucro.');
    const res = await api.addTrade({ label, itemKey: label, type: 'manual', isPaper, profitEx, profitDiv, goldSpent });
    state.trades = res.trades; if (!isPaper) markOnboardingStep('loggedTrade');
    document.getElementById('jNewLabel').value = ''; document.getElementById('jNewDiv').value = '0'; document.getElementById('jNewEx').value = '0';
    renderJournal(); showToast('Operação salva!');
  });
  document.getElementById('btnClearPaperTrades').addEventListener('click', async () => { state.trades = await api.clearTrades(true); renderJournal(); showToast('Simulações limpas.'); });
  document.getElementById('btnClearTrades').addEventListener('click', async () => { state.trades = await api.clearTrades(false); renderJournal(); showToast('Histórico limpo.'); });

  // Settings: Theme, Scale, Focus Auto-Hide, Hotkeys, Client.txt, Webhooks, Backup, Gold Overrides
  document.getElementById('cfgTheme').addEventListener('change', (e) => {
    document.documentElement.setAttribute('data-theme', e.target.value);
    state.settings.theme = e.target.value;
    api.updateSettings({ theme: e.target.value });
  });
  document.getElementById('cfgUiScale').addEventListener('change', (e) => {
    const val = Number(e.target.value) || 1;
    state.settings.uiScale = val;
    api.updateSettings({ uiScale: val });
  });
  document.getElementById('cfgFocusAutoHide').addEventListener('change', (e) => {
    state.settings.focusAutoHide = e.target.checked;
    api.updateSettings({ focusAutoHide: e.target.checked });
    showToast(e.target.checked ? 'Auto-Ocultar fora do PoE 2 ativado!' : 'Auto-Ocultar desativado.');
  });

  document.getElementById('btnSaveHotkeys').addEventListener('click', async () => {
    const patch = {
      toggleOverlay: document.getElementById('cfgHkToggle').value.trim() || 'Alt+Q',
      toggleMini: document.getElementById('cfgHkMini').value.trim() || 'Alt+W',
      toggleClickThrough: document.getElementById('cfgHkClick').value.trim() || 'Alt+E',
      inspectClipboard: document.getElementById('cfgHkClip').value.trim() || 'Alt+D',
      ocrCapture: document.getElementById('cfgHkOcr').value.trim() || 'Alt+S',
    };
    const res = await api.updateHotkeys(patch);
    state.settings.hotkeys = res.hotkeys; updateHotkeyLabels(res.hotkeys);
    showToast('Atalhos globais atualizados!');
  });

  const saveClientLogCfg = async () => {
    await api.updateSettings({ clientLog: {
      enabled: document.getElementById('cfgClientLogEnabled').checked,
      path: document.getElementById('cfgClientLogPath').value,
      autoShowInHideout: document.getElementById('cfgAutoShowHub').checked,
      autoClickThroughInMap: document.getElementById('cfgAutoHideMap').checked,
    } });
    showToast('Client.txt atualizado!');
  };
  ['cfgClientLogEnabled', 'cfgAutoShowHub', 'cfgAutoHideMap'].forEach((id) => document.getElementById(id).addEventListener('change', saveClientLogCfg));
  document.getElementById('btnPickClientLog').addEventListener('click', async () => {
    const p = await api.pickClientLogFile();
    if (p) { document.getElementById('cfgClientLogPath').value = p; showToast('Client.txt selecionado!'); }
  });

  document.getElementById('btnSaveAlerts').addEventListener('click', async () => {
    const alerts = {
      desktopNotifications: document.getElementById('cfgDesktopNotif').checked,
      notifyHighScoreArb: document.getElementById('cfgNotifyHighArb').checked,
      discordWebhook: document.getElementById('cfgDiscordWebhook').value.trim(),
      telegramBotToken: document.getElementById('cfgTgToken').value.trim(),
      telegramChatId: document.getElementById('cfgTgChatId').value.trim(),
    };
    state.settings.alerts = alerts;
    await api.updateSettings({ alerts });
    showToast('Configurações de alertas e webhooks salvas!');
  });
  document.getElementById('btnTestWebhook').addEventListener('click', async () => {
    const res = await api.testWebhook({
      discordWebhook: document.getElementById('cfgDiscordWebhook').value.trim(),
      telegramBotToken: document.getElementById('cfgTgToken').value.trim(),
      telegramChatId: document.getElementById('cfgTgChatId').value.trim(),
    });
    showToast(`Teste enviado! Desktop: ${res.desktop ? 'OK' : '—'} | Discord: ${res.discord ? (res.discord.ok ? 'OK' : 'Erro') : '—'} | TG: ${res.telegram ? (res.telegram.ok ? 'OK' : 'Erro') : '—'}`);
  });

  document.getElementById('btnExportProfile').addEventListener('click', async () => {
    const res = await api.exportProfile();
    if (res?.saved) showToast(`Backup salvo em: ${res.filePath}`);
  });
  document.getElementById('btnImportProfile').addEventListener('click', async () => {
    const res = await api.importProfile();
    if (res?.imported && res.state) {
      hydrateFromState(res.state);
      renderJournal(); renderWatchlist(); renderGoldOverridesList(); renderOnboarding(); refreshActiveOrders();
      showToast('Perfil restaurado com sucesso!');
    } else if (res?.error) {
      showToast(`Erro ao restaurar: ${res.error}`);
    }
  });

  document.getElementById('btnAddGoldOverride').addEventListener('click', async () => {
    const apiId = document.getElementById('cfgGoldItemSelect').value;
    const goldPerUnit = Number(document.getElementById('cfgGoldValue').value) || 0;
    state.settings.goldOverrides = await api.setGoldOverride({ apiId, goldPerUnit });
    renderGoldOverridesList(); runArbitrageScan(); showToast(`Gold salvo: ${goldPerUnit}/un!`);
  });

  // Main Process Push Events
  api.onModeChanged(({ mode, isClickThrough }) => {
    document.getElementById('miniHud').classList.toggle('hidden', mode !== 'mini');
    document.getElementById('companionHud').classList.toggle('hidden', mode !== 'companion');
    document.getElementById('appShell').classList.toggle('hidden', mode !== 'full');
    document.getElementById('clickThroughBanner').classList.toggle('hidden', !isClickThrough);
    document.getElementById('appShell').classList.toggle('click-through-active', isClickThrough);
  });

  api.onClipboardInspected((data) => {
    renderClipboardResult(data);
    if (data?.matched) {
      if (state.settings.clipboardDumpAutoAdd !== false) addToDumpTab(data);
      showToast(`📋 ${data.item.text} x${data.valuation.stackSize} = ${fmtNum(data.valuation.stackDiv, 2)} Div`);
    }
  });

  api.onClipboardHotkey((data) => { switchTab('clipboard'); renderClipboardResult(data); });
  api.onZoneChanged((z) => { updateZonePill(z); showToast(`${z.isSafeHub ? '🏠 Hideout' : '⚔️ Mapa'}: ${z.zoneName}`); });
  api.onOcrCaptured((cap) => openOcrModalWithCapture(cap));
}

init();
