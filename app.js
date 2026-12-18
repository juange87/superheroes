import { SAGAS, FILTER_GROUPS, ENTRIES } from './data.js';
import { getIcon } from './icons.js';

// ==================== Estado de la aplicación ====================
const state = {
  filterGroup: 'all',
  includeSeries: true,
  searchQuery: '',
  pinnedSaga: null,
  hoveredEntryId: null,
  starsPaused: window.matchMedia('(prefers-reduced-motion: reduce)').matches
};

// Índice rápido por ID y cálculo de conexiones bidireccionales
const entryMap = new Map(ENTRIES.map((e) => [e.id, e]));
const nextMap = new Map();
const crossoverTargetsMap = new Map();

for (const entry of ENTRIES) {
  if (entry.prev) {
    for (const prevId of entry.prev) {
      if (!nextMap.has(prevId)) nextMap.set(prevId, []);
      nextMap.get(prevId).push(entry.id);
    }
  }
  if (entry.crossovers) {
    for (const srcId of entry.crossovers) {
      if (!crossoverTargetsMap.has(srcId)) crossoverTargetsMap.set(srcId, []);
      crossoverTargetsMap.get(srcId).push(entry.id);
    }
  }
}

// Índice secuencial dentro de cada saga (ej. Superman #1, #2, #3, #4...)
const sagaSeqMap = new Map();
const sagaCounters = {};
for (const entry of ENTRIES) {
  sagaCounters[entry.saga] = (sagaCounters[entry.saga] || 0) + 1;
  sagaSeqMap.set(entry.id, sagaCounters[entry.saga]);
}

// ==================== Referencias DOM ====================
const dom = {
  filterPills: document.getElementById('filter-pills'),
  sagaLegend: document.getElementById('saga-legend'),
  toggleSeries: document.getElementById('toggle-series'),
  searchInput: document.getElementById('search-input'),
  toggleStars: document.getElementById('toggle-stars'),
  timelineCanvas: document.getElementById('timeline-canvas'),
  timelineList: document.getElementById('timeline-list'),
  treeSvg: document.getElementById('tree-svg'),
  svgRails: document.getElementById('svg-rails'),
  svgCrossovers: document.getElementById('svg-crossovers'),
  svgBranches: document.getElementById('svg-branches'),
  svgJunctions: document.getElementById('svg-junctions'),
  emptyState: document.getElementById('empty-state'),
  resetFiltersBtn: document.getElementById('reset-filters-btn'),
  finaleCap: document.getElementById('tree-finale-cap'),
  progressBar: document.getElementById('scroll-progress-bar'),
  currentYearDisplay: document.getElementById('current-year-display'),
  yearRail: document.querySelector('.year-rail'),
  eraJumps: document.getElementById('era-jumps'),
  statTotal: document.getElementById('stat-total'),
  statSagas: document.getElementById('stat-sagas'),
  statSeries: document.getElementById('stat-series'),
  dialog: document.getElementById('detail-dialog'),
  dialogCard: document.getElementById('dialog-card'),
  dialogClose: document.getElementById('dialog-close'),
  dialogEmblem: document.getElementById('dialog-emblem'),
  dialogMetaRow: document.getElementById('dialog-meta-row'),
  dialogTitle: document.getElementById('dialog-title'),
  dialogTagline: document.getElementById('dialog-tagline'),
  dialogSynopsis: document.getElementById('dialog-synopsis'),
  dialogFacts: document.getElementById('dialog-facts'),
  dialogConnections: document.getElementById('dialog-connections'),
  dialogPinSaga: document.getElementById('dialog-pin-saga'),
  starCanvas: document.getElementById('starfield')
};

const SVG_NS = 'http://www.w3.org/2000/svg';
let visibleEntries = [];
let revealObserver = null;
let drawScheduled = false;

