(function() {
    'use strict';

    // Доступ к IndexedDB кэшу модуля управления тарифами (TariffManagerDB -> orgCache)
    const TariffIdbCache = {
        dbPromise: null,
        open() {
            if (this.dbPromise) return this.dbPromise;
            this.dbPromise = new Promise((resolve, reject) => {
                try {
                    const req = indexedDB.open('TariffManagerDB', 1);
                    req.onupgradeneeded = (e) => {
                        const db = e.target.result;
                        if (!db.objectStoreNames.contains('orgCache')) {
                            db.createObjectStore('orgCache');
                        }
                    };
                    req.onsuccess = () => resolve(req.result);
                    req.onerror = () => reject(req.error);
                } catch (err) {
                    reject(err);
                }
            });
            return this.dbPromise;
        },
        async get(key) {
            try {
                const db = await this.open();
                return await new Promise((resolve, reject) => {
                    const tx = db.transaction('orgCache', 'readonly');
                    const req = tx.objectStore('orgCache').get(key);
                    req.onsuccess = () => resolve(req.result || null);
                    req.onerror = () => reject(req.error);
                });
            } catch (_) {
                return null;
            }
        },
        async set(key, val) {
            try {
                const db = await this.open();
                return await new Promise((resolve, reject) => {
                    const tx = db.transaction('orgCache', 'readwrite');
                    tx.objectStore('orgCache').put(val, key);
                    tx.oncomplete = () => resolve(true);
                    tx.onerror = () => reject(tx.error);
                });
            } catch (_) {
                return false;
            }
        },
        async delete(key) {
            try {
                const db = await this.open();
                return await new Promise((resolve, reject) => {
                    const tx = db.transaction('orgCache', 'readwrite');
                    tx.objectStore('orgCache').delete(key);
                    tx.oncomplete = () => resolve(true);
                    tx.onerror = () => reject(tx.error);
                });
            } catch (_) {
                return false;
            }
        }
    };

    class TariffCustomizer {
        constructor() {
            this.favoriteTariffs = new Set();
            this.vipTariffs = new Set();
            this.superTariffs = new Set();
            this.tariffPositions = {};
            this.draggedItem = null;
            
            // Состояния фильтров
            this.filterType = 'all'; // all | courier | pvz
            this.filterAccepting = 'all'; // all | today | next
            this.filterSales = new Set(); // product, markdown, legal, service
            this.filterSearch = '';
            
            // API, состояние загрузки и кэш
            this.apiDataLoaded = false;
            this.apiTariffsById = new Map();      // UUID -> normalized tariff info
            this.apiTariffsByName = new Map();    // lowercase name -> normalized tariff info
            this.tariffFetchPromises = new Map(); // `${orgId}_${tariffId}` -> Promise
            this.currentOrgId = null;
            this.isApiLoading = false;
            this.orgLoadPromises = new Map();
            this.isPageUnloading = false;
            window.addEventListener('beforeunload', () => { this.isPageUnloading = true; });
            window.addEventListener('pagehide', () => { this.isPageUnloading = true; });
            
            this.storageKey = 'tariff_customizer_v3';
            this.isUpdating = false;
            this.initialized = false;
            this.resizeTimeout = null;
            this.assemblyTimeout = null;
            
            this.categoryMenu = null;
            this.currentCardForMenu = null;
            this.currentTariffIdForMenu = null;
            
            console.log('[TariffCustomizer] ========== ИНИЦИАЛИЗАЦИЯ (v2.2.5 Days Fix) ==========');
            
            this.loadSettings();
            this.injectStyles();
            this.createGlobalMenu();
            
            this.setupInterceptors(); 
            this.setupSmartObserver(); 
            
            this.startInitialization(); 
            this.loadApiData();
            
            window.addEventListener('tariff-manager-cache-updated', () => {
                this.loadApiData();
            });

            window.addEventListener('resize', () => {
                clearTimeout(this.resizeTimeout);
                this.resizeTimeout = setTimeout(() => this.forceResizeText(), 100);
            });
        }

        // ==========================================
        // АВТОРИЗАЦИЯ И API
        // ==========================================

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

        getOrgId() {
            if (window.__TAR20?.state?.org?.id) {
                return String(window.__TAR20.state.org.id);
            }
            if (window.tariffManager?.memoryOrgId) {
                return String(window.tariffManager.memoryOrgId);
            }
            const match = window.location.pathname.match(/\/(?:tariffs|organizations)\/([0-9a-f-]{36})/i);
            if (match) return match[1];

            const explicit = document.querySelector('.treeNode[aria-selected="true"], .treeNode[data-selected="true"], .treeNode[aria-current="true"]');
            if (explicit) {
                const links = explicit.querySelectorAll('a[href]');
                for (const a of links) {
                    const m = (a.getAttribute('href') || '').match(/\/(?:tariffs|organizations)\/([0-9a-f-]{36})/i);
                    if (m) return m[1];
                }
            }

            const sidebarLinks = document.querySelectorAll('a[href*="/tariffs/"]');
            for (const a of sidebarLinks) {
                const m = (a.getAttribute('href') || '').match(/\/tariffs\/([0-9a-f-]{36})/i);
                if (m) return m[1];
            }
            return '';
        }

        async loadFromCache(orgId) {
            if (!orgId) return null;
            // 1. Мгновенная синхронная проверка localStorage (0 мс)
            try {
                const localStr = localStorage.getItem(`tts_cache_${orgId}`);
                if (localStr) {
                    const parsed = JSON.parse(localStr);
                    if (parsed && Array.isArray(parsed.tariffs) && parsed.tariffs.length > 0) {
                        return parsed.tariffs;
                    }
                }
            } catch (_) {}

            // 2. Асинхронная проверка IndexedDB (TariffManagerDB -> orgCache)
            try {
                const cached = await TariffIdbCache.get(`tariff_manager_idb_${orgId}`);
                if (cached && Array.isArray(cached.tariffs) && cached.tariffs.length > 0) {
                    try {
                        localStorage.setItem(`tts_cache_${orgId}`, JSON.stringify(cached));
                    } catch (_) {}
                    return cached.tariffs;
                }
            } catch (_) {}
            return null;
        }

        async saveApiDataToCache(orgId) {
            if (!orgId) return;
            try {
                const list = Array.from(this.apiTariffsById.values()).map(x => x.raw || x);
                if (list.length === 0) return;
                const payload = {
                    orgId,
                    scannedAt: new Date().toISOString(),
                    totalTariffs: list.length,
                    tariffs: list
                };
                try {
                    localStorage.setItem(`tts_cache_${orgId}`, JSON.stringify(payload));
                } catch (_) {}
                await TariffIdbCache.set(`tariff_manager_idb_${orgId}`, payload);
            } catch (_) {}
        }

        async invalidateCache(orgId) {
            if (!orgId) orgId = this.getOrgId();
            if (!orgId) return;
            try {
                localStorage.removeItem(`tts_cache_${orgId}`);
                await TariffIdbCache.delete(`tariff_manager_idb_${orgId}`);
            } catch (_) {}
        }

        isCacheComplete(list) {
            if (!Array.isArray(list) || list.length === 0) return false;
            const couriers = list.filter(m => {
                const n = String(m.name || '').toLowerCase();
                const rawType = m.tariffType != null ? m.tariffType : m.type;
                const isPvz = rawType === 2 || /пвз|pvz|самовывоз/i.test(n);
                return !isPvz;
            });
            if (couriers.length === 0) return true;

            const withDetails = couriers.filter(m => {
                return m.acceptance != null || 
                       m.acceptingDate != null || 
                       m.saleTypes != null || 
                       (Array.isArray(m.sales) && m.sales.length > 0);
            });
            return withDetails.length >= Math.ceil(couriers.length * 0.8);
        }

        async fetchOrganizationTariffs(orgId, attempt = 0) {
            if (this.isPageUnloading) return [];
            if (window.__TAR20?.state?.org?.id === orgId && Array.isArray(window.__TAR20?.state?.org?.data?.active)) {
                return window.__TAR20.state.org.data.active;
            }
            const headers = {
                'Accept': 'application/json',
                'Content-Type': 'application/json'
            };
            const auth = this.getAuthHeader();
            if (auth) headers['Authorization'] = auth;

            try {
                const res = await fetch('/api/tariff/getOrganization', {
                    method: 'POST',
                    credentials: 'include',
                    headers,
                    body: JSON.stringify({ organizationId: orgId })
                });
                if (!res.ok) return [];
                const json = await res.json().catch(() => null);
                if (!json || json.code !== 0 || !json.data) {
                    return [];
                }
                const active = json.data.active || [];
                const archived = json.data.archived || json.data.archive || [];
                return [...active, ...archived];
            } catch (err) {
                if (!this.isPageUnloading && navigator.onLine !== false && attempt < 1) {
                    await new Promise(r => setTimeout(r, 600));
                    return this.fetchOrganizationTariffs(orgId, attempt + 1);
                }
                if (!this.isPageUnloading) {
                    console.log('[TariffCustomizer] Не удалось загрузить список тарифов через API:', err?.message || String(err));
                }
                return [];
            }
        }

        async fetchTariffDetailsApi(orgId, tariffId, tariffType = 1) {
            const galleryCache = window.__TAR20?.state?.galleryTariffsById;
            if (galleryCache && galleryCache[String(tariffId)]) {
                return galleryCache[String(tariffId)];
            }
            const galleryDraft = window.__TAR20?.getDraft ? window.__TAR20.getDraft(String(tariffId)) : null;
            if (galleryDraft && typeof galleryDraft === 'object') {
                return galleryDraft;
            }

            const cacheKey = `${orgId}_${tariffId}`;
            if (this.tariffFetchPromises.has(cacheKey)) {
                return this.tariffFetchPromises.get(cacheKey);
            }

            const promise = (async () => {
                const headers = { 'Accept': 'application/json' };
                const auth = this.getAuthHeader();
                if (auth) headers['Authorization'] = auth;

                const q2 = new URLSearchParams({
                    command: '2',
                    organizationId: String(orgId || ''),
                    tariffId: String(tariffId || '')
                });
                let res = await fetch('/api/tariff/openTariff?' + q2.toString(), {
                    credentials: 'include',
                    headers
                }).then(r => r.json()).catch(() => null);

                if (!res || (res.code !== 0 && !res.id)) {
                    const q0 = new URLSearchParams({
                        command: '0',
                        organizationId: String(orgId || ''),
                        tariffId: String(tariffId || ''),
                        tariffType: String(tariffType || 1)
                    });
                    res = await fetch('/api/tariff/openTariff?' + q0.toString(), {
                        credentials: 'include',
                        headers
                    }).then(r => r.json()).catch(() => null);
                }

                if (res && res.code === 0 && res.data) return res.data;
                if (res && res.id) return res;
                return null;
            })();

            this.tariffFetchPromises.set(cacheKey, promise);
            promise.catch(() => this.tariffFetchPromises.delete(cacheKey));
            return promise;
        }

        formatValidityText(t) {
            if (!t) return '';
            const fromRaw = t.dateFrom || t.validFrom || t.startDate || t.beginDate || t.validity?.from;
            const toRaw = t.dateTo || t.validTo || t.endDate || t.validity?.to;
            if (!fromRaw && !toRaw) return '';

            const fmt = (d) => {
                if (!d) return '';
                const m = String(d).match(/^(\d{4}-\d{2}-\d{2})/);
                return m ? m[1] : String(d);
            };
            const f = fmt(fromRaw);
            const to = fmt(toRaw);
            if (f && (!to || /9999|2099|forever/i.test(to))) {
                return `Действует с: ${f} • до конца времен`;
            }
            if (f && to) {
                return `Действует с: ${f} • до ${to}`;
            }
            return f ? `Действует с: ${f}` : '';
        }

        resolveSalesList(t, name = '', tariffType = 1) {
            if (tariffType === 2) return ['product'];
            const sales = new Set();
            const nLower = String(name || t?.name || '').toLowerCase();

            if (t?.saleTypes && typeof t.saleTypes === 'object') {
                if (t.saleTypes.product) sales.add('product');
                if (t.saleTypes.markdown) sales.add('markdown');
                if (t.saleTypes.legal) sales.add('legal');
                if (t.saleTypes.service) sales.add('service');
            }

            if (t?.isService || t?.serviceCenter) sales.add('service');
            if (t?.isMarkdown || t?.markdown) sales.add('markdown');
            if (t?.isLegal || t?.legalEntities) sales.add('legal');

            if (sales.size === 0 && t?.saleType != null) {
                const st = Number(t.saleType);
                if (st === 1) {
                    sales.add('product');
                } else if (st === 2) {
                    if (/уцен/i.test(nLower)) sales.add('markdown');
                    else sales.add('legal');
                } else if (st === 3) {
                    sales.add('product');
                    if (/уцен/i.test(nLower)) sales.add('markdown');
                    else if (/юр\.?\s*лиц|юрлиц/i.test(nLower)) sales.add('legal');
                } else if (st > 3) {
                    if ((st & 1) !== 0) sales.add('product');
                    if ((st & 2) !== 0) sales.add('markdown');
                    if ((st & 4) !== 0) sales.add('legal');
                    if ((st & 8) !== 0) sales.add('service');
                }
            }

            if (/сервис/i.test(nLower)) {
                sales.delete('product');
                sales.add('service');
            }
            if (/юр\.?\s*лиц|юрлиц|b2b/i.test(nLower)) {
                if (!/обычн|физ/i.test(nLower)) sales.delete('product');
                sales.add('legal');
            }
            if (/уцен/i.test(nLower)) {
                sales.add('markdown');
            }
            if (/обычн|исправ/i.test(nLower)) {
                sales.add('product');
            }

            if (sales.size === 0) {
                sales.add('product');
            }
            return Array.from(sales);
        }

        indexApiTariffs(list) {
            if (!Array.isArray(list)) return;
            list.forEach(t => {
                if (!t) return;
                const id = String(t.id || t.uuid || t.tariffId || '').toLowerCase();
                const name = String(t.name || '').trim();
                const nameClean = name.toLowerCase().replace(/\s+/g, ' ');
                
                const rawType = t.tariffType != null ? t.tariffType : t.type;
                const tariffType = rawType != null ? Number(rawType) : (/пвз|pvz|самовывоз/i.test(name) ? 2 : 1);
                const isCourier = tariffType !== 2;

                const existing = id ? this.apiTariffsById.get(id) : null;

                // Проверяем, есть ли уже достоверные детальные параметры
                const hasDetails = !isCourier || Boolean(
                    t.isDetailsLoaded ||
                    t.acceptance != null ||
                    t.acceptingDate != null ||
                    t.saleTypes != null ||
                    (Array.isArray(t.sales) && t.sales.length > 0 && !t._isFallback) ||
                    existing?.isDetailsLoaded
                );

                let acceptingDate = null;
                let accepting = null;
                if (!isCourier) {
                    acceptingDate = 1;
                    accepting = 'today';
                } else if (hasDetails) {
                    if (t.acceptingDate != null) {
                        acceptingDate = Number(t.acceptingDate) >= 2 ? 2 : 1;
                    } else if (t.acceptance && typeof t.acceptance === 'object') {
                        acceptingDate = (t.acceptance.nextDay && !t.acceptance.sameDay) ? 2 : 1;
                    } else if (existing?.acceptingDate != null) {
                        acceptingDate = existing.acceptingDate;
                    } else if (/на\s+след/i.test(name)) {
                        acceptingDate = 2;
                    } else {
                        acceptingDate = 1;
                    }
                    accepting = acceptingDate === 2 ? 'next' : 'today';
                }
                
                let sales = [];
                if (!isCourier) {
                    sales = ['product'];
                } else if (hasDetails) {
                    if (Array.isArray(t.sales) && t.sales.length > 0) {
                        sales = [...t.sales];
                    } else if (t.saleTypes || t.isService || t.isMarkdown || t.isLegal || t.saleType != null) {
                        sales = this.resolveSalesList(t, name, tariffType);
                    } else if (existing?.sales && existing.sales.length > 0) {
                        sales = [...existing.sales];
                    } else {
                        sales = this.resolveSalesList(t, name, tariffType);
                    }
                }

                let days = null;
                const rawDays = t.deliveryTime != null ? t.deliveryTime : (t.pvzParams?.deliveryTime);
                if (rawDays != null && !isNaN(Number(rawDays))) {
                    const parsedDays = Number(rawDays);
                    if (parsedDays > 0) days = parsedDays;
                } else {
                    const dayMatch = name.toLowerCase().match(/(\d+)\s*(д|дн|дня|дней|day|days)\b/i);
                    if (dayMatch) {
                        const parsedDays = parseInt(dayMatch[1], 10);
                        if (parsedDays > 0) days = parsedDays;
                    }
                }

                const dateText = this.formatValidityText(t);

                const normalized = {
                    id: id || existing?.id || '',
                    name: name || existing?.name || '',
                    dateText: dateText || existing?.dateText || '',
                    type: isCourier ? 'courier' : 'pvz',
                    tariffType,
                    isDetailsLoaded: hasDetails,
                    accepting: hasDetails ? (accepting || existing?.accepting || 'today') : null,
                    acceptingDate: hasDetails ? (acceptingDate ?? existing?.acceptingDate ?? 1) : null,
                    sales: hasDetails ? (sales.length > 0 ? sales : (existing?.sales || [])) : [],
                    days: days ?? existing?.days ?? null,
                    raw: { ...(existing?.raw || {}), ...t, isDetailsLoaded: hasDetails }
                };

                if (normalized.id) this.apiTariffsById.set(normalized.id, normalized);
                if (normalized.name) {
                    this.apiTariffsByName.set(normalized.name.toLowerCase(), normalized);
                    this.apiTariffsByName.set(nameClean, normalized);
                }
            });
        }

        async loadApiData(forceRefresh = false) {
            if (!window.location.pathname.includes('/tariffs/') || this.isPageUnloading) return;
            const orgId = this.getOrgId();
            if (!orgId) return;

            if (!forceRefresh && this.orgLoadPromises.has(orgId)) {
                return this.orgLoadPromises.get(orgId);
            }

            const run = (async () => {
                if (this.currentOrgId !== orgId || forceRefresh) {
                    this.apiTariffsById.clear();
                    this.apiTariffsByName.clear();
                    this.currentOrgId = orgId;
                    this.apiDataLoaded = false;
                }

                // 1. Проверяем данные в window.tariffManager (если модуль управления уже загрузил их)
                if (!forceRefresh && window.tariffManager && Array.isArray(window.tariffManager.tariffs) && window.tariffManager.tariffs.length > 0) {
                    if (this.isCacheComplete(window.tariffManager.tariffs)) {
                        this.indexApiTariffs(window.tariffManager.tariffs);
                        this.apiDataLoaded = true;
                        this.refreshAllCardsWithApiData();
                        return;
                    }
                }

                // 2. Мгновенная проверка кэша (localStorage + IndexedDB)
                if (!forceRefresh) {
                    const cached = await this.loadFromCache(orgId);
                    if (cached && cached.length > 0 && this.isCacheComplete(cached)) {
                        this.indexApiTariffs(cached);
                        this.apiDataLoaded = true;
                        this.refreshAllCardsWithApiData();
                        return; // Кэш полный! Завершаем мгновенно без повторных сетевых запросов
                    }
                }

                // 3. Если кэша нет или он неполный — запрашиваем список тарифов
                try {
                    const activeMetas = await this.fetchOrganizationTariffs(orgId);
                    if (!activeMetas || activeMetas.length === 0) return;

                    // Индексируем базовые данные (названия, id)
                    this.indexApiTariffs(activeMetas);
                    this.refreshAllCardsWithApiData();

                    // Загружаем параметры курьеров с отображением прогресс-бара
                    await this.fetchCourierDetailsWithProgressBar(orgId, activeMetas);
                } catch (e) {
                    if (!this.isPageUnloading) {
                        console.log('[TariffCustomizer] Загрузка тарифов через API пропущена:', e?.message || String(e));
                    }
                    this.hideProgressBar();
                }
            })();

            this.orgLoadPromises.set(orgId, run);
            try {
                return await run;
            } finally {
                if (this.orgLoadPromises.get(orgId) === run) {
                    this.orgLoadPromises.delete(orgId);
                }
            }
        }

        async fetchCourierDetailsWithProgressBar(orgId, activeMetas) {
            if (this.isApiLoading) return;
            this.isApiLoading = true;

            try {
                const couriers = activeMetas.filter(m => {
                    const n = String(m.name || '').toLowerCase();
                    const rawType = m.tariffType != null ? m.tariffType : m.type;
                    const isPvz = rawType === 2 || /пвз|pvz|самовывоз/i.test(n);
                    return !isPvz;
                });

                if (couriers.length === 0) {
                    this.apiDataLoaded = true;
                    await this.saveApiDataToCache(orgId);
                    this.refreshAllCardsWithApiData();
                    return;
                }

                this.showProgressBar(couriers.length);

                let completed = 0;
                const concurrency = 4;
                for (let i = 0; i < couriers.length; i += concurrency) {
                    const chunk = couriers.slice(i, i + concurrency);
                    await Promise.all(chunk.map(async meta => {
                        try {
                            const rawType = meta.tariffType != null ? meta.tariffType : meta.type;
                            const details = await this.fetchTariffDetailsApi(orgId, meta.id, rawType);
                            if (details) {
                                this.indexApiTariffs([{ ...meta, ...details }]);
                            }
                        } catch (_) {} finally {
                            completed++;
                            this.updateProgressBar(completed, couriers.length);
                        }
                    }));
                }

                this.apiDataLoaded = true;
                await this.saveApiDataToCache(orgId);
                this.refreshAllCardsWithApiData();
                this.showNotification(`✨ Все ${couriers.length} тарифов загружены и сохранены в кэш`, 'success');
            } finally {
                this.isApiLoading = false;
                setTimeout(() => this.hideProgressBar(), 350);
            }
        }

        showProgressBar(total) {
            this.hideProgressBar();
            const layout = document.querySelector('.tariff-layout');
            if (!layout) return;

            const pb = document.createElement('div');
            pb.id = 'tts-api-progress-container';
            pb.className = 'tts-api-progress-container';
            pb.innerHTML = `
                <div class="tts-progress-header">
                    <div class="tts-progress-title">
                        <span class="tts-progress-spinner">🔄</span>
                        <span>Загрузка параметров тарифов...</span>
                    </div>
                    <div class="tts-progress-stats">
                        <span id="tts-progress-count">0 / ${total}</span>
                        <span id="tts-progress-percent" class="tts-progress-percent">0%</span>
                    </div>
                </div>
                <div class="tts-progress-track">
                    <div class="tts-progress-fill" id="tts-progress-fill" style="width: 0%;"></div>
                </div>
            `;

            const bottomCol = layout.querySelector('.tariff-bottom-columns') || layout.querySelector('#main-column');
            if (bottomCol) {
                layout.insertBefore(pb, bottomCol);
            } else {
                layout.appendChild(pb);
            }
        }

        updateProgressBar(current, total) {
            const pb = document.getElementById('tts-api-progress-container');
            if (!pb) return;
            const pct = Math.min(100, Math.round((current / total) * 100));
            const countEl = pb.querySelector('#tts-progress-count');
            const pctEl = pb.querySelector('#tts-progress-percent');
            const fillEl = pb.querySelector('#tts-progress-fill');

            if (countEl) countEl.textContent = `${current} / ${total}`;
            if (pctEl) pctEl.textContent = `${pct}%`;
            if (fillEl) fillEl.style.width = `${pct}%`;
        }

        hideProgressBar() {
            const pb = document.getElementById('tts-api-progress-container');
            if (pb) {
                pb.style.opacity = '0';
                pb.style.transform = 'translateY(-4px)';
                setTimeout(() => pb.remove(), 250);
            }
        }

        extractFiberData(card) {
            if (!card) return null;
            try {
                const nodesToCheck = [card, card.firstElementChild, card.querySelector('.css-qv45v3')].filter(Boolean);
                for (const node of nodesToCheck) {
                    const fiberKey = Object.keys(node).find(
                        k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')
                    );
                    if (!fiberKey) continue;

                    let fiber = node[fiberKey];
                    let depth = 0;
                    let foundUuidKey = null;

                    while (fiber && depth < 30) {
                        if (!foundUuidKey && typeof fiber.key === 'string') {
                            const km = fiber.key.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
                            if (km) foundUuidKey = km[1].toLowerCase();
                        }

                        const p = fiber.memoizedProps || fiber.pendingProps;
                        if (p && typeof p === 'object') {
                            const cand = p.tariff || p.item || p.data || p.row || p.value || ((p.id || p.tariffId) && p.name ? p : null);
                            if (cand && typeof cand === 'object' && (cand.id || cand.uuid || cand.tariffId || cand.name)) {
                                if (!cand.id && foundUuidKey) cand.id = foundUuidKey;
                                return cand;
                            }
                        }
                        fiber = fiber.return;
                        depth++;
                    }

                    if (foundUuidKey) {
                        return { id: foundUuidKey };
                    }
                }
            } catch (_) {}
            return null;
        }

        getAllCardElements(scope = document) {
            const raw = Array.from(scope.querySelectorAll('.tts-tariff-card, .css-nr5n4g, .e1wi2kqa9, .css-15ttl8p'));
            return raw.filter(el => {
                if (el.classList.contains('tts-card-actions') || el.classList.contains('css-1yydxi7')) return false;
                if (el.parentElement && el.parentElement.closest('.tts-tariff-card, .css-nr5n4g, .e1wi2kqa9, .css-15ttl8p')) return false;
                return true;
            });
        }

        refreshAllCardsWithApiData() {
            const layout = document.querySelector('.tariff-layout');
            if (!layout) return;

            const cards = this.getAllCardElements(layout);
            const orderedApiList = Array.from(this.apiTariffsById.values());

            cards.forEach((card, index) => {
                delete card._ttsCardInfo;
                let info = this.getCardInfo(card);

                if ((!info.name || info.name === 'Без названия') && orderedApiList[index]) {
                    const fallbackApi = orderedApiList[index];
                    card.dataset.tariffUuid = fallbackApi.id;
                    delete card._ttsCardInfo;
                    info = this.getCardInfo(card);
                }

                this.ensureCardHeaderContent(card, info);
                this.updateCardBadges(card, info);
            });

            this.applyFilters();
        }

        ensureCardHeaderContent(card, info) {
            let titleContainer = card.querySelector('.css-qv45v3');
            if (!titleContainer) {
                titleContainer = document.createElement('div');
                titleContainer.className = 'css-qv45v3';
                card.insertBefore(titleContainer, card.firstChild);
            }

            // Убираем нативный gap: 10px у .css-qv45v3 и .css-ylw7no, чтобы скрытые элементы не давали отступов
            titleContainer.style.setProperty('display', 'flex', 'important');
            titleContainer.style.setProperty('flex-direction', 'column', 'important');
            titleContainer.style.setProperty('flex', '0 0 auto', 'important');
            titleContainer.style.setProperty('gap', '0px', 'important');
            titleContainer.style.setProperty('width', '100%', 'important');
            titleContainer.style.setProperty('max-width', '100%', 'important');
            titleContainer.style.setProperty('min-width', '0', 'important');
            titleContainer.style.setProperty('height', 'auto', 'important');
            titleContainer.style.setProperty('box-sizing', 'border-box', 'important');
            titleContainer.style.setProperty('overflow', 'visible', 'important');

            if (titleContainer.parentElement && titleContainer.parentElement !== card) {
                titleContainer.parentElement.style.setProperty('display', 'flex', 'important');
                titleContainer.parentElement.style.setProperty('flex-direction', 'column', 'important');
                titleContainer.parentElement.style.setProperty('flex', '0 0 auto', 'important');
                titleContainer.parentElement.style.setProperty('gap', '0px', 'important');
                titleContainer.parentElement.style.setProperty('width', '100%', 'important');
                titleContainer.parentElement.style.setProperty('height', 'auto', 'important');
            }

            // Находим нативные элементы заголовка, даты и зелёного бейджа КД (_badge_1xjlt_26)
            const origTitleEl = Array.from(titleContainer.querySelectorAll('.css-17i8ct5, p')).find(
                el => !el.closest('.tariff-header-wrapper') && !el.classList.contains('css-knzesm')
            );
            const origDateEl = Array.from(titleContainer.querySelectorAll('.css-knzesm')).find(
                el => !el.closest('.tariff-header-wrapper')
            );

            // Скрываем нативный зелёный бейдж КД / ПВЗ (_badge_1xjlt_26) с !important
            card.querySelectorAll('[class*="_badge_"], .css-urqszi').forEach(nativeBadge => {
                if (!nativeBadge.closest('.tariff-header-wrapper')) {
                    nativeBadge.classList.add('original-badge-hidden');
                    nativeBadge.style.setProperty('display', 'none', 'important');
                }
            });

            let wrapper = titleContainer.querySelector('.tariff-header-wrapper');
            if (!wrapper) {
                wrapper = document.createElement('div');
                wrapper.className = 'tariff-header-wrapper';

                // Важно: НЕ вешаем нативный класс .css-17i8ct5 на наш клон, чтобы избежать конфликтов со стилями скрытия оригинала
                const titleClone = document.createElement('div');
                titleClone.className = 'tts-card-title';

                const badgesRow = document.createElement('div');
                badgesRow.className = 'tts-card-chips-row';

                const dateClone = document.createElement('div');
                dateClone.className = 'tariff-date-moved';

                wrapper.append(titleClone, badgesRow, dateClone);
                titleContainer.appendChild(wrapper);
            }

            // Строго скрываем оригинальный заголовок и дату через !important (устраняет дублирование заголовка)
            if (origTitleEl) {
                origTitleEl.classList.add('original-title-hidden');
                origTitleEl.style.setProperty('display', 'none', 'important');
            }
            if (origDateEl) {
                origDateEl.classList.add('original-date-hidden');
                origDateEl.style.setProperty('display', 'none', 'important');
            }

            const titleNode = wrapper.querySelector('.tts-card-title');
            if (titleNode) {
                const rawDomTitle = origTitleEl ? origTitleEl.textContent.trim() : '';
                const bestTitle = (info?.name && info.name !== 'Без названия') ? info.name : (rawDomTitle || 'Без названия');
                if (bestTitle && (bestTitle !== 'Без названия' || !titleNode.textContent.trim())) {
                    titleNode.textContent = bestTitle;
                }
            }

            const dateNode = wrapper.querySelector('.tariff-date-moved');
            if (dateNode) {
                const rawDomDate = origDateEl ? origDateEl.textContent.trim() : '';
                const bestDate = rawDomDate || info?.dateText || '';
                if (bestDate) {
                    dateNode.textContent = bestDate;
                }
            }
        }

        updateCardBadges(card, info) {
            const badgesRow = card.querySelector('.tts-card-chips-row');
            if (!badgesRow) return;

            badgesRow.innerHTML = '';

            const isCourier = info.type === 'courier';
            const typeBadge = document.createElement('span');
            typeBadge.className = `tts-chip-type ${isCourier ? 'tts-chip-courier' : 'tts-chip-pvz'}`;
            typeBadge.textContent = isCourier ? '🚚 Курьер' : '📦 ПВЗ';
            badgesRow.appendChild(typeBadge);

            // Если это курьерский тариф и детальные данные ещё не прогружены — выводим пульсирующий бейдж загрузки вместо фиктивных данных
            if (isCourier && !info.isLoaded && !this.apiDataLoaded) {
                const loadingBadge = document.createElement('span');
                loadingBadge.className = 'tts-chip tts-chip-loading';
                loadingBadge.innerHTML = '<span class="tts-chip-spinner">⏳</span> Загрузка...';
                badgesRow.appendChild(loadingBadge);
                return;
            }

            if (info.accepting) {
                const isToday = info.accepting === 'today';
                const accBadge = document.createElement('span');
                accBadge.className = `tts-chip-accepting ${isToday ? 'tts-chip-accepting-today' : 'tts-chip-accepting-next'}`;
                accBadge.textContent = isToday ? '⚡ День в день' : '📅 На след. день';
                badgesRow.appendChild(accBadge);
            }

            // Бейдж срока доставки: только если срок строго больше 0 (для ПВЗ или междугородней доставки). 0 дн. не отображаем!
            if (info.days != null && info.days > 0) {
                const daysBadge = document.createElement('span');
                daysBadge.className = 'tts-chip-days';
                daysBadge.textContent = `${info.days} дн.`;
                badgesRow.appendChild(daysBadge);
            }

            if (isCourier && Array.isArray(info.sales) && info.sales.length > 0) {
                const salesConfig = {
                    product: { label: 'Исправный', cls: 'tts-chip-sale-product' },
                    markdown: { label: 'Уценка', cls: 'tts-chip-sale-markdown' },
                    legal: { label: 'Юрлица', cls: 'tts-chip-sale-legal' },
                    service: { label: 'Сервис', cls: 'tts-chip-sale-service' }
                };
                info.sales.forEach(s => {
                    const cfg = salesConfig[s];
                    if (cfg) {
                        const sb = document.createElement('span');
                        sb.className = `tts-chip-sale ${cfg.cls}`;
                        sb.textContent = cfg.label;
                        badgesRow.appendChild(sb);
                    }
                });
            }
        }

        // ==========================================
        // ИНИЦИАЛИЗАЦИЯ И МАКЕТ СТРАНИЦЫ
        // ==========================================

        startInitialization() {
            if (window.__tariffCleanDOMMode) return;
            let attempts = 0;
            const check = () => {
                if (window.__tariffCleanDOMMode || this.initialized || !window.location.href.includes('/tariffs/')) return;
                
                const container = document.querySelector('.css-1fttcpj');
                const hasCards = container && container.querySelectorAll('.e1wi2kqa9, .css-nr5n4g, .css-15ttl8p').length > 0;

                if (hasCards) {
                    this.assembleCustomization();
                } else if (attempts < 50) { 
                    attempts++;
                    setTimeout(check, 200);
                }
            };
            check();
        }

        setupInterceptors() {
            if (window.__tariffInterceptorsSetup) return;
            window.__tariffInterceptorsSetup = true;

            const self = this;
            let lastUrl = window.location.href;

            const handleNavigation = (newUrl = window.location.href) => {
                const wasInsideSingleTariff = /\/tariffs\/[0-9a-f-]{36}\/[0-9a-f-]{36}/i.test(lastUrl);
                const isOrgTariffsList = /\/tariffs\/[0-9a-f-]{36}\/?$/i.test(newUrl);

                if (wasInsideSingleTariff && isOrgTariffsList) {
                    console.log('[TariffCustomizer] Возврат из редактора тарифа в список — сбрасываем кэш');
                    self.invalidateCache();
                    self.apiDataLoaded = false;
                }
                lastUrl = newUrl;

                if (!newUrl.includes('/tariffs/')) {
                    if (self.initialized) self.restoreOriginalDOM();
                } else {
                    if (self.initialized) self.restoreOriginalDOM();
                    setTimeout(() => {
                        self.startInitialization();
                        self.loadApiData(wasInsideSingleTariff && isOrgTariffsList);
                    }, 300);
                }
            };

            // Перехват сетевых запросов сохранения/изменения тарифов для автосброса кэша
            if (!window.__tariffFetchIntercepted && window.fetch) {
                window.__tariffFetchIntercepted = true;
                const origFetch = window.fetch;
                window.fetch = async function(...args) {
                    const response = await origFetch.apply(this, args);
                    try {
                        const url = typeof args[0] === 'string' ? args[0] : (args[0]?.url || '');
                        const options = args[1] || {};
                        const method = (options.method || (typeof args[0] === 'object' && args[0]?.method) || 'GET').toUpperCase();
                        
                        if (url.includes('/api/tariff/') && (method === 'POST' || method === 'PUT')) {
                            const isReadOnly = url.includes('getOrganization') || url.includes('openTariff') || url.includes('getTariff');
                            if (!isReadOnly && response && response.ok) {
                                console.log('[TariffCustomizer] Обнаружено сохранение тарифа через API:', url);
                                self.invalidateCache();
                                setTimeout(() => {
                                    self.loadApiData(true);
                                }, 600);
                            }
                        }
                    } catch (_) {}
                    return response;
                };
            }

            document.addEventListener('mousedown', (e) => {
                const isTabBtn = e.target.closest('.css-1h3gid1 button, ._transientButton_o6g7k_1, .css-uko6ox button');
                if (isTabBtn && this.initialized) {
                    this.restoreOriginalDOM();
                    setTimeout(() => {
                        this.startInitialization();
                        this.loadApiData();
                    }, 250);
                }
            }, true);

            window.addEventListener('popstate', () => {
                handleNavigation(window.location.href);
            }, true);

            window.addEventListener('spa-route-changed', (e) => {
                handleNavigation(e.detail || window.location.href);
            });

            if (!window.originalPushState) window.originalPushState = history.pushState;
            history.pushState = function() {
                const res = window.originalPushState.apply(this, arguments);
                handleNavigation(window.location.href);
                return res;
            };
            
            if (!window.originalReplaceState) window.originalReplaceState = history.replaceState;
            history.replaceState = function() {
                const res = window.originalReplaceState.apply(this, arguments);
                handleNavigation(window.location.href);
                return res;
            };
        }

        restoreOriginalDOM() {
            this.isUpdating = true;
            const layouts = document.querySelectorAll('.tariff-layout');
            
            layouts.forEach(layout => {
                const parent = layout.parentElement;
                if (!parent) return;
                
                const cards = Array.from(layout.querySelectorAll('.css-nr5n4g, .e1wi2kqa9, .css-15ttl8p, .tts-tariff-card'));
                cards.forEach(card => {
                    const pin = card.querySelector('.tariff-pin-btn'); if (pin) pin.remove();
                    const drag = card.querySelector('.tariff-drag-handle'); if (drag) drag.remove();

                    const titleContainer = card.querySelector('.css-qv45v3');
                    if (titleContainer) {
                        const wrapper = titleContainer.querySelector('.tariff-header-wrapper');
                        if (wrapper) wrapper.remove();
                        titleContainer.querySelectorAll('.original-title-hidden, .css-17i8ct5').forEach(el => {
                            el.classList.remove('original-title-hidden');
                            el.removeAttribute('style');
                        });
                        titleContainer.querySelectorAll('.original-date-hidden, .css-knzesm').forEach(el => {
                            el.classList.remove('original-date-hidden');
                            el.removeAttribute('style');
                        });
                        titleContainer.removeAttribute('style');
                        if (titleContainer.parentElement && titleContainer.parentElement !== card) {
                            titleContainer.parentElement.removeAttribute('style');
                        }
                    }

                    card.querySelectorAll('.original-badge-hidden, [class*="_badge_"], .css-urqszi').forEach(b => {
                        b.classList.remove('original-badge-hidden');
                        b.style.removeProperty('display');
                    });

                    const buttonContainer = this.getButtonContainer(card);
                    if (buttonContainer) {
                        buttonContainer.classList.remove('tts-card-actions');
                        buttonContainer.removeAttribute('style');

                        Array.from(buttonContainer.children).forEach(btn => {
                            btn.classList.remove('tts-native-action-btn');
                            btn.removeAttribute('style');
                            btn.querySelectorAll('*').forEach(child => child.removeAttribute('style'));
                        });
                    }

                    card.removeAttribute('draggable');
                    card.classList.remove('dragging', 'tts-tariff-card', 'tts-card-hidden');
                    card.removeAttribute('style');
                    delete card._ttsCardInfo;

                    try { parent.appendChild(card); } catch (_) {}
                });
                layout.remove();
            });

            const globalMenu = document.getElementById('tariff-global-menu');
            if (globalMenu) globalMenu.style.display = 'none';

            this.initialized = false;
            this.isUpdating = false;
        }

        isExportPauseActive() {
            return window.__tariffCleanDOMMode === true || window.__tariffExportPauseCustomizer === true || localStorage.getItem('tariff_export_pause_customizer') === '1';
        }

        setupSmartObserver() {
            const observer = new MutationObserver((mutations) => {
                if (this.isUpdating || this.isExportPauseActive() || !window.location.href.includes('/tariffs/')) return;
                
                let hasNewCards = false;
                let hasTextUpdates = false;

                for (const m of mutations) {
                    if (m.addedNodes.length > 0) {
                        for (const node of m.addedNodes) {
                            if (node.nodeType === 1) {
                                if (node.classList?.contains('e1wi2kqa9') || 
                                    node.classList?.contains('css-nr5n4g') || 
                                    node.classList?.contains('css-15ttl8p') || 
                                    node.classList?.contains('css-1fttcpj') ||
                                    (node.querySelector && node.querySelector('.css-1fttcpj, .e1wi2kqa9, .css-nr5n4g, .css-15ttl8p'))) {
                                    hasNewCards = true; 
                                    break;
                                }
                                if (node.classList?.contains('css-17i8ct5') || node.classList?.contains('css-knzesm') || node.classList?.contains('css-qv45v3')) {
                                    hasTextUpdates = true;
                                }
                            } else if (node.nodeType === 3 && m.target?.parentElement?.closest?.('.tts-tariff-card')) {
                                hasTextUpdates = true;
                            }
                        }
                    }
                    if (hasNewCards) break;
                }
                
                if (hasNewCards) {
                    clearTimeout(this.assemblyTimeout);
                    this.assemblyTimeout = setTimeout(() => {
                        this.assembleCustomization();
                    }, 100); 
                } else if (hasTextUpdates && this.initialized) {
                    clearTimeout(this.assemblyTimeout);
                    this.assemblyTimeout = setTimeout(() => {
                        this.refreshAllCardsWithApiData();
                    }, 100);
                }
            });
            observer.observe(document.body, { childList: true, subtree: true, characterData: true });
        }

        assembleCustomization() {
            if (this.isExportPauseActive() || this.isUpdating || !window.location.href.includes('/tariffs/')) return;
            
            const container = document.querySelector('.css-1fttcpj');
            if (!container) return;

            const allCandidates = this.getAllCardElements(container);
            const rawCards = allCandidates.filter(el => !el.closest('.tariff-layout'));
            if (rawCards.length === 0) return;

            this.isUpdating = true;

            // Мгновенная синхронная загрузка из localStorage (0 мс) до того, как карточки получат бейджи
            const orgId = this.getOrgId();
            if (orgId && (!this.apiDataLoaded || this.apiTariffsById.size === 0)) {
                try {
                    const localStr = localStorage.getItem(`tts_cache_${orgId}`);
                    if (localStr) {
                        const parsed = JSON.parse(localStr);
                        if (parsed && Array.isArray(parsed.tariffs) && parsed.tariffs.length > 0 && this.isCacheComplete(parsed.tariffs)) {
                            this.indexApiTariffs(parsed.tariffs);
                            this.apiDataLoaded = true;
                            this.currentOrgId = orgId;
                        }
                    }
                } catch (_) {}
            }

            let layout = container.querySelector('.tariff-layout');
            if (!layout) layout = this.createColumnsLayout(container);

            rawCards.forEach(card => {
                this.enhanceCard(card);
                this.placeCard(card, layout);
            });
            
            this.sortAllColumns(layout);
            this.updateColumnsEmptyState(layout);
            this.updateAllPinButtons(layout); 
            this.applyFilters();
            
            this.initialized = true;
            this.isUpdating = false;
            this.forceResizeText();
            
            setTimeout(() => {
                this.refreshAllCardsWithApiData();
            }, 200);

            if (this.apiTariffsById.size === 0) {
                this.loadApiData();
            }
            
            if (rawCards.length > 10) {
                this.showNotification('✨ Кастомизация собрана', 'success');
            }
        }

        createColumnsLayout(container) {
            const layout = document.createElement('div');
            layout.className = 'tariff-layout';
            
            const topColumns = document.createElement('div');
            topColumns.className = 'tariff-top-columns';
            const favCol = document.createElement('div'); favCol.className = 'tariff-column favorite-column'; favCol.id = 'favorite-column';
            const vipCol = document.createElement('div'); vipCol.className = 'tariff-column vip-column'; vipCol.id = 'vip-column';
            const supCol = document.createElement('div'); supCol.className = 'tariff-column super-column'; supCol.id = 'super-column';
            topColumns.append(favCol, vipCol, supCol);
            
            const filterToolbar = this.createFilterToolbar();

            const bottomColumns = document.createElement('div');
            bottomColumns.className = 'tariff-bottom-columns';
            const mainCol = document.createElement('div');
            mainCol.className = 'tariff-column main-column';
            mainCol.id = 'main-column';
            bottomColumns.appendChild(mainCol);
            
            layout.append(topColumns, filterToolbar, bottomColumns);
            container.insertBefore(layout, container.firstChild);
            
            this.setupColumnsDragDrop(layout);
            return layout;
        }

        createFilterToolbar() {
            const tb = document.createElement('div');
            tb.id = 'tts-courier-filter-toolbar';
            tb.className = 'tts-filter-toolbar';

            tb.innerHTML = `
                <!-- Строка 1: Прием заявок + Поиск -->
                <div class="tts-filter-row">
                    <div class="tts-filter-group" id="tts-accepting-filters">
                        <span class="tts-filter-label">Прием заявок:</span>
                        <button type="button" class="tts-filter-pill ${this.filterAccepting === 'all' ? 'active' : ''}" data-acc="all" id="tts-fa-all">
                            Любой
                        </button>
                        <button type="button" class="tts-filter-pill ${this.filterAccepting === 'today' ? 'active' : ''}" data-acc="today" id="tts-fa-today" title="Только прием заявок в день оформления">
                            ⚡ В день оформления
                        </button>
                        <button type="button" class="tts-filter-pill ${this.filterAccepting === 'next' ? 'active' : ''}" data-acc="next" id="tts-fa-next" title="Только прием заявок на следующий день">
                            📅 На следующий день
                        </button>
                    </div>

                    <div class="tts-filter-search-box">
                        <span class="tts-filter-search-icon">🔍</span>
                        <input type="text" id="tts-tariff-search" class="tts-filter-search-input" placeholder="Поиск города, направления..." value="${this.escapeHtml(this.filterSearch || '')}">
                    </div>
                </div>

                <!-- Строка 2: Вид продажи + Сброс и счетчик -->
                <div class="tts-filter-row tts-filter-row-sub">
                    <div class="tts-filter-group" id="tts-sale-filters">
                        <span class="tts-filter-label">Допустимый к оформлению вид продажи:</span>
                        
                        <label class="tts-filter-checkbox-label ${this.filterSales.has('product') ? 'checked' : ''}" id="tts-lbl-sale-product">
                            <input type="checkbox" id="tts-cb-sale-product" data-sale="product" ${this.filterSales.has('product') ? 'checked' : ''}>
                            <span>Исправный товар</span>
                        </label>

                        <label class="tts-filter-checkbox-label ${this.filterSales.has('markdown') ? 'checked' : ''}" id="tts-lbl-sale-markdown">
                            <input type="checkbox" id="tts-cb-sale-markdown" data-sale="markdown" ${this.filterSales.has('markdown') ? 'checked' : ''}>
                            <span>Уцененный товар</span>
                        </label>

                        <label class="tts-filter-checkbox-label ${this.filterSales.has('legal') ? 'checked' : ''}" id="tts-lbl-sale-legal">
                            <input type="checkbox" id="tts-cb-sale-legal" data-sale="legal" ${this.filterSales.has('legal') ? 'checked' : ''}>
                            <span>Юридические лица</span>
                        </label>

                        <label class="tts-filter-checkbox-label ${this.filterSales.has('service') ? 'checked' : ''}" id="tts-lbl-sale-service">
                            <input type="checkbox" id="tts-cb-sale-service" data-sale="service" ${this.filterSales.has('service') ? 'checked' : ''}>
                            <span>Сервисный центр</span>
                        </label>
                    </div>

                    <div class="tts-filter-group" style="margin-left: auto;">
                        <span class="tts-filter-stats" id="tts-filter-stats">Отображено: <b>0 из 0</b> тарифов</span>
                        <button type="button" class="tts-filter-refresh-cache-btn" id="tts-filter-refresh-cache" title="Заново запросить параметры тарифов из API и обновить кэш">
                            🔄 Обновить кэш
                        </button>
                        <button type="button" class="tts-filter-reset-btn" id="tts-filter-reset" title="Сбросить все выбранные фильтры">
                            Сбросить фильтры ✕
                        </button>
                    </div>
                </div>
            `;

            this.bindFilterEvents(tb);
            return tb;
        }

        bindFilterEvents(tb) {
            const searchInput = tb.querySelector('#tts-tariff-search');
            if (searchInput) {
                searchInput.addEventListener('input', (e) => {
                    this.filterSearch = e.target.value.trim().toLowerCase();
                    this.applyFilters();
                });
            }

            const accButtons = tb.querySelectorAll('#tts-accepting-filters .tts-filter-pill');
            accButtons.forEach(btn => {
                btn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const a = btn.dataset.acc;
                    if (this.filterAccepting === a) return;
                    this.filterAccepting = a;
                    accButtons.forEach(b => b.classList.toggle('active', b.dataset.acc === a));
                    this.applyFilters();
                });
            });

            const saleCheckboxes = tb.querySelectorAll('#tts-sale-filters input[type="checkbox"]');
            saleCheckboxes.forEach(cb => {
                cb.addEventListener('change', () => {
                    const saleKey = cb.dataset.sale;
                    const lbl = cb.closest('.tts-filter-checkbox-label');
                    if (cb.checked) {
                        this.filterSales.add(saleKey);
                        if (lbl) lbl.classList.add('checked');
                    } else {
                        this.filterSales.delete(saleKey);
                        if (lbl) lbl.classList.remove('checked');
                    }
                    this.applyFilters();
                });
            });

            const refreshCacheBtn = tb.querySelector('#tts-filter-refresh-cache');
            if (refreshCacheBtn) {
                refreshCacheBtn.addEventListener('click', async (e) => {
                    e.stopPropagation();
                    refreshCacheBtn.disabled = true;
                    refreshCacheBtn.innerHTML = '⏳ Обновление...';
                    try {
                        await this.invalidateCache();
                        await this.loadApiData(true);
                    } finally {
                        refreshCacheBtn.disabled = false;
                        refreshCacheBtn.innerHTML = '🔄 Обновить кэш';
                    }
                });
            }

            const resetBtn = tb.querySelector('#tts-filter-reset');
            if (resetBtn) {
                resetBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this.resetFilters();
                });
            }
        }

        resetFilters() {
            this.filterType = 'all';
            this.filterAccepting = 'all';
            this.filterSales.clear();
            this.filterSearch = '';

            const tb = document.getElementById('tts-courier-filter-toolbar');
            if (tb) {
                const searchInput = tb.querySelector('#tts-tariff-search');
                if (searchInput) searchInput.value = '';

                tb.querySelectorAll('#tts-accepting-filters .tts-filter-pill').forEach(b => {
                    b.classList.toggle('active', b.dataset.acc === 'all');
                });

                tb.querySelectorAll('#tts-sale-filters input[type="checkbox"]').forEach(cb => {
                    cb.checked = false;
                    const lbl = cb.closest('.tts-filter-checkbox-label');
                    if (lbl) lbl.classList.remove('checked');
                });
            }

            this.applyFilters();
        }

        applyFilters() {
            const layout = document.querySelector('.tariff-layout');
            if (!layout) return;

            const mainCol = layout.querySelector('#main-column');
            if (!mainCol) return;

            const mainCards = this.getAllCardElements(mainCol);
            const searchNeedle = (this.filterSearch || '').trim().toLowerCase();

            let visibleMainCount = 0;
            mainCards.forEach(card => {
                const info = this.getCardInfo(card);
                let match = true;

                if (match && this.filterAccepting !== 'all') {
                    if (info.accepting !== this.filterAccepting) {
                        match = false;
                    }
                }

                if (match && this.filterSales.size > 0) {
                    const hasMatch = Array.from(this.filterSales).some(s => info.sales.includes(s));
                    if (!hasMatch) match = false;
                }

                if (match && searchNeedle) {
                    const nameLower = (info.name || '').toLowerCase();
                    const cardText = (card.textContent || '').toLowerCase();
                    if (!nameLower.includes(searchNeedle) && !cardText.includes(searchNeedle)) {
                        match = false;
                    }
                }

                if (match) {
                    card.classList.remove('tts-card-hidden');
                    card.style.setProperty('display', 'flex', 'important');
                    visibleMainCount++;
                } else {
                    card.classList.add('tts-card-hidden');
                    card.style.setProperty('display', 'none', 'important');
                }
            });

            let emptyMsg = mainCol.querySelector('.tts-empty-results');
            if (visibleMainCount === 0 && mainCards.length > 0) {
                if (!emptyMsg) {
                    emptyMsg = document.createElement('div');
                    emptyMsg.className = 'tts-empty-results';
                    emptyMsg.innerHTML = '🔍 Нет тарифов, соответствующих выбранным фильтрам.<br><span style="font-size: 11px; color: #94a3b8; margin-top: 4px; display: inline-block;">Попробуйте изменить параметры фильтрации или нажать «Сбросить фильтры»</span>';
                    mainCol.appendChild(emptyMsg);
                } else {
                    emptyMsg.style.display = 'block';
                }
            } else if (emptyMsg) {
                emptyMsg.style.display = 'none';
            }

            const tb = document.getElementById('tts-courier-filter-toolbar');
            if (tb) {
                const statsEl = tb.querySelector('#tts-filter-stats');
                if (statsEl) {
                    statsEl.innerHTML = `Отображено: <b>${visibleMainCount}</b> из <b>${mainCards.length}</b> тарифов`;
                }
            }
        }

        getButtonContainer(card) {
            if (!card) return null;
            const existing = card.querySelector('.tts-card-actions, .css-1yydxi7');
            if (existing) return existing;
            
            const buttons = card.querySelectorAll('button, a, [class*="icomoon-icon"]');
            for (const btn of buttons) {
                if (!btn.classList.contains('tts-filter-pill') && 
                    !btn.classList.contains('tariff-pin-btn') && 
                    !btn.classList.contains('tariff-drag-handle') &&
                    !btn.classList.contains('tts-cfg-detail-btn') &&
                    !btn.closest('.tariff-header-wrapper') &&
                    !btn.closest('.css-qv45v3')) {
                    const parent = btn.closest('.css-1yydxi7, .tts-card-actions') || btn.parentElement;
                    if (parent && parent !== card) {
                        return parent;
                    }
                }
            }
            
            const titleContainer = card.querySelector('.css-qv45v3');
            if (card.lastElementChild && 
                card.lastElementChild !== titleContainer && 
                card.lastElementChild !== card.firstElementChild) {
                return card.lastElementChild;
            }
            return null;
        }

        getCardInfo(card) {
            if (card._ttsCardInfo && card._ttsCardInfo.name && card._ttsCardInfo.name !== 'Без названия') {
                return card._ttsCardInfo;
            }

            const fiberTariff = this.extractFiberData(card);

            const origTitleEl = Array.from(card.querySelectorAll('.css-17i8ct5')).find(el => !el.closest('.tariff-header-wrapper'));
            const clonedTitleEl = card.querySelector('.tariff-header-wrapper .tts-card-title');
            let titleText = (origTitleEl?.textContent || clonedTitleEl?.textContent || '').trim();
            if (titleText === 'Без названия' || titleText === 'Тариф') titleText = '';

            if (!titleText && fiberTariff?.name) {
                titleText = String(fiberTariff.name).trim();
            }

            const origDateEl = Array.from(card.querySelectorAll('.css-knzesm')).find(el => !el.closest('.tariff-header-wrapper'));
            const clonedDateEl = card.querySelector('.tariff-header-wrapper .tariff-date-moved');
            let dateText = (origDateEl?.textContent || clonedDateEl?.textContent || '').trim();

            const titleLower = titleText.toLowerCase();
            const titleClean = titleLower.replace(/\s+/g, ' ');

            let tariffId = card.dataset.tariffUuid || fiberTariff?.id || fiberTariff?.uuid || fiberTariff?.tariffId || null;
            if (!tariffId) {
                const links = card.querySelectorAll('a[href], button[data-tariff-id], [data-tariff-uuid]');
                for (const el of links) {
                    const href = el.getAttribute('href') || el.dataset.tariffId || el.dataset.tariffUuid || '';
                    const m = href.match(/\/tariffs\/[0-9a-f-]{36}\/([0-9a-f-]{36})/i) ||
                              href.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
                    if (m) {
                        tariffId = m[1].toLowerCase();
                        break;
                    }
                }
            }
            if (tariffId) {
                tariffId = String(tariffId).toLowerCase();
                card.dataset.tariffUuid = tariffId;
            }

            let apiTariff = null;
            if (tariffId && this.apiTariffsById.has(tariffId)) {
                apiTariff = this.apiTariffsById.get(tariffId);
            } else if (titleClean && this.apiTariffsByName.has(titleClean)) {
                apiTariff = this.apiTariffsByName.get(titleClean);
                if (apiTariff?.id) card.dataset.tariffUuid = apiTariff.id;
            } else if (titleLower && this.apiTariffsByName.has(titleLower)) {
                apiTariff = this.apiTariffsByName.get(titleLower);
                if (apiTariff?.id) card.dataset.tariffUuid = apiTariff.id;
            }

            if (!dateText) {
                dateText = apiTariff?.dateText || this.formatValidityText(fiberTariff) || '';
            }

            let type = 'courier';
            if (apiTariff) {
                type = apiTariff.type;
            } else if (fiberTariff && (fiberTariff.tariffType != null || fiberTariff.type != null)) {
                const rawType = fiberTariff.tariffType != null ? fiberTariff.tariffType : fiberTariff.type;
                type = (Number(rawType) === 2 || /пвз|pvz|самовывоз/i.test(fiberTariff.name || titleText)) ? 'pvz' : 'courier';
            } else {
                const nativeBadgeEl = card.querySelector('[class*="_badge_"], .css-urqszi');
                const badgeText = (nativeBadgeEl ? nativeBadgeEl.textContent : '').trim().toLowerCase();
                if (badgeText.includes('пвз') || badgeText.includes('pvz') || badgeText.includes('самовывоз')) {
                    type = 'pvz';
                } else if (badgeText.includes('кд') || badgeText.includes('курьер')) {
                    type = 'courier';
                } else {
                    type = /пвз|pvz|самовывоз/i.test(titleLower) ? 'pvz' : 'courier';
                }
            }

            const isCourier = type === 'courier';
            const isLoaded = !isCourier || Boolean(
                (apiTariff && apiTariff.isDetailsLoaded) ||
                (fiberTariff && (fiberTariff.acceptance || fiberTariff.saleTypes))
            );

            let accepting = null;
            if (!isCourier) {
                accepting = 'today';
            } else if (isLoaded) {
                if (apiTariff?.accepting) {
                    accepting = apiTariff.accepting;
                } else if (fiberTariff?.acceptingDate != null) {
                    accepting = Number(fiberTariff.acceptingDate) >= 2 ? 'next' : 'today';
                } else if (fiberTariff?.acceptance) {
                    accepting = (fiberTariff.acceptance.nextDay && !fiberTariff.acceptance.sameDay) ? 'next' : 'today';
                } else if (/на\s+след/i.test(titleLower)) {
                    accepting = 'next';
                } else {
                    accepting = 'today';
                }
            }

            let sales = [];
            if (!isCourier) {
                sales = ['product'];
            } else if (isLoaded) {
                if (apiTariff?.sales && apiTariff.sales.length > 0) {
                    sales = [...apiTariff.sales];
                } else {
                    sales = this.resolveSalesList(fiberTariff, titleText, 1);
                }
            }

            let days = apiTariff?.days != null && apiTariff.days > 0 ? apiTariff.days : null;
            if (days === null && fiberTariff) {
                const rawDays = fiberTariff.deliveryTime != null ? fiberTariff.deliveryTime : (fiberTariff.pvzParams?.deliveryTime);
                if (rawDays != null && !isNaN(Number(rawDays))) {
                    const parsedDays = Number(rawDays);
                    if (parsedDays > 0) days = parsedDays;
                }
            }
            if (days === null) {
                const dayMatch = titleLower.match(/(\d+)\s*(д|дн|дня|дней|day|days)\b/i);
                if (dayMatch) {
                    const parsedDays = parseInt(dayMatch[1], 10);
                    if (parsedDays > 0) days = parsedDays;
                }
            }

            const finalName = apiTariff?.name || titleText || 'Без названия';
            const info = {
                id: tariffId || apiTariff?.id,
                name: finalName,
                dateText,
                type,
                isLoaded,
                accepting,
                sales,
                days
            };
            card._ttsCardInfo = info;
            return info;
        }

        placeCard(card, layout) {
            const cardId = this.getCardId(card);
            let targetColumn;
            
            if (this.favoriteTariffs.has(cardId)) targetColumn = layout.querySelector('.favorite-column');
            else if (this.vipTariffs.has(cardId)) targetColumn = layout.querySelector('.vip-column');
            else if (this.superTariffs.has(cardId)) targetColumn = layout.querySelector('.super-column');
            else targetColumn = layout.querySelector('.main-column');
            
            if (targetColumn) targetColumn.appendChild(card);
        }

        enhanceCard(card) {
            const info = this.getCardInfo(card);
            const id = this.getCardId(card);
            
            card.classList.add('tts-tariff-card');
            card.style.setProperty('display', 'flex', 'important');
            card.style.setProperty('flex-direction', 'column', 'important');
            card.style.setProperty('align-items', 'stretch', 'important');
            card.style.setProperty('justify-content', 'space-between', 'important');
            card.style.setProperty('box-sizing', 'border-box', 'important');
            card.style.setProperty('overflow', 'hidden', 'important');
            card.style.setProperty('width', '100%', 'important');
            card.style.setProperty('max-width', '100%', 'important');
            card.style.setProperty('min-width', '0', 'important');
            card.style.setProperty('min-height', '128px', 'important');
            card.style.setProperty('height', 'auto', 'important');
            card.style.setProperty('max-height', 'none', 'important');
            card.style.setProperty('padding', '12px 14px 10px 14px', 'important');
            card.style.setProperty('position', 'relative', 'important');

            this.ensureCardHeaderContent(card, info);
            this.updateCardBadges(card, info);

            const buttonContainer = this.getButtonContainer(card);
            if (buttonContainer) {
                if (buttonContainer.parentElement !== card) {
                    card.appendChild(buttonContainer);
                }
                buttonContainer.classList.add('tts-card-actions');

                if (!buttonContainer.querySelector('.tariff-pin-btn')) this.createPinButton(card, id);
                if (!buttonContainer.querySelector('.tariff-drag-handle')) this.createDragHandle(card, id);

                this.styleActionButtons(buttonContainer);
            }
        }

        styleActionButtons(buttonContainer) {
            buttonContainer.style.setProperty('width', '100%', 'important');
            buttonContainer.style.setProperty('max-width', '100%', 'important');
            buttonContainer.style.setProperty('min-width', '0', 'important');
            buttonContainer.style.setProperty('height', 'auto', 'important');
            buttonContainer.style.setProperty('min-height', '28px', 'important');
            buttonContainer.style.setProperty('flex-shrink', '0', 'important');
            buttonContainer.style.setProperty('box-sizing', 'border-box', 'important');
            buttonContainer.style.setProperty('margin', '8px 0 0 0', 'important');
            buttonContainer.style.setProperty('padding', '6px 0 0 0', 'important');
            buttonContainer.style.setProperty('border-top', '1px solid #f1f5f9', 'important');
            buttonContainer.style.setProperty('display', 'flex', 'important');
            buttonContainer.style.setProperty('flex-direction', 'row', 'important');
            buttonContainer.style.setProperty('flex-wrap', 'nowrap', 'important');
            buttonContainer.style.setProperty('align-items', 'center', 'important');
            buttonContainer.style.setProperty('justify-content', 'flex-end', 'important');
            buttonContainer.style.setProperty('gap', '5px', 'important');
            buttonContainer.style.setProperty('visibility', 'visible', 'important');
            buttonContainer.style.setProperty('opacity', '1', 'important');
            buttonContainer.style.setProperty('overflow', 'visible', 'important');
            buttonContainer.style.setProperty('position', 'static', 'important');

            Array.from(buttonContainer.children).forEach(btn => {
                const isCustom = btn.classList.contains('tariff-pin-btn') || btn.classList.contains('tariff-drag-handle');
                if (!isCustom) {
                    btn.classList.add('tts-native-action-btn');
                }

                btn.style.setProperty('width', '24px', 'important');
                btn.style.setProperty('height', '24px', 'important');
                btn.style.setProperty('min-width', '24px', 'important');
                btn.style.setProperty('min-height', '24px', 'important');
                btn.style.setProperty('max-width', '24px', 'important');
                btn.style.setProperty('max-height', '24px', 'important');
                btn.style.setProperty('padding', '0', 'important');
                btn.style.setProperty('gap', '0', 'important');
                btn.style.setProperty('border-radius', '6px', 'important');
                btn.style.setProperty('box-sizing', 'border-box', 'important');
                btn.style.setProperty('display', 'inline-flex', 'important');
                btn.style.setProperty('align-items', 'center', 'important');
                btn.style.setProperty('justify-content', 'center', 'important');
                btn.style.setProperty('flex-shrink', '0', 'important');
                btn.style.setProperty('font-size', '12px', 'important');
                btn.style.setProperty('line-height', '1', 'important');
                btn.style.setProperty('visibility', 'visible', 'important');
                btn.style.setProperty('opacity', '1', 'important');
                btn.style.setProperty('overflow', 'hidden', 'important');

                if (btn.classList.contains('tariff-drag-handle')) {
                    btn.style.setProperty('margin', '0 auto 0 0', 'important');
                } else {
                    btn.style.setProperty('margin', '0', 'important');
                }

                if (!isCustom) {
                    // Внутри нативных кнопок DNS: <span class="_icon_9vx7t_1 ..."> и пустой <div></div>
                    Array.from(btn.children).forEach(inner => {
                        const isIcon = inner.classList.contains('icon') ||
                                       inner.className.includes('_icon_') ||
                                       inner.className.includes('fa-') ||
                                       inner.className.includes('icomoon');
                        if (!isIcon && !inner.textContent.trim() && !inner.querySelector('svg')) {
                            // Прячем пустой соседний div, чтобы иконка стояла строго по центру кнопки
                            inner.style.setProperty('display', 'none', 'important');
                            return;
                        }
                        inner.style.setProperty('font-size', '12px', 'important');
                        inner.style.setProperty('line-height', '1', 'important');
                        inner.style.setProperty('width', '14px', 'important');
                        inner.style.setProperty('height', '14px', 'important');
                        inner.style.setProperty('min-width', '0', 'important');
                        inner.style.setProperty('min-height', '0', 'important');
                        inner.style.setProperty('padding', '0', 'important');
                        inner.style.setProperty('margin', '0', 'important');
                        inner.style.setProperty('background', 'transparent', 'important');
                        inner.style.setProperty('display', 'inline-flex', 'important');
                        inner.style.setProperty('align-items', 'center', 'important');
                        inner.style.setProperty('justify-content', 'center', 'important');
                    });
                }

                btn.querySelectorAll('svg').forEach(svg => {
                    if (!svg.getAttribute('viewBox')) {
                        const w = parseFloat(svg.getAttribute('width')) || 24;
                        const h = parseFloat(svg.getAttribute('height')) || 24;
                        svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
                    }
                    svg.style.setProperty('width', '12px', 'important');
                    svg.style.setProperty('height', '12px', 'important');
                    svg.style.setProperty('min-width', '12px', 'important');
                    svg.style.setProperty('min-height', '12px', 'important');
                    svg.style.setProperty('max-width', '12px', 'important');
                    svg.style.setProperty('max-height', '12px', 'important');
                    svg.style.setProperty('flex-shrink', '0', 'important');
                    svg.style.setProperty('display', 'block', 'important');
                    svg.style.setProperty('margin', '0', 'important');
                });
            });
        }

        sortAllColumns(layout) {
            layout.querySelectorAll('.tariff-column').forEach(column => {
                const cards = Array.from(column.children).filter(el => 
                    el.classList.contains('tts-tariff-card') || 
                    el.classList.contains('css-nr5n4g') || 
                    el.classList.contains('e1wi2kqa9') || 
                    el.classList.contains('css-15ttl8p')
                );
                if (cards.length > 1) {
                    cards.sort((a, b) => (this.tariffPositions[this.getCardId(a)] ?? 999999) - (this.tariffPositions[this.getCardId(b)] ?? 999999))
                         .forEach(card => column.appendChild(card));
                }
            });
        }

        setupColumnsDragDrop(layout) {
            layout.querySelectorAll('.tariff-column').forEach(column => {
                column.addEventListener('dragover', (e) => { 
                    e.preventDefault(); 
                    e.dataTransfer.dropEffect = 'move'; 
                    if (this.draggedItem) column.classList.add('drag-over-column'); 
                });
                column.addEventListener('dragleave', (e) => { 
                    if (e.currentTarget.contains(e.relatedTarget)) return; 
                    column.classList.remove('drag-over-column'); 
                });
                column.addEventListener('drop', (e) => {
                    e.preventDefault(); 
                    column.classList.remove('drag-over-column');
                    if (this.draggedItem) {
                        const targetCard = e.target.closest('.tts-tariff-card, .css-nr5n4g, .e1wi2kqa9, .css-15ttl8p');
                        if (targetCard && targetCard !== this.draggedItem && targetCard.parentNode === column) {
                            this.moveCard(this.draggedItem, column, targetCard);
                        } else {
                            this.moveCard(this.draggedItem, column, null);
                        }
                    }
                });
            });
        }

        moveCard(sourceCard, targetColumn, targetCard = null) {
            this.isUpdating = true;
            const cardId = this.getCardId(sourceCard);
            const currentColumnId = sourceCard.parentElement ? sourceCard.parentElement.id : null;
            const targetColumnId = targetColumn.id;

            if (currentColumnId !== targetColumnId) {
                this.favoriteTariffs.delete(cardId);
                this.vipTariffs.delete(cardId);
                this.superTariffs.delete(cardId);
                
                if (targetColumnId === 'favorite-column') { this.favoriteTariffs.add(cardId); }
                else if (targetColumnId === 'vip-column') { this.vipTariffs.add(cardId); }
                else if (targetColumnId === 'super-column') { this.superTariffs.add(cardId); }
            }

            if (targetCard && targetCard !== sourceCard) {
                const sourceIndex = Array.from(targetColumn.children).indexOf(sourceCard);
                const targetIndex = Array.from(targetColumn.children).indexOf(targetCard);
                
                if (currentColumnId === targetColumnId && sourceIndex < targetIndex && sourceIndex !== -1) {
                    targetColumn.insertBefore(sourceCard, targetCard.nextSibling);
                } else {
                    targetColumn.insertBefore(sourceCard, targetCard);
                }
            } else {
                targetColumn.appendChild(sourceCard); 
            }

            this.saveCurrentPositions();
            
            const layout = targetColumn.closest('.tariff-layout');
            if (layout) {
                this.updateColumnsEmptyState(layout);
                this.updateAllPinButtons(layout);
                this.applyFilters();
            }
            
            this.isUpdating = false;
        }

        updateAllPinButtons(layout) {
            this.getAllCardElements(layout).forEach(card => {
                const cardId = this.getCardId(card);
                const pinBtn = card.querySelector('.tariff-pin-btn');
                if (pinBtn) {
                    let category = 'main';
                    if (this.favoriteTariffs.has(cardId)) category = 'favorite';
                    else if (this.vipTariffs.has(cardId)) category = 'vip';
                    else if (this.superTariffs.has(cardId)) category = 'super';
                    
                    pinBtn.className = `tariff-pin-btn ${category !== 'main' ? `pinned-${category}` : ''}`;
                    pinBtn.title = category !== 'main' ? `В категории: ${category}` : 'Выбрать категорию избранного';
                    const icons = { favorite: '⭐', vip: '💎', super: '🌟', main: '📋' };
                    pinBtn.innerHTML = `<span>${icons[category]}</span>`;
                }
            });
        }

        updateColumnsEmptyState(layout) {
            layout.querySelectorAll('.tariff-column').forEach(col => {
                const hasCards = Array.from(col.children).some(el => 
                    el.classList.contains('tts-tariff-card') || 
                    el.classList.contains('css-nr5n4g') || 
                    el.classList.contains('e1wi2kqa9') || 
                    el.classList.contains('css-15ttl8p')
                );
                if (hasCards) col.classList.remove('empty'); 
                else col.classList.add('empty');
            });
        }

        getCardId(card) {
            if (card.dataset.tariffId) return card.dataset.tariffId;

            const titleElement = card.querySelector('.tts-card-title, .css-17i8ct5');
            if (titleElement && titleElement.textContent.trim() && titleElement.textContent.trim() !== 'Без названия') {
                const tariffName = titleElement.textContent.trim().replace(/[^a-zA-Z0-9а-яА-ЯёЁ]/g, '_').replace(/_+/g, '_').toLowerCase();
                if (tariffName) {
                    card.dataset.tariffId = tariffName;
                    return tariffName;
                }
            }

            if (card.dataset.tariffUuid) {
                card.dataset.tariffId = card.dataset.tariffUuid;
                return card.dataset.tariffId;
            }

            const fiber = this.extractFiberData(card);
            if (fiber && (fiber.name || fiber.id)) {
                const key = String(fiber.name || fiber.id).trim().replace(/[^a-zA-Z0-9а-яА-ЯёЁ]/g, '_').replace(/_+/g, '_').toLowerCase();
                if (key) {
                    card.dataset.tariffId = key;
                    return key;
                }
            }

            const fallbackId = 'tariff_' + Date.now() + '_' + Math.random();
            card.dataset.tariffId = fallbackId; 
            return fallbackId;
        }

        saveCurrentPositions() {
            const allCardsOrdered = [];
            const cols = ['favorite-column', 'vip-column', 'super-column', 'main-column'];
            
            cols.forEach(colId => {
                const col = document.getElementById(colId);
                if (col) {
                    const cards = Array.from(col.children).filter(el => 
                        el.classList.contains('tts-tariff-card') || 
                        el.classList.contains('css-nr5n4g') || 
                        el.classList.contains('e1wi2kqa9') || 
                        el.classList.contains('css-15ttl8p')
                    );
                    allCardsOrdered.push(...cards);
                }
            });
            
            const newPositions = {};
            allCardsOrdered.forEach((card, index) => { newPositions[this.getCardId(card)] = index; });
            this.tariffPositions = newPositions; 
            this.saveSettings();
        }

        saveSettings() {
            localStorage.setItem(this.storageKey, JSON.stringify({ 
                favoriteTariffs: Array.from(this.favoriteTariffs), 
                vipTariffs: Array.from(this.vipTariffs), 
                superTariffs: Array.from(this.superTariffs), 
                tariffPositions: this.tariffPositions, 
                version: '4.0', 
                timestamp: Date.now() 
            }));
        }

        loadSettings() {
            const saved = localStorage.getItem(this.storageKey);
            if (saved) {
                try {
                    const s = JSON.parse(saved);
                    this.favoriteTariffs = new Set(s.favoriteTariffs || []); 
                    this.vipTariffs = new Set(s.vipTariffs || []);
                    this.superTariffs = new Set(s.superTariffs || []); 
                    this.tariffPositions = s.tariffPositions || {};
                } catch (e) { 
                    console.error('Ошибка загрузки настроек тарификатора:', e); 
                }
            }
        }

        createPinButton(card, tariffId) {
            const buttonContainer = this.getButtonContainer(card);
            if (!buttonContainer || buttonContainer.querySelector('.tariff-pin-btn')) return null;
            
            const pinButton = document.createElement('button');
            pinButton.type = 'button';
            pinButton.className = 'tariff-pin-btn';
            pinButton.title = 'Категория избранного';
            
            pinButton.addEventListener('click', (e) => {
                e.stopPropagation(); 
                if (!this.categoryMenu) return;
                this.currentCardForMenu = card; 
                this.currentTariffIdForMenu = tariffId;
                const rect = pinButton.getBoundingClientRect();
                this.categoryMenu.style.display = 'flex'; 
                this.categoryMenu.style.top = `${rect.bottom + 4}px`; 
                this.categoryMenu.style.left = `${rect.left}px`;
            });
            
            buttonContainer.insertBefore(pinButton, buttonContainer.firstChild); 
            return pinButton;
        }
        
        createDragHandle(card, tariffId) {
            const buttonContainer = this.getButtonContainer(card);
            if (!buttonContainer || buttonContainer.querySelector('.tariff-drag-handle')) return null;
            
            const dragHandle = document.createElement('button');
            dragHandle.type = 'button';
            dragHandle.className = 'tariff-drag-handle'; 
            dragHandle.title = 'Зажмите для перетаскивания карточки'; 
            dragHandle.innerHTML = `
                <svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor" aria-hidden="true">
                    <circle cx="5.5" cy="3.5" r="1.25"></circle>
                    <circle cx="10.5" cy="3.5" r="1.25"></circle>
                    <circle cx="5.5" cy="8" r="1.25"></circle>
                    <circle cx="10.5" cy="8" r="1.25"></circle>
                    <circle cx="5.5" cy="12.5" r="1.25"></circle>
                    <circle cx="10.5" cy="12.5" r="1.25"></circle>
                </svg>
            `;
            
            dragHandle.addEventListener('mouseenter', () => card.setAttribute('draggable', 'true'));
            dragHandle.addEventListener('mouseleave', () => card.removeAttribute('draggable'));
            
            card.addEventListener('dragstart', (e) => {
                this.draggedItem = card; 
                e.dataTransfer.effectAllowed = 'move'; 
                e.dataTransfer.setData('text/plain', tariffId);
                setTimeout(() => card.classList.add('dragging'), 0);
            });
            
            card.addEventListener('dragend', () => { 
                card.classList.remove('dragging'); 
                this.draggedItem = null; 
                document.querySelectorAll('.tariff-column').forEach(col => col.classList.remove('drag-over-column')); 
            });
            
            const pinBtn = buttonContainer.querySelector('.tariff-pin-btn');
            if (pinBtn) pinBtn.insertAdjacentElement('afterend', dragHandle); 
            else buttonContainer.insertBefore(dragHandle, buttonContainer.firstChild);
            return dragHandle;
        }
        
        createGlobalMenu() {
            if (this.categoryMenu || document.getElementById('tariff-global-menu')) return;
            this.categoryMenu = document.createElement('div');
            this.categoryMenu.id = 'tariff-global-menu';
            this.categoryMenu.style.cssText = `position: fixed; display: none; flex-direction: column; gap: 4px; background: white; border: 1px solid #cbd5e1; border-radius: 8px; padding: 4px; z-index: 10000; box-shadow: 0 4px 12px rgba(0,0,0,0.15);`;
            
            const categories = [ 
                { id: 'main', name: '📋 Основные', color: '#64748b' }, 
                { id: 'favorite', name: '⭐ Избранные 1', color: '#f59e0b' }, 
                { id: 'vip', name: '💎 Избранные 2', color: '#8b5cf6' }, 
                { id: 'super', name: '🌟 Избранные 3', color: '#ec489a' } 
            ];
            
            categories.forEach(cat => {
                const option = document.createElement('button');
                option.textContent = cat.name;
                option.style.cssText = `padding: 6px 12px; border: none; border-radius: 6px; cursor: pointer; font-size: 12px; background: white; color: ${cat.color}; text-align: left;`;
                option.onmouseenter = () => option.style.background = '#f1f5f9';
                option.onmouseleave = () => option.style.background = 'white';
                option.onclick = (e) => {
                    e.stopPropagation();
                    if (this.currentCardForMenu && this.currentTariffIdForMenu) {
                        const layout = this.currentCardForMenu.closest('.tariff-layout');
                        if (layout) {
                            let targetColId = 'main-column';
                            if (cat.id === 'favorite') targetColId = 'favorite-column';
                            if (cat.id === 'vip') targetColId = 'vip-column';
                            if (cat.id === 'super') targetColId = 'super-column';
                            const targetCol = layout.querySelector('#' + targetColId);
                            if (targetCol) this.moveCard(this.currentCardForMenu, targetCol, null);
                        }
                    }
                    this.categoryMenu.style.display = 'none';
                };
                this.categoryMenu.appendChild(option);
            });
            document.body.appendChild(this.categoryMenu);
            document.addEventListener('click', (e) => { 
                if (this.categoryMenu && this.categoryMenu.style.display === 'flex' && !this.categoryMenu.contains(e.target)) {
                    this.categoryMenu.style.display = 'none'; 
                }
            });
        }

        forceResizeText() {
            this.isUpdating = true;
            const width = window.innerWidth;
            let titleSize = '13px', descSize = '12px', priceSize = '14px', dateSize = '10.5px';
            
            if (width <= 1280) {
                titleSize = '12px'; descSize = '11px'; priceSize = '13.5px'; dateSize = '10px';
            }
            
            const applySize = (elements, size) => {
                if (size) elements.forEach(el => { el.style.setProperty('font-size', size, 'important'); el.style.fontSize = size; });
                else elements.forEach(el => el.style.removeProperty('font-size'));
            };

            applySize(document.querySelectorAll('.tts-card-title'), titleSize);
            applySize(document.querySelectorAll('.css-1qatje8'), descSize);
            applySize(document.querySelectorAll('.css-1kn2u3p'), priceSize);
            applySize(document.querySelectorAll('.tariff-date-moved'), dateSize);
            
            setTimeout(() => { this.isUpdating = false; }, 50);
        }

        escapeHtml(str) {
            if (!str) return '';
            return String(str)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;');
        }

        injectStyles() {
            const oldForce = document.querySelector('#tariff-force-styles');
            if (oldForce) oldForce.remove();
            const oldCustom = document.querySelector('#tariff-customizer-styles');
            if (oldCustom) oldCustom.remove();

            const style = document.createElement('style');
            style.id = 'tariff-customizer-styles';
            style.textContent = `
                @keyframes tariffFadeIn { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: translateY(0); } }
                
                .tariff-layout { 
                    display: flex !important; 
                    flex-direction: column !important; 
                    gap: 16px !important; 
                    width: 100% !important; 
                    height: auto !important;
                    margin-top: 16px !important; 
                    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
                }
                
                .tariff-top-columns, .tariff-bottom-columns { 
                    width: 100% !important; 
                    height: auto !important;
                    box-sizing: border-box !important;
                }

                .tariff-top-columns { 
                    display: flex !important; 
                    flex-direction: row !important;
                    gap: 14px !important; 
                    flex-wrap: nowrap !important; 
                    align-items: stretch !important; 
                }
                
                .tariff-bottom-columns { 
                    display: block !important; 
                    width: 100% !important;
                    height: auto !important;
                }
                
                .tariff-column { 
                    min-width: 0; 
                    box-sizing: border-box !important; 
                    background: #f8fafc; 
                    border-radius: 16px; 
                    padding: 16px; 
                    border: 2px dashed #cbd5e1; 
                    transition: border-color 0.2s ease, background-color 0.2s ease; 
                    position: relative; 
                    height: auto !important;
                    max-height: none !important;
                }
                
                /* flex: 1 1 0 применяется ТОЛЬКО к верхним колонкам избранного (по горизонтали) */
                .tariff-top-columns > .tariff-column {
                    flex: 1 1 0% !important;
                    min-height: 76px;
                    display: grid;
                    grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
                    grid-auto-rows: auto;
                    gap: 10px;
                    align-items: stretch;
                }
                
                .tariff-top-columns > .tariff-column.empty {
                    min-height: 76px !important;
                    display: flex !important;
                    align-items: center;
                    justify-content: center;
                }

                .tariff-column.drag-over-column { 
                    border-color: #3b82f6 !important; 
                    background: #eff6ff !important; 
                }
                
                .tariff-column::before { 
                    position: absolute; 
                    top: -11px; 
                    left: 16px; 
                    color: white; 
                    padding: 3px 10px; 
                    border-radius: 12px; 
                    font-size: 11px; 
                    font-weight: 700; 
                    box-shadow: 0 1px 3px rgba(0,0,0,0.12); 
                    z-index: 2; 
                    letter-spacing: 0.01em;
                }
                
                .tariff-column.empty::after { 
                    position: absolute; 
                    top: 50%; 
                    left: 50%; 
                    transform: translate(-50%, -50%); 
                    color: #94a3b8; 
                    font-size: 12.5px; 
                    text-align: center; 
                    pointer-events: none; 
                    white-space: nowrap; 
                    z-index: 0; 
                    font-weight: 500;
                }
                
                .tariff-column:not(.empty)::after { 
                    display: none !important; 
                }
                
                .favorite-column::before { content: '⭐ Избранные 1'; background: linear-gradient(135deg, #f59e0b, #d97706); }
                .vip-column::before { content: '💎 Избранные 2'; background: linear-gradient(135deg, #8b5cf6, #7c3aed); }
                .super-column::before { content: '🌟 Избранные 3'; background: linear-gradient(135deg, #ec489a, #db2777); }
                .main-column::before { content: '📋 Все тарифы'; background: linear-gradient(135deg, #64748b, #475569); }
                
                .favorite-column.empty::after { content: 'Перетащите сюда тарифы в Избранные 1'; }
                .vip-column.empty::after { content: 'Перетащите сюда тарифы в Избранные 2'; }
                .super-column.empty::after { content: 'Перетащите сюда тарифы в Избранные 3'; }
                .main-column.empty::after { content: 'Нет доступных тарифов'; }

                /* ОСНОВНАЯ КОЛОНКА (Свободно растет по высоте под все ряды карточек!) */
                #main-column.main-column {
                    flex: none !important;
                    width: 100% !important;
                    height: auto !important;
                    min-height: 160px !important;
                    max-height: none !important;
                    display: grid !important;
                    grid-template-columns: repeat(auto-fill, minmax(255px, 1fr)) !important;
                    grid-auto-rows: auto !important;
                    gap: 12px !important;
                    align-items: stretch !important;
                    background: #f8fafc !important;
                    border-radius: 16px !important;
                    padding: 20px 16px 16px 16px !important;
                    border: 2px dashed #cbd5e1 !important;
                    box-sizing: border-box !important;
                }

                #main-column.main-column.empty {
                    display: flex !important;
                    align-items: center;
                    justify-content: center;
                    min-height: 120px !important;
                }

                /* КАРТОЧКА ТАРИФА */
                .tariff-column > div:not(.tts-empty-results),
                .tts-tariff-card,
                .css-nr5n4g.e1wi2kqa9, 
                .e1wi2kqa9, 
                .css-15ttl8p { 
                    width: 100% !important; 
                    min-width: 0 !important; 
                    max-width: 100% !important; 
                    box-sizing: border-box !important; 
                    margin: 0 !important; 
                    background: #ffffff !important;
                    border: 1px solid #e2e8f0 !important;
                    border-radius: 12px !important;
                    padding: 12px 14px 10px 14px !important;
                    transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1) !important;
                    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.04) !important;
                    display: flex !important;
                    flex-direction: column !important;
                    align-items: stretch !important;
                    justify-content: space-between !important;
                    min-height: 128px !important;
                    height: auto !important;
                    max-height: none !important;
                    position: relative !important; 
                    z-index: 1 !important; 
                    overflow: hidden !important;
                }

                .tariff-column > div.tts-card-hidden,
                .tts-tariff-card.tts-card-hidden {
                    display: none !important;
                }
                
                .tts-tariff-card:hover {
                    border-color: #cbd5e1 !important;
                    box-shadow: 0 6px 18px rgba(15, 23, 42, 0.08) !important;
                    transform: translateY(-2px) !important;
                }

                .dragging { 
                    opacity: 0.35 !important; 
                    transform: scale(0.97) !important; 
                }

                /* Строго скрываем оригинальный заголовок, оригинальную дату и зелёную плашку КД (_badge_1xjlt_26) */
                .tts-tariff-card .original-title-hidden,
                .tts-tariff-card .original-date-hidden,
                .tts-tariff-card .original-badge-hidden,
                .tts-tariff-card p.css-17i8ct5,
                .tts-tariff-card p.css-knzesm,
                .tts-tariff-card [class*="_badge_"],
                .tts-tariff-card .css-urqszi {
                    display: none !important;
                }

                /* Контейнеры заголовка и даты без лишних нативных отступов */
                .tts-tariff-card .css-ylw7no,
                .tts-tariff-card .css-qv45v3 {
                    width: 100% !important;
                    min-width: 0 !important;
                    max-width: 100% !important;
                    height: auto !important;
                    box-sizing: border-box !important;
                    display: flex !important;
                    flex-direction: column !important;
                    flex: 0 0 auto !important;
                    gap: 0px !important;
                    margin: 0 !important;
                    padding: 0 !important;
                    overflow: visible !important;
                }

                .tariff-header-wrapper { 
                    display: flex !important; 
                    flex-direction: column !important; 
                    gap: 5px !important; 
                    width: 100% !important; 
                    min-width: 0 !important;
                    max-width: 100% !important;
                    box-sizing: border-box !important;
                    overflow: visible !important;
                }

                .tts-card-title {
                    white-space: normal !important;
                    word-break: break-word !important;
                    overflow-wrap: break-word !important;
                    line-height: 1.3 !important;
                    font-size: 13px !important;
                    font-weight: 700 !important;
                    color: #0f172a !important;
                    margin: 0 !important;
                    padding: 0 !important;
                    width: 100% !important;
                    max-width: 100% !important;
                    display: block !important;
                }

                .tariff-date-moved { 
                    font-size: 10.5px !important; 
                    color: #64748b !important; 
                    line-height: 1.25 !important; 
                    margin: 1px 0 0 0 !important;
                    padding: 0 !important;
                    white-space: normal !important;
                    word-break: break-word !important;
                    width: 100% !important;
                    display: block !important;
                }

                /* НИЖНЯЯ ПАНЕЛЬ КНОПОК ВНУТРИ КАРТОЧКИ */
                .tts-card-actions,
                .tts-tariff-card .css-1yydxi7 { 
                    display: flex !important; 
                    flex-direction: row !important;
                    flex-wrap: nowrap !important;
                    align-items: center !important; 
                    justify-content: flex-end !important; 
                    gap: 5px !important;
                    width: 100% !important; 
                    max-width: 100% !important;
                    min-width: 0 !important;
                    min-height: 28px !important;
                    height: auto !important;
                    flex-shrink: 0 !important;
                    box-sizing: border-box !important;
                    margin: 8px 0 0 0 !important;
                    padding: 6px 0 0 0 !important;
                    border-top: 1px solid #f1f5f9 !important;
                    position: static !important;
                    visibility: visible !important;
                    opacity: 1 !important;
                    overflow: visible !important;
                }

                /* Единые компактные кнопки 24x24px */
                .tts-card-actions > button,
                .tts-card-actions > a,
                .tts-tariff-card .css-1yydxi7 > button,
                .tts-tariff-card .css-1yydxi7 > a,
                .tariff-pin-btn,
                .tariff-drag-handle {
                    width: 24px !important;
                    height: 24px !important;
                    min-width: 24px !important;
                    min-height: 24px !important;
                    max-width: 24px !important;
                    max-height: 24px !important;
                    padding: 0 !important;
                    margin: 0 !important;
                    gap: 0 !important;
                    border-radius: 6px !important;
                    background: #f8fafc !important;
                    border: 1px solid #e2e8f0 !important;
                    color: #475569 !important;
                    font-size: 12px !important;
                    line-height: 1 !important;
                    display: inline-flex !important;
                    align-items: center !important;
                    justify-content: center !important;
                    flex-shrink: 0 !important;
                    box-sizing: border-box !important;
                    cursor: pointer !important;
                    transition: all 0.16s ease !important;
                    box-shadow: none !important;
                    visibility: visible !important;
                    opacity: 1 !important;
                    position: relative !important;
                    overflow: hidden !important;
                }

                .tts-card-actions .tariff-drag-handle,
                .tts-tariff-card .tariff-drag-handle {
                    margin-right: auto !important;
                    cursor: grab !important;
                    color: #64748b !important;
                }
                .tts-card-actions .tariff-drag-handle:active,
                .tts-tariff-card .tariff-drag-handle:active {
                    cursor: grabbing !important;
                }

                /* Скрываем пустой соседний div внутри нативных кнопок DNS, который сдвигал иконку от центра */
                .tts-card-actions > button > div:empty,
                .tts-tariff-card .css-1yydxi7 > button > div:empty {
                    display: none !important;
                }

                /* Центровка и размер иконок FontAwesome (fa-clone) и Icomoon (icomoon-icon__pencil) */
                .tts-card-actions .icon,
                .tts-card-actions [class*="_icon_"],
                .tts-card-actions [class*="icomoon"],
                .tts-card-actions [class*="fa-"],
                .tts-card-actions [class*="icomoon"]::before,
                .tts-card-actions [class*="fa-"]::before {
                    font-size: 12px !important;
                    line-height: 1 !important;
                    width: 14px !important;
                    height: 14px !important;
                    display: inline-flex !important;
                    align-items: center !important;
                    justify-content: center !important;
                    margin: 0 !important;
                    padding: 0 !important;
                }

                .tts-card-actions svg,
                .tts-tariff-card .css-1yydxi7 svg {
                    width: 12px !important;
                    height: 12px !important;
                    min-width: 12px !important;
                    min-height: 12px !important;
                    max-width: 12px !important;
                    max-height: 12px !important;
                    flex-shrink: 0 !important;
                    display: block !important;
                    margin: 0 !important;
                    fill: currentColor !important;
                    color: inherit !important;
                }

                .tts-card-actions > .tts-native-action-btn:hover,
                .tts-tariff-card .css-1yydxi7 > *:not(.tariff-pin-btn):not(.tariff-drag-handle):hover {
                    background: #eff6ff !important;
                    border-color: #bfdbfe !important;
                    color: #2563eb !important;
                }

                .tariff-pin-btn:hover, 
                .tariff-drag-handle:hover { 
                    background: #f1f5f9 !important; 
                    border-color: #cbd5e1 !important; 
                    color: #1e293b !important; 
                }
                
                .tariff-pin-btn span { 
                    font-size: 12px !important; 
                    line-height: 1 !important;
                    display: flex !important;
                    align-items: center !important;
                    justify-content: center !important;
                }
                
                .tariff-pin-btn.pinned-favorite { background: linear-gradient(135deg, #f59e0b, #d97706) !important; border-color: transparent !important; color: white !important; }
                .tariff-pin-btn.pinned-vip { background: linear-gradient(135deg, #8b5cf6, #7c3aed) !important; border-color: transparent !important; color: white !important; }
                .tariff-pin-btn.pinned-super { background: linear-gradient(135deg, #ec489a, #db2777) !important; border-color: transparent !important; color: white !important; }
                
                /* ПАНЕЛЬ ФИЛЬТРОВ */
                .tts-filter-toolbar {
                    background: #ffffff;
                    border: 1px solid #e2e8f0;
                    border-radius: 14px;
                    padding: 12px 16px;
                    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.04);
                    display: flex;
                    flex-direction: column;
                    gap: 10px;
                    font-family: inherit;
                    animation: tariffFadeIn 0.25s ease;
                }

                .tts-filter-row {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 12px;
                    flex-wrap: wrap;
                }

                .tts-filter-row-sub {
                    border-top: 1px solid #f1f5f9;
                    padding-top: 8px;
                }

                .tts-filter-group {
                    display: flex;
                    align-items: center;
                    gap: 6px;
                    flex-wrap: wrap;
                }

                .tts-filter-label {
                    font-size: 11.5px;
                    font-weight: 700;
                    color: #334155;
                    white-space: nowrap;
                    margin-right: 2px;
                }

                .tts-filter-pill {
                    font-size: 11px;
                    padding: 4px 9px;
                    border-radius: 7px;
                    font-weight: 500;
                    border: 1px solid #e2e8f0;
                    background: #ffffff;
                    color: #475569;
                    cursor: pointer;
                    transition: all 0.15s ease;
                    display: inline-flex;
                    align-items: center;
                    gap: 5px;
                    user-select: none;
                    line-height: 1.35;
                }

                .tts-filter-pill:hover {
                    border-color: #cbd5e1;
                    background: #f8fafc;
                }

                .tts-filter-pill.active {
                    background: #1976d2;
                    color: #ffffff;
                    border-color: #1976d2;
                    box-shadow: 0 1px 4px rgba(25, 118, 210, 0.25);
                    font-weight: 600;
                }

                .tts-dot-indicator {
                    width: 7px;
                    height: 7px;
                    border-radius: 50%;
                    display: inline-block;
                }
                .tts-dot-courier { background: #2563eb; }
                .tts-dot-pvz { background: #7c3aed; }
                .tts-filter-pill.active .tts-dot-indicator { background: #ffffff; }

                .tts-pill-count {
                    font-size: 10px;
                    opacity: 0.85;
                }

                .tts-filter-search-box {
                    position: relative;
                    min-width: 220px;
                }

                .tts-filter-search-input {
                    width: 100%;
                    padding: 5px 10px 5px 28px;
                    font-size: 11.5px;
                    border-radius: 7px;
                    border: 1px solid #cbd5e1;
                    background: #ffffff;
                    color: #1e293b;
                    outline: none;
                    transition: all 0.15s ease;
                    box-sizing: border-box;
                }

                .tts-filter-search-input:focus {
                    border-color: #1976d2;
                    box-shadow: 0 0 0 2px rgba(25, 118, 210, 0.15);
                }

                .tts-filter-search-icon {
                    position: absolute;
                    left: 8px;
                    top: 50%;
                    transform: translateY(-50%);
                    font-size: 11px;
                    color: #94a3b8;
                    pointer-events: none;
                }

                .tts-filter-checkbox-label {
                    font-size: 11px;
                    padding: 3px 8px;
                    border-radius: 7px;
                    border: 1px solid #e2e8f0;
                    background: #ffffff;
                    color: #334155;
                    cursor: pointer;
                    display: inline-flex;
                    align-items: center;
                    gap: 5px;
                    user-select: none;
                    transition: all 0.15s ease;
                }

                .tts-filter-checkbox-label:hover {
                    background: #f8fafc;
                    border-color: #cbd5e1;
                }

                .tts-filter-checkbox-label.checked {
                    background: #eff6ff;
                    border-color: #93c5fd;
                    color: #1d4ed8;
                    font-weight: 600;
                }

                .tts-filter-checkbox-label input {
                    cursor: pointer;
                    accent-color: #1976d2;
                    margin: 0;
                }

                .tts-filter-reset-btn {
                    font-size: 11.5px;
                    color: #2563eb;
                    background: none;
                    border: none;
                    cursor: pointer;
                    font-weight: 600;
                    padding: 2px 6px;
                    border-radius: 4px;
                    transition: color 0.15s;
                }

                .tts-filter-reset-btn:hover {
                    color: #1d4ed8;
                    text-decoration: underline;
                }

                .tts-filter-stats {
                    font-size: 11px;
                    color: #64748b;
                }

                /* МИКРО-ПЛАШКИ ВНУТРИ КАРТОЧЕК */
                .tts-card-chips-row {
                    display: flex;
                    align-items: center;
                    gap: 4px;
                    flex-wrap: wrap;
                    margin: 1px 0;
                    width: 100%;
                }

                .tts-chip-type {
                    font-size: 9.5px;
                    font-weight: 700;
                    padding: 2px 6px;
                    border-radius: 4px;
                    letter-spacing: 0.02em;
                    display: inline-flex;
                    align-items: center;
                }

                .tts-chip-pvz {
                    background: #7c3aed;
                    color: #ffffff;
                }

                .tts-chip-courier {
                    background: #2563eb;
                    color: #ffffff;
                }

                .tts-chip-days {
                    font-size: 9.5px;
                    font-weight: 600;
                    padding: 2px 5px;
                    border-radius: 4px;
                    background: #f1f5f9;
                    color: #334155;
                    border: 1px solid #e2e8f0;
                }

                .tts-chip-accepting {
                    font-size: 9.5px;
                    font-weight: 600;
                    padding: 2px 6px;
                    border-radius: 4px;
                    display: inline-flex;
                    align-items: center;
                }

                .tts-chip-accepting-today {
                    background: #fef3c7;
                    color: #b45309;
                    border: 1px solid #fde68a;
                }

                .tts-chip-accepting-next {
                    background: #f1f5f9;
                    color: #475569;
                    border: 1px solid #e2e8f0;
                }

                .tts-chip-sale {
                    font-size: 9.5px;
                    font-weight: 600;
                    padding: 1.5px 6px;
                    border-radius: 4px;
                    line-height: 1.2;
                    letter-spacing: 0.01em;
                    display: inline-flex;
                    align-items: center;
                }

                .tts-chip-sale-product {
                    background: #ecfdf5;
                    color: #047857;
                    border: 1px solid #a7f3d0;
                }

                .tts-chip-sale-markdown {
                    background: #fffbeb;
                    color: #b45309;
                    border: 1px solid #fde68a;
                }

                .tts-chip-sale-legal {
                    background: #eef2ff;
                    color: #4338ca;
                    border: 1px solid #c7d2fe;
                }

                .tts-chip-sale-service {
                    background: #f0f9ff;
                    color: #0369a1;
                    border: 1px solid #bae6fd;
                }

                @keyframes ttsPulse {
                    0%, 100% { opacity: 1; transform: scale(1); }
                    50% { opacity: 0.55; transform: scale(0.98); }
                }
                @keyframes ttsSpin {
                    from { transform: rotate(0deg); }
                    to { transform: rotate(360deg); }
                }

                .tts-chip-loading {
                    font-size: 9px;
                    font-weight: 600;
                    padding: 2px 6px;
                    border-radius: 4px;
                    background: #f1f5f9;
                    color: #64748b;
                    border: 1px dashed #cbd5e1;
                    display: inline-flex;
                    align-items: center;
                    gap: 3px;
                    animation: ttsPulse 1.8s ease-in-out infinite;
                }
                .tts-chip-loading .tts-chip-spinner {
                    display: inline-block;
                    animation: ttsSpin 2s linear infinite;
                }

                .tts-filter-refresh-cache-btn {
                    padding: 3px 9px;
                    font-size: 11px;
                    font-weight: 600;
                    border: 1px solid #cbd5e1;
                    background: #ffffff;
                    color: #475569;
                    border-radius: 6px;
                    cursor: pointer;
                    display: inline-flex;
                    align-items: center;
                    gap: 4px;
                    transition: all 0.15s ease;
                }
                .tts-filter-refresh-cache-btn:hover {
                    background: #f8fafc;
                    color: #1e293b;
                    border-color: #94a3b8;
                }
                .tts-filter-refresh-cache-btn:active {
                    transform: scale(0.97);
                }
                .tts-filter-refresh-cache-btn:disabled {
                    opacity: 0.6;
                    cursor: not-allowed;
                }

                .tts-api-progress-container {
                    background: #ffffff;
                    border: 1px solid #e2e8f0;
                    border-radius: 10px;
                    padding: 10px 14px;
                    box-shadow: 0 2px 6px rgba(0,0,0,0.03);
                    transition: all 0.3s ease;
                    margin-bottom: 4px;
                }
                .tts-progress-header {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    margin-bottom: 6px;
                    font-size: 12px;
                }
                .tts-progress-title {
                    display: flex;
                    align-items: center;
                    gap: 6px;
                    font-weight: 600;
                    color: #1e293b;
                }
                .tts-progress-spinner {
                    display: inline-block;
                    animation: ttsSpin 1.2s linear infinite;
                    font-size: 13px;
                }
                .tts-progress-stats {
                    display: flex;
                    align-items: center;
                    gap: 8px;
                    color: #64748b;
                    font-size: 11.5px;
                }
                .tts-progress-percent {
                    font-weight: 700;
                    color: #2563eb;
                }
                .tts-progress-track {
                    width: 100%;
                    height: 6px;
                    background: #e2e8f0;
                    border-radius: 4px;
                    overflow: hidden;
                }
                .tts-progress-fill {
                    height: 100%;
                    background: linear-gradient(90deg, #3b82f6, #6366f1);
                    border-radius: 4px;
                    transition: width 0.25s ease-out;
                }

                .tts-empty-results {
                    grid-column: 1 / -1;
                    padding: 32px 16px;
                    text-align: center;
                    background: #ffffff;
                    border: 1px dashed #cbd5e1;
                    border-radius: 12px;
                    color: #64748b;
                    font-size: 13px;
                }
            `;
            document.head.appendChild(style);
        }

        showNotification(msg, type = 'info') {
            const notification = document.createElement('div');
            notification.className = 'tariff-notification'; 
            notification.textContent = msg;
            notification.style.cssText = `animation: tariffFadeIn 0.3s cubic-bezier(0.4, 0, 0.2, 1); backdrop-filter: blur(10px); border: 1px solid rgba(255, 255, 255, 0.2); position: fixed; bottom: 24px; right: 24px; padding: 12px 20px; border-radius: 10px; z-index: 10001; font-size: 14px; font-weight: 500; cursor: pointer; transition: all 0.25s ease; box-shadow: 0 4px 12px rgba(0,0,0,0.15); background: ${type === 'success' ? '#10b981' : '#3b82f6'}; color: white;`;
            document.body.appendChild(notification); 
            setTimeout(() => notification.remove(), 2000);
        }
    }

    if (!window.tariffCustomizerInstance) {
        if (document.readyState === 'loading') { 
            document.addEventListener('DOMContentLoaded', () => {
                if (!window.tariffCustomizerInstance) {
                    window.tariffCustomizerInstance = new TariffCustomizer();
                }
            }); 
        } else { 
            window.tariffCustomizerInstance = new TariffCustomizer(); 
        }
    }
})();