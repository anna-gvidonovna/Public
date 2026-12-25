(() => {
  const STORAGE_KEY = "vo-surveys-dashboard-v1";
  const AUTH_URL = "https://core.testograf.ru/survey/v1/share/authorization";
  const LIST_URL = "https://core.testograf.ru/core/v1/list/response";
  const STAT_URL = "https://core.testograf.ru/core/v1/get/stat_question";
  const CONCURRENCY = 5;
  const TARGET = 30;
  const SKELETON_ROWS = 12;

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
    refreshDone: 0,
    refreshTotal: 21,
  };

  const els = {
    refresh: document.getElementById("btn-refresh"),
    updated: document.getElementById("updated-at"),
    summary: document.getElementById("summary"),
    statusLine: document.getElementById("status-line"),
    pills: document.getElementById("school-pills"),
    search: document.getElementById("search"),
    statusFilters: document.getElementById("status-filters"),
    sort: document.getElementById("sort"),
    list: document.getElementById("list"),
  };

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
    state.failed = cache.failed && typeof cache.failed === "object" ? cache.failed : {};
    return true;
  }

  function schoolStats(school) {
    const rows = school === "all" ? state.rows : state.rows.filter((row) => row.school === school);
    const responses = rows.reduce((sum, row) => sum + row.responses, 0);
    const active = rows.reduce((sum, row) => sum + (row.active || 0), 0);
    return {
      responses,
      active,
      rate: active > 0 ? (responses / active) * 100 : null,
    };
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

  function tagsMarkup(row) {
    const tags = [];
    if (row.active == null) tags.push("нет численности");
    const rate = rateOf(row);
    if (rate != null && rate >= TARGET) tags.push("≥ 30%");
    return tags.map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join("");
  }

  function rowMarkup(row) {
    const rate = rateOf(row);
    const students = row.active == null ? "—" : formatInt(row.active);
    const school = showSchoolSubtext() ? `<span class="row-school">${escapeHtml(row.school)}</span>` : "";
    return `
      <a class="row" data-id="${row.id}" href="${escapeAttr(row.results_url)}" target="_blank" rel="noopener">
        <span class="row-name">${escapeHtml(row.label)}${tagsMarkup(row)}${school}</span>
        <span class="row-num row-responses">${formatInt(row.responses)}</span>
        <span class="row-num row-students">${students}</span>
        <span class="row-counts-mobile">${formatInt(row.responses)} / ${students}</span>
        <span class="rate">
          <span class="bar" aria-hidden="true"><span style="width:${barWidth(row)}%"></span></span>
          <span class="pct${rate == null ? " is-empty" : ""}">${formatPct(rate)}</span>
        </span>
        <span class="chevron" aria-hidden="true">›</span>
      </a>
    `;
  }

  function skeletonMarkup() {
    return Array.from({ length: SKELETON_ROWS }, () => `
      <div class="skel-row" aria-hidden="true">
        <span class="skel-name-wrap"><span class="skel skel-name"></span></span>
        <span class="skel skel-num"></span>
        <span class="skel skel-num"></span>
        <span class="skel-rate-wrap"><span class="skel skel-rate"></span></span>
        <span></span>
      </div>
    `).join("");
  }

  function renderSummary() {
    if (!state.rows.length) {
      els.summary.textContent = "— / — · —";
      return;
    }
    const responses = state.rows.reduce((sum, row) => sum + row.responses, 0);
    const active = state.rows.reduce((sum, row) => sum + (row.active || 0), 0);
    const rate = active > 0 ? (responses / active) * 100 : null;
    els.summary.textContent = `${formatInt(responses)} / ${formatInt(active)} · ${formatPct(rate)}`;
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
      return `
        <button type="button" class="school${active}" data-school="${escapeAttr(item.id)}">
          ${escapeHtml(item.name)}<span class="school-meta">${formatInt(stats.responses)} · ${formatPct(stats.rate)}</span>
        </button>
      `;
    }).join("");
  }

  function patchSchools() {
    [...els.pills.querySelectorAll("[data-school]")].forEach((button) => {
      const stats = schoolStats(button.dataset.school);
      const meta = button.querySelector(".school-meta");
      if (meta) meta.textContent = `${formatInt(stats.responses)} · ${formatPct(stats.rate)}`;
      button.classList.toggle("is-active", state.school === button.dataset.school);
    });
  }

  function renderList() {
    if (!state.data) {
      els.list.innerHTML = skeletonMarkup();
      return;
    }
    const rows = visibleRows();
    if (!rows.length) {
      els.list.innerHTML = `<div class="empty">Ничего не найдено</div>`;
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
    const rate = rateOf(row);
    const students = row.active == null ? "—" : formatInt(row.active);
    const responses = node.querySelector(".row-responses");
    const studentsEl = node.querySelector(".row-students");
    const mobile = node.querySelector(".row-counts-mobile");
    const fill = node.querySelector(".bar > span");
    const pct = node.querySelector(".pct");
    if (responses) responses.textContent = formatInt(row.responses);
    if (studentsEl) studentsEl.textContent = students;
    if (mobile) mobile.textContent = `${formatInt(row.responses)} / ${students}`;
    if (fill) fill.style.width = `${barWidth(row)}%`;
    if (pct) {
      pct.textContent = formatPct(rate);
      pct.classList.toggle("is-empty", rate == null);
    }
    const name = node.querySelector(".row-name");
    if (name) {
      const school = showSchoolSubtext() ? `<span class="row-school">${escapeHtml(row.school)}</span>` : "";
      name.innerHTML = `${escapeHtml(row.label)}${tagsMarkup(row)}${school}`;
    }
  }

  function patchVisibleRows() {
    visibleRows().forEach(patchRow);
  }

  function renderStatus() {
    els.updated.textContent = formatMoscow(state.updatedAt);
    const failedCount = Object.keys(state.failed).length;
    if (failedCount) {
      els.statusLine.hidden = false;
      els.statusLine.textContent = `Не обновлено: ${failedCount}`;
    } else {
      els.statusLine.hidden = true;
      els.statusLine.textContent = "";
    }
    if (state.refreshing) {
      els.refresh.disabled = true;
      els.refresh.textContent = `${state.refreshDone} / ${state.refreshTotal}`;
    } else {
      els.refresh.disabled = false;
      els.refresh.textContent = "Обновить";
    }
  }

  function render() {
    renderSummary();
    renderSchools();
    renderList();
    renderStatus();
  }

  function patchLive() {
    renderSummary();
    patchSchools();
    patchVisibleRows();
    renderStatus();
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
      row.responses = survey.selector ? (result.countsByAnswer[row.answer_id] || 0) : result.total;
    });
  }

  async function refresh() {
    if (state.refreshing || !state.data) return;
    state.refreshing = true;
    state.refreshDone = 0;
    state.refreshTotal = state.data.surveys.length;
    renderStatus();
    const nextFailed = {};

    await mapPool(state.data.surveys, CONCURRENCY, async (survey) => {
      try {
        const result = await fetchSurvey(survey);
        applySurveyResult(survey, result);
      } catch (error) {
        nextFailed[survey.slug] = error && error.message ? error.message : "сеть недоступна";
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
      patchSchools();
      renderList();
    });
  }

  async function init() {
    bind();
    renderList();
    renderStatus();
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