// ==================== Helpers ====================
function getFilteredEntries() {
  const q = state.searchQuery.trim().toLowerCase();
  return ENTRIES.filter((entry) => {
    const saga = SAGAS[entry.saga];
    if (!state.includeSeries && (entry.type === 'series' || entry.type === 'special')) {
      return false;
    }
    if (state.filterGroup !== 'all') {
      const matchGroup =
        saga.group === state.filterGroup ||
        (state.filterGroup === 'batman' && entry.id === 'bvs-2016') ||
        (state.filterGroup === 'superman' && (entry.id === 'man-of-steel' || entry.id === 'bvs-2016')) ||
        (state.filterGroup === 'spiderman' &&
          (entry.id === 'spiderman-homecoming' ||
            entry.id === 'spiderman-ffh' ||
            entry.id === 'spiderman-nwh' ||
            entry.id === 'yfn-spiderman' ||
            entry.id === 'spiderman-brand-new-day')) ||
        (state.filterGroup === 'xmen' && entry.id === 'deadpool-wolverine');
      if (!matchGroup) return false;
    }
    if (q) {
      const haystack = `${entry.title} ${entry.year} ${entry.tagline} ${entry.lead} ${entry.director} ${saga.name} ${entry.phase || ''}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}

function getTypeLabel(type) {
  if (type === 'series') return 'Serie MCU';
  if (type === 'special') return 'Especial MCU';
  return 'Película';
}

function getConnectedCount(entry) {
  const sameSaga = ENTRIES.filter((e) => e.saga === entry.saga).length;
  const xovers = (entry.crossovers?.length || 0) + (crossoverTargetsMap.get(entry.id)?.length || 0);
  return { sameSaga, xovers };
}

function updateStats() {
  const totalSeries = ENTRIES.filter((e) => e.type === 'series' || e.type === 'special').length;
  dom.statTotal.textContent = ENTRIES.length;
  dom.statSagas.textContent = Object.keys(SAGAS).length;
  dom.statSeries.textContent = totalSeries;
}

// ==================== Renderizado de Controles ====================
function renderFilterPills() {
  dom.filterPills.innerHTML = '';
  for (const group of FILTER_GROUPS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'filter-pill' + (state.filterGroup === group.id ? ' is-active' : '');
    btn.style.setProperty('--pill-color', group.color);
    btn.setAttribute('aria-pressed', String(state.filterGroup === group.id));
    btn.innerHTML = `<span class="pill-dot" aria-hidden="true"></span><span>${group.label}</span>`;
    btn.addEventListener('click', () => {
      state.filterGroup = group.id;
      state.pinnedSaga = null;
      renderFilterPills();
      renderTimeline();
    });
    dom.filterPills.appendChild(btn);
  }
}

function renderSagaLegend() {
  dom.sagaLegend.innerHTML = '';
  const activeSagas = new Set(visibleEntries.map((e) => e.saga));
  for (const saga of Object.values(SAGAS)) {
    if (!activeSagas.has(saga.id)) continue;
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'legend-chip' + (state.pinnedSaga === saga.id ? ' is-pinned' : '');
    chip.style.setProperty('--saga-color', saga.color);
    chip.dataset.saga = saga.id;
    chip.setAttribute('aria-pressed', String(state.pinnedSaga === saga.id));
    chip.innerHTML = `<span class="legend-line" aria-hidden="true"></span><span>${saga.shortName}</span>`;
    chip.addEventListener('click', () => {
      state.pinnedSaga = state.pinnedSaga === saga.id ? null : saga.id;
      renderSagaLegend();
      applyFocusState();
    });
    chip.addEventListener('mouseenter', () => {
      if (!state.pinnedSaga) applyFocusState(saga.id);
    });
    chip.addEventListener('mouseleave', () => {
      if (!state.pinnedSaga) applyFocusState();
    });
    dom.sagaLegend.appendChild(chip);
  }
}

function renderEraJumps() {
  dom.eraJumps.innerHTML = '';
  const targetYears = [1978, 1989, 2000, 2008, 2013, 2016, 2019, 2021, 2024, 2026];
  for (const yr of targetYears) {
    const match = visibleEntries.find((e) => e.year >= yr);
    if (!match) continue;
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'era-jump-btn';
    btn.dataset.year = String(yr);
    btn.textContent = String(yr);
    btn.addEventListener('click', () => {
      const targetRow = dom.timelineList.querySelector(`[data-entry-id="${match.id}"]`);
      if (targetRow) {
        targetRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
    li.appendChild(btn);
    dom.eraJumps.appendChild(li);
  }
}

// ==================== Renderizado del Árbol Cronológico ====================
function renderTimeline() {
  visibleEntries = getFilteredEntries();
  dom.timelineList.innerHTML = '';

  const hasResults = visibleEntries.length > 0;
  dom.emptyState.hidden = hasResults;
  dom.finaleCap.hidden = !hasResults || !visibleEntries.some((e) => e.id === 'avengers-doomsday');

  renderSagaLegend();
  renderEraJumps();

  if (!hasResults) {
    clearSvg();
    return;
  }

  const fragment = document.createDocumentFragment();

  visibleEntries.forEach((entry, index) => {
    const saga = SAGAS[entry.saga];

    // Hito / Era / Fase MCU
    if (entry.milestone) {
      const ms = document.createElement('li');
      ms.className = 'milestone-row';
      ms.dataset.saga = entry.saga;
      ms.style.setProperty('--ms-color', entry.isFinale ? '#10b981' : saga.color);
      ms.innerHTML = `
        <div class="milestone-pill">
          <span class="milestone-dot" aria-hidden="true"></span>
          <span>${entry.year} · ${entry.milestone}</span>
        </div>
      `;
      fragment.appendChild(ms);
    }

    // Alternancia izquierda / derecha (como en las imágenes de referencia 01 izq, 02 der, 03 izq...)
    const side = index % 2 === 0 ? 'left' : 'right';
    const row = document.createElement('li');
    row.className = `tree-row side-${side}`;
    if (entry.type === 'series' || entry.type === 'special') row.classList.add('is-series');
    if (entry.highlight) row.classList.add('is-highlight');
    if (entry.isFinale) row.classList.add('is-finale');

    row.dataset.entryId = entry.id;
    row.dataset.saga = entry.saga;
    row.dataset.year = String(entry.year);
    row.style.setProperty('--saga', entry.isFinale ? '#10b981' : saga.color);

    const seqNum = sagaSeqMap.get(entry.id);
    const seqBadge =
      entry.type === 'series'
        ? 'SERIE'
        : entry.type === 'special'
          ? 'ESPECIAL'
          : entry.phase
            ? entry.phase
            : `#${String(seqNum).padStart(2, '0')}`;

    const { sameSaga, xovers } = getConnectedCount(entry);
    const connLabel =
      xovers > 0
        ? `⚡ ${xovers} crossover${xovers > 1 ? 's' : ''}`
        : sameSaga > 1
          ? `⛓ ${sameSaga} en saga`
          : 'Obra única';

    const typeTagHtml =
      entry.type !== 'movie'
        ? `<span class="tag-type type-${entry.type}">${getTypeLabel(entry.type)}</span>`
        : entry.phase
          ? `<span class="tag-type type-phase">${entry.phase}</span>`
          : '';

    const crossoverTagHtml =
      entry.crossovers && entry.crossovers.length > 0
        ? `<span class="tag-type type-crossover">Multiverso</span>`
        : '';

    const branchHtml = `
      <div class="branch-unit">
        <button type="button" class="movie-card" data-card-id="${entry.id}" aria-label="${entry.title} (${entry.year}), ${saga.name}">
          <div class="card-year-box">
            <span class="card-year">${entry.year}</span>
            <span class="card-seq">${seqBadge}</span>
          </div>
          <div class="card-body">
            <div class="card-tags">
              <span class="tag-saga">
                <span class="tag-saga-dot" aria-hidden="true"></span>
                <span>${saga.shortName}</span>
              </span>
              ${typeTagHtml}
              ${crossoverTagHtml}
            </div>
            <h3 class="card-title">${entry.title}</h3>
            <p class="card-tagline">${entry.tagline}</p>
            <div class="card-footer-meta">
              <span class="card-lead">${entry.lead}</span>
              <span class="card-conn-count">${connLabel}</span>
            </div>
          </div>
        </button>
        <div class="emblem-node" aria-hidden="true">
          ${getIcon(entry.icon || saga.icon)}
        </div>
      </div>
    `;

    row.innerHTML = `
      <div class="slot-left">${side === 'left' ? branchHtml : ''}</div>
      <div class="slot-center"></div>
      <div class="slot-right">${side === 'right' ? branchHtml : ''}</div>
    `;

    const cardBtn = row.querySelector('.movie-card');
    cardBtn.addEventListener('mouseenter', () => {
      state.hoveredEntryId = entry.id;
      if (!state.pinnedSaga) applyFocusState();
    });
    cardBtn.addEventListener('mouseleave', () => {
      state.hoveredEntryId = null;
      if (!state.pinnedSaga) applyFocusState();
    });
    cardBtn.addEventListener('focus', () => {
      state.hoveredEntryId = entry.id;
      if (!state.pinnedSaga) applyFocusState();
    });
    cardBtn.addEventListener('blur', () => {
      state.hoveredEntryId = null;
      if (!state.pinnedSaga) applyFocusState();
    });
    cardBtn.addEventListener('click', () => openDetailDialog(entry.id));

    fragment.appendChild(row);
  });

  dom.timelineList.appendChild(fragment);

  setupRevealFallback();
  scheduleSvgRedraw();
  applyFocusState();
  updateScrollHUD();
}

// ==================== Dibujo Vectorial SVG del Árbol y Sagas Conectadas ====================
function clearSvg() {
  dom.svgRails.innerHTML = '';
  dom.svgCrossovers.innerHTML = '';
  dom.svgBranches.innerHTML = '';
  dom.svgJunctions.innerHTML = '';
}

function createSvgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function scheduleSvgRedraw() {
  if (drawScheduled) return;
  drawScheduled = true;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      drawScheduled = false;
      drawTreeConnections();
    });
  });
}

