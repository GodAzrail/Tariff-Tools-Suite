// ============================================================================
// Tariff Tools Suite - Force Majeure Manager (force-majeure-manager.js)
// Модуль управления форс-мажорами доставки (Light Theme & Adaptive)
// ============================================================================
(function () {
  'use strict';

  if (window.forceMajeureManager) return;

  // --- Вспомогательные функции авторизации ---
  function cleanAuthToken(t) {
    return String(t || '').trim().replace(/^["']|["']$/g, '');
  }

  function isValidAuthToken(t) {
    const clean = cleanAuthToken(t).replace(/^bearer\s+/i, '');
    return /^eyJ/i.test(clean);
  }

  function getAuthHeader() {
    if (typeof document.ttt === 'string' && isValidAuthToken(document.ttt)) {
      return 'Bearer ' + cleanAuthToken(document.ttt).replace(/^bearer\s+/i, '');
    }
    const raw = localStorage.getItem('.auth');
    if (!raw) return '';
    try {
      const p = JSON.parse(raw);
      if (typeof p === 'string' && isValidAuthToken(p)) {
        return 'Bearer ' + cleanAuthToken(p).replace(/^bearer\s+/i, '');
      }
      if (p && typeof p === 'object') {
        const tok = p.token || p.Token || p.accessToken || p.access_token;
        if (typeof tok === 'string' && isValidAuthToken(tok)) {
          return 'Bearer ' + cleanAuthToken(tok).replace(/^bearer\s+/i, '');
        }
      }
    } catch (_) {}
    const plain = cleanAuthToken(raw);
    return isValidAuthToken(plain) ? 'Bearer ' + plain.replace(/^bearer\s+/i, '') : '';
  }

  // --- Константы дат ---
  const RU_MONTHS = [
    'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
    'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'
  ];
  const RU_WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

  class ForceMajeureManager {
    constructor() {
      this.isOpen = false;
      this.isLoading = false;
      this.isSaving = false;
      this.orgId = null;
      this.orgName = '';
      this.rawOrgData = null;
      this.polygons = [];
      
      // Плоский массив форс-мажоров в памяти: [{ polygonId, polygonName, date: "YYYY-MM-DD" }]
      this.forceMajeures = [];

      // Состояние формы (левая колонка)
      this.selectedZoneIds = new Set();
      this.selectedDates = new Set(); // "YYYY-MM-DD"
      this.zoneSearchTerm = '';

      // Состояние календаря (двухмесячный вид)
      const now = new Date();
      this.calendarYear = now.getFullYear();
      this.calendarMonth = now.getMonth();

      // Состояние списка (правая колонка)
      this.activeSearchTerm = '';
      this.activeGroupBy = 'date'; // 'date' | 'zone' | 'flat'

      // DOM элементы
      this.modalEl = null;
      this.confirmDialogEl = null;

      this.injectStyles();
      this.initGlobalListeners();
      this.initButtonObserver();
    }

    // --- Утилиты дат и текста ---
    getTodayIso() {
      const dt = new Date();
      const y = dt.getFullYear();
      const m = String(dt.getMonth() + 1).padStart(2, '0');
      const d = String(dt.getDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }

    formatDateDisplay(isoDate) {
      if (!isoDate) return '';
      const parts = String(isoDate).split('T')[0].split('-');
      if (parts.length === 3) {
        return `${parts[2]}.${parts[1]}.${parts[0]}`;
      }
      return isoDate;
    }

    formatRuDateWithWeekday(isoDate) {
      if (!isoDate) return '';
      const raw = String(isoDate).split('T')[0];
      const parts = raw.split('-').map(Number);
      if (parts.length !== 3) return isoDate;
      const [y, m, d] = parts;
      const dt = new Date(y, m - 1, d);
      const dayOfWeek = RU_WEEKDAYS[(dt.getDay() + 6) % 7];
      return `${String(d).padStart(2, '0')}.${String(m).padStart(2, '0')}.${y} (${dayOfWeek})`;
    }

    shiftIsoDate(isoDate, days) {
      const [y, m, d] = isoDate.split('-').map(Number);
      const dt = new Date(y, m - 1, d);
      dt.setDate(dt.getDate() + days);
      const ny = dt.getFullYear();
      const nm = String(dt.getMonth() + 1).padStart(2, '0');
      const nd = String(dt.getDate()).padStart(2, '0');
      return `${ny}-${nm}-${nd}`;
    }

    escapeHtml(str) {
      return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    // --- Определение ID организации ---
    getOrgId() {
      const uuidRegex = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
      const path = window.location.pathname;
      const match = path.match(uuidRegex);
      if (match) return match[0];

      const searchMatch = (window.location.search + window.location.hash).match(uuidRegex);
      if (searchMatch) return searchMatch[0];

      const links = document.querySelectorAll('a[href*="/del-orgs/"], a[href*="local/"], [data-org-id], [data-id]');
      for (const a of links) {
        const href = a.getAttribute('href') || a.getAttribute('data-org-id') || a.getAttribute('data-id') || '';
        const m = href.match(uuidRegex);
        if (m) return m[0];
      }

      const rows = document.querySelectorAll('tr, [role="row"], [class*="row"]');
      for (const row of rows) {
        const m = (row.innerHTML || '').match(uuidRegex);
        if (m) return m[0];
      }

      return null;
    }

    findAvailableOrganizations() {
      const orgs = [];
      const uuidRegex = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

      const links = document.querySelectorAll('a[href*="/del-orgs/"], a[href*="local/"], tr[data-id], [data-org-id]');
      for (const el of links) {
        const href = el.getAttribute('href') || el.getAttribute('data-org-id') || el.getAttribute('data-id') || '';
        const m = href.match(uuidRegex);
        if (m) {
          const id = m[0];
          const name = el.textContent.trim().replace(/\s+/g, ' ') || `Организация ${id.slice(0, 8)}`;
          if (!orgs.some(o => o.id.toLowerCase() === id.toLowerCase())) {
            orgs.push({ id, name });
          }
        }
      }

      const rows = document.querySelectorAll('table tr, [role="row"]');
      for (const row of rows) {
        const m = (row.innerHTML || '').match(uuidRegex);
        if (m) {
          const id = m[0];
          const textEl = row.querySelector('td:nth-child(2), td:first-child, a, [class*="name"]') || row;
          const name = textEl.textContent.trim().replace(/\s+/g, ' ') || `Организация ${id.slice(0, 8)}`;
          if (!orgs.some(o => o.id.toLowerCase() === id.toLowerCase())) {
            orgs.push({ id, name });
          }
        }
      }

      return orgs;
    }

    // --- Слушатели и кнопка в тулбаре ---
    initGlobalListeners() {
      window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && this.isOpen && !this.isSaving) {
          if (this.confirmDialogEl) {
            this.closeConfirmDialog();
          } else {
            this.close();
          }
        }
      });

      window.addEventListener('spa-route-changed', () => {
        if (window.__tariffCleanDOMMode && this.isOpen) {
          this.close();
          return;
        }
        const currentOrgId = this.getOrgId();
        if (this.isOpen && this.orgId && currentOrgId && this.orgId !== currentOrgId) {
          this.orgId = currentOrgId;
          this.loadOrgData();
        }
        this.tryInjectButton();
      });

      window.addEventListener('popstate', () => {
        this.tryInjectButton();
      });
    }

    initButtonObserver() {
      let debounceTimer = null;
      const observer = new MutationObserver(() => {
        if (debounceTimer) return;
        debounceTimer = setTimeout(() => {
          debounceTimer = null;
          this.tryInjectButton();
        }, 150);
      });

      const start = () => {
        if (document.body) {
          observer.observe(document.body, { childList: true, subtree: true });
          this.tryInjectButton();
        }
      };

      if (document.body) start();
      else window.addEventListener('DOMContentLoaded', start, { once: true });
    }

    findTariffsLink() {
      const allCandidates = document.querySelectorAll('a, button, div, span');
      for (const el of allCandidates) {
        if (el.closest('#fm-manager-modal, #fm-open-btn, nav, aside')) continue;
        const txt = (el.innerText || el.textContent || '').trim();
        if (/^(?:↗\s*)?в\s*тарифы\b/i.test(txt)) {
          return el.closest('a, button') || el;
        }
      }

      const links = document.querySelectorAll('a[href*="/tariffs"]');
      for (const a of links) {
        if (a.closest('#fm-manager-modal, #fm-open-btn, nav, aside')) continue;
        const txt = (a.innerText || a.textContent || '').toLowerCase();
        if (txt.includes('тариф')) return a;
      }

      for (const el of allCandidates) {
        if (el.closest('#fm-manager-modal, #fm-open-btn, nav, aside')) continue;
        const txt = (el.innerText || el.textContent || '').trim();
        if (/^(?:↗\s*)?в\s*резервы\b/i.test(txt)) {
          return el.closest('a, button') || el;
        }
      }

      return null;
    }

    createOpenButton() {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'fm-open-btn';
      btn.className = 'fm-trigger-btn';
      btn.innerHTML = `
        <span class="fm-trigger-label">Форс-мажоры</span>
      `;
      btn.title = 'Управление форс-мажорами доставки';

      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.open();
      });

      return btn;
    }

    tryInjectButton() {
      if (window.__tariffCleanDOMMode) return;

      const path = window.location.pathname;
      if (path.includes('/tariffs') || !path.includes('/del-orgs')) {
        document.getElementById('fm-open-btn')?.remove();
        return;
      }

      const tariffsLink = this.findTariffsLink();
      const existingBtn = document.getElementById('fm-open-btn');

      if (tariffsLink && tariffsLink.parentElement) {
        if (existingBtn && existingBtn.nextElementSibling === tariffsLink) {
          return;
        }
        const btn = existingBtn || this.createOpenButton();
        tariffsLink.parentElement.insertBefore(btn, tariffsLink);
        return;
      }

      if (existingBtn) return;

      const actionKeywords = ['сохранить', 'создать', 'добавить', 'филиал', 'график', 'интервал', 'резерв'];
      const candidateContainers = document.querySelectorAll(
        'div[style*="display: flex"], [class*="header"], [class*="toolbar"], [class*="actions"]'
      );

      for (const container of candidateContainers) {
        if (container.closest('nav, aside, [role="navigation"], dialog, [role="dialog"], #fm-manager-modal, header')) continue;
        const buttons = Array.from(container.querySelectorAll('button, a'));
        if (buttons.length === 0) continue;

        const hasAction = buttons.some(b => {
          const txt = (b.textContent || '').trim().toLowerCase();
          return actionKeywords.some(kw => txt.includes(kw));
        });

        if (hasAction) {
          const btn = this.createOpenButton();
          container.prepend(btn);
          break;
        }
      }
    }

    // --- Сетевое взаимодействие: Загрузка ---
    async loadOrgData() {
      this.isLoading = true;
      this.render();

      try {
        const orgId = this.orgId || this.getOrgId();
        if (!orgId) {
          throw new Error('ID организации не найден в URL страницы');
        }
        this.orgId = orgId;

        console.log('[ForceMajeureManager] Запрос данных ДО:', orgId);
        const headers = {
          'Accept': 'application/json',
          'Authorization': getAuthHeader()
        };

        const res = await fetch(`/api/deliveryOrganization/get?id=${encodeURIComponent(orgId)}`, {
          method: 'GET',
          credentials: 'include',
          headers
        });

        if (!res.ok) {
          throw new Error(`Ошибка загрузки организации: HTTP ${res.status}`);
        }

        const json = await res.json();
        if (!json || (json.code !== 0 && json.code !== undefined && !json.data)) {
          throw new Error((json && json.message) || 'Не удалось получить данные организации');
        }

        const data = json.data || json;
        this.rawOrgData = data;
        this.orgName = data.name || 'Организация доставки';
        this.polygons = Array.isArray(data.polygons) ? data.polygons : [];

        // Разворачиваем сгруппированные по зонам форс-мажоры сервера в плоский список
        const schedule = data.schedule || {};
        const rawFmList = Array.isArray(schedule.forceMajeures) ? schedule.forceMajeures : [];
        this.forceMajeures = [];

        for (const item of rawFmList) {
          const poly = this.polygons.find(p => String(p.id) === String(item.polygonId));
          const pName = item.polygonName || (poly ? poly.name : `Зона #${item.polygonId}`);
          const dateList = Array.isArray(item.dates) ? item.dates : (item.date ? [item.date] : []);

          for (const d of dateList) {
            const cleanD = String(d).split('T')[0];
            if (cleanD) {
              this.forceMajeures.push({
                polygonId: String(item.polygonId),
                polygonName: pName,
                date: cleanD
              });
            }
          }
        }

        console.log(`[ForceMajeureManager] Загружено зон: ${this.polygons.length}, активных записей форс-мажора: ${this.forceMajeures.length}`);

        this.selectedZoneIds.clear();
        this.selectedDates.clear();
        this.zoneSearchTerm = '';

        this.isLoading = false;
        this.render();
      } catch (err) {
        console.error('[ForceMajeureManager] Ошибка загрузки:', err);
        this.isLoading = false;
        this.renderError(err.message);
        this.showToast(err.message, 'error');
      }
    }

    // --- Сетевое взаимодействие: Сохранение по контракту setSchedule ---
    async saveForceMajeuresApi() {
      if (this.isSaving) return false;
      this.isSaving = true;
      this.updateApplyButtonState();

      try {
        const orgId = this.orgId || (this.rawOrgData && this.rawOrgData.id);
        if (!orgId) {
          throw new Error('Не определен ID организации');
        }

        const groupMap = new Map();
        for (const fm of this.forceMajeures) {
          const pId = String(fm.polygonId);
          if (!groupMap.has(pId)) {
            const poly = this.polygons.find(p => String(p.id) === pId);
            const pName = fm.polygonName || (poly ? poly.name : `Зона #${pId}`);
            groupMap.set(pId, {
              polygonId: pId,
              polygonName: pName,
              dates: []
            });
          }
          const grp = groupMap.get(pId);
          const cleanDate = String(fm.date).split('T')[0];
          if (cleanDate && !grp.dates.includes(cleanDate)) {
            grp.dates.push(cleanDate);
          }
        }

        const forceMajeuresPayload = Array.from(groupMap.values()).map(g => ({
          polygonId: g.polygonId,
          polygonName: g.polygonName,
          dates: g.dates.sort()
        }));

        const currentSchedule = (this.rawOrgData && this.rawOrgData.schedule) || {};

        const body = {
          organizationId: orgId,
          schedule: {
            type: currentSchedule.type != null ? currentSchedule.type : 2,
            organizationId: orgId,
            schedules: currentSchedule.schedules || {},
            forceMajeures: forceMajeuresPayload
          }
        };

        console.log('[ForceMajeureManager] Отправка на /api/deliveryOrganization/setSchedule:', body);

        const res = await fetch('/api/deliveryOrganization/setSchedule', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/json',
            'Authorization': getAuthHeader()
          },
          body: JSON.stringify(body)
        });

        const resText = await res.text();
        let json = null;
        try { json = JSON.parse(resText); } catch (_) {}

        if (res.ok && (!json || json.code === 0 || json.code === undefined)) {
          console.log('[ForceMajeureManager] ✅ Форс-мажоры успешно сохранены на сервере!');

          if (this.rawOrgData) {
            if (!this.rawOrgData.schedule) this.rawOrgData.schedule = {};
            this.rawOrgData.schedule.forceMajeures = forceMajeuresPayload;
          }
          return true;
        } else {
          const errMsg = (json && (json.message || json.error)) || resText || `HTTP ${res.status}`;
          throw new Error(errMsg);
        }
      } catch (err) {
        console.error('[ForceMajeureManager] Ошибка при сохранении:', err);
        this.showToast(err.message, 'error');
        return false;
      } finally {
        this.isSaving = false;
        this.updateApplyButtonState();
      }
    }

    // --- Открытие и закрытие окна ---
    open() {
      if (this.isOpen) return;
      this.isOpen = true;

      this.availableOrgs = this.findAvailableOrganizations();
      this.orgId = this.getOrgId();

      if (!this.orgId && this.availableOrgs.length > 0) {
        this.orgId = this.availableOrgs[0].id;
      }

      this.createModal();
      document.body.appendChild(this.modalEl);

      if (this.orgId) {
        this.loadOrgData();
      } else {
        this.renderNoOrgSelected();
      }
    }

    close() {
      if (!this.isOpen) return;
      this.isOpen = false;
      this.closeConfirmDialog();

      if (this.modalEl && this.modalEl.parentNode) {
        this.modalEl.parentNode.removeChild(this.modalEl);
      }
      this.modalEl = null;
    }

    createModal() {
      this.modalEl = document.createElement('div');
      this.modalEl.id = 'fm-manager-modal';
      this.modalEl.setAttribute('data-tts-inspector-ignore', 'true');

      const orgSelectorHtml = this.availableOrgs && this.availableOrgs.length > 1 ? `
        <select id="fm-org-select" class="fm-header-org-select" title="Сменить организацию">
          ${this.availableOrgs.map(o => `
            <option value="${this.escapeHtml(o.id)}" ${o.id.toLowerCase() === (this.orgId || '').toLowerCase() ? 'selected' : ''}>
              ${this.escapeHtml(o.name)}
            </option>
          `).join('')}
        </select>
      ` : `
        <span id="fm-org-id" class="fm-header-org-id">${this.escapeHtml(this.orgId || 'Организация не выбрана')}</span>
      `;

      this.modalEl.innerHTML = `
        <div class="fm-window" id="fm-window">
          <header class="fm-header">
            <div class="fm-header-left">
              <span class="fm-header-tag">ФОРС-МАЖОРЫ</span>
              <div class="fm-header-titles">
                <h1 class="fm-header-title">Управление форс-мажорами доставки</h1>
                <div class="fm-header-subtitle">
                  <span id="fm-org-name" class="fm-header-org-name">Загрузка организации...</span>
                  <span class="fm-header-bullet">•</span>
                  <span id="fm-org-selector-container">${orgSelectorHtml}</span>
                </div>
              </div>
            </div>

            <div class="fm-header-right">
              <button type="button" id="fm-btn-sync" class="fm-btn-sync" title="Синхронизировать данные с сервером">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21.5 2v6h-6M2.5 22v-6h6M2 11.5a10 10 0 0 1 18.8-4.3M22 12.5a10 10 0 0 1-18.8 4.2"/></svg>
                <span>Синхронизировать</span>
              </button>
              <button type="button" id="fm-btn-close" class="fm-btn-close" title="Закрыть (Esc)">✕</button>
            </div>
          </header>

          <div class="fm-body" id="fm-modal-body"></div>

          <footer class="fm-footer">
            <div class="fm-footer-left" id="fm-footer-info">
              <span>Зон доставки: <strong>${this.polygons.length}</strong></span>
              <span class="fm-header-bullet">•</span>
              <span>Действующих ограничений: <strong>${this.forceMajeures.length}</strong></span>
              <span class="fm-header-bullet">•</span>
              <span class="fm-shortcut-hint">Esc — закрыть</span>
            </div>
            <div class="fm-footer-right">
              <button type="button" id="fm-btn-apply" class="fm-btn-apply" ${this.canApply() ? '' : 'disabled'}>
                <span class="fm-btn-apply-label" id="fm-btn-apply-label">${this.getApplyButtonLabel()}</span>
              </button>
            </div>
          </footer>

          <div class="fm-toast-container" id="fm-toast-container"></div>
        </div>
      `;

      this.modalEl.addEventListener('click', (e) => {
        if (e.target === this.modalEl && !this.isSaving) {
          this.close();
        }
      });

      this.modalEl.querySelector('#fm-btn-close')?.addEventListener('click', () => this.close());
      this.modalEl.querySelector('#fm-btn-sync')?.addEventListener('click', () => {
        this.loadOrgData();
      });

      this.modalEl.querySelector('#fm-btn-apply')?.addEventListener('click', () => {
        this.handleApplyForceMajeure();
      });

      this.modalEl.querySelector('#fm-org-select')?.addEventListener('change', (e) => {
        this.orgId = e.target.value;
        this.loadOrgData();
      });
    }

    renderNoOrgSelected() {
      if (!this.modalEl) return;
      const body = this.modalEl.querySelector('#fm-modal-body');
      if (!body) return;

      const available = this.availableOrgs || this.findAvailableOrganizations();

      body.innerHTML = `
        <div class="fm-no-org-view">
          <div class="fm-empty-icon">🏢</div>
          <div class="fm-empty-title">Выберите организацию доставки</div>
          <div class="fm-empty-desc">
            На текущей странице не выбран конкретный ID организации.
            ${available.length > 0 ? 'Выберите организацию из найденных на странице:' : 'Введите UUID организации вручную:'}
          </div>

          ${available.length > 0 ? `
            <div class="fm-org-cards-list">
              ${available.map(o => `
                <button type="button" class="fm-org-pick-btn" data-org-id="${this.escapeHtml(o.id)}">
                  <span class="fm-org-pick-icon">📍</span>
                  <div class="fm-org-pick-info">
                    <span class="fm-org-pick-name">${this.escapeHtml(o.name)}</span>
                    <span class="fm-org-pick-id">${this.escapeHtml(o.id)}</span>
                  </div>
                </button>
              `).join('')}
            </div>
          ` : ''}

          <div class="fm-manual-id-wrap">
            <input type="text" id="fm-manual-org-id" class="fm-search-input" placeholder="Введите UUID организации (xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx)...">
            <button type="button" id="fm-btn-load-manual-org" class="fm-btn-apply" style="width: auto; padding: 0 16px;">Загрузить</button>
          </div>
        </div>
      `;

      body.querySelectorAll('.fm-org-pick-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          this.orgId = btn.getAttribute('data-org-id');
          this.loadOrgData();
        });
      });

      body.querySelector('#fm-btn-load-manual-org')?.addEventListener('click', () => {
        const val = (body.querySelector('#fm-manual-org-id')?.value || '').trim();
        const uuidRegex = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
        const m = val.match(uuidRegex);
        if (m) {
          this.orgId = m[0];
          this.loadOrgData();
        } else {
          this.showToast('Пожалуйста, введите корректный UUID организации', 'error');
        }
      });
    }

    render() {
      if (!this.modalEl) return;

      const body = this.modalEl.querySelector('#fm-modal-body');
      const orgNameEl = this.modalEl.querySelector('#fm-org-name');
      const orgIdEl = this.modalEl.querySelector('#fm-org-id');
      const orgSelect = this.modalEl.querySelector('#fm-org-select');
      const footerInfo = this.modalEl.querySelector('#fm-footer-info');

      if (orgNameEl) orgNameEl.textContent = this.orgName || 'Загрузка...';
      if (orgIdEl) orgIdEl.textContent = this.orgId || 'Не указан';
      if (orgSelect && this.orgId) orgSelect.value = this.orgId;
      if (footerInfo) {
        footerInfo.innerHTML = `
          <span>Зон доставки: <strong>${this.polygons.length}</strong></span>
          <span class="fm-header-bullet">•</span>
          <span>Действующих ограничений: <strong>${this.forceMajeures.length}</strong></span>
        `;
      }

      if (this.isLoading) {
        body.innerHTML = `
          <div class="fm-loading-view">
            <div class="fm-spinner"></div>
            <div class="fm-loading-text">Загрузка данных организации и списка форс-мажоров...</div>
          </div>
        `;
        return;
      }

      body.innerHTML = `
        <div class="fm-split-view">
          <div class="fm-col-form" id="fm-col-form">
            ${this.renderFormHtml()}
          </div>
          <div class="fm-col-list" id="fm-col-list">
            ${this.renderActiveListHtml()}
          </div>
        </div>
      `;

      this.attachFormEvents();
      this.attachListEvents();
      this.updateApplyButtonState();
    }

    renderError(message) {
      if (!this.modalEl) return;
      const body = this.modalEl.querySelector('#fm-modal-body');
      if (!body) return;

      body.innerHTML = `
        <div class="fm-error-view">
          <div class="fm-error-icon">⚠️</div>
          <div class="fm-error-title">Не удалось загрузить данные</div>
          <div class="fm-error-desc">${this.escapeHtml(message)}</div>
          <button type="button" class="fm-btn-retry" id="fm-btn-retry">Повторить попытку</button>
        </div>
      `;

      body.querySelector('#fm-btn-retry')?.addEventListener('click', () => {
        this.loadOrgData();
      });
    }

    renderFormHtml() {
      const visiblePolygons = this.getVisiblePolygons();
      const allVisibleSelected = visiblePolygons.length > 0 && visiblePolygons.every(p => this.selectedZoneIds.has(String(p.id)));

      return `
        <div class="fm-form-content">
          <!-- Секция 1: Выбор зон -->
          <div class="fm-section">
            <div class="fm-section-header">
              <div class="fm-section-title">
                <span class="fm-step-num">1</span>
                <span>Выберите зоны доставки</span>
              </div>
              <div class="fm-zone-counter" id="fm-zone-counter">
                Выбрано: <strong>${this.selectedZoneIds.size}</strong> из ${this.polygons.length}
              </div>
            </div>

            <div class="fm-search-wrap">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
              <input type="text" id="fm-zone-search" class="fm-search-input" placeholder="Поиск зон по названию..." value="${this.escapeHtml(this.zoneSearchTerm)}">
              ${this.zoneSearchTerm ? `<button type="button" id="fm-zone-search-clear" class="fm-search-clear">✕</button>` : ''}
            </div>

            <div class="fm-zones-toolbar">
              <label class="fm-checkbox-label">
                <input type="checkbox" id="fm-zone-select-all" ${allVisibleSelected ? 'checked' : ''}>
                <span>Выбрать все найденные</span>
              </label>
              <div class="fm-zones-quick-actions">
                <button type="button" class="fm-link-btn" id="fm-btn-zones-all">Все</button>
                <span class="fm-sep">|</span>
                <button type="button" class="fm-link-btn" id="fm-btn-zones-none">Снять</button>
              </div>
            </div>

            <div class="fm-zone-list" id="fm-zone-list">
              ${this.renderZoneListItemsHtml(visiblePolygons)}
            </div>
          </div>

          <!-- Секция 2: Календарь дат -->
          <div class="fm-section">
            <div class="fm-section-header">
              <div class="fm-section-title">
                <span class="fm-step-num">2</span>
                <span>Выберите даты форс-мажора</span>
              </div>
              <div class="fm-date-counter" id="fm-date-counter">
                Выбрано: <strong>${this.selectedDates.size}</strong> дат
              </div>
            </div>

            <div class="fm-date-presets">
              <button type="button" class="fm-preset-btn" data-preset="today">Сегодня</button>
              <button type="button" class="fm-preset-btn" data-preset="tomorrow">Завтра</button>
              <button type="button" class="fm-preset-btn" data-preset="3days">+3 дня</button>
              <button type="button" class="fm-preset-btn" data-preset="7days">+7 дней</button>
              ${this.selectedDates.size > 0 ? `<button type="button" class="fm-preset-btn fm-preset-btn-clear" id="fm-btn-clear-dates">Очистить даты</button>` : ''}
            </div>

            <div class="fm-cal-wrapper">
              <div class="fm-cal-nav-bar">
                <button type="button" id="fm-cal-prev" class="fm-cal-nav-btn" title="Предыдущий месяц">◀</button>
                <div class="fm-cal-nav-title" id="fm-cal-nav-title">${this.getCalendarNavTitle()}</div>
                <button type="button" id="fm-cal-next" class="fm-cal-nav-btn" title="Следующий месяц">▶</button>
              </div>

              <div class="fm-cal-months" id="fm-cal-months">
                ${this.renderCalendarMonthsHtml()}
              </div>
            </div>

            <div class="fm-chips-container">
              <div class="fm-chips-header">
                <span>Выбранные даты:</span>
                ${this.selectedDates.size > 0 ? `<span class="fm-chips-count">(${this.selectedDates.size})</span>` : ''}
              </div>
              <div class="fm-chips-list" id="fm-chips-list">
                ${this.renderDateChipsHtml()}
              </div>
            </div>
          </div>
        </div>
      `;
    }

    getVisiblePolygons() {
      if (!this.zoneSearchTerm) return this.polygons;
      const term = this.zoneSearchTerm.toLowerCase().trim();
      return this.polygons.filter(p => (p.name || `Зона #${p.id}`).toLowerCase().includes(term));
    }

    renderZoneListItemsHtml(polygons) {
      if (!polygons || polygons.length === 0) {
        return `<div class="fm-zone-empty">Зоны доставки не найдены</div>`;
      }

      return polygons.map(p => {
        const pId = String(p.id);
        const isChecked = this.selectedZoneIds.has(pId);
        const color = p.fillColor || p.strokeColor || '#2563eb';
        const activeCount = this.getActiveFmCountForZone(pId);

        return `
          <label class="fm-zone-item ${isChecked ? 'is-selected' : ''}" data-zone-id="${pId}">
            <input type="checkbox" class="fm-zone-checkbox" value="${pId}" ${isChecked ? 'checked' : ''}>
            <span class="fm-zone-color-marker" style="background-color: ${this.escapeHtml(color)};"></span>
            <span class="fm-zone-name" title="${this.escapeHtml(p.name || '')}">${this.escapeHtml(p.name || 'Зона ' + pId)}</span>
            ${activeCount > 0 ? `<span class="fm-zone-badge" title="Активных форс-мажоров в этой зоне">${activeCount} ФМ</span>` : ''}
          </label>
        `;
      }).join('');
    }

    getActiveFmCountForZone(polygonId) {
      return this.forceMajeures.filter(fm => String(fm.polygonId) === String(polygonId)).length;
    }

    getCalendarNavTitle() {
      const m1 = this.calendarMonth;
      const y1 = this.calendarYear;
      const m2 = (m1 + 1) % 12;
      const y2 = m1 === 11 ? y1 + 1 : y1;
      return `${RU_MONTHS[m1]} ${y1} &nbsp;—&nbsp; ${RU_MONTHS[m2]} ${y2}`;
    }

    renderCalendarMonthsHtml() {
      const m1 = this.calendarMonth;
      const y1 = this.calendarYear;
      const m2 = (m1 + 1) % 12;
      const y2 = m1 === 11 ? y1 + 1 : y1;

      return `
        <div class="fm-cal-month">
          <div class="fm-cal-month-header">${RU_MONTHS[m1]} ${y1}</div>
          ${this.renderMonthGridHtml(y1, m1)}
        </div>
        <div class="fm-cal-month">
          <div class="fm-cal-month-header">${RU_MONTHS[m2]} ${y2}</div>
          ${this.renderMonthGridHtml(y2, m2)}
        </div>
      `;
    }

    renderMonthGridHtml(year, month) {
      const todayIso = this.getTodayIso();
      const daysInMonth = new Date(year, month + 1, 0).getDate();
      const firstDayOffset = (new Date(year, month, 1).getDay() + 6) % 7;

      let html = `<div class="fm-cal-grid">`;

      for (const d of RU_WEEKDAYS) {
        html += `<div class="fm-cal-weekday">${d}</div>`;
      }

      for (let i = 0; i < firstDayOffset; i++) {
        html += `<div class="fm-cal-day fm-cal-day-empty"></div>`;
      }

      for (let day = 1; day <= daysInMonth; day++) {
        const iso = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const isSelected = this.selectedDates.has(iso);
        const isToday = iso === todayIso;
        const fmCount = this.getForceMajeuresOnDate(iso).length;
        const hasFm = fmCount > 0;

        const classes = [
          'fm-cal-day',
          isSelected ? 'is-selected' : '',
          isToday ? 'is-today' : '',
          hasFm ? 'has-fm' : ''
        ].filter(Boolean).join(' ');

        const tooltip = hasFm
          ? `Действует ${fmCount} форс-мажор(ов) на эту дату`
          : (isToday ? 'Сегодня' : '');

        html += `
          <button type="button" class="${classes}" data-date="${iso}" title="${this.escapeHtml(tooltip)}">
            <span class="fm-day-number">${day}</span>
            ${hasFm ? `<span class="fm-day-dot"></span>` : ''}
          </button>
        `;
      }

      html += `</div>`;
      return html;
    }

    getForceMajeuresOnDate(isoDate) {
      return this.forceMajeures.filter(fm => fm.date === isoDate);
    }

    renderDateChipsHtml() {
      if (this.selectedDates.size === 0) {
        return `<div class="fm-chips-empty">Даты не выбраны. Нажмите на дни в сетке календаря.</div>`;
      }

      const sortedDates = Array.from(this.selectedDates).sort();
      return sortedDates.map(iso => `
        <div class="fm-date-chip" data-date="${iso}">
          <span class="fm-chip-date">${this.formatDateDisplay(iso)}</span>
          <button type="button" class="fm-chip-remove" data-date="${iso}" title="Удалить дату">✕</button>
        </div>
      `).join('');
    }

    canApply() {
      return this.selectedZoneIds.size > 0 && this.selectedDates.size > 0 && !this.isSaving;
    }

    getApplyButtonLabel() {
      if (this.isSaving) return 'Сохранение на сервере...';
      const zCount = this.selectedZoneIds.size;
      const dCount = this.selectedDates.size;
      if (zCount === 0 || dCount === 0) {
        return 'Применить форс-мажор (выберите зоны и даты)';
      }
      return `Применить форс-мажор (${zCount} зон × ${dCount} дат = ${zCount * dCount} записей)`;
    }

    updateApplyButtonState() {
      const btn = this.modalEl?.querySelector('#fm-btn-apply');
      const label = this.modalEl?.querySelector('#fm-btn-apply-label');
      if (btn) btn.disabled = !this.canApply();
      if (label) label.textContent = this.getApplyButtonLabel();
    }

    // --- Рендеринг правой колонки (Активные форс-мажоры) ---
    renderActiveListHtml() {
      const activeItems = this.getFilteredActiveItems();

      return `
        <div class="fm-list-content">
          <div class="fm-list-header">
            <div class="fm-list-header-top">
              <div class="fm-list-title-wrap">
                <span class="fm-list-title">Активные форс-мажоры</span>
                <span class="fm-list-badge" id="fm-list-badge">${this.forceMajeures.length}</span>
              </div>

              ${this.forceMajeures.length > 0 ? `
                <button type="button" id="fm-btn-clear-all" class="fm-btn-clear-all" title="Удалить все действующие форс-мажоры">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
                  <span>Очистить все</span>
                </button>
              ` : ''}
            </div>

            <div class="fm-list-controls">
              <div class="fm-search-wrap" style="flex: 1;">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
                <input type="text" id="fm-active-search" class="fm-search-input" placeholder="Фильтр по зоне или дате..." value="${this.escapeHtml(this.activeSearchTerm)}">
                ${this.activeSearchTerm ? `<button type="button" id="fm-active-search-clear" class="fm-search-clear">✕</button>` : ''}
              </div>

              <div class="fm-group-tabs">
                <button type="button" class="fm-tab-btn ${this.activeGroupBy === 'date' ? 'is-active' : ''}" data-group="date">По датам</button>
                <button type="button" class="fm-tab-btn ${this.activeGroupBy === 'zone' ? 'is-active' : ''}" data-group="zone">По зонам</button>
                <button type="button" class="fm-tab-btn ${this.activeGroupBy === 'flat' ? 'is-active' : ''}" data-group="flat">Списком</button>
              </div>
            </div>
          </div>

          <div class="fm-cards-container" id="fm-cards-container">
            ${this.renderActiveCardsHtml(activeItems)}
          </div>
        </div>
      `;
    }

    getFilteredActiveItems() {
      let items = [...this.forceMajeures];
      if (this.activeSearchTerm) {
        const term = this.activeSearchTerm.toLowerCase().trim();
        items = items.filter(fm => {
          const poly = this.polygons.find(p => String(p.id) === String(fm.polygonId));
          const zoneName = poly ? poly.name : (fm.polygonName || `Зона #${fm.polygonId}`);
          const dateStr = fm.date || '';
          const displayDate = this.formatDateDisplay(dateStr);
          return zoneName.toLowerCase().includes(term) || dateStr.includes(term) || displayDate.includes(term);
        });
      }
      return items;
    }

    renderActiveCardsHtml(items) {
      if (!items || items.length === 0) {
        if (this.forceMajeures.length === 0) {
          return `
            <div class="fm-empty-state">
              <div class="fm-empty-icon">🛡️</div>
              <div class="fm-empty-title">Нет активных форс-мажоров</div>
              <div class="fm-empty-desc">Все зоны доставки организации функционируют в штатном режиме.</div>
            </div>
          `;
        }
        return `
          <div class="fm-empty-state">
            <div class="fm-empty-icon">🔍</div>
            <div class="fm-empty-title">Ничего не найдено</div>
            <div class="fm-empty-desc">Попробуйте изменить поисковый запрос.</div>
          </div>
        `;
      }

      if (this.activeGroupBy === 'date') {
        return this.renderGroupedByDateHtml(items);
      } else if (this.activeGroupBy === 'zone') {
        return this.renderGroupedByZoneHtml(items);
      } else {
        return this.renderFlatCardsHtml(items);
      }
    }

    renderGroupedByDateHtml(items) {
      const groups = new Map();
      for (const fm of items) {
        const dateKey = fm.date || 'Без даты';
        if (!groups.has(dateKey)) groups.set(dateKey, []);
        groups.get(dateKey).push(fm);
      }

      const sortedDates = Array.from(groups.keys()).sort();

      return sortedDates.map(dateKey => {
        const dateItems = groups.get(dateKey);
        return `
          <div class="fm-group-block">
            <div class="fm-group-header">
              <span class="fm-group-title">📅 ${this.escapeHtml(this.formatRuDateWithWeekday(dateKey))}</span>
              <span class="fm-group-count">${dateItems.length} зон</span>
            </div>
            <div class="fm-group-items">
              ${dateItems.map(fm => this.renderSingleCardHtml(fm, { hideDate: false })).join('')}
            </div>
          </div>
        `;
      }).join('');
    }

    renderGroupedByZoneHtml(items) {
      const groups = new Map();
      for (const fm of items) {
        const zoneIdKey = String(fm.polygonId || 'all');
        if (!groups.has(zoneIdKey)) groups.set(zoneIdKey, []);
        groups.get(zoneIdKey).push(fm);
      }

      return Array.from(groups.entries()).map(([zoneIdKey, zoneItems]) => {
        const poly = this.polygons.find(p => String(p.id) === zoneIdKey);
        const zoneName = poly ? poly.name : (zoneItems[0].polygonName || `Зона #${zoneIdKey}`);
        const zoneColor = poly ? (poly.fillColor || poly.strokeColor) : '#f59e0b';

        return `
          <div class="fm-group-block">
            <div class="fm-group-header">
              <div style="display: flex; align-items: center; gap: 8px;">
                <span class="fm-zone-color-marker" style="background-color: ${this.escapeHtml(zoneColor)};"></span>
                <span class="fm-group-title">${this.escapeHtml(zoneName)}</span>
              </div>
              <span class="fm-group-count">${zoneItems.length} дат</span>
            </div>
            <div class="fm-group-items">
              ${zoneItems.map(fm => this.renderSingleCardHtml(fm, { hideZone: true })).join('')}
            </div>
          </div>
        `;
      }).join('');
    }

    renderFlatCardsHtml(items) {
      const sorted = [...items].sort((a, b) => a.date.localeCompare(b.date));

      return `
        <div class="fm-flat-cards-list">
          ${sorted.map(fm => this.renderSingleCardHtml(fm)).join('')}
        </div>
      `;
    }

    renderSingleCardHtml(fm, opts = {}) {
      const poly = this.polygons.find(p => String(p.id) === String(fm.polygonId));
      const zoneName = poly ? poly.name : (fm.polygonName || `Зона #${fm.polygonId}`);
      const zoneColor = poly ? (poly.fillColor || poly.strokeColor) : '#3b82f6';
      const fmKey = `${fm.polygonId}_${fm.date}`;

      return `
        <div class="fm-card" data-fm-key="${this.escapeHtml(fmKey)}" style="border-left-color: ${this.escapeHtml(zoneColor)};">
          <div class="fm-card-main">
            <div class="fm-card-header">
              ${!opts.hideZone ? `
                <div class="fm-card-zone-info">
                  <span class="fm-zone-color-marker" style="background-color: ${this.escapeHtml(zoneColor)};"></span>
                  <span class="fm-card-zone-name" title="${this.escapeHtml(zoneName)}">${this.escapeHtml(zoneName)}</span>
                </div>
              ` : `
                <div class="fm-card-date-badge">
                  <span class="fm-card-date-icon">📅</span>
                  <span class="fm-card-date-text">${this.escapeHtml(this.formatRuDateWithWeekday(fm.date))}</span>
                </div>
              `}

              <div class="fm-card-actions">
                <span class="fm-badge-status">Форс-мажор</span>
                <button type="button" class="fm-btn-delete-card" data-fm-key="${this.escapeHtml(fmKey)}" title="Удалить этот форс-мажор">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                </button>
              </div>
            </div>

            ${!opts.hideZone ? `
              <div class="fm-card-meta-row">
                <span class="fm-card-date-pill">📅 ${this.escapeHtml(this.formatRuDateWithWeekday(fm.date))}</span>
              </div>
            ` : ''}
          </div>
        </div>
      `;
    }

    // --- Привязка событий интерактивных элементов ---
    attachFormEvents() {
      const formEl = this.modalEl?.querySelector('#fm-col-form');
      if (!formEl) return;

      const searchInput = formEl.querySelector('#fm-zone-search');
      searchInput?.addEventListener('input', (e) => {
        this.zoneSearchTerm = e.target.value;
        this.refreshZoneList();
      });

      formEl.querySelector('#fm-zone-search-clear')?.addEventListener('click', () => {
        this.zoneSearchTerm = '';
        if (searchInput) searchInput.value = '';
        this.refreshZoneList();
      });

      const selectAllCb = formEl.querySelector('#fm-zone-select-all');
      selectAllCb?.addEventListener('change', (e) => {
        const visible = this.getVisiblePolygons();
        if (e.target.checked) {
          for (const p of visible) this.selectedZoneIds.add(String(p.id));
        } else {
          for (const p of visible) this.selectedZoneIds.delete(String(p.id));
        }
        this.refreshZoneList();
        this.updateApplyButtonState();
      });

      formEl.querySelector('#fm-btn-zones-all')?.addEventListener('click', () => {
        for (const p of this.polygons) this.selectedZoneIds.add(String(p.id));
        this.refreshZoneList();
        this.updateApplyButtonState();
      });

      formEl.querySelector('#fm-btn-zones-none')?.addEventListener('click', () => {
        this.selectedZoneIds.clear();
        this.refreshZoneList();
        this.updateApplyButtonState();
      });

      const zoneList = formEl.querySelector('#fm-zone-list');
      zoneList?.addEventListener('change', (e) => {
        const target = e.target;
        if (target && target.classList.contains('fm-zone-checkbox')) {
          const zId = target.value;
          if (target.checked) this.selectedZoneIds.add(zId);
          else this.selectedZoneIds.delete(zId);
          this.refreshZoneCounter();
          this.updateApplyButtonState();
        }
      });

      formEl.querySelector('#fm-cal-prev')?.addEventListener('click', () => {
        this.calendarMonth--;
        if (this.calendarMonth < 0) {
          this.calendarMonth = 11;
          this.calendarYear--;
        }
        this.refreshCalendar();
      });

      formEl.querySelector('#fm-cal-next')?.addEventListener('click', () => {
        this.calendarMonth++;
        if (this.calendarMonth > 11) {
          this.calendarMonth = 0;
          this.calendarYear++;
        }
        this.refreshCalendar();
      });

      const calMonths = formEl.querySelector('#fm-cal-months');
      calMonths?.addEventListener('click', (e) => {
        const dayBtn = e.target.closest('.fm-cal-day');
        if (!dayBtn || dayBtn.classList.contains('fm-cal-day-empty')) return;

        const dateIso = dayBtn.getAttribute('data-date');
        if (!dateIso) return;

        if (this.selectedDates.has(dateIso)) {
          this.selectedDates.delete(dateIso);
        } else {
          this.selectedDates.add(dateIso);
        }

        this.refreshCalendar();
        this.refreshChipsList();
        this.updateApplyButtonState();
      });

      formEl.querySelectorAll('.fm-preset-btn[data-preset]').forEach(btn => {
        btn.addEventListener('click', () => {
          const preset = btn.getAttribute('data-preset');
          const today = this.getTodayIso();

          if (preset === 'today') {
            this.selectedDates.add(today);
          } else if (preset === 'tomorrow') {
            this.selectedDates.add(this.shiftIsoDate(today, 1));
          } else if (preset === '3days') {
            this.selectedDates.add(today);
            this.selectedDates.add(this.shiftIsoDate(today, 1));
            this.selectedDates.add(this.shiftIsoDate(today, 2));
          } else if (preset === '7days') {
            for (let i = 0; i < 7; i++) {
              this.selectedDates.add(this.shiftIsoDate(today, i));
            }
          }

          this.refreshCalendar();
          this.refreshChipsList();
          this.updateApplyButtonState();
        });
      });

      formEl.querySelector('#fm-btn-clear-dates')?.addEventListener('click', () => {
        this.selectedDates.clear();
        this.refreshCalendar();
        this.refreshChipsList();
        this.updateApplyButtonState();
      });

      const chipsList = formEl.querySelector('#fm-chips-list');
      chipsList?.addEventListener('click', (e) => {
        const removeBtn = e.target.closest('.fm-chip-remove');
        if (!removeBtn) return;
        const dateIso = removeBtn.getAttribute('data-date');
        if (dateIso) {
          this.selectedDates.delete(dateIso);
          this.refreshCalendar();
          this.refreshChipsList();
          this.updateApplyButtonState();
        }
      });
    }

    attachListEvents() {
      const listEl = this.modalEl?.querySelector('#fm-col-list');
      if (!listEl) return;

      const searchInput = listEl.querySelector('#fm-active-search');
      searchInput?.addEventListener('input', (e) => {
        this.activeSearchTerm = e.target.value;
        this.refreshActiveCards();
      });

      listEl.querySelector('#fm-active-search-clear')?.addEventListener('click', () => {
        this.activeSearchTerm = '';
        if (searchInput) searchInput.value = '';
        this.refreshActiveCards();
      });

      listEl.querySelectorAll('.fm-tab-btn[data-group]').forEach(btn => {
        btn.addEventListener('click', () => {
          this.activeGroupBy = btn.getAttribute('data-group');
          listEl.querySelectorAll('.fm-tab-btn').forEach(b => b.classList.remove('is-active'));
          btn.classList.add('is-active');
          this.refreshActiveCards();
        });
      });

      listEl.querySelector('#fm-btn-clear-all')?.addEventListener('click', () => {
        this.showConfirmDialog({
          title: 'Очистка всех форс-мажоров',
          message: `Вы действительно хотите удалить ВСЕ действующие ограничения (${this.forceMajeures.length} шт.) для организации «${this.orgName}»?`,
          confirmText: 'Удалить все'
        }, async () => {
          this.forceMajeures = [];
          const success = await this.saveForceMajeuresApi();
          if (success) {
            this.showToast('Все действующие форс-мажоры успешно удалены', 'success');
            this.render();
          }
        });
      });

      const cardsContainer = listEl.querySelector('#fm-cards-container');
      cardsContainer?.addEventListener('click', (e) => {
        const delBtn = e.target.closest('.fm-btn-delete-card');
        if (!delBtn) return;

        const fmKey = delBtn.getAttribute('data-fm-key');
        const targetFm = this.forceMajeures.find(fm => `${fm.polygonId}_${fm.date}` === fmKey);
        if (!targetFm) return;

        const poly = this.polygons.find(p => String(p.id) === String(targetFm.polygonId));
        const zoneName = poly ? poly.name : (targetFm.polygonName || `Зона #${targetFm.polygonId}`);
        const dateStr = this.formatDateDisplay(targetFm.date);

        this.showConfirmDialog({
          title: 'Удаление форс-мажора',
          message: `Удалить форс-мажор для зоны «${zoneName}» на дату ${dateStr}?`,
          confirmText: 'Удалить'
        }, async () => {
          this.forceMajeures = this.forceMajeures.filter(fm => `${fm.polygonId}_${fm.date}` !== fmKey);
          const success = await this.saveForceMajeuresApi();
          if (success) {
            this.showToast(`Форс-мажор для «${zoneName}» на ${dateStr} удален`, 'success');
            this.render();
          }
        });
      });
    }

    refreshZoneList() {
      const visible = this.getVisiblePolygons();
      const listEl = this.modalEl?.querySelector('#fm-zone-list');
      if (listEl) {
        listEl.innerHTML = this.renderZoneListItemsHtml(visible);
      }
      this.refreshZoneCounter();
    }

    refreshZoneCounter() {
      const counterEl = this.modalEl?.querySelector('#fm-zone-counter');
      if (counterEl) {
        counterEl.innerHTML = `Выбрано: <strong>${this.selectedZoneIds.size}</strong> из ${this.polygons.length}`;
      }

      const visible = this.getVisiblePolygons();
      const allVisibleSelected = visible.length > 0 && visible.every(p => this.selectedZoneIds.has(String(p.id)));
      const selectAllCb = this.modalEl?.querySelector('#fm-zone-select-all');
      if (selectAllCb) {
        selectAllCb.checked = allVisibleSelected;
      }
    }

    refreshCalendar() {
      const titleEl = this.modalEl?.querySelector('#fm-cal-nav-title');
      const monthsEl = this.modalEl?.querySelector('#fm-cal-months');
      if (titleEl) titleEl.innerHTML = this.getCalendarNavTitle();
      if (monthsEl) monthsEl.innerHTML = this.renderCalendarMonthsHtml();

      const dateCounter = this.modalEl?.querySelector('#fm-date-counter');
      if (dateCounter) {
        dateCounter.innerHTML = `Выбрано: <strong>${this.selectedDates.size}</strong> дат`;
      }
    }

    refreshChipsList() {
      const chipsEl = this.modalEl?.querySelector('#fm-chips-list');
      if (chipsEl) {
        chipsEl.innerHTML = this.renderDateChipsHtml();
      }

      const clearBtnContainer = this.modalEl?.querySelector('.fm-date-presets');
      const existingClearBtn = this.modalEl?.querySelector('#fm-btn-clear-dates');
      if (this.selectedDates.size > 0 && !existingClearBtn && clearBtnContainer) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'fm-preset-btn fm-preset-btn-clear';
        btn.id = 'fm-btn-clear-dates';
        btn.textContent = 'Очистить даты';
        btn.onclick = () => {
          this.selectedDates.clear();
          this.refreshCalendar();
          this.refreshChipsList();
          this.updateApplyButtonState();
        };
        clearBtnContainer.appendChild(btn);
      } else if (this.selectedDates.size === 0 && existingClearBtn) {
        existingClearBtn.remove();
      }
    }

    refreshActiveCards() {
      const container = this.modalEl?.querySelector('#fm-cards-container');
      const badge = this.modalEl?.querySelector('#fm-list-badge');
      if (container) {
        const items = this.getFilteredActiveItems();
        container.innerHTML = this.renderActiveCardsHtml(items);
      }
      if (badge) {
        badge.textContent = String(this.forceMajeures.length);
      }
    }

    // --- Обработчик применения форс-мажора ---
    async handleApplyForceMajeure() {
      if (!this.canApply()) return;

      const zoneIds = Array.from(this.selectedZoneIds);
      const dates = Array.from(this.selectedDates);

      console.log(`[ForceMajeureManager] Добавление: ${zoneIds.length} зон на ${dates.length} дат.`);

      let addedCount = 0;

      for (const zId of zoneIds) {
        const poly = this.polygons.find(p => String(p.id) === String(zId));
        const pName = poly ? poly.name : `Зона #${zId}`;

        for (const dateStr of dates) {
          const cleanDate = dateStr.split('T')[0];
          const exists = this.forceMajeures.some(fm =>
            String(fm.polygonId) === String(zId) && fm.date === cleanDate
          );

          if (!exists) {
            this.forceMajeures.push({
              polygonId: String(zId),
              polygonName: pName,
              date: cleanDate
            });
            addedCount++;
          }
        }
      }

      const success = await this.saveForceMajeuresApi();
      if (success) {
        this.showToast(`Успешно сохранено: +${addedCount} форс-мажоров`, 'success');
        this.selectedDates.clear();
        this.render();
      }
    }

    // --- Диалог подтверждения действия ---
    showConfirmDialog(config, onConfirm) {
      this.closeConfirmDialog();

      const overlay = document.createElement('div');
      overlay.className = 'fm-confirm-overlay';
      overlay.innerHTML = `
        <div class="fm-confirm-box">
          <div class="fm-confirm-header">
            <span class="fm-confirm-icon">⚠️</span>
            <span class="fm-confirm-title">${this.escapeHtml(config.title || 'Подтверждение')}</span>
          </div>
          <div class="fm-confirm-body">${this.escapeHtml(config.message || 'Вы уверены?')}</div>
          <div class="fm-confirm-actions">
            <button type="button" class="fm-btn-confirm-cancel" id="fm-confirm-cancel">Отмена</button>
            <button type="button" class="fm-btn-confirm-proceed" id="fm-confirm-proceed">${this.escapeHtml(config.confirmText || 'Подтвердить')}</button>
          </div>
        </div>
      `;

      const win = this.modalEl?.querySelector('.fm-window') || this.modalEl;
      win.appendChild(overlay);
      this.confirmDialogEl = overlay;

      overlay.querySelector('#fm-confirm-cancel')?.addEventListener('click', () => {
        this.closeConfirmDialog();
      });

      overlay.querySelector('#fm-confirm-proceed')?.addEventListener('click', () => {
        this.closeConfirmDialog();
        if (typeof onConfirm === 'function') onConfirm();
      });

      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) this.closeConfirmDialog();
      });
    }

    closeConfirmDialog() {
      if (this.confirmDialogEl) {
        this.confirmDialogEl.remove();
        this.confirmDialogEl = null;
      }
    }

    // --- Toast уведомления ---
    showToast(message, type = 'success', duration = 3500) {
      if (!this.modalEl) return;
      let container = this.modalEl.querySelector('#fm-toast-container');
      if (!container) {
        container = document.createElement('div');
        container.className = 'fm-toast-container';
        container.id = 'fm-toast-container';
        const win = this.modalEl.querySelector('.fm-window') || this.modalEl;
        win.appendChild(container);
      }

      const toast = document.createElement('div');
      toast.className = `fm-toast fm-toast-${type}`;

      const icon = type === 'success' ? '✅' : '❌';
      toast.innerHTML = `
        <span class="fm-toast-icon">${icon}</span>
        <span class="fm-toast-msg">${this.escapeHtml(message)}</span>
      `;

      container.appendChild(toast);

      setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateY(-8px)';
        setTimeout(() => toast.remove(), 250);
      }, duration);
    }

    // --- Стили: Светлая тема + адаптивность ---
    injectStyles() {
      if (document.getElementById('fm-manager-styles')) return;

      const style = document.createElement('style');
      style.id = 'fm-manager-styles';
      style.setAttribute('data-tts-inspector-ignore', 'true');
      style.textContent = `
        /* Кнопка вызова модального окна в панели */
        .fm-trigger-btn {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 6px 14px;
          height: 34px;
          background: #ffffff;
          color: #d97706;
          border: 1px solid #fcd34d;
          border-radius: 6px;
          font-size: 13px;
          font-weight: 600;
          font-family: inherit;
          cursor: pointer;
          box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05);
          transition: all 0.15s ease-in-out;
          user-select: none;
          white-space: nowrap;
          box-sizing: border-box;
          margin-right: 12px;
          vertical-align: middle;
        }
        .fm-trigger-btn:hover {
          background: #fffbeb;
          border-color: #f59e0b;
          color: #b45309;
          box-shadow: 0 2px 4px rgba(245, 158, 11, 0.15);
          transform: translateY(-1px);
        }
        .fm-trigger-btn:active { transform: translateY(0); }

        /* Полноэкранный оверлей */
        #fm-manager-modal {
          position: fixed;
          inset: 0;
          background: rgba(15, 23, 42, 0.45);
          backdrop-filter: blur(4px);
          -webkit-backdrop-filter: blur(4px);
          z-index: 999999;
          display: flex;
          align-items: center;
          justify-content: center;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
          color: #1e293b;
          box-sizing: border-box;
          padding: 16px;
        }
        #fm-manager-modal * { box-sizing: border-box; }
        #fm-manager-modal ::-webkit-scrollbar { width: 6px; height: 6px; }
        #fm-manager-modal ::-webkit-scrollbar-track { background: transparent; }
        #fm-manager-modal ::-webkit-scrollbar-thumb { background: #cbd5e1; border-radius: 9999px; }
        #fm-manager-modal ::-webkit-scrollbar-thumb:hover { background: #94a3b8; }

        /* Главное окно: увеличено по умолчанию до 96vw и 92vh */
        .fm-window {
          position: relative;
          width: 96vw;
          max-width: 1480px;
          height: 92vh;
          max-height: 940px;
          min-height: 600px;
          background: #ffffff;
          border: 1px solid #e2e8f0;
          border-radius: 14px;
          box-shadow: 0 20px 45px -10px rgba(15, 23, 42, 0.2), 0 0 0 1px rgba(0, 0, 0, 0.05);
          display: flex;
          flex-direction: column;
          overflow: hidden;
        }

        /* Шапка окна в стиле 2-го скрина */
        .fm-header {
          min-height: 64px;
          padding: 14px 24px;
          border-bottom: 1px solid #e2e8f0;
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-shrink: 0;
          background: #ffffff;
          gap: 16px;
        }
        .fm-header-left { display: flex; align-items: center; gap: 14px; min-width: 0; }
        .fm-header-tag {
          display: inline-flex;
          align-items: center;
          padding: 3px 9px;
          border-radius: 6px;
          background: #dbeafe;
          color: #1d4ed8;
          font-size: 11px;
          font-weight: 700;
          letter-spacing: 0.5px;
          text-transform: uppercase;
          flex-shrink: 0;
        }
        .fm-header-titles { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
        .fm-header-title { font-size: 17px; font-weight: 700; color: #0f172a; margin: 0; line-height: 1.25; }
        .fm-header-subtitle { display: flex; align-items: center; gap: 8px; font-size: 13px; color: #64748b; flex-wrap: wrap; }
        .fm-header-org-name { color: #0f172a; font-weight: 600; max-width: 480px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .fm-header-org-id { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: #94a3b8; }
        .fm-header-bullet { color: #cbd5e1; font-size: 12px; }

        .fm-header-org-select {
          background: #f8fafc;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          color: #0f172a;
          font-size: 12px;
          font-weight: 500;
          font-family: inherit;
          padding: 2px 8px;
          outline: none;
          cursor: pointer;
          max-width: 300px;
        }
        .fm-header-org-select:focus { border-color: #2563eb; }

        .fm-header-right { display: flex; align-items: center; gap: 12px; flex-shrink: 0; }
        .fm-btn-sync {
          display: flex;
          align-items: center;
          gap: 6px;
          padding: 7px 13px;
          border-radius: 6px;
          border: 1px solid #e2e8f0;
          background: #f8fafc;
          color: #475569;
          font-size: 13px;
          font-weight: 500;
          cursor: pointer;
          transition: all 0.15s ease;
        }
        .fm-btn-sync:hover { background: #f1f5f9; color: #0f172a; border-color: #cbd5e1; }
        .fm-btn-close {
          width: 32px;
          height: 32px;
          border-radius: 6px;
          display: flex;
          align-items: center;
          justify-content: center;
          background: transparent;
          border: none;
          color: #64748b;
          font-size: 18px;
          cursor: pointer;
          transition: all 0.15s ease;
        }
        .fm-btn-close:hover { background: #f1f5f9; color: #0f172a; }

        /* Тело модалки и сплит-вид */
        .fm-body { flex: 1; display: flex; overflow: hidden; background: #f8fafc; position: relative; }
        .fm-split-view { flex: 1; display: flex; width: 100%; height: 100%; overflow: hidden; }

        /* Левая колонка формы */
        .fm-col-form {
          width: 540px;
          border-right: 1px solid #e2e8f0;
          display: flex;
          flex-direction: column;
          flex-shrink: 0;
          background: #f8fafc;
          overflow-y: auto;
        }
        .fm-form-content { padding: 18px; display: flex; flex-direction: column; gap: 14px; }

        /* Правая колонка списка активных ФМ */
        .fm-col-list {
          flex: 1;
          min-width: 0;
          display: flex;
          flex-direction: column;
          background: #ffffff;
          overflow: hidden;
        }
        .fm-list-content { flex: 1; display: flex; flex-direction: column; height: 100%; overflow: hidden; }

        /* Блоки / Секции (в стиле карточек на 2 скрине) */
        .fm-section {
          background: #ffffff;
          border: 1px solid #e2e8f0;
          border-radius: 10px;
          padding: 14px 16px;
          display: flex;
          flex-direction: column;
          gap: 10px;
          box-shadow: 0 1px 3px rgba(0, 0, 0, 0.02);
        }
        .fm-section-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .fm-section-title {
          font-size: 14px;
          font-weight: 700;
          color: #0f172a;
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .fm-step-num {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 20px;
          height: 20px;
          border-radius: 50%;
          background: #2563eb;
          color: #ffffff;
          font-size: 11px;
          font-weight: 700;
        }
        .fm-zone-counter, .fm-date-counter {
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 11px;
          color: #64748b;
        }
        .fm-zone-counter strong, .fm-date-counter strong { color: #2563eb; }

        /* Поле ввода / Поиск */
        .fm-search-wrap { position: relative; display: flex; align-items: center; }
        .fm-search-wrap svg { position: absolute; left: 10px; color: #94a3b8; pointer-events: none; }
        .fm-search-input {
          width: 100%;
          height: 34px;
          padding: 0 28px 0 32px;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          font-size: 13px;
          color: #1e293b;
          outline: none;
          transition: border-color 0.15s ease, box-shadow 0.15s ease;
        }
        .fm-search-input:focus {
          border-color: #2563eb;
          box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.12);
        }
        .fm-search-input::placeholder { color: #94a3b8; }
        .fm-search-clear {
          position: absolute;
          right: 8px;
          background: transparent;
          border: none;
          color: #94a3b8;
          cursor: pointer;
          font-size: 13px;
          padding: 2px;
        }
        .fm-search-clear:hover { color: #0f172a; }

        /* Тулбар зон */
        .fm-zones-toolbar { display: flex; align-items: center; justify-content: space-between; padding: 2px 2px; }
        .fm-checkbox-label {
          display: flex;
          align-items: center;
          gap: 6px;
          font-size: 12px;
          font-weight: 500;
          color: #475569;
          cursor: pointer;
          user-select: none;
        }
        .fm-checkbox-label input[type="checkbox"],
        .fm-zone-item input[type="checkbox"] {
          accent-color: #2563eb;
          cursor: pointer;
          width: 15px;
          height: 15px;
        }
        .fm-zones-quick-actions { display: flex; align-items: center; gap: 8px; }
        .fm-link-btn { background: transparent; border: none; color: #2563eb; font-size: 12px; font-weight: 600; cursor: pointer; padding: 0; }
        .fm-link-btn:hover { text-decoration: underline; color: #1d4ed8; }
        .fm-sep { color: #cbd5e1; font-size: 11px; }

        /* Список зон */
        .fm-zone-list {
          min-height: 220px;
          max-height: 320px;
          overflow-y: auto;
          display: flex;
          flex-direction: column;
          gap: 4px;
          padding-right: 4px;
        }
        .fm-zone-item {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 7px 10px;
          border-radius: 6px;
          background: #f8fafc;
          border: 1px solid #e2e8f0;
          cursor: pointer;
          user-select: none;
          transition: all 0.12s ease;
        }
        .fm-zone-item:hover { background: #f1f5f9; border-color: #cbd5e1; }
        .fm-zone-item.is-selected { background: #eff6ff; border-color: #93c5fd; }
        .fm-zone-color-marker {
          width: 10px;
          height: 10px;
          border-radius: 50%;
          flex-shrink: 0;
          border: 1px solid rgba(0, 0, 0, 0.1);
        }
        .fm-zone-name { flex: 1; font-size: 12.5px; font-weight: 500; color: #1e293b; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .fm-zone-badge {
          font-size: 10px;
          padding: 2px 6px;
          border-radius: 4px;
          background: #fef3c7;
          color: #b45309;
          border: 1px solid #fde68a;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-weight: 600;
        }
        .fm-zone-empty { padding: 24px 12px; text-align: center; font-size: 12px; color: #94a3b8; }

        /* Пресеты дат */
        .fm-date-presets { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
        .fm-preset-btn {
          padding: 4px 9px;
          border-radius: 5px;
          border: 1px solid #e2e8f0;
          background: #f8fafc;
          color: #334155;
          font-size: 11px;
          font-weight: 500;
          cursor: pointer;
          transition: all 0.12s ease;
        }
        .fm-preset-btn:hover { background: #f1f5f9; color: #0f172a; border-color: #cbd5e1; }
        .fm-preset-btn-clear { background: #fef2f2; border-color: #fecaca; color: #dc2626; margin-left: auto; }
        .fm-preset-btn-clear:hover { background: #fee2e2; border-color: #f87171; color: #b91c1c; }

        /* Календарный блок */
        .fm-cal-wrapper {
          border: 1px solid #e2e8f0;
          border-radius: 8px;
          background: #ffffff;
          padding: 8px 10px;
          display: flex;
          flex-direction: column;
          gap: 8px;
        }
        .fm-cal-nav-bar { display: flex; align-items: center; justify-content: space-between; padding: 0 2px; }
        .fm-cal-nav-btn {
          width: 24px;
          height: 24px;
          border-radius: 5px;
          background: #f8fafc;
          border: 1px solid #e2e8f0;
          color: #475569;
          font-size: 10px;
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: center;
          transition: all 0.12s ease;
        }
        .fm-cal-nav-btn:hover { background: #f1f5f9; color: #0f172a; border-color: #cbd5e1; }
        .fm-cal-nav-title { font-size: 12px; font-weight: 700; color: #0f172a; }
        .fm-cal-months { display: flex; gap: 12px; }
        .fm-cal-month { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
        .fm-cal-month-header { font-size: 11px; font-weight: 700; color: #64748b; text-align: center; text-transform: uppercase; letter-spacing: 0.5px; }
        .fm-cal-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 2px; }
        .fm-cal-weekday { font-size: 10px; font-weight: 600; color: #94a3b8; text-align: center; padding: 2px 0; }
        .fm-cal-day {
          position: relative;
          height: 25px;
          border-radius: 4px;
          border: 1px solid transparent;
          background: #f8fafc;
          color: #334155;
          font-size: 11px;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          cursor: pointer;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          padding: 0;
          transition: all 0.1s ease;
        }
        .fm-cal-day:hover { background: #e2e8f0; color: #0f172a; }
        .fm-cal-day.is-today { border-color: #f59e0b; color: #b45309; font-weight: 700; background: #fffbeb; }
        .fm-cal-day.is-selected {
          background: #2563eb !important;
          color: #ffffff !important;
          font-weight: 700;
          box-shadow: 0 1px 4px rgba(37, 99, 235, 0.4);
        }
        .fm-cal-day.has-fm .fm-day-dot {
          position: absolute;
          bottom: 2px;
          width: 4px;
          height: 4px;
          border-radius: 50%;
          background: #f59e0b;
        }
        .fm-cal-day.is-selected.has-fm .fm-day-dot { background: #ffffff; }
        .fm-cal-day-empty { background: transparent !important; border: none !important; cursor: default !important; }

        /* Чипсы выбранных дат */
        .fm-chips-container { display: flex; flex-direction: column; gap: 6px; }
        .fm-chips-header { display: flex; align-items: center; gap: 6px; font-size: 11px; font-weight: 600; color: #64748b; }
        .fm-chips-count { color: #2563eb; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
        .fm-chips-list { display: flex; flex-wrap: wrap; gap: 4px; max-height: 52px; overflow-y: auto; padding-right: 2px; }
        .fm-date-chip {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          padding: 2px 7px;
          border-radius: 4px;
          background: #eff6ff;
          border: 1px solid #bfdbfe;
          color: #1d4ed8;
          font-size: 11px;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-weight: 500;
        }
        .fm-chip-remove {
          background: transparent;
          border: none;
          color: #3b82f6;
          cursor: pointer;
          font-size: 11px;
          padding: 0;
          display: flex;
          align-items: center;
          line-height: 1;
        }
        .fm-chip-remove:hover { color: #1e3a8a; }
        .fm-chips-empty { font-size: 11px; color: #94a3b8; font-style: italic; }

        /* Шапка правой колонки */
        .fm-list-header {
          padding: 16px 20px 14px 20px;
          border-bottom: 1px solid #e2e8f0;
          display: flex;
          flex-direction: column;
          gap: 12px;
          background: #ffffff;
        }
        .fm-list-header-top { display: flex; align-items: center; justify-content: space-between; }
        .fm-list-title-wrap { display: flex; align-items: center; gap: 8px; }
        .fm-list-title { font-size: 15px; font-weight: 700; color: #0f172a; }
        .fm-list-badge {
          font-size: 11px;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          background: #fef3c7;
          color: #b45309;
          border: 1px solid #fde68a;
          padding: 1px 7px;
          border-radius: 9999px;
          font-weight: 700;
        }
        .fm-btn-clear-all {
          display: flex;
          align-items: center;
          gap: 6px;
          padding: 5px 11px;
          border-radius: 6px;
          background: #fef2f2;
          border: 1px solid #fecaca;
          color: #dc2626;
          font-size: 12px;
          font-weight: 600;
          cursor: pointer;
          transition: all 0.15s ease;
        }
        .fm-btn-clear-all:hover { background: #fee2e2; border-color: #f87171; color: #b91c1c; }

        .fm-list-controls { display: flex; align-items: center; gap: 10px; }
        .fm-group-tabs {
          display: flex;
          align-items: center;
          background: #f1f5f9;
          border: 1px solid #e2e8f0;
          border-radius: 6px;
          padding: 2px;
        }
        .fm-tab-btn {
          padding: 4px 10px;
          border-radius: 4px;
          border: none;
          background: transparent;
          color: #64748b;
          font-size: 12px;
          font-weight: 500;
          cursor: pointer;
          transition: all 0.12s ease;
        }
        .fm-tab-btn.is-active { background: #ffffff; color: #0f172a; font-weight: 600; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05); }

        /* Контейнер карточек */
        .fm-cards-container {
          flex: 1;
          overflow-y: auto;
          padding: 16px 20px;
          display: flex;
          flex-direction: column;
          gap: 12px;
          background: #ffffff;
        }

        .fm-group-block { display: flex; flex-direction: column; gap: 8px; }
        .fm-group-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 4px 2px;
          border-bottom: 1px solid #f1f5f9;
        }
        .fm-group-title { font-size: 13px; font-weight: 700; color: #334155; }
        .fm-group-count { font-size: 11px; color: #94a3b8; font-weight: 600; }
        .fm-group-items { display: flex; flex-direction: column; gap: 8px; }
        .fm-flat-cards-list { display: flex; flex-direction: column; gap: 8px; }

        /* Карточка форс-мажора */
        .fm-card {
          background: #ffffff;
          border: 1px solid #e2e8f0;
          border-left: 4px solid #2563eb;
          border-radius: 8px;
          padding: 11px 14px;
          display: flex;
          flex-direction: column;
          gap: 6px;
          box-shadow: 0 1px 2px rgba(0, 0, 0, 0.03);
          transition: all 0.15s ease;
        }
        .fm-card:hover {
          box-shadow: 0 3px 8px rgba(0, 0, 0, 0.06);
          border-color: #cbd5e1;
        }
        .fm-card-main { display: flex; flex-direction: column; gap: 6px; }
        .fm-card-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .fm-card-zone-info { display: flex; align-items: center; gap: 8px; overflow: hidden; }
        .fm-card-zone-name { font-size: 13.5px; font-weight: 600; color: #0f172a; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .fm-card-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
        .fm-badge-status {
          font-size: 10px;
          font-weight: 700;
          padding: 2px 7px;
          border-radius: 4px;
          background: #fef3c7;
          border: 1px solid #fde68a;
          color: #b45309;
        }
        .fm-btn-delete-card {
          width: 26px;
          height: 26px;
          border-radius: 5px;
          background: transparent;
          border: 1px solid transparent;
          color: #94a3b8;
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: center;
          transition: all 0.12s ease;
        }
        .fm-btn-delete-card:hover {
          background: #fee2e2;
          border-color: #fca5a5;
          color: #dc2626;
        }
        .fm-card-meta-row { display: flex; align-items: center; gap: 8px; }
        .fm-card-date-pill {
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 11px;
          color: #1e40af;
          background: #eff6ff;
          border: 1px solid #bfdbfe;
          padding: 2px 7px;
          border-radius: 4px;
          font-weight: 500;
        }
        .fm-card-date-badge { display: flex; align-items: center; gap: 6px; }
        .fm-card-date-text { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; font-weight: 600; color: #1e40af; }

        /* Пустые состояния */
        .fm-empty-state {
          flex: 1;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          padding: 48px 24px;
          text-align: center;
        }
        .fm-empty-icon { font-size: 44px; margin-bottom: 12px; opacity: 0.9; }
        .fm-empty-title { font-size: 16px; font-weight: 700; color: #0f172a; margin-bottom: 6px; }
        .fm-empty-desc { font-size: 13px; color: #64748b; max-width: 360px; line-height: 1.5; }

        /* Индикатор загрузки / Ошибка */
        .fm-loading-view, .fm-error-view {
          flex: 1;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          padding: 40px;
          gap: 16px;
        }
        .fm-spinner {
          width: 36px;
          height: 36px;
          border: 3px solid #e2e8f0;
          border-top-color: #2563eb;
          border-radius: 50%;
          animation: fm-spin 0.8s linear infinite;
        }
        @keyframes fm-spin { to { transform: rotate(360deg); } }
        .fm-loading-text { font-size: 13px; color: #64748b; font-weight: 500; }
        .fm-error-icon { font-size: 44px; color: #ef4444; }
        .fm-error-title { font-size: 16px; font-weight: 700; color: #0f172a; }
        .fm-error-desc { font-size: 13px; color: #dc2626; max-width: 420px; text-align: center; }
        .fm-btn-retry {
          padding: 8px 16px;
          border-radius: 6px;
          background: #2563eb;
          border: none;
          color: #ffffff;
          font-size: 13px;
          font-weight: 600;
          cursor: pointer;
        }

        /* Футер модального окна */
        .fm-footer {
          min-height: 58px;
          padding: 10px 24px;
          border-top: 1px solid #e2e8f0;
          display: flex;
          align-items: center;
          justify-content: space-between;
          background: #f8fafc;
          font-size: 13px;
          color: #64748b;
          user-select: none;
          flex-shrink: 0;
          gap: 12px;
        }
        .fm-footer-left { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
        .fm-footer-left strong { color: #0f172a; }
        .fm-footer-right { display: flex; align-items: center; }
        .fm-shortcut-hint { color: #94a3b8; font-size: 11px; }

        /* Кнопка "Применить" в стиле второго скрина */
        .fm-btn-apply {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 8px;
          width: auto;
          min-width: 220px;
          height: 38px;
          padding: 0 20px;
          border-radius: 6px;
          background: #2563eb;
          border: 1px solid #1d4ed8;
          color: #ffffff;
          font-size: 13px;
          font-weight: 600;
          cursor: pointer;
          box-shadow: 0 1px 3px rgba(37, 99, 235, 0.25);
          transition: all 0.15s ease;
          white-space: nowrap;
        }
        .fm-btn-apply:hover:not(:disabled) {
          background: #1d4ed8;
          border-color: #1e40af;
          box-shadow: 0 3px 8px rgba(37, 99, 235, 0.35);
          transform: translateY(-1px);
        }
        .fm-btn-apply:active:not(:disabled) { transform: translateY(0); }
        .fm-btn-apply:disabled {
          background: #e2e8f0;
          border-color: #cbd5e1;
          color: #94a3b8;
          cursor: not-allowed;
          box-shadow: none;
        }

        /* Выбор ДО вручную */
        .fm-no-org-view {
          flex: 1;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          padding: 30px;
          gap: 16px;
          overflow-y: auto;
        }
        .fm-org-cards-list {
          display: flex;
          flex-direction: column;
          gap: 8px;
          max-width: 520px;
          width: 100%;
          max-height: 280px;
          overflow-y: auto;
          padding: 4px;
        }
        .fm-org-pick-btn {
          display: flex;
          align-items: center;
          gap: 12px;
          padding: 10px 14px;
          border-radius: 6px;
          background: #ffffff;
          border: 1px solid #e2e8f0;
          color: #0f172a;
          cursor: pointer;
          text-align: left;
          transition: all 0.12s ease;
        }
        .fm-org-pick-btn:hover {
          background: #eff6ff;
          border-color: #93c5fd;
          transform: translateX(2px);
        }
        .fm-org-pick-icon { font-size: 16px; }
        .fm-org-pick-info { display: flex; flex-direction: column; gap: 2px; overflow: hidden; }
        .fm-org-pick-name { font-size: 13px; font-weight: 600; color: #0f172a; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .fm-org-pick-id { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: #64748b; }
        .fm-manual-id-wrap { display: flex; gap: 8px; max-width: 520px; width: 100%; }

        /* Toast уведомления */
        .fm-toast-container {
          position: absolute;
          top: 74px;
          right: 24px;
          z-index: 10000;
          display: flex;
          flex-direction: column;
          gap: 8px;
          pointer-events: none;
        }
        .fm-toast {
          pointer-events: auto;
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 11px 16px;
          border-radius: 8px;
          font-size: 13px;
          font-weight: 500;
          box-shadow: 0 10px 25px rgba(0, 0, 0, 0.15);
          transition: all 0.25s cubic-bezier(0.16, 1, 0.3, 1);
          max-width: 380px;
        }
        .fm-toast-success { background: #f0fdf4; border: 1px solid #86efac; color: #166534; }
        .fm-toast-error { background: #fef2f2; border: 1px solid #fca5a5; color: #991b1b; }
        .fm-toast-info { background: #eff6ff; border: 1px solid #93c5fd; color: #1e40af; }
        .fm-toast-icon { font-size: 15px; flex-shrink: 0; }
        .fm-toast-msg { line-height: 1.4; }

        /* Диалог подтверждения */
        .fm-confirm-overlay {
          position: absolute;
          inset: 0;
          background: rgba(15, 23, 42, 0.4);
          backdrop-filter: blur(2px);
          z-index: 2000;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 20px;
        }
        .fm-confirm-box {
          width: 440px;
          max-width: 95%;
          background: #ffffff;
          border: 1px solid #e2e8f0;
          border-radius: 12px;
          box-shadow: 0 20px 40px rgba(15, 23, 42, 0.2);
          padding: 20px;
          display: flex;
          flex-direction: column;
          gap: 14px;
        }
        .fm-confirm-header { display: flex; align-items: center; gap: 10px; }
        .fm-confirm-icon { font-size: 20px; }
        .fm-confirm-title { font-size: 16px; font-weight: 700; color: #0f172a; }
        .fm-confirm-body { font-size: 13.5px; color: #475569; line-height: 1.5; }
        .fm-confirm-actions { display: flex; justify-content: flex-end; gap: 10px; }
        .fm-btn-confirm-cancel {
          padding: 7px 14px;
          border-radius: 6px;
          background: #f8fafc;
          border: 1px solid #cbd5e1;
          color: #475569;
          font-size: 13px;
          font-weight: 500;
          cursor: pointer;
        }
        .fm-btn-confirm-cancel:hover { background: #f1f5f9; color: #0f172a; }
        .fm-btn-confirm-proceed {
          padding: 7px 15px;
          border-radius: 6px;
          background: #dc2626;
          border: 1px solid #b91c1c;
          color: #ffffff;
          font-size: 13px;
          font-weight: 600;
          cursor: pointer;
        }
        .fm-btn-confirm-proceed:hover { background: #b91c1c; }

        /* ====================================================================
           АДАПТИВНЫЕ МЕДИА-ЗАПРОСЫ ПОД РАЗРЕШЕНИЯ
           ==================================================================== */

        /* Средние экраны и ноутбуки (до 1180px) */
        @media (max-width: 1180px) {
          .fm-window {
            width: 98vw;
            height: 94vh;
          }
          .fm-col-form {
            width: 480px;
          }
        }

        /* Планшеты и компактные ноутбуки (до 920px): стек в 1 колонку со скроллом */
        @media (max-width: 920px) {
          #fm-manager-modal {
            padding: 8px;
          }
          .fm-window {
            width: 100%;
            height: 98vh;
            max-height: none;
            border-radius: 8px;
          }
          .fm-split-view {
            flex-direction: column;
            overflow-y: auto;
          }
          .fm-col-form {
            width: 100%;
            border-right: none;
            border-bottom: 2px solid #e2e8f0;
            overflow-y: visible;
            flex-shrink: 0;
          }
          .fm-col-list {
            overflow-y: visible;
            min-height: 480px;
            flex-shrink: 0;
          }
          .fm-footer {
            flex-direction: column;
            height: auto;
            padding: 12px 16px;
            gap: 12px;
            align-items: stretch;
          }
          .fm-footer-left {
            justify-content: center;
          }
          .fm-footer-right {
            justify-content: stretch;
          }
          .fm-btn-apply {
            width: 100%;
          }
        }

        /* Мобильные экраны (до 560px) */
        @media (max-width: 560px) {
          .fm-header {
            padding: 10px 14px;
            flex-direction: column;
            align-items: flex-start;
          }
          .fm-header-right {
            width: 100%;
            justify-content: space-between;
          }
          .fm-cal-months {
            flex-direction: column;
          }
          .fm-list-controls {
            flex-direction: column;
            align-items: stretch;
          }
          .fm-group-tabs {
            justify-content: center;
          }
        }
      `;

      document.head.appendChild(style);
    }
  }

  window.forceMajeureManager = new ForceMajeureManager();
  console.log('[ForceMajeureManager] Модуль управления форс-мажорами (Light Theme) готов к работе.');
})();