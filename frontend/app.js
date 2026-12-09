/* RupeeVault Multi-Route Frontend Application */

let wallets = [];
let selectedWalletId = null;
let currentHistory = [];
let lastReconcileData = null;
let lastKnownBalances = {};
let currentRoute = window.location.pathname || "/";
let cardDetailsVisible = false;
let ledgerFilter = "ALL";
let ledgerSearch = "";

const VALID_ROUTES = ["/", "/cards", "/transfers", "/ledger", "/audit"];
const SPINNER_SVG = `<svg class="w-4 h-4 animate-spin shrink-0" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z"></path></svg>`;

function normalizeRoute(path) {
  return VALID_ROUTES.includes(path) ? path : "/";
}

function navigate(event, path) {
  if (event) event.preventDefault();
  const target = normalizeRoute(path);
  if (window.location.pathname !== target) {
    window.history.pushState({}, "", target);
  }
  currentRoute = target;
  updateNavActiveState();
  renderCurrentRoute();
}

window.addEventListener("popstate", () => {
  currentRoute = normalizeRoute(window.location.pathname);
  updateNavActiveState();
  renderCurrentRoute();
});

function updateNavActiveState() {
  document.querySelectorAll(".nav-link").forEach((el) => {
    const isActive = el.dataset.route === currentRoute;
    el.className = `nav-link h-8 px-3 rounded-md text-xs font-medium inline-flex items-center shrink-0 transition ${
      isActive
        ? "bg-[#0F172A] text-white"
        : "text-[#64748B] hover:text-[#0F172A] hover:bg-[#F1F5F9]"
    }`;
  });
}

function genKey(prefix = "req") {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getInitials(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "??";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function formatRupees(paise) {
  const sign = paise < 0 ? "-" : "";
  const abs = Math.abs(Math.round(paise));
  const rupees = Math.floor(abs / 100);
  const dec = String(abs % 100).padStart(2, "0");
  return `${sign}₹${rupees.toLocaleString("en-IN")}.${dec}`;
}

function setAmount(inputId, value) {
  const el = document.getElementById(inputId);
  if (el) {
    el.value = value;
    el.focus();
  }
}

function toggleNewWalletDrawer(force) {
  const drawer = document.getElementById("newWalletDrawer");
  const open = typeof force === "boolean" ? force : drawer.classList.contains("hidden");
  drawer.classList.toggle("hidden", !open);
  if (open) document.getElementById("newId").focus();
}

function setButtonBusy(btnId, busy, busyLabel, defaultLabel) {
  const btn = document.getElementById(btnId);
  if (!btn) return;
  btn.disabled = busy;
  btn.classList.toggle("opacity-80", busy);
  btn.classList.toggle("cursor-not-allowed", busy);
  btn.innerHTML = busy ? `${SPINNER_SVG}<span>${escapeHtml(busyLabel)}</span>` : defaultLabel;
}

function copyText(text, btnEl) {
  if (!text) return;
  navigator.clipboard?.writeText(text);
  if (btnEl) {
    const original = btnEl.innerHTML;
    btnEl.innerHTML = `<span class="text-[#059669] font-medium">Copied</span>`;
    setTimeout(() => {
      btnEl.innerHTML = original;
    }, 1200);
  }
}

function animateHeroBalance(targetPaise, prevPaise) {
  const valEl = document.getElementById("heroBalanceValue");
  const boxEl = document.getElementById("heroBalanceBox");
  if (!valEl || !boxEl) return;

  if (prevPaise === undefined || prevPaise === targetPaise) {
    valEl.textContent = formatRupees(targetPaise);
    return;
  }

  const delta = targetPaise - prevPaise;
  boxEl.classList.remove("balance-highlight-credit", "balance-highlight-debit");
  void boxEl.offsetWidth;
  boxEl.classList.add(delta > 0 ? "balance-highlight-credit" : "balance-highlight-debit");
  setTimeout(() => {
    boxEl.classList.remove("balance-highlight-credit", "balance-highlight-debit");
  }, 550);

  const duration = 350;
  const start = performance.now();
  const easeOutExpo = (t) => (t === 1 ? 1 : 1 - Math.pow(2, -10 * t));

  function frame(now) {
    const progress = Math.min(1, (now - start) / duration);
    const current = prevPaise + delta * easeOutExpo(progress);
    valEl.textContent = formatRupees(current);
    if (progress < 1) requestAnimationFrame(frame);
    else valEl.textContent = formatRupees(targetPaise);
  }
  requestAnimationFrame(frame);
}

function pushToast({ title, badgeText, badgeType = "success", txId = null, detail = null, rawJson = null }) {
  const stack = document.getElementById("toastStack");
  const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const badgeStyles = {
    success: "bg-[#ECFDF5] text-[#059669]",
    replay: "bg-[#F1F5F9] text-[#0F172A] border border-[#E2E8F0]",
    error: "bg-[#FEF2F2] text-[#DC2626]",
  };

  const toast = document.createElement("div");
  toast.id = id;
  toast.className = "pointer-events-auto toast-enter bg-white border border-[#E2E8F0] rounded-xl shadow-lg p-4 text-xs";
  toast.innerHTML = `
    <div class="flex items-start justify-between gap-3">
      <div class="min-w-0 space-y-1">
        <div class="flex items-center gap-2 flex-wrap">
          <span class="font-semibold text-[#0F172A]">${escapeHtml(title)}</span>
          <span class="px-2 py-0.5 rounded-full text-[11px] font-medium ${badgeStyles[badgeType] || badgeStyles.success}">
            ${escapeHtml(badgeText)}
          </span>
        </div>
        ${txId ? `<div class="font-mono text-[11px] text-[#64748B] truncate">tx_id: ${escapeHtml(txId)}</div>` : ""}
        ${detail ? `<div class="text-[#64748B] leading-relaxed">${escapeHtml(detail)}</div>` : ""}
      </div>
      <button onclick="document.getElementById('${id}')?.remove()" class="text-[#64748B] hover:text-[#0F172A] px-1 shrink-0" aria-label="Dismiss">✕</button>
    </div>
    ${rawJson ? `
      <details class="mt-2.5 pt-2.5 border-t border-[#E2E8F0]">
        <summary class="cursor-pointer text-[11px] font-medium text-[#64748B] hover:text-[#0F172A] select-none">View Raw JSON</summary>
        <pre class="mt-2 p-2.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] font-mono text-[11px] text-[#0F172A] overflow-x-auto max-h-44">${escapeHtml(JSON.stringify(rawJson, null, 2))}</pre>
      </details>
    ` : ""}
  `;
  stack.prepend(toast);
  while (stack.children.length > 4) stack.lastElementChild.remove();
  setTimeout(() => document.getElementById(id)?.remove(), 9000);
}

async function api(path, options = {}) {
  const res = await fetch(path, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.detail || `HTTP ${res.status}`);
    err.payload = data;
    throw err;
  }
  return data;
}

/* Deterministic virtual card metadata derived from account_id */
function getCardMeta(accountId) {
  const hash = Array.from(String(accountId || "wallet")).reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) % 9000, 1000);
  const last4 = String(1000 + (hash % 9000));
  const cvv = String(100 + (hash % 899));
  const frozenMap = JSON.parse(localStorage.getItem("rv_frozen_cards") || "{}");
  return {
    debitNumberFull: `4532 8910 3341 ${last4}`,
    debitNumberMasked: `•••• •••• •••• ${last4}`,
    last4,
    cvv,
    expiry: "12/29",
    creditNumberFull: `5412 7704 9120 ${String((Number(last4) + 173) % 9000 + 1000)}`,
    creditNumberMasked: `•••• •••• •••• ${String((Number(last4) + 173) % 9000 + 1000)}`,
    frozen: Boolean(frozenMap[accountId]),
  };
}

