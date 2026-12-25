(() => {
  const STORAGE_KEY = "vo-surveys-dashboard-v1";
  const AUTH_URL = "https://core.testograf.ru/survey/v1/share/authorization";
  const LIST_URL = "https://core.testograf.ru/core/v1/list/response";
  const STAT_URL = "https://core.testograf.ru/core/v1/get/stat_question";
  const CONCURRENCY = 5;
  const TARGET = 30;

  const state = {
    data: null,
    rows: [],
    school: "all",
    status: "all",
    query: "",
    sort: "school",
    updatedAt: null,
    failed: {},
    refreshing: false,
  };

  const els = {
    refresh: document.getElementById("btn-refresh"),
    updated: document.getElementById("updated-at"),
    progress: document.getElementById("refresh-progress"),
    loadError: document.getElementById("load-error"),
    warnings: document.getElementById("refresh-warnings"),
    kpiResponses: document.getElementById("kpi-responses"),
    kpiActive: document.getElementById("kpi-active"),
    kpiRate: document.getElementById("kpi-rate"),
    kpiThreshold: document.getElementById("kpi-threshold"),
    pills: document.getElementById("school-pills"),
    search: document.getElementById("search"),
    statusFilters: document.getElementById("status-filters"),
    sort: document.getElementById("sort"),
    listMeta: document.getElementById("list-meta"),
    tableBody: document.getElementById("table-body"),
    cards: document.getElementById("card-list"),
  };

  function formatInt(n) {
    return Number(n).toLocaleString("ru-RU");
  }

  function formatPct(value) {
    if (value == null || Number.isNaN(value)) return "—";
    return `${value.toLocaleString("ru-RU", { maximumFractionDigits: 1, minimumFractionDigits: 0 })}%`;
  }

  function formatMoscow(iso) {
    if (!iso) return "Обновлено: —";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "Обновлено: —";
    const formatted = new Intl.DateTimeFormat("ru-RU", {
      timeZone: "Europe/Moscow",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
    return `Обновлено: ${formatted} МСК`;
  }

  function rateOf(row) {
    if (row.active == null || row.active <= 0) return null;
    return (row.responses / row.active) * 100;
  }

  function toneOf(row) {
    const rate = rateOf(row);
    if (rate == null) return "na";
    if (row.responses === 0 || rate === 0) return "zero";
    if (rate < TARGET) return "low";
    return "ok";
  }

  function barWidth(row) {
    const rate = rateOf(row);
    if (rate == null) return 0;
    return Math.max(0, Math.min(100, rate));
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
    const payload = {
      updatedAt: state.updatedAt,
      responses: Object.fromEntries(state.rows.map((row) => [String(row.id), row.responses])),
      failed: state.failed,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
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
    state.failed = cache.failed && typeof cache.failed === "object" ? cache.failed : {};
    return true;
  }

  function schoolStats(school) {
    const rows = school === "all" ? state.rows : state.rows.filter((row) => row.school === school);
    const responses = rows.reduce((sum, row) => sum + row.responses, 0);
    const active = rows.reduce((sum, row) => sum + (row.active || 0), 0);
    const rate = active > 0 ? (responses / active) * 100 : null;
    return { responses, active, rate, count: rows.length };
  }

  function matchesStatus(row) {
    const rate = rateOf(row);
    if (state.status === "has") return row.responses > 0;
    if (state.status === "zero") return row.responses === 0;
    if (state.status === "below") return rate != null && rate < TARGET;
    if (state.status === "above") return rate != null && rate >= TARGET;
    return true;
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

  function rateMarkup(row) {
    const tone = toneOf(row);
    const rate = rateOf(row);
    return `
      <div class="rate tone-${tone}">
        <div class="rate-row">
          <div class="bar" aria-hidden="true"><span style="width:${barWidth(row)}%"></span></div>
          <span class="pct">${formatPct(rate)}</span>
        </div>
      </div>
    `;
  }

  function warningMarkup(row) {
    const message = state.failed[row.slug];
    return message ? `<span class="row-warning">Не удалось обновить: ${escapeHtml(message)}</span>` : "";
  }

  function linksMarkup(row) {
    return `
      <div class="links">
        <a href="${escapeAttr(row.results_url)}" target="_blank" rel="noopener noreferrer">Результаты</a>
        <a href="${escapeAttr(row.student_url)}" target="_blank" rel="noopener noreferrer">Опрос</a>
      </div>
    `;
  }

  function countsText(row) {
    const active = row.active == null ? "—" : formatInt(row.active);
    return `${formatInt(row.responses)} / ${active}`;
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

  function renderKpis() {
    const responses = state.rows.reduce((sum, row) => sum + row.responses, 0);
    const active = state.rows.reduce((sum, row) => sum + (row.active || 0), 0);
    const withHeadcount = state.rows.filter((row) => row.active != null);
    const reached = withHeadcount.filter((row) => rateOf(row) >= TARGET).length;
    els.kpiResponses.textContent = formatInt(responses);
    els.kpiActive.textContent = formatInt(active);
    els.kpiRate.textContent = formatPct(active > 0 ? (responses / active) * 100 : null);
    els.kpiThreshold.textContent = `${formatInt(reached)} / ${formatInt(withHeadcount.length)}`;
  }

  function renderPills() {
    const items = [{ id: "all", name: "Все школы" }, ...state.data.schools.map((name) => ({ id: name, name }))];
    els.pills.innerHTML = items.map((item) => {
      const stats = schoolStats(item.id);
      const active = state.school === item.id ? " is-active" : "";
      return `
        <button type="button" class="pill${active}" data-school="${escapeAttr(item.id)}">
          <span class="pill-name">${escapeHtml(item.name)}</span>
          <span class="school-meta">${formatInt(stats.responses)} · ${formatPct(stats.rate)}</span>
        </button>
      `;
    }).join("");
  }

  function renderList() {
    const rows = visibleRows();
    els.listMeta.textContent = `${formatInt(rows.length)} из ${formatInt(state.rows.length)} программ и курсов`;

    if (!rows.length) {
      els.tableBody.innerHTML = `<tr><td colspan="4">Ничего не найдено.</td></tr>`;
      els.cards.innerHTML = `<div class="card">Ничего не найдено.</div>`;
      return;
    }

    els.tableBody.innerHTML = rows.map((row) => `
      <tr data-id="${row.id}">
        <td>
          <div class="program-name">${escapeHtml(row.label)}</div>
          <span class="program-school">${escapeHtml(row.school)}</span>
          ${warningMarkup(row)}
        </td>
        <td class="counts">${countsText(row)}</td>
        <td>${rateMarkup(row)}</td>
        <td>${linksMarkup(row)}</td>
      </tr>
    `).join("");

    els.cards.innerHTML = rows.map((row) => `
      <article class="card" data-id="${row.id}">
        <div class="card-top">
          <div>
            <div class="program-name">${escapeHtml(row.label)}</div>
            <span class="program-school">${escapeHtml(row.school)}</span>
            ${warningMarkup(row)}
          </div>
          <div class="counts">${countsText(row)}</div>
        </div>
        ${rateMarkup(row)}
        ${linksMarkup(row)}
      </article>
    `).join("");
  }

  function renderWarnings() {
    const entries = Object.entries(state.failed);
    if (!entries.length) {
      els.warnings.hidden = true;
      els.warnings.innerHTML = "";
      return;
    }
    els.warnings.hidden = false;
    els.warnings.innerHTML = `
      <strong>Часть опросов не обновилась.</strong> Для них сохранены предыдущие значения.
      <ul>${entries.map(([slug, message]) => `<li>${escapeHtml(slug)} — ${escapeHtml(message)}</li>`).join("")}</ul>
    `;
  }

  function render() {
    els.updated.textContent = formatMoscow(state.updatedAt);
    renderKpis();
    renderPills();
    renderList();
    renderWarnings();
  }

  async function postJson(url, body) {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  async function postForm(url, fields) {
    const form = new FormData();
    Object.entries(fields).forEach(([key, value]) => form.append(key, value));
    const response = await fetch(url, { method: "POST", body: form });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  async function fetchSurvey(survey) {
    const auth = await postJson(AUTH_URL, { shareUrl: survey.linkId, surveyUrl: survey.slug });
    if (!auth || auth.code !== 0 || !auth.surveyId || !auth.shareToken) {
      throw new Error(auth && auth.message ? auth.message : "ошибка авторизации");
    }

    const list = await postForm(LIST_URL, {
      survey: String(auth.surveyId),
      shareToken: auth.shareToken,
      page: "1",
      limit: "500",
    });
    if (!list || list.code !== 0 || typeof list.count !== "number") {
      throw new Error(list && list.message ? list.message : "ошибка списка ответов");
    }

    const countsByAnswer = {};
    if (survey.selector) {
      const stat = await postForm(STAT_URL, {
        survey: String(auth.surveyId),
        shareToken: auth.shareToken,
        question: JSON.stringify([survey.selector.question_id]),
        page: "1",
        limit: "500",
      });
      if (!stat || stat.code !== 0) {
        throw new Error(stat && stat.message ? stat.message : "ошибка статистики вопроса");
      }
      const block = Array.isArray(stat.stat) ? stat.stat.find((item) => item.id === survey.selector.question_id) || stat.stat[0] : null;
      (block && block.responses ? block.responses : []).forEach((item) => {
        countsByAnswer[item.ANSWER_ID] = item.CNT;
      });
    }

    return { total: list.count, countsByAnswer };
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
      if (survey.selector) {
        row.responses = result.countsByAnswer[row.answer_id] || 0;
      } else {
        row.responses = result.total;
      }
    });
  }

  async function refresh() {
    if (state.refreshing || !state.data) return;
    state.refreshing = true;
    els.refresh.disabled = true;
    els.progress.hidden = false;
    const surveys = state.data.surveys;
    let done = 0;
    els.progress.textContent = `Обновление 0 / ${surveys.length}…`;
    const nextFailed = {};

    await mapPool(surveys, CONCURRENCY, async (survey) => {
      try {
        const result = await fetchSurvey(survey);
        applySurveyResult(survey, result);
      } catch (error) {
        nextFailed[survey.slug] = error && error.message ? error.message : "сеть недоступна";
      } finally {
        done += 1;
        els.progress.textContent = `Обновление ${done} / ${surveys.length}…`;
        render();
      }
    });

    state.failed = nextFailed;
    state.updatedAt = new Date().toISOString();
    writeCache();
    state.refreshing = false;
    els.refresh.disabled = false;
    els.progress.hidden = true;
    render();
  }

  function bind() {
    els.refresh.addEventListener("click", refresh);
    els.search.addEventListener("input", () => {
      state.query = els.search.value;
      renderList();
    });
    els.sort.addEventListener("change", () => {
      state.sort = els.sort.value;
      renderList();
    });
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
      render();
    });
  }

  async function init() {
    bind();
    try {
      const response = await fetch("data.json", { cache: "no-store" });
      if (!response.ok) throw new Error("Не удалось загрузить data.json");
      const data = await response.json();
      state.data = data;
      state.rows = cloneRows(data.rows);
      state.updatedAt = data.snapshot_at || data.generated_at;
      applyCache(readCache(), data.snapshot_at);
      render();
    } catch (error) {
      els.loadError.hidden = false;
      els.loadError.textContent = error && error.message ? error.message : "Ошибка загрузки данных";
    }
  }

  init();
})();
