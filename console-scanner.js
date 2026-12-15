// ============================================================================
// Tariff Tools Suite - Console API & Architecture Scanner
// Скопируйте весь этот код и вставьте в DevTools Console на странице тарифов
// ============================================================================
(async function runTariffScanner() {
  'use strict';

  console.clear();
  console.log('%c🔍 ЗАПУСК ДИАГНОСТИЧЕСКОГО СКАНЕРА TARIFF TOOLS SUITE...', 'color: #3b82f6; font-size: 16px; font-weight: bold;');
  console.log('%cСбор информации об API, токенах, структуре данных и поведении /openTariff', 'color: #94a3b8; font-size: 12px;');

  const report = {
    timestamp: new Date().toISOString(),
    url: window.location.href,
    authFound: false,
    orgId: null,
    windowGlobals: {},
    reactFiberFound: false,
    activeTariffsCount: 0,
    sampleCourierMeta: null,
    samplePvzMeta: null,
    probeResults: []
  };

  // 1. ПОИСК JWT-ТОКЕНА
  function getAuthHeader() {
    if (typeof document.ttt === 'string' && /^eyJ/i.test(document.ttt.trim().replace(/^bearer\s+/i, ''))) {
      return 'Bearer ' + document.ttt.trim().replace(/^["']|["']$/g, '').replace(/^bearer\s+/i, '');
    }
    const raw = localStorage.getItem('.auth');
    if (raw) {
      try {
        const p = JSON.parse(raw);
        const tok = typeof p === 'string' ? p : (p?.token || p?.Token || p?.accessToken || p?.access_token);
        if (tok) return 'Bearer ' + String(tok).replace(/^bearer\s+/i, '');
      } catch (_) {
        return 'Bearer ' + raw.replace(/^bearer\s+/i, '');
      }
    }
    for (const s of [localStorage, sessionStorage]) {
      for (let i = 0; i < s.length; i++) {
        const k = s.key(i);
        const val = s.getItem(k);
        if (typeof val === 'string' && val.includes('eyJ')) {
          const m = val.match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
          if (m) return 'Bearer ' + m[0];
        }
      }
    }
    const cm = (document.cookie || '').match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
    if (cm) return 'Bearer ' + cm[0];
    return '';
  }

  const authHeader = getAuthHeader();
  report.authFound = !!authHeader;
  console.log(authHeader ? '%c✅ Токен авторизации найден' : '%c❌ Токен авторизации НЕ найден', authHeader ? 'color: #10b981; font-weight: bold;' : 'color: #ef4444; font-weight: bold;');

  // 2. ИЗВЛЕЧЕНИЕ ID ОРГАНИЗАЦИИ
  const orgMatch = window.location.pathname.match(/\/tariffs\/([0-9a-f-]{36})/i);
  const orgId = orgMatch ? orgMatch[1] : null;
  report.orgId = orgId;
  console.log(`%c🏢 ID организации: %c${orgId || 'Не найден в URL'}`, 'color: #94a3b8;', 'color: #f59e0b; font-weight: bold;');

  if (!orgId) {
    console.error('❌ Не удалось определить ID организации из URL. Откройте страницу /configurator/tariffs/<org-id>');
    return;
  }

  // 3. ИССЛЕДОВАНИЕ ГЛОБАЛЬНЫХ ПЕРЕМЕННЫХ И REACT FIBER
  console.groupCollapsed('%c📦 1. Исследование глобального контекста и React Fiber', 'color: #38bdf8;');
  if (window.__TAR20) {
    report.windowGlobals.__TAR20 = {
      keys: Object.keys(window.__TAR20),
      hasState: !!window.__TAR20.state,
      hasDraft: typeof window.__TAR20.getDraft === 'function'
    };
    console.log('Найден window.__TAR20:', window.__TAR20);
  } else {
    console.log('window.__TAR20 не найден на верхнем уровне');
  }

  // Поиск React Fiber корня
  const rootEl = document.getElementById('root');
  if (rootEl) {
    const fiberKey = Object.keys(rootEl).find(k => k.startsWith('__reactContainer$') || k.startsWith('__reactFiber$'));
    if (fiberKey) {
      report.reactFiberFound = true;
      console.log('Найден React 18 Fiber Root:', fiberKey);
    }
  }
  console.groupEnd();

  // 4. ЗАПРОС СПИСКА ТАРИФОВ ОРГАНИЗАЦИИ (/api/tariff/getOrganization)
  console.log('%c📡 2. Запрос списка тарифов (/api/tariff/getOrganization)...', 'color: #3b82f6; font-weight: bold;');
  let orgData = null;
  let activeTariffs = [];

  try {
    const res = await fetch('/api/tariff/getOrganization', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'Authorization': authHeader
      },
      body: JSON.stringify({ organizationId: orgId })
    });

    const json = await res.json();
    if (json && json.code === 0 && json.data) {
      orgData = json.data;
      activeTariffs = json.data.active || [];
      report.activeTariffsCount = activeTariffs.length;
      console.log(`%c✅ Получено активных тарифов: ${activeTariffs.length}`, 'color: #10b981; font-weight: bold;');
    } else {
      console.error('❌ Ошибка ответа getOrganization:', json);
      return;
    }
  } catch (err) {
    console.error('❌ Сетевая ошибка getOrganization:', err);
    return;
  }

  // АНАЛИЗ ПОЛЕЙ ТАРИФОВ В active
  console.group('%c📊 3. Анализ структуры тарифов в data.active', 'color: #a855f7;');
  const courierTariff = activeTariffs.find(t => !/пвз|pvz/i.test(t.name || ''));
  const pvzTariff = activeTariffs.find(t => /пвз|pvz/i.test(t.name || ''));

  if (courierTariff) {
    report.sampleCourierMeta = {
      id: courierTariff.id,
      name: courierTariff.name,
      keys: Object.keys(courierTariff),
      tariffTypeField: courierTariff.tariffType,
      typeField: courierTariff.type,
      raw: courierTariff
    };
    console.log('%cОбразец КУРЬЕРСКОГО тарифа из списка:', 'color: #f59e0b; font-weight: bold;', courierTariff);
    console.log(`Ключи курьерского: [${Object.keys(courierTariff).join(', ')}]`);
    console.log(`tariffType: ${courierTariff.tariffType}, type: ${courierTariff.type}`);
  }

  if (pvzTariff) {
    report.samplePvzMeta = {
      id: pvzTariff.id,
      name: pvzTariff.name,
      keys: Object.keys(pvzTariff),
      tariffTypeField: pvzTariff.tariffType,
      typeField: pvzTariff.type,
      raw: pvzTariff
    };
    console.log('%cОбразец ПВЗ тарифа из списка:', 'color: #3b82f6; font-weight: bold;', pvzTariff);
    console.log(`Ключи ПВЗ: [${Object.keys(pvzTariff).join(', ')}]`);
    console.log(`tariffType: ${pvzTariff.tariffType}, type: ${pvzTariff.type}`);
  } else {
    console.warn('⚠️ В организации не найдено тарифов с "ПВЗ" в названии');
  }
  console.groupEnd();

  // 5. ТЕСТИРОВАНИЕ МАТРИЦЫ ЗАПРОСОВ К /api/tariff/openTariff
  console.log('%c🧪 4. Тестирование различных комбинаций вызова /api/tariff/openTariff...', 'color: #3b82f6; font-weight: bold;');

  async function probeUrl(label, targetTariff, url, method = 'GET', body = null) {
    const started = performance.now();
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 4500);

    const probeItem = {
      label,
      targetName: targetTariff.name,
      targetId: targetTariff.id,
      method,
      url,
      status: '',
      code: null,
      timeMs: 0,
      hasMgx: false,
      mgxCount: 0,
      intervalsCount: 0,
      errorMessage: ''
    };

    try {
      const opts = {
        method,
        credentials: 'include',
        headers: {
          'Accept': 'application/json',
          'Authorization': authHeader
        },
        signal: controller.signal
      };
      if (body) {
        opts.headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(body);
      }

      const res = await fetch(url, opts);
      clearTimeout(timeoutId);
      probeItem.timeMs = Math.round(performance.now() - started);
      probeItem.status = `HTTP ${res.status}`;

      if (res.ok) {
        const json = await res.json();
        probeItem.code = json.code;
        if (json.code === 0 && json.data) {
          const d = json.data;
          const groups = d.vwcGroups || [];
          const activeGroup = groups.find(g => g.groupId === d.selectedVwcGroupId) || groups[0] || {};
          const fixed = activeGroup.fixedConditions || activeGroup.conditions || [];
          probeItem.hasMgx = fixed.length > 0;
          probeItem.mgxCount = fixed.length;
          probeItem.intervalsCount = (d.timeIntervals || []).length;
          probeItem.status = `✅ УСПЕХ (${probeItem.timeMs}мс)`;
          probeItem.sampleData = {
            tariffType: d.tariffType,
            selectedVwcGroupId: d.selectedVwcGroupId,
            vwcGroupsCount: groups.length,
            fixedConditionsCount: fixed.length,
            intervalsCount: (d.timeIntervals || []).length,
            deliveryTime: d.deliveryTime,
            tariffCutOff: d.tariffCutOff,
            priceLimit: d.priceLimit
          };
        } else {
          probeItem.status = `❌ Ошибка API: code ${json.code}`;
          probeItem.errorMessage = json.message || '';
        }
      } else {
        probeItem.status = `❌ HTTP ${res.status}`;
      }
    } catch (err) {
      clearTimeout(timeoutId);
      probeItem.timeMs = Math.round(performance.now() - started);
      if (err.name === 'AbortError') {
        probeItem.status = `⏱️ ТАЙМАУТ (> 4500мс)`;
        probeItem.errorMessage = 'Запрос завис и был прерван';
      } else {
        probeItem.status = `❌ Сбой: ${err.message}`;
        probeItem.errorMessage = err.message;
      }
    }

    report.probeResults.push(probeItem);
    return probeItem;
  }

  const testTariff = pvzTariff || courierTariff;
  if (!testTariff) {
    console.error('Нет тарифов для тестирования');
    return;
  }

  const isTargetPvz = /пвз|pvz/i.test(testTariff.name || '');
  console.log(`Тестируем на тарифе: "${testTariff.name}" (ID: ${testTariff.id}, тип по имени: ${isTargetPvz ? 'ПВЗ' : 'Курьер'})`);

  const tId = encodeURIComponent(testTariff.id);
  const oId = encodeURIComponent(orgId);

  const tests = [
    { label: '1. command=0 БЕЗ tariffType', url: `/api/tariff/openTariff?command=0&organizationId=${oId}&tariffId=${tId}` },
    { label: '2. command=0 + tariffType=2', url: `/api/tariff/openTariff?command=0&organizationId=${oId}&tariffId=${tId}&tariffType=2` },
    { label: '3. command=0 + tariffType=1', url: `/api/tariff/openTariff?command=0&organizationId=${oId}&tariffId=${tId}&tariffType=1` },
    { label: '4. БЕЗ command + tariffType=2', url: `/api/tariff/openTariff?organizationId=${oId}&tariffId=${tId}&tariffType=2` },
    { label: '5. БЕЗ command БЕЗ tariffType', url: `/api/tariff/openTariff?organizationId=${oId}&tariffId=${tId}` },
    { label: '6. command=2 + tariffType=2', url: `/api/tariff/openTariff?command=2&organizationId=${oId}&tariffId=${tId}&tariffType=2` },
    { label: '7. command=2 БЕЗ tariffType', url: `/api/tariff/openTariff?command=2&organizationId=${oId}&tariffId=${tId}` },
    { label: '8. POST openTariff (JSON)', url: `/api/tariff/openTariff`, method: 'POST', body: { organizationId: orgId, tariffId: testTariff.id, tariffType: 2, command: 0 } }
  ];

  for (const t of tests) {
    console.log(`Проверка: ${t.label}...`);
    await probeUrl(t.label, testTariff, t.url, t.method || 'GET', t.body || null);
    await new Promise(r => setTimeout(r, 100)); // небольшая пауза
  }

  // 6. ВЫВОД ИТОГОВОЙ ТАБЛИЦЫ РЕЗУЛЬТАТОВ
  console.log('%c====================== ИТОГИ ТЕСТИРОВАНИЯ API ======================', 'color: #10b981; font-weight: bold; font-size: 14px;');
  console.table(report.probeResults.map(p => ({
    'Вариант вызова': p.label,
    'Результат': p.status,
    'Время': `${p.timeMs} мс`,
    'МГХ строк': p.mgxCount,
    'Интервалов': p.intervalsCount,
    'Ошибка / Примечание': p.errorMessage || (p.sampleData ? `type=${p.sampleData.tariffType}, vwc=${p.sampleData.vwcGroupsCount}` : '—')
  })));

  // 7. СОХРАНЕНИЕ В БУФЕР И ГЛОБАЛЬНУЮ ПЕРЕМЕННУЮ
  window.__tariffScanReport = report;
  console.log('%c📋 Полный отчёт доступен в window.__tariffScanReport', 'color: #38bdf8; font-weight: bold;');

  try {
    const jsonStr = JSON.stringify(report, null, 2);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(jsonStr);
      console.log('%c🎉 Полный JSON-отчёт автоматически скопирован в буфер обмена! Вы можете просто нажать Ctrl+V в чат.', 'color: #10b981; font-size: 13px; font-weight: bold;');
    }
  } catch (_) {
    console.log('Для копирования отчёта выполните в консоли: copy(window.__tariffScanReport)');
  }

  // 8. АКТИВАЦИЯ СНИФФЕРА НА СЛУЧАЙ РУЧНОГО КЛИКА
  if (!window.__tariffSnifferActive) {
    window.__tariffSnifferActive = true;
    const origFetch = window.fetch;
    window.fetch = async function(...args) {
      const url = typeof args[0] === 'string' ? args[0] : (args[0]?.url || '');
      if (url.includes('/api/tariff/')) {
        console.group('%c🎯 [SNIFFER] Перехвачен живой запрос сайта:', 'color: #f59e0b; font-weight: bold;');
        console.log('URL:', url);
        console.log('Параметры / Body:', args[1]);
        const res = await origFetch.apply(this, args);
        try {
          const clone = res.clone();
          clone.json().then(data => {
            console.log('Ответ сервера (JSON):', data);
            console.groupEnd();
          }).catch(() => console.groupEnd());
        } catch (_) {
          console.groupEnd();
        }
        return res;
      }
      return origFetch.apply(this, args);
    };
    console.log('%c🎯 Сниффер API активирован: если вы сейчас вручную кликните на любой ПВЗ тариф в интерфейсе сайта, в консоль выведется точный живой запрос и ответ сервера!', 'color: #f59e0b; font-size: 12px;');
  }

  console.log('%c====================================================================', 'color: #10b981;');
})();