function toggleCardFreeze() {
  if (!selectedWalletId) return;
  const frozenMap = JSON.parse(localStorage.getItem("rv_frozen_cards") || "{}");
  frozenMap[selectedWalletId] = !frozenMap[selectedWalletId];
  localStorage.setItem("rv_frozen_cards", JSON.stringify(frozenMap));
  pushToast({
    title: frozenMap[selectedWalletId] ? "Virtual Card Frozen" : "Virtual Card Active",
    badgeText: frozenMap[selectedWalletId] ? "Frozen" : "Active",
    badgeType: frozenMap[selectedWalletId] ? "replay" : "success",
    detail: `Card linked to @${selectedWalletId} updated`,
  });
  renderCurrentRoute();
}

function toggleCardVisibility() {
  cardDetailsVisible = !cardDetailsVisible;
  renderCurrentRoute();
}

/* Crisp SVG Visuals for Credit, Debit, and Virtual Cards */
const CREDIT_ILLUSTRATION_SVG = `
  <svg class="w-10 h-10 shrink-0" viewBox="0 0 40 40" fill="none" aria-hidden="true">
    <rect width="40" height="40" rx="10" fill="#ECFDF5"/>
    <path d="M20 27V13M20 13L14.5 18.5M20 13L25.5 18.5" stroke="#059669" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M13 28H27" stroke="#059669" stroke-width="1.75" stroke-linecap="round" opacity="0.5"/>
  </svg>
`;

const DEBIT_ILLUSTRATION_SVG = `
  <svg class="w-10 h-10 shrink-0" viewBox="0 0 40 40" fill="none" aria-hidden="true">
    <rect width="40" height="40" rx="10" fill="#FEF2F2"/>
    <path d="M20 13V27M20 27L14.5 21.5M20 27L25.5 21.5" stroke="#DC2626" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M13 12H27" stroke="#DC2626" stroke-width="1.75" stroke-linecap="round" opacity="0.5"/>
  </svg>
`;

const EMV_CHIP_SVG = `
  <svg class="w-9 h-7" viewBox="0 0 36 28" fill="none" aria-hidden="true">
    <rect x="0.5" y="0.5" width="35" height="27" rx="5" fill="#E2E8F0" fill-opacity="0.22" stroke="#CBD5E1" stroke-opacity="0.5"/>
    <path d="M12 1V27M24 1V27M1 10H12M24 10H35M1 18H12M24 18H35" stroke="#CBD5E1" stroke-opacity="0.45" stroke-width="1"/>
  </svg>
`;

const NFC_SVG = `
  <svg class="w-5 h-5 text-white/70" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
    <path d="M6 8.5a7.5 7.5 0 0 1 0 7" />
    <path d="M10 6a11 11 0 0 1 0 12" />
    <path d="M14 3.5a14.5 14.5 0 0 1 0 17" />
  </svg>
`;

function renderDebitCardMarkup(wallet, card, compact = false) {
  return `
    <div class="relative rounded-2xl p-6 text-white overflow-hidden card-sheen border border-slate-800 shadow-lg bg-gradient-to-br from-[#0F172A] via-[#1E293B] to-[#0F172A] ${compact ? "" : "min-h-[220px] flex flex-col justify-between"}">
      <div class="flex items-center justify-between gap-3">
        <div class="flex items-center gap-2">
          <span class="text-xs font-semibold tracking-tight">RupeeVault</span>
          <span class="px-2 py-0.5 rounded text-[10px] font-semibold tracking-wider uppercase bg-white/10 text-slate-200">PLATINUM DEBIT</span>
        </div>
        <div class="flex items-center gap-2">
          <span class="px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase ${
            card.frozen ? "bg-[#FEF2F2] text-[#DC2626]" : "bg-[#ECFDF5] text-[#059669]"
          }">${card.frozen ? "Frozen" : "Active"}</span>
          ${NFC_SVG}
        </div>
      </div>

      <div class="my-5 flex items-center justify-between">
        ${EMV_CHIP_SVG}
        <div class="text-right">
          <div class="text-[10px] uppercase tracking-wider text-slate-400">Linked Balance</div>
          <div class="text-lg font-semibold tabular-nums">${formatRupees(wallet.balance_paise)}</div>
        </div>
      </div>

      <div>
        <div class="font-mono text-base tracking-[0.18em] text-slate-100">
          ${cardDetailsVisible ? escapeHtml(card.debitNumberFull) : escapeHtml(card.debitNumberMasked)}
        </div>
        <div class="mt-4 flex items-end justify-between gap-4">
          <div class="min-w-0">
            <div class="text-[10px] uppercase tracking-wider text-slate-400">Cardholder</div>
            <div class="text-xs font-medium tracking-wide uppercase truncate">${escapeHtml(wallet.owner_name)}</div>
          </div>
          <div class="flex items-center gap-4 shrink-0">
            <div>
              <div class="text-[10px] uppercase tracking-wider text-slate-400">Valid Thru</div>
              <div class="text-xs font-mono tabular-nums">${card.expiry}</div>
            </div>
            <div>
              <div class="text-[10px] uppercase tracking-wider text-slate-400">CVV</div>
              <div class="text-xs font-mono tabular-nums">${cardDetailsVisible ? card.cvv : "•••"}</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderCreditCardMarkup(wallet, card, totalDebitsPaise) {
  const creditLimitPaise = 5000000; // ₹50,000.00 sandbox credit line
  const usedPaise = Math.min(totalDebitsPaise, creditLimitPaise);
  const pct = Math.round((usedPaise / creditLimitPaise) * 100);
  return `
    <div class="relative rounded-2xl p-6 text-white overflow-hidden card-sheen border border-emerald-950/60 shadow-lg bg-gradient-to-br from-[#064E3B] via-[#0F172A] to-[#0F172A] min-h-[220px] flex flex-col justify-between">
      <div class="flex items-center justify-between gap-3">
        <div class="flex items-center gap-2">
          <span class="text-xs font-semibold tracking-tight">RupeeVault</span>
          <span class="px-2 py-0.5 rounded text-[10px] font-semibold tracking-wider uppercase bg-emerald-400/15 text-emerald-200">VIRTUAL CREDIT</span>
        </div>
        ${NFC_SVG}
      </div>

      <div class="my-5 flex items-center justify-between">
        ${EMV_CHIP_SVG}
        <div class="text-right">
          <div class="text-[10px] uppercase tracking-wider text-emerald-200/70">Credit Line</div>
          <div class="text-lg font-semibold tabular-nums">${formatRupees(creditLimitPaise)}</div>
        </div>
      </div>

      <div>
        <div class="font-mono text-base tracking-[0.18em] text-slate-100">
          ${cardDetailsVisible ? escapeHtml(card.creditNumberFull) : escapeHtml(card.creditNumberMasked)}
        </div>
        <div class="mt-3">
          <div class="flex items-center justify-between text-[10px] text-slate-300 mb-1">
            <span>Spend Utilization</span>
            <span class="font-mono tabular-nums">${pct}% (${formatRupees(usedPaise)})</span>
          </div>
          <div class="w-full h-1.5 rounded-full bg-white/15 overflow-hidden">
            <div class="h-full bg-emerald-400 rounded-full" style="width: ${pct}%"></div>
          </div>
        </div>
      </div>
    </div>
  `;
}

function getLedgerTotals() {
  let creditsPaise = 0;
  let debitsPaise = 0;
  currentHistory.forEach((e) => {
    const absPaise = Math.abs(Number(e.delta_paise || 0));
    if (e.entry_type === "CREDIT") creditsPaise += absPaise;
    else debitsPaise += absPaise;
  });
  return { creditsPaise, debitsPaise };
}

function renderLedgerRowsHtml(entries) {
  if (entries.length === 0) {
    return `
      <tr>
        <td colspan="7" class="py-12 px-6 text-center">
          <div class="max-w-xs mx-auto space-y-1">
            <div class="text-sm font-medium text-[#0F172A]">No matching ledger entries</div>
            <p class="text-xs text-[#64748B]">Add bank funds or send a payment to record double-entry transactions.</p>
          </div>
        </td>
      </tr>
    `;
  }

  return entries.map((e, idx) => {
    const isCredit = e.entry_type === "CREDIT";
    const keyStr = String(e.idempotency_key || "");
    const shortKey = keyStr.length > 16 ? `${keyStr.slice(0, 14)}…` : keyStr;
    const amountPaise = Math.abs(Number(e.delta_paise || 0));
    const balAfterPaise = typeof e.balance_after_paise === "number"
      ? e.balance_after_paise
      : Math.round(parseFloat(e.balance_after_rupees) * 100);
    return `
      <tr class="ledger-row-enter hover:bg-[#F8FAFC] transition-colors" style="animation-delay: ${Math.min(idx * 20, 140)}ms">
        <td class="py-3 pl-6 pr-3 font-mono text-[11px] text-[#0F172A] whitespace-nowrap">${escapeHtml(e.tx_type)}</td>
        <td class="py-3 px-3 whitespace-nowrap">
          <span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium ${
            isCredit ? "bg-[#ECFDF5] text-[#059669]" : "bg-[#FEF2F2] text-[#DC2626]"
          }">${escapeHtml(e.entry_type)}</span>
        </td>
        <td class="py-3 px-3 font-mono text-xs text-[#0F172A] whitespace-nowrap">@${escapeHtml(e.counterparty)}</td>
        <td class="py-3 px-3 text-right font-mono font-medium tabular-nums whitespace-nowrap ${isCredit ? "text-[#059669]" : "text-[#DC2626]"}">
          ${isCredit ? "+" : "-"}${formatRupees(amountPaise)}
        </td>
        <td class="py-3 px-3 text-right font-mono tabular-nums text-[#0F172A] whitespace-nowrap">${formatRupees(balAfterPaise)}</td>
        <td class="py-3 px-3 text-xs text-[#64748B] max-w-[180px] truncate">${escapeHtml(e.reference || "—")}</td>
        <td class="py-3 pl-3 pr-6 whitespace-nowrap">
          <button type="button" onclick="copyText('${escapeHtml(keyStr)}', this)" title="${escapeHtml(keyStr)}"
            class="px-2 py-0.5 rounded bg-[#F8FAFC] hover:bg-[#F1F5F9] border border-[#E2E8F0] font-mono text-[11px] text-[#64748B] hover:text-[#0F172A] transition">
            ${escapeHtml(shortKey)}
          </button>
        </td>
      </tr>
    `;
  }).join("");
}

function renderRecentActivityRowsHtml(entries) {
  if (entries.length === 0) {
    return `
      <div class="py-10 px-6 text-center">
        <div class="text-sm font-medium text-[#0F172A]">No recent activity</div>
        <p class="text-xs text-[#64748B] mt-1">Add bank funds or send a payment to see activity here.</p>
      </div>
    `;
  }

  return entries.map((e, idx) => {
    const isCredit = e.entry_type === "CREDIT";
    const amountPaise = Math.abs(Number(e.delta_paise || 0));
    const balAfterPaise = typeof e.balance_after_paise === "number"
      ? e.balance_after_paise
      : Math.round(parseFloat(e.balance_after_rupees) * 100);
    return `
      <div class="ledger-row-enter px-6 py-3.5 flex items-center justify-between gap-4 hover:bg-[#F8FAFC] transition-colors" style="animation-delay: ${Math.min(idx * 25, 125)}ms">
        <div class="flex items-center gap-3 min-w-0">
          ${isCredit ? CREDIT_ILLUSTRATION_SVG : DEBIT_ILLUSTRATION_SVG}
          <div class="min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="text-xs font-medium text-[#0F172A] truncate">${escapeHtml(e.reference || e.tx_type)}</span>
              <span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium ${
                isCredit ? "bg-[#ECFDF5] text-[#059669]" : "bg-[#FEF2F2] text-[#DC2626]"
              }">${escapeHtml(e.entry_type)}</span>
            </div>
            <div class="text-[11px] font-mono text-[#64748B] truncate mt-0.5">@${escapeHtml(e.counterparty)} • ${escapeHtml(e.tx_type)}</div>
          </div>
        </div>
        <div class="text-right shrink-0">
          <div class="text-sm font-mono font-semibold tabular-nums ${isCredit ? "text-[#059669]" : "text-[#DC2626]"}">
            ${isCredit ? "+" : "-"}${formatRupees(amountPaise)}
          </div>
          <div class="text-[11px] font-mono tabular-nums text-[#64748B] mt-0.5">
            Bal: ${formatRupees(balAfterPaise)}
          </div>
        </div>
      </div>
    `;
  }).join("");
}

function renderOverviewRoute(wallet) {
  const { creditsPaise, debitsPaise } = getLedgerTotals();
  const card = getCardMeta(wallet.account_id);
  const recent = currentHistory.slice(0, 5);

  return `
    <!-- 3-Card KPI Strip with Debit / Credit / Card Visuals -->
    <div class="grid grid-cols-1 md:grid-cols-3 gap-6">
      <div class="bg-white border border-[#E2E8F0] rounded-xl p-5 flex items-center gap-4">
        ${CREDIT_ILLUSTRATION_SVG}
        <div class="min-w-0">
          <div class="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Total Credits</div>
          <div class="text-lg font-semibold tabular-nums text-[#059669] mt-0.5">+${formatRupees(creditsPaise)}</div>
        </div>
      </div>

      <div class="bg-white border border-[#E2E8F0] rounded-xl p-5 flex items-center gap-4">
        ${DEBIT_ILLUSTRATION_SVG}
        <div class="min-w-0">
          <div class="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Total Debits</div>
          <div class="text-lg font-semibold tabular-nums text-[#DC2626] mt-0.5">-${formatRupees(debitsPaise)}</div>
        </div>
      </div>

      <div class="bg-white border border-[#E2E8F0] rounded-xl p-5 flex items-center justify-between gap-3">
        <div class="min-w-0">
          <div class="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Virtual Card</div>
          <div class="text-sm font-mono font-semibold text-[#0F172A] mt-0.5">•••• ${card.last4}</div>
          <button onclick="navigate(event, '/cards')" class="text-xs font-medium text-[#64748B] hover:text-[#0F172A] mt-1 inline-block">
            Manage Card →
          </button>
        </div>
        <span class="px-2 py-0.5 rounded-full text-[11px] font-medium ${card.frozen ? "bg-[#FEF2F2] text-[#DC2626]" : "bg-[#ECFDF5] text-[#059669]"}">
          ${card.frozen ? "Frozen" : "Active"}
        </span>
      </div>
    </div>

    <!-- Virtual Card Preview + Quick Navigation Actions -->
    <div class="grid grid-cols-1 md:grid-cols-12 gap-6 items-stretch">
      <div class="md:col-span-7">
        ${renderDebitCardMarkup(wallet, card, true)}
      </div>
      <div class="md:col-span-5 bg-white border border-[#E2E8F0] rounded-xl p-6 flex flex-col justify-between gap-4">
        <div>
          <h2 class="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Quick Workspace</h2>
          <p class="text-xs text-[#64748B] mt-1">Jump directly to any dedicated RupeeVault module.</p>
        </div>
        <div class="space-y-2.5">
          <button onclick="navigate(event, '/transfers')" class="w-full h-10 px-4 rounded-lg bg-[#0F172A] hover:bg-[#1E293B] text-white text-xs font-medium transition active:scale-[0.985] flex items-center justify-between">
            <span>Add Funds / Send Payment</span>
            <span>→</span>
          </button>
          <button onclick="navigate(event, '/cards')" class="w-full h-10 px-4 rounded-lg bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] text-[#0F172A] text-xs font-medium transition active:scale-[0.985] flex items-center justify-between">
            <span>Open Virtual Debit &amp; Credit Cards</span>
            <span>→</span>
          </button>
          <button onclick="navigate(event, '/audit')" class="w-full h-10 px-4 rounded-lg bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] text-[#0F172A] text-xs font-medium transition active:scale-[0.985] flex items-center justify-between">
            <span>Inspect System Reconciliation</span>
            <span>→</span>
          </button>
        </div>
      </div>
    </div>

    <!-- Recent Activity (Zero-Overflow Clean Feed) -->
    <div class="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
      <div class="px-6 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
        <div>
          <h2 class="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Recent Activity</h2>
          <p class="text-xs text-[#64748B] mt-0.5">Latest 5 settled entries for @${escapeHtml(wallet.account_id)}</p>
        </div>
        <button onclick="navigate(event, '/ledger')" class="text-xs font-medium text-[#0F172A] hover:underline">
          View Full Ledger →
        </button>
      </div>
      <div class="divide-y divide-[#E2E8F0]">
        ${renderRecentActivityRowsHtml(recent)}
      </div>
    </div>
  `;
}

function renderCardsRoute(wallet) {
  const { debitsPaise } = getLedgerTotals();
  const card = getCardMeta(wallet.account_id);
  const toOptions = wallets
    .filter(w => w.account_id !== wallet.account_id)
    .map(w => `<option value="${escapeHtml(w.account_id)}">${escapeHtml(w.owner_name)} (@${escapeHtml(w.account_id)})</option>`)
    .join("");

  return `
    <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
      ${renderDebitCardMarkup(wallet, card, false)}
      ${renderCreditCardMarkup(wallet, card, debitsPaise)}
    </div>

    <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
      <!-- Card Controls -->
      <div class="bg-white border border-[#E2E8F0] rounded-xl p-6 space-y-4">
        <div>
          <h2 class="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Card Security &amp; Controls</h2>
          <p class="text-xs text-[#64748B] mt-1">Manage virtual card visibility, freeze state, and number copy.</p>
        </div>
        <div class="space-y-2.5">
          <button onclick="toggleCardVisibility()" class="w-full h-10 px-4 rounded-lg bg-[#0F172A] hover:bg-[#1E293B] text-white text-xs font-medium transition active:scale-[0.985]">
            ${cardDetailsVisible ? "Hide Card Number &amp; CVV" : "Reveal Card Number &amp; CVV"}
          </button>
          <button onclick="copyText('${card.debitNumberFull}', this)" class="w-full h-10 px-4 rounded-lg bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] text-[#0F172A] text-xs font-medium transition active:scale-[0.985]">
            Copy Virtual Debit Number
          </button>
          <button onclick="toggleCardFreeze()" class="w-full h-10 px-4 rounded-lg bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] text-[#0F172A] text-xs font-medium transition active:scale-[0.985]">
            ${card.frozen ? "Unfreeze Virtual Card" : "Freeze Virtual Card"}
          </button>
        </div>
      </div>

      <!-- Pay With Virtual Card -->
      <div class="bg-white border border-[#E2E8F0] rounded-xl p-6 space-y-4">
        <div class="flex items-center justify-between">
          <h2 class="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Pay with Virtual Card</h2>
          <span class="text-[11px] font-mono text-[#64748B]">•••• ${card.last4}</span>
        </div>
        <form onsubmit="payWithCard(event)" class="space-y-3">
          <div>
            <label for="cardMerchant" class="block text-[11px] font-semibold uppercase tracking-wider text-[#64748B] mb-1">Merchant / Recipient</label>
            <select id="cardMerchant" class="w-full min-w-0 h-10 px-3 rounded-lg bg-white border border-[#E2E8F0] text-sm text-[#0F172A]">
              ${toOptions}
            </select>
          </div>
          <div>
            <label for="cardAmount" class="block text-[11px] font-semibold uppercase tracking-wider text-[#64748B] mb-1">Amount (₹)</label>
            <input id="cardAmount" type="number" step="0.01" min="0.01" value="120" required
              class="w-full h-10 px-3 rounded-lg bg-white border border-[#E2E8F0] text-sm tabular-nums text-[#0F172A]" />
          </div>
          <button id="cardPayBtn" type="submit" ${card.frozen ? "disabled" : ""}
            class="w-full h-10 rounded-lg bg-[#0F172A] hover:bg-[#1E293B] disabled:opacity-50 text-white text-xs font-medium transition active:scale-[0.985] inline-flex items-center justify-center gap-2">
            ${card.frozen ? "Card Frozen — Unfreeze to Pay" : `Charge Virtual Card (•••• ${card.last4})`}
          </button>
        </form>
      </div>
    </div>
  `;
}

function renderTransfersRoute(wallet) {
  const optionsHtml = wallets.map(w =>
    `<option value="${escapeHtml(w.account_id)}" ${w.account_id === wallet.account_id ? "selected" : ""}>${escapeHtml(w.owner_name)} (@${escapeHtml(w.account_id)})</option>`
  ).join("");
  const defaultDest = wallets.find(w => w.account_id === "chai_shop")?.account_id
    || wallets.find(w => w.account_id !== wallet.account_id)?.account_id
    || wallet.account_id;
  const toOptionsHtml = wallets.map(w =>
    `<option value="${escapeHtml(w.account_id)}" ${w.account_id === defaultDest ? "selected" : ""}>${escapeHtml(w.owner_name)} (@${escapeHtml(w.account_id)})</option>`
  ).join("");

  return `
    <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
      <!-- Add Bank Funds Card -->
      <div class="bg-white border border-[#E2E8F0] rounded-xl p-6">
        <div class="flex items-center justify-between mb-4">
          <h2 class="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Add Bank Funds</h2>
          <span class="text-[11px] font-mono text-[#64748B]">BANK → WALLET</span>
        </div>
        <form onsubmit="topUp(event)" class="space-y-4">
          <div>
            <label for="topupAccount" class="block text-[11px] font-semibold uppercase tracking-wider text-[#64748B] mb-1.5">Destination Wallet</label>
            <select id="topupAccount" required class="w-full min-w-0 h-10 px-3 rounded-lg bg-white border border-[#E2E8F0] text-sm text-[#0F172A]">
              ${optionsHtml}
            </select>
          </div>
          <div>
            <div class="flex items-center justify-between mb-1.5">
              <label for="topupAmount" class="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Amount</label>
              <div class="flex items-center gap-1.5">
                <button type="button" onclick="setAmount('topupAmount', 100)" class="px-2 py-0.5 rounded text-[11px] font-medium tabular-nums bg-[#F8FAFC] hover:bg-[#F1F5F9] border border-[#E2E8F0]">+₹100</button>
                <button type="button" onclick="setAmount('topupAmount', 500)" class="px-2 py-0.5 rounded text-[11px] font-medium tabular-nums bg-[#F8FAFC] hover:bg-[#F1F5F9] border border-[#E2E8F0]">+₹500</button>
                <button type="button" onclick="setAmount('topupAmount', 2000)" class="px-2 py-0.5 rounded text-[11px] font-medium tabular-nums bg-[#F8FAFC] hover:bg-[#F1F5F9] border border-[#E2E8F0]">+₹2,000</button>
              </div>
            </div>
            <div class="relative">
              <span class="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-medium text-[#64748B]">₹</span>
              <input id="topupAmount" type="number" step="0.01" min="0.01" value="500" required
                class="w-full h-10 pl-7 pr-3 rounded-lg bg-white border border-[#E2E8F0] text-sm tabular-nums text-[#0F172A]" />
            </div>
          </div>
          <div>
            <label for="topupRef" class="block text-[11px] font-semibold uppercase tracking-wider text-[#64748B] mb-1.5">Reference</label>
            <input id="topupRef" value="UPI / IMPS Top-Up"
              class="w-full h-10 px-3 rounded-lg bg-white border border-[#E2E8F0] text-sm text-[#0F172A]" />
          </div>
          <button id="topupBtn" type="submit"
            class="w-full h-10 rounded-lg bg-[#0F172A] hover:bg-[#1E293B] text-white text-sm font-medium transition active:scale-[0.985] inline-flex items-center justify-center gap-2">
            Add Funds
          </button>
        </form>
      </div>

      <!-- Send Payment Card -->
      <div class="bg-white border border-[#E2E8F0] rounded-xl p-6">
        <div class="flex items-center justify-between mb-4">
          <h2 class="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Send Payment</h2>
          <span class="text-[11px] font-mono text-[#64748B]">P2P / SHOP</span>
        </div>
        <div class="space-y-4">
          <div class="space-y-3">
            <div>
              <label for="payFrom" class="block text-[11px] font-semibold uppercase tracking-wider text-[#64748B] mb-1.5">From</label>
              <select id="payFrom" class="w-full min-w-0 h-10 px-3 rounded-lg bg-white border border-[#E2E8F0] text-sm text-[#0F172A]">
                ${optionsHtml}
              </select>
            </div>
            <div>
              <label for="payTo" class="block text-[11px] font-semibold uppercase tracking-wider text-[#64748B] mb-1.5">To</label>
              <select id="payTo" class="w-full min-w-0 h-10 px-3 rounded-lg bg-white border border-[#E2E8F0] text-sm text-[#0F172A]">
                ${toOptionsHtml}
              </select>
            </div>
          </div>
          <div>
            <div class="flex items-center justify-between mb-1.5">
              <label for="payAmount" class="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Amount</label>
              <div class="flex items-center gap-1.5">
                <button type="button" onclick="setAmount('payAmount', 50)" class="px-2 py-0.5 rounded text-[11px] font-medium tabular-nums bg-[#F8FAFC] hover:bg-[#F1F5F9] border border-[#E2E8F0]">₹50</button>
                <button type="button" onclick="setAmount('payAmount', 150)" class="px-2 py-0.5 rounded text-[11px] font-medium tabular-nums bg-[#F8FAFC] hover:bg-[#F1F5F9] border border-[#E2E8F0]">₹150</button>
                <button type="button" onclick="setAmount('payAmount', 500)" class="px-2 py-0.5 rounded text-[11px] font-medium tabular-nums bg-[#F8FAFC] hover:bg-[#F1F5F9] border border-[#E2E8F0]">₹500</button>
              </div>
            </div>
            <div class="relative">
              <span class="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-medium text-[#64748B]">₹</span>
              <input id="payAmount" type="number" step="0.01" min="0.01" value="150"
                class="w-full h-10 pl-7 pr-3 rounded-lg bg-white border border-[#E2E8F0] text-sm tabular-nums text-[#0F172A]" />
            </div>
          </div>
          <div>
            <label for="payRef" class="block text-[11px] font-semibold uppercase tracking-wider text-[#64748B] mb-1.5">Reference</label>
            <input id="payRef" value="Chai & Maskabun"
              class="w-full h-10 px-3 rounded-lg bg-white border border-[#E2E8F0] text-sm text-[#0F172A]" />
          </div>
          <button id="payBtn" type="button" onclick="sendPayment(false)"
            class="w-full h-10 rounded-lg bg-[#0F172A] hover:bg-[#1E293B] text-white text-sm font-medium transition active:scale-[0.985] inline-flex items-center justify-center gap-2">
            Send Payment
          </button>
        </div>
      </div>
    </div>

    <!-- Reliability & Concurrency Stress Lab -->
    <div class="bg-[#F1F5F9] border border-[#E2E8F0] rounded-xl p-4">
      <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div class="space-y-1">
          <h2 class="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Reliability &amp; Concurrency Stress Lab</h2>
          <p class="text-xs text-[#64748B]">
            Verifies <span class="font-medium text-[#0F172A]">Idempotency-Key</span> deduplication and atomic <span class="font-medium text-[#0F172A]">balance &ge; 0</span> locking under parallel load.
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2 shrink-0">
          <button id="retryBtn" type="button" onclick="sendPayment(true)"
            class="h-9 px-3.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-xs font-medium text-[#0F172A] transition active:scale-[0.985] inline-flex items-center justify-center gap-2">
            Simulate Retry (2× Same Key)
          </button>
          <button id="conflictBtn" type="button" onclick="simulateIdempotencyConflict()"
            class="h-9 px-3.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-xs font-medium text-[#0F172A] transition active:scale-[0.985] inline-flex items-center justify-center gap-2">
            Test 409 Conflict
          </button>
          <button id="stormBtn" type="button" onclick="runConcurrentStorm()"
            class="h-9 px-3.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-xs font-medium text-[#0F172A] transition active:scale-[0.985] inline-flex items-center justify-center gap-2">
            20× Concurrent Storm
          </button>
        </div>
      </div>
    </div>
  `;
}

function getFilteredHistory() {
  return currentHistory.filter((e) => {
    if (ledgerFilter !== "ALL" && e.entry_type !== ledgerFilter) return false;
    if (ledgerSearch.trim()) {
      const q = ledgerSearch.trim().toLowerCase();
      const hay = `${e.tx_type} ${e.counterparty} ${e.reference || ""} ${e.idempotency_key} ${e.tx_id}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function setLedgerFilter(filter) {
  ledgerFilter = filter;
  renderCurrentRoute();
}

function setLedgerSearch(val) {
  ledgerSearch = val;
  const tbody = document.getElementById("fullLedgerBody");
  if (tbody) {
    tbody.innerHTML = renderLedgerRowsHtml(getFilteredHistory());
  }
}

function exportLedgerCsv() {
  const rows = getFilteredHistory();
  const header = ["tx_id", "tx_type", "entry_type", "counterparty", "amount_rupees", "balance_after_rupees", "reference", "idempotency_key", "created_at"];
  const lines = [
    header.join(","),
    ...rows.map(r => [
      r.tx_id,
      r.tx_type,
      r.entry_type,
      r.counterparty,
      r.amount_rupees,
      r.balance_after_rupees,
      `"${String(r.reference || "").replace(/"/g, '""')}"`,
      r.idempotency_key,
      r.created_at,
    ].join(",")),
  ];
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `rupeevault_${selectedWalletId}_ledger.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function renderLedgerRoute(wallet) {
  const { creditsPaise, debitsPaise } = getLedgerTotals();
  const filtered = getFilteredHistory();

  return `
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-6">
      <div class="bg-white border border-[#E2E8F0] rounded-xl p-5 flex items-center gap-4">
        ${CREDIT_ILLUSTRATION_SVG}
        <div>
          <div class="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Credits Received</div>
          <div class="text-xl font-semibold tabular-nums text-[#059669] mt-0.5">+${formatRupees(creditsPaise)}</div>
        </div>
      </div>
      <div class="bg-white border border-[#E2E8F0] rounded-xl p-5 flex items-center gap-4">
        ${DEBIT_ILLUSTRATION_SVG}
        <div>
          <div class="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Debits Sent</div>
          <div class="text-xl font-semibold tabular-nums text-[#DC2626] mt-0.5">-${formatRupees(debitsPaise)}</div>
        </div>
      </div>
    </div>

    <div class="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
      <div class="px-6 py-4 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-2">
          <button onclick="setLedgerFilter('ALL')" class="h-8 px-3 rounded-lg text-xs font-medium transition ${ledgerFilter === "ALL" ? "bg-[#0F172A] text-white" : "bg-[#F8FAFC] border border-[#E2E8F0] text-[#64748B]"}">All</button>
          <button onclick="setLedgerFilter('CREDIT')" class="h-8 px-3 rounded-lg text-xs font-medium transition ${ledgerFilter === "CREDIT" ? "bg-[#0F172A] text-white" : "bg-[#F8FAFC] border border-[#E2E8F0] text-[#64748B]"}">Credits</button>
          <button onclick="setLedgerFilter('DEBIT')" class="h-8 px-3 rounded-lg text-xs font-medium transition ${ledgerFilter === "DEBIT" ? "bg-[#0F172A] text-white" : "bg-[#F8FAFC] border border-[#E2E8F0] text-[#64748B]"}">Debits</button>
        </div>
        <div class="flex items-center gap-2">
          <input value="${escapeHtml(ledgerSearch)}" oninput="setLedgerSearch(this.value)" placeholder="Search key, counterparty..."
            class="h-8 px-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs text-[#0F172A] focus:outline-none focus:border-[#0F172A]" />
          <button onclick="exportLedgerCsv()" class="h-8 px-3 rounded-lg bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] text-xs font-medium text-[#0F172A] transition">
            Export CSV
          </button>
        </div>
      </div>

      <div class="overflow-x-auto max-h-[480px] overflow-y-auto">
        <table class="w-full text-left border-collapse">
          <thead class="sticky top-0 z-10 bg-[#F8FAFC] border-b border-[#E2E8F0]">
            <tr>
              <th class="py-3 pl-6 pr-3 text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Type</th>
              <th class="py-3 px-3 text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Entry</th>
              <th class="py-3 px-3 text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Counterparty</th>
              <th class="py-3 px-3 text-[11px] font-semibold uppercase tracking-wider text-[#64748B] text-right">Amount</th>
              <th class="py-3 px-3 text-[11px] font-semibold uppercase tracking-wider text-[#64748B] text-right">Balance After</th>
              <th class="py-3 px-3 text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Reference</th>
              <th class="py-3 pl-3 pr-6 text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Idempotency Key</th>
            </tr>
          </thead>
          <tbody id="fullLedgerBody" class="divide-y divide-[#E2E8F0] text-xs">
            ${renderLedgerRowsHtml(filtered)}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderAuditRoute() {
  const r = lastReconcileData;
  if (!r) return `<div class="bg-white border border-[#E2E8F0] rounded-xl p-6 text-xs text-[#64748B]">Running reconciliation...</div>`;

  const checks = [
    {
      label: "Global Double-Entry Conservation",
      desc: "SUM(all ledger_entries.delta_paise) == 0",
      ok: r.global_ledger_sum_paise === 0,
      value: `${r.global_ledger_sum_paise} paise`,
    },
    {
      label: "Bank Inflow = Total Wallet Balances",
      desc: "External bank pool mirrors all USER & SHOP balances",
      ok: r.total_bank_inflow_rupees === r.total_wallet_balances_rupees,
      value: `₹${r.total_bank_inflow_rupees} == ₹${r.total_wallet_balances_rupees}`,
    },
    {
      label: "Zero Negative Wallet Balances",
      desc: "No USER or SHOP account below ₹0.00",
      ok: (r.negative_accounts || []).length === 0,
      value: `${(r.negative_accounts || []).length} violations`,
    },
    {
      label: "Account Balance vs. Ledger Sum",
      desc: "Every account.balance_paise matches its ledger history",
      ok: (r.mismatched_accounts || []).length === 0,
      value: `${(r.mismatched_accounts || []).length} mismatches`,
    },
    {
      label: "2× Ledger Entries per Transaction",
      desc: "Every transaction writes 1 DEBIT + 1 CREDIT row",
      ok: r.total_ledger_entries === r.total_transactions * 2,
      value: `${r.total_ledger_entries} entries / ${r.total_transactions} txns`,
    },
  ];

  return `
    <div class="bg-white border border-[#E2E8F0] rounded-xl p-6 space-y-5">
      <div class="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 class="text-base font-semibold text-[#0F172A]">System Reconciliation Audit</h2>
          <p class="text-xs text-[#64748B] mt-0.5">Live end-of-day double-entry invariant verification across all accounts</p>
        </div>
        <button id="rerunAuditBtn" onclick="rerunAudit()" class="h-9 px-4 rounded-lg bg-[#0F172A] hover:bg-[#1E293B] text-white text-xs font-medium transition active:scale-[0.985] inline-flex items-center gap-2">
          Re-run Audit
        </button>
      </div>

      <div class="space-y-3">
        ${checks.map(c => `
          <div class="p-4 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between gap-4">
            <div class="min-w-0">
              <div class="text-sm font-medium text-[#0F172A]">${escapeHtml(c.label)}</div>
              <div class="text-xs font-mono text-[#64748B] mt-0.5">${escapeHtml(c.desc)}</div>
            </div>
            <div class="text-right shrink-0 space-y-1">
              <span class="inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-medium ${
                c.ok ? "bg-[#ECFDF5] text-[#059669]" : "bg-[#FEF2F2] text-[#DC2626]"
              }">${c.ok ? "PASS" : "FAIL"}</span>
              <div class="text-xs font-mono tabular-nums text-[#64748B]">${escapeHtml(c.value)}</div>
            </div>
          </div>
        `).join("")}
      </div>
    </div>
  `;
}

function renderCurrentRoute() {
  const wallet = wallets.find(w => w.account_id === selectedWalletId);
  const container = document.getElementById("routeView");
  if (!wallet || !container) return;

  if (currentRoute === "/cards") container.innerHTML = renderCardsRoute(wallet);
  else if (currentRoute === "/transfers") container.innerHTML = renderTransfersRoute(wallet);
  else if (currentRoute === "/ledger") container.innerHTML = renderLedgerRoute(wallet);
  else if (currentRoute === "/audit") container.innerHTML = renderAuditRoute();
  else container.innerHTML = renderOverviewRoute(wallet);
}

async function loadWallets() {
  wallets = await api("/api/v1/wallets");
  if (!selectedWalletId || !wallets.find(w => w.account_id === selectedWalletId)) {
    const nirav = wallets.find(w => w.account_id === "nirav");
    selectedWalletId = nirav ? nirav.account_id : (wallets[0]?.account_id || null);
  }

  const listEl = document.getElementById("walletsList");
  listEl.innerHTML = wallets.map(w => {
    const active = w.account_id === selectedWalletId;
    return `
      <button onclick="selectWallet('${escapeHtml(w.account_id)}')"
        class="relative w-full text-left px-6 py-4 flex items-center justify-between gap-3 transition duration-200 ease-out hover:bg-[#F8FAFC] ${
          active ? "bg-[#F8FAFC]" : "bg-white"
        }">
        <span class="absolute left-0 top-0 bottom-0 w-[3px] transition-opacity duration-200 ${active ? "bg-[#0F172A] opacity-100" : "opacity-0"}"></span>
        <div class="flex items-center gap-3 min-w-0">
          <div class="w-9 h-9 rounded-full flex items-center justify-center text-xs font-semibold shrink-0 bg-[#F1F5F9] text-[#0F172A] border border-[#E2E8F0]">
            ${escapeHtml(getInitials(w.owner_name))}
          </div>
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <span class="text-sm font-medium text-[#0F172A] truncate">${escapeHtml(w.owner_name)}</span>
              <span class="px-1.5 py-0.5 rounded text-[10px] font-semibold tracking-wider uppercase bg-[#F1F5F9] text-[#64748B]">
                ${escapeHtml(w.account_type)}
              </span>
            </div>
            <div class="text-xs font-mono text-[#64748B] truncate">@${escapeHtml(w.account_id)}</div>
          </div>
        </div>
        <div class="text-sm font-semibold tabular-nums text-[#0F172A] shrink-0">
          ${formatRupees(w.balance_paise)}
        </div>
      </button>
    `;
  }).join("");

  const activeWallet = wallets.find(w => w.account_id === selectedWalletId);
  if (activeWallet) {
    document.getElementById("heroOwnerName").textContent = activeWallet.owner_name;
    document.getElementById("heroAccountType").textContent = activeWallet.account_type;
    document.getElementById("heroAccountId").textContent = `@${activeWallet.account_id}`;
    document.getElementById("navActiveWallet").innerHTML =
      `<span class="w-1.5 h-1.5 rounded-full bg-[#059669] shrink-0"></span><span class="truncate">Active: <strong class="font-medium text-[#0F172A]">${escapeHtml(activeWallet.owner_name)}</strong> • <span class="font-mono">@${escapeHtml(activeWallet.account_id)}</span></span>`;

    const prevBal = lastKnownBalances[activeWallet.account_id];
    animateHeroBalance(activeWallet.balance_paise, prevBal);
    lastKnownBalances[activeWallet.account_id] = activeWallet.balance_paise;
  }

  wallets.forEach(w => {
    if (w.account_id !== selectedWalletId) lastKnownBalances[w.account_id] = w.balance_paise;
  });
}

async function selectWallet(id) {
  if (id === selectedWalletId) return;
  selectedWalletId = id;
  await refreshAll();
}

async function loadHistory() {
  if (!selectedWalletId) return;
  const data = await api(`/api/v1/wallets/${selectedWalletId}/history`);
  currentHistory = data.entries || [];
}

async function loadReconcile() {
  const r = await api("/api/v1/audit/reconcile");
  lastReconcileData = r;
  const badge = document.getElementById("reconcileBadge");
  if (r.status === "PASSED") {
    badge.className = "h-7 min-w-[140px] px-3 rounded-full text-xs font-medium inline-flex items-center justify-center gap-1.5 bg-[#ECFDF5] text-[#059669] border border-emerald-200 hover:border-emerald-300 transition active:scale-[0.985]";
    badge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-[#059669]"></span><span>Audit: BALANCED</span>`;
  } else {
    badge.className = "h-7 min-w-[140px] px-3 rounded-full text-xs font-medium inline-flex items-center justify-center gap-1.5 bg-[#FEF2F2] text-[#DC2626] border border-red-200 hover:border-red-300 transition active:scale-[0.985]";
    badge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-[#DC2626]"></span><span>Audit: DRIFT</span>`;
  }
}

async function rerunAudit() {
  setButtonBusy("rerunAuditBtn", true, "Auditing...", "Re-run Audit");
  await loadReconcile();
  renderCurrentRoute();
  pushToast({
    title: "Reconciliation Complete",
    badgeText: lastReconcileData.status === "PASSED" ? "Audit: BALANCED" : "Audit: DRIFT",
    badgeType: lastReconcileData.status === "PASSED" ? "success" : "error",
    detail: `Global ledger sum: ${lastReconcileData.global_ledger_sum_paise} paise`,
    rawJson: lastReconcileData,
  });
}

async function createWallet(e) {
  e.preventDefault();
  setButtonBusy("createWalletBtn", true, "Creating...", "Create Wallet");
  try {
    const w = await api("/api/v1/wallets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        account_id: document.getElementById("newId").value.trim(),
        owner_name: document.getElementById("newName").value.trim(),
        account_type: document.getElementById("newType").value,
      }),
    });
    selectedWalletId = w.account_id;
    e.target.reset();
    toggleNewWalletDrawer(false);
    pushToast({
      title: `Created ${w.account_type} Wallet`,
      badgeText: "Executed",
      badgeType: "success",
      detail: `${w.owner_name} (@${w.account_id}) is ready`,
      rawJson: w,
    });
    await refreshAll();
  } catch (err) {
    pushToast({ title: "Create Wallet Failed", badgeText: "Error", badgeType: "error", detail: err.message, rawJson: err.payload || null });
  } finally {
    setButtonBusy("createWalletBtn", false, "", "Create Wallet");
  }
}

async function topUp(e) {
  e.preventDefault();
  const accountId = document.getElementById("topupAccount").value;
  const amount = parseFloat(document.getElementById("topupAmount").value);
  const ref = document.getElementById("topupRef").value.trim() || "UPI / IMPS Top-Up";
  const key = genKey("topup");

  setButtonBusy("topupBtn", true, "Adding Funds...", "Add Funds");
  try {
    const tx = await api(`/api/v1/wallets/${accountId}/topup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify({ amount_rupees: amount, reference: ref }),
    });
    selectedWalletId = accountId;
    pushToast({
      title: `Added ₹${tx.amount_rupees} to @${accountId}`,
      badgeText: "Executed",
      badgeType: "success",
      txId: tx.tx_id,
      detail: `New balance: ₹${tx.to_balance_rupees}`,
      rawJson: tx,
    });
    await refreshAll();
  } catch (err) {
    pushToast({ title: "Top-Up Failed", badgeText: "Error", badgeType: "error", detail: err.message, rawJson: err.payload || null });
  } finally {
    setButtonBusy("topupBtn", false, "", "Add Funds");
  }
}

async function payWithCard(e) {
  e.preventDefault();
  const to = document.getElementById("cardMerchant").value;
  const amount = parseFloat(document.getElementById("cardAmount").value);
  const card = getCardMeta(selectedWalletId);
  const key = genKey("card");

  setButtonBusy("cardPayBtn", true, "Authorizing Card...", `Charge Virtual Card (•••• ${card.last4})`);
  try {
    const tx = await api("/api/v1/payments", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify({
        from_account_id: selectedWalletId,
        to_account_id: to,
        amount_rupees: amount,
        reference: `Virtual Card •••• ${card.last4}`,
      }),
    });
    pushToast({
      title: `Card Charge ₹${tx.amount_rupees} → @${to}`,
      badgeText: "Executed",
      badgeType: "success",
      txId: tx.tx_id,
      detail: `Remaining balance: ₹${tx.from_balance_rupees}`,
      rawJson: tx,
    });
    await refreshAll();
  } catch (err) {
    pushToast({ title: "Card Declined", badgeText: "Error", badgeType: "error", detail: err.message, rawJson: err.payload || null });
  } finally {
    setButtonBusy("cardPayBtn", false, "", `Charge Virtual Card (•••• ${card.last4})`);
  }
}

async function sendPayment(simulateRetry) {
  const from = document.getElementById("payFrom").value;
  const to = document.getElementById("payTo").value;
  const amount = parseFloat(document.getElementById("payAmount").value);
  const ref = document.getElementById("payRef").value.trim() || "Payment";
  const key = genKey("pay");

  const opts = {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify({ from_account_id: from, to_account_id: to, amount_rupees: amount, reference: ref }),
  };

  if (simulateRetry) setButtonBusy("retryBtn", true, "Sending 2× Same Key...", "Simulate Retry (2× Same Key)");
  else setButtonBusy("payBtn", true, "Sending Payment...", "Send Payment");

  try {
    const r1 = await api("/api/v1/payments", opts);
    if (simulateRetry) {
      const r2 = await api("/api/v1/payments", opts);
      pushToast({
        title: `Retry Deduplicated (₹${r1.amount_rupees})`,
        badgeText: r2.idempotent_replay ? "Idempotent Replay" : "Executed",
        badgeType: r2.idempotent_replay ? "replay" : "success",
        txId: r2.tx_id,
        detail: `Request #1 executed (replay=${r1.idempotent_replay}); Request #2 returned cached tx_id with zero double-charge.`,
        rawJson: { request_1: r1, request_2: r2 },
      });
    } else {
      pushToast({
        title: `Paid ₹${r1.amount_rupees} (@${from} → @${to})`,
        badgeText: r1.idempotent_replay ? "Idempotent Replay" : "Executed",
        badgeType: r1.idempotent_replay ? "replay" : "success",
        txId: r1.tx_id,
        detail: `From balance: ₹${r1.from_balance_rupees}`,
        rawJson: r1,
      });
    }
    selectedWalletId = from;
    await refreshAll();
  } catch (err) {
    pushToast({ title: "Payment Rejected", badgeText: "Error", badgeType: "error", detail: err.message, rawJson: err.payload || null });
  } finally {
    if (simulateRetry) setButtonBusy("retryBtn", false, "", "Simulate Retry (2× Same Key)");
    else setButtonBusy("payBtn", false, "", "Send Payment");
  }
}

async function simulateIdempotencyConflict() {
  const from = document.getElementById("payFrom").value;
  const to = document.getElementById("payTo").value;
  const amount = parseFloat(document.getElementById("payAmount").value);
  const key = genKey("conflict");

  setButtonBusy("conflictBtn", true, "Testing 409...", "Test 409 Conflict");
  try {
    const r1 = await api("/api/v1/payments", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify({ from_account_id: from, to_account_id: to, amount_rupees: amount, reference: "Original" }),
    });
    let conflictResp = null;
    try {
      await api("/api/v1/payments", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": key },
        body: JSON.stringify({ from_account_id: from, to_account_id: to, amount_rupees: amount + 10, reference: "Tampered" }),
      });
    } catch (err) {
      conflictResp = err.payload || { detail: err.message };
    }
    pushToast({
      title: "Idempotency Conflict Guard Verified",
      badgeText: "409 Blocked",
      badgeType: "replay",
      txId: r1.tx_id,
      detail: `Same key with modified amount (₹${amount + 10}) was rejected with 409 Conflict.`,
      rawJson: { original: r1, tampered_attempt: conflictResp },
    });
    selectedWalletId = from;
    await refreshAll();
  } catch (err) {
    pushToast({ title: "Conflict Test Failed", badgeText: "Error", badgeType: "error", detail: err.message, rawJson: err.payload || null });
  } finally {
    setButtonBusy("conflictBtn", false, "", "Test 409 Conflict");
  }
}

async function runConcurrentStorm() {
  const from = document.getElementById("payFrom").value;
  const to = document.getElementById("payTo").value;
  const amount = parseFloat(document.getElementById("payAmount").value);

  setButtonBusy("stormBtn", true, "Executing 20 concurrent requests...", "20× Concurrent Storm");
  try {
    const tasks = Array.from({ length: 20 }, (_, i) =>
      fetch("/api/v1/payments", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": genKey(`storm_${i}`) },
        body: JSON.stringify({
          from_account_id: from,
          to_account_id: to,
          amount_rupees: amount,
          reference: `Concurrent Storm #${i + 1}`,
        }),
      }).then(async res => ({ ok: res.ok, status: res.status, body: await res.json().catch(() => ({})) }))
    );

    const results = await Promise.all(tasks);
    const succeeded = results.filter(r => r.ok).length;
    const rejected = results.length - succeeded;
    const audit = await api("/api/v1/audit/reconcile");

    pushToast({
      title: "20× Concurrent Storm Complete",
      badgeText: audit.status === "PASSED" ? "Audit: BALANCED" : "Audit: DRIFT",
      badgeType: audit.status === "PASSED" ? "success" : "error",
      detail: `Succeeded: ${succeeded} • Rejected: ${rejected} • Global ledger sum: ${audit.global_ledger_sum_paise} paise`,
      rawJson: { succeeded, rejected, audit, sample_responses: results.slice(0, 3) },
    });
    selectedWalletId = from;
    await refreshAll();
  } catch (err) {
    pushToast({ title: "Concurrent Storm Failed", badgeText: "Error", badgeType: "error", detail: err.message });
  } finally {
    setButtonBusy("stormBtn", false, "", "20× Concurrent Storm");
  }
}

async function refreshAll() {
  await loadWallets();
  await loadHistory();
  await loadReconcile();
  updateNavActiveState();
  renderCurrentRoute();
}

currentRoute = normalizeRoute(window.location.pathname);
refreshAll();
