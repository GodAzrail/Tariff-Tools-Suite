// Tariff Export/Import Pro - панель быстрых действий (оставлены Управление тарифами и Переименование)
(function() {
    'use strict';
    
    class TariffExporter {
        constructor() {
            this.isExporting = false;
            this.shouldStop = false;
            this.tariffsList = [];
            this.tariffsData = [];
            this.baseUrl = '';
            this.totalTariffs = 0;
            this.currentUuidIndex = 0;
            this.currentDataIndex = 0;
            this.exportPhase = 'idle';
            this.managerButton = null;
            this.navButton = null;
            this.importButton = null;
            this.updateButton = null;
            this.renameButton = null;
            this.pvzCreateButton = null;
            this.sidebar = null;
            this.startTime = null;
            this.logEntries = [];
            this.currentTimeout = null;
            
            console.log('[TariffExportPro] Загружен');
            
            this.injectProStyles();
            this.restoreFromStorage();
            this.checkAndAddButtons();
            this.observeForTariffs();
            
            // Реагируем на смену URL внутри SPA
            window.addEventListener('spa-route-changed', () => {
                setTimeout(() => {
                    this.checkAndAddButtons();
                    this.observeForTariffs();
                }, 500); 
            });

            window.addEventListener('storage', (e) => {
                if (e.key === 'tariff_export_state') {
                    this.restoreFromStorage();
                    this.updateSidebarDisplay();
                    this.restoreLogFromStorage();
                }
                if (e.key === 'tariff_export_log') {
                    this.restoreLogFromStorage();
                }
                if (e.key === 'collected_tariff_data') {
                    this.handleCollectedData(e.newValue);
                }
                if (e.key === 'tariff_export_stop') {
                    this.handleStopSignal();
                }
            });
        }

        injectProStyles() {
            if (document.getElementById('tariff-pro-custom-styles')) return;
            const style = document.createElement('style');
            style.id = 'tariff-pro-custom-styles';
            style.textContent = `
                .tariff-pro-rows-group {
                    display: flex !important;
                    flex-direction: column !important;
                    align-items: flex-end !important;
                    gap: 10px !important;
                    width: fit-content !important;
                    margin-left: auto !important;
                    margin-right: 0 !important;
                    padding: 0 !important;
                    box-sizing: border-box !important;
                }
                .tariff-pro-rows-group > *:first-child {
                    display: flex !important;
                    justify-content: flex-end !important;
                    align-items: center !important;
                    width: fit-content !important;
                    margin-left: auto !important;
                    margin-right: 0 !important;
                }
                .tariff-pro-extra-actions-row {
                    display: flex !important;
                    justify-content: flex-end !important;
                    align-items: center !important;
                    width: fit-content !important;
                    margin-left: auto !important;
                    margin-right: 0 !important;
                    padding: 0 !important;
                    box-sizing: border-box !important;
                }
                .tariff-pro-extra-actions-inner {
                    display: flex !important;
                    flex-direction: row !important;
                    flex-wrap: wrap !important;
                    align-items: center !important;
                    justify-content: flex-end !important;
                    gap: 8px !important;
                    width: fit-content !important;
                    margin-left: auto !important;
                    margin-right: 0 !important;
                    padding: 0 !important;
                    box-sizing: border-box !important;
                }
                .tariff-pro-btn {
                    color: #ffffff !important;
                    border-radius: 4px !important;
                    padding: 0 16px !important;
                    height: 32px !important;
                    font-size: 12px !important;
                    font-family: inherit !important;
                    font-weight: 600 !important;
                    text-transform: uppercase !important;
                    letter-spacing: 0.3px !important;
                    box-shadow: 0 1px 3px rgba(0,0,0,0.1), inset 0 1px 0 rgba(255,255,255,0.1) !important;
                    transition: all 0.2s ease !important;
                    display: inline-flex !important;
                    align-items: center !important;
                    border: 1px solid rgba(0,0,0,0.15) !important;
                    cursor: pointer !important;
                    text-decoration: none !important;
                    margin-right: 0px !important;
                }
                .tariff-pro-btn > div {
                    display: flex;
                    gap: 4px;
                    align-items: center;
                }
                .tariff-pro-btn:hover {
                    box-shadow: 0 2px 6px rgba(0,0,0,0.15), inset 0 1px 0 rgba(255,255,255,0.2) !important;
                    filter: brightness(1.08);
                }
                .tariff-pro-btn:active {
                    transform: translateY(1px);
                    box-shadow: none !important;
                }
                /* Строгие корпоративные цвета */
                .btn-pro-manager { background: linear-gradient(180deg, #6366f1 0%, #4f46e5 100%) !important; box-shadow: 0 2px 6px rgba(99, 102, 241, 0.4) !important; }
                .btn-pro-rename { background: linear-gradient(180deg, #8b5cf6 0%, #7c3aed 100%) !important; }

                /* Принудительно скрываем старые кнопки, если они остались в DOM */
                #tariff-pvz-create-pro-nav-btn,
                #tariff-create-pro-nav-btn,
                #tariff-import-pro-nav-btn,
                #tariff-export-pro-nav-btn {
                    display: none !important;
                }
            `;
            document.head.appendChild(style);
        }
        
        restoreFromStorage() {
            const savedState = localStorage.getItem('tariff_export_state');
            if (savedState) {
                const state = JSON.parse(savedState);
                this.isExporting = state.isExporting || false;
                this.tariffsData = state.tariffsData || [];
                this.tariffsList = state.tariffsList || [];
                this.totalTariffs = state.totalTariffs || 0;
                this.currentUuidIndex = state.currentUuidIndex || 0;
                this.currentDataIndex = state.currentDataIndex || 0;
                
                if (this.isExporting && !this.sidebar) {
                    this.createSidebar();
                    this.updateSidebarDisplay();
                    this.restoreLogFromStorage();
                }
            }
        }
        
        saveStateToStorage() {
            const state = {
                isExporting: this.isExporting,
                tariffsData: this.tariffsData,
                tariffsList: this.tariffsList,
                totalTariffs: this.totalTariffs,
                currentUuidIndex: this.currentUuidIndex,
                currentDataIndex: this.currentDataIndex,
                startTime: this.startTime
            };
            localStorage.setItem('tariff_export_state', JSON.stringify(state));
        }
        
        saveLogToStorage() {
            localStorage.setItem('tariff_export_log', JSON.stringify(this.logEntries));
        }
        
        restoreLogFromStorage() {
            const savedLog = localStorage.getItem('tariff_export_log');
            if (savedLog && this.sidebar) {
                this.logEntries = JSON.parse(savedLog);
                this.renderLog();
            }
        }
        
        renderLog() {
            const logDiv = document.getElementById('sidebar-log');
            if (!logDiv) return;
            
            logDiv.innerHTML = '';
            if (this.logEntries.length === 0) {
                const emptyMsg = document.createElement('div');
                emptyMsg.style.color = '#60a5fa';
                emptyMsg.textContent = '💡 Готов к экспорту';
                logDiv.appendChild(emptyMsg);
                return;
            }
            
            const colors = {
                success: '#4ade80',
                error: '#f87171',
                info: '#60a5fa',
                warning: '#fbbf24'
            };
            
            for (const entry of this.logEntries) {
                const entryDiv = document.createElement('div');
                entryDiv.style.color = colors[entry.type] || '#cbd5e1';
                entryDiv.style.marginBottom = '4px';
                entryDiv.style.fontSize = '11px';
                entryDiv.textContent = `[${entry.time}] ${entry.message}`;
                logDiv.appendChild(entryDiv);
            }
            requestAnimationFrame(() => { logDiv.scrollTop = logDiv.scrollHeight; });
        }
        
        checkAndAddButtons() {
            if (window.__tariffCleanDOMMode) {
                this.removeNavigationButtons();
                return;
            }
            if (this.shouldShowNavigationButtons()) {
                this.addNavigationButtons();
            } else {
                this.removeNavigationButtons();
            }
        }
        
        checkTariffsExist() {
            let cards = Array.from(document.querySelectorAll('.css-nr5n4g, .e1wi2kqa9, .css-15ttl8p'));
            if (cards.length === 0) {
                const mainColumn = document.querySelector('.main-column, .tariff-layout');
                if (mainColumn) cards = Array.from(mainColumn.querySelectorAll('.css-nr5n4g, .e1wi2kqa9, .css-15ttl8p'));
            }
            return cards.length > 0;
        }

        hasCreateTariffButton() {
            const buttons = Array.from(document.querySelectorAll('button'));
            return buttons.some(btn => {
                const btnText = (btn.textContent || '').trim();
                return btnText === 'Создать' || btnText.includes('Создать');
            });
        }

        hasEmptyTariffsState() {
            const pageText = document.body?.innerText || '';
            return pageText.includes('Нет тарифов') && this.hasCreateTariffButton();
        }

        shouldShowNavigationButtons() {
            return this.checkTariffsExist() || this.hasCreateTariffButton() || this.hasEmptyTariffsState();
        }
        
        findDisableAllButton() {
            const buttons = document.querySelectorAll('button');
            for (const btn of buttons) {
                const btnText = btn.textContent.trim();
                if (btnText === 'Отключить все' || btnText.includes('Отключить все')) {
                    return btn;
                }
            }
            return null;
        }
        
        getStandardButtonClasses() {
            const buttons = document.querySelectorAll('button');
            for (const btn of buttons) {
                const btnText = btn.textContent.trim();
                if (btnText === 'Создать' || btnText.includes('Создать')) {
                    let safeClasses = btn.className.replace(/_failureButton[^\s]*/g, '').replace(/_defaultButton[^\s]*/g, '');
                    return {
                        classes: `${safeClasses} tariff-pro-btn`, 
                        hasDiv: btn.querySelector('div') !== null
                    };
                }
            }
            return { classes: 'tariff-pro-btn', hasDiv: true };
        }
        
        addNavigationButtons() {
            this.injectProStyles();

            // Удаляем скрытые кнопки, если они остались с прошлой отрисовки
            ['#tariff-pvz-create-pro-nav-btn', '#tariff-create-pro-nav-btn', '#tariff-import-pro-nav-btn', '#tariff-export-pro-nav-btn'].forEach(sel => {
                const el = document.querySelector(sel);
                if (el) el.remove();
            });

            if (document.querySelector('#tariff-manager-pro-nav-btn') &&
                document.querySelector('#tariff-rename-pro-nav-btn')) return;

            const disableAllBtn = this.findDisableAllButton();
            if (!disableAllBtn || !disableAllBtn.parentNode) {
                this.addButtonsToContainer();
                return;
            }

            const standardClasses = this.getStandardButtonClasses();
            const standardRow = disableAllBtn.parentNode;
            const actionRow = standardRow.parentNode;
            const hostContainer = actionRow && actionRow.parentNode ? actionRow.parentNode : null;

            if (!actionRow || !hostContainer) {
                this.addButtonsToContainer();
                return;
            }

            let rowsGroup = hostContainer.querySelector(':scope > .tariff-pro-rows-group');
            if (!rowsGroup) {
                rowsGroup = document.createElement('div');
                rowsGroup.className = 'tariff-pro-rows-group';
                rowsGroup.style.display = 'flex';
                rowsGroup.style.flexDirection = 'column';
                rowsGroup.style.alignItems = 'flex-end';
                rowsGroup.style.marginLeft = 'auto';
                rowsGroup.style.marginRight = '0';
                rowsGroup.style.width = 'fit-content';

                hostContainer.insertBefore(rowsGroup, actionRow);
                rowsGroup.appendChild(actionRow);
            }

            actionRow.style.marginLeft = 'auto';
            actionRow.style.marginRight = '0';
            actionRow.style.width = 'fit-content';
            actionRow.style.display = 'flex';
            actionRow.style.justifyContent = 'flex-end';
            actionRow.style.alignItems = 'center';

            let extraRow = rowsGroup.querySelector(':scope > .tariff-pro-extra-actions-row');
            if (!extraRow) {
                extraRow = document.createElement('div');
                extraRow.className = 'tariff-pro-extra-actions-row';
                extraRow.style.display = 'flex';
                extraRow.style.justifyContent = 'flex-end';
                extraRow.style.alignItems = 'center';
                extraRow.style.marginLeft = 'auto';
                extraRow.style.marginRight = '0';
                extraRow.style.width = 'fit-content';

                const innerRow = document.createElement('div');
                innerRow.className = 'tariff-pro-extra-actions-inner';
                innerRow.style.display = 'flex';
                innerRow.style.justifyContent = 'flex-end';
                innerRow.style.alignItems = 'center';
                innerRow.style.marginLeft = 'auto';
                innerRow.style.marginRight = '0';
                innerRow.style.width = 'fit-content';
                extraRow.appendChild(innerRow);

                rowsGroup.appendChild(extraRow);
            }

            const targetContainer = extraRow.querySelector('.tariff-pro-extra-actions-inner') || extraRow;

            const createProButton = (id, text, colorClass, onClickAction) => {
                const existing = document.getElementById(id);
                if (existing) return existing;

                const btn = document.createElement('button');
                btn.type = 'button';
                btn.id = id;
                btn.className = `${standardClasses.classes} ${colorClass}`;
                
                const innerDiv = document.createElement('div');
                const span = document.createElement('span');
                span.textContent = text;
                innerDiv.appendChild(span);
                btn.appendChild(innerDiv);
                
                btn.onclick = (e) => {
                    if (e) {
                        e.preventDefault();
                        e.stopPropagation();
                    }
                    onClickAction(e);
                };
                targetContainer.appendChild(btn);
                return btn;
            };

            this.managerButton = createProButton('tariff-manager-pro-nav-btn', 'Управление тарифами', 'btn-pro-manager', () => {
                if (window.tariffManager) window.tariffManager.open();
            });
            this.renameButton = createProButton('tariff-rename-pro-nav-btn', 'Переименование', 'btn-pro-rename', () => this.showRenameSidebar());

            console.log('[TariffExportPro] Кнопки собраны (Управление тарифами + Переименование)');
        }

        addButtonsToContainer() {
            const flexDivs = document.querySelectorAll('div[style*="display: flex"][style*="gap"]');
            
            for (const div of flexDivs) {
                const buttons = div.querySelectorAll('button');
                const buttonTexts = Array.from(buttons).map(btn => btn.textContent.trim());
                
                if (buttonTexts.some(text => text.includes('Отключить все')) ||
                    buttonTexts.some(text => text.includes('Изменить цены')) ||
                    buttonTexts.some(text => text.includes('Создать'))) {
                    
                    const standardClasses = this.getStandardButtonClasses();
                    
                    const createProButton = (id, text, colorClass, onClickAction) => {
                        const existing = document.getElementById(id);
                        if (existing) return existing;

                        const btn = document.createElement('button');
                        btn.type = 'button';
                        btn.id = id;
                        btn.className = `${standardClasses.classes} ${colorClass}`;
                        
                        const innerDiv = document.createElement('div');
                        const span = document.createElement('span');
                        span.textContent = text;
                        innerDiv.appendChild(span);
                        btn.appendChild(innerDiv);
                        
                        btn.onclick = (e) => {
                            if (e) {
                                e.preventDefault();
                                e.stopPropagation();
                            }
                            onClickAction(e);
                        };
                        return btn;
                    };

                    this.managerButton = createProButton('tariff-manager-pro-nav-btn', 'Управление тарифами', 'btn-pro-manager', () => {
                        if (window.tariffManager) window.tariffManager.open();
                    });
                    this.renameButton = createProButton('tariff-rename-pro-nav-btn', 'Переименование', 'btn-pro-rename', () => this.showRenameSidebar());

                    if (this.renameButton && !this.renameButton.parentNode) {
                        div.insertBefore(this.renameButton, div.firstChild);
                    }
                    if (this.managerButton && !this.managerButton.parentNode) {
                        div.insertBefore(this.managerButton, div.firstChild);
                    }
                    return;
                }
            }
        }
        
        removeNavigationButtons() {
            if (this.managerButton && this.managerButton.parentNode) {
                this.managerButton.remove();
                this.managerButton = null;
            }
            if (this.renameButton && this.renameButton.parentNode) {
                this.renameButton.remove();
                this.renameButton = null;
            }
            ['#tariff-manager-pro-nav-btn', '#tariff-export-pro-nav-btn', '#tariff-create-pro-nav-btn', '#tariff-import-pro-nav-btn', '#tariff-rename-pro-nav-btn', '#tariff-pvz-create-pro-nav-btn'].forEach(sel => {
                const el = document.querySelector(sel);
                if (el) el.remove();
            });

            const extraRow = document.querySelector('.tariff-pro-extra-actions-row');
            if (extraRow) extraRow.remove();

            const rowsGroup = document.querySelector('.tariff-pro-rows-group');
            if (rowsGroup && rowsGroup.parentNode) {
                const actionRow = rowsGroup.firstElementChild;
                if (actionRow) {
                    rowsGroup.parentNode.insertBefore(actionRow, rowsGroup);
                    actionRow.style.marginLeft = '';
                    actionRow.style.marginRight = '';
                    actionRow.style.width = '';
                    actionRow.style.display = '';
                    actionRow.style.justifyContent = '';
                    actionRow.style.alignItems = '';
                }
                rowsGroup.remove();
            }
        }

        showPvzSidebar() {
            if (typeof window.openPVZTariffCreator === 'function') {
                window.openPVZTariffCreator();
            }
        }
        
        showImportSidebar() {
            if (window.tariffCreatorPro && typeof window.tariffCreatorPro.showConfigSidebar === 'function') {
                window.tariffCreatorPro.showConfigSidebar();
            }
        }

        showUpdateSidebar() {
            if (window.tariffUpdaterPro && typeof window.tariffUpdaterPro.showConfigSidebar === 'function') {
                window.tariffUpdaterPro.showConfigSidebar();
            }
        }

        showRenameSidebar() {
            const tryShowSidebar = () => {
                if (window.tariffRenamerPro && typeof window.tariffRenamerPro.showConfigSidebar === 'function') {
                    window.tariffRenamerPro.showConfigSidebar();
                    return true;
                }
                return false;
            };

            if (tryShowSidebar()) {
                return;
            }

            let attempts = 0;
            const maxAttempts = 20;
            const waitInterval = setInterval(() => {
                attempts++;
                if (tryShowSidebar() || attempts >= maxAttempts) {
                    clearInterval(waitInterval);
                }
            }, 250);
        }

        createBaseSidebar() {}
        createSidebar() {}
        updateButtonsForExportState() {}
        minimizeSidebar() {}
        restoreSidebar() {}
        showSidebar() {}
        hideSidebar() {}
        updateSidebarDisplay() {}
        updateEstimatedTimeDisplay() {}
        addSidebarLog() {}
        updateSidebarStatus() {}
        handleCollectedData() {}
        handleStopSignal() {}
        
        observeForTariffs() {
            const observer = new MutationObserver(() => {
                if (window.__tariffCleanDOMMode) {
                    this.removeNavigationButtons();
                    return;
                }
                if (this.shouldShowNavigationButtons()) {
                    if (!document.querySelector('#tariff-manager-pro-nav-btn') ||
                        !document.querySelector('#tariff-rename-pro-nav-btn')) {
                        this.addNavigationButtons();
                    }
                } else {
                    this.removeNavigationButtons();
                }
            });
            
            observer.observe(document.body, {
                childList: true,
                subtree: true
            });
        }
        
        delay(ms) {
            return new Promise(resolve => setTimeout(resolve, ms));
        }
    }
    
    if (!window.tariffExportPro) {
        window.tariffExportPro = new TariffExporter();
    }

    // Обработчик сообщений для связи с popup
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
        if (request.action === 'getStatus' && window.tariffExportPro) {
            const hasData = window.tariffExportPro.tariffsData.length > 0;
            sendResponse({
                success: true,
                hasData: hasData,
                tariffCount: window.tariffExportPro.tariffsData.length
            });
            return true;
        }
        
        if (request.action === 'showExportSidebar') {
            if (window.tariffManager) window.tariffManager.open();
            sendResponse({success: true});
            return true;
        }
        
        if (request.action === 'showImportSidebar') {
            if (window.tariffManager) window.tariffManager.open();
            sendResponse({success: true});
            return true;
        }

        if (request.action === 'showRenameSidebar') {
            if (window.tariffExportPro) {
                window.tariffExportPro.showRenameSidebar();
            }
            sendResponse({success: true});
            return true;
        }

        if (request.action === 'showPvzSidebar') {
            if (window.tariffManager) window.tariffManager.open();
            sendResponse({success: true});
            return true;
        }
    });
})();