function getLayoutRect(el, ancestor) {
  let left = 0;
  let top = 0;
  let cur = el;
  while (cur && cur !== ancestor) {
    left += cur.offsetLeft;
    top += cur.offsetTop;
    cur = cur.offsetParent;
  }
  return {
    left,
    top,
    right: left + el.offsetWidth,
    bottom: top + el.offsetHeight,
    width: el.offsetWidth,
    height: el.offsetHeight
  };
}

function drawTreeConnections() {
  clearSvg();
  const rows = Array.from(dom.timelineList.querySelectorAll('.tree-row'));
  if (!rows.length) return;

  const width = dom.timelineCanvas.offsetWidth;
  const height = dom.timelineCanvas.offsetHeight;

  dom.treeSvg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  dom.treeSvg.setAttribute('width', width);
  dom.treeSvg.setAttribute('height', height);

  const isMobile = window.innerWidth <= 880;
  const firstCenterRect = getLayoutRect(rows[0].querySelector('.slot-center'), dom.timelineCanvas);
  const trunkCenterX = firstCenterRect.left + firstCenterRect.width / 2;
  const laneScale = isMobile ? 0.42 : window.innerWidth <= 1080 ? 0.72 : 1;

  // 1. Eje cronológico central muy sutil (guía de tiempo punteada de fondo)
  const spinePath = createSvgEl('path', {
    d: `M ${trunkCenterX} 0 L ${trunkCenterX} ${height}`,
    stroke: 'rgba(148, 163, 184, 0.14)',
    'stroke-width': 1.5,
    'stroke-dasharray': '3 9',
    class: 'svg-rail',
    'data-saga': 'core-spine'
  });
  dom.svgRails.appendChild(spinePath);

  // Recopilamos geometría exacta (invariante a transform/scroll-animations) de cada nodo visible
  const nodeGeo = new Map();
  const sagaNodes = new Map();

  for (const row of rows) {
    const id = row.dataset.entryId;
    const entry = entryMap.get(id);
    const saga = SAGAS[entry.saga];
    const side = isMobile ? 'right' : row.classList.contains('side-left') ? 'left' : 'right';

    const cardRect = getLayoutRect(row.querySelector('.movie-card'), dom.timelineCanvas);
    const emblemRect = getLayoutRect(row.querySelector('.emblem-node'), dom.timelineCanvas);

    const railX = trunkCenterX + saga.laneOffset * laneScale;
    const cardPortY = cardRect.top + cardRect.height / 2;
    const cardPortX = side === 'left' ? cardRect.right : cardRect.left;

    const emblemCenterX = emblemRect.left + emblemRect.width / 2;
    const emblemBottomY = emblemRect.bottom;

    if (!sagaNodes.has(entry.saga)) sagaNodes.set(entry.saga, []);
    const indexInSaga = sagaNodes.get(entry.saga).length;

    const geo = {
      id,
      entry,
      saga,
      indexInSaga,
      color: entry.isFinale ? '#10b981' : saga.color,
      side,
      railX,
      cardPortX,
      cardPortY,
      emblemCenterX,
      emblemBottomY
    };

    nodeGeo.set(id, geo);
    sagaNodes.get(entry.saga).push(geo);
  }

  // 2. Rieles verticales continuos por cada saga conectada (doble trazo neón limpio sin antenas ni falsos brotes)
  const addNeonPath = (parent, d, color, coreWidth, glowWidth, baseClass, attrs) => {
    parent.appendChild(
      createSvgEl('path', {
        d,
        stroke: color,
        'stroke-width': glowWidth,
        class: `${baseClass}-glow`,
        ...attrs
      })
    );
    parent.appendChild(
      createSvgEl('path', {
        d,
        stroke: color,
        'stroke-width': coreWidth,
        class: baseClass,
        ...attrs
      })
    );
  };

  // Conexión elegante desde el nodo raíz "1978 ORIGEN" únicamente al primer título visible de la cronología
  const veryFirstGeo = nodeGeo.get(visibleEntries[0].id);
  if (veryFirstGeo) {
    const startX = trunkCenterX;
    const endX = veryFirstGeo.railX;
    const endY = veryFirstGeo.cardPortY;
    let rootD;
    if (Math.abs(endX - startX) < 2) {
      rootD = `M ${startX} 0 L ${endX} ${endY}`;
    } else {
      const elbowY = Math.min(28, endY * 0.4);
      const dirX = endX > startX ? 1 : -1;
      const r = Math.min(14, Math.abs(endX - startX) * 0.45, elbowY * 0.6);
      rootD = `M ${startX} 0 L ${startX} ${elbowY - r} Q ${startX} ${elbowY} ${startX + dirX * r} ${elbowY} L ${endX - dirX * r} ${elbowY} Q ${endX} ${elbowY} ${endX} ${elbowY + r} L ${endX} ${endY}`;
    }
    addNeonPath(dom.svgRails, rootD, veryFirstGeo.color, 3, 9, 'svg-rail', { 'data-saga': veryFirstGeo.entry.saga });
  }

  for (const [sagaId, nodes] of sagaNodes.entries()) {
    const saga = SAGAS[sagaId];
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    const railX = first.railX;
    const isMcu = sagaId === 'mcu';
    const coreW = isMcu ? 4.2 : 2.8;
    const glowW = isMcu ? 12 : 8.5;

    // Línea vertical continua conectando película tras película dentro de la misma saga (Superman 1->2->3->4->Returns, etc.)
    if (nodes.length > 1) {
      const d = `M ${railX} ${first.cardPortY} L ${railX} ${last.cardPortY}`;
      addNeonPath(dom.svgRails, d, saga.color, coreW, glowW, 'svg-rail', { 'data-saga': sagaId });
    }

    // Conexión limpia desde el último nodo (Avengers: Doomsday) hacia el orbe final
    if (last.entry.isFinale) {
      const finaleD = `M ${railX} ${last.cardPortY} L ${trunkCenterX} ${height}`;
      addNeonPath(dom.svgRails, finaleD, '#10b981', 4, 12, 'svg-rail', { 'data-saga': sagaId });
    }
  }

  // 3. Brazos ortogonales limpios + tallo redondeado hacia el emblema satélite
  for (const geo of nodeGeo.values()) {
    const { id, entry, indexInSaga, color, side, railX, cardPortX, cardPortY, emblemCenterX, emblemBottomY } = geo;
    const dir = side === 'left' ? -1 : 1;
    const dx = Math.abs(cardPortX - railX);
    const hasRailAbove = indexInSaga > 0 || id === visibleEntries[0].id;

    // Si es el nacimiento de una saga (sin riel arriba), sale limpio horizontal desde su nodo origen (sin "antena" hacia arriba)
    // Si ya viene un riel desde arriba, hace un codo redondeado elegante desde el riel hacia la tarjeta
    let branchD;
    if (hasRailAbove) {
      const r = Math.min(14, dx * 0.45, 16);
      const turnX = railX + dir * r;
      branchD = `M ${railX} ${cardPortY - r} Q ${railX} ${cardPortY} ${turnX} ${cardPortY} L ${cardPortX} ${cardPortY}`;
    } else {
      branchD = `M ${railX} ${cardPortY} L ${cardPortX} ${cardPortY}`;
    }

    const branchAttrs = {
      'data-saga': entry.saga,
      'data-entry-id': id,
      'stroke-dasharray': entry.type === 'series' ? '6 4' : 'none'
    };
    addNeonPath(
      dom.svgBranches,
      branchD,
      color,
      entry.type === 'series' ? 2.1 : 2.7,
      entry.type === 'series' ? 6.5 : 8.5,
      'svg-branch',
      branchAttrs
    );

    // Mini tallo redondeado subiendo desde el brazo horizontal hasta el nodo circular de emblema
    const verticalGap = cardPortY - emblemBottomY;
    if (verticalGap > 4 && !isMobile) {
      const miniR = Math.min(10, verticalGap * 0.45);
      const startX = emblemCenterX - dir * miniR;
      const emblemStemD = `M ${startX} ${cardPortY} Q ${emblemCenterX} ${cardPortY} ${emblemCenterX} ${cardPortY - miniR} L ${emblemCenterX} ${emblemBottomY - 2}`;
      addNeonPath(dom.svgBranches, emblemStemD, color, 2.2, 7, 'svg-branch', {
        'data-saga': entry.saga,
        'data-entry-id': id
      });
    }

    // Nodo de unión brillante sobre el riel de la saga (doble aro luminoso en el inicio de cada saga)
    const isSagaOrigin = indexInSaga === 0;
    const dotHalo = createSvgEl('circle', {
      cx: railX,
      cy: cardPortY,
      r: isSagaOrigin ? 12.5 : entry.highlight ? 11 : 8,
      fill: color,
      'fill-opacity': isSagaOrigin ? 0.3 : 0.24,
      class: 'svg-junction',
      'data-saga': entry.saga,
      'data-entry-id': id
    });
    dom.svgJunctions.appendChild(dotHalo);

    if (isSagaOrigin) {
      const originRing = createSvgEl('circle', {
        cx: railX,
        cy: cardPortY,
        r: 9.2,
        fill: 'none',
        stroke: color,
        'stroke-width': 1.4,
        'stroke-opacity': 0.75,
        class: 'svg-junction',
        'data-saga': entry.saga,
        'data-entry-id': id
      });
      dom.svgJunctions.appendChild(originRing);
    }

    const dotOuter = createSvgEl('circle', {
      cx: railX,
      cy: cardPortY,
      r: isSagaOrigin || entry.highlight ? 6.2 : 4.8,
      fill: '#020306',
      stroke: color,
      'stroke-width': 2.5,
      class: 'svg-junction',
      'data-saga': entry.saga,
      'data-entry-id': id
    });
    const dotInner = createSvgEl('circle', {
      cx: railX,
      cy: cardPortY,
      r: isSagaOrigin || entry.highlight ? 2.6 : 1.9,
      fill: '#ffffff',
      class: 'svg-junction',
      'data-saga': entry.saga,
      'data-entry-id': id
    });
    dom.svgJunctions.appendChild(dotOuter);
    dom.svgJunctions.appendChild(dotInner);
  }

  // 4. Puentes Multiversales (Crossovers entre sagas distintas: Raimi/Webb -> No Way Home, Fox X-Men -> Deadpool & Wolverine -> Doomsday)
  for (const geo of nodeGeo.values()) {
    const { entry } = geo;
    if (!entry.crossovers) continue;

    for (const sourceId of entry.crossovers) {
      const src = nodeGeo.get(sourceId);
      if (!src) continue;

      const x1 = src.railX;
      const y1 = src.cardPortY;
      const x2 = geo.railX;
      const y2 = geo.cardPortY;

      // Curva fluida desde el riel de la saga origen hasta el nodo de convergencia
      const spanY = y2 - y1;
      const bowOffset = x1 === x2 ? 28 : (x1 < x2 ? -24 : 24);
      const cx1 = x1 + bowOffset;
      const cx2 = x2 + bowOffset * 0.5;
      const d = `M ${x1} ${y1} C ${cx1} ${y1 + spanY * 0.28}, ${cx2} ${y2 - spanY * 0.28}, ${x2} ${y2}`;

      dom.svgCrossovers.appendChild(
        createSvgEl('path', {
          d,
          stroke: src.color,
          'stroke-width': 2.4,
          class: 'svg-crossover',
          'data-source-id': sourceId,
          'data-target-id': geo.id,
          'data-source-saga': src.entry.saga,
          'data-target-saga': geo.entry.saga
        })
      );
    }
  }

  applyFocusState();
}

