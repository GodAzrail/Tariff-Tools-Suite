// resize-branches-dialog.js - fixed for /configurator/del-orgs
(function() {
    'use strict';
    console.log('📏 resize-branches-dialog.js loaded (del-orgs fixed)');

    function isPageOk() {
        if (window.location.pathname.includes('/tariffs')) return false;
        return window.location.pathname.includes('/configurator/');
    }

    const DIALOG_ID = 'select-branches-dlg';
    const TITLE_MATCHES = ['филиал обслуживания', 'филиалы обслуживания', 'филиал', 'обслуживания'];

    function getResponsiveHeight() {
        const screenHeight = window.innerHeight || 900;
        let h = Math.round(screenHeight * 0.8);
        h = Math.max(400, Math.min(h, 900));
        return h;
    }

    function isVisible(el) {
        if (!el) return false;
        const style = window.getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden';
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

    function cleanFilterDialogs() {
        const dialogs = document.querySelectorAll(
            'dialog[open], [role="dialog"], [aria-modal="true"], [class*="modal"], [class*="dialog"]'
        );
        dialogs.forEach(dlg => {
            if (isFilterDialog(dlg) && dlg.hasAttribute('data-branches-resized')) {
                dlg.removeAttribute('data-branches-resized');
                dlg.removeAttribute('data-branches-row-count');
                dlg.style.removeProperty('height');
                dlg.style.removeProperty('min-height');
                dlg.style.removeProperty('max-height');
                dlg.style.removeProperty('width');
                dlg.style.removeProperty('min-width');
                dlg.style.removeProperty('max-width');
                dlg.style.removeProperty('top');
                dlg.style.removeProperty('overflow');
                const mainContainer = findMainContainer(dlg);
                if (mainContainer && mainContainer !== dlg) {
                    mainContainer.style.removeProperty('max-height');
                    mainContainer.style.removeProperty('height');
                    mainContainer.style.removeProperty('overflow-y');
                    mainContainer.style.removeProperty('overflow-x');
                }
                const rowsContainer = findRowsContainer(dlg);
                if (rowsContainer && rowsContainer !== dlg) {
                    rowsContainer.style.removeProperty('max-height');
                    rowsContainer.style.removeProperty('overflow-y');
                    rowsContainer.style.removeProperty('overflow-x');
                }
            }
        });
    }

    function hasMatchingTitle(dialog) {
        if (isFilterDialog(dialog)) return false;

        const titleEl = dialog.querySelector('._title_1ghey_45, [class*="title"], h1, h2, h3, [role="heading"]');
        if (titleEl) {
            const titleText = textOf(titleEl);
            return TITLE_MATCHES.some(t => titleText.includes(t));
        }

        const headerEl = dialog.querySelector('header, [class*="header"]');
        if (headerEl) {
            const headerText = textOf(headerEl);
            return TITLE_MATCHES.some(t => headerText.includes(t));
        }

        const text = textOf(dialog).slice(0, 1200);
        return TITLE_MATCHES.some(t => text.includes(t));
    }

    function findDialog() {
        const byId = document.getElementById(DIALOG_ID);
        if (byId && isVisible(byId) && !isFilterDialog(byId)) return byId;

        const candidates = Array.from(document.querySelectorAll(
            'dialog[open], [role="dialog"], [aria-modal="true"], [class*="modal"], [class*="dialog"]'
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

    function findRowsContainer(dialog) {
        return dialog.querySelector('.css-1b687zk.e1jot28b0')
            || dialog.querySelector('table')?.closest('div')
            || Array.from(dialog.querySelectorAll('div')).find(el => {
                const txt = textOf(el);
                return (txt.includes('филиал') || txt.includes('мин')) && (el.querySelector('input') || el.querySelector('[class*="select"]'));
            })
            || dialog;
    }

    function getRowCount(dialog) {
        return dialog.querySelectorAll('tbody tr').length
            || dialog.querySelectorAll('tr').length
            || dialog.querySelectorAll('input').length
            || 0;
    }

    function applyResize(dialog) {
        if (!isPageOk()) return false;
        if (!dialog || !isVisible(dialog) || isFilterDialog(dialog)) return false;

        const mainContainer = findMainContainer(dialog);
        const rowsContainer = findRowsContainer(dialog);
        const responsiveHeight = getResponsiveHeight();
        const currentWidth = dialog.style.minWidth || dialog.style.width || '1056px';

        dialog.style.height = responsiveHeight + 'px';
        dialog.style.minHeight = responsiveHeight + 'px';
        dialog.style.maxHeight = responsiveHeight + 'px';
        dialog.style.width = currentWidth;
        dialog.style.minWidth = currentWidth;
        dialog.style.maxWidth = currentWidth;

        if (dialog.tagName.toLowerCase() !== 'dialog') {
            dialog.style.top = Math.max(0, (window.innerHeight - responsiveHeight) / 2) + 'px';
        }

        dialog.style.setProperty('overflow', 'hidden', 'important');

        if (mainContainer) {
            mainContainer.style.maxHeight = (responsiveHeight - 110) + 'px';
            mainContainer.style.height = (responsiveHeight - 110) + 'px';
            mainContainer.style.overflowY = 'auto';
            mainContainer.style.overflowX = 'hidden';
        }

        if (rowsContainer && rowsContainer !== dialog) {
            rowsContainer.style.maxHeight = (responsiveHeight - 180) + 'px';
            rowsContainer.style.overflowY = 'auto';
            rowsContainer.style.overflowX = 'auto';
        }

        console.log('✅ Диалог филиалов увеличен', { rows: getRowCount(dialog), responsiveHeight });
        return true;
    }

    function process() {
        if (window.__disableResizeObservers) return;
        if (!isPageOk()) return;

        cleanFilterDialogs();

        const dialog = findDialog();
        if (!dialog || isFilterDialog(dialog)) return;
        if (dialog.hasAttribute('data-branches-resized')) return;

        setTimeout(() => {
            if (applyResize(dialog)) {
                dialog.setAttribute('data-branches-resized', 'true');
                dialog.setAttribute('data-branches-row-count', String(getRowCount(dialog)));
            }
        }, 300);
    }

    const observer = new MutationObserver(process);
    if (document.body) observer.observe(document.body, { childList: true, subtree: true });
    
    window.addEventListener('spa-route-changed', () => {
        setTimeout(process, 400);
    });

    setTimeout(process, 800);
    setTimeout(process, 1500);
})();
