(function() {
    'use strict';
    console.log('📏 resize-dialog.js loaded (del-orgs scroll fix)');

    function isPageOk() {
        if (window.location.pathname.includes('/tariffs')) return false;
        return window.location.pathname.includes('/configurator/');
    }
    const DIALOG_ID = 'select-volume-weight-dlg';
    const TITLE_MATCHES = ['создание набора мгх сетки', 'мгх', 'сетки', 'массогабаритные'];

    const SET_BLOCK_SELECTORS = [
        '.css-3w0yoi.e1avfrlx1',
        '.css-1wum4u4.e1avfrlx4'
    ];

    const MANAGED_ATTR = 'data-mgh-scroll-managed';
    const RESIZED_ATTR = 'data-auto-resized';
    const SIGNATURE_ATTR = 'data-layout-signature';

    let processTimer = null;
    let resizeObserver = null;
    let dialogMutationObserver = null;
    let activeDialog = null;

    function getResponsiveHeight() {
        const screenHeight = window.innerHeight || 900;
        let h = Math.round(screenHeight * 0.8);
        h = Math.max(400, Math.min(h, 900));
        return h;
    }

    function isVisible(el) {
        if (!el) return false;
        const style = window.getComputedStyle(el);
        return style.display !== 'none'
            && style.visibility !== 'hidden'
            && (el.offsetParent !== null || style.position === 'fixed' || el.open === true);
    }

    function textOf(el) {
        return (el?.innerText || el?.textContent || '').toLowerCase();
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

    function hasMatchingTitle(dialog) {
        if (isFilterDialog(dialog)) return false;

        const titleEl = dialog.querySelector('._title_1ghey_45, [class*="title"], h1, h2, h3, [role="heading"]');
        if (titleEl) {
            const titleText = textOf(titleEl);
            if (TITLE_MATCHES.some(t => titleText.includes(t))) {
                return true;
            }
        }

        const headerEl = dialog.querySelector('header, [class*="header"]');
        if (headerEl) {
            const headerText = textOf(headerEl);
            if (TITLE_MATCHES.some(t => headerText.includes(t))) {
                return true;
            }
        }

        const text = textOf(dialog).slice(0, 1500);
        return TITLE_MATCHES.some(t => text.includes(t));
    }

    function cleanupIfFilterDialog(dialog) {
        if (!dialog || !isFilterDialog(dialog)) return;

        if (activeDialog === dialog) {
            if (resizeObserver) {
                resizeObserver.disconnect();
                resizeObserver = null;
            }
            if (dialogMutationObserver) {
                dialogMutationObserver.disconnect();
                dialogMutationObserver = null;
            }
            activeDialog = null;
        }

        if (dialog.hasAttribute(RESIZED_ATTR) || dialog.hasAttribute(MANAGED_ATTR)) {
            clearManagedStyles(dialog);
            dialog.removeAttribute(RESIZED_ATTR);
            dialog.removeAttribute(SIGNATURE_ATTR);
            dialog.removeAttribute('data-row-count');
            dialog.style.removeProperty('height');
            dialog.style.removeProperty('min-height');
            dialog.style.removeProperty('max-height');
            dialog.style.removeProperty('width');
            dialog.style.removeProperty('min-width');
            dialog.style.removeProperty('max-width');
            dialog.style.removeProperty('top');
            dialog.style.removeProperty('overflow');
        }
    }

    function cleanAllFilterDialogs() {
        const dialogs = document.querySelectorAll(
            'dialog[open], dialog, [role="dialog"], [aria-modal="true"], [class*="modal"], [class*="dialog"]'
        );
        for (const dlg of dialogs) {
            cleanupIfFilterDialog(dlg);
        }
    }

    function findDialog() {
        const byId = document.getElementById(DIALOG_ID);
        if (byId && isVisible(byId) && !isFilterDialog(byId)) return byId;

        const candidates = Array.from(document.querySelectorAll(
            'dialog[open], dialog, [role="dialog"], [aria-modal="true"], [class*="modal"], [class*="dialog"]'
        )).filter(el => isVisible(el) && !isFilterDialog(el));

        return candidates.find(hasMatchingTitle) || null;
    }

    function findMainContainer(dialog) {
        return dialog.querySelector('._body_1ghey_73 > div')
            || dialog.querySelector('._body_1ghey_73')
            || dialog.querySelector('[class*="body"] > div')
            || dialog.querySelector('[class*="body"]')
            || dialog;
    }

    function getSetBlocks(dialog) {
        const selectors = SET_BLOCK_SELECTORS.join(', ');
        const blocks = Array.from(dialog.querySelectorAll(selectors)).filter(isVisible);

        if (blocks.length) return blocks;

        const fallbackBlocks = Array.from(dialog.querySelectorAll('div')).filter(el => {
            if (!isVisible(el)) return false;
            const txt = textOf(el);
            return el.querySelector('input') && (
                txt.includes('мгх')
                || txt.includes('вес')
                || txt.includes('объем')
                || txt.includes('длина')
                || txt.includes('ширина')
                || txt.includes('высота')
            );
        });

        return fallbackBlocks;
    }

    function getRowCount(dialog) {
        return dialog.querySelectorAll('tr').length
            || dialog.querySelectorAll('input').length
            || 0;
    }

    function getLayoutSignature(dialog) {
        const setBlocks = getSetBlocks(dialog).length;
        const rows = dialog.querySelectorAll('tr').length;
        const inputs = dialog.querySelectorAll('input').length;
        const tables = dialog.querySelectorAll('table').length;
        return [setBlocks, rows, inputs, tables].join('|');
    }

    function getAncestors(el, stopAt) {
        const arr = [];
        let cur = el;
        while (cur && cur !== stopAt && cur !== document.body) {
            arr.push(cur);
            cur = cur.parentElement;
        }
        if (stopAt) arr.push(stopAt);
        return arr;
    }

    function getCommonAncestor(elements, boundary) {
        if (!elements || !elements.length) return null;
        if (elements.length === 1) return elements[0].parentElement || boundary || elements[0];

        const firstPath = getAncestors(elements[0], boundary);
        for (const candidate of firstPath) {
            const ok = elements.every(el => candidate === el || candidate.contains(el));
            if (ok) return candidate;
        }
        return boundary || null;
    }

    function findUnifiedScrollContainer(dialog, mainContainer) {
        const setBlocks = getSetBlocks(dialog);

        if (setBlocks.length >= 2) {
            const common = getCommonAncestor(setBlocks, mainContainer);
            if (common && common !== dialog) return common;
        }

        if (setBlocks.length === 1) {
            const block = setBlocks[0];
            const parent = block.parentElement;
            if (parent && parent !== dialog) return parent;
            return block;
        }

        const tables = Array.from(dialog.querySelectorAll('table')).filter(isVisible);
        if (tables.length >= 2) {
            const common = getCommonAncestor(tables, mainContainer);
            if (common && common !== dialog) return common;
        }

        if (tables.length === 1) {
            return tables[0].closest('div') || mainContainer;
        }

        return mainContainer || dialog;
    }

    function clearManagedStyles(dialog) {
        if (!dialog) return;
        const managed = Array.from(dialog.querySelectorAll('[' + MANAGED_ATTR + '="1"]'));
        if (dialog.hasAttribute(MANAGED_ATTR)) {
            managed.push(dialog);
        }
        managed.forEach(el => {
            el.style.removeProperty('overflow');
            el.style.removeProperty('overflow-y');
            el.style.removeProperty('overflow-x');
            el.style.removeProperty('max-height');
            el.style.removeProperty('height');
            el.style.removeProperty('min-height');
            el.style.removeProperty('overscroll-behavior');
            el.style.removeProperty('box-sizing');
            el.style.removeProperty('min-width');
            el.style.removeProperty('max-width');
            el.style.removeProperty('width');
            el.style.removeProperty('top');
            el.style.removeProperty('flex');
            el.removeAttribute(MANAGED_ATTR);
        });
    }

    function canKeepHorizontalScroll(el) {
        if (!el || el.tagName === 'TEXTAREA') return false;
        if (el.querySelector('table')) return true;

        const style = window.getComputedStyle(el);
        const overflowX = style.overflowX;
        if (overflowX === 'scroll') return true;

        return el.scrollWidth > el.clientWidth + 2;
    }

    function normalizeNestedVerticalScroll(scrollRoot) {
        const descendants = Array.from(scrollRoot.querySelectorAll('*'));

        descendants.forEach(el => {
            if (el === scrollRoot) return;
            if (!(el instanceof HTMLElement)) return;

            const tag = el.tagName.toLowerCase();
            if (tag === 'textarea' || tag === 'select' || tag === 'option') return;

            const style = window.getComputedStyle(el);
            const hasVerticalScroll =
                style.overflowY === 'auto'
                || style.overflowY === 'scroll'
                || (el.scrollHeight > el.clientHeight + 4 && el.clientHeight > 0);

            if (!hasVerticalScroll) return;

            el.setAttribute(MANAGED_ATTR, '1');
            el.style.overflowY = 'visible';

            if (!canKeepHorizontalScroll(el)) {
                el.style.overflowX = 'visible';
            }

            if (style.maxHeight !== 'none') {
                el.style.maxHeight = 'none';
            }

            const inlineHeight = el.style.height;
            if (inlineHeight) {
                el.style.height = 'auto';
            }

            const inlineMinHeight = el.style.minHeight;
            if (inlineMinHeight) {
                el.style.minHeight = '0';
            }
        });
    }

    function applyResize(dialog) {
        if (!isPageOk()) return false;
        if (!dialog || !isVisible(dialog) || isFilterDialog(dialog)) return false;

        clearManagedStyles(dialog);

        const mainContainer = findMainContainer(dialog);
        const scrollContainer = findUnifiedScrollContainer(dialog, mainContainer);
        const responsiveHeight = getResponsiveHeight();

        const computedDialogStyle = window.getComputedStyle(dialog);
        const currentWidth =
            dialog.style.width
            || dialog.style.minWidth
            || computedDialogStyle.width
            || '1056px';

        dialog.style.height = responsiveHeight + 'px';
        dialog.style.minHeight = responsiveHeight + 'px';
        dialog.style.maxHeight = responsiveHeight + 'px';
        dialog.style.width = currentWidth;
        dialog.style.minWidth = currentWidth;
        dialog.style.maxWidth = currentWidth;
        dialog.style.setProperty('overflow', 'hidden', 'important');
        dialog.setAttribute(MANAGED_ATTR, '1');

        if (dialog.tagName.toLowerCase() !== 'dialog') {
            dialog.style.top = Math.max(0, (window.innerHeight - responsiveHeight) / 2) + 'px';
        }

        if (mainContainer && mainContainer !== dialog) {
            mainContainer.setAttribute(MANAGED_ATTR, '1');
            mainContainer.style.boxSizing = 'border-box';
            mainContainer.style.height = (responsiveHeight - 110) + 'px';
            mainContainer.style.maxHeight = (responsiveHeight - 110) + 'px';
            mainContainer.style.minHeight = '0';
            mainContainer.style.overflowY = 'hidden';
            mainContainer.style.overflowX = 'hidden';
        }

        if (scrollContainer) {
            scrollContainer.setAttribute(MANAGED_ATTR, '1');
            scrollContainer.style.boxSizing = 'border-box';
            scrollContainer.style.minHeight = '0';
            scrollContainer.style.maxHeight = '100%';
            scrollContainer.style.height = '100%';
            scrollContainer.style.overflowY = 'auto';
            scrollContainer.style.overflowX = 'hidden';
            scrollContainer.style.overscrollBehavior = 'contain';
        }

        normalizeNestedVerticalScroll(scrollContainer || mainContainer || dialog);

        const signature = getLayoutSignature(dialog);
        dialog.setAttribute(RESIZED_ATTR, 'true');
        dialog.setAttribute(SIGNATURE_ATTR, signature);
        dialog.setAttribute('data-row-count', String(getRowCount(dialog)));

        console.log('✅ МГХ диалог увеличен и scroll исправлен', {
            sets: getSetBlocks(dialog).length,
            rows: getRowCount(dialog),
            responsiveHeight,
            scrollContainer
        });

        return true;
    }

    function attachDialogObservers(dialog) {
        if (!dialog || isFilterDialog(dialog)) {
            if (activeDialog) {
                if (resizeObserver) resizeObserver.disconnect();
                if (dialogMutationObserver) dialogMutationObserver.disconnect();
                activeDialog = null;
            }
            return;
        }

        if (activeDialog === dialog) return;

        activeDialog = dialog;

        if (resizeObserver) {
            resizeObserver.disconnect();
            resizeObserver = null;
        }

        if (dialogMutationObserver) {
            dialogMutationObserver.disconnect();
            dialogMutationObserver = null;
        }

        resizeObserver = new ResizeObserver(() => scheduleProcess(80));
        resizeObserver.observe(dialog);

        dialogMutationObserver = new MutationObserver(() => {
            if (isFilterDialog(dialog)) {
                cleanupIfFilterDialog(dialog);
                return;
            }

            const currentSignature = getLayoutSignature(dialog);
            const prevSignature = dialog.getAttribute(SIGNATURE_ATTR);

            if (currentSignature !== prevSignature) {
                dialog.removeAttribute(RESIZED_ATTR);
                dialog.setAttribute(SIGNATURE_ATTR, currentSignature);
            }

            scheduleProcess(80);
        });

        dialogMutationObserver.observe(dialog, {
            childList: true,
            subtree: true,
            attributes: true,
            characterData: false
        });
    }

    function process(force) {
        if (!isPageOk()) return;

        cleanAllFilterDialogs();

        const dialog = findDialog();
        if (!dialog || isFilterDialog(dialog)) return;

        attachDialogObservers(dialog);

        const currentSignature = getLayoutSignature(dialog);
        const prevSignature = dialog.getAttribute(SIGNATURE_ATTR);
        const alreadyResized = dialog.hasAttribute(RESIZED_ATTR);

        if (!force && alreadyResized && currentSignature === prevSignature) {
            return;
        }

        setTimeout(() => {
            const freshDialog = findDialog();
            if (!freshDialog || !isVisible(freshDialog) || isFilterDialog(freshDialog)) return;
            applyResize(freshDialog);
        }, 60);
    }

    function scheduleProcess(delay = 120, force = false) {
        if (window.__disableResizeObservers) return;
        window.clearTimeout(processTimer);
        processTimer = window.setTimeout(() => process(force), delay);
    }

    const bodyObserver = new MutationObserver(() => scheduleProcess(120));
    if (document.body) {
        bodyObserver.observe(document.body, {
            childList: true,
            subtree: true
        });
    }

    window.addEventListener('resize', () => scheduleProcess(80, true), { passive: true });
    window.addEventListener('load', () => scheduleProcess(100, true), { passive: true });
    window.addEventListener('spa-route-changed', () => scheduleProcess(150, true));

    setTimeout(() => scheduleProcess(0, true), 300);
    setTimeout(() => scheduleProcess(0, true), 800);
    setTimeout(() => scheduleProcess(0, true), 1500);
})();