// ==================== Resaltado Interactivo de Sagas y Conexiones ====================
function applyFocusState(forcedSagaId = null) {
  const activeSaga = forcedSagaId || state.pinnedSaga;
  const hoveredId = !activeSaga ? state.hoveredEntryId : null;

  if (!activeSaga && !hoveredId) {
    dom.timelineCanvas.classList.remove('has-focus');
    dom.timelineCanvas.querySelectorAll('.is-highlighted').forEach((el) => el.classList.remove('is-highlighted'));
    return;
  }

  const highlightedSagas = new Set();
  const highlightedEntryIds = new Set();

  if (activeSaga) {
    highlightedSagas.add(activeSaga);
    for (const e of visibleEntries) {
      if (e.saga === activeSaga) highlightedEntryIds.add(e.id);
    }
  } else if (hoveredId) {
    const entry = entryMap.get(hoveredId);
    if (entry) {
      highlightedSagas.add(entry.saga);
      for (const e of visibleEntries) {
        if (e.saga === entry.saga) highlightedEntryIds.add(e.id);
      }
      // Si la película tiene crossovers, también iluminamos las películas origen/destino del multiverso
      if (entry.crossovers) {
        for (const srcId of entry.crossovers) {
          highlightedEntryIds.add(srcId);
          const srcEntry = entryMap.get(srcId);
          if (srcEntry) highlightedSagas.add(srcEntry.saga);
        }
      }
      const targets = crossoverTargetsMap.get(hoveredId) || [];
      for (const tId of targets) {
        highlightedEntryIds.add(tId);
      }
    }
  }

  dom.timelineCanvas.classList.add('has-focus');

  dom.timelineList.querySelectorAll('.tree-row').forEach((row) => {
    const match = highlightedEntryIds.has(row.dataset.entryId);
    row.classList.toggle('is-highlighted', match);
  });

  dom.timelineList.querySelectorAll('.milestone-row').forEach((ms) => {
    const match = highlightedSagas.has(ms.dataset.saga);
    ms.classList.toggle('is-highlighted', match);
  });

  dom.svgRails.querySelectorAll('.svg-rail, .svg-rail-glow').forEach((el) => {
    el.classList.toggle('is-highlighted', highlightedSagas.has(el.dataset.saga));
  });

  dom.svgBranches.querySelectorAll('.svg-branch, .svg-branch-glow').forEach((el) => {
    el.classList.toggle('is-highlighted', highlightedEntryIds.has(el.dataset.entryId));
  });

  dom.svgJunctions.querySelectorAll('.svg-junction').forEach((el) => {
    el.classList.toggle('is-highlighted', highlightedEntryIds.has(el.dataset.entryId));
  });

  dom.svgCrossovers.querySelectorAll('.svg-crossover').forEach((el) => {
    const match =
      highlightedEntryIds.has(el.dataset.sourceId) && highlightedEntryIds.has(el.dataset.targetId);
    el.classList.toggle('is-highlighted', match);
  });
}

