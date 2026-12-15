// plugin-core.js
// Общий utility-слой проекта
(function() {
  'use strict';

  function getCurrentRoute() {
    const path = window.location.pathname;
    if (path.includes('/configurator/tariffs')) return 'tariffs';
    if (path.includes('/configurator/del-orgs')) return 'del-orgs';
    return 'unknown';
  }

  function getLocalStorageItem(key) {
    try {
      return JSON.parse(localStorage.getItem(key));
    } catch {
      return null;
    }
  }

  function setLocalStorageItem(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {
      console.warn('[plugin-core] Ошибка сохранения localStorage:', key, e);
    }
  }

  function closeAllSidebars() {
    const sidebarIds = [
      'tariff-tools-sidebar',
      'tariff-export-sidebar',
      'tariff-create-config-sidebar',
      'tariff-create-progress-sidebar',
      'tariff-update-sidebar',
      'tariff-rename-config-sidebar',
      'tariff-rename-progress-sidebar',
      'pvz-creator-sidebar'
    ];

    sidebarIds.forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.remove();
      }
    });

    if (window.pvzTariffCreator && typeof window.pvzTariffCreator.hideSidebar === 'function') {
      window.pvzTariffCreator.sidebar = null;
    }
    if (window.tariffCreatorPro && typeof window.tariffCreatorPro.hideSidebar === 'function') {
      window.tariffCreatorPro.sidebar = null;
    }
    if (window.tariffUpdaterPro && typeof window.tariffUpdaterPro.hideSidebar === 'function') {
      window.tariffUpdaterPro.sidebar = null;
    }
    if (window.tariffRenamerPro && typeof window.tariffRenamerPro.hideSidebar === 'function') {
      window.tariffRenamerPro.sidebar = null;
    }
    if (window.tariffExportPro && typeof window.tariffExportPro.hideSidebar === 'function') {
      window.tariffExportPro.sidebar = null;
    }
  }

  function createSidebar(title, id = 'tariff-tools-sidebar') {
    console.log('[plugin-core] createSidebar вызван:', title, id);
  }

  function calculateResponsiveHeight() {
    return Math.round(window.innerHeight * 0.85);
  }

  function diagnoseModules() {
    console.log('[plugin-core] Диагностика модулей...');
  }

  /**
   * Определяет, является ли текущий тариф тарифом ПВЗ
   */
  function isPVZTariff() {
    const badges = document.querySelectorAll('span[class*="_badge_"], [class*="badge"]');
    for (const badge of badges) {
      if (badge.textContent && badge.textContent.includes('ПВЗ')) {
        return true;
      }
    }

    const title = document.querySelector('h2');
    if (title && title.textContent.includes('ПВЗ')) {
      return true;
    }

    return false;
  }

  /**
   * Универсальная функция ожидания появления элемента в DOM
   */
  function waitForElement(selector, timeout = 15000) {
    return new Promise((resolve, reject) => {
      const element = document.querySelector(selector);
      if (element) {
        resolve(element);
        return;
      }

      const observer = new MutationObserver(() => {
        const el = document.querySelector(selector);
        if (el) {
          observer.disconnect();
          resolve(el);
        }
      });

      observer.observe(document.body, {
        childList: true,
        subtree: true
      });

      setTimeout(() => {
        observer.disconnect();
        reject(new Error(`Элемент ${selector} не появился за ${timeout}мс`));
      }, timeout);
    });
  }

  /**
   * Ожидает появления диалога выбора типа тарифа и автоматически нажимает "Доставка в ПВЗ"
   */
  async function handlePVZTypeDialog() {
    try {
      console.log('[PVZ] Ожидаем появления диалога выбора типа тарифа...');
      const dialog = await waitForElement('dialog[open], [role="dialog"]', 8000);

      if (!dialog) {
        console.warn('[PVZ] Диалог не найден');
        return false;
      }

      const buttons = dialog.querySelectorAll('button');
      let pvzButton = null;

      for (const btn of buttons) {
        const text = btn.textContent.trim();
        if (text.includes('Доставка в ПВЗ') || text.includes('ПВЗ')) {
          pvzButton = btn;
          break;
        }
      }

      if (pvzButton) {
        console.log('[PVZ] Нажимаем кнопку "Доставка в ПВЗ"');
        pvzButton.click();
        return true;
      } else {
        console.warn('[PVZ] Кнопка "Доставка в ПВЗ" не найдена в диалоге');
        return false;
      }
    } catch (error) {
      console.error('[PVZ] Ошибка при обработке диалога:', error);
      return false;
    }
  }

  // ==================== CLEAN DOM MODE ====================
  /**
   * Включает режим "чистого DOM":
   * Снимает все модификации расширения, чтобы инспектор или экспорт
   * могли захватывать оригинальный исходный код страниц и модальных окон.
   */
  function enterCleanDOMMode() {
    console.log('[plugin-core] 🧹 Включение режима чистого DOM...');
    window.__tariffCleanDOMMode = true;
    window.__disableResizeObservers = true;
    window.__tariffExportPauseCustomizer = true;

    // 1. Восстанавливаем оригинальный DOM кастомайзера тарифов
    if (window.tariffCustomizerInstance && typeof window.tariffCustomizerInstance.restoreOriginalDOM === 'function') {
      try {
        window.tariffCustomizerInstance.restoreOriginalDOM();
      } catch (err) {
        console.warn('[plugin-core] Ошибка при restoreOriginalDOM:', err);
      }
    }

    // 2. Убираем навигационные кнопки Pro
    if (window.tariffExportPro && typeof window.tariffExportPro.removeNavigationButtons === 'function') {
      try {
        window.tariffExportPro.removeNavigationButtons();
      } catch (err) {
        console.warn('[plugin-core] Ошибка при removeNavigationButtons:', err);
      }
    }

    // 3. Закрываем все открытые сайдбары и модалы расширения
    closeAllSidebars();
    if (window.tariffManager && typeof window.tariffManager.close === 'function') {
      window.tariffManager.close();
    }
    const tmModal = document.getElementById('tariff-manager-modal');
    if (tmModal) {
      tmModal.remove();
    }
    if (window.forceMajeureManager && typeof window.forceMajeureManager.close === 'function') {
      window.forceMajeureManager.close();
    }
    const fmModal = document.getElementById('fm-manager-modal');
    if (fmModal) {
      fmModal.remove();
    }
    const fmBtn = document.getElementById('fm-open-btn');
    if (fmBtn) {
      fmBtn.remove();
    }

    // 4. Удаляем панели автозаполнения и тулбары, если открыты
    const afPanel = document.getElementById('af-tariff-panel');
    if (afPanel) {
      afPanel.remove();
    }
    const afLiftingPanel = document.getElementById('af-lifting-panel');
    if (afLiftingPanel) {
      afLiftingPanel.remove();
    }

    // 5. Возвращаем оригинальные названия бейджей
    const badges = document.querySelectorAll('[class*="_badge_"], [class*="badge"]');
    for (const badge of badges) {
      if (badge.textContent && badge.textContent.trim() === 'КД' && badge.title === 'Курьерская доставка') {
        badge.textContent = 'Курьерская доставка';
        badge.removeAttribute('title');
      }
    }

    console.log('[plugin-core] ✅ Режим чистого DOM активирован');
  }

  /**
   * Выключает режим чистого DOM и восстанавливает привычную работу расширения.
   */
  function exitCleanDOMMode() {
    console.log('[plugin-core] 🔄 Выключение режима чистого DOM...');
    window.__tariffCleanDOMMode = false;
    window.__disableResizeObservers = false;
    window.__tariffExportPauseCustomizer = false;

    // 1. Восстанавливаем кнопки Pro
    if (window.tariffExportPro && typeof window.tariffExportPro.checkAndAddButtons === 'function') {
      try {
        window.tariffExportPro.checkAndAddButtons();
      } catch (err) {
        console.warn('[plugin-core] Ошибка при checkAndAddButtons:', err);
      }
    }

    // 2. Восстанавливаем кастомизацию тарифов
    if (window.tariffCustomizerInstance && typeof window.tariffCustomizerInstance.startInitialization === 'function') {
      try {
        window.tariffCustomizerInstance.startInitialization();
      } catch (err) {
        console.warn('[plugin-core] Ошибка при startInitialization:', err);
      }
    }

    console.log('[plugin-core] ✅ Обычный режим расширения восстановлен');
  }

  function isFilterDialog(dialog) {
    if (!dialog || !(dialog instanceof Element)) return false;

    const id = (dialog.id || '').toLowerCase();
    if (id.includes('filter')) return true;

    const testId = (dialog.getAttribute('test-id') || dialog.getAttribute('data-testid') || '').toLowerCase();
    if (testId.includes('filter')) return true;

    const ariaLabel = (dialog.getAttribute('aria-label') || '').toLowerCase();
    if (ariaLabel.includes('фильтр')) return true;

    const className = (typeof dialog.className === 'string' ? dialog.className : '').toLowerCase();
    if (className.includes('filter')) return true;

    const titleEl = dialog.querySelector('._title_1ghey_45, [class*="title"], h1, h2, h3, [role="heading"]');
    if (titleEl) {
      const titleText = (titleEl.innerText || titleEl.textContent || '').trim().toLowerCase();
      if (titleText.includes('фильтр')) return true;
    }

    const buttons = Array.from(dialog.querySelectorAll('button, input[type="button"], input[type="submit"]'));
    const buttonTexts = buttons.map(b => (b.innerText || b.value || b.textContent || '').trim().toLowerCase());
    const hasFindButton = buttonTexts.some(t => t === 'найти' || t.startsWith('найти') || t.includes('найти'));
    const hasResetButton = buttonTexts.some(t => t === 'сбросить' || t.startsWith('сбросить') || t.includes('сбросить'));
    if (hasFindButton && hasResetButton) return true;
    if (hasFindButton || hasResetButton) {
      const text = (dialog.innerText || dialog.textContent || '').toLowerCase();
      if (text.includes('фильтр') || text.includes('тип мгх') || text.includes('конкретный интервал') || text.includes('без графика')) {
        return true;
      }
    }

    const fullText = (dialog.innerText || dialog.textContent || '').toLowerCase();
    if (fullText.includes('тип мгх-сетки') ||
        fullText.includes('найти конкретный интервал') ||
        fullText.includes('без графика') ||
        fullText.includes('сбросить фильтры')) {
      return true;
    }

    let sectionCount = 0;
    if (fullText.includes('зоны доставки')) sectionCount++;
    if (fullText.includes('мгх') || fullText.includes('сетки')) sectionCount++;
    if (fullText.includes('интервалы доставки')) sectionCount++;
    if (fullText.includes('филиалы обслуживания')) sectionCount++;
    if (fullText.includes('график работы')) sectionCount++;
    if (sectionCount >= 3) return true;

    return false;
  }

  /**
   * Консольный поиск папки перевозчика в дереве на странице /configurator/del-orgs
   */
  function findCarrierFolder(searchQuery) {
    let target = (searchQuery || '').trim();

    if (!target) {
      const headerCandidates = Array.from(document.querySelectorAll('h1, h2, h3, div, span')).filter(el => {
        const r = el.getBoundingClientRect();
        if (r.left < window.innerWidth * 0.3) return false;
        if (r.top > 250 || r.height === 0) return false;
        const t = (el.innerText || el.textContent || '').trim();
        return (t.includes('____') || t.startsWith('ИП ') || t.startsWith('ООО ') || /[A-Z]{2}\d{7}/.test(t)) && t.length < 150;
      });

      if (headerCandidates.length > 0) {
        target = headerCandidates[0].textContent.trim();
      } else {
        const activeItem = document.querySelector('[class*="active"], [class*="selected"], [aria-selected="true"]');
        if (activeItem) {
          target = activeItem.textContent.trim();
        }
      }
    }

    if (!target) {
      console.warn('⚠️ Перевозчик не указан и не найден на странице. Укажите название или код, например: findCarrierFolder("Лущиков")');
      return null;
    }

    console.log(`🔍 Поиск папки для перевозчика: "${target}"...`);
    const normTarget = target.toLowerCase();

    function searchViaFiber() {
      try {
        const root = document.getElementById('root') || document.body;
        const fiberKey = Object.keys(root).find(k => k.startsWith('__reactContainer$') || k.startsWith('__reactFiber$'));
        if (!fiberKey) return null;

        const visited = new Set();
        let found = null;

        function checkTreeData(nodes, currentPath = []) {
          if (!Array.isArray(nodes) || found) return;
          for (const node of nodes) {
            if (!node || typeof node !== 'object' || found) continue;
            const name = String(node.name || node.title || node.label || node.text || '').trim();
            const code = String(node.code || node.id || '').trim();
            const nextPath = name ? [...currentPath, name] : currentPath;

            const matchName = name && name.toLowerCase().includes(normTarget);
            const matchCode = code && code.toLowerCase().includes(normTarget);

            if (matchName || matchCode) {
              found = {
                carrier: name || code,
                folders: currentPath,
                node
              };
              return;
            }

            const children = node.children || node.items || node.nodes || node.organizations || node.subDivisions || node.divisions;
            if (Array.isArray(children)) {
              checkTreeData(children, nextPath);
            }
          }
        }

        function walkFiber(fiber, depth = 0) {
          if (!fiber || depth > 200 || found) return;
          const p = fiber.memoizedProps;
          const s = fiber.memoizedState;

          [p, s].forEach(obj => {
            if (!obj || typeof obj !== 'object' || visited.has(obj) || found) return;
            visited.add(obj);
            for (const k of Object.keys(obj)) {
              const val = obj[k];
              if (Array.isArray(val) && val.length > 0 && typeof val[0] === 'object') {
                const hasSub = val.some(it => it && (it.children || it.items || it.nodes || it.organizations || it.divisions));
                if (hasSub) {
                  checkTreeData(val, []);
                  if (found) return;
                }
              }
            }
          });

          if (fiber.child) walkFiber(fiber.child, depth + 1);
          if (fiber.sibling) walkFiber(fiber.sibling, depth + 1);
        }

        walkFiber(root[fiberKey]);
        return found;
      } catch (e) {
        return null;
      }
    }

    function searchViaDom() {
      const leftElements = Array.from(document.querySelectorAll('*')).filter(el => {
        const r = el.getBoundingClientRect();
        if (r.left > window.innerWidth * 0.45 || r.width === 0 || r.height === 0 || r.height > 60) return false;
        const t = (el.innerText || el.textContent || '').trim();
        return t.toLowerCase().includes(normTarget);
      });

      if (leftElements.length === 0) return null;

      leftElements.sort((a, b) => b.querySelectorAll('*').length - a.querySelectorAll('*').length);
      const carrierEl = leftElements[leftElements.length - 1];

      const carrierText = carrierEl.textContent.trim().replace(/\s+/g, ' ');
      const carrierRect = carrierEl.getBoundingClientRect();

      const container = carrierEl.closest('[class*="tree"], [class*="list"], [role="tree"]') || carrierEl.parentElement.parentElement;
      if (!container) return null;

      const allRows = Array.from(container.querySelectorAll('*')).filter(el => {
        if (el.children.length > 4) return false;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0 || r.height > 60) return false;
        const txt = (el.innerText || '').trim();
        return txt && !txt.includes('\n');
      });

      const carrierIdx = allRows.findIndex(r => r === carrierEl || r.contains(carrierEl) || carrierEl.contains(r));
      if (carrierIdx < 0) return null;

      let currentIndent = carrierRect.left;
      const folders = [];

      for (let i = carrierIdx - 1; i >= 0; i--) {
        const row = allRows[i];
        const r = row.getBoundingClientRect();
        const text = (row.innerText || row.textContent || '').trim().replace(/\s+/g, ' ');
        if (!text) continue;

        if (r.left < currentIndent - 6) {
          if (!folders.some(f => f.text === text)) {
            folders.unshift({ text, left: r.left });
            currentIndent = r.left;
          }
        }
      }

      return {
        carrier: carrierText,
        folders: folders.map(f => f.text)
      };
    }

    function searchViaDomParents() {
      const leftElements = Array.from(document.querySelectorAll('*')).filter(el => {
        const r = el.getBoundingClientRect();
        if (r.left > window.innerWidth * 0.45 || r.width === 0 || r.height === 0) return false;
        const t = (el.innerText || el.textContent || '').trim();
        return t.toLowerCase().includes(normTarget);
      });

      if (leftElements.length === 0) return null;
      const carrierEl = leftElements[leftElements.length - 1];
      const folders = [];
      let curr = carrierEl.parentElement;

      while (curr && curr !== document.body) {
        if (curr.parentElement) {
          const parent = curr.parentElement;
          const titleCandidate = Array.from(parent.children).find(ch => 
            ch !== curr && !ch.contains(carrierEl) && (ch.matches('div, span, [class*="title"], [class*="node"], [class*="header"]'))
          );
          if (titleCandidate) {
            const t = titleCandidate.textContent.trim().replace(/\s+/g, ' ');
            if (t && t.length < 80 && !folders.includes(t)) {
              folders.unshift(t);
            }
          }
        }
        curr = curr.parentElement;
      }

      return folders.length > 0 ? { carrier: carrierEl.textContent.trim(), folders } : null;
    }

    let res = searchViaDom() || searchViaFiber() || searchViaDomParents();

    if (!res || !res.folders || res.folders.length === 0) {
      const searchInput = document.querySelector('input[placeholder*="название"], input[placeholder*="органза"], input[placeholder*="поиск"]');
      if (searchInput) {
        console.log('💡 Папка сейчас свернута. Выполняю поиск через строку фильтра тарификатора...');
        searchInput.value = target;
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        searchInput.dispatchEvent(new Event('change', { bubbles: true }));
        setTimeout(() => {
          const retryRes = searchViaDom() || searchViaFiber();
          if (retryRes && retryRes.folders && retryRes.folders.length > 0) {
            printResult(retryRes);
          } else {
            console.warn('❌ Не удалось автоматически определить папку. Попробуйте раскрыть ветку дерева вручную.');
          }
        }, 500);
        return;
      }

      console.warn(`❌ Не удалось найти папку для перевозчика "${target}". Убедитесь, что ветка дерева раскрыта.`);
      return null;
    }

    printResult(res);
    return res;

    function printResult(data) {
      const folders = data.folders || [];
      const carrierName = data.carrier || target;
      const division = folders[0] || '—';
      const rrs = folders.length > 1 ? folders[1] : '—';
      const branch = folders.length > 2 ? folders[folders.length - 1] : (folders.length === 2 ? folders[1] : '—');
      const fullPathString = folders.join(' ➔ ');

      console.log('%c====================================================================', 'color:#3b82f6; font-weight:bold;');
      console.log(`%c🚚 ПЕРЕВОЗЧИК: %c${carrierName}`, 'color:#10b981; font-weight:bold;', 'color:#fff; font-weight:bold;');
      console.log('%c📁 ИЕРАРХИЯ ПАПОК:', 'color:#f59e0b; font-weight:bold;');
      
      folders.forEach((f, idx) => {
        let label = `Уровень ${idx + 1}`;
        if (idx === 0) label = 'Дивизион';
        else if (idx === 1 && folders.length >= 3) label = 'РРС';
        else if (idx === folders.length - 1) label = 'Филиал/Город';

        console.log(`   %c${idx + 1}. ${label}: %c${f}`, 'color:#94a3b8;', 'color:#38bdf8; font-weight:bold;');
      });

      console.log(`\n%c📍 ПОЛНЫЙ ПУТЬ:\n%c${fullPathString}`, 'color:#a855f7; font-weight:bold;', 'color:#facc15; font-size:13px; font-weight:bold;');
      console.log('%c====================================================================', 'color:#3b82f6; font-weight:bold;');

      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(fullPathString);
          console.log('📋 Полный путь скопирован в буфер обмена!');
        }
      } catch (_) {}

      data.division = division;
      data.rrs = rrs;
      data.branch = branch;
      data.pathString = fullPathString;
    }
  }

  // Делаем доступным глобально в консоли
  window.findCarrierFolder = findCarrierFolder;
  window.findCarrier = findCarrierFolder;

  // ==================== Экспорт функций ====================
  window.TariffToolsCore = {
    findCarrierFolder,
    isFilterDialog,
    isPVZTariff,
    waitForElement,
    handlePVZTypeDialog,
    getCurrentRoute,
    getLocalStorageItem,
    setLocalStorageItem,
    closeAllSidebars,
    createSidebar,
    calculateResponsiveHeight,
    diagnoseModules,
    enterCleanDOMMode,
    exitCleanDOMMode
  };

  console.log('[plugin-core] Загружен и инициализирован');

  // ==================== SPA ROUTER OBSERVER ====================
  (function initSPARouter() {
    let lastUrl = location.href;
    
    const observer = new MutationObserver(() => {
      const currentUrl = location.href;
      if (currentUrl !== lastUrl) {
        lastUrl = currentUrl;
        console.log('[plugin-core] SPA маршрут изменился:', currentUrl);
        window.dispatchEvent(new CustomEvent('spa-route-changed', { detail: currentUrl }));
      }
    });

    const startObserving = () => {
      if (document.body) {
        observer.observe(document.body, { childList: true, subtree: true });
      }
    };
    
    if (document.body) {
      startObserving();
    } else {
      window.addEventListener('DOMContentLoaded', startObserving, { once: true });
    }
  })();

  // ==================== UI TWEAKS OBSERVER ====================
  (function initUITweaks() {
    let debounceTimer = null;

    const applyTweaks = () => {
      if (window.__tariffCleanDOMMode) return;
      const badges = document.querySelectorAll('[class*="_badge_"], [class*="badge"]');
      for (const badge of badges) {
        if (badge.textContent && badge.textContent.trim() === 'Курьерская доставка') {
          badge.textContent = 'КД';
          badge.title = 'Курьерская доставка';
        }
      }
    };

    const observer = new MutationObserver(() => {
      if (debounceTimer) return;
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        applyTweaks();
      }, 150);
    });

    const startObserving = () => {
      if (document.body) {
        observer.observe(document.body, { childList: true, subtree: true });
        applyTweaks();
      }
    };
    
    if (document.body) {
      startObserving();
    } else {
      window.addEventListener('DOMContentLoaded', startObserving, { once: true });
    }
  })();
})();
