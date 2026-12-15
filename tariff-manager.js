// ============================================================================
// Tariff Tools Suite - In-App Tariff Manager Pro (tariff-manager.js)
// Интерактивное управление тарифами через нативный API (Light Theme & Adaptive)
// ============================================================================
(function () {
  'use strict';

  if (window.tariffManager) return;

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

  // Безлимитное быстрое хранилище в IndexedDB (не падает с QuotaExceededError)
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
          req.onsuccess = (e) => resolve(e.target.result);
          req.onerror = (e) => reject(e.target.error);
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
    }
  };

  class TariffManager {
    constructor() {
      this.isOpen = false;
      this.isScanning = false;
      this.isWriting = false;
      this.shouldStop = false;
      this.tariffs = [];
      this.memoryOrgId = null;
      this.selectedTariffs = new Set();
      this.activeTariffUuid = null;
      this.searchTerm = '';
      this.branchSearchTerm = '';
      this.polygonSearchTerm = '';
      this.cachedMeta = null;
      this.modalEl = null;
      this.vatCompensationRate = 22;
      this.pendingCreateExcelType = 1;
      this.filters = {
        modifiedOnly: false,
        unmodifiedOnly: false,
        typeCourier: false,
        typePvz: false,
        paymentCard: false,
        paymentCash: false,
        acceptanceSameDay: false,
        acceptanceNextDay: false,
        saleProduct: false,
        saleMarkdown: false,
        saleLegal: false,
        saleService: false,
        hasIntervals: false,
        hasElevator: false,
        hasStairs: false
      };

      this.defaultDate = this.getTodayDateLocal();
      this.startDate = this.defaultDate;
      this.startTime = '00:00';

      this.cleanupStaleLocalStorage();
      this.injectStyles();
      this.initListeners();
    }

    // Очистка старого мусора в localStorage, который вызывал QuotaExceededError
    cleanupStaleLocalStorage() {
      try {
        const keysToRemove = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (!k) continue;
          if (
            k.startsWith('tariff_manager_cache_') ||
            k.startsWith('collected_tariff_') ||
            k === 'tariff_export_data' ||
            k === 'tariff_export_state' ||
            k === 'tariff_export_log' ||
            k === 'tariff_collect_queue'
          ) {
            keysToRemove.push(k);
          }
        }
        keysToRemove.forEach(k => localStorage.removeItem(k));
      } catch (_) {}
    }

    getTodayDateLocal() {
      const dt = new Date();
      const y = dt.getFullYear();
      const m = String(dt.getMonth() + 1).padStart(2, '0');
      const d = String(dt.getDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }

    initListeners() {
      window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && this.isOpen && !this.isScanning && !this.isWriting) {
          this.close();
        }
      });

      window.addEventListener('spa-route-changed', () => {
        if (this.isScanning || this.isWriting) return;
        const currentOrgId = this.getOrgId();
        const match = window.location.pathname.match(/\/tariffs\/([0-9a-f-]+)/i);
        if (match && match[1] === currentOrgId) return;
        if (this.isOpen) this.close();
      });
    }

    getOrgId() {
      if (window.__TAR20?.state?.org?.id) {
        return String(window.__TAR20.state.org.id);
      }
      const match = window.location.pathname.match(/\/tariffs\/([0-9a-f-]{36})/i);
      if (match) return match[1];

      const sidebarLinks = document.querySelectorAll('a[href*="/tariffs/"]');
      for (const a of sidebarLinks) {
        const m = (a.getAttribute('href') || '').match(/\/tariffs\/([0-9a-f-]{36})/i);
        if (m) return m[1];
      }
      return 'default_org';
    }

    getCacheKey() {
      return `tariff_manager_idb_${this.getOrgId()}`;
    }

    async loadFromCache() {
      const orgId = this.getOrgId();

      // 1. Если тарифы этой организации уже в оперативной памяти — мгновенно (0 мс)
      if (this.memoryOrgId === orgId && Array.isArray(this.tariffs) && this.tariffs.length > 0) {
        return true;
      }

      // 2. Читаем из IndexedDB (не имеет лимита 5 МБ)
      try {
        const parsed = await TariffIdbCache.get(this.getCacheKey());
        if (parsed && Array.isArray(parsed.tariffs) && parsed.tariffs.length > 0) {
          const hasFakeUuid = parsed.tariffs.some(t => !t.uuid || t.uuid.startsWith('tariff_'));
          if (hasFakeUuid) return false;

          const sharedPolygons = Array.isArray(parsed.sharedPolygons) ? parsed.sharedPolygons : null;
          const sharedBranches = Array.isArray(parsed.sharedBranches) ? parsed.sharedBranches : null;

          this.tariffs = parsed.tariffs.map(t => {
            if (sharedPolygons && Array.isArray(t._selectedPolygonIds)) {
              const selSet = new Set(t._selectedPolygonIds);
              t.polygons = sharedPolygons.map(p => ({
                polygonId: p.polygonId,
                name: p.name,
                isSelected: selSet.has(p.polygonId)
              }));
              delete t._selectedPolygonIds;
            }
            if (sharedBranches && t._selectedBranches && typeof t._selectedBranches === 'object') {
              t.branches = sharedBranches.map(b => ({
                branchId: b.branchId,
                name: b.name,
                priority: Number(t._selectedBranches[b.branchId]) || 0
              }));
              delete t._selectedBranches;
            }
            return this.normalizeTariffObject(t);
          });

          this.memoryOrgId = orgId;
          this.cachedMeta = {
            scannedAt: parsed.scannedAt,
            totalTariffs: parsed.totalTariffs || this.tariffs.length
          };
          if (this.tariffs.length > 0) {
            this.selectedTariffs = new Set(this.tariffs.map(t => t.uuid));
            this.activeTariffUuid = this.tariffs[0].uuid;
          }
          return true;
        }
      } catch (err) {
        console.warn('[TariffManager] Ошибка чтения кэша IndexedDB:', err);
      }
      return false;
    }

    async saveToCache() {
      try {
        const orgId = this.getOrgId();
        this.memoryOrgId = orgId;
        const persistable = this.tariffs.filter(t => !t._isNew);
        let sharedPolygons = [];
        let sharedBranches = [];

        const donor = persistable.find(t => Array.isArray(t.polygons) && t.polygons.length > 0) || persistable[0];
        if (donor) {
          sharedPolygons = (donor.polygons || []).map(p => ({ polygonId: p.polygonId, name: p.name }));
          sharedBranches = (donor.branches || []).map(b => ({ branchId: b.branchId, name: b.name }));
        }

        const payload = {
          pageUrl: window.location.href,
          orgId,
          scannedAt: new Date().toISOString(),
          totalTariffs: persistable.length,
          sharedPolygons,
          sharedBranches,
          tariffs: persistable.map((t) => {
            const clean = { ...t };
            delete clean._modified;
            delete clean._original;
            delete clean._isNew;

            if (sharedPolygons.length > 0 && Array.isArray(t.polygons)) {
              clean._selectedPolygonIds = t.polygons.filter(p => p.isSelected).map(p => p.polygonId);
              delete clean.polygons;
            }
            if (sharedBranches.length > 0 && Array.isArray(t.branches)) {
              const brMap = {};
              t.branches.forEach(b => {
                if ((Number(b.priority) || 0) > 0) brMap[b.branchId] = Number(b.priority);
              });
              clean._selectedBranches = brMap;
              delete clean.branches;
            }
            return clean;
          })
        };

        this.cachedMeta = {
          scannedAt: payload.scannedAt,
          totalTariffs: payload.totalTariffs
        };
        await TariffIdbCache.set(this.getCacheKey(), payload);
        try {
          window.dispatchEvent(new CustomEvent('tariff-manager-cache-updated', { detail: { orgId } }));
        } catch (_) {}
      } catch (err) {
        console.warn('[TariffManager] Ошибка сохранения кэша:', err);
      }
    }

    fmtTime(v) {
      if (v == null || v === '') return '';
      if (typeof v === 'number' && v >= 0 && v < 1) {
        const totalMinutes = Math.round(v * 24 * 60);
        const hh = String(Math.floor(totalMinutes / 60) % 24).padStart(2, '0');
        const mm = String(totalMinutes % 60).padStart(2, '0');
        return `${hh}:${mm}`;
      }
      const s = String(v).trim();
      const hm = s.match(/^(\d{1,2}):(\d{2})/);
      if (hm) return hm[1].padStart(2, '0') + ':' + hm[2];
      const m = s.match(/T(\d{2}:\d{2})/);
      return m ? m[1] : s;
    }

    ensureTemplateHasVwcRows(templateData, tariffType = 1) {
      if (!templateData || typeof templateData !== 'object') return templateData;
      if (!Array.isArray(templateData.vwcGroups)) templateData.vwcGroups = [];

      let bestGroup = null;
      let bestLen = 0;
      for (const g of templateData.vwcGroups) {
        const rows = g.fixedConditions || g.conditions || [];
        if (rows.length > bestLen) {
          bestLen = rows.length;
          bestGroup = g;
        }
      }

      if (bestGroup && bestGroup.groupId) {
        templateData.selectedVwcGroupId = bestGroup.groupId;
      } else if (!templateData.selectedVwcGroupId && templateData.vwcGroups[0]) {
        templateData.selectedVwcGroupId = templateData.vwcGroups[0].groupId;
        bestGroup = templateData.vwcGroups[0];
      }

      const activeGroup = templateData.vwcGroups.find(g => g.groupId === templateData.selectedVwcGroupId) || templateData.vwcGroups[0];
      const existingRows = activeGroup ? (activeGroup.fixedConditions || activeGroup.conditions || []) : [];

      if (existingRows.length === 0) {
        const donor = this.tariffs.find(t => t.tariffType === tariffType && t._raw?.vwcGroups?.[0]?.fixedConditions?.length > 0)
                   || this.tariffs.find(t => t._raw?.vwcGroups?.[0]?.fixedConditions?.length > 0);

        if (donor && donor._raw?.vwcGroups?.[0]) {
          const donorGroup = donor._raw.vwcGroups[0];
          const clonedConditions = JSON.parse(JSON.stringify(donorGroup.fixedConditions || [])).map(r => ({
            ...r,
            internalPrice: 0,
            customerPrice: 0,
            returnPrice: 0,
            handlingPrice: null,
            handlingInternalPrice: null,
            handlingThreshold: null,
            handlingInternalThreshold: null
          }));

          if (!templateData.selectedVwcGroupId) {
            templateData.selectedVwcGroupId = donor._raw.selectedVwcGroupId || donorGroup.groupId || '';
          }

          if (activeGroup) {
            activeGroup.fixedConditions = clonedConditions;
            if (!activeGroup.groupId) activeGroup.groupId = templateData.selectedVwcGroupId;
          } else {
            templateData.vwcGroups.push({
              groupId: templateData.selectedVwcGroupId,
              percentOfInternalPrice: donorGroup.percentOfInternalPrice,
              autoConditions: null,
              fixedConditions: clonedConditions
            });
          }
        }
      } else {
        existingRows.forEach(r => {
          r.internalPrice = 0;
          r.customerPrice = 0;
          if (r.buyerPrice != null) r.buyerPrice = 0;
        });
      }

      return templateData;
    }

    apiDataToTariff(apiData, meta = {}) {
      const d = apiData || {};
      const groups = d.vwcGroups || [];
      const activeGroup = groups.find(g => g.groupId === d.selectedVwcGroupId) || groups[0] || {};
      const fixedRows = activeGroup.fixedConditions || activeGroup.conditions || [];

      const mgxRows = fixedRows.map(r => ({
        conditionId: r.conditionId || r.id || r.vwcConditionId,
        weight: String(r.maxWeight ?? r.maxWeightTo ?? ''),
        volume: String(r.maxVolume ?? r.maxVolumeTo ?? ''),
        internal: String(r.internalPrice ?? ''),
        customer: String(r.customerPrice ?? r.buyerPrice ?? ''),
        return: r.returnPrice != null ? String(r.returnPrice) : ''
      }));

      const intervals = (d.timeIntervals || []).map(inv => ({
        intervalId: inv.intervalId,
        enabled: meta.isNew ? Boolean(inv.isSelected) : (inv.isSelected !== false),
        startTime: this.fmtTime(inv.startTime || inv.intervalStart),
        endTime: this.fmtTime(inv.endTime || inv.intervalEnd),
        orderBefore: this.fmtTime(inv.orderBefore || inv.acceptUntil),
        internalPriceAdjustment: String(inv.internalPriceAdjustment ?? '0'),
        priceAdjustment: String(inv.priceAdjustment ?? '0')
      }));

      const floorRows = fixedRows.map(r => ({
        conditionId: r.conditionId || r.id || r.vwcConditionId,
        weight: String(r.maxWeight ?? r.maxWeightTo ?? ''),
        volume: String(r.maxVolume ?? r.maxVolumeTo ?? ''),
        internalPrice: r.handlingInternalPrice != null ? String(r.handlingInternalPrice) : '',
        internalThreshold: r.handlingInternalThreshold != null ? String(r.handlingInternalThreshold) : '',
        customerPrice: r.handlingPrice != null ? String(r.handlingPrice) : '',
        customerThreshold: r.handlingThreshold != null ? String(r.handlingThreshold) : ''
      }));

      const polygons = (d.polygons || []).map((p, idx) => ({
        polygonId: String(p.polygonId || p.id || `poly_${idx}`),
        name: String(p.name || p.polygonName || p.polygonId || 'Зона').trim(),
        isSelected: !!p.isSelected
      }));

      const branches = (d.branches || []).map((b, idx) => ({
        branchId: String(b.branchId || b.id || `branch_${idx}`),
        name: String(b.name || b.branchName || b.branchId || 'Филиал').trim(),
        priority: Number(b.priority) || 0
      }));

      const rawType = d.tariffType != null ? d.tariffType : (meta.tariffType != null ? meta.tariffType : meta.type);
      const tariffType = rawType != null ? Number(rawType) : (/пвз|pvz|самовывоз/i.test(meta.name || d.name || '') ? 2 : 1);
      const paymentType = Number(d.paymentType) || 0;
      const saleType = Number(d.saleType) || 0;
      const acceptingDate = Number(d.acceptingDate) || 0;
      const today = this.getTodayDateLocal();

      const slimRaw = {
        id: d.id || d.tariffId || meta.id,
        organizationId: d.organizationId || meta.organizationId || this.getOrgId(),
        tariffVersionId: meta.isNew ? null : d.tariffVersionId,
        selectedVwcGroupId: d.selectedVwcGroupId || activeGroup.groupId || '',
        endDateLocal: d.endDateLocal || null,
        orderThresholdLimit: d.orderThresholdLimit,
        orderThresholdPrice: d.orderThresholdPrice,
        deliveryTime: d.deliveryTime,
        tariffCutOff: d.tariffCutOff,
        priceLimit: d.priceLimit,
        timeIntervals: (d.timeIntervals || []).map(x => ({
          intervalId: x.intervalId,
          priceMultiplier: x.priceMultiplier ?? 1,
          internalPriceMultiplier: x.internalPriceMultiplier ?? 1
        })),
        vwcGroups: [{
          groupId: activeGroup.groupId || d.selectedVwcGroupId || '',
          percentOfInternalPrice: activeGroup.percentOfInternalPrice,
          autoConditions: activeGroup.autoConditions || null,
          fixedConditions: fixedRows
        }]
      };

      const tariff = {
        uuid: meta.isNew ? meta.tempUuid : String(d.id || d.tariffId || meta.id),
        name: meta.name || d.name || (meta.isNew ? 'Новый тариф' : 'Без названия'),
        tariffType,
        tariffVersionId: meta.isNew ? null : d.tariffVersionId,
        organizationId: slimRaw.organizationId,
        payment: {
          card: meta.isNew ? true : (paymentType & 2) !== 0,
          cash: meta.isNew ? true : (paymentType & 1) !== 0
        },
        acceptance: {
          sameDay: acceptingDate === 1 || tariffType === 2 || meta.isNew,
          nextDay: acceptingDate === 2 && tariffType !== 2 && !meta.isNew
        },
        saleTypes: {
          product: tariffType === 2 || meta.isNew ? true : (saleType & 1) !== 0,
          markdown: tariffType === 2 ? false : (saleType & 2) !== 0,
          legal: tariffType === 2 ? false : (saleType & 4) !== 0,
          service: tariffType === 2 ? false : (saleType & 8) !== 0
        },
        pvzParams: {
          deliveryTime: String(d.deliveryTime != null ? d.deliveryTime : '0'),
          tariffCutOff: this.fmtTime(d.tariffCutOff) || '00:00',
          priceLimit: d.priceLimit != null && d.priceLimit !== '' ? String(d.priceLimit) : ''
        },
        polygons,
        branches,
        mgxRows,
        intervals,
        elevatorPrice: {
          internal: String(d.liftingInternalPrice ?? '0'),
          customer: String(d.liftingPrice ?? '0')
        },
        floorRows,
        startDate: today,
        startTime: '00:00',
        _isNew: !!meta.isNew,
        _raw: slimRaw,
        _modified: !!meta.isNew
      };

      const origCopy = { ...tariff };
      delete origCopy._raw;
      delete origCopy._original;
      tariff._original = meta.isNew ? null : JSON.parse(JSON.stringify(origCopy));
      return tariff;
    }

    normalizeTariffObject(t) {
      if (!t.mgxRows || !Array.isArray(t.mgxRows)) {
        t.mgxRows = ['15', '70', '120', '240', '360'].map(w => ({
          weight: w,
          volume: '',
          internal: '',
          customer: '',
          return: ''
        }));
      } else {
        const rawFixed = t._raw?.vwcGroups?.[0]?.fixedConditions || [];
        t.mgxRows = t.mgxRows.map((r, idx) => {
          if (r.volume !== undefined && r.volume !== null) return r;
          const rawMatch = (r.conditionId && rawFixed.find(c => (c.conditionId || c.id || c.vwcConditionId) === r.conditionId)) || rawFixed[idx];
          const floorMatch = (r.conditionId && (t.floorRows || []).find(f => f.conditionId === r.conditionId)) || (t.floorRows || [])[idx];
          const vol = rawMatch
            ? String(rawMatch.maxVolume ?? rawMatch.maxVolumeTo ?? '')
            : String(floorMatch?.volume ?? '');
          return { ...r, volume: vol };
        });
      }
      if (!t.payment) t.payment = { card: true, cash: false };
      if (!t.acceptance) t.acceptance = { sameDay: true, nextDay: false };
      if (!t.saleTypes) t.saleTypes = { product: true, markdown: false, legal: false, service: false };
      if (!t.elevatorPrice) t.elevatorPrice = { internal: '0', customer: '0' };
      if (!t.intervals) t.intervals = [];
      if (!t.floorRows) t.floorRows = [];
      if (!t.polygons) t.polygons = [];
      if (!t.branches) t.branches = [];
      if (!t.pvzParams) {
        t.pvzParams = { deliveryTime: '0', tariffCutOff: '', priceLimit: '' };
      }

      const today = this.getTodayDateLocal();
      if (!t.startDate || t.startDate < today) {
        t.startDate = today;
      }
      if (!t.startTime) t.startTime = '00:00';

      t._isNew = false;
      t._modified = false;
      const origCopy = { ...t };
      delete origCopy._raw;
      delete origCopy._original;
      t._original = JSON.parse(JSON.stringify(origCopy));
      return t;
    }

    async open() {
      if (this.isOpen) return;
      this.isOpen = true;
      this.shouldStop = false;

      this.createModal();
      document.body.appendChild(this.modalEl);

      const hasCache = await this.loadFromCache();
      if (hasCache) {
        this.renderSplitView();
      } else {
        await this.startScan();
      }
    }

    close() {
      if (!this.isOpen) return;
      this.shouldStop = true;
      this.isScanning = false;
      this.isOpen = false;
      this.removeScanMinibar();
      if (this.modalEl && this.modalEl.parentNode) {
        this.modalEl.parentNode.removeChild(this.modalEl);
      }
      this.modalEl = null;
    }

    delay(ms) {
      return new Promise(resolve => setTimeout(resolve, ms));
    }

    async fetchOrganizationTariffs(orgId) {
      if (window.__TAR20?.state?.org?.id === orgId && Array.isArray(window.__TAR20?.state?.org?.data?.active)) {
        return window.__TAR20.state.org.data.active;
      }

      const h = {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'Authorization': getAuthHeader()
      };
      const res = await fetch('/api/tariff/getOrganization', {
        method: 'POST',
        credentials: 'include',
        headers: h,
        body: JSON.stringify({ organizationId: orgId })
      });
      const json = await res.json();
      if (!json || json.code !== 0 || !json.data) {
        throw new Error((json && json.message) || 'Не удалось получить организацию');
      }
      return json.data.active || [];
    }

    async fetchTariffDetailsApi(orgId, tariffId, attempt = 0) {
      // 1. Мгновенный перехват из памяти галереи T3.0, если тариф уже загружен на странице
      const galleryDraft = window.__TAR20?.getDraft ? window.__TAR20.getDraft(String(tariffId)) : null;
      if (galleryDraft && typeof galleryDraft === 'object') {
        return galleryDraft;
      }
      const galleryCache = window.__TAR20?.state?.galleryTariffsById;
      if (galleryCache && galleryCache[String(tariffId)]) {
        return galleryCache[String(tariffId)];
      }

      // Официальный режим вызова Конфигуратора DNS для открытия существующего тарифа:
      // command=0, organizationId, tariffId (БЕЗ параметра tariffType)
      const q = new URLSearchParams({
        command: '0',
        organizationId: String(orgId),
        tariffId: String(tariffId)
      });

      const h = {
        'Accept': 'application/json',
        'Authorization': getAuthHeader()
      };

      const controller = new AbortController();
      // На сервере DNS сборка полного тарифа (МГХ, полигоны, филиалы) занимает 5-25 сек.
      const timeoutId = setTimeout(() => controller.abort(), 35000);

      try {
        const res = await fetch('/api/tariff/openTariff?' + q.toString(), {
          credentials: 'include',
          headers: h,
          signal: controller.signal
        });
        clearTimeout(timeoutId);

        // Повторяем при серверных ошибках 5xx, 429 или 408
        if ((res.status >= 500 || res.status === 429 || res.status === 408) && attempt < 3) {
          await this.delay(1000 * Math.pow(1.5, attempt));
          return this.fetchTariffDetailsApi(orgId, tariffId, attempt + 1);
        }

        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }

        const json = await res.json();
        if (!json || json.code !== 0 || !json.data) {
          // Если сервер вернул временную ошибку транзакции или блокировки сессии
          if (attempt < 2) {
            await this.delay(1200 * (attempt + 1));
            return this.fetchTariffDetailsApi(orgId, tariffId, attempt + 1);
          }
          throw new Error((json && json.message) || `Ошибка API code ${json?.code}`);
        }
        return json.data;
      } catch (err) {
        clearTimeout(timeoutId);
        if (attempt < 2 && !this.shouldStop) {
          await this.delay(1200 * (attempt + 1));
          return this.fetchTariffDetailsApi(orgId, tariffId, attempt + 1);
        }
        throw err;
      }
    }

    async fetchNewTariffTemplateApi(orgId, tariffType = 1) {
      const q = new URLSearchParams({
        command: '1',
        organizationId: String(orgId),
        tariffType: String(tariffType)
      });

      const res = await fetch('/api/tariff/openTariff?' + q.toString(), {
        credentials: 'include',
        cache: 'no-store',
        headers: {
          'Accept': 'application/json',
          'Cache-Control': 'no-cache',
          'Authorization': getAuthHeader()
        }
      });
      const json = await res.json();
      if (!json || json.code !== 0 || !json.data) {
        throw new Error((json && json.message) || 'Не удалось получить шаблон нового тарифа');
      }
      return this.ensureTemplateHasVwcRows(json.data, tariffType);
    }

    async createNewTariffInModal(tariffType = 1) {
      try {
        const orgId = this.getOrgId();
        this.showToast('Загрузка шаблона тарифа...', 'success', 1500);
        const templateData = await this.fetchNewTariffTemplateApi(orgId, tariffType);

        const tempUuid = 'new_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
        const defaultName = tariffType === 2 ? 'Новый тариф ПВЗ' : 'Новый тариф курьер';
        const newTariff = this.apiDataToTariff(templateData, {
          isNew: true,
          tempUuid,
          name: defaultName,
          type: tariffType,
          organizationId: orgId
        });

        this.tariffs.unshift(newTariff);
        this.selectedTariffs.add(newTariff.uuid);
        this.activeTariffUuid = newTariff.uuid;

        this.renderCardList();
        this.renderAllSectionsView();
        this.updateFooterStats();
        this.showToast(`Создан черновик: ${defaultName}`, 'success');
      } catch (err) {
        this.showToast(`Ошибка создания: ${err.message || err}`, 'error');
      }
    }

    buildUpdatePayload(t) {
      const raw = t._raw || {};
      const groups = raw.vwcGroups || [];
      const activeGroup = groups.find(g => g.groupId === raw.selectedVwcGroupId) || groups[0] || {};
      const origConditions = activeGroup.fixedConditions || activeGroup.conditions || [];

      const parseNumOrNull = (val, fallback = null) => {
        if (val === '' || val == null || val === '-' || val === '—') return fallback;
        const n = Number(String(val).replace(/\s+/g, '').replace(',', '.'));
        return Number.isFinite(n) ? n : fallback;
      };

      const findMatchingVwcRow = (rows, cid, condWeight, condVolume, idx) => {
        const list = rows || [];
        if (cid) {
          const byId = list.find(r => r.conditionId === cid);
          if (byId) return byId;
        }
        if (condWeight && condVolume) {
          const byWV = list.find(r => String(r.weight) === condWeight && String(r.volume ?? '') === condVolume);
          if (byWV) return byWV;
        }
        if (condWeight) {
          const byW = list.find(r => String(r.weight) === condWeight);
          if (byW) return byW;
        }
        return list[idx];
      };

      let vwcConditions = [];
      if (origConditions.length > 0) {
        vwcConditions = origConditions.map((cond, idx) => {
          const cid = cond.conditionId || cond.id || cond.vwcConditionId;
          const condWeight = String(cond.maxWeight ?? cond.maxWeightTo ?? '');
          const condVolume = String(cond.maxVolume ?? cond.maxVolumeTo ?? '');
          const userMgx = findMatchingVwcRow(t.mgxRows, cid, condWeight, condVolume, idx);
          const userFloor = findMatchingVwcRow(t.floorRows, cid, condWeight, condVolume, idx);

          return {
            conditionId: cid,
            internalPrice: parseNumOrNull(userMgx?.internal, Number(cond.internalPrice) || 0),
            customerPrice: parseNumOrNull(userMgx?.customer, Number(cond.customerPrice) || 0),
            returnPrice: parseNumOrNull(userMgx?.return, cond.returnPrice ?? null),
            handlingPrice: parseNumOrNull(userFloor?.customerPrice, cond.handlingPrice ?? null),
            handlingThreshold: parseNumOrNull(userFloor?.customerThreshold, cond.handlingThreshold ?? null),
            handlingInternalPrice: parseNumOrNull(userFloor?.internalPrice, cond.handlingInternalPrice ?? null),
            handlingInternalThreshold: parseNumOrNull(userFloor?.internalThreshold, cond.handlingInternalThreshold ?? null),
            disabled: cond.disabled || false
          };
        }).filter(c => !!c.conditionId);
      } else {
        vwcConditions = (t.mgxRows || []).filter(r => !!r.conditionId).map((r, idx) => {
          const fl = (t.floorRows || [])[idx] || {};
          return {
            conditionId: r.conditionId,
            internalPrice: parseNumOrNull(r.internal, 0),
            customerPrice: parseNumOrNull(r.customer, 0),
            returnPrice: parseNumOrNull(r.return, null),
            handlingPrice: parseNumOrNull(fl.customerPrice, null),
            handlingThreshold: parseNumOrNull(fl.customerThreshold, null),
            handlingInternalPrice: parseNumOrNull(fl.internalPrice, null),
            handlingInternalThreshold: parseNumOrNull(fl.internalThreshold, null),
            disabled: false
          };
        });
      }

      let paymentType = 0;
      if (t.payment?.cash) paymentType |= 1;
      if (t.payment?.card) paymentType |= 2;

      let saleType = 0;
      if (t.saleTypes?.product) saleType |= 1;
      if (t.saleTypes?.markdown) saleType |= 2;
      if (t.saleTypes?.legal) saleType |= 4;
      if (t.saleTypes?.service) saleType |= 8;
      if (saleType === 0) saleType = 1;

      let acceptingDate = 1;
      if (t.acceptance?.nextDay && !t.acceptance?.sameDay) acceptingDate = 2;

      const timeIntervals = (t.intervals || [])
        .filter(inv => inv.enabled !== false && inv.intervalId)
        .map(inv => {
          const orig = (raw.timeIntervals || []).find(x => x.intervalId === inv.intervalId) || {};
          return {
            intervalId: inv.intervalId,
            priceAdjustment: parseNumOrNull(inv.priceAdjustment, 0),
            internalPriceAdjustment: parseNumOrNull(inv.internalPriceAdjustment, 0),
            priceMultiplier: orig.priceMultiplier ?? 1,
            internalPriceMultiplier: orig.internalPriceMultiplier ?? 1
          };
        });

      const todayLocal = this.getTodayDateLocal();
      const effectiveDate = (!t.startDate || t.startDate < todayLocal) ? todayLocal : t.startDate;

      const branchesPayload = (t.branches || [])
        .filter(b => (Number(b.priority) || 0) > 0)
        .sort((a, b) => (Number(a.priority) || 0) - (Number(b.priority) || 0))
        .map((b, i) => ({ branchId: b.branchId, priority: i + 1 }));

      const polygonIdsPayload = (t.polygons || [])
        .filter(p => p.isSelected)
        .map(p => p.polygonId);

      const isPvz = t.tariffType === 2;
      const isNew = !!t._isNew;

      const payload = {
        command: isNew ? 1 : 2,
        organizationId: raw.organizationId || this.getOrgId(),
        tariffType: t.tariffType,
        name: String(t.name || '').trim(),
        selectedVwcGroupId: raw.selectedVwcGroupId || activeGroup.groupId || '',
        percentOfInternalPrice: activeGroup.percentOfInternalPrice,
        saleType: isPvz ? 1 : saleType,
        acceptingDate: isPvz ? 1 : acceptingDate,
        branches: branchesPayload,
        polygonIds: polygonIdsPayload,
        timeIntervals: isPvz ? [] : timeIntervals,
        vwcConditions,
        vwcAutoTableConditions: activeGroup.autoConditions || null,
        startDateLocal: effectiveDate,
        endDateLocal: raw.endDateLocal || null,
        liftingPrice: isPvz ? 0 : parseNumOrNull(t.elevatorPrice?.customer, 0),
        liftingInternalPrice: isPvz ? 0 : parseNumOrNull(t.elevatorPrice?.internal, 0),
        paymentType: isPvz ? undefined : paymentType,
        orderThresholdLimit: raw.orderThresholdLimit,
        orderThresholdPrice: raw.orderThresholdPrice,
        deliveryTime: isPvz && t.pvzParams ? parseNumOrNull(t.pvzParams.deliveryTime, 0) : raw.deliveryTime,
        tariffCutOff: isPvz && t.pvzParams ? (this.fmtTime(t.pvzParams.tariffCutOff) || '00:00') : raw.tariffCutOff,
        priceLimit: isPvz && t.pvzParams ? parseNumOrNull(t.pvzParams.priceLimit, null) : raw.priceLimit
      };

      if (!isNew && raw.tariffVersionId) {
        payload.tariffVersionId = raw.tariffVersionId;
      }

      return payload;
    }

    async saveTariffDirectApi(tariff) {
      const payload = this.buildUpdatePayload(tariff);
      const h = {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'Authorization': getAuthHeader()
      };

      const res = await fetch('/api/tariff/updateTariff', {
        method: 'POST',
        credentials: 'include',
        headers: h,
        body: JSON.stringify(payload)
      });

      const json = await res.json();
      if (!json || json.code !== 0) {
        throw new Error((json && json.message) || 'Ошибка сохранения тарифа');
      }

      if (json.data) {
        const newId = json.data.tariffId || json.data.id || (typeof json.data === 'string' ? json.data : null);
        if (newId && tariff._isNew) {
          this.selectedTariffs.delete(tariff.uuid);
          if (this.activeTariffUuid === tariff.uuid) {
            this.activeTariffUuid = String(newId);
          }
          tariff.uuid = String(newId);
          this.selectedTariffs.add(tariff.uuid);
          if (tariff._raw) tariff._raw.id = String(newId);
        }
        if (json.data.tariffVersionId && tariff._raw) {
          tariff._raw.tariffVersionId = json.data.tariffVersionId;
        }
      }
      tariff._isNew = false;

      if (window.__TAR20?.requestRebuild) {
        try { window.__TAR20.requestRebuild(); } catch (_) {}
      }
      return json;
    }

    // ==================== ЭКСПОРТ В EXCEL (ВАШ ФОРМАТ, 2 ЛИСТА) ====================

    formatIntervalTimeShort(value) {
      if (value == null || value === '' || value === '-' || value === '—') return '-';
      const formatted = this.fmtTime(value);
      return formatted || '-';
    }

    formatIntervalsForExcel(intervals) {
      if (!Array.isArray(intervals) || intervals.length === 0) return '-';
      const active = intervals.filter(inv => inv && inv.enabled !== false);
      if (!active.length) return '-';

      return active.map(inv => {
        const orderBefore = this.formatIntervalTimeShort(inv.orderBefore);
        const startTime = this.formatIntervalTimeShort(inv.startTime);
        const endTime = this.formatIntervalTimeShort(inv.endTime);
        const intAdj = inv.internalPriceAdjustment !== '' && inv.internalPriceAdjustment != null ? inv.internalPriceAdjustment : '0';
        const custAdj = inv.priceAdjustment !== '' && inv.priceAdjustment != null ? inv.priceAdjustment : '0';
        return `${startTime}-${endTime} (до ${orderBefore}, вн:${intAdj}, кл:${custAdj})`;
      }).join('; ');
    }

    parseNumericOrKeep(val) {
      if (val === '' || val == null || val === '-' || val === '—') return '-';
      if (typeof val === 'number' && Number.isFinite(val)) return val;
      const raw = String(val).trim();
      const normalized = raw.replace(/\s+/g, '').replace(',', '.');
      if (/^-?\d+(?:\.\d+)?$/.test(normalized)) {
        const num = Number(normalized);
        if (Number.isFinite(num)) return num;
      }
      return raw;
    }

    buildWorksheetFromAOA(sheetData) {
      const ws = {};
      const range = { s: { c: 0, r: 0 }, e: { c: 0, r: 0 } };

      for (let R = 0; R < sheetData.length; ++R) {
        const row = sheetData[R] || [];
        for (let C = 0; C < row.length; ++C) {
          if (range.e.r < R) range.e.r = R;
          if (range.e.c < C) range.e.c = C;

          const value = row[C] == null ? '' : row[C];
          const cell = { v: value };
          if (typeof cell.v === 'number') cell.t = 'n';
          else if (typeof cell.v === 'boolean') cell.t = 'b';
          else cell.t = 's';

          const cellRef = XLSX.utils.encode_cell({ c: C, r: R });
          ws[cellRef] = cell;
        }
      }

      ws['!ref'] = XLSX.utils.encode_range(range);

      const colWidths = [];
      const firstRow = sheetData[0] || [];
      for (let i = 0; i < firstRow.length; i++) {
        let maxLen = 0;
        for (let j = 0; j < Math.min(sheetData.length, 100); j++) {
          const len = String((sheetData[j] && sheetData[j][i]) ?? '').length;
          if (len > maxLen) maxLen = len;
        }
        colWidths.push({ wch: Math.min(Math.max(maxLen + 3, 12), 50) });
      }
      ws['!cols'] = colWidths;

      return ws;
    }

    exportTariffsToExcel() {
      try {
        if (typeof XLSX === 'undefined') {
          this.showToast('Библиотека XLSX не загружена', 'error');
          return;
        }
        if (!this.tariffs || this.tariffs.length === 0) {
          this.showToast('Нет тарифов для экспорта', 'error');
          return;
        }

        const courierTariffs = this.tariffs.filter(t => t.tariffType !== 2);
        const pvzTariffs = this.tariffs.filter(t => t.tariffType === 2);

        const wb = {
          SheetNames: [],
          Sheets: {}
        };

        // 1. Лист: Курьерская доставка
        const courierHeaders = [
          'Название тарифа', 'Зоны доставки', 'Филиалы', 'Интервалы доставки',
          'Подъем на лифте внутренняя, руб', 'Подъем на лифте клиент, руб',
          'Макс. вес (МГХ), кг', 'Макс. объем (МГХ), м³', 'Цена внутренняя, руб', 'Цена покупателя, руб', 'Цена возврата, руб',
          'Макс. вес (подъем), кг', 'Макс. объем (подъем), м³', 'Стоимость внутренняя за 1 этаж, руб', 'Начиная с этажа (внутр.)',
          'Стоимость для клиента за 1 этаж, руб', 'Начиная с этажа (клиент)',
          'Оплата картой', 'Оплата наличными',
          'В день оформления', 'На следующий день',
          'Исправный товар', 'Уцененный товар', 'Юридические лица', 'Сервисный центр'
        ];

        const courierSheetRows = [courierHeaders];
        for (const t of courierTariffs) {
          const zonesStr = (t.polygons || []).filter(p => p.isSelected).map(p => p.name).join('; ') || '-';
          const branchesStr = (t.branches || [])
            .filter(b => (Number(b.priority) || 0) > 0)
            .sort((a, b) => a.priority - b.priority)
            .map(b => b.name)
            .join('; ') || '-';
          const intervalsStr = this.formatIntervalsForExcel(t.intervals);

          const mgxRows = (t.mgxRows && t.mgxRows.length) ? t.mgxRows : [{}];
          const floorRows = (t.floorRows && t.floorRows.length) ? t.floorRows : [{}];
          const maxRows = Math.max(mgxRows.length, floorRows.length, 1);

          for (let i = 0; i < maxRows; i++) {
            const mgx = mgxRows[i] || {};
            const fl = floorRows[i] || {};
            courierSheetRows.push([
              t.name || '-',
              zonesStr,
              branchesStr,
              intervalsStr,
              this.parseNumericOrKeep(t.elevatorPrice?.internal),
              this.parseNumericOrKeep(t.elevatorPrice?.customer),
              this.parseNumericOrKeep(mgx.weight),
              this.parseNumericOrKeep(mgx.volume),
              this.parseNumericOrKeep(mgx.internal),
              this.parseNumericOrKeep(mgx.customer),
              this.parseNumericOrKeep(mgx.return),
              this.parseNumericOrKeep(fl.weight),
              this.parseNumericOrKeep(fl.volume),
              this.parseNumericOrKeep(fl.internalPrice),
              this.parseNumericOrKeep(fl.internalThreshold),
              this.parseNumericOrKeep(fl.customerPrice),
              this.parseNumericOrKeep(fl.customerThreshold),
              t.payment?.card ? 'да' : 'нет',
              t.payment?.cash ? 'да' : 'нет',
              t.acceptance?.sameDay ? 'да' : 'нет',
              t.acceptance?.nextDay ? 'да' : 'нет',
              t.saleTypes?.product ? 'да' : 'нет',
              t.saleTypes?.markdown ? 'да' : 'нет',
              t.saleTypes?.legal ? 'да' : 'нет',
              t.saleTypes?.service ? 'да' : 'нет'
            ]);
          }
        }

        const wsCourier = this.buildWorksheetFromAOA(courierSheetRows);
        wb.SheetNames.push('Курьерская доставка');
        wb.Sheets['Курьерская доставка'] = wsCourier;

        // 2. Лист: Доставка в ПВЗ
        const pvzHeaders = [
          'Название тарифа', 'Зоны доставки', 'Филиалы',
          'Количество дней доставки', 'Отсечка оформления заказа', 'Лимит стоимости заказа, руб',
          'Макс. вес (МГХ), кг', 'Макс. объем (МГХ), м³', 'Цена внутренняя, руб', 'Цена покупателя, руб', 'Цена возврата, руб'
        ];

        const pvzSheetRows = [pvzHeaders];
        for (const t of pvzTariffs) {
          const zonesStr = (t.polygons || []).filter(p => p.isSelected).map(p => p.name).join('; ') || '-';
          const branchesStr = (t.branches || [])
            .filter(b => (Number(b.priority) || 0) > 0)
            .sort((a, b) => a.priority - b.priority)
            .map(b => b.name)
            .join('; ') || '-';
          const mgxRows = (t.mgxRows && t.mgxRows.length) ? t.mgxRows : [{}];

          for (let i = 0; i < mgxRows.length; i++) {
            const mgx = mgxRows[i] || {};
            pvzSheetRows.push([
              t.name || '-',
              zonesStr,
              branchesStr,
              this.parseNumericOrKeep(t.pvzParams?.deliveryTime ?? '0'),
              t.pvzParams?.tariffCutOff || '00:00',
              this.parseNumericOrKeep(t.pvzParams?.priceLimit ?? ''),
              this.parseNumericOrKeep(mgx.weight),
              this.parseNumericOrKeep(mgx.volume),
              this.parseNumericOrKeep(mgx.internal),
              this.parseNumericOrKeep(mgx.customer),
              this.parseNumericOrKeep(mgx.return)
            ]);
          }
        }

        const wsPvz = this.buildWorksheetFromAOA(pvzSheetRows);
        wb.SheetNames.push('Доставка в ПВЗ');
        wb.Sheets['Доставка в ПВЗ'] = wsPvz;

        const wbout = XLSX.write(wb, {
          bookType: 'xlsx',
          type: 'binary'
        });

        const buf = new ArrayBuffer(wbout.length);
        const view = new Uint8Array(buf);
        for (let i = 0; i < wbout.length; i++) {
          view[i] = wbout.charCodeAt(i) & 0xFF;
        }

        const blob = new Blob([buf], { type: 'application/octet-stream' });
        const timestamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-');
        const filename = `тарифы_${this.getOrgId().slice(0, 8)}_${timestamp}.xlsx`;

        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();

        setTimeout(() => {
          if (a.parentNode) a.parentNode.removeChild(a);
          URL.revokeObjectURL(url);
        }, 200);

        this.showToast(`Экспортировано: ${courierTariffs.length} курьерских, ${pvzTariffs.length} ПВЗ`, 'success');
      } catch (err) {
        console.error('[TariffManager] Ошибка экспорта:', err);
        this.showToast(`Ошибка экспорта: ${err.message || err}`, 'error', 5000);
      }
    }

    // ==================== ИМПОРТ И СОЗДАНИЕ ИЗ EXCEL ПО API ====================

    parseExcelSheetToTariffSpecs(rows, forcedTariffType = null) {
      if (!Array.isArray(rows) || rows.length < 2) return [];

      const normCell = (val) => {
        const text = String(val ?? '').replace(/\u00a0/g, ' ').trim();
        return text && text !== '-' && text !== '—' ? text : '';
      };
      const cleanNumberStr = (val) => {
        const s = normCell(val);
        if (!s) return '';
        const cleaned = s.replace(/\s+/g, '').replace(',', '.');
        const m = cleaned.match(/-?\d+(?:\.\d+)?/);
        return m ? m[0] : '';
      };
      const parseBool = (val) => {
        const text = String(val ?? '').trim().toLowerCase();
        return text === 'да' || text === 'true' || text === '1' || text === 'yes' || text === '+';
      };
      const parseIntervals = (val) => {
        const raw = normCell(val);
        if (!raw) return [];
        return raw.split(';').map(s => s.trim()).filter(Boolean).map(item => {
          const m = item.match(/^(\d{1,2}:\d{2})(?::\d{2})?\s*[-–—]\s*(\d{1,2}:\d{2})(?::\d{2})?\s*(?:\(\s*до\s*(\d{1,2}:\d{2})(?::\d{2})?(?:,\s*вн:\s*([^,)]+))?(?:,\s*кл:\s*([^)]+))?\s*\))?/i);
          if (!m) return null;
          return {
            startTime: this.fmtTime(m[1]),
            endTime: this.fmtTime(m[2]),
            orderBefore: m[3] ? this.fmtTime(m[3]) : '',
            internalPriceAdjustment: cleanNumberStr(m[4]) || '0',
            priceAdjustment: cleanNumberStr(m[5]) || '0'
          };
        }).filter(Boolean);
      };

      const headers = (rows[0] || []).map(h => String(h ?? '').replace(/\u00a0/g, ' ').trim());
      const hMap = new Map();
      headers.forEach((h, i) => {
        if (h) hMap.set(h.toLowerCase(), i);
      });

      const findColIdx = (...candidates) => {
        for (const c of candidates) {
          const low = c.toLowerCase();
          if (hMap.has(low)) return hMap.get(low);
        }
        return -1;
      };

      const hasColumn = (...candidates) => findColIdx(...candidates) >= 0;
      const get = (row, ...candidates) => {
        const idx = findColIdx(...candidates);
        return idx >= 0 ? row[idx] : '';
      };

      if (!hasColumn('Название тарифа', 'Тариф', 'Наименование тарифа')) return [];

      const hasPvzCols = hasColumn('Количество дней доставки', 'Отсечка оформления заказа', 'Срок доставки');
      const hasCourierCols = hasColumn('Интервалы доставки', 'Подъем на лифте внутренняя, руб', 'Оплата картой');

      const isPvzSheet = forcedTariffType != null
        ? forcedTariffType === 2
        : (hasPvzCols && !hasCourierCols);

      const specs = [];

      for (let i = 1; i < rows.length; i++) {
        const row = rows[i];
        if (!row || !row.length) continue;
        const name = normCell(get(row, 'Название тарифа', 'Тариф', 'Наименование тарифа'));
        if (!name) continue;

        let spec = specs.find(s => s.name.toLowerCase() === name.toLowerCase());
        if (!spec) {
          const zonesRaw = normCell(get(row, 'Зоны доставки', 'Полигоны'));
          const branchesRaw = normCell(get(row, 'Филиалы', 'Филиалы обслуживания'));
          const rawCutoff = get(row, 'Отсечка оформления заказа', 'Отсечка');

          spec = {
            name,
            tariffType: isPvzSheet ? 2 : 1,
            zones: zonesRaw ? zonesRaw.split(';').map(z => z.trim()).filter(Boolean) : [],
            branches: branchesRaw ? branchesRaw.split(';').map(b => b.trim()).filter(Boolean) : [],
            hasZonesCol: hasColumn('Зоны доставки', 'Полигоны'),
            hasBranchesCol: hasColumn('Филиалы', 'Филиалы обслуживания'),
            intervals: parseIntervals(get(row, 'Интервалы доставки', 'Интервалы')),
            hasIntervalsCol: hasColumn('Интервалы доставки', 'Интервалы'),
            elevatorPrice: {
              internal: cleanNumberStr(get(row, 'Подъем на лифте внутренняя, руб', 'Лифт внутренняя')),
              customer: cleanNumberStr(get(row, 'Подъем на лифте клиент, руб', 'Лифт клиент'))
            },
            hasElevatorCol: hasColumn('Подъем на лифте внутренняя, руб', 'Подъем на лифте клиент, руб'),
            pvzParams: {
              deliveryTime: cleanNumberStr(get(row, 'Количество дней доставки', 'Срок доставки')) || '0',
              tariffCutOff: this.fmtTime(rawCutoff) || '00:00',
              priceLimit: cleanNumberStr(get(row, 'Лимит стоимости заказа, руб', 'Лимит стоимости'))
            },
            hasPvzCol: hasPvzCols || isPvzSheet,
            payment: {
              card: hasColumn('Оплата картой') ? parseBool(get(row, 'Оплата картой')) : null,
              cash: hasColumn('Оплата наличными') ? parseBool(get(row, 'Оплата наличными')) : null
            },
            acceptance: {
              sameDay: hasColumn('В день оформления') ? parseBool(get(row, 'В день оформления')) : null,
              nextDay: hasColumn('На следующий день') ? parseBool(get(row, 'На следующий день')) : null
            },
            saleTypes: {
              product: hasColumn('Исправный товар') ? parseBool(get(row, 'Исправный товар')) : null,
              markdown: hasColumn('Уцененный товар') ? parseBool(get(row, 'Уцененный товар')) : null,
              legal: hasColumn('Юридические лица') ? parseBool(get(row, 'Юридические лица')) : null,
              service: hasColumn('Сервисный центр') ? parseBool(get(row, 'Сервисный центр')) : null
            },
            mgxRows: [],
            floorRows: []
          };
          specs.push(spec);
        } else {
          if (spec.intervals.length === 0) {
            const extraIntervals = parseIntervals(get(row, 'Интервалы доставки', 'Интервалы'));
            if (extraIntervals.length > 0) spec.intervals = extraIntervals;
          }
          if (!spec.elevatorPrice.internal && !spec.elevatorPrice.customer) {
            const elInt = cleanNumberStr(get(row, 'Подъем на лифте внутренняя, руб'));
            const elCust = cleanNumberStr(get(row, 'Подъем на лифте клиент, руб'));
            if (elInt || elCust) spec.elevatorPrice = { internal: elInt, customer: elCust };
          }
        }

        const parseWeightVolumePair = (rawW, rawV) => {
          const wStr = normCell(rawW);
          const vStr = cleanNumberStr(rawV);
          if (vStr !== '') {
            return { weight: cleanNumberStr(wStr), volume: vStr };
          }
          if (wStr.includes('/')) {
            const parts = wStr.split('/');
            return {
              weight: cleanNumberStr(parts[0]),
              volume: cleanNumberStr(parts[1])
            };
          }
          return { weight: cleanNumberStr(wStr), volume: '' };
        };

        const rawMgxWeight = get(
          row,
          'Макс. вес (МГХ), кг',
          'Макс. вес, кг',
          'Макс. вес / объем (МГХ)',
          'Макс. вес/объем (МГХ)',
          'Вес / Объем',
          'Вес/Объем',
          'Вес, кг'
        );
        const rawMgxVolume = get(
          row,
          'Макс. объем (МГХ), м³',
          'Макс. объём (МГХ), м³',
          'Макс. объем (МГХ), м3',
          'Макс. объём (МГХ), м3',
          'Макс. объем, м³',
          'Макс. объём, м³',
          'Макс. объем, м3',
          'Макс. объём, м3',
          'Объем (МГХ), м³',
          'Объём (МГХ), м³',
          'Объем, м³',
          'Объём, м³',
          'Объем',
          'Объём'
        );
        const parsedMgxWV = parseWeightVolumePair(rawMgxWeight, rawMgxVolume);
        const mgxWeight = parsedMgxWV.weight;
        const mgxVolume = parsedMgxWV.volume;

        const mgxInt = cleanNumberStr(get(row, 'Цена внутренняя, руб'));
        const mgxCust = cleanNumberStr(get(row, 'Цена покупателя, руб'));
        const mgxRet = cleanNumberStr(get(row, 'Цена возврата, руб'));
        if (mgxWeight !== '' || mgxVolume !== '' || mgxInt !== '' || mgxCust !== '' || mgxRet !== '') {
          spec.mgxRows.push({
            weight: mgxWeight,
            volume: mgxVolume,
            internal: mgxInt,
            customer: mgxCust,
            return: mgxRet
          });
        }

        const rawFlWeight = get(
          row,
          'Макс. вес (подъем), кг',
          'Макс. вес / объем (подъем)',
          'Макс. вес/объем (подъем)'
        );
        const rawFlVolume = get(
          row,
          'Макс. объем (подъем), м³',
          'Макс. объём (подъем), м³',
          'Макс. объем (подъем), м3',
          'Макс. объём (подъем), м3',
          'Объем (подъем), м³',
          'Объём (подъем), м³'
        );
        const parsedFlWV = parseWeightVolumePair(rawFlWeight, rawFlVolume);
        const flWeight = parsedFlWV.weight || mgxWeight;
        const flVolume = parsedFlWV.volume || (!rawFlVolume && flWeight === mgxWeight ? mgxVolume : '');
        const flInt = cleanNumberStr(get(row, 'Стоимость внутренняя за 1 этаж, руб'));
        const flIntTh = cleanNumberStr(get(row, 'Начиная с этажа (внутр.)'));
        const flCust = cleanNumberStr(get(row, 'Стоимость для клиента за 1 этаж, руб'));
        const flCustTh = cleanNumberStr(get(row, 'Начиная с этажа (клиент)'));
        if (flInt !== '' || flCust !== '' || flIntTh !== '' || flCustTh !== '') {
          spec.floorRows.push({
            weight: flWeight,
            volume: flVolume,
            internalPrice: flInt,
            internalThreshold: flIntTh,
            customerPrice: flCust,
            customerThreshold: flCustTh
          });
        }
      }

      return specs;
    }

    applySpecToTariffObject(target, spec) {
      const norm = (s) => String(s || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
      const normBranch = (s) => norm(s).replace(/^\d+\s*пр\.?\s*/i, '');

      if (spec.hasZonesCol && spec.zones.length > 0 && Array.isArray(target.polygons)) {
        const wantedZones = new Set(spec.zones.map(norm));
        target.polygons.forEach(p => {
          p.isSelected = wantedZones.has(norm(p.name));
        });
      }

      if (spec.hasBranchesCol && spec.branches.length > 0 && Array.isArray(target.branches)) {
        const priorityMap = new Map();
        spec.branches.forEach((bName, idx) => {
          const cleanName = normBranch(bName);
          if (cleanName && !priorityMap.has(cleanName)) {
            priorityMap.set(cleanName, idx + 1);
          }
        });
        target.branches.forEach(b => {
          const pr = priorityMap.get(normBranch(b.name));
          b.priority = pr != null ? pr : 0;
        });
      }

      const findTargetConditionRow = (targetRows, srcRow, idx) => {
        const w = srcRow.weight != null ? String(srcRow.weight).trim() : '';
        const v = srcRow.volume != null ? String(srcRow.volume).trim() : '';
        const wMatch = (r) => r.weight !== '' && r.weight != null && Math.abs(Number(r.weight) - Number(w)) < 0.01;
        const vMatch = (r) => r.volume !== '' && r.volume != null && Math.abs(Number(r.volume) - Number(v)) < 1e-5;

        if (w !== '' && v !== '') {
          const exact = targetRows.find(r => wMatch(r) && vMatch(r));
          if (exact) return exact;
          const hasAnyVolume = targetRows.some(r => r.volume !== '' && r.volume != null);
          if (!hasAnyVolume) {
            return (targetRows[idx] && wMatch(targetRows[idx])) ? targetRows[idx] : (targetRows.find(wMatch) || targetRows[idx]);
          }
          return null;
        }
        if (w !== '') {
          if (targetRows[idx] && wMatch(targetRows[idx])) return targetRows[idx];
          return targetRows.find(wMatch) || targetRows[idx];
        }
        if (v !== '') {
          if (targetRows[idx] && vMatch(targetRows[idx])) return targetRows[idx];
          return targetRows.find(vMatch) || targetRows[idx];
        }
        return targetRows[idx];
      };

      if (spec.mgxRows.length > 0 && Array.isArray(target.mgxRows)) {
        spec.mgxRows.forEach((srcRow, idx) => {
          const dstRow = findTargetConditionRow(target.mgxRows, srcRow, idx);
          if (!dstRow) return;

          if (srcRow.internal !== '') dstRow.internal = srcRow.internal;
          if (srcRow.customer !== '') dstRow.customer = srcRow.customer;
          if (srcRow.return !== '') dstRow.return = srcRow.return;
        });
      }

      if (target.tariffType === 2) {
        if (spec.hasPvzCol && target.pvzParams) {
          target.pvzParams.deliveryTime = spec.pvzParams.deliveryTime || '0';
          target.pvzParams.tariffCutOff = this.fmtTime(spec.pvzParams.tariffCutOff) || '00:00';
          target.pvzParams.priceLimit = spec.pvzParams.priceLimit || '';
        }
      } else {
        if (spec.hasIntervalsCol && Array.isArray(target.intervals)) {
          if (spec.intervals.length > 0) {
            target.intervals.forEach(dstInv => {
              const dstStart = this.formatIntervalTimeShort(dstInv.startTime);
              const dstEnd = this.formatIntervalTimeShort(dstInv.endTime);
              const dstOrder = this.formatIntervalTimeShort(dstInv.orderBefore);

              const match = spec.intervals.find(srcInv => {
                const sameSlot = this.formatIntervalTimeShort(srcInv.startTime) === dstStart &&
                                 this.formatIntervalTimeShort(srcInv.endTime) === dstEnd;
                if (!sameSlot) return false;
                if (!srcInv.orderBefore) return true;
                return this.formatIntervalTimeShort(srcInv.orderBefore) === dstOrder;
              });

              if (match) {
                dstInv.enabled = true;
                dstInv.internalPriceAdjustment = match.internalPriceAdjustment || '0';
                dstInv.priceAdjustment = match.priceAdjustment || '0';
              } else {
                dstInv.enabled = false;
              }
            });
          } else {
            target.intervals.forEach(dstInv => { dstInv.enabled = false; });
          }
        }

        if (spec.hasElevatorCol && target.elevatorPrice) {
          if (spec.elevatorPrice.internal !== '') target.elevatorPrice.internal = spec.elevatorPrice.internal;
          if (spec.elevatorPrice.customer !== '') target.elevatorPrice.customer = spec.elevatorPrice.customer;
        }

        if (spec.floorRows.length > 0 && Array.isArray(target.floorRows)) {
          spec.floorRows.forEach((srcFl, idx) => {
            const dstFl = findTargetConditionRow(target.floorRows, srcFl, idx);
            if (!dstFl) return;

            if (srcFl.internalPrice !== '') dstFl.internalPrice = srcFl.internalPrice;
            if (srcFl.internalThreshold !== '') dstFl.internalThreshold = srcFl.internalThreshold;
            if (srcFl.customerPrice !== '') dstFl.customerPrice = srcFl.customerPrice;
            if (srcFl.customerThreshold !== '') dstFl.customerThreshold = srcFl.customerThreshold;
          });
        }

        if (spec.payment.card !== null) target.payment.card = spec.payment.card;
        if (spec.payment.cash !== null) target.payment.cash = spec.payment.cash;

        if (spec.acceptance.sameDay !== null || spec.acceptance.nextDay !== null) {
          if (spec.acceptance.nextDay && !spec.acceptance.sameDay) {
            target.acceptance.sameDay = false;
            target.acceptance.nextDay = true;
          } else {
            target.acceptance.sameDay = true;
            target.acceptance.nextDay = false;
          }
        }

        if (spec.saleTypes.product !== null) target.saleTypes.product = spec.saleTypes.product;
        if (spec.saleTypes.markdown !== null) target.saleTypes.markdown = spec.saleTypes.markdown;
        if (spec.saleTypes.legal !== null) target.saleTypes.legal = spec.saleTypes.legal;
        if (spec.saleTypes.service !== null) target.saleTypes.service = spec.saleTypes.service;

        if (!target.saleTypes.product && !target.saleTypes.markdown && !target.saleTypes.legal && !target.saleTypes.service) {
          target.saleTypes.product = true;
        }
      }
    }

    async importTariffsFromExcel(file, options = {}) {
      try {
        const forceCreateOnly = Boolean(options.forceCreateOnly);
        const forcedTariffType = options.forcedType || null;

        this.showToast(`Чтение файла ${file.name}...`, 'success', 2000);
        const buf = await file.arrayBuffer();
        const wb = XLSX.read(new Uint8Array(buf), { type: 'array' });

        let allSpecs = [];
        wb.SheetNames.forEach(sheetName => {
          const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, defval: '' });
          const lower = sheetName.toLowerCase();

          if (forcedTariffType === 1 && lower.includes('пвз')) return;
          if (forcedTariffType === 2 && lower.includes('курьер')) return;

          const sheetType = forcedTariffType != null
            ? forcedTariffType
            : (lower.includes('пвз') ? 2 : (lower.includes('курьер') ? 1 : null));

          const parsed = this.parseExcelSheetToTariffSpecs(rows, sheetType);
          allSpecs = allSpecs.concat(parsed);
        });

        if (!allSpecs.length) {
          this.showToast('В файле Excel не найдено колонки «Название тарифа» или подходящих строк', 'error', 5000);
          return;
        }

        const orgId = this.getOrgId();
        let updatedCount = 0;
        let createdCount = 0;
        const templateCache = {};
        const createdList = [];

        for (const spec of allSpecs) {
          const existing = !forceCreateOnly
            ? (this.tariffs.find(t =>
                t.name.trim().toLowerCase() === spec.name.trim().toLowerCase() &&
                t.tariffType === spec.tariffType
              ) || this.tariffs.find(t =>
                t.name.trim().toLowerCase() === spec.name.trim().toLowerCase()
              ))
            : null;

          if (existing) {
            this.applySpecToTariffObject(existing, spec);
            this.checkTariffModified(existing);
            if (existing._modified) updatedCount++;
          } else {
            const tType = forcedTariffType || spec.tariffType || 1;
            if (!templateCache[tType]) {
              templateCache[tType] = await this.fetchNewTariffTemplateApi(orgId, tType);
            }
            const clonedRaw = JSON.parse(JSON.stringify(templateCache[tType]));
            this.ensureTemplateHasVwcRows(clonedRaw, tType);

            const tempUuid = 'new_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
            const newTariff = this.apiDataToTariff(clonedRaw, {
              isNew: true,
              tempUuid,
              name: spec.name,
              type: tType,
              organizationId: orgId
            });

            this.applySpecToTariffObject(newTariff, spec);
            createdList.push(newTariff);
            this.selectedTariffs.add(newTariff.uuid);
            createdCount++;
          }
        }

        if (createdList.length > 0) {
          this.tariffs = [...createdList, ...this.tariffs];
          this.activeTariffUuid = createdList[0].uuid;
        } else if (this.tariffs.length > 0 && !this.activeTariffUuid) {
          this.activeTariffUuid = this.tariffs[0].uuid;
        }

        this.renderCardList();
        this.renderAllSectionsView();
        this.updateFooterStats();
        this.showToast(
          forceCreateOnly
            ? `Загружено из Excel для создания: ${createdCount} новых тарифов. Нажмите «Сохранить изменения» внизу окна.`
            : `Импорт готов: новых тарифов — ${createdCount}, обновлено — ${updatedCount}. Нажмите «Сохранить изменения».`,
          'success',
          6000
        );
      } catch (err) {
        console.error('[TariffManager] Ошибка импорта:', err);
        this.showToast(`Ошибка чтения Excel: ${err.message || err}`, 'error', 5000);
      }
    }

    async startScan() {
      if (this.isScanning) return;
      this.isScanning = true;
      this.shouldStop = false;

      this.tariffs = [];
      this.selectedTariffs.clear();
      this.scanItems = [];

      try {
        this.renderScanView();
        const orgId = this.getOrgId();

        this.updateScanProgress(0, 1, 'Запрос списка тарифов организации...');
        const tariffMetas = await this.fetchOrganizationTariffs(orgId);

        if (!tariffMetas || tariffMetas.length === 0) {
          const win = this.modalEl?.querySelector('.tm-window');
          if (win) win.classList.remove('tm-window-scanning');
          this.renderSplitView();
          this.showToast('В организации пока нет активных тарифов. Вы можете создать их через «+ Создать» или «📥 Импорт».', 'success', 5000);
          return;
        }

        // Предварительное считывание типов из DOM-карточек страницы для 100% точности
        const domCardsMap = new Map();
        try {
          const cards = document.querySelectorAll('.css-nr5n4g, .e1wi2kqa9, .css-15ttl8p, [class*="tariff-card"]');
          cards.forEach(card => {
            const link = card.querySelector('a[href*="/tariffs/"]');
            const href = link ? link.getAttribute('href') : '';
            const m = href.match(/\/tariffs\/[^\/]+\/([0-9a-f-]{36})/i);
            const id = m ? m[1].toLowerCase() : null;
            const text = (card.textContent || '').toLowerCase();
            const isPvz = text.includes('пвз') || text.includes('pvz');
            const isCourier = text.includes('курьер') || text.includes('кд');
            const type = isPvz ? 2 : (isCourier ? 1 : null);
            if (id && type) domCardsMap.set(id, type);
          });
        } catch (_) {}

        // Обогащаем метаданные тарифов точным типом
        tariffMetas.forEach(m => {
          if (m.tariffType == null && m.type != null) m.tariffType = m.type;
          if (m.tariffType == null && m.id && domCardsMap.has(String(m.id).toLowerCase())) {
            m.tariffType = domCardsMap.get(String(m.id).toLowerCase());
          }
          if (m.tariffType == null) {
            const n = String(m.name || '').toLowerCase();
            if (/пвз|pvz|самовывоз/i.test(n)) {
              m.tariffType = 2;
            } else if (/курьер|кд|доставка/i.test(n)) {
              m.tariffType = 1;
            }
          }
        });

        const totalTariffs = tariffMetas.length;
        this.scanItems = tariffMetas.map((m, i) => ({
          name: m.name || 'Без названия',
          code: String(100 + i + 1),
          status: 'queued',
          badge: '',
          badgeType: 'gray',
          statusText: 'В очереди'
        }));
        this.renderScanListItems();
        this.updateScanCounts();

        // Определение наличия тяжелых тарифов ПВЗ
        const hasPvz = tariffMetas.some(m => m.tariffType === 2 || (/пвз|pvz|самовывоз/i.test(m.name || '')));

        // Адаптивный параллелизм: для курьеров 6 потоков, для ПВЗ 4 потока (в 2 раза быстрее чем 2 потока!)
        // Пользователь также может вручную переключить потоки в шапке окна.
        let savedConcurrency = null;
        try {
          const s = localStorage.getItem('tm_scan_concurrency');
          if (s) savedConcurrency = parseInt(s, 10);
        } catch (_) {}

        const concurrency = (savedConcurrency && savedConcurrency >= 1 && savedConcurrency <= 8)
          ? savedConcurrency
          : (hasPvz ? 4 : 6);

        this.currentScanConcurrency = concurrency;
        this.updateScanSubtitleThreads(concurrency);

        let nextIdx = 0;
        let completed = 0;
        const failedIndices = [];

        const staggerMs = hasPvz ? 300 : 80;
        const worker = async (workerId = 0) => {
          if (workerId > 0) {
            await this.delay(workerId * staggerMs);
          }
          while (nextIdx < totalTariffs && !this.shouldStop) {
            const i = nextIdx++;
            const meta = tariffMetas[i];
            const effType = meta.tariffType != null
              ? Number(meta.tariffType)
              : (meta.type != null ? Number(meta.type) : (/пвз|pvz|самовывоз/i.test(meta.name || '') ? 2 : 1));

            this.updateScanItem(i, {
              status: 'in_progress',
              badge: effType === 2 ? 'Загрузка ПВЗ...' : 'Загрузка...',
              badgeType: effType === 2 ? 'blue' : 'amber',
              statusText: 'В процессе'
            });
            this.updateScanCounts();

            try {
              const apiDetails = await this.fetchTariffDetailsApi(orgId, meta.id);
              const tariffObj = this.apiDataToTariff(apiDetails, meta);
              this.tariffs.push(tariffObj);

              const typeBadge = tariffObj.tariffType === 2 ? 'ПВЗ' : 'Курьер';
              this.updateScanItem(i, {
                status: 'done',
                badge: `${typeBadge} • ${tariffObj.mgxRows.length} МГХ`,
                badgeType: tariffObj.tariffType === 2 ? 'blue' : 'amber',
                statusText: 'Готово'
              });
            } catch (err) {
              console.warn(`[TariffManager] Ошибка сканирования "${meta.name}":`, err);
              failedIndices.push(i);
              this.updateScanItem(i, {
                status: 'error',
                badge: err.name === 'AbortError' ? 'Таймаут' : 'Ожидает повтора',
                badgeType: 'amber',
                statusText: 'Ожидает повтора'
              });
            }

            completed++;
            this.updateScanCounts();
            this.updateScanProgress(completed / totalTariffs, totalTariffs, `Загрузка: ${completed} из ${totalTariffs}`);
            await this.delay(150);
          }
        };

        const workers = [];
        for (let w = 0; w < Math.min(concurrency, totalTariffs); w++) {
          workers.push(worker(w));
        }

        await Promise.all(workers);

        // Автоматический последовательный второй проход для тарифов со сбоями (устраняет 100% случайных сбоев API)
        if (failedIndices.length > 0 && !this.shouldStop) {
          this.updateScanProgress(completed / totalTariffs, totalTariffs, `Повторная дозагрузка тарифов (${failedIndices.length} шт.)...`);
          for (const fi of failedIndices) {
            if (this.shouldStop) break;
            const meta = tariffMetas[fi];
            this.updateScanItem(fi, {
              status: 'in_progress',
              badge: 'Повтор...',
              badgeType: 'amber',
              statusText: 'Повторная попытка'
            });
            try {
              await this.delay(800);
              const apiDetails = await this.fetchTariffDetailsApi(orgId, meta.id);
              const tariffObj = this.apiDataToTariff(apiDetails, meta);
              this.tariffs.push(tariffObj);
              const typeBadge = tariffObj.tariffType === 2 ? 'ПВЗ' : 'Курьер';
              this.updateScanItem(fi, {
                status: 'done',
                badge: `${typeBadge} • ${tariffObj.mgxRows.length} МГХ`,
                badgeType: tariffObj.tariffType === 2 ? 'blue' : 'amber',
                statusText: 'Готово'
              });
              this.updateScanCounts();
            } catch (retryErr) {
              console.warn(`[TariffManager] Повторный сбой "${meta.name}":`, retryErr);
              this.updateScanItem(fi, {
                status: 'error',
                badge: retryErr.name === 'AbortError' ? 'Таймаут' : 'Ошибка API',
                badgeType: 'gray',
                statusText: 'Сбой'
              });
            }
          }
        }

        if (this.tariffs.length > 0) {
          this.tariffs.sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true }));
          this.selectedTariffs = new Set(this.tariffs.map(t => t.uuid));
          this.activeTariffUuid = this.tariffs[0].uuid;
          await this.saveToCache();

          const win = this.modalEl?.querySelector('.tm-window');
          if (win) win.classList.remove('tm-window-scanning');
          this.renderSplitView();
          this.showToast(`Успешно загружено ${this.tariffs.length} тарифов`, 'success');
        } else {
          this.setScanStatus('Не удалось загрузить данные тарифов.', 'error');
        }
      } catch (err) {
        console.error('[TariffManager] Критическая ошибка сканирования:', err);
        this.setScanStatus(`Ошибка: ${err.message || String(err)}`, 'error');
      } finally {
        this.isScanning = false;
        this.removeScanMinibar();
      }
    }

    async executeWriteChanges(modifiedTariffs) {
      this.isWriting = true;
      this.shouldStop = false;

      this.renderWriteView(modifiedTariffs.length);
      this.updateWriteProgress(0, modifiedTariffs.length, `Подготовка к отправке (${modifiedTariffs.length} тарифов)...`);
      this.logWrite(`🚀 Запуск сохранения через API: ${modifiedTariffs.length} тарифов.`);

      let successCount = 0;
      let failCount = 0;

      for (let i = 0; i < modifiedTariffs.length; i++) {
        if (this.shouldStop) {
          this.logWrite(`⏹ Сохранение остановлено пользователем.`);
          break;
        }

        const t = modifiedTariffs[i];
        const wasNew = !!t._isNew;
        const actionLabel = wasNew ? 'Создание' : 'Обновление';
        this.updateWriteProgress(i, modifiedTariffs.length, `${actionLabel} (${i + 1}/${modifiedTariffs.length}): ${t.name}`);
        this.logWrite(`⏳ [${i + 1}/${modifiedTariffs.length}] ${actionLabel}: ${t.name}...`);

        try {
          await this.saveTariffDirectApi(t);
          successCount++;
          t._modified = false;
          t._isNew = false;
          const origCopy = { ...t };
          delete origCopy._raw;
          delete origCopy._original;
          t._original = JSON.parse(JSON.stringify(origCopy));
          this.logWrite(`✅ Успешно (${wasNew ? 'создан' : 'обновлён'}): ${t.name}`);
        } catch (err) {
          failCount++;
          this.logWrite(`❌ Ошибка "${t.name}": ${err.message || String(err)}`);
        }

        this.updateWriteProgress(i + 1, modifiedTariffs.length, `Обработано ${i + 1} из ${modifiedTariffs.length}`);
        await this.delay(80);
      }

      await this.saveToCache();
      this.isWriting = false;

      const stopBtn = this.modalEl?.querySelector('#tm-btn-stop-write');
      if (stopBtn) stopBtn.style.display = 'none';
      const backBtn = this.modalEl?.querySelector('#tm-btn-back-to-tariffs');
      if (backBtn) {
        backBtn.style.display = 'inline-block';
        backBtn.onclick = () => this.renderSplitView();
      }

      this.logWrite(failCount === 0
        ? `🎉 Все тарифы (${successCount}) успешно сохранены на сервере!`
        : `⚠️ Завершено: успешно ${successCount}, ошибок ${failCount}.`
      );
      this.updateWriteProgress(modifiedTariffs.length, modifiedTariffs.length, `Готово!`);
    }

    createModal() {
      this.modalEl = document.createElement('div');
      this.modalEl.id = 'tariff-manager-modal';
      this.modalEl.setAttribute('data-tts-inspector-ignore', 'true');

      this.modalEl.innerHTML = `
        <div class="tm-window">
          <header class="tm-header">
            <div class="tm-header-left">
              <span class="tm-header-tag">ТАРИФЫ</span>
              <div class="tm-header-titles">
                <h1 class="tm-header-title">Управление тарифами</h1>
                <div class="tm-header-subtitle">
                  <span id="tm-cache-text" class="tm-cache-text">Загрузка данных...</span>
                </div>
              </div>
            </div>

            <div class="tm-header-right">
              <div class="tm-vat-control" title="Процент НДС для компенсации затрат (по умолчанию 22%)">
                <span class="tm-vat-label">НДС компенсация:</span>
                <div class="tm-vat-input-wrap">
                  <input type="number" id="tm-vat-rate" class="tm-vat-input" value="${this.vatCompensationRate || 22}" min="0" max="100" step="1">
                  <span class="tm-vat-suffix">%</span>
                </div>
              </div>

              <div class="tm-dropdown-wrap" style="position: relative; display: inline-flex;">
                <button type="button" id="tm-btn-create-tariff" class="tm-btn-action-primary" title="Создать новые тарифы из Excel или вручную">
                  <span>+ Создать</span>
                </button>
                <div id="tm-create-menu" class="tm-dropdown-menu" style="display: none;">
                  <div class="tm-dropdown-section-label">Массовое создание из Excel</div>
                  <button type="button" data-create-excel-type="1">🚚 Курьерская доставка (из Excel)</button>
                  <button type="button" data-create-excel-type="2">📦 Доставка в ПВЗ (из Excel)</button>
                  <div class="tm-dropdown-divider"></div>
                  <div class="tm-dropdown-section-label">Вручную (пустой черновик)</div>
                  <button type="button" data-create-blank-type="1">➕ Пустой тариф (Курьер)</button>
                  <button type="button" data-create-blank-type="2">➕ Пустой тариф (ПВЗ)</button>
                </div>
              </div>
              <input type="file" id="tm-create-excel-input" accept=".xls,.xlsx,.xlsm" style="display: none;">

              <button type="button" id="tm-btn-import-xlsx" class="tm-btn-rescan" title="Загрузить Excel для обновления существующих тарифов">
                <span>📥 Импорт</span>
              </button>
              <input type="file" id="tm-import-file-input" accept=".xls,.xlsx,.xlsm" style="display: none;">

              <button type="button" id="tm-btn-export-xlsx" class="tm-btn-rescan" title="Выгрузить все тарифы в Excel (Курьер + ПВЗ)">
                <span>📤 Экспорт</span>
              </button>

              <button type="button" id="tm-btn-rescan" class="tm-btn-rescan" title="Обновить данные тарифов через API">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21.5 2v6h-6M2.5 22v-6h6M2 11.5a10 10 0 0 1 18.8-4.3M22 12.5a10 10 0 0 1-18.8 4.2"/></svg>
                <span>Синхронизировать</span>
              </button>
              <button type="button" id="tm-btn-close" class="tm-btn-close" title="Закрыть (Esc)">✕</button>
            </div>
          </header>

          <div class="tm-body" id="tm-modal-body"></div>

          <footer class="tm-footer" id="tm-modal-footer">
            <div class="tm-footer-stats" id="tm-footer-stats">
              <span>0 тарифов выбрано</span>
              <span class="tm-dot-sep">•</span>
              <span class="tm-modified-text">0 изменено</span>
            </div>
            <div class="tm-footer-actions">
              <button type="button" id="tm-btn-cancel" class="tm-btn-cancel">Отмена</button>
              <button type="button" id="tm-btn-save" class="tm-btn-save" disabled>Сохранить изменения</button>
            </div>
          </footer>
        </div>
      `;

      this.modalEl.querySelector('#tm-btn-close')?.addEventListener('click', () => this.close());
      this.modalEl.querySelector('#tm-btn-cancel')?.addEventListener('click', () => this.close());
      this.modalEl.querySelector('#tm-btn-rescan')?.addEventListener('click', () => {
        if (this.hasUnsavedChanges()) {
          if (!confirm('Имеются несохраненные правки. Повторная синхронизация сотрет их. Продолжить?')) return;
        }
        this.startScan();
      });

      this.modalEl.querySelector('#tm-btn-save')?.addEventListener('click', () => {
        this.confirmAndWriteChanges();
      });

      this.modalEl.querySelector('#tm-vat-rate')?.addEventListener('input', (e) => {
        const val = parseFloat(e.target.value);
        this.vatCompensationRate = isNaN(val) ? 0 : val;
        this.updateAllCompensations();
      });

      const createBtn = this.modalEl.querySelector('#tm-btn-create-tariff');
      const createMenu = this.modalEl.querySelector('#tm-create-menu');
      const createExcelInp = this.modalEl.querySelector('#tm-create-excel-input');

      createBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        if (createMenu) {
          createMenu.style.display = createMenu.style.display === 'flex' ? 'none' : 'flex';
        }
      });

      createMenu?.querySelectorAll('button[data-create-excel-type]').forEach(btn => {
        btn.addEventListener('click', () => {
          createMenu.style.display = 'none';
          if (typeof XLSX === 'undefined') {
            this.showToast('Библиотека XLSX не загружена в расширении', 'error');
            return;
          }
          this.pendingCreateExcelType = Number(btn.getAttribute('data-create-excel-type')) || 1;
          if (createExcelInp) {
            createExcelInp.value = '';
            createExcelInp.click();
          }
        });
      });

      createExcelInp?.addEventListener('change', (e) => {
        const file = e.target.files?.[0];
        if (file) {
          this.importTariffsFromExcel(file, {
            forceCreateOnly: true,
            forcedType: this.pendingCreateExcelType
          });
        }
      });

      createMenu?.querySelectorAll('button[data-create-blank-type]').forEach(btn => {
        btn.addEventListener('click', async () => {
          createMenu.style.display = 'none';
          const type = Number(btn.getAttribute('data-create-blank-type')) || 1;
          await this.createNewTariffInModal(type);
        });
      });

      this.modalEl.addEventListener('click', (e) => {
        if (createMenu && createMenu.style.display === 'flex' && !createBtn?.contains(e.target)) {
          createMenu.style.display = 'none';
        }
      });

      this.modalEl.querySelector('#tm-btn-export-xlsx')?.addEventListener('click', () => {
        this.exportTariffsToExcel();
      });

      const fileInp = this.modalEl.querySelector('#tm-import-file-input');
      this.modalEl.querySelector('#tm-btn-import-xlsx')?.addEventListener('click', () => {
        if (typeof XLSX === 'undefined') {
          this.showToast('Библиотека XLSX не загружена в расширении', 'error');
          return;
        }
        if (fileInp) {
          fileInp.value = '';
          fileInp.click();
        }
      });
      fileInp?.addEventListener('change', (e) => {
        const file = e.target.files?.[0];
        if (file) {
          this.importTariffsFromExcel(file, {
            forceCreateOnly: false,
            forcedType: null
          });
        }
      });
    }

    renderSplitView() {
      const win = this.modalEl?.querySelector('.tm-window');
      if (win) win.classList.remove('tm-window-scanning');
      this.removeScanMinibar();

      const body = this.modalEl?.querySelector('#tm-modal-body');
      const footer = this.modalEl?.querySelector('#tm-modal-footer');
      if (!body) return;

      if (footer) footer.style.display = 'flex';
      this.updateCacheBadge();

      body.innerHTML = `
        <aside class="tm-sidebar">
          <div class="tm-sidebar-controls">
            <div style="display: flex; align-items: center; gap: 8px;">
              <div class="tm-search-box" style="flex: 1;">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
                <input type="text" id="tm-search-tariffs" class="tm-search-input" placeholder="Поиск по тарифам..." value="${this.escapeHtml(this.searchTerm)}">
              </div>
              <button type="button" id="tm-btn-open-filters" class="tm-btn-filter-trigger ${this.getActiveFiltersCount() > 0 ? 'has-active' : ''}" title="Фильтры">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>
                <span>Фильтры</span>
                ${this.getActiveFiltersCount() > 0 ? `<span class="tm-filter-active-count">${this.getActiveFiltersCount()}</span>` : ''}
              </button>
            </div>

            <div class="tm-sidebar-filter-row" style="padding: 2px 4px; display: flex; justify-content: space-between; align-items: center; color: #64748b; font-size: 11px; font-weight: 700; text-transform: uppercase;">
              <span>Список тарифов</span>
              <span id="tm-active-count-badge" style="font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: #2563eb; font-weight: 700;">${this.tariffs.length} из ${this.tariffs.length}</span>
            </div>
          </div>

          <div class="tm-card-list" id="tm-card-list"></div>

          <div class="tm-sidebar-footer">
            <span class="tm-legend-item"><span class="tm-legend-dot" style="background: #10b981;"></span> новый</span>
            <span class="tm-legend-item"><span class="tm-legend-dot" style="background: #f59e0b;"></span> изменен</span>
            <span class="tm-legend-item"><span class="tm-legend-dot" style="background: #2563eb;"></span> выбран</span>
          </div>
        </aside>

        <section class="tm-main-pane" id="tm-main-pane">
          <div id="tm-sections-container" style="display: flex; flex-direction: column; gap: 16px;"></div>
        </section>
      `;

      body.querySelector('#tm-search-tariffs')?.addEventListener('input', (e) => {
        this.searchTerm = e.target.value.toLowerCase().trim();
        this.renderCardList();
      });

      body.querySelector('#tm-btn-open-filters')?.addEventListener('click', () => {
        this.openFilterModal();
      });

      this.renderCardList();
      this.renderAllSectionsView();
      this.updateFooterStats();
    }

    renderCardList() {
      const container = this.modalEl?.querySelector('#tm-card-list');
      if (!container) return;

      const filtered = this.getFilteredTariffs();
      const countBadge = this.modalEl?.querySelector('#tm-active-count-badge');
      if (countBadge) countBadge.textContent = `${filtered.length} из ${this.tariffs.length}`;

      if (filtered.length === 0) {
        container.innerHTML = `
          <div style="font-size: 12px; color: #94a3b8; text-align: center; padding: 28px 16px;">
            Тарифы не найдены
          </div>
        `;
        return;
      }

      container.innerHTML = filtered.map((t, idx) => {
        const isActive = this.activeTariffUuid === t.uuid;
        const isModified = t._modified;
        const isNew = t._isNew;
        const isPvz = t.tariffType === 2;

        const statusBadgeHtml = isNew
          ? '<span class="tm-card-badge-new">новый</span>'
          : isModified
            ? '<span class="tm-card-badge-modified">изменен</span>'
            : `<span class="tm-card-badge-id">#${idx + 101}</span>`;

        return `
          <div class="tm-tariff-card ${isActive ? 'active' : ''}" data-uuid="${t.uuid}">
            <div class="tm-card-header">
              <span class="tm-card-title" title="${this.escapeHtml(t.name)}">${this.escapeHtml(t.name)}</span>
              <div style="display: flex; align-items: center; gap: 4px; flex-shrink: 0;">
                <span class="tm-card-type-badge ${isPvz ? 'tm-badge-pup' : 'tm-badge-courier'}">${isPvz ? 'ПВЗ' : 'Курьер'}</span>
                ${statusBadgeHtml}
              </div>
            </div>

            <div class="tm-card-subgrid">
              ${!isPvz ? `
                <div class="tm-subgrid-row">
                  <span class="tm-subgrid-col-label">Оплата:</span>
                  <div class="tm-subgrid-col-items">
                    <label class="tm-micro-label">
                      <input type="checkbox" class="tm-micro-chk tm-chk-card" ${t.payment?.card ? 'checked' : ''}>
                      <span>Карта</span>
                    </label>
                    <label class="tm-micro-label">
                      <input type="checkbox" class="tm-micro-chk tm-chk-cash" ${t.payment?.cash ? 'checked' : ''}>
                      <span>Нал</span>
                    </label>
                  </div>
                </div>

                <div class="tm-subgrid-row">
                  <span class="tm-subgrid-col-label">Заявки:</span>
                  <div class="tm-subgrid-col-items">
                    <label class="tm-micro-label">
                      <input type="radio" class="tm-micro-chk tm-radio-sameday" name="orders_${t.uuid}" value="sameDay" ${t.acceptance?.sameDay ? 'checked' : ''}>
                      <span>В день</span>
                    </label>
                    <label class="tm-micro-label">
                      <input type="radio" class="tm-micro-chk tm-radio-nextday" name="orders_${t.uuid}" value="nextDay" ${t.acceptance?.nextDay ? 'checked' : ''}>
                      <span>След.</span>
                    </label>
                  </div>
                </div>

                <div class="tm-subgrid-row">
                  <span class="tm-subgrid-col-label">Продажи:</span>
                  <div class="tm-subgrid-col-items" style="gap: 8px;">
                    <label class="tm-micro-label" title="Исправный товар">
                      <input type="checkbox" class="tm-micro-chk tm-chk-sale-prod" ${t.saleTypes?.product ? 'checked' : ''}>
                      <span>Испр.</span>
                    </label>
                    <label class="tm-micro-label" title="Уцененный товар">
                      <input type="checkbox" class="tm-micro-chk tm-chk-sale-mark" ${t.saleTypes?.markdown ? 'checked' : ''}>
                      <span>Уцен.</span>
                    </label>
                    <label class="tm-micro-label" title="Юридические лица">
                      <input type="checkbox" class="tm-micro-chk tm-chk-sale-legal" ${t.saleTypes?.legal ? 'checked' : ''}>
                      <span>Юр. лица</span>
                    </label>
                    <label class="tm-micro-label" title="Сервисный товар">
                      <input type="checkbox" class="tm-micro-chk tm-chk-sale-serv" ${t.saleTypes?.service ? 'checked' : ''}>
                      <span>Сервис</span>
                    </label>
                  </div>
                </div>
              ` : `
                <div class="tm-subgrid-row">
                  <span class="tm-subgrid-col-label">Доставка:</span>
                  <div class="tm-subgrid-col-items" style="font-size: 11px; color: #475569;">
                    <span>Срок: <b>${this.escapeHtml(t.pvzParams?.deliveryTime || '0')} дн.</b></span>
                    <span>Отсечка: <b>${this.escapeHtml(t.pvzParams?.tariffCutOff || '—')}</b></span>
                  </div>
                </div>
              `}
            </div>
          </div>
        `;
      }).join('');

      container.querySelectorAll('.tm-tariff-card').forEach((card) => {
        const uuid = card.getAttribute('data-uuid');
        const tariff = this.tariffs.find(t => t.uuid === uuid);
        if (!tariff) return;

        card.addEventListener('click', (e) => {
          if (e.target.tagName === 'INPUT' || e.target.closest('label')) return;
          this.activeTariffUuid = uuid;
          this.branchSearchTerm = '';
          this.polygonSearchTerm = '';
          this.renderCardList();
          this.renderAllSectionsView();
        });

        card.querySelector('.tm-chk-card')?.addEventListener('change', (e) => {
          tariff.payment.card = e.target.checked;
          this.checkTariffModified(tariff);
          this.updateFooterStats();
          this.updateCardBadge(card, tariff);
        });

        card.querySelector('.tm-chk-cash')?.addEventListener('change', (e) => {
          tariff.payment.cash = e.target.checked;
          this.checkTariffModified(tariff);
          this.updateFooterStats();
          this.updateCardBadge(card, tariff);
        });

        card.querySelector('.tm-radio-sameday')?.addEventListener('change', (e) => {
          if (e.target.checked) {
            tariff.acceptance.sameDay = true;
            tariff.acceptance.nextDay = false;
            this.checkTariffModified(tariff);
            this.updateFooterStats();
            this.updateCardBadge(card, tariff);
          }
        });

        card.querySelector('.tm-radio-nextday')?.addEventListener('change', (e) => {
          if (e.target.checked) {
            tariff.acceptance.sameDay = false;
            tariff.acceptance.nextDay = true;
            this.checkTariffModified(tariff);
            this.updateFooterStats();
            this.updateCardBadge(card, tariff);
          }
        });

        card.querySelector('.tm-chk-sale-prod')?.addEventListener('change', (e) => {
          tariff.saleTypes.product = e.target.checked;
          this.checkTariffModified(tariff);
          this.updateFooterStats();
          this.updateCardBadge(card, tariff);
        });

        card.querySelector('.tm-chk-sale-mark')?.addEventListener('change', (e) => {
          tariff.saleTypes.markdown = e.target.checked;
          this.checkTariffModified(tariff);
          this.updateFooterStats();
          this.updateCardBadge(card, tariff);
        });

        card.querySelector('.tm-chk-sale-legal')?.addEventListener('change', (e) => {
          tariff.saleTypes.legal = e.target.checked;
          this.checkTariffModified(tariff);
          this.updateFooterStats();
          this.updateCardBadge(card, tariff);
        });

        card.querySelector('.tm-chk-sale-serv')?.addEventListener('change', (e) => {
          tariff.saleTypes.service = e.target.checked;
          this.checkTariffModified(tariff);
          this.updateFooterStats();
          this.updateCardBadge(card, tariff);
        });
      });
    }

    renderAllSectionsView() {
      const container = this.modalEl?.querySelector('#tm-sections-container');
      if (!container) return;

      const activeTariff = this.getActiveTariff();
      if (!activeTariff) {
        container.innerHTML = `<div style="font-size: 13px; color: #94a3b8; padding: 40px; text-align: center;">Выберите тариф в списке слева или нажмите «+ Создать» / «📥 Импорт»</div>`;
        return;
      }

      const isPvz = activeTariff.tariffType === 2;
      const mgxSource = activeTariff.mgxRows || [];
      const intervalsSource = activeTariff.intervals || [];
      const floorSource = activeTariff.floorRows || [];

      const currentToday = this.getTodayDateLocal();
      const initialDate = (activeTariff.startDate && activeTariff.startDate >= currentToday) 
        ? activeTariff.startDate 
        : currentToday;

      container.innerHTML = `
        <!-- БЛОК 0: Редактирование названия и типа тарифа -->
        <div class="tm-section-box">
          <div class="tm-section-header">
            <div class="tm-section-title-wrap" style="width: 100%; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px;">
              <div class="tm-floating-field" style="flex: 1; min-width: 280px; max-width: 600px;">
                <label class="tm-floating-label">Название тарифа (редактируемое)</label>
                <input type="text" id="tm-tariff-name-input" class="tm-floating-input highlight-focus" value="${this.escapeHtml(activeTariff.name)}" placeholder="Введите наименование тарифа">
              </div>
              <div style="display: flex; align-items: center; gap: 8px;">
                <span class="tm-card-type-badge ${isPvz ? 'tm-badge-pup' : 'tm-badge-courier'}" style="font-size: 12px; padding: 4px 10px;">
                  ${isPvz ? '📦 Доставка в ПВЗ' : '🚚 Курьерская доставка'}
                </span>
                <span class="tm-section-badge">${activeTariff._isNew ? 'НОВЫЙ ЧЕРНОВИК' : 'ID: ' + activeTariff.uuid.slice(-8)}</span>
              </div>
            </div>
          </div>
        </div>

        ${isPvz ? `
        <!-- БЛОК ПВЗ: Специфичные параметры тарифа -->
        <div class="tm-section-box">
          <div class="tm-section-header">
            <div class="tm-section-title-wrap">
              <span class="tm-section-title">Параметры доставки в ПВЗ</span>
              <span class="tm-section-badge">Специфика ПВЗ</span>
            </div>
          </div>

          <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 14px;">
            <div class="tm-floating-field" style="width: 100%;">
              <label class="tm-floating-label">Срок доставки (дней)</label>
              <input type="number" id="tm-pvz-delivery-time" class="tm-floating-input" value="${this.escapeHtml(activeTariff.pvzParams?.deliveryTime || '0')}" min="0">
            </div>
            <div class="tm-floating-field" style="width: 100%;">
              <label class="tm-floating-label">Отсечка заказа (CutOff)</label>
              <input type="time" id="tm-pvz-cutoff" class="tm-floating-input" value="${this.escapeHtml(activeTariff.pvzParams?.tariffCutOff || '')}">
            </div>
            <div class="tm-floating-field" style="width: 100%;">
              <label class="tm-floating-label">Макс. стоимость заказа (₽)</label>
              <input type="text" id="tm-pvz-price-limit" class="tm-floating-input" value="${this.escapeHtml(activeTariff.pvzParams?.priceLimit || '')}" placeholder="Без лимита">
            </div>
          </div>
        </div>
        ` : ''}

        <!-- БЛОК 1: МГХ сетка -->
        <div class="tm-section-box">
          <div class="tm-section-header">
            <div class="tm-section-title-wrap">
              <h2 class="tm-section-title">Установка цен по МГХ сетке</h2>
              <span class="tm-section-badge-blue">${mgxSource.length} градаций</span>
            </div>
          </div>

          <div class="tm-table-frame">
            <table class="tm-table">
              <thead>
                <tr>
                  <th style="width: 120px;">Макс. вес</th>
                  <th style="width: 110px;">Макс. объем</th>
                  <th style="text-align: right;">Внутренняя цена, ₽</th>
                  <th style="text-align: right;">Цена покупателя, ₽</th>
                  <th style="text-align: right;">Возврат, ₽</th>
                  <th style="width: 100px; text-align: right;">Дельта</th>
                  <th style="width: 115px; text-align: right;">Компенсация</th>
                </tr>
              </thead>
              <tbody id="tm-mgx-tbody">
                ${mgxSource.map((r, idx) => {
                  const deltaRes = this.calculateDelta(r.customer, r.internal);
                  const compRes = this.calculateCompensation(r.customer, r.internal);

                  return `
                    <tr data-idx="${idx}">
                      <td style="font-weight: 600; color: #0f172a;">
                        ${this.escapeHtml(this.formatWeightLabel(r.weight))}
                      </td>
                      <td style="color: #64748b; font-weight: 500;">
                        ${this.escapeHtml(this.formatVolumeLabel(r.volume))}
                      </td>
                      <td style="text-align: right;">
                        <input type="text" class="tm-num-input tm-inp-mgx-internal" value="${this.escapeHtml(r.internal)}" placeholder="0">
                      </td>
                      <td style="text-align: right;">
                        <input type="text" class="tm-num-input highlight-focus tm-inp-mgx-customer" value="${this.escapeHtml(r.customer)}" placeholder="0">
                      </td>
                      <td style="text-align: right;">
                        <input type="text" class="tm-num-input tm-inp-mgx-return" value="${this.escapeHtml(r.return)}" placeholder="0">
                      </td>
                      <td style="text-align: right;">
                        <span class="${deltaRes.className} tm-mgx-delta">${deltaRes.text}</span>
                      </td>
                      <td style="text-align: right;">
                        <span class="${compRes.className} tm-mgx-compensation">${compRes.text}</span>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>

        <!-- БЛОК: Зоны доставки и филиалы обслуживания -->
        <div class="tm-section-box">
          <div class="tm-section-header">
            <div class="tm-section-title-wrap">
              <span class="tm-section-title">Зоны доставки и филиалы обслуживания</span>
              <span class="tm-section-badge" id="tm-geo-badge">0 фил. / 0 зон</span>
            </div>
            <span class="tm-section-subtext">Настройка привязки складов и географических полигонов</span>
          </div>

          <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 16px;">
            <!-- Филиалы -->
            <div class="tm-sub-panel">
              <div class="tm-sub-panel-head">
                <span class="tm-sub-panel-title">Филиалы (приоритет отгрузки)</span>
                <div style="display: flex; gap: 6px;">
                  <button type="button" class="tm-btn-sub-action" id="tm-branches-select-all">Все</button>
                  <button type="button" class="tm-btn-sub-action" id="tm-branches-clear-all">Сброс</button>
                </div>
              </div>
              <div class="tm-sub-search-wrap">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
                <input type="text" id="tm-branches-search" class="tm-sub-search-input" placeholder="Поиск по филиалам..." value="${this.escapeHtml(this.branchSearchTerm)}">
              </div>
              <div class="tm-items-scrollable" id="tm-branches-list"></div>
            </div>

            <!-- Зоны доставки (Полигоны) -->
            <div class="tm-sub-panel">
              <div class="tm-sub-panel-head">
                <span class="tm-sub-panel-title">Зоны доставки (полигоны)</span>
                <div style="display: flex; gap: 6px;">
                  <button type="button" class="tm-btn-sub-action" id="tm-polys-select-all">Все</button>
                  <button type="button" class="tm-btn-sub-action" id="tm-polys-clear-all">Сброс</button>
                </div>
              </div>
              <div class="tm-sub-search-wrap">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
                <input type="text" id="tm-polys-search" class="tm-sub-search-input" placeholder="Поиск по полигонам..." value="${this.escapeHtml(this.polygonSearchTerm)}">
              </div>
              <div class="tm-items-scrollable" id="tm-polys-list"></div>
            </div>
          </div>
        </div>

        ${!isPvz ? `
        <!-- БЛОК 2: Интервалы доставки (для курьерских тарифов) -->
        <div class="tm-section-box">
          <div class="tm-section-header">
            <div class="tm-section-title-wrap">
              <span class="tm-section-title">Интервалы доставки</span>
              <span class="tm-section-badge">${intervalsSource.filter(x => x.enabled !== false).length} из ${intervalsSource.length} вкл</span>
            </div>
          </div>

          <div class="tm-table-frame">
            <table class="tm-table">
              <thead>
                <tr style="height: 32px;">
                  <th style="width: 38px;">Вкл</th>
                  <th>Слот доставки</th>
                  <th>Прием заказов</th>
                  <th style="text-align: right;">Внутренняя цена, ₽</th>
                  <th style="text-align: right;">Цена покупателя, ₽</th>
                  <th style="width: 100px; text-align: right;">ДЕЛЬТА</th>
                  <th style="width: 115px; text-align: right;">КОМПЕНСАЦИЯ</th>
                </tr>
              </thead>
              <tbody id="tm-intervals-tbody">
                ${intervalsSource.map((inv, idx) => {
                  const invDelta = this.calculateDelta(inv.priceAdjustment, inv.internalPriceAdjustment);
                  const invComp = this.calculateCompensation(inv.priceAdjustment, inv.internalPriceAdjustment);
                  const isChecked = inv.enabled !== false;

                  return `
                    <tr data-idx="${idx}" class="${isChecked ? '' : 'tm-row-inactive'}" style="${isChecked ? '' : 'opacity: 0.55;'}">
                      <td style="width: 38px;">
                        <label style="cursor: pointer; display: flex; align-items: center;">
                          <input type="checkbox" class="tm-micro-chk tm-chk-interval" ${isChecked ? 'checked' : ''} style="width: 15px; height: 15px;">
                        </label>
                      </td>
                      <td style="font-weight: 600; color: #0f172a;">
                        ${inv.startTime || '—'} – ${inv.endTime || '—'}
                      </td>
                      <td style="color: #64748b;">
                        ${inv.orderBefore || '—'}
                      </td>
                      <td style="text-align: right;">
                        <input type="text" class="tm-num-input tm-inp-inv-int" style="width: 110px; height: 32px;" value="${this.escapeHtml(inv.internalPriceAdjustment || '0')}">
                      </td>
                      <td style="text-align: right;">
                        <input type="text" class="tm-num-input highlight-focus tm-inp-inv-cust" style="width: 110px; height: 32px;" value="${this.escapeHtml(inv.priceAdjustment || '0')}">
                      </td>
                      <td style="text-align: right;">
                        <span class="${invDelta.className} tm-inv-delta">${invDelta.text}</span>
                      </td>
                      <td style="text-align: right;">
                        <span class="${invComp.className} tm-inv-compensation">${invComp.text}</span>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>

        <!-- БЛОК 3: Подъем на этаж (для курьерских тарифов) -->
        <div class="tm-section-box">
          <div class="tm-section-header" style="border-bottom: 1px solid #e2e8f0; padding-bottom: 12px;">
            <div class="tm-section-title-wrap">
              <h3 class="tm-section-title">Подъем на этаж</h3>
              <span class="tm-section-badge">${floorSource.length} градаций МГХ</span>
            </div>
            <span class="tm-section-subtext">Лифт и ручной подъем</span>
          </div>

          <div style="display: flex; flex-direction: column; gap: 8px;">
            <div style="display: flex; flex-direction: column; gap: 2px;">
              <h4 style="font-size: 13px; font-weight: 600; color: #334155; margin: 0;">Стоимость подъема на лифте, руб</h4>
            </div>

            ${(() => {
              const liftDelta = this.calculateDelta(activeTariff.elevatorPrice?.customer, activeTariff.elevatorPrice?.internal);
              const liftComp = this.calculateCompensation(activeTariff.elevatorPrice?.customer, activeTariff.elevatorPrice?.internal);
              return `
                <div style="display: flex; align-items: center; gap: 14px; padding-top: 6px; flex-wrap: wrap;">
                  <div class="tm-floating-field">
                    <label class="tm-floating-label">Внутренняя</label>
                    <input type="text" id="tm-lift-internal" class="tm-floating-input" value="${this.escapeHtml(activeTariff.elevatorPrice?.internal || '0')}">
                  </div>

                  <div class="tm-floating-field">
                    <label class="tm-floating-label">Для клиента</label>
                    <input type="text" id="tm-lift-customer" class="tm-floating-input highlight-focus" value="${this.escapeHtml(activeTariff.elevatorPrice?.customer || '0')}">
                  </div>

                  <div class="tm-floating-field" style="width: 140px;">
                    <label class="tm-floating-label">Дельта</label>
                    <div class="tm-floating-input tm-floating-display">
                      <span id="tm-lift-delta" class="${liftDelta.className}">${liftDelta.text}</span>
                    </div>
                  </div>

                  <div class="tm-floating-field" style="width: 150px;">
                    <label class="tm-floating-label">Компенсация</label>
                    <div class="tm-floating-input tm-floating-display">
                      <span id="tm-lift-compensation" class="${liftComp.className}">${liftComp.text}</span>
                    </div>
                  </div>
                </div>
              `;
            })()}
          </div>

          <div style="display: flex; flex-direction: column; gap: 8px; padding-top: 8px;">
            <div style="display: flex; flex-direction: column; gap: 2px;">
              <h4 style="font-size: 13px; font-weight: 600; color: #334155; margin: 0;">Стоимость подъема по лестнице</h4>
            </div>

            <div class="tm-table-frame">
              <div style="overflow-x: auto;">
                <table class="tm-table">
                  <thead>
                    <tr style="height: 32px;">
                      <th>МАКС. ВЕС, КГ</th>
                      <th>МАКС. ОБЪЕМ, М³</th>
                      <th style="text-align: right;">ВНУТР. ЗА ЭТАЖ, ₽</th>
                      <th style="text-align: center;">С ЭТАЖА (ВНУТР.)</th>
                      <th style="text-align: right;">КЛИЕНТУ ЗА ЭТАЖ, ₽</th>
                      <th style="text-align: center;">С ЭТАЖА (КЛИЕНТ)</th>
                      <th style="width: 100px; text-align: right;">ДЕЛЬТА</th>
                      <th style="width: 115px; text-align: right;">КОМПЕНСАЦИЯ</th>
                    </tr>
                  </thead>
                  <tbody id="tm-floor-tbody">
                    ${floorSource.map((fl, idx) => {
                      const floorDelta = this.calculateDelta(fl.customerPrice, fl.internalPrice);
                      const floorComp = this.calculateCompensation(fl.customerPrice, fl.internalPrice);

                      return `
                        <tr data-idx="${idx}">
                          <td style="font-weight: 600; color: #0f172a;">
                            ${fl.weight || '—'}
                          </td>
                          <td style="color: #64748b;">
                            ${fl.volume || '—'}
                          </td>
                          <td style="text-align: right;">
                            <input type="text" class="tm-stairs-input tm-stairs-int" placeholder="-" value="${this.escapeHtml(fl.internalPrice || '')}">
                          </td>
                          <td style="text-align: center;">
                            <input type="text" class="tm-stairs-input tm-stairs-input-short tm-stairs-int-th" placeholder="-" value="${this.escapeHtml(fl.internalThreshold || '')}">
                          </td>
                          <td style="text-align: right;">
                            <input type="text" class="tm-stairs-input highlight-focus tm-stairs-cust" placeholder="-" value="${this.escapeHtml(fl.customerPrice || '')}">
                          </td>
                          <td style="text-align: center;">
                            <input type="text" class="tm-stairs-input tm-stairs-input-short tm-stairs-cust-th" placeholder="-" value="${this.escapeHtml(fl.customerThreshold || '')}">
                          </td>
                          <td style="text-align: right;">
                            <span class="${floorDelta.className} tm-floor-delta">${floorDelta.text}</span>
                          </td>
                          <td style="text-align: right;">
                            <span class="${floorComp.className} tm-floor-compensation">${floorComp.text}</span>
                          </td>
                        </tr>
                      `;
                    }).join('')}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
        ` : ''}

        <!-- БЛОК 4: Дата и время вступления в силу -->
        <div class="tm-section-box">
          <div class="tm-section-header">
            <span class="tm-section-title">Дата и время вступления в силу</span>
            <span class="tm-section-subtext">(Дата начала действия тарифа)</span>
          </div>

          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 14px; max-width: 420px;">
            <input type="date" id="tm-validity-date" class="tm-floating-input" value="${initialDate}">
            <input type="time" id="tm-validity-time" class="tm-floating-input" value="${activeTariff.startTime || '00:00'}">
          </div>
        </div>
      `;

      this.bindAllSectionsEvents(container, activeTariff);
    }

    renderBranchesSubList(activeTariff) {
      const listEl = this.modalEl?.querySelector('#tm-branches-list');
      if (!listEl) return;

      const q = (this.branchSearchTerm || '').toLowerCase().trim();
      let branches = [...(activeTariff.branches || [])];

      branches.sort((a, b) => {
        const prA = Number(a.priority) || 0;
        const prB = Number(b.priority) || 0;
        const aActive = prA > 0;
        const bActive = prB > 0;

        if (aActive && !bActive) return -1;
        if (!aActive && bActive) return 1;
        if (aActive && bActive && prA !== prB) return prA - prB;
        return (a.name || '').localeCompare(b.name || '', 'ru', { numeric: true });
      });

      if (q) {
        branches = branches.filter(b => (b.name || '').toLowerCase().includes(q));
      }

      if (!branches.length) {
        listEl.innerHTML = `<div class="tm-empty-notice">Филиалы не найдены</div>`;
        return;
      }

      listEl.innerHTML = branches.map((b) => {
        const isSelected = (Number(b.priority) || 0) > 0;
        return `
          <div class="tm-branch-item ${isSelected ? 'tm-item-selected' : ''}" data-branch-id="${this.escapeHtml(b.branchId)}">
            <label class="tm-checkbox-row">
              <input type="checkbox" class="tm-branch-chk tm-micro-chk" ${isSelected ? 'checked' : ''}>
              <span class="tm-branch-name" title="${this.escapeHtml(b.name)}">${this.escapeHtml(b.name)}</span>
            </label>
            <div class="tm-branch-pr-wrap">
              <span style="font-size: 11px; color: #64748b;">Приоритет:</span>
              <input type="number" class="tm-branch-pr-input" min="0" max="99" value="${b.priority || 0}">
            </div>
          </div>
        `;
      }).join('');

      listEl.querySelectorAll('.tm-branch-item').forEach((item) => {
        const branchId = item.getAttribute('data-branch-id');
        const branch = activeTariff.branches.find(b => b.branchId === branchId);
        if (!branch) return;

        const chk = item.querySelector('.tm-branch-chk');
        const prInp = item.querySelector('.tm-branch-pr-input');

        chk?.addEventListener('change', (e) => {
          const isChecked = e.target.checked;
          branch.priority = isChecked ? (parseInt(prInp.value, 10) > 0 ? parseInt(prInp.value, 10) : 1) : 0;
          this.checkTariffModified(activeTariff);
          this.updateFooterStats();
          this.updateActiveCardBadges();
          this.updateGeoBadge(activeTariff);
          this.renderBranchesSubList(activeTariff);
        });

        prInp?.addEventListener('input', (e) => {
          const prVal = parseInt(e.target.value, 10) || 0;
          branch.priority = prVal;
          if (chk) chk.checked = prVal > 0;
          this.checkTariffModified(activeTariff);
          this.updateFooterStats();
          this.updateActiveCardBadges();
          this.updateGeoBadge(activeTariff);
        });

        prInp?.addEventListener('change', () => {
          this.renderBranchesSubList(activeTariff);
        });
      });
    }

    renderPolygonsSubList(activeTariff) {
      const listEl = this.modalEl?.querySelector('#tm-polys-list');
      if (!listEl) return;

      const q = (this.polygonSearchTerm || '').toLowerCase().trim();
      let polys = [...(activeTariff.polygons || [])];

      polys.sort((a, b) => {
        if (a.isSelected && !b.isSelected) return -1;
        if (!a.isSelected && b.isSelected) return 1;
        return (a.name || '').localeCompare(b.name || '', 'ru', { numeric: true });
      });

      if (q) {
        polys = polys.filter(p => (p.name || '').toLowerCase().includes(q));
      }

      if (!polys.length) {
        listEl.innerHTML = `<div class="tm-empty-notice">Зоны доставки не найдены</div>`;
        return;
      }

      listEl.innerHTML = polys.map((p) => `
        <div class="tm-poly-item ${p.isSelected ? 'tm-item-selected' : ''}" data-polygon-id="${this.escapeHtml(p.polygonId)}">
          <label class="tm-checkbox-row">
            <input type="checkbox" class="tm-poly-chk tm-micro-chk" ${p.isSelected ? 'checked' : ''}>
            <span class="tm-poly-name" title="${this.escapeHtml(p.name)}">${this.escapeHtml(p.name)}</span>
          </label>
        </div>
      `).join('');

      listEl.querySelectorAll('.tm-poly-item').forEach((item) => {
        const polygonId = item.getAttribute('data-polygon-id');
        const poly = activeTariff.polygons.find(p => p.polygonId === polygonId);
        if (!poly) return;

        const chk = item.querySelector('.tm-poly-chk');
        chk?.addEventListener('change', (e) => {
          poly.isSelected = e.target.checked;
          this.checkTariffModified(activeTariff);
          this.updateFooterStats();
          this.updateActiveCardBadges();
          this.updateGeoBadge(activeTariff);
          this.renderPolygonsSubList(activeTariff);
        });
      });
    }

    updateGeoBadge(activeTariff) {
      const badge = this.modalEl?.querySelector('#tm-geo-badge');
      if (badge && activeTariff) {
        const brCount = (activeTariff.branches || []).filter(b => (Number(b.priority) || 0) > 0).length;
        const polyCount = (activeTariff.polygons || []).filter(p => p.isSelected).length;
        badge.textContent = `${brCount} фил. / ${polyCount} зон`;
      }
    }

    bindAllSectionsEvents(container, activeTariff) {
      const nameInput = container.querySelector('#tm-tariff-name-input');
      nameInput?.addEventListener('input', (e) => {
        activeTariff.name = e.target.value.trim() || e.target.value;
        this.checkTariffModified(activeTariff);
        this.updateFooterStats();
        this.updateActiveCardBadges();

        const card = this.modalEl?.querySelector(`.tm-tariff-card[data-uuid="${activeTariff.uuid}"]`);
        const cardTitle = card?.querySelector('.tm-card-title');
        if (cardTitle) {
          cardTitle.textContent = activeTariff.name;
          cardTitle.title = activeTariff.name;
        }
      });

      container.querySelector('#tm-pvz-delivery-time')?.addEventListener('input', (e) => {
        activeTariff.pvzParams.deliveryTime = e.target.value.trim();
        this.checkTariffModified(activeTariff);
        this.updateFooterStats();
        this.updateActiveCardBadges();
      });

      container.querySelector('#tm-pvz-cutoff')?.addEventListener('input', (e) => {
        activeTariff.pvzParams.tariffCutOff = e.target.value.trim();
        this.checkTariffModified(activeTariff);
        this.updateFooterStats();
        this.updateActiveCardBadges();
      });

      container.querySelector('#tm-pvz-price-limit')?.addEventListener('input', (e) => {
        activeTariff.pvzParams.priceLimit = e.target.value.trim();
        this.checkTariffModified(activeTariff);
        this.updateFooterStats();
        this.updateActiveCardBadges();
      });

      this.renderBranchesSubList(activeTariff);
      this.renderPolygonsSubList(activeTariff);
      this.updateGeoBadge(activeTariff);

      const branchSearchInput = container.querySelector('#tm-branches-search');
      branchSearchInput?.addEventListener('input', (e) => {
        this.branchSearchTerm = e.target.value;
        this.renderBranchesSubList(activeTariff);
      });

      const polySearchInput = container.querySelector('#tm-polys-search');
      polySearchInput?.addEventListener('input', (e) => {
        this.polygonSearchTerm = e.target.value;
        this.renderPolygonsSubList(activeTariff);
      });

      container.querySelector('#tm-branches-select-all')?.addEventListener('click', () => {
        (activeTariff.branches || []).forEach(b => {
          if (!b.priority || b.priority <= 0) b.priority = 1;
        });
        this.checkTariffModified(activeTariff);
        this.updateFooterStats();
        this.updateActiveCardBadges();
        this.updateGeoBadge(activeTariff);
        this.renderBranchesSubList(activeTariff);
      });

      container.querySelector('#tm-branches-clear-all')?.addEventListener('click', () => {
        (activeTariff.branches || []).forEach(b => { b.priority = 0; });
        this.checkTariffModified(activeTariff);
        this.updateFooterStats();
        this.updateActiveCardBadges();
        this.updateGeoBadge(activeTariff);
        this.renderBranchesSubList(activeTariff);
      });

      container.querySelector('#tm-polys-select-all')?.addEventListener('click', () => {
        (activeTariff.polygons || []).forEach(p => { p.isSelected = true; });
        this.checkTariffModified(activeTariff);
        this.updateFooterStats();
        this.updateActiveCardBadges();
        this.updateGeoBadge(activeTariff);
        this.renderPolygonsSubList(activeTariff);
      });

      container.querySelector('#tm-polys-clear-all')?.addEventListener('click', () => {
        (activeTariff.polygons || []).forEach(p => { p.isSelected = false; });
        this.checkTariffModified(activeTariff);
        this.updateFooterStats();
        this.updateActiveCardBadges();
        this.updateGeoBadge(activeTariff);
        this.renderPolygonsSubList(activeTariff);
      });

      container.querySelectorAll('#tm-mgx-tbody tr').forEach((tr) => {
        const idx = parseInt(tr.getAttribute('data-idx'), 10);
        const inpInternal = tr.querySelector('.tm-inp-mgx-internal');
        const inpCustomer = tr.querySelector('.tm-inp-mgx-customer');
        const inpReturn = tr.querySelector('.tm-inp-mgx-return');
        const deltaEl = tr.querySelector('.tm-mgx-delta');
        const compEl = tr.querySelector('.tm-mgx-compensation');

        const updateStats = () => {
          const deltaRes = this.calculateDelta(inpCustomer?.value, inpInternal?.value);
          const compRes = this.calculateCompensation(inpCustomer?.value, inpInternal?.value);
          if (deltaEl) {
            deltaEl.textContent = deltaRes.text;
            deltaEl.className = `${deltaRes.className} tm-mgx-delta`;
          }
          if (compEl) {
            compEl.textContent = compRes.text;
            compEl.className = `${compRes.className} tm-mgx-compensation`;
          }
        };

        const handleInput = (key, el) => {
          el?.addEventListener('input', (e) => {
            if (activeTariff.mgxRows && activeTariff.mgxRows[idx]) {
              activeTariff.mgxRows[idx][key] = e.target.value.trim();
              this.checkTariffModified(activeTariff);
            }
            updateStats();
            this.updateFooterStats();
            this.updateActiveCardBadges();
          });
        };

        handleInput('internal', inpInternal);
        handleInput('customer', inpCustomer);
        handleInput('return', inpReturn);
      });

      container.querySelectorAll('#tm-intervals-tbody tr').forEach((tr) => {
        const idx = parseInt(tr.getAttribute('data-idx'), 10);
        const chk = tr.querySelector('.tm-chk-interval');
        const inpInt = tr.querySelector('.tm-inp-inv-int');
        const inpCust = tr.querySelector('.tm-inp-inv-cust');
        const deltaEl = tr.querySelector('.tm-inv-delta');
        const compEl = tr.querySelector('.tm-inv-compensation');

        const updateStats = () => {
          const deltaRes = this.calculateDelta(inpCust?.value, inpInt?.value);
          const compRes = this.calculateCompensation(inpCust?.value, inpInt?.value);
          if (deltaEl) {
            deltaEl.textContent = deltaRes.text;
            deltaEl.className = `${deltaRes.className} tm-inv-delta`;
          }
          if (compEl) {
            compEl.textContent = compRes.text;
            compEl.className = `${compRes.className} tm-inv-compensation`;
          }
        };

        chk?.addEventListener('change', (e) => {
          const isEnabled = e.target.checked;
          tr.style.opacity = isEnabled ? '1' : '0.55';
          if (activeTariff.intervals && activeTariff.intervals[idx]) {
            activeTariff.intervals[idx].enabled = isEnabled;
            this.checkTariffModified(activeTariff);
          }
          this.updateFooterStats();
          this.updateActiveCardBadges();
        });

        inpInt?.addEventListener('input', (e) => {
          if (activeTariff.intervals && activeTariff.intervals[idx]) {
            activeTariff.intervals[idx].internalPriceAdjustment = e.target.value.trim();
            this.checkTariffModified(activeTariff);
          }
          updateStats();
          this.updateFooterStats();
          this.updateActiveCardBadges();
        });

        inpCust?.addEventListener('input', (e) => {
          if (activeTariff.intervals && activeTariff.intervals[idx]) {
            activeTariff.intervals[idx].priceAdjustment = e.target.value.trim();
            this.checkTariffModified(activeTariff);
          }
          updateStats();
          this.updateFooterStats();
          this.updateActiveCardBadges();
        });
      });

      const updateLiftStats = () => {
        const valInt = container.querySelector('#tm-lift-internal')?.value;
        const valCust = container.querySelector('#tm-lift-customer')?.value;
        const deltaRes = this.calculateDelta(valCust, valInt);
        const compRes = this.calculateCompensation(valCust, valInt);
        const deltaEl = container.querySelector('#tm-lift-delta');
        const compEl = container.querySelector('#tm-lift-compensation');
        if (deltaEl) {
          deltaEl.textContent = deltaRes.text;
          deltaEl.className = deltaRes.className;
        }
        if (compEl) {
          compEl.textContent = compRes.text;
          compEl.className = compRes.className;
        }
      };

      container.querySelector('#tm-lift-internal')?.addEventListener('input', (e) => {
        activeTariff.elevatorPrice.internal = e.target.value.trim();
        this.checkTariffModified(activeTariff);
        updateLiftStats();
        this.updateFooterStats();
        this.updateActiveCardBadges();
      });

      container.querySelector('#tm-lift-customer')?.addEventListener('input', (e) => {
        activeTariff.elevatorPrice.customer = e.target.value.trim();
        this.checkTariffModified(activeTariff);
        updateLiftStats();
        this.updateFooterStats();
        this.updateActiveCardBadges();
      });

      container.querySelectorAll('#tm-floor-tbody tr').forEach((tr) => {
        const idx = parseInt(tr.getAttribute('data-idx'), 10);
        const deltaEl = tr.querySelector('.tm-floor-delta');
        const compEl = tr.querySelector('.tm-floor-compensation');

        const updateStats = () => {
          const valInt = tr.querySelector('.tm-stairs-int')?.value;
          const valCust = tr.querySelector('.tm-stairs-cust')?.value;
          const deltaRes = this.calculateDelta(valCust, valInt);
          const compRes = this.calculateCompensation(valCust, valInt);
          if (deltaEl) {
            deltaEl.textContent = deltaRes.text;
            deltaEl.className = `${deltaRes.className} tm-floor-delta`;
          }
          if (compEl) {
            compEl.textContent = compRes.text;
            compEl.className = `${compRes.className} tm-floor-compensation`;
          }
        };

        const bindField = (sel, key, isPrice = false) => {
          tr.querySelector(sel)?.addEventListener('input', (e) => {
            if (activeTariff.floorRows && activeTariff.floorRows[idx]) {
              activeTariff.floorRows[idx][key] = e.target.value.trim();
              this.checkTariffModified(activeTariff);
            }
            if (isPrice) updateStats();
            this.updateFooterStats();
            this.updateActiveCardBadges();
          });
        };

        bindField('.tm-stairs-int', 'internalPrice', true);
        bindField('.tm-stairs-int-th', 'internalThreshold', false);
        bindField('.tm-stairs-cust', 'customerPrice', true);
        bindField('.tm-stairs-cust-th', 'customerThreshold', false);
      });

      container.querySelector('#tm-validity-date')?.addEventListener('change', (e) => {
        this.startDate = e.target.value;
        activeTariff.startDate = e.target.value;
        this.checkTariffModified(activeTariff);
        this.updateFooterStats();
        this.updateActiveCardBadges();
      });

      container.querySelector('#tm-validity-time')?.addEventListener('change', (e) => {
        this.startTime = e.target.value;
        activeTariff.startTime = e.target.value;
        this.checkTariffModified(activeTariff);
        this.updateFooterStats();
        this.updateActiveCardBadges();
      });
    }

    parsePrice(val) {
      if (val === undefined || val === null) return NaN;
      const s = String(val).replace(/\s+/g, '').replace(',', '.');
      const num = parseFloat(s);
      return isNaN(num) ? NaN : num;
    }

    calculateDelta(customer, internal) {
      const c = this.parsePrice(customer);
      const i = this.parsePrice(internal);
      if (isNaN(c) && isNaN(i)) {
        return { text: '—', value: 0, className: 'tm-delta-zero' };
      }
      const numCust = isNaN(c) ? 0 : c;
      const numInt = isNaN(i) ? 0 : i;
      const delta = numCust - numInt;
      if (delta > 0) {
        return { text: `+${delta.toLocaleString('ru-RU')} ₽`, value: delta, className: 'tm-delta-positive' };
      } else if (delta < 0) {
        return { text: `${delta.toLocaleString('ru-RU')} ₽`, value: delta, className: 'tm-delta-negative' };
      } else {
        return { text: '0 ₽', value: 0, className: 'tm-delta-zero' };
      }
    }

    calculateCompensation(customer, internal, threshold = this.vatCompensationRate) {
      const c = this.parsePrice(customer);
      const i = this.parsePrice(internal);

      if (isNaN(c) && isNaN(i)) {
        return { text: '—', value: null, className: 'tm-comp-neutral' };
      }

      const numCust = isNaN(c) ? 0 : c;
      const numInt = isNaN(i) ? 0 : i;

      if (numInt === 0 && numCust === 0) {
        return { text: '—', value: 0, className: 'tm-comp-neutral' };
      }

      if (numInt === 0 && numCust > 0) {
        const isBelow = 100 < threshold;
        return { text: '+100.0%', value: 100, className: isBelow ? 'tm-comp-below' : 'tm-comp-above' };
      }

      if (numInt > 0 && numCust === 0) {
        return { text: '-100.0%', value: -100, className: 'tm-comp-below' };
      }

      const compVal = ((numCust / numInt) - 1) * 100;
      const sign = compVal > 0 ? '+' : '';
      const text = `${sign}${compVal.toFixed(1)}%`;
      const isBelow = compVal < threshold;

      return {
        text,
        value: compVal,
        className: isBelow ? 'tm-comp-below' : 'tm-comp-above'
      };
    }

    updateAllCompensations() {
      if (!this.modalEl) return;

      this.modalEl.querySelectorAll('#tm-mgx-tbody tr').forEach((tr) => {
        const inpCust = tr.querySelector('.tm-inp-mgx-customer');
        const inpInt = tr.querySelector('.tm-inp-mgx-internal');
        const compEl = tr.querySelector('.tm-mgx-compensation');
        if (compEl) {
          const compRes = this.calculateCompensation(inpCust?.value, inpInt?.value);
          compEl.textContent = compRes.text;
          compEl.className = `${compRes.className} tm-mgx-compensation`;
        }
      });

      this.modalEl.querySelectorAll('#tm-intervals-tbody tr').forEach((tr) => {
        const inpCust = tr.querySelector('.tm-inp-inv-cust');
        const inpInt = tr.querySelector('.tm-inp-inv-int');
        const compEl = tr.querySelector('.tm-inv-compensation');
        if (compEl) {
          const compRes = this.calculateCompensation(inpCust?.value, inpInt?.value);
          compEl.textContent = compRes.text;
          compEl.className = `${compRes.className} tm-inv-compensation`;
        }
      });

      const liftCust = this.modalEl.querySelector('#tm-lift-customer');
      const liftInt = this.modalEl.querySelector('#tm-lift-internal');
      const liftCompEl = this.modalEl.querySelector('#tm-lift-compensation');
      if (liftCompEl) {
        const compRes = this.calculateCompensation(liftCust?.value, liftInt?.value);
        liftCompEl.textContent = compRes.text;
        liftCompEl.className = compRes.className;
      }

      this.modalEl.querySelectorAll('#tm-floor-tbody tr').forEach((tr) => {
        const inpCust = tr.querySelector('.tm-stairs-cust');
        const inpInt = tr.querySelector('.tm-stairs-int');
        const compEl = tr.querySelector('.tm-floor-compensation');
        if (compEl) {
          const compRes = this.calculateCompensation(inpCust?.value, inpInt?.value);
          compEl.textContent = compRes.text;
          compEl.className = `${compRes.className} tm-floor-compensation`;
        }
      });
    }

    checkTariffModified(t) {
      if (t._isNew) {
        t._modified = true;
        return;
      }
      const orig = t._original || {};

      const nameEq = t.name === orig.name;
      const mgxEq = JSON.stringify(t.mgxRows || []) === JSON.stringify(orig.mgxRows || []);
      const floorEq = JSON.stringify(t.floorRows || []) === JSON.stringify(orig.floorRows || []);
      const invEq = JSON.stringify(t.intervals || []) === JSON.stringify(orig.intervals || []);
      const payEq = JSON.stringify(t.payment || {}) === JSON.stringify(orig.payment || {});
      const accEq = JSON.stringify(t.acceptance || {}) === JSON.stringify(orig.acceptance || {});
      const saleEq = JSON.stringify(t.saleTypes || {}) === JSON.stringify(orig.saleTypes || {});
      const elevEq = JSON.stringify(t.elevatorPrice || {}) === JSON.stringify(orig.elevatorPrice || {});
      const dateEq = (t.startDate === orig.startDate && t.startTime === orig.startTime);
      const pvzEq = JSON.stringify(t.pvzParams || {}) === JSON.stringify(orig.pvzParams || {});
      const polyEq = JSON.stringify(t.polygons || []) === JSON.stringify(orig.polygons || []);
      const branchEq = JSON.stringify(t.branches || []) === JSON.stringify(orig.branches || []);

      t._modified = !(nameEq && mgxEq && floorEq && invEq && payEq && accEq && saleEq && elevEq && dateEq && pvzEq && polyEq && branchEq);
    }

    hasUnsavedChanges() {
      return this.tariffs.some(t => t._modified || t._isNew);
    }

    updateFooterStats() {
      const statsEl = this.modalEl?.querySelector('#tm-footer-stats');
      const saveBtn = this.modalEl?.querySelector('#tm-btn-save');

      const total = this.tariffs.length;
      const modified = this.tariffs.filter(t => t._modified || t._isNew).length;

      if (statsEl) {
        statsEl.innerHTML = `
          <span>Всего тарифов: <strong>${total}</strong></span>
          <span class="tm-dot-sep">•</span>
          <span class="${modified > 0 ? 'tm-modified-text' : ''}">${modified} ${this.pluralTariffs(modified)} к сохранению</span>
        `;
      }

      if (saveBtn) {
        saveBtn.disabled = modified === 0;
        saveBtn.textContent = modified > 0 ? `Сохранить изменения (${modified})` : 'Сохранить изменения';
      }
    }

    updateActiveCardBadges() {
      const cardList = this.modalEl?.querySelector('#tm-card-list');
      if (!cardList) return;
      this.tariffs.forEach(t => {
        const card = cardList.querySelector(`.tm-tariff-card[data-uuid="${t.uuid}"]`);
        if (card) this.updateCardBadge(card, t);
      });
    }

    updateCardBadge(cardEl, tariff) {
      if (!cardEl) return;
      const headerEl = cardEl.querySelector('.tm-card-header');
      if (!headerEl) return;
      const badgeHost = headerEl.querySelector('div') || headerEl;
      let badge = badgeHost.querySelector('.tm-card-badge-modified, .tm-card-badge-new, .tm-card-badge-id');

      if (tariff._isNew) {
        if (!badge || !badge.classList.contains('tm-card-badge-new')) {
          if (badge) badge.remove();
          const newBadge = document.createElement('span');
          newBadge.className = 'tm-card-badge-new';
          newBadge.textContent = 'новый';
          badgeHost.appendChild(newBadge);
        }
      } else if (tariff._modified) {
        if (!badge || !badge.classList.contains('tm-card-badge-modified')) {
          if (badge) badge.remove();
          const newBadge = document.createElement('span');
          newBadge.className = 'tm-card-badge-modified';
          newBadge.textContent = 'изменен';
          badgeHost.appendChild(newBadge);
        }
      } else if (badge && (badge.classList.contains('tm-card-badge-modified') || badge.classList.contains('tm-card-badge-new'))) {
        badge.className = 'tm-card-badge-id';
        badge.textContent = `#${tariff.uuid.slice(-4)}`;
      }
    }

    confirmAndWriteChanges() {
      const modified = this.tariffs.filter(t => t._modified || t._isNew);
      if (modified.length === 0) return;

      const diffSummary = modified.map((t, idx) => {
        const mark = t._isNew ? 'НОВЫЙ' : 'ОБНОВЛЕНИЕ';
        const kind = t.tariffType === 2 ? 'ПВЗ' : 'Курьер';
        return `${idx + 1}. [${mark} • ${kind}] ${t.name}`;
      }).slice(0, 10).join('\n');
      const extra = modified.length > 10 ? `\n...и еще ${modified.length - 10} тарифов` : '';
      const msg = `Будет отправлено тарифов на сервер: ${modified.length}\n\n${diffSummary}${extra}\n\nНачать сохранение?`;

      if (!confirm(msg)) return;
      this.executeWriteChanges(modified);
    }

    getActiveTariff() {
      if (this.activeTariffUuid) {
        const found = this.tariffs.find(t => t.uuid === this.activeTariffUuid);
        if (found) return found;
      }
      return this.tariffs[0] || null;
    }

    formatWeightLabel(w) {
      if (!w) return '—';
      const str = String(w).trim();
      const numMatch = str.match(/\d+(?:[.,]\d+)?/);
      return numMatch ? `до ${numMatch[0]} кг` : `до ${str} кг`;
    }

    formatVolumeLabel(v) {
      if (v === '' || v == null) return '—';
      const str = String(v).trim();
      if (!str || str === '-' || str === '—') return '—';
      const numMatch = str.match(/\d+(?:[.,]\d+)?/);
      return numMatch ? `до ${numMatch[0]} м³` : `до ${str} м³`;
    }

    pluralTariffs(n) {
      if (n % 10 === 1 && n % 100 !== 11) return 'тариф';
      if ([2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100)) return 'тарифа';
      return 'тарифов';
    }

    updateCacheBadge() {
      const textEl = this.modalEl?.querySelector('#tm-cache-text');
      if (!textEl) return;
      if (this.cachedMeta && this.cachedMeta.scannedAt) {
        const d = new Date(this.cachedMeta.scannedAt);
        const timeStr = d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        textEl.textContent = `Кэш от ${timeStr} (${this.tariffs.length} тарифов)`;
      } else {
        textEl.textContent = `Загружено тарифов: ${this.tariffs.length}`;
      }
    }

    getActiveFiltersCount(customFilters = this.filters) {
      if (!customFilters) return 0;
      return Object.values(customFilters).filter(Boolean).length;
    }

    getFilteredTariffs(customFilters = this.filters) {
      const f = customFilters || {};
      return this.tariffs.filter((t) => {
        if (this.searchTerm && !t.name.toLowerCase().includes(this.searchTerm)) return false;
        if (f.modifiedOnly && !t._modified && !t._isNew) return false;
        if (f.unmodifiedOnly && (t._modified || t._isNew)) return false;
        if (f.typeCourier && t.tariffType !== 1) return false;
        if (f.typePvz && t.tariffType !== 2) return false;
        if (f.paymentCard && !t.payment?.card) return false;
        if (f.paymentCash && !t.payment?.cash) return false;
        if (f.acceptanceSameDay && !t.acceptance?.sameDay) return false;
        if (f.acceptanceNextDay && !t.acceptance?.nextDay) return false;
        if (f.saleProduct && !t.saleTypes?.product) return false;
        if (f.saleMarkdown && !t.saleTypes?.markdown) return false;
        if (f.saleLegal && !t.saleTypes?.legal) return false;
        if (f.saleService && !t.saleTypes?.service) return false;
        if (f.hasIntervals && (!t.intervals || !t.intervals.some(i => i.enabled !== false))) return false;
        if (f.hasElevator && (!t.elevatorPrice || (parseFloat(t.elevatorPrice.customer) <= 0 && parseFloat(t.elevatorPrice.internal) <= 0))) return false;
        if (f.hasStairs && (!t.floorRows || !t.floorRows.some(r => parseFloat(r.customerPrice) > 0 || parseFloat(r.internalPrice) > 0))) return false;
        return true;
      });
    }

    openFilterModal() {
      const win = this.modalEl?.querySelector('.tm-window') || this.modalEl;
      if (!win) return;

      win.querySelector('#tm-filter-modal-overlay')?.remove();
      const tempFilters = { ...(this.filters || {}) };

      const getMatchCount = () => this.getFilteredTariffs(tempFilters).length;

      const overlay = document.createElement('div');
      overlay.id = 'tm-filter-modal-overlay';
      overlay.className = 'tm-filter-modal-overlay';

      overlay.innerHTML = `
        <div class="tm-filter-dialog">
          <div class="tm-filter-dialog-header">
            <div style="display: flex; align-items: center; gap: 8px;">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#2563eb" stroke-width="2"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>
              <h3 class="tm-filter-dialog-title">Фильтры тарифов</h3>
            </div>
            <button type="button" id="tm-filter-dialog-close" class="tm-btn-close" title="Закрыть">✕</button>
          </div>

          <div class="tm-filter-dialog-body">
            <div class="tm-filter-group">
              <div class="tm-filter-group-title">Тип тарифа</div>
              <div class="tm-filter-options-grid">
                <label class="tm-filter-checkbox-label">
                  <input type="checkbox" class="tm-filter-cb" data-key="typeCourier" ${tempFilters.typeCourier ? 'checked' : ''}>
                  <span>Курьерская доставка</span>
                </label>
                <label class="tm-filter-checkbox-label">
                  <input type="checkbox" class="tm-filter-cb" data-key="typePvz" ${tempFilters.typePvz ? 'checked' : ''}>
                  <span>Доставка в ПВЗ</span>
                </label>
              </div>
            </div>

            <div class="tm-filter-group">
              <div class="tm-filter-group-title">Статус изменений</div>
              <div class="tm-filter-options-grid">
                <label class="tm-filter-checkbox-label">
                  <input type="checkbox" class="tm-filter-cb" data-key="modifiedOnly" ${tempFilters.modifiedOnly ? 'checked' : ''}>
                  <span>Только измененные / новые</span>
                </label>
                <label class="tm-filter-checkbox-label">
                  <input type="checkbox" class="tm-filter-cb" data-key="unmodifiedOnly" ${tempFilters.unmodifiedOnly ? 'checked' : ''}>
                  <span>Только без изменений</span>
                </label>
              </div>
            </div>

            <div class="tm-filter-group">
              <div class="tm-filter-group-title">Способы оплаты</div>
              <div class="tm-filter-options-grid">
                <label class="tm-filter-checkbox-label">
                  <input type="checkbox" class="tm-filter-cb" data-key="paymentCard" ${tempFilters.paymentCard ? 'checked' : ''}>
                  <span>Оплата картой</span>
                </label>
                <label class="tm-filter-checkbox-label">
                  <input type="checkbox" class="tm-filter-cb" data-key="paymentCash" ${tempFilters.paymentCash ? 'checked' : ''}>
                  <span>Оплата наличными</span>
                </label>
              </div>
            </div>

            <div class="tm-filter-group">
              <div class="tm-filter-group-title">Прием заявок</div>
              <div class="tm-filter-options-grid">
                <label class="tm-filter-checkbox-label">
                  <input type="checkbox" class="tm-filter-cb" data-key="acceptanceSameDay" ${tempFilters.acceptanceSameDay ? 'checked' : ''}>
                  <span>В день заказа</span>
                </label>
                <label class="tm-filter-checkbox-label">
                  <input type="checkbox" class="tm-filter-cb" data-key="acceptanceNextDay" ${tempFilters.acceptanceNextDay ? 'checked' : ''}>
                  <span>На следующий день</span>
                </label>
              </div>
            </div>

            <div class="tm-filter-group">
              <div class="tm-filter-group-title">Типы продаж</div>
              <div class="tm-filter-options-grid">
                <label class="tm-filter-checkbox-label">
                  <input type="checkbox" class="tm-filter-cb" data-key="saleProduct" ${tempFilters.saleProduct ? 'checked' : ''}>
                  <span>Исправный товар</span>
                </label>
                <label class="tm-filter-checkbox-label">
                  <input type="checkbox" class="tm-filter-cb" data-key="saleMarkdown" ${tempFilters.saleMarkdown ? 'checked' : ''}>
                  <span>Уцененный товар</span>
                </label>
                <label class="tm-filter-checkbox-label">
                  <input type="checkbox" class="tm-filter-cb" data-key="saleLegal" ${tempFilters.saleLegal ? 'checked' : ''}>
                  <span>Юридические лица</span>
                </label>
                <label class="tm-filter-checkbox-label">
                  <input type="checkbox" class="tm-filter-cb" data-key="saleService" ${tempFilters.saleService ? 'checked' : ''}>
                  <span>Сервисный товар</span>
                </label>
              </div>
            </div>
          </div>

          <div class="tm-filter-dialog-footer">
            <button type="button" id="tm-filter-dialog-reset" class="tm-btn-cancel" style="padding: 7px 14px; font-size: 13px;">Сбросить все</button>
            <button type="button" id="tm-filter-dialog-apply" class="tm-btn-save" style="padding: 7px 18px; font-size: 13px;">
              Применить (найдено: ${getMatchCount()})
            </button>
          </div>
        </div>
      `;

      win.appendChild(overlay);

      const applyBtn = overlay.querySelector('#tm-filter-dialog-apply');
      const updateMatchButton = () => {
        if (applyBtn) applyBtn.textContent = `Применить (найдено: ${getMatchCount()})`;
      };

      overlay.querySelectorAll('.tm-filter-cb').forEach((cb) => {
        cb.addEventListener('change', (e) => {
          const key = cb.getAttribute('data-key');
          if (key) {
            tempFilters[key] = e.target.checked;
            updateMatchButton();
          }
        });
      });

      overlay.querySelector('#tm-filter-dialog-reset')?.addEventListener('click', () => {
        Object.keys(tempFilters).forEach(k => tempFilters[k] = false);
        overlay.querySelectorAll('.tm-filter-cb').forEach(cb => cb.checked = false);
        updateMatchButton();
      });

      const closeDialog = () => overlay.remove();
      overlay.querySelector('#tm-filter-dialog-close')?.addEventListener('click', closeDialog);
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeDialog();
      });

      applyBtn?.addEventListener('click', () => {
        this.filters = { ...tempFilters };
        closeDialog();
        this.renderCardList();
      });
    }

    renderScanView() {
      const win = this.modalEl?.querySelector('.tm-window');
      if (win) win.classList.add('tm-window-scanning');
      const body = this.modalEl?.querySelector('#tm-modal-body');
      const footer = this.modalEl?.querySelector('#tm-modal-footer');
      if (!body) return;
      if (footer) footer.style.display = 'none';

      body.innerHTML = `
        <div class="tm-scan-container">
          <div class="tm-scan-header">
            <div class="tm-scan-header-left">
              <div class="tm-scan-icon-box">
                <svg class="tm-scan-sync-icon" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M21.5 2v6h-6M2.5 22v-6h6M2 11.5a10 10 0 0 1 18.8-4.3M22 12.5a10 10 0 0 1-18.8 4.2"/>
                </svg>
              </div>
              <div>
                <h2 class="tm-scan-title">Синхронизация тарифов доставки</h2>
                <div class="tm-scan-subtitle" id="tm-scan-subtitle">
                  Параллельная загрузка через API:
                  <span class="tm-thread-selector" id="tm-thread-selector">
                    <button type="button" class="tm-thread-pill" data-threads="2">2 потока</button>
                    <button type="button" class="tm-thread-pill" data-threads="4">4 потока</button>
                    <button type="button" class="tm-thread-pill" data-threads="6">6 потоков</button>
                  </span>
                </div>
              </div>
            </div>
            <div class="tm-scan-header-badge" id="tm-scan-header-badge">
              0 / 0 тарифов
            </div>
          </div>

          <div class="tm-scan-progress-section">
            <div class="tm-scan-progress-labels">
              <div class="tm-scan-op-name">
                <span class="tm-scan-op-dot">●</span>
                <span id="tm-scan-op-text">Синхронизация тарифов...</span>
              </div>
              <div class="tm-scan-op-percent" id="tm-scan-op-percent">0%</div>
            </div>
            <div class="tm-scan-track">
              <div class="tm-scan-bar" id="tm-scan-bar" style="width: 0%;"></div>
            </div>
          </div>

          <div class="tm-scan-status-row">
            <div class="tm-scan-status-title">СТАТУС ЗАГРУЗКИ</div>
            <div class="tm-scan-status-counts">
              <span class="tm-scan-stat tm-stat-done"><span class="tm-stat-dot">●</span> <b id="tm-stat-done">0</b> готово</span>
              <span class="tm-scan-stat tm-stat-prog"><span class="tm-stat-dot">●</span> <b id="tm-stat-prog">0</b> в процессе</span>
              <span class="tm-scan-stat tm-stat-queue"><span class="tm-stat-dot">●</span> <b id="tm-stat-queue">0</b> в очереди</span>
            </div>
          </div>

          <div class="tm-scan-list" id="tm-scan-list"></div>

          <div class="tm-scan-footer">
            <div class="tm-scan-footer-buttons">
              <button type="button" class="tm-scan-btn-cancel" id="tm-btn-scan-cancel">
                Отменить
              </button>
            </div>
          </div>
        </div>
      `;

      body.querySelector('#tm-btn-scan-cancel')?.addEventListener('click', () => {
        this.shouldStop = true;
        this.isScanning = false;
        if (this.tariffs && this.tariffs.length > 0) {
          win?.classList.remove('tm-window-scanning');
          this.renderSplitView();
        } else {
          this.close();
        }
      });

      const threadContainer = body.querySelector('#tm-thread-selector');
      if (threadContainer) {
        threadContainer.addEventListener('click', (e) => {
          const btn = e.target.closest('.tm-thread-pill');
          if (!btn) return;
          const th = parseInt(btn.dataset.threads, 10);
          if (th && th >= 1 && th <= 8) {
            try { localStorage.setItem('tm_scan_concurrency', String(th)); } catch (_) {}
            this.updateScanSubtitleThreads(th);
            this.showToast(`Выбрано ${th} потока. Будет использовано при синхронизации.`, 'info', 2500);
          }
        });
      }
    }

    updateScanSubtitleThreads(activeThreads) {
      const container = this.modalEl?.querySelector('#tm-thread-selector');
      if (!container) return;
      container.querySelectorAll('.tm-thread-pill').forEach(btn => {
        const th = parseInt(btn.dataset.threads, 10);
        if (th === activeThreads) {
          btn.classList.add('active');
        } else {
          btn.classList.remove('active');
        }
      });
    }

    renderScanListItems() {
      const container = this.modalEl?.querySelector('#tm-scan-list');
      if (!container) return;
      container.innerHTML = (this.scanItems || []).map((item, i) => this.getScanItemRowHtml(item, i)).join('');
    }

    getScanItemRowHtml(item, i) {
      let iconHtml = '';
      let statusClass = 'tm-status-queue';

      if (item.status === 'done') {
        iconHtml = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#16a34a" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/></svg>`;
        statusClass = 'tm-status-done';
      } else if (item.status === 'in_progress') {
        iconHtml = `<svg class="tm-scan-item-spinner" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#2563eb" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10" stroke-opacity="0.25"/><path d="M12 2a10 10 0 0 1 10 10"/></svg>`;
        statusClass = 'tm-status-prog';
      } else if (item.status === 'error') {
        iconHtml = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#dc2626" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>`;
        statusClass = 'tm-status-error';
      } else {
        iconHtml = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/></svg>`;
      }

      const badgeHtml = item.badge
        ? `<div class="tm-scan-item-badge ${item.badgeType === 'amber' ? 'tm-badge-amber' : item.badgeType === 'blue' ? 'tm-badge-blue' : 'tm-badge-gray'}">${this.escapeHtml(item.badge)}</div>`
        : '';

      return `
        <div class="tm-scan-item ${item.status === 'in_progress' ? 'tm-scan-item-active' : ''}" id="tm-scan-row-${i}">
          <div class="tm-scan-item-icon">${iconHtml}</div>
          <div class="tm-scan-item-name" title="${this.escapeHtml(item.name)}">${this.escapeHtml(item.name)}</div>
          <div class="tm-scan-item-id">#${this.escapeHtml(String(item.code))}</div>
          <div class="tm-scan-item-right">
            ${badgeHtml}
            <div class="tm-scan-item-status ${statusClass}">${this.escapeHtml(item.statusText || 'В очереди')}</div>
          </div>
        </div>
      `;
    }

    updateScanItem(index, updates) {
      if (!this.scanItems || !this.scanItems[index]) return;
      Object.assign(this.scanItems[index], updates);

      const row = this.modalEl?.querySelector(`#tm-scan-row-${index}`);
      if (row) {
        row.outerHTML = this.getScanItemRowHtml(this.scanItems[index], index);
      }
    }

    updateScanCounts() {
      if (!this.scanItems) return;
      const done = this.scanItems.filter(x => x.status === 'done').length;
      const prog = this.scanItems.filter(x => x.status === 'in_progress').length;
      const total = this.scanItems.length;
      const queue = Math.max(0, total - done - prog);

      const doneEl = this.modalEl?.querySelector('#tm-stat-done');
      const progEl = this.modalEl?.querySelector('#tm-stat-prog');
      const queueEl = this.modalEl?.querySelector('#tm-stat-queue');
      const badgeEl = this.modalEl?.querySelector('#tm-scan-header-badge');

      if (doneEl) doneEl.textContent = done;
      if (progEl) progEl.textContent = prog;
      if (queueEl) queueEl.textContent = queue;
      if (badgeEl) badgeEl.textContent = `${done} / ${total} тарифов`;
    }

    updateScanProgress(percentRatio, totalCount, statusText) {
      const percent = Math.min(100, Math.round(percentRatio * 100));
      const fill = this.modalEl?.querySelector('#tm-scan-bar');
      const percentEl = this.modalEl?.querySelector('#tm-scan-op-percent');
      const opTextEl = this.modalEl?.querySelector('#tm-scan-op-text');

      if (fill) fill.style.width = percent + '%';
      if (percentEl) percentEl.textContent = percent + '%';
      if (opTextEl && statusText) opTextEl.textContent = statusText;
    }

    setScanStatus(txt, type = 'info') {
      const opTextEl = this.modalEl?.querySelector('#tm-scan-op-text');
      if (opTextEl) {
        opTextEl.textContent = txt;
        opTextEl.style.color = type === 'error' ? '#dc2626' : '#334155';
      }
    }

    removeScanMinibar() {
      document.getElementById('tm-scan-minibar')?.remove();
    }

    renderWriteView(totalCount) {
      const body = this.modalEl?.querySelector('#tm-modal-body');
      const footer = this.modalEl?.querySelector('#tm-modal-footer');
      if (!body) return;

      body.innerHTML = `
        <div class="tm-scan-container" style="padding: 24px 32px; display: flex; flex-direction: column; gap: 20px; height: 100%; box-sizing: border-box;">
          <div style="display: flex; align-items: flex-start; justify-content: space-between; border-bottom: 1px solid #e2e8f0; padding-bottom: 16px;">
            <div>
              <div style="display: flex; align-items: center; gap: 10px;">
                <span style="font-size: 18px; color: #16a34a;">⚡</span>
                <h2 style="font-size: 17px; font-weight: 700; color: #0f172a; margin: 0;">Сохранение тарифов через API</h2>
              </div>
              <div style="font-size: 13px; color: #64748b; margin-top: 4px;">Отправка обновленных и новых данных на сервер</div>
            </div>
            <div style="display: flex; align-items: center; gap: 12px;">
              <span id="tm-write-badge" class="tm-section-badge-blue" style="font-size: 12px; padding: 4px 10px;">0 / ${totalCount} сохранено</span>
              <button type="button" id="tm-btn-stop-write" class="tm-scan-btn-cancel" style="padding: 6px 14px; font-size: 12px;">
                Остановить
              </button>
              <button type="button" id="tm-btn-back-to-tariffs" class="tm-btn-save" style="display: none; padding: 6px 16px; font-size: 12px;">
                ← Вернуться к тарифам
              </button>
            </div>
          </div>

          <div style="display: flex; flex-direction: column; gap: 8px;">
            <div style="display: flex; justify-content: space-between; align-items: center; font-size: 12px;">
              <span id="tm-write-status" style="color: #64748b; font-weight: 500;">Подготовка...</span>
              <span id="tm-write-percent" style="color: #0f172a; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-weight: 700;">0%</span>
            </div>
            <div class="tm-scan-track">
              <div id="tm-write-fill" class="tm-scan-bar" style="width: 0%; background: linear-gradient(90deg, #10b981, #059669);"></div>
            </div>
          </div>

          <div style="flex: 1; display: flex; flex-direction: column; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden; min-height: 220px;">
            <div style="padding: 8px 14px; background: #f8fafc; border-bottom: 1px solid #e2e8f0; font-size: 11px; color: #64748b; font-weight: 700; text-transform: uppercase;">
              ЖУРНАЛ ОПЕРАЦИЙ
            </div>
            <div id="tm-write-log" style="flex: 1; overflow-y: auto; padding: 12px 16px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 1.6; color: #1e293b; display: flex; flex-direction: column; gap: 4px;">
            </div>
          </div>
        </div>
      `;

      body.querySelector('#tm-btn-stop-write')?.addEventListener('click', () => {
        this.shouldStop = true;
        this.isWriting = false;
        this.logWrite('⏹ Остановка по требованию пользователя...');
        const backBtn = this.modalEl?.querySelector('#tm-btn-back-to-tariffs');
        if (backBtn) backBtn.style.display = 'inline-block';
      });

      if (footer) footer.style.display = 'none';
    }

    updateWriteProgress(current, total, statusText) {
      const fill = this.modalEl?.querySelector('#tm-write-fill');
      const status = this.modalEl?.querySelector('#tm-write-status');
      const percentEl = this.modalEl?.querySelector('#tm-write-percent');
      const badge = this.modalEl?.querySelector('#tm-write-badge');

      const ratio = total > 0 ? Math.min(1, current / total) : 0;
      const pct = Math.round(ratio * 100);

      if (fill) fill.style.width = `${pct}%`;
      if (status && statusText) status.textContent = statusText;
      if (percentEl) percentEl.textContent = `${pct}%`;
      if (badge) badge.textContent = `${current} / ${total} сохранено`;
    }

    logWrite(msg) {
      const log = this.modalEl?.querySelector('#tm-write-log');
      if (!log) return;
      const time = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const entry = document.createElement('div');
      entry.style.cssText = 'display: flex; gap: 10px; align-items: baseline;';

      let color = '#334155';
      if (msg.includes('❌') || msg.includes('Ошибка')) color = '#dc2626';
      else if (msg.includes('✅')) color = '#16a34a';
      else if (msg.includes('🚀') || msg.includes('⏳')) color = '#2563eb';

      entry.innerHTML = `
        <span style="color: #94a3b8; font-size: 11px; flex-shrink: 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;">${time}</span>
        <span style="color: ${color}; font-weight: 500;">${this.escapeHtml(msg)}</span>
      `;
      log.appendChild(entry);
      log.scrollTop = log.scrollHeight;
    }

    showToast(message, type = 'success', duration = 3500) {
      if (!this.modalEl) return;
      let container = this.modalEl.querySelector('.tm-toast-container');
      if (!container) {
        container = document.createElement('div');
        container.className = 'tm-toast-container';
        const win = this.modalEl.querySelector('.tm-window') || this.modalEl;
        win.appendChild(container);
      }

      const toast = document.createElement('div');
      toast.className = `tm-toast tm-toast-${type}`;
      const icon = type === 'success' ? '✅' : '❌';
      toast.innerHTML = `
        <span style="font-size: 15px;">${icon}</span>
        <span style="flex: 1; line-height: 1.4;">${this.escapeHtml(message)}</span>
      `;
      container.appendChild(toast);

      setTimeout(() => {
        toast.style.opacity = '0';
        setTimeout(() => toast.remove(), 250);
      }, duration);
    }

    escapeHtml(str) {
      return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    injectStyles() {
      if (document.getElementById('tariff-manager-styles')) return;
      const style = document.createElement('style');
      style.id = 'tariff-manager-styles';
      style.setAttribute('data-tts-inspector-ignore', 'true');
      style.textContent = `
        #tariff-manager-modal {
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
        #tariff-manager-modal * { box-sizing: border-box; }
        #tariff-manager-modal ::-webkit-scrollbar { width: 6px; height: 6px; }
        #tariff-manager-modal ::-webkit-scrollbar-track { background: transparent; }
        #tariff-manager-modal ::-webkit-scrollbar-thumb { background: #cbd5e1; border-radius: 9999px; }
        #tariff-manager-modal ::-webkit-scrollbar-thumb:hover { background: #94a3b8; }

        .tm-window {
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

        .tm-header {
          min-height: 64px;
          padding: 14px 24px;
          border-bottom: 1px solid #e2e8f0;
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-shrink: 0;
          user-select: none;
          background: #ffffff;
          gap: 16px;
        }
        .tm-header-left { display: flex; align-items: center; gap: 14px; min-width: 0; }
        .tm-header-tag {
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
        .tm-header-titles { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
        .tm-header-title { font-size: 17px; font-weight: 700; color: #0f172a; margin: 0; line-height: 1.25; }
        .tm-header-subtitle { display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: #64748b; }
        .tm-cache-text { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: #64748b; }

        .tm-header-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; flex-wrap: wrap; }
        .tm-btn-rescan {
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
        .tm-btn-rescan:hover { background: #f1f5f9; color: #0f172a; border-color: #cbd5e1; }
        .tm-btn-action-primary {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 7px 14px;
          border-radius: 6px;
          border: 1px solid #059669;
          background: #10b981;
          color: #ffffff;
          font-size: 13px;
          font-weight: 600;
          cursor: pointer;
          transition: all 0.15s ease;
        }
        .tm-btn-action-primary:hover { background: #059669; }
        .tm-dropdown-menu {
          position: absolute;
          top: calc(100% + 6px);
          left: 0;
          min-width: 255px;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 8px;
          box-shadow: 0 12px 28px rgba(15, 23, 42, 0.18);
          padding: 6px;
          flex-direction: column;
          gap: 2px;
          z-index: 1005;
        }
        .tm-dropdown-section-label {
          font-size: 10px;
          font-weight: 700;
          text-transform: uppercase;
          color: #64748b;
          padding: 4px 10px 2px;
          letter-spacing: 0.4px;
        }
        .tm-dropdown-divider {
          height: 1px;
          background: #e2e8f0;
          margin: 4px 0;
        }
        .tm-dropdown-menu button {
          padding: 8px 10px;
          border: none;
          border-radius: 6px;
          background: transparent;
          color: #1e293b;
          font-size: 12.5px;
          font-weight: 500;
          text-align: left;
          cursor: pointer;
          white-space: nowrap;
        }
        .tm-dropdown-menu button:hover {
          background: #eff6ff;
          color: #1d4ed8;
        }
        .tm-btn-close {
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
        .tm-btn-close:hover { background: #f1f5f9; color: #0f172a; }

        .tm-card-type-badge {
          display: inline-flex;
          align-items: center;
          padding: 2px 6px;
          border-radius: 4px;
          font-size: 10px;
          font-weight: 700;
          text-transform: uppercase;
        }
        .tm-badge-courier {
          background: #f1f5f9;
          color: #475569;
          border: 1px solid #e2e8f0;
        }
        .tm-badge-pup {
          background: #e0e7ff;
          color: #4338ca;
          border: 1px solid #c7d2fe;
        }

        .tm-vat-control {
          display: flex;
          align-items: center;
          gap: 8px;
          background: #f8fafc;
          border: 1px solid #e2e8f0;
          border-radius: 6px;
          padding: 5px 10px;
        }
        .tm-vat-label { font-size: 12px; color: #475569; font-weight: 600; }
        .tm-vat-input-wrap { display: flex; align-items: center; gap: 3px; }
        .tm-vat-input {
          width: 44px;
          height: 26px;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 4px;
          color: #2563eb;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 12px;
          font-weight: 700;
          text-align: right;
          padding: 0 4px;
          outline: none;
        }
        .tm-vat-input:focus { border-color: #2563eb; }
        .tm-vat-suffix { font-size: 11px; color: #64748b; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-weight: 600; }

        .tm-body { flex: 1; display: flex; overflow: hidden; background: #f8fafc; position: relative; }

        .tm-sidebar {
          width: 380px;
          border-right: 1px solid #e2e8f0;
          display: flex;
          flex-direction: column;
          flex-shrink: 0;
          user-select: none;
          background: #f8fafc;
        }
        .tm-sidebar-controls {
          padding: 14px;
          border-bottom: 1px solid #e2e8f0;
          display: flex;
          flex-direction: column;
          gap: 12px;
          background: #ffffff;
        }
        .tm-search-box { position: relative; display: flex; align-items: center; }
        .tm-search-box svg { position: absolute; left: 10px; color: #94a3b8; pointer-events: none; }
        .tm-search-input {
          width: 100%;
          height: 34px;
          padding: 0 10px 0 32px;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          font-size: 13px;
          color: #1e293b;
          outline: none;
          transition: border-color 0.15s ease, box-shadow 0.15s ease;
        }
        .tm-search-input:focus {
          border-color: #2563eb;
          box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.12);
        }
        .tm-btn-filter-trigger {
          display: flex;
          align-items: center;
          gap: 6px;
          height: 34px;
          padding: 0 12px;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          color: #334155;
          font-size: 12px;
          font-weight: 600;
          cursor: pointer;
          transition: all 0.15s ease;
        }
        .tm-btn-filter-trigger:hover { background: #f1f5f9; border-color: #94a3b8; }
        .tm-btn-filter-trigger.has-active { border-color: #3b82f6; background: #eff6ff; color: #1d4ed8; }
        .tm-filter-active-count {
          background: #2563eb;
          color: #ffffff;
          font-size: 10px;
          font-weight: 700;
          padding: 1px 6px;
          border-radius: 9999px;
        }

        .tm-card-list {
          flex: 1;
          overflow-y: auto;
          padding: 12px;
          display: flex;
          flex-direction: column;
          gap: 8px;
        }

        .tm-tariff-card {
          border-radius: 8px;
          padding: 11px 13px;
          border: 1px solid #e2e8f0;
          background: #ffffff;
          cursor: pointer;
          box-shadow: 0 1px 2px rgba(0, 0, 0, 0.02);
          transition: all 0.12s ease;
        }
        .tm-tariff-card:hover { border-color: #cbd5e1; background: #f8fafc; }
        .tm-tariff-card.active {
          border-color: #93c5fd;
          background: #eff6ff;
          box-shadow: 0 2px 6px rgba(37, 99, 235, 0.08);
        }
        .tm-card-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .tm-card-title { font-size: 13.5px; font-weight: 600; color: #0f172a; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .tm-card-badge-modified {
          font-size: 10px;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          color: #b45309;
          background: #fef3c7;
          padding: 2px 6px;
          border-radius: 4px;
          border: 1px solid #fde68a;
          font-weight: 700;
        }
        .tm-card-badge-new {
          font-size: 10px;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          color: #047857;
          background: #d1fae5;
          padding: 2px 6px;
          border-radius: 4px;
          border: 1px solid #6ee7b7;
          font-weight: 700;
        }
        .tm-card-badge-id { font-size: 11px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: #94a3b8; }

        .tm-card-subgrid {
          margin-top: 10px;
          padding-top: 8px;
          border-top: 1px solid #f1f5f9;
          display: flex;
          flex-direction: column;
          gap: 6px;
          font-size: 11.5px;
        }
        .tm-subgrid-row { display: flex; align-items: center; gap: 10px; }
        .tm-subgrid-col-label { color: #64748b; font-size: 10.5px; text-transform: uppercase; width: 58px; flex-shrink: 0; font-weight: 600; }
        .tm-subgrid-col-items { display: flex; align-items: center; gap: 10px; }
        .tm-micro-label { display: flex; align-items: center; gap: 5px; cursor: pointer; color: #334155; font-weight: 500; }
        .tm-micro-chk { width: 14px; height: 14px; accent-color: #2563eb; cursor: pointer; margin: 0; }

        .tm-sidebar-footer {
          padding: 10px 14px;
          border-top: 1px solid #e2e8f0;
          font-size: 11.5px;
          color: #64748b;
          display: flex;
          align-items: center;
          justify-content: space-between;
          background: #ffffff;
        }
        .tm-legend-item { display: flex; align-items: center; gap: 6px; }
        .tm-legend-dot { width: 7px; height: 7px; border-radius: 50%; }

        .tm-main-pane {
          flex: 1;
          background: #f8fafc;
          display: flex;
          flex-direction: column;
          overflow-y: auto;
          padding: 20px 24px;
          gap: 16px;
        }

        .tm-section-box {
          border-radius: 10px;
          border: 1px solid #e2e8f0;
          background: #ffffff;
          padding: 16px 18px;
          display: flex;
          flex-direction: column;
          gap: 14px;
          box-shadow: 0 1px 3px rgba(0, 0, 0, 0.02);
        }
        .tm-section-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .tm-section-title-wrap { display: flex; align-items: center; gap: 10px; }
        .tm-section-title { font-size: 14px; font-weight: 700; color: #0f172a; margin: 0; }
        .tm-section-badge {
          font-size: 11px;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          color: #475569;
          background: #f1f5f9;
          padding: 2px 7px;
          border-radius: 5px;
          border: 1px solid #e2e8f0;
          font-weight: 600;
        }
        .tm-section-badge-blue {
          font-size: 11px;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          color: #1d4ed8;
          background: #dbeafe;
          padding: 3px 8px;
          border-radius: 5px;
          border: 1px solid #bfdbfe;
          font-weight: 700;
        }
        .tm-section-subtext { font-size: 12px; color: #64748b; }

        .tm-sub-panel {
          border: 1px solid #e2e8f0;
          border-radius: 8px;
          background: #ffffff;
          display: flex;
          flex-direction: column;
          overflow: hidden;
        }
        .tm-sub-panel-head {
          padding: 8px 12px;
          background: #f8fafc;
          border-bottom: 1px solid #e2e8f0;
          display: flex;
          align-items: center;
          justify-content: space-between;
        }
        .tm-sub-panel-title {
          font-size: 12px;
          font-weight: 700;
          color: #475569;
          text-transform: uppercase;
          letter-spacing: 0.3px;
        }
        .tm-btn-sub-action {
          padding: 2px 8px;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 4px;
          font-size: 11px;
          color: #334155;
          cursor: pointer;
          font-weight: 600;
        }
        .tm-btn-sub-action:hover { background: #f1f5f9; }

        .tm-sub-search-wrap {
          position: relative;
          display: flex;
          align-items: center;
          padding: 6px 10px;
          border-bottom: 1px solid #e2e8f0;
          background: #ffffff;
        }
        .tm-sub-search-wrap svg {
          position: absolute;
          left: 18px;
          color: #94a3b8;
          pointer-events: none;
        }
        .tm-sub-search-input {
          width: 100%;
          height: 28px;
          padding: 0 8px 0 26px;
          background: #f8fafc;
          border: 1px solid #cbd5e1;
          border-radius: 4px;
          font-size: 11.5px;
          color: #1e293b;
          outline: none;
          transition: border-color 0.15s ease, box-shadow 0.15s ease;
        }
        .tm-sub-search-input:focus {
          background: #ffffff;
          border-color: #2563eb;
          box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.1);
        }

        .tm-items-scrollable {
          max-height: 230px;
          min-height: 140px;
          overflow-y: auto;
          padding: 8px 12px;
          display: flex;
          flex-direction: column;
          gap: 6px;
          background: #ffffff;
        }
        .tm-branch-item, .tm-poly-item {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 5px 8px;
          border-radius: 6px;
          background: #f8fafc;
          border: 1px solid #e2e8f0;
          transition: all 0.12s ease;
        }
        .tm-branch-item:hover, .tm-poly-item:hover { background: #f1f5f9; }
        .tm-branch-item.tm-item-selected, .tm-poly-item.tm-item-selected {
          background: #eff6ff;
          border-color: #bfdbfe;
        }
        .tm-checkbox-row {
          display: flex;
          align-items: center;
          gap: 8px;
          cursor: pointer;
          font-size: 12.5px;
          color: #1e293b;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          flex: 1;
        }
        .tm-branch-name, .tm-poly-name {
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .tm-branch-pr-wrap {
          display: flex;
          align-items: center;
          gap: 6px;
          margin-left: 10px;
          flex-shrink: 0;
        }
        .tm-branch-pr-input {
          width: 44px;
          height: 24px;
          text-align: center;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 12px;
          font-weight: 700;
          border: 1px solid #cbd5e1;
          border-radius: 4px;
          background: #ffffff;
          color: #0f172a;
          outline: none;
        }
        .tm-branch-pr-input:focus { border-color: #2563eb; }
        .tm-empty-notice {
          font-size: 12px;
          color: #94a3b8;
          text-align: center;
          padding: 24px 12px;
        }

        .tm-table-frame {
          border: 1px solid #e2e8f0;
          border-radius: 8px;
          overflow: hidden;
          background: #ffffff;
        }
        .tm-table { width: 100%; text-align: left; border-collapse: collapse; }
        .tm-table th {
          background: #f8fafc;
          border-bottom: 1px solid #e2e8f0;
          color: #64748b;
          font-size: 10.5px;
          text-transform: uppercase;
          font-weight: 700;
          height: 34px;
          padding: 0 12px;
          letter-spacing: 0.3px;
        }
        .tm-table td {
          border-bottom: 1px solid #f1f5f9;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 12.5px;
          padding: 7px 12px;
          vertical-align: middle;
          color: #1e293b;
        }
        .tm-table tr:hover { background: #f8fafc; }

        .tm-num-input {
          width: 140px;
          height: 32px;
          padding: 0 10px;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 5px;
          text-align: right;
          color: #0f172a;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 12.5px;
          font-weight: 600;
          outline: none;
          transition: border-color 0.15s ease, box-shadow 0.15s ease;
        }
        .tm-num-input:focus { border-color: #94a3b8; }
        .tm-num-input.highlight-focus:focus {
          border-color: #2563eb;
          box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.12);
        }

        .tm-stairs-input {
          width: 95px;
          height: 30px;
          padding: 0 8px;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 5px;
          text-align: center;
          color: #0f172a;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 12px;
          font-weight: 600;
          outline: none;
          transition: border-color 0.15s ease;
        }
        .tm-stairs-input:focus { border-color: #94a3b8; }
        .tm-stairs-input.highlight-focus:focus {
          border-color: #2563eb;
          box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.12);
        }
        .tm-stairs-input-short { width: 65px; }

        .tm-floating-field { position: relative; width: 170px; }
        .tm-floating-label {
          position: absolute;
          top: -8px;
          left: 10px;
          padding: 0 5px;
          background: #ffffff;
          font-size: 11px;
          font-weight: 700;
          color: #64748b;
          z-index: 10;
        }
        .tm-floating-input {
          width: 100%;
          height: 36px;
          padding: 0 12px;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          color: #0f172a;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 13px;
          font-weight: 600;
          outline: none;
          transition: border-color 0.15s ease, box-shadow 0.15s ease;
        }
        .tm-floating-input:focus {
          border-color: #2563eb;
          box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.12);
        }
        .tm-floating-display { display: flex; align-items: center; justify-content: flex-end; }

        .tm-delta-positive { color: #16a34a; font-weight: 700; font-size: 12px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
        .tm-delta-negative { color: #dc2626; font-weight: 700; font-size: 12px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
        .tm-delta-zero { color: #94a3b8; font-size: 12px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }

        .tm-comp-below {
          color: #dc2626 !important;
          background: #fef2f2;
          border: 1px solid #fca5a5;
          border-radius: 4px;
          padding: 2px 7px;
          font-weight: 700;
          font-size: 11.5px;
        }
        .tm-comp-above {
          color: #16a34a !important;
          background: #f0fdf4;
          border: 1px solid #86efac;
          border-radius: 4px;
          padding: 2px 7px;
          font-weight: 700;
          font-size: 11.5px;
        }
        .tm-comp-neutral { color: #64748b !important; font-size: 11.5px; padding: 2px 6px; }

        .tm-footer {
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
        .tm-footer-stats { font-size: 13px; color: #475569; }
        .tm-footer-stats strong { color: #0f172a; }
        .tm-dot-sep { margin: 0 8px; color: #cbd5e1; }
        .tm-modified-text { color: #b45309; font-weight: 700; }
        .tm-footer-actions { display: flex; align-items: center; gap: 10px; }
        .tm-btn-cancel {
          padding: 8px 16px;
          border-radius: 6px;
          font-size: 13px;
          font-weight: 500;
          color: #475569;
          background: transparent;
          border: none;
          cursor: pointer;
          transition: all 0.12s ease;
        }
        .tm-btn-cancel:hover { background: #f1f5f9; color: #0f172a; }
        .tm-btn-save {
          padding: 8px 18px;
          border-radius: 6px;
          background: #2563eb;
          color: #ffffff;
          font-size: 13px;
          font-weight: 600;
          border: 1px solid #1d4ed8;
          box-shadow: 0 1px 3px rgba(37, 99, 235, 0.25);
          cursor: pointer;
          transition: all 0.15s ease;
        }
        .tm-btn-save:hover:not(:disabled) {
          background: #1d4ed8;
          border-color: #1e40af;
          box-shadow: 0 3px 8px rgba(37, 99, 235, 0.35);
          transform: translateY(-1px);
        }
        .tm-btn-save:disabled {
          background: #e2e8f0;
          border-color: #cbd5e1;
          color: #94a3b8;
          cursor: not-allowed;
          box-shadow: none;
        }

        .tm-scan-container {
          flex: 1;
          height: 100%;
          padding: 28px 36px 24px 36px;
          display: flex;
          flex-direction: column;
          width: 100%;
          color: #1e293b;
          overflow: hidden;
          background: #f8fafc;
        }
        .tm-scan-header { display: flex; align-items: flex-start; justify-content: space-between; margin-bottom: 20px; }
        .tm-scan-header-left { display: flex; align-items: center; gap: 14px; }
        .tm-scan-icon-box {
          width: 44px;
          height: 44px;
          border-radius: 10px;
          background: #eff6ff;
          border: 1px solid #bfdbfe;
          display: flex;
          align-items: center;
          justify-content: center;
          color: #2563eb;
        }
        .tm-scan-sync-icon { animation: tmScanSpin 3s linear infinite; }
        @keyframes tmScanSpin { 100% { transform: rotate(360deg); } }
        .tm-scan-title { font-size: 18px; font-weight: 700; color: #0f172a; margin: 0; }
        .tm-scan-subtitle { font-size: 13px; color: #64748b; margin-top: 4px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
        .tm-thread-selector { display: inline-flex; align-items: center; gap: 4px; }
        .tm-thread-pill {
          padding: 1px 7px;
          font-size: 11px;
          font-weight: 500;
          border-radius: 9999px;
          border: 1px solid #cbd5e1;
          background: #f8fafc;
          color: #475569;
          cursor: pointer;
          transition: all 0.15s ease;
          line-height: 1.4;
        }
        .tm-thread-pill:hover {
          border-color: #3b82f6;
          color: #1d4ed8;
          background: #eff6ff;
        }
        .tm-thread-pill.active {
          background: #2563eb;
          border-color: #1d4ed8;
          color: #ffffff;
          font-weight: 600;
        }
        .tm-scan-header-badge {
          background: #dbeafe;
          border: 1px solid #bfdbfe;
          color: #1d4ed8;
          border-radius: 8px;
          padding: 5px 14px;
          font-size: 13px;
          font-weight: 700;
        }
        .tm-scan-progress-section { margin-bottom: 22px; }
        .tm-scan-progress-labels { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; font-size: 13px; }
        .tm-scan-op-name { display: flex; align-items: center; gap: 8px; color: #334155; font-weight: 600; }
        .tm-scan-op-dot { color: #2563eb; font-size: 10px; }
        .tm-scan-op-percent { color: #2563eb; font-size: 14px; font-weight: 700; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
        .tm-scan-track { width: 100%; height: 6px; background: #e2e8f0; border-radius: 9999px; overflow: hidden; }
        .tm-scan-bar { height: 100%; background: #2563eb; border-radius: 9999px; transition: width 0.3s ease; }
        .tm-scan-status-row { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; }
        .tm-scan-status-title { color: #64748b; font-size: 11px; font-weight: 700; text-transform: uppercase; }
        .tm-scan-status-counts { display: flex; align-items: center; gap: 14px; font-size: 12.5px; }
        .tm-scan-stat { display: flex; align-items: center; gap: 5px; font-weight: 500; }
        .tm-stat-done { color: #1e293b; }
        .tm-stat-done .tm-stat-dot { color: #16a34a; }
        .tm-stat-prog { color: #1e293b; }
        .tm-stat-prog .tm-stat-dot { color: #2563eb; }
        .tm-stat-queue { color: #64748b; }
        .tm-stat-queue .tm-stat-dot { color: #94a3b8; }

        .tm-scan-list {
          flex: 1;
          min-height: 0;
          border: 1px solid #e2e8f0;
          background: #ffffff;
          border-radius: 10px;
          overflow-y: auto;
        }
        .tm-scan-item {
          display: flex;
          align-items: center;
          padding: 10px 16px;
          border-bottom: 1px solid #f1f5f9;
          min-height: 44px;
        }
        .tm-scan-item:last-child { border-bottom: none; }
        .tm-scan-item.tm-scan-item-active { background: #eff6ff; }
        .tm-scan-item-icon { width: 20px; height: 20px; display: flex; align-items: center; justify-content: center; }
        .tm-scan-item-spinner { animation: tmScanSpin 1s linear infinite; }
        .tm-scan-item-name {
          font-weight: 600;
          font-size: 13.5px;
          color: #0f172a;
          margin-left: 14px;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          max-width: 700px;
        }
        .tm-scan-item-id { font-size: 12px; color: #94a3b8; margin-left: 6px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
        .tm-scan-item-right { margin-left: auto; display: flex; align-items: center; gap: 12px; }
        .tm-badge-amber {
          background: #fef3c7;
          border: 1px solid #fde68a;
          color: #b45309;
          border-radius: 4px;
          padding: 3px 8px;
          font-size: 11px;
          font-weight: 700;
        }
        .tm-badge-blue {
          background: #dbeafe;
          border: 1px solid #bfdbfe;
          color: #1d4ed8;
          border-radius: 4px;
          padding: 3px 8px;
          font-size: 11px;
          font-weight: 700;
        }
        .tm-badge-gray {
          background: #f1f5f9;
          border: 1px solid #e2e8f0;
          color: #475569;
          border-radius: 4px;
          padding: 3px 8px;
          font-size: 11px;
          font-weight: 600;
        }
        .tm-scan-item-status { font-size: 12px; min-width: 70px; text-align: right; font-weight: 600; }
        .tm-status-done { color: #16a34a; }
        .tm-status-prog { color: #2563eb; }
        .tm-status-queue { color: #94a3b8; }
        .tm-status-error { color: #dc2626; }
        .tm-scan-footer { display: flex; justify-content: flex-end; align-items: center; margin-top: 20px; }
        .tm-scan-btn-cancel {
          background: #fef2f2;
          border: 1px solid #fecaca;
          color: #dc2626;
          border-radius: 6px;
          padding: 8px 18px;
          font-size: 13px;
          font-weight: 600;
          cursor: pointer;
          transition: all 0.12s ease;
        }
        .tm-scan-btn-cancel:hover { background: #fee2e2; border-color: #f87171; }

        .tm-filter-modal-overlay {
          position: absolute;
          inset: 0;
          background: rgba(15, 23, 42, 0.4);
          backdrop-filter: blur(2px);
          display: flex;
          align-items: center;
          justify-content: center;
          z-index: 1000;
        }
        .tm-filter-dialog {
          width: 520px;
          max-width: 95%;
          max-height: 85vh;
          display: flex;
          flex-direction: column;
          background: #ffffff;
          border: 1px solid #e2e8f0;
          border-radius: 12px;
          overflow: hidden;
          box-shadow: 0 20px 40px rgba(15, 23, 42, 0.2);
        }
        .tm-filter-dialog-header {
          padding: 14px 20px;
          border-bottom: 1px solid #e2e8f0;
          display: flex;
          align-items: center;
          justify-content: space-between;
          background: #ffffff;
        }
        .tm-filter-dialog-title { margin: 0; font-size: 15px; font-weight: 700; color: #0f172a; }
        .tm-filter-dialog-body { padding: 18px 20px; overflow-y: auto; display: flex; flex-direction: column; gap: 16px; background: #f8fafc; }
        .tm-filter-group { display: flex; flex-direction: column; gap: 8px; }
        .tm-filter-group-title { font-size: 11px; font-weight: 700; text-transform: uppercase; color: #64748b; }
        .tm-filter-options-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
        .tm-filter-checkbox-label {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 8px 12px;
          background: #ffffff;
          border: 1px solid #e2e8f0;
          border-radius: 6px;
          cursor: pointer;
          font-size: 12.5px;
          color: #1e293b;
          font-weight: 500;
          transition: all 0.12s ease;
        }
        .tm-filter-checkbox-label:hover { background: #f1f5f9; border-color: #cbd5e1; }
        .tm-filter-dialog-footer {
          padding: 12px 20px;
          border-top: 1px solid #e2e8f0;
          display: flex;
          align-items: center;
          justify-content: space-between;
          background: #ffffff;
        }

        .tm-toast-container { position: absolute; top: 74px; right: 24px; z-index: 10000; display: flex; flex-direction: column; gap: 8px; pointer-events: none; }
        .tm-toast {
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
        }
        .tm-toast-success { background: #f0fdf4; border: 1px solid #86efac; color: #166534; }
        .tm-toast-error { background: #fef2f2; border: 1px solid #fca5a5; color: #991b1b; }

        @media (max-width: 1180px) {
          .tm-sidebar { width: 330px; }
        }

        @media (max-width: 920px) {
          #tariff-manager-modal { padding: 8px; }
          .tm-window { width: 100%; height: 98vh; max-height: none; border-radius: 8px; }
          .tm-body { flex-direction: column; overflow-y: auto; }
          .tm-sidebar {
            width: 100%;
            border-right: none;
            border-bottom: 2px solid #e2e8f0;
            max-height: 380px;
            flex-shrink: 0;
          }
          .tm-main-pane {
            overflow-y: visible;
            min-height: 480px;
            flex-shrink: 0;
            padding: 14px;
          }
          .tm-footer {
            flex-direction: column;
            height: auto;
            padding: 12px 16px;
            gap: 12px;
            align-items: stretch;
          }
          .tm-footer-stats { text-align: center; }
          .tm-footer-actions { justify-content: stretch; }
          .tm-footer-actions button { flex: 1; }
        }

        @media (max-width: 560px) {
          .tm-header { padding: 10px 14px; flex-direction: column; align-items: flex-start; gap: 10px; }
          .tm-header-right { width: 100%; justify-content: space-between; flex-wrap: wrap; }
          .tm-vat-control { order: 1; width: 100%; justify-content: space-between; }
        }
      `;
      document.head.appendChild(style);
    }
  }

  window.tariffManager = new TariffManager();
  console.log('[TariffManager] Модуль интерактивного управления тарифами (IndexedDB & 8x Fast Scan) готов к работе.');
})();