// ==================== Modal Nativo de Detalle ====================
function openDetailDialog(entryId) {
  const entry = entryMap.get(entryId);
  if (!entry) return;
  const saga = SAGAS[entry.saga];
  const accent = entry.isFinale ? '#10b981' : saga.color;

  dom.dialogCard.style.setProperty('--saga', accent);
  dom.dialogEmblem.innerHTML = getIcon(entry.icon || saga.icon);
  dom.dialogTitle.textContent = entry.title;
  dom.dialogTagline.textContent = entry.tagline;
  dom.dialogSynopsis.textContent = entry.synopsis;

  const metaBadges = [
    `<span class="tag-type type-phase">${entry.year}</span>`,
    `<span class="tag-type type-phase">${saga.name}</span>`,
    `<span class="tag-type ${entry.type === 'movie' ? 'type-phase' : 'type-' + entry.type}">${getTypeLabel(entry.type)}</span>`
  ];
  if (entry.phase) {
    metaBadges.push(`<span class="tag-type type-series">${entry.phase}</span>`);
  }
  dom.dialogMetaRow.innerHTML = metaBadges.join('');

  dom.dialogFacts.innerHTML = `
    <div>
      <dt>Dirección / Showrunner</dt>
      <dd>${entry.director}</dd>
    </div>
    <div>
      <dt>Protagonistas clave</dt>
      <dd>${entry.lead}</dd>
    </div>
  `;

  // Construimos los chips de conexión (Anterior, Siguiente, Crossovers)
  const connSections = [];

  const prevIds = entry.prev || [];
  if (prevIds.length > 0) {
    connSections.push({
      title: 'Viene de (Conexión anterior)',
      ids: prevIds
    });
  }

  const nextIds = nextMap.get(entry.id) || [];
  if (nextIds.length > 0) {
    connSections.push({
      title: 'Continúa en (Secuela / Siguiente paso)',
      ids: nextIds
    });
  }

  const xoverIds = [
    ...(entry.crossovers || []),
    ...(crossoverTargetsMap.get(entry.id) || [])
  ];
  if (xoverIds.length > 0) {
    connSections.push({
      title: 'Puentes Multiversales (Crossovers)',
      ids: [...new Set(xoverIds)]
    });
  }

  dom.dialogConnections.innerHTML = '';
  for (const section of connSections) {
    const groupEl = document.createElement('div');
    const heading = document.createElement('h4');
    heading.className = 'conn-group-title';
    heading.textContent = section.title;
    groupEl.appendChild(heading);

    const chipsWrap = document.createElement('div');
    chipsWrap.className = 'conn-chips';

    for (const targetId of section.ids) {
      const target = entryMap.get(targetId);
      if (!target) continue;
      const targetSaga = SAGAS[target.saga];
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'conn-jump-btn';
      chip.style.setProperty('--chip-color', targetSaga.color);
      chip.textContent = `${target.year} · ${target.title}`;
      chip.addEventListener('click', () => jumpToEntry(targetId));
      chipsWrap.appendChild(chip);
    }

    groupEl.appendChild(chipsWrap);
    dom.dialogConnections.appendChild(groupEl);
  }

  dom.dialogPinSaga.textContent =
    state.pinnedSaga === entry.saga
      ? `Quitar resaltado fijo de ${saga.shortName}`
      : `Iluminar toda la saga ${saga.shortName} en el árbol`;

  dom.dialogPinSaga.onclick = () => {
    state.pinnedSaga = state.pinnedSaga === entry.saga ? null : entry.saga;
    renderSagaLegend();
    applyFocusState();
    dom.dialog.close();
  };

  dom.dialog.showModal();
}

