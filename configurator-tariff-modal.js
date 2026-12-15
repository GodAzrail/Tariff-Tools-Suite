// ============================================================================
// Tariff Tools Suite - Configurator Tariff Details Modal (configurator-tariff-modal.js)
// Кнопка "Детали тарифа" на карточках ДО в /configurator + модальное окно:
// 1) МГХ-сетка и цены  2) График работы ДО в полигоне и интервалы
// 3) Способы оплаты    4) Стоимость подъёма и ПРР (если > 0)
// ============================================================================
(function () {
  'use strict';

  // Если скрипт запущен в изолированном контексте (Isolated World),
  // внедряем его в основной контекст страницы (Main World) для доступа к React Fiber и window.fetch
  if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getURL === 'function') {
    if (!window.__tts_cfg_injected) {
      window.__tts_cfg_injected = true;
      try {
        const s = document.createElement('script');
        s.src = chrome.runtime.getURL('configurator-tariff-modal.js');
        s.onload = () => s.remove();
        (document.head || document.documentElement).appendChild(s);
      } catch (_) {}
    }
  }

  if (window.configuratorTariffModal) return;

  // Автоматический перехват запроса поиска тарифов по точке для фоллбэк-кэша
  window.__tts_search_tariffs = window.__tts_search_tariffs || [];
  try {
    const origFetch = window.fetch;
    window.fetch = async function (...args) {
      const res = await origFetch.apply(this, args);
      const url = typeof args[0] === 'string' ? args[0] : (args[0]?.url || '');
      if (url.includes('/api/tariff/searchByPoint')) {
        try {
          const clone = res.clone();
          clone.json().then(data => {
            if (data?.data?.tariffs && Array.isArray(data.data.tariffs)) {
              window.__tts_search_tariffs = data.data.tariffs;
              if (window.configuratorTariffModal && typeof window.configuratorTariffModal.scanCards === 'function') {
                setTimeout(() => window.configuratorTariffModal.scanCards(), 150);
              }
            }
          }).catch(() => {});
        } catch (_) {}
      }
      return res;
    };
  } catch (_) {}

  const RU_DAYS_SHORT = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

  class ConfiguratorTariffModal {
    constructor() {
      this.orgCache = new Map();    // orgId -> Promise<orgData>
      this.tariffCache = new Map(); // `${orgId}_${tariffId}` -> Promise<tariffData>
      this.injectStyles();
      this.initObserver();
    }

    // Автоматический поиск актуального JWT-токена во всех хранилищах
    getAuthHeader() {
      if (typeof document.ttt === 'string' && document.ttt.includes('eyJ')) {
        const m = document.ttt.match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
        if (m) return 'Bearer ' + m[0];
      }
      try {
        const raw = localStorage.getItem('.auth');
        if (raw) {
          const m = raw.match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
          if (m) return 'Bearer ' + m[0];
        }
      } catch (_) {}
      for (const storage of [localStorage, sessionStorage]) {
        try {
          for (let i = 0; i < storage.length; i++) {
            const val = storage.getItem(storage.key(i)) || '';
            const m = val.match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
            if (m) return 'Bearer ' + m[0];
          }
        } catch (_) {}
      }
      const cm = (document.cookie || '').match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
      return cm ? 'Bearer ' + cm[0] : '';
    }

    escapeHtml(str) {
      return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    formatMoney(val) {
      if (val === null || val === undefined || val === '') return '—';
      const num = Number(val);
      if (isNaN(num)) return String(val);
      return num.toLocaleString('ru-RU') + ' ₽';
    }

    // Извлечение объекта tariff из React Fiber карточки (или fallback на перехваченный кэш)
    extractTariffFromCard(cardEl) {
      if (!cardEl) return null;

      // 1. Попытка извлечь из React Fiber компонента карточки
      const fiberKey = Object.keys(cardEl).find(
        k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')
      );
      if (fiberKey) {
        let fiber = cardEl[fiberKey];
        let depth = 0;
        while (fiber && depth < 20) {
          const props = fiber.memoizedProps;
          if (props && props.tariff && props.tariff.id && props.tariff.organizationId) {
            return props.tariff;
          }
          fiber = fiber.return;
          depth++;
        }
      }

      // 2. Фоллбэк: сопоставление по перехваченному списку тарифов по названию
      const titleEl = cardEl.querySelector('.typography_subtitle2, [class*="_limited_"], [class*="title"]') ||
                      cardEl.querySelector('span');
      const title = titleEl ? titleEl.textContent.trim() : '';

      if (title && Array.isArray(window.__tts_search_tariffs) && window.__tts_search_tariffs.length > 0) {
        const found = window.__tts_search_tariffs.find(t => t.name === title);
        if (found) return found;
      }

      return null;
    }

    // Сканирование карточек на странице /configurator
    scanCards() {
      if (!window.location.pathname.includes('/configurator')) return;

      // Способ 1: по Emotion классу e1so8ro01 (TariffComponent)
      let cards = Array.from(document.querySelectorAll('div[class*="e1so8ro01"]'));

      // Способ 2: поиск по иконкам icomoon-icon__open-in-new
      if (cards.length === 0) {
        const openIcons = document.querySelectorAll('.icomoon-icon__open-in-new, [class*="open-in-new"]');
        openIcons.forEach(icon => {
          const card = icon.closest('div[class*="e1so8ro01"]') || icon.closest('div[class*="css-urqszi"]') || icon.parentElement?.parentElement;
          if (card && !cards.includes(card)) cards.push(card);
        });
      }

      cards.forEach(card => {
        if (card.querySelector('.tts-cfg-detail-btn')) return;

        const tariffMeta = this.extractTariffFromCard(card);
        if (!tariffMeta) return;

        const headerRow = card.querySelector('div[class*="e1so8ro00"]') ||
                          card.querySelector('.icomoon-icon__open-in-new, [class*="open-in-new"]')?.parentElement ||
                          card.firstElementChild;
        if (!headerRow) return;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'tts-cfg-detail-btn';
        btn.title = 'Открыть МГХ-сетку, график работы ДО, способы оплаты и стоимость подъёма';
        btn.innerHTML = `
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
            <polyline points="14 2 14 8 20 8"/>
            <line x1="16" y1="13" x2="8" y2="13"/>
            <line x1="16" y1="17" x2="8" y2="17"/>
            <line x1="10" y1="9" x2="8" y2="9"/>
          </svg>
          <span>Детали</span>
        `;

        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          e.preventDefault();
          this.openModalForTariff(tariffMeta);
        });

        // Вставляем кнопку рядом с иконкой открытия в новой вкладке
        const openIcon = headerRow.querySelector('.icomoon-icon__open-in-new, [class*="open-in-new"]');
        if (openIcon && openIcon.parentElement === headerRow) {
          const actionsWrap = document.createElement('div');
          actionsWrap.className = 'tts-cfg-card-actions';
          headerRow.insertBefore(actionsWrap, openIcon);
          actionsWrap.appendChild(btn);
          actionsWrap.appendChild(openIcon);
        } else {
          headerRow.appendChild(btn);
        }
      });
    }

    // Наблюдатель за появлением карточек ДО на странице /configurator
    initObserver() {
      const runScan = () => this.scanCards();

      const observer = new MutationObserver(() => runScan());
      observer.observe(document.documentElement, { childList: true, subtree: true });

      window.addEventListener('spa-route-changed', () => setTimeout(runScan, 300));
      window.addEventListener('popstate', () => setTimeout(runScan, 300));

      runScan();
    }

    // Загрузка данных тарифа (/api/tariff/openTariff)
    async fetchTariffDetails(tariffId, orgId, tariffType = 1) {
      const cacheKey = `${orgId || ''}_${tariffId}`;
      if (this.tariffCache.has(cacheKey)) {
        return this.tariffCache.get(cacheKey);
      }

      const promise = (async () => {
        const headers = { 'Accept': 'application/json' };
        const auth = this.getAuthHeader();
        if (auth) headers['Authorization'] = auth;

        const q = new URLSearchParams({
          command: '2',
          organizationId: String(orgId || ''),
          tariffId: String(tariffId || '')
        });

        let res = await fetch(`/api/tariff/openTariff?` + q.toString(), {
          headers,
          credentials: 'include'
        }).then(r => r.json()).catch(() => null);

        // Резервная попытка запроса, если формат параметров отличается
        if (!res || res.code !== 0) {
          res = await fetch(`/api/tariff/openTariff?tariffId=${encodeURIComponent(tariffId)}&organizationId=${encodeURIComponent(orgId || '')}`, {
            headers,
            credentials: 'include'
          }).then(r => r.json()).catch(() => null);
        }

        if (res && res.code === 0 && res.data) {
          return res.data;
        }
        if (res && res.id) return res;
        throw new Error(res?.message || 'Не удалось загрузить данные тарифа');
      })();

      this.tariffCache.set(cacheKey, promise);
      promise.catch(() => this.tariffCache.delete(cacheKey));
      return promise;
    }

    // Загрузка данных ДО (/api/deliveryOrganization/get)
    async fetchOrgDetails(orgId) {
      if (!orgId) return null;
      if (this.orgCache.has(orgId)) {
        return this.orgCache.get(orgId);
      }

      const promise = (async () => {
        const headers = { 'Accept': 'application/json' };
        const auth = this.getAuthHeader();
        if (auth) headers['Authorization'] = auth;

        const res = await fetch(`/api/deliveryOrganization/get?id=${encodeURIComponent(orgId)}`, {
          headers,
          credentials: 'include'
        }).then(r => r.json()).catch(() => null);

        if (res && res.code === 0 && res.data) {
          return res.data;
        }
        if (res && res.id) return res;
        return res?.data || res || null;
      })();

      this.orgCache.set(orgId, promise);
      promise.catch(() => this.orgCache.delete(orgId));
      return promise;
    }

    // Открытие модального окна и загрузка данных
    async openModalForTariff(tariffCardMeta) {
      this.ensureModalHost();
      const backdrop = document.getElementById('tts-cfg-modal-backdrop');
      if (!backdrop) return;

      const polyNames = (tariffCardMeta.polygons || []).map(p => p.name).join(', ') || 'Не указан';

      backdrop.innerHTML = `
        <div class="tts-cfg-modal">
          <header class="tts-cfg-modal-header">
            <div class="tts-cfg-modal-title-group">
              <div class="tts-cfg-modal-badge">ТАРИФ</div>
              <div>
                <h3 class="tts-cfg-modal-title">${this.escapeHtml(tariffCardMeta.name)}</h3>
                <div class="tts-cfg-modal-subtitle">
                  <strong>${this.escapeHtml(tariffCardMeta.organizationName)}</strong> •
                  Полигон: <strong>${this.escapeHtml(polyNames)}</strong> •
                  От <strong>${this.formatMoney(tariffCardMeta.minPrice)}</strong>
                </div>
              </div>
            </div>
            <button type="button" class="tts-cfg-modal-close" id="tts-cfg-modal-close" title="Закрыть (Esc)">✕</button>
          </header>
          <div class="tts-cfg-modal-body" id="tts-cfg-modal-body">
            <div class="tts-cfg-loading">
              <div class="tts-cfg-spinner"></div>
              <span>Загрузка МГХ-сетки, графика работы ДО и параметров тарифа...</span>
            </div>
          </div>
        </div>
      `;

      backdrop.style.display = 'flex';
      this.bindModalCloseEvents(backdrop);

      try {
        const [tariffData, orgData] = await Promise.all([
          this.fetchTariffDetails(tariffCardMeta.id, tariffCardMeta.organizationId),
          this.fetchOrgDetails(tariffCardMeta.organizationId)
        ]);

        const bodyEl = document.getElementById('tts-cfg-modal-body');
        if (bodyEl) {
          bodyEl.innerHTML = this.renderModalContent(tariffCardMeta, tariffData, orgData);
        }
      } catch (err) {
        const bodyEl = document.getElementById('tts-cfg-modal-body');
        if (bodyEl) {
          bodyEl.innerHTML = `
            <div class="tts-cfg-error">
              ⚠️ Ошибка получения данных: ${this.escapeHtml(err.message || err)}
            </div>
          `;
        }
      }
    }

    // Генерация содержимого модального окна
    renderModalContent(cardMeta, tariff, org) {
      const paymentHtml = this.renderPaymentAndLiftSection(tariff);
      const scheduleHtml = this.renderScheduleAndIntervalsSection(cardMeta, tariff, org);
      const mghHtml = this.renderMghGridSection(tariff, org);

      return `
        <div class="tts-cfg-sections-grid">
          ${paymentHtml}
          ${scheduleHtml}
          ${mghHtml}
        </div>
      `;
    }

    // 1. Секция: Способы оплаты, типы продаж и стоимость подъёма (если > 0)
    renderPaymentAndLiftSection(tariff) {
      const paymentMap = {
        1: { label: 'При получении (Наличные / Карта курьеру)', icon: '', cls: 'is-amber' },
        2: { label: 'Только онлайн-оплата (Предоплата)', icon: '', cls: 'is-blue' },
        3: { label: 'Все способы оплаты (Онлайн + При получении)', icon: '', cls: 'is-green' }
      };
      const saleMap = {
        1: 'Физические лица (Розница)',
        2: 'Юридические лица (B2B)',
        3: 'Физ. лица + Юр. лица (Все клиенты)'
      };
      const acceptingMap = {
        1: 'День в день (Сегодня)',
        2: 'На следующий день и далее',
        3: 'Через 1 день и далее'
      };

      const payInfo = paymentMap[tariff.paymentType] || {
        label: `Код типа оплаты: ${tariff.paymentType ?? '—'}`,
        icon: '💳',
        cls: 'is-blue'
      };
      const saleLabel = saleMap[tariff.saleType] || `Тип продаж: ${tariff.saleType ?? '—'}`;
      const acceptingLabel = acceptingMap[tariff.acceptingDate] || `Код: ${tariff.acceptingDate ?? '—'}`;

      // Проверяем все ненулевые данные по подъёму и порогам
      const liftClient = Number(tariff.liftingPrice) || 0;
      const liftInternal = Number(tariff.liftingInternalPrice) || 0;
      const thresholdLimit = Number(tariff.orderThresholdLimit) || 0;
      const thresholdPrice = Number(tariff.orderThresholdPrice) || 0;
      const priceLimit = Number(tariff.priceLimit) || 0;

      // Проверяем ПРР (разгрузку/подъём) внутри строк МГХ
      const selectedGroup = (tariff.vwcGroups || []).find(g => g.groupId === tariff.selectedVwcGroupId) || (tariff.vwcGroups || [])[0];
      const hasRowHandling = (selectedGroup?.fixedConditions || []).some(
        c => (Number(c.handlingPrice) || 0) > 0 || (Number(c.handlingInternalPrice) || 0) > 0
      );

      const hasAnyLift = liftClient > 0 || liftInternal > 0 || hasRowHandling;

      return `
        <section class="tts-cfg-section">
          <div class="tts-cfg-section-title">Способы оплаты, условия и стоимость подъёма</div>
          <div class="tts-cfg-cards-row">
            <div class="tts-cfg-info-box">
              <div class="tts-cfg-info-label">Способ оплаты</div>
              <div class="tts-cfg-info-value">
                <span class="tts-cfg-pill ${payInfo.cls}">${payInfo.icon} ${this.escapeHtml(payInfo.label)}</span>
              </div>
            </div>

            <div class="tts-cfg-info-box">
              <div class="tts-cfg-info-label">Категория клиентов</div>
              <div class="tts-cfg-info-value">${this.escapeHtml(saleLabel)}</div>
            </div>

            <div class="tts-cfg-info-box">
              <div class="tts-cfg-info-label">Доступность оформления</div>
              <div class="tts-cfg-info-value">${this.escapeHtml(acceptingLabel)}</div>
            </div>

            ${hasAnyLift ? `
              <div class="tts-cfg-info-box is-highlight-lift">
                <div class="tts-cfg-info-label">Стоимость подъёма на этаж</div>
                <div class="tts-cfg-info-value">
                  ${liftClient > 0 ? `Клиент: <strong>${this.formatMoney(liftClient)} / этаж</strong>` : ''}
                  ${liftInternal > 0 ? `<span class="tts-cfg-muted"> (Внутр.: ${this.formatMoney(liftInternal)})</span>` : ''}
                  ${liftClient === 0 && liftInternal === 0 && hasRowHandling ? 'Задана в строках МГХ-сетки ниже' : ''}
                </div>
              </div>
            ` : ''}

            ${thresholdLimit > 0 || thresholdPrice > 0 ? `
              <div class="tts-cfg-info-box">
                <div class="tts-cfg-info-label">Порог суммы заказа</div>
                <div class="tts-cfg-info-value">
                  От ${this.formatMoney(thresholdLimit)} → доставка <strong>${this.formatMoney(thresholdPrice)}</strong>
                </div>
              </div>
            ` : ''}

            ${priceLimit > 0 ? `
              <div class="tts-cfg-info-box">
                <div class="tts-cfg-info-label">Лимит стоимости заказа</div>
                <div class="tts-cfg-info-value">${this.formatMoney(priceLimit)}</div>
              </div>
            ` : ''}
          </div>
        </section>
      `;
    }

    // 2. Секция: График работы ДО в этом полигоне + активные интервалы тарифа
    renderScheduleAndIntervalsSection(cardMeta, tariff, org) {
      const polygons = cardMeta.polygons || [];
      const primaryPoly = polygons[0] || {};
      const polyId = primaryPoly.id;
      const polyName = primaryPoly.name || 'Выбранный полигон';

      const scheduleRoot = org?.schedule || {};
      const schedulesDict = scheduleRoot.schedules || {};
      const ZERO_GUID = '00000000-0000-0000-0000-000000000000';

      // Ищем расписание для конкретного полигона карточки, иначе общее расписание ДО
      const polySchedule = (polyId && schedulesDict[polyId]) || schedulesDict[ZERO_GUID] || Object.values(schedulesDict)[0] || null;
      const isCustomPolySchedule = Boolean(polyId && schedulesDict[polyId]);

      let scheduleVisualHtml = '<span class="tts-cfg-muted">График работы не задан</span>';

      if (polySchedule) {
        const sType = String(polySchedule.$type || '').toLowerCase();
        if (sType === 'week' || typeof polySchedule.weekDays === 'number') {
          const mask = Number(polySchedule.weekDays) || 0;
          const daysPills = RU_DAYS_SHORT.map((dayName, idx) => {
            const isWorking = (mask & (1 << idx)) !== 0;
            return `<span class="tts-cfg-day-chip ${isWorking ? 'is-work' : 'is-off'}" title="${isWorking ? 'Рабочий день' : 'Выходной'}">${dayName}</span>`;
          }).join('');
          const allWeek = mask === 127 ? '<span class="tts-cfg-schedule-summary">Ежедневно (Без выходных)</span>' : '';
          scheduleVisualHtml = `<div class="tts-cfg-days-row">${daysPills} ${allWeek}</div>`;
        } else if (sType === 'shift') {
          scheduleVisualHtml = `
            <div class="tts-cfg-shift-info">
              Сменный график: <strong>${polySchedule.workDaysCount || 0} раб. / ${polySchedule.restDaysCount || 0} вых.</strong>
              ${polySchedule.startDate ? `(старт с ${this.escapeHtml(polySchedule.startDate)})` : ''}
            </div>
          `;
        } else {
          scheduleVisualHtml = `<code>${this.escapeHtml(JSON.stringify(polySchedule))}</code>`;
        }
      }

      // Активные форс-мажоры по этому полигону или всей ДО
      const fmList = (scheduleRoot.forceMajeures || []).filter(
        fm => !fm.polygonId || fm.polygonId === ZERO_GUID || fm.polygonId === polyId
      );

      // Активные временные интервалы в этом тарифе
      const activeIntervals = (tariff.timeIntervals || [])
        .filter(it => it.isSelected)
        .sort((a, b) => String(a.startTime || '').localeCompare(String(b.startTime || '')));

      return `
        <section class="tts-cfg-section">
          <div class="tts-cfg-section-title">График работы ДО в полигоне и интервалы доставки</div>

          <div class="tts-cfg-schedule-bar">
            <div class="tts-cfg-schedule-col">
              <div class="tts-cfg-info-label">
                График ДО в полигоне «${this.escapeHtml(polyName)}»
                <span class="tts-cfg-tag-subtle">${isCustomPolySchedule ? 'Индивидуальный по полигону' : 'Общий по ДО'}</span>
              </div>
              ${scheduleVisualHtml}
            </div>

            ${fmList.length > 0 ? `
              <div class="tts-cfg-fm-box">
                <div class="tts-cfg-fm-title">Активные форс-мажоры (${fmList.length})</div>
                ${fmList.map(fm => `
                  <div class="tts-cfg-fm-item">
                    ${this.escapeHtml(fm.startDate || '')} — ${this.escapeHtml(fm.endDate || '')}
                    ${fm.comment ? `(${this.escapeHtml(fm.comment)})` : ''}
                  </div>
                `).join('')}
              </div>
            ` : ''}
          </div>

          <div class="tts-cfg-sub-header">Действующие интервалы доставки по тарифу (${activeIntervals.length})</div>
          ${activeIntervals.length === 0 ? `
            <div class="tts-cfg-empty-box">В тарифе нет отмеченных временных интервалов</div>
          ` : `
            <div class="tts-cfg-intervals-grid">
              ${activeIntervals.map(it => {
                const start = String(it.startTime || '').slice(0, 5);
                const end = String(it.endTime || '').slice(0, 5);
                const orderBefore = String(it.orderBefore || '').slice(0, 5);
                const adj = Number(it.priceAdjustment) || 0;
                const mult = Number(it.priceMultiplier) || 1;
                const intAdj = Number(it.internalPriceAdjustment) || 0;

                const badges = [];
                if (adj !== 0) badges.push(`${adj > 0 ? '+' : ''}${adj} ₽`);
                if (mult !== 1) badges.push(`×${mult}`);
                if (intAdj !== 0) badges.push(`внутр. ${intAdj > 0 ? '+' : ''}${intAdj} ₽`);

                return `
                  <div class="tts-cfg-interval-card">
                    <div class="tts-cfg-interval-time">${this.escapeHtml(start)} – ${this.escapeHtml(end)}</div>
                    <div class="tts-cfg-interval-meta">Приём до: <strong>${this.escapeHtml(orderBefore)}</strong></div>
                    ${badges.length > 0 ? `<div class="tts-cfg-interval-adj">${badges.join(' • ')}</div>` : ''}
                  </div>
                `;
              }).join('')}
            </div>
          `}
        </section>
      `;
    }

    // 3. Секция: МГХ-сетка и стоимость
    renderMghGridSection(tariff) {
      const groups = tariff.vwcGroups || [];
      const activeGroup = groups.find(g => g.groupId === tariff.selectedVwcGroupId) || groups[0];

      if (!activeGroup) {
        return `
          <section class="tts-cfg-section">
            <div class="tts-cfg-section-title">МГХ-сетка тарифа</div>
            <div class="tts-cfg-empty-box">Набор МГХ-сеток не найден в тарифе</div>
          </section>
        `;
      }

      const rows = (activeGroup.fixedConditions || []).filter(r => !r.disabled);

      // Проверяем, есть ли хотя бы в одной строке ненулевые значения доп. колонок
      const hasSidesSum = rows.some(r => (Number(r.maxLengthSum) || 0) > 0);
      const hasReturnPrice = rows.some(r => (Number(r.returnPrice) || 0) > 0);
      const hasHandling = rows.some(
        r => (Number(r.handlingPrice) || 0) > 0 || (Number(r.handlingInternalPrice) || 0) > 0
      );

      return `
        <section class="tts-cfg-section">
          <div class="tts-cfg-section-header-row">
            <div class="tts-cfg-section-title">
              МГХ-сетка: <span class="tts-cfg-accent">${this.escapeHtml(activeGroup.groupName || 'Стандарт')}</span>
            </div>
            ${activeGroup.percentOfInternalPrice ? `
              <span class="tts-cfg-pill is-blue">% от внутренней цены: ${activeGroup.percentOfInternalPrice}%</span>
            ` : ''}
          </div>

          ${rows.length === 0 ? `
            <div class="tts-cfg-empty-box">Нет активных фиксированных строк МГХ</div>
          ` : `
            <div class="tts-cfg-table-wrap">
              <table class="tts-cfg-table">
                <thead>
                  <tr>
                    <th>№</th>
                    <th>Макс. вес (кг)</th>
                    <th>Макс. объём (м³)</th>
                    <th>Макс. длина стороны (мм)</th>
                    ${hasSidesSum ? '<th>Сумма сторон (мм)</th>' : ''}
                    <th>Цена для клиента</th>
                    <th>Внутренняя цена (ДО)</th>
                    ${hasReturnPrice ? '<th>Возврат</th>' : ''}
                    ${hasHandling ? '<th>ПРР / Подъём</th>' : ''}
                  </tr>
                </thead>
                <tbody>
                  ${rows.map((r, idx) => `
                    <tr>
                      <td class="tts-cfg-mono tts-cfg-muted">${idx + 1}</td>
                      <td class="tts-cfg-mono"><strong>${r.maxWeight ?? '—'}</strong> кг</td>
                      <td class="tts-cfg-mono"><strong>${r.maxVolume ?? '—'}</strong> м³</td>
                      <td class="tts-cfg-mono">${r.maxLength ? `${r.maxLength} мм (${(r.maxLength / 1000).toFixed(2)} м)` : '—'}</td>
                      ${hasSidesSum ? `<td class="tts-cfg-mono">${r.maxLengthSum ? `${r.maxLengthSum} мм` : '—'}</td>` : ''}
                      <td class="tts-cfg-mono tts-cfg-price-client">${this.formatMoney(r.customerPrice)}</td>
                      <td class="tts-cfg-mono tts-cfg-price-internal">${this.formatMoney(r.internalPrice)}</td>
                      ${hasReturnPrice ? `<td class="tts-cfg-mono">${r.returnPrice ? this.formatMoney(r.returnPrice) : '—'}</td>` : ''}
                      ${hasHandling ? `
                        <td class="tts-cfg-mono">
                          ${r.handlingPrice ? `Клиент: ${this.formatMoney(r.handlingPrice)}` : ''}
                          ${r.handlingInternalPrice ? ` (ДО: ${this.formatMoney(r.handlingInternalPrice)})` : ''}
                        </td>
                      ` : ''}
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          `}
        </section>
      `;
    }

    ensureModalHost() {
      if (document.getElementById('tts-cfg-modal-backdrop')) return;
      const backdrop = document.createElement('div');
      backdrop.id = 'tts-cfg-modal-backdrop';
      backdrop.className = 'tts-cfg-modal-backdrop';
      backdrop.style.display = 'none';
      document.body.appendChild(backdrop);

      window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && backdrop.style.display !== 'none') {
          this.closeModal();
        }
      });
    }

    bindModalCloseEvents(backdrop) {
      const closeBtn = backdrop.querySelector('#tts-cfg-modal-close');
      if (closeBtn) closeBtn.onclick = () => this.closeModal();
      backdrop.onclick = (e) => {
        if (e.target === backdrop) this.closeModal();
      };
    }

    closeModal() {
      const backdrop = document.getElementById('tts-cfg-modal-backdrop');
      if (backdrop) {
        backdrop.style.display = 'none';
        backdrop.innerHTML = '';
      }
    }

    injectStyles() {
      if (document.getElementById('tts-cfg-modal-styles')) return;
      const style = document.createElement('style');
      style.id = 'tts-cfg-modal-styles';
      style.textContent = `
        .tts-cfg-card-actions {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          margin-left: auto;
        }
        .tts-cfg-detail-btn {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          padding: 3px 9px;
          height: 24px;
          border-radius: 5px;
          border: 1px solid rgba(25, 118, 210, 0.35);
          background: rgba(25, 118, 210, 0.08);
          color: #1976d2;
          font-size: 11.5px;
          font-weight: 600;
          cursor: pointer;
          transition: all 0.15s ease;
          white-space: nowrap;
          flex-shrink: 0;
        }
        .tts-cfg-detail-btn:hover {
          background: #1976d2;
          color: #ffffff;
          border-color: #1976d2;
          box-shadow: 0 2px 6px rgba(25, 118, 210, 0.28);
        }

        .tts-cfg-modal-backdrop {
          position: fixed;
          inset: 0;
          background: rgba(15, 23, 42, 0.62);
          backdrop-filter: blur(3px);
          z-index: 9999999;
          align-items: center;
          justify-content: center;
          padding: 20px;
          box-sizing: border-box;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        .tts-cfg-modal {
          width: 100%;
          max-width: 960px;
          max-height: 88vh;
          background: #ffffff;
          color: #0f172a;
          border-radius: 12px;
          border: 1px solid #e2e8f0;
          box-shadow: 0 24px 60px rgba(0, 0, 0, 0.28);
          display: flex;
          flex-direction: column;
          overflow: hidden;
        }
        .tts-cfg-modal-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 14px 20px;
          background: #f8fafc;
          border-bottom: 1px solid #e2e8f0;
          gap: 12px;
        }
        .tts-cfg-modal-title-group {
          display: flex;
          align-items: center;
          gap: 12px;
        }
        .tts-cfg-modal-badge {
          background: #dbeafe;
          color: #1d4ed8;
          font-size: 10px;
          font-weight: 800;
          padding: 4px 8px;
          border-radius: 6px;
          letter-spacing: 0.5px;
        }
        .tts-cfg-modal-title {
          margin: 0;
          font-size: 16px;
          font-weight: 700;
          color: #0f172a;
        }
        .tts-cfg-modal-subtitle {
          font-size: 12px;
          color: #475569;
          margin-top: 3px;
        }
        .tts-cfg-modal-close {
          width: 32px;
          height: 32px;
          border-radius: 6px;
          border: none;
          background: transparent;
          color: #64748b;
          font-size: 18px;
          cursor: pointer;
          transition: all 0.15s ease;
        }
        .tts-cfg-modal-close:hover {
          background: #e2e8f0;
          color: #0f172a;
        }

        .tts-cfg-modal-body {
          padding: 18px 20px;
          overflow-y: auto;
          flex: 1;
        }
        .tts-cfg-sections-grid {
          display: flex;
          flex-direction: column;
          gap: 16px;
        }
        .tts-cfg-section {
          background: #ffffff;
          border: 1px solid #e2e8f0;
          border-radius: 8px;
          padding: 14px 16px;
        }
        .tts-cfg-section-header-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          margin-bottom: 10px;
        }
        .tts-cfg-section-title {
          font-size: 13.5px;
          font-weight: 700;
          color: #0f172a;
          margin-bottom: 10px;
        }
        .tts-cfg-section-header-row .tts-cfg-section-title {
          margin-bottom: 0;
        }
        .tts-cfg-accent {
          color: #1976d2;
        }

        .tts-cfg-cards-row {
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
          gap: 10px;
        }
        .tts-cfg-info-box {
          background: #f8fafc;
          border: 1px solid #e2e8f0;
          border-radius: 6px;
          padding: 10px 12px;
        }
        .tts-cfg-info-box.is-highlight-lift {
          background: #fffbeb;
          border-color: #fde68a;
        }
        .tts-cfg-info-label {
          font-size: 11px;
          color: #64748b;
          margin-bottom: 5px;
          display: flex;
          align-items: center;
          gap: 6px;
          flex-wrap: wrap;
        }
        .tts-cfg-info-value {
          font-size: 12.5px;
          font-weight: 600;
          color: #1e293b;
        }

        .tts-cfg-pill {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 3px 8px;
          border-radius: 5px;
          font-size: 11.5px;
          font-weight: 600;
        }
        .tts-cfg-pill.is-green { background: #ecfdf5; color: #047857; border: 1px solid #a7f3d0; }
        .tts-cfg-pill.is-blue { background: #eff6ff; color: #1d4ed8; border: 1px solid #bfdbfe; }
        .tts-cfg-pill.is-amber { background: #fffbeb; color: #b45309; border: 1px solid #fde68a; }

        .tts-cfg-schedule-bar {
          display: flex;
          align-items: flex-start;
          justify-content: space-between;
          gap: 16px;
          flex-wrap: wrap;
          background: #f8fafc;
          border: 1px solid #e2e8f0;
          border-radius: 6px;
          padding: 10px 12px;
          margin-bottom: 12px;
        }
        .tts-cfg-days-row {
          display: flex;
          align-items: center;
          gap: 5px;
          flex-wrap: wrap;
          margin-top: 4px;
        }
        .tts-cfg-day-chip {
          width: 28px;
          height: 24px;
          border-radius: 5px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          font-size: 11px;
          font-weight: 700;
        }
        .tts-cfg-day-chip.is-work {
          background: #dcfce7;
          color: #15803d;
          border: 1px solid #86efac;
        }
        .tts-cfg-day-chip.is-off {
          background: #f1f5f9;
          color: #94a3b8;
          border: 1px solid #e2e8f0;
          text-decoration: line-through;
        }
        .tts-cfg-schedule-summary {
          font-size: 12px;
          font-weight: 600;
          color: #047857;
          margin-left: 6px;
        }
        .tts-cfg-tag-subtle {
          background: #e2e8f0;
          color: #475569;
          padding: 1px 6px;
          border-radius: 4px;
          font-size: 10px;
          font-weight: 600;
        }

        .tts-cfg-fm-box {
          background: #fef2f2;
          border: 1px solid #fecaca;
          border-radius: 6px;
          padding: 6px 10px;
          font-size: 11.5px;
          color: #991b1b;
        }
        .tts-cfg-fm-title { font-weight: 700; margin-bottom: 3px; }

        .tts-cfg-sub-header {
          font-size: 12px;
          font-weight: 600;
          color: #475569;
          margin-bottom: 8px;
        }
        .tts-cfg-intervals-grid {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(165px, 1fr));
          gap: 8px;
        }
        .tts-cfg-interval-card {
          background: #f8fafc;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          padding: 8px 10px;
        }
        .tts-cfg-interval-time {
          font-size: 13px;
          font-weight: 700;
          color: #0f172a;
          font-family: 'JetBrains Mono', monospace;
        }
        .tts-cfg-interval-meta {
          font-size: 11px;
          color: #475569;
          margin-top: 3px;
        }
        .tts-cfg-interval-adj {
          margin-top: 5px;
          display: inline-block;
          background: #eff6ff;
          color: #1d4ed8;
          border: 1px solid #bfdbfe;
          font-size: 10.5px;
          font-weight: 600;
          padding: 1px 6px;
          border-radius: 4px;
        }

        .tts-cfg-table-wrap {
          overflow-x: auto;
          border: 1px solid #e2e8f0;
          border-radius: 6px;
        }
        .tts-cfg-table {
          width: 100%;
          border-collapse: collapse;
          font-size: 12px;
          text-align: left;
        }
        .tts-cfg-table th {
          background: #f1f5f9;
          color: #334155;
          font-weight: 700;
          padding: 8px 12px;
          border-bottom: 1px solid #cbd5e1;
          white-space: nowrap;
        }
        .tts-cfg-table td {
          padding: 8px 12px;
          border-bottom: 1px solid #f1f5f9;
          color: #1e293b;
        }
        .tts-cfg-table tr:last-child td { border-bottom: none; }
        .tts-cfg-table tr:hover td { background: #f8fafc; }

        .tts-cfg-mono { font-family: 'JetBrains Mono', monospace, sans-serif; }
        .tts-cfg-muted { color: #64748b; }
        .tts-cfg-price-client { color: #047857; font-weight: 700; font-size: 13px; }
        .tts-cfg-price-internal { color: #0369a1; font-weight: 600; }

        .tts-cfg-empty-box {
          padding: 14px;
          text-align: center;
          color: #64748b;
          background: #f8fafc;
          border-radius: 6px;
          font-size: 12px;
        }
        .tts-cfg-loading {
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          padding: 40px 20px;
          gap: 10px;
          color: #475569;
          font-size: 13px;
        }
        .tts-cfg-spinner {
          width: 28px;
          height: 28px;
          border: 3px solid #e2e8f0;
          border-top-color: #1976d2;
          border-radius: 50%;
          animation: tts-cfg-spin 0.8s linear infinite;
        }
        .tts-cfg-error {
          padding: 16px;
          background: #fef2f2;
          border: 1px solid #fecaca;
          color: #b91c1c;
          border-radius: 6px;
          font-size: 13px;
        }
        @keyframes tts-cfg-spin { to { transform: rotate(360deg); } }
      `;
      document.head.appendChild(style);
    }
  }

  window.configuratorTariffModal = new ConfiguratorTariffModal();
  console.log('[ConfiguratorTariffModal] Модуль детализации тарифов на карте /configurator активирован');
})();