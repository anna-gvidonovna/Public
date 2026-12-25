(() => {
  const STORAGE_KEY = "vo-surveys-dashboard-v1";
  const AUTH_URL = "https://core.testograf.ru/survey/v1/share/authorization";
  const LIST_URL = "https://core.testograf.ru/core/v1/list/response";
  const STAT_URL = "https://core.testograf.ru/core/v1/get/stat_question";
  const CONCURRENCY = 3;
  const RETRY_DELAY_MS = 800;
  const FETCH_TIMEOUT_MS = 20000;
  const SKELETON_ROWS = 12;
  const Stats = window.VoStats;
  const CHEVRON_SVG = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6 3.5 11 8 6 12.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

  const state = {
    data: null,
    rows: [],
    school: "all",
    status: "all",
    query: "",
    sort: "school",
    preset: "90-10",
    updatedAt: null,
    failed: {},
    refreshing: false,
    refreshDone: 0,
    refreshTotal: 21,
  };

  const els = {
    refresh: document.getElementById("btn-refresh"),
    updated: document.getElementById("updated-at"),
    summaryMain: document.getElementById("summary-main"),
    statusLine: document.getElementById("status-line"),
    statusText: document.getElementById("status-text"),
    why: document.getElementById("btn-why"),
    failDialog: document.getElementById("fail-dialog"),
    failList: document.getElementById("fail-list"),
    retryFailed: document.getElementById("btn-retry-failed"),
    closeDialog: document.getElementById("btn-close-dialog"),
    closeDialogX: document.getElementById("fail-dialog-x"),
    pills: document.getElementById("school-pills"),
    search: document.getElementById("search"),
    searchWrap: document.querySelector(".search"),
    searchClear: document.getElementById("search-clear"),
    statusFilters: document.getElementById("status-filters"),
    preset: document.querySelector(".preset"),
    sort: document.getElementById("sort"),
    list: document.getElementById("list"),
    filterCount: document.getElementById("filter-count"),
    reset: document.getElementById("btn-reset"),
  };

  let lastFocus = null;
  let instantUi = false;

  function preset() {
    return Stats.PRESETS[state.preset] || Stats.PRESETS["90-10"];
  }

  function formatInt(n) {
    return Number(n).toLocaleString("ru-RU");
  }

  function formatPct(value) {
    if (value == null || Number.isNaN(value)) return "—";
    return `${value.toLocaleString("ru-RU", { maximumFractionDigits: 1, minimumFractionDigits: 0 })}%`;
  }

  function formatMoscow(iso) {
    if (!iso) return "—";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "—";
    const formatted = new Intl.DateTimeFormat("ru-RU", {
      timeZone: "Europe/Moscow",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
    return `${formatted} МСК`;
  }

  function rateOf(row) {
    if (row.active == null || row.active <= 0) return null;
    return (row.responses / row.active) * 100;
  }

  function evalRow(row) {
    return Stats.evaluate(row.responses, row.active, preset());
  }

  function aggregate(rows) {
    const known = rows.filter((row) => row.active != null);
    const n = known.reduce((sum, row) => sum + row.responses, 0);
    const N = known.reduce((sum, row) => sum + row.active, 0);
    return Stats.evaluate(n, N || null, preset());
  }

  function barWidth(row) {
    const rate = rateOf(row);
    if (rate == null) return 0;
    return Math.max(0, Math.min(100, rate));
  }

  function tickLeft(row) {
    const info = evalRow(row);
    if (info.N == null || info.nMin == null || info.N <= 0) return null;
    return Math.max(0, Math.min(100, (info.nMin / info.N) * 100));
  }

  function cloneRows(rows) {
    return rows.map((row) => ({ ...row }));
  }

  function readCache() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function writeCache() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      updatedAt: state.updatedAt,
      responses: Object.fromEntries(state.rows.map((row) => [String(row.id), row.responses])),
      failed: state.failed,
    }));
  }

  function applyCache(cache, snapshotAt) {
    if (!cache || !cache.updatedAt || !cache.responses) return false;
    const cacheTime = Date.parse(cache.updatedAt);
    const snapTime = Date.parse(snapshotAt);
    if (!Number.isFinite(cacheTime)) return false;
    if (Number.isFinite(snapTime) && cacheTime <= snapTime) return false;
    state.rows.forEach((row) => {
      const cached = cache.responses[String(row.id)];
      if (typeof cached === "number") row.responses = cached;
    });
    state.updatedAt = cache.updatedAt;
    state.failed = normalizeFailed(cache.failed);
    return true;
  }

  function schoolRows(school) {
    return school === "all" ? state.rows : state.rows.filter((row) => row.school === school);
  }

  function schoolStats(school) {
    const rows = schoolRows(school);
    const info = aggregate(rows);
    return {
      responses: info.n,
      active: info.N,
      rate: info.N ? (info.n / info.N) * 100 : null,
      representative: info.representative,
    };
  }

  function matchesStatus(row) {
    const info = evalRow(row);
    if (state.status === "has") return row.responses > 0;
    if (state.status === "zero") return row.responses === 0;
    if (state.status === "not-rep") return info.N != null && !info.representative;
    if (state.status === "rep") return info.representative;
    return true;
  }

  function filtersActive() {
    return state.school !== "all" || state.status !== "all" || Boolean(state.query.trim());
  }

  function visibleRows() {
    const q = state.query.trim().toLowerCase();
    const schoolIndex = Object.fromEntries(state.data.schools.map((name, i) => [name, i]));
    const rows = state.rows.filter((row) => {
      if (state.school !== "all" && row.school !== state.school) return false;
      if (!matchesStatus(row)) return false;
      if (q && !`${row.label} ${row.school}`.toLowerCase().includes(q)) return false;
      return true;
    });

    rows.sort((a, b) => {
      if (state.sort === "rate-desc" || state.sort === "rate-asc") {
        const ra = rateOf(a);
        const rb = rateOf(b);
        if (ra == null && rb == null) return a.id - b.id;
        if (ra == null) return 1;
        if (rb == null) return -1;
        return state.sort === "rate-desc" ? rb - ra || a.id - b.id : ra - rb || a.id - b.id;
      }
      if (state.sort === "shortage") {
        const sa = evalRow(a).shortage;
        const sb = evalRow(b).shortage;
        if (sa == null && sb == null) return a.id - b.id;
        if (sa == null) return 1;
        if (sb == null) return -1;
        return sa - sb || a.id - b.id;
      }
      if (state.sort === "responses-desc") return b.responses - a.responses || a.id - b.id;
      if (state.sort === "students-desc") {
        const sa = a.active == null ? -1 : a.active;
        const sb = b.active == null ? -1 : b.active;
        return sb - sa || a.id - b.id;
      }
      return (schoolIndex[a.school] - schoolIndex[b.school]) || a.id - b.id;
    });
    return rows;
  }

  function showSchoolSubtext() {
    return state.school === "all" && state.sort !== "school";
  }

  function groupBySchool() {
    return state.school === "all" && state.sort === "school";
  }

  function escapeHtml(value) {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function escapeAttr(value) {
    return escapeHtml(value).replaceAll("'", "&#39;");
  }

  function verdictLabel(info) {
    if (info.verdict === "no-headcount") return "Нет численности";
    if (info.verdict === "no-responses") return "Нет ответов";
    if (info.verdict === "census") return "Ответили все";
    if (info.verdict === "representative") return "Репрезентативна";
    if (info.n === 1) return `Мало ответов, ещё ${info.shortage}`;
    return `Недостаточно, ещё ${info.shortage}`;
  }

  function tagsMarkup(row) {
    const info = evalRow(row);
    if (info.verdict === "no-headcount") return `<span class="tag">Нет численности</span>`;
    if (info.verdict === "census") return `<span class="tag is-pass">Ответили все</span>`;
    if (info.verdict === "representative") return `<span class="tag is-pass">Репрезентативна</span>`;
    return "";
  }

  function countsText(row) {
    const students = row.active == null ? "—" : formatInt(row.active);
    return `${formatInt(row.responses)} / ${students}`;
  }

  function needText(row) {
    const info = evalRow(row);
    if (info.nMin == null) return "—";
    return `нужно ${formatInt(info.nMin)}`;
  }

  function barMarkup(row) {
    const tick = tickLeft(row);
    const tickHtml = tick == null ? "" : `<span class="bar-tick" style="left:${tick}%"></span>`;
    return `<span class="bar" aria-hidden="true"><span class="bar-fill" style="width:${barWidth(row)}%"></span>${tickHtml}</span>`;
  }

  function verdictMarkup(row) {
    const info = evalRow(row);
    const rate = rateOf(row);
    const muted = info.verdict === "no-responses" || info.verdict === "no-headcount" ? " is-muted" : "";
    return `
      <span class="verdict-block">
        <span class="pct">${formatPct(rate)}</span>
        <span class="verdict${muted}">${escapeHtml(verdictLabel(info))}</span>
      </span>
    `;
  }

  function rowMarkup(row) {
    const school = showSchoolSubtext() ? `<span class="row-school">${escapeHtml(row.school)}</span>` : "";
    return `
      <a class="row" data-id="${row.id}" href="${escapeAttr(row.results_url)}" target="_blank" rel="noopener">
        <span class="row-name">${escapeHtml(row.label)}${tagsMarkup(row)}${school}</span>
        <span class="row-counts">${countsText(row)}<span class="need">${needText(row)}</span></span>
        ${barMarkup(row)}
        ${verdictMarkup(row)}
        <span class="chevron" aria-hidden="true">${CHEVRON_SVG}</span>
      </a>
    `;
  }

  function skeletonMarkup() {
    return Array.from({ length: SKELETON_ROWS }, () => `
      <div class="skel-row" aria-hidden="true">
        <span class="skel-name-wrap"><span class="skel skel-name"></span></span>
        <span class="skel skel-num"></span>
        <span class="skel-rate-wrap"><span class="skel skel-rate"></span></span>
        <span class="skel skel-rate"></span>
        <span></span>
      </div>
    `).join("");
  }

  function renderSummary() {
    if (!state.rows.length) {
      els.summaryMain.textContent = "— / — · —";
      return;
    }
    const info = aggregate(state.rows);
    const rate = info.N ? (info.n / info.N) * 100 : null;
    els.summaryMain.textContent = `${formatInt(info.n)} / ${formatInt(info.N || 0)} · ${formatPct(rate)}`;
  }

  function schoolMetaMarkup(stats) {
    const rep = stats.representative ? `<span class="school-rep">хватает</span>` : "";
    return `<span class="school-meta"><span>${formatInt(stats.responses)}</span><span>${formatPct(stats.rate)}</span>${rep}</span>`;
  }

  function renderSchools() {
    if (!state.data) {
      els.pills.innerHTML = "";
      return;
    }
    const items = [{ id: "all", name: "Все школы" }, ...state.data.schools.map((name) => ({ id: name, name }))];
    els.pills.innerHTML = items.map((item) => {
      const stats = schoolStats(item.id);
      const active = state.school === item.id ? " is-active" : "";
      const rep = stats.representative ? " is-rep" : "";
      return `
        <button type="button" class="school${active}${rep}" data-school="${escapeAttr(item.id)}">
          ${escapeHtml(item.name)}${schoolMetaMarkup(stats)}
        </button>
      `;
    }).join("");
  }

  function patchSchools() {
    [...els.pills.querySelectorAll("[data-school]")].forEach((button) => {
      const stats = schoolStats(button.dataset.school);
      const meta = button.querySelector(".school-meta");
      if (meta) meta.outerHTML = schoolMetaMarkup(stats);
      button.classList.toggle("is-active", state.school === button.dataset.school);
      button.classList.toggle("is-rep", stats.representative);
    });
  }

  function syncSearchUi() {
    const filled = Boolean(els.search.value);
    els.searchWrap.classList.toggle("is-filled", filled);
    els.searchClear.hidden = !filled;
  }

  function renderFilterMeta(visibleCount) {
    const total = state.rows.length;
    const active = filtersActive();
    if (!state.data || !active) {
      els.filterCount.hidden = true;
      els.filterCount.textContent = "";
      els.reset.hidden = true;
      return;
    }
    els.filterCount.hidden = false;
    els.reset.hidden = false;
    els.filterCount.textContent = `Показано ${formatInt(visibleCount)} из ${formatInt(total)}`;
  }

  function resetFilters() {
    state.school = "all";
    state.status = "all";
    state.query = "";
    els.search.value = "";
    els.sort.value = state.sort;
    [...els.statusFilters.querySelectorAll("[data-status]")].forEach((chip) => {
      chip.classList.toggle("is-active", chip.dataset.status === "all");
    });
    syncSearchUi();
    patchSchools();
    renderList();
  }

  function renderList() {
    if (!state.data) {
      els.list.innerHTML = skeletonMarkup();
      renderFilterMeta(0);
      return;
    }
    const rows = visibleRows();
    renderFilterMeta(rows.length);
    if (!rows.length) {
      els.list.innerHTML = `
        <div class="empty">
          <p>По текущему фильтру программ нет</p>
          <button type="button" class="btn-reset" data-reset-filters>Сбросить фильтры</button>
        </div>
      `;
      return;
    }

    if (!groupBySchool()) {
      els.list.innerHTML = rows.map(rowMarkup).join("");
      return;
    }

    const chunks = [];
    let current = null;
    rows.forEach((row) => {
      if (row.school !== current) {
        current = row.school;
        chunks.push(`<h2 class="group-title">${escapeHtml(current)}</h2>`);
      }
      chunks.push(rowMarkup(row));
    });
    els.list.innerHTML = chunks.join("");
  }

  function patchRow(row) {
    const node = els.list.querySelector(`.row[data-id="${row.id}"]`);
    if (!node) return;
    const counts = node.querySelector(".row-counts");
    const fill = node.querySelector(".bar-fill");
    const tick = node.querySelector(".bar-tick");
    const verdict = node.querySelector(".verdict-block");
    if (counts) counts.innerHTML = `${countsText(row)}<span class="need">${needText(row)}</span>`;
    if (fill) fill.style.width = `${barWidth(row)}%`;
    const left = tickLeft(row);
    if (tick && left != null) tick.style.left = `${left}%`;
    if (verdict) verdict.outerHTML = verdictMarkup(row);
    const name = node.querySelector(".row-name");
    if (name) {
      const school = showSchoolSubtext() ? `<span class="row-school">${escapeHtml(row.school)}</span>` : "";
      name.innerHTML = `${escapeHtml(row.label)}${tagsMarkup(row)}${school}`;
    }
  }

  function patchVisibleRows() {
    visibleRows().forEach(patchRow);
  }

  function pluralRu(n, one, few, many) {
    const n10 = n % 10;
    const n100 = n % 100;
    if (n100 >= 11 && n100 <= 14) return many;
    if (n10 === 1) return one;
    if (n10 >= 2 && n10 <= 4) return few;
    return many;
  }

  function failedSurveysLabel(count) {
    return `Не удалось обновить ${count} ${pluralRu(count, "опрос", "опроса", "опросов")}`;
  }

  function retryFailedLabel(count) {
    const n10 = count % 10;
    const n100 = count % 100;
    const noun = n100 >= 11 && n100 <= 14 ? "опросов" : n10 === 1 ? "опроса" : "опросов";
    return `Повторить для ${count} ${noun}`;
  }

  function normalizeFailed(failed) {
    if (!failed || typeof failed !== "object") return {};
    const next = {};
    Object.entries(failed).forEach(([slug, value]) => {
      if (!value) return;
      if (typeof value === "string") next[slug] = { kind: "unknown", detail: value };
      else next[slug] = value;
    });
    return next;
  }

  function failureReason(info) {
    if (!info) return { text: "Не удалось получить данные от Testograf", detail: "" };
    if (info.status === 429) {
      return { text: "Testograf временно ограничил частоту запросов — попробуйте повторить через минуту", detail: "" };
    }
    if (info.kind === "timeout") return { text: "Testograf не ответил вовремя (таймаут)", detail: "" };
    if (info.kind === "network") {
      return { text: "Нет ответа от сервера Testograf или пропало соединение (проверьте интернет или VPN)", detail: "" };
    }
    if (info.status === 401 || info.status === 403) {
      return { text: "Доступ к результатам опроса закрыт или ссылка устарела", detail: "" };
    }
    if (info.status === 404) return { text: "Опрос не найден в Testograf", detail: "" };
    if (info.status >= 500) return { text: "Временная ошибка на стороне сервера Testograf", detail: "" };
    const detail = info.detail || (info.status ? `HTTP ${info.status}` : "");
    return { text: "Не удалось получить данные от Testograf", detail };
  }

  function surveyFailureMeta(slug) {
    const survey = (state.data && state.data.surveys.find((item) => item.slug === slug)) || null;
    const rows = state.rows.filter((row) => row.slug === slug);
    const schools = [...new Set(rows.map((row) => row.school))];
    const programs = rows.map((row) => row.label);
    return {
      title: (survey && survey.title) || (rows[0] && rows[0].label) || slug,
      href: (survey && survey.results_url) || (rows[0] && rows[0].results_url) || "",
      schools,
      programs,
    };
  }

  function renderFailDialog() {
    if (!els.failList) return;
    const slugs = Object.keys(state.failed);
    els.failList.innerHTML = slugs.map((slug) => {
      const meta = surveyFailureMeta(slug);
      const reason = failureReason(state.failed[slug]);
      const programs = meta.programs.length ? meta.programs.join(", ") : "";
      const schools = meta.schools.join(", ");
      const title = meta.href
        ? `<a href="${escapeAttr(meta.href)}" target="_blank" rel="noopener">${escapeHtml(meta.title)}</a>`
        : `<span>${escapeHtml(meta.title)}</span>`;
      const detail = reason.detail ? ` <span class="fail-detail">${escapeHtml(reason.detail)}</span>` : "";
      return `
        <li class="fail-item">
          ${title}
          <p class="fail-meta">${escapeHtml([schools, programs].filter(Boolean).join(", "))}</p>
          <p class="fail-reason">${escapeHtml(reason.text)}${detail}</p>
        </li>
      `;
    }).join("");
    if (els.retryFailed) {
      els.retryFailed.disabled = state.refreshing || !slugs.length;
      els.retryFailed.textContent = state.refreshing ? "Повтор…" : retryFailedLabel(slugs.length);
    }
  }

  function openFailDialog() {
    if (!Object.keys(state.failed).length || !els.failDialog) return;
    lastFocus = document.activeElement;
    renderFailDialog();
    if (!els.failDialog.open) els.failDialog.showModal();
  }

  function closeFailDialog(instant) {
    if (!els.failDialog || !els.failDialog.open) return;
    const finish = () => {
      els.failDialog.close();
      els.failDialog.classList.remove("is-instant", "is-leaving");
      if (lastFocus && typeof lastFocus.focus === "function") lastFocus.focus();
    };
    if (instant) {
      els.failDialog.classList.add("is-instant");
      finish();
      return;
    }
    els.failDialog.classList.add("is-leaving");
    window.setTimeout(finish, 160);
  }

  function renderStatus() {
    els.updated.textContent = formatMoscow(state.updatedAt);
    const failedCount = Object.keys(state.failed).length;
    if (failedCount) {
      els.statusLine.hidden = false;
      els.statusText.textContent = failedSurveysLabel(failedCount);
      els.why.hidden = false;
      els.why.disabled = state.refreshing;
    } else {
      els.statusLine.hidden = true;
      els.statusText.textContent = "";
      closeFailDialog(true);
    }
    if (els.failDialog && els.failDialog.open) renderFailDialog();
    const label = els.refresh.querySelector(".btn-refresh-label");
    const fill = els.refresh.querySelector(".btn-refresh-progress-fill");
    const pct = state.refreshTotal ? Math.max(0, Math.min(100, (state.refreshDone / state.refreshTotal) * 100)) : 0;
    if (state.refreshing) {
      els.refresh.disabled = true;
      els.refresh.classList.add("is-refreshing");
      els.refresh.setAttribute("aria-busy", "true");
      if (label) label.textContent = "Обновление…";
      if (fill) fill.style.width = `${pct}%`;
    } else {
      els.refresh.disabled = false;
      els.refresh.classList.remove("is-refreshing");
      els.refresh.removeAttribute("aria-busy");
      if (label) label.textContent = "Обновить";
      if (fill) fill.style.width = "0%";
    }
  }

  function render() {
    renderSummary();
    renderSchools();
    renderList();
    renderStatus();
    syncSearchUi();
  }

  function patchLive() {
    renderSummary();
    patchSchools();
    patchVisibleRows();
    renderStatus();
    if (filtersActive()) renderFilterMeta(visibleRows().length);
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function makeFailure(kind, extra) {
    const error = new Error(extra && extra.detail ? extra.detail : kind);
    error.kind = kind;
    if (extra) Object.assign(error, extra);
    return error;
  }

  function serializeFailure(error) {
    if (!error) return { kind: "unknown", detail: "" };
    if (error.kind) {
      return {
        kind: error.kind,
        status: error.status || null,
        step: error.step || "",
        detail: error.detail || error.message || "",
      };
    }
    if (error.name === "AbortError") return { kind: "timeout", detail: "timeout" };
    if (error.name === "TypeError") return { kind: "network", detail: error.message || "Failed to fetch" };
    return { kind: "unknown", detail: error.message || "" };
  }

  function isTransientFailure(error) {
    const info = serializeFailure(error);
    if (info.kind === "network" || info.kind === "timeout") return true;
    if (info.status === 429) return true;
    if (info.status >= 500) return true;
    return false;
  }

  async function fetchWithTimeout(url, options) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } catch (error) {
      if (error && error.name === "AbortError") throw makeFailure("timeout", { detail: "timeout" });
      if (error && error.name === "TypeError") throw makeFailure("network", { detail: error.message || "Failed to fetch" });
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async function postJson(url, body, step) {
    const response = await fetchWithTimeout(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw makeFailure("http", { status: response.status, step, detail: `HTTP ${response.status}` });
    return response.json();
  }

  async function postForm(url, fields, step) {
    const form = new FormData();
    Object.entries(fields).forEach(([key, value]) => form.append(key, value));
    const response = await fetchWithTimeout(url, { method: "POST", body: form });
    if (!response.ok) throw makeFailure("http", { status: response.status, step, detail: `HTTP ${response.status}` });
    return response.json();
  }

  async function fetchSurvey(survey) {
    const auth = await postJson(AUTH_URL, { shareUrl: survey.linkId, surveyUrl: survey.slug }, "authorization");
    if (!auth || auth.code !== 0 || !auth.surveyId || !auth.shareToken) {
      throw makeFailure("unknown", { step: "authorization", detail: auth && auth.message ? auth.message : "ошибка авторизации" });
    }

    const list = await postForm(LIST_URL, {
      survey: String(auth.surveyId),
      shareToken: auth.shareToken,
      page: "1",
      limit: "500",
    }, "list");
    if (!list || list.code !== 0 || typeof list.count !== "number") {
      throw makeFailure("unknown", { step: "list", detail: list && list.message ? list.message : "ошибка списка ответов" });
    }

    const countsByAnswer = {};
    if (survey.selector) {
      const stat = await postForm(STAT_URL, {
        survey: String(auth.surveyId),
        shareToken: auth.shareToken,
        question: JSON.stringify([survey.selector.question_id]),
        page: "1",
        limit: "500",
      }, "stat");
      if (!stat || stat.code !== 0) {
        throw makeFailure("unknown", { step: "stat", detail: stat && stat.message ? stat.message : "ошибка статистики вопроса" });
      }
      const block = Array.isArray(stat.stat) ? stat.stat.find((item) => item.id === survey.selector.question_id) || stat.stat[0] : null;
      (block && block.responses ? block.responses : []).forEach((item) => {
        countsByAnswer[item.ANSWER_ID] = item.CNT;
      });
    }

    return { total: list.count, countsByAnswer };
  }

  async function fetchSurveyWithRetry(survey) {
    try {
      return await fetchSurvey(survey);
    } catch (error) {
      if (!isTransientFailure(error)) throw error;
      await sleep(RETRY_DELAY_MS);
      return fetchSurvey(survey);
    }
  }

  async function mapPool(items, limit, worker) {
    let index = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (index < items.length) {
        const current = index;
        index += 1;
        await worker(items[current], current);
      }
    });
    await Promise.all(runners);
  }

  function applySurveyResult(survey, result) {
    state.rows.forEach((row) => {
      if (row.slug !== survey.slug) return;
      row.responses = survey.selector ? (result.countsByAnswer[row.answer_id] || 0) : result.total;
    });
  }

  async function refresh(failedOnly) {
    if (state.refreshing || !state.data) return;
    const surveys = failedOnly
      ? state.data.surveys.filter((survey) => state.failed[survey.slug])
      : state.data.surveys;
    if (!surveys.length) return;
    state.refreshing = true;
    state.refreshDone = 0;
    state.refreshTotal = surveys.length;
    renderStatus();
    const nextFailed = failedOnly ? { ...state.failed } : {};

    await mapPool(surveys, CONCURRENCY, async (survey) => {
      try {
        const result = await fetchSurveyWithRetry(survey);
        applySurveyResult(survey, result);
        delete nextFailed[survey.slug];
      } catch (error) {
        nextFailed[survey.slug] = serializeFailure(error);
      } finally {
        state.refreshDone += 1;
        patchLive();
      }
    });

    state.failed = nextFailed;
    state.updatedAt = new Date().toISOString();
    writeCache();
    state.refreshing = false;
    if (state.status !== "all" || state.query) renderList();
    patchLive();
  }

  function closeTips(instant) {
    document.querySelectorAll(".help-tip").forEach((tip) => {
      tip.hidden = true;
      tip.classList.remove("is-enter");
    });
    document.querySelectorAll(".help-btn").forEach((btn) => {
      btn.setAttribute("aria-expanded", "false");
    });
    if (!instant && lastFocus && lastFocus.classList && lastFocus.classList.contains("help-btn")) {
      lastFocus.focus();
    }
  }

  function placeTip(button, tip) {
    tip.hidden = false;
    const pad = 12;
    const rect = button.getBoundingClientRect();
    const width = Math.min(320, window.innerWidth - pad * 2);
    tip.style.width = `${width}px`;
    let left = rect.left;
    if (left + width > window.innerWidth - pad) left = window.innerWidth - pad - width;
    if (left < pad) left = pad;
    tip.style.left = `${left}px`;
    let top = rect.bottom + 8;
    tip.style.top = `${top}px`;
    const tipRect = tip.getBoundingClientRect();
    let originY = "top";
    if (tipRect.bottom > window.innerHeight - pad) {
      top = Math.max(pad, rect.top - tipRect.height - 8);
      tip.style.top = `${top}px`;
      originY = "bottom";
    }
    const originX = Math.max(12, Math.min(width - 12, rect.left + rect.width / 2 - left));
    tip.style.setProperty("--tip-origin", `${originX}px ${originY}`);
    if (!instantUi) {
      tip.classList.add("is-enter");
      requestAnimationFrame(() => {
        requestAnimationFrame(() => tip.classList.remove("is-enter"));
      });
    }
  }

  function openTip(button, instant) {
    const tip = document.getElementById(button.dataset.tip);
    if (!tip) return;
    lastFocus = button;
    closeTips(true);
    button.setAttribute("aria-expanded", "true");
    instantUi = Boolean(instant);
    placeTip(button, tip);
    instantUi = false;
  }

  function bindHelp() {
    document.querySelectorAll(".help-btn").forEach((button) => {
      let openedByHover = false;
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (openedByHover) {
          openedByHover = false;
          openTip(button);
          return;
        }
        const open = button.getAttribute("aria-expanded") === "true";
        if (open) closeTips();
        else openTip(button);
      });
      button.addEventListener("mouseenter", () => {
        if (!window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
        openedByHover = true;
        openTip(button);
      });
      button.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          instantUi = true;
        }
      });
    });
    document.querySelectorAll(".help, .help-tip").forEach((wrap) => {
      wrap.addEventListener("mouseleave", (event) => {
        const next = event.relatedTarget;
        if (next && (next.closest?.(".help") || next.closest?.(".help-tip"))) return;
        closeTips(true);
      });
    });
    document.addEventListener("click", (event) => {
      if (!event.target.closest(".help") && !event.target.closest(".help-tip")) closeTips(true);
    });
    window.addEventListener("resize", () => closeTips(true));
    window.addEventListener("scroll", () => closeTips(true), true);
  }

  function bindFailDialog() {
    els.why.addEventListener("click", openFailDialog);
    els.closeDialog.addEventListener("click", () => closeFailDialog(false));
    els.closeDialogX.addEventListener("click", () => closeFailDialog(false));
    els.retryFailed.addEventListener("click", () => refresh(true));
    els.failDialog.addEventListener("click", (event) => {
      if (event.target === els.failDialog) closeFailDialog(false);
    });
    els.failDialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      closeFailDialog(true);
    });
  }

  function isTypingTarget(node) {
    if (!node || node === document.body) return false;
    const tag = node.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || node.isContentEditable;
  }

  function bindKeyboard() {
    document.addEventListener("keydown", (event) => {
      if (event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey) {
        if (isTypingTarget(event.target) && event.target !== els.search) return;
        event.preventDefault();
        els.search.focus();
        return;
      }
      if (event.key !== "Escape") return;
      if (els.failDialog && els.failDialog.open) {
        event.preventDefault();
        closeFailDialog(true);
        return;
      }
      const openTipBtn = document.querySelector('.help-btn[aria-expanded="true"]');
      if (openTipBtn) {
        event.preventDefault();
        closeTips(true);
        openTipBtn.focus();
        return;
      }
      if (document.activeElement === els.search) {
        event.preventDefault();
        if (els.search.value) {
          els.search.value = "";
          state.query = "";
          syncSearchUi();
          renderList();
        } else {
          els.search.blur();
        }
      }
    });
  }

  function bind() {
    els.refresh.addEventListener("click", () => refresh(false));
    bindFailDialog();
    els.search.addEventListener("input", () => {
      state.query = els.search.value;
      syncSearchUi();
      renderList();
    });
    els.searchClear.addEventListener("click", () => {
      els.search.value = "";
      state.query = "";
      syncSearchUi();
      renderList();
      els.search.focus();
    });
    els.reset.addEventListener("click", resetFilters);
    els.list.addEventListener("click", (event) => {
      if (event.target.closest("[data-reset-filters]")) resetFilters();
    });
    els.sort.addEventListener("change", () => {
      state.sort = els.sort.value;
      renderList();
    });
    els.preset.addEventListener("click", (event) => {
      const button = event.target.closest("[data-preset]");
      if (!button) return;
      state.preset = button.dataset.preset;
      [...els.preset.querySelectorAll("[data-preset]")].forEach((item) => {
        item.classList.toggle("is-active", item === button);
      });
      render();
    });
    bindHelp();
    bindKeyboard();
    els.statusFilters.addEventListener("click", (event) => {
      const button = event.target.closest("[data-status]");
      if (!button) return;
      state.status = button.dataset.status;
      [...els.statusFilters.querySelectorAll("[data-status]")].forEach((chip) => {
        chip.classList.toggle("is-active", chip === button);
      });
      renderList();
    });
    els.pills.addEventListener("click", (event) => {
      const button = event.target.closest("[data-school]");
      if (!button) return;
      state.school = button.dataset.school;
      patchSchools();
      renderList();
    });
  }

  async function init() {
    bind();
    renderList();
    renderStatus();
    syncSearchUi();
    try {
      const response = await fetch("data.json", { cache: "no-store" });
      if (!response.ok) throw new Error("Нет данных");
      const data = await response.json();
      state.data = data;
      state.rows = cloneRows(data.rows);
      state.updatedAt = data.snapshot_at || data.generated_at;
      state.refreshTotal = data.surveys.length;
      applyCache(readCache(), data.snapshot_at);
      render();
    } catch (error) {
      els.list.innerHTML = `<div class="empty">${escapeHtml(error && error.message ? error.message : "Нет данных")}</div>`;
    }
  }

  init();
})();