function jumpToEntry(targetId) {
  dom.dialog.close();
  let targetRow = dom.timelineList.querySelector(`[data-entry-id="${targetId}"]`);

  // Si está oculto por filtros actuales, reseteamos filtros para poder navegar
  if (!targetRow) {
    state.filterGroup = 'all';
    state.includeSeries = true;
    state.searchQuery = '';
    dom.toggleSeries.checked = true;
    dom.searchInput.value = '';
    renderFilterPills();
    renderTimeline();
    targetRow = dom.timelineList.querySelector(`[data-entry-id="${targetId}"]`);
  }

  if (targetRow) {
    targetRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const card = targetRow.querySelector('.movie-card');
    if (card) {
      card.focus({ preventScroll: true });
    }
  }
}

// ==================== Fallback IntersectionObserver para Scroll-Reveal ====================
function setupRevealFallback() {
  const supportsViewTimeline = CSS.supports('(animation-timeline: view()) and (animation-range: entry)');
  const wantsMotion = window.matchMedia('(prefers-reduced-motion: no-preference)').matches;

  if (revealObserver) {
    revealObserver.disconnect();
    revealObserver = null;
  }

  if (supportsViewTimeline || !wantsMotion) {
    dom.timelineCanvas.classList.remove('js-reveal-fallback');
    return;
  }

  dom.timelineCanvas.classList.add('js-reveal-fallback');
  revealObserver = new IntersectionObserver(
    (entries) => {
      for (const item of entries) {
        if (item.isIntersecting) {
          item.target.classList.add('is-visible');
          revealObserver.unobserve(item.target);
        }
      }
    },
    { rootMargin: '0px 0px -8% 0px', threshold: 0.08 }
  );

  dom.timelineList.querySelectorAll('.tree-row').forEach((row) => revealObserver.observe(row));
}

// ==================== Barra de Progreso y Año Actual en Scroll ====================
function updateScrollHUD() {
  const doc = document.documentElement;
  const maxScroll = Math.max(1, doc.scrollHeight - window.innerHeight);
  const progress = Math.min(100, Math.max(0, (window.scrollY / maxScroll) * 100));
  dom.progressBar.style.width = `${progress}%`;

  if (dom.yearRail) {
    dom.yearRail.classList.toggle('is-visible', window.scrollY > 260);
  }

  const rows = dom.timelineList.querySelectorAll('.tree-row');
  if (!rows.length) return;

  const focusLine = window.innerHeight * 0.56;
  let activeYear = rows[0].dataset.year;
  for (const row of rows) {
    const rect = row.getBoundingClientRect();
    if (rect.top <= focusLine) {
      activeYear = row.dataset.year;
    } else {
      break;
    }
  }

  dom.currentYearDisplay.textContent = activeYear;

  const yearNum = Number(activeYear);
  const jumpBtns = Array.from(dom.eraJumps.querySelectorAll('.era-jump-btn'));
  let activeBtn = jumpBtns[0];
  for (const btn of jumpBtns) {
    if (Number(btn.dataset.year) <= yearNum) {
      activeBtn = btn;
    }
  }
  jumpBtns.forEach((btn) => btn.classList.toggle('is-current', btn === activeBtn));
}

// ==================== Fondo Estelar Cósmico (<canvas>) ====================
function initStarfield() {
  const canvas = dom.starCanvas;
  const ctx = canvas.getContext('2d');
  let stars = [];
  let animId = null;

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = window.innerWidth * dpr;
    canvas.height = window.innerHeight * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const count = Math.min(200, Math.floor((window.innerWidth * window.innerHeight) / 8500));
    stars = Array.from({ length: count }, () => ({
      x: Math.random() * window.innerWidth,
      y: Math.random() * window.innerHeight,
      r: Math.random() * 1.4 + 0.35,
      alpha: Math.random() * 0.65 + 0.2,
      speed: Math.random() * 0.008 + 0.003,
      phase: Math.random() * Math.PI * 2,
      tint: Math.random() > 0.82 ? '#7dd3fc' : Math.random() > 0.9 ? '#fda4af' : '#ffffff'
    }));
    drawFrame(0);
  }

  function drawFrame(t) {
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    for (const s of stars) {
      const twinkle = state.starsPaused ? 1 : 0.65 + 0.35 * Math.sin(t * s.speed + s.phase);
      ctx.globalAlpha = s.alpha * twinkle;
      ctx.fillStyle = s.tint;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function loop(t) {
    if (!state.starsPaused) {
      drawFrame(t * 0.06);
      animId = requestAnimationFrame(loop);
    }
  }

  function syncButtonLabel() {
    dom.toggleStars.textContent = state.starsPaused ? 'Reanudar fondo' : 'Pausar fondo';
  }

  dom.toggleStars.addEventListener('click', () => {
    state.starsPaused = !state.starsPaused;
    syncButtonLabel();
    if (state.starsPaused) {
      if (animId) cancelAnimationFrame(animId);
      drawFrame(0);
    } else {
      animId = requestAnimationFrame(loop);
    }
  });

  window.addEventListener('resize', resize, { passive: true });
  syncButtonLabel();
  resize();
  if (!state.starsPaused) {
    animId = requestAnimationFrame(loop);
  }
}

// ==================== Eventos Globales e Inicialización ====================
function bindEvents() {
  dom.toggleSeries.addEventListener('change', (e) => {
    state.includeSeries = e.target.checked;
    renderTimeline();
  });

  dom.searchInput.addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    renderTimeline();
  });

  dom.resetFiltersBtn.addEventListener('click', () => {
    state.filterGroup = 'all';
    state.includeSeries = true;
    state.searchQuery = '';
    state.pinnedSaga = null;
    dom.toggleSeries.checked = true;
    dom.searchInput.value = '';
    renderFilterPills();
    renderTimeline();
  });

  dom.dialogClose.addEventListener('click', () => dom.dialog.close());
  dom.dialog.addEventListener('click', (e) => {
    if (e.target === dom.dialog) dom.dialog.close();
  });

  let scrollTick = false;
  window.addEventListener(
    'scroll',
    () => {
      if (!scrollTick) {
        scrollTick = true;
        requestAnimationFrame(() => {
          updateScrollHUD();
          scrollTick = false;
        });
      }
    },
    { passive: true }
  );

  // Redibujo exacto del SVG ante cambios de tamaño o fuentes cargadas
  const resizeObserver = new ResizeObserver(() => scheduleSvgRedraw());
  resizeObserver.observe(dom.timelineCanvas);
  window.addEventListener('resize', () => scheduleSvgRedraw(), { passive: true });
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => scheduleSvgRedraw());
  }
}

function init() {
  updateStats();
  renderFilterPills();
  bindEvents();
  renderTimeline();
  initStarfield();
}

init();
