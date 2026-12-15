import { fitLabelsToArcs } from './modules/dom.js';
import { RADAR_FONT_CSS } from './modules/fonts.js';
import { connectViews, refreshAll } from './modules/views.js';

// Entrada para index.html. Los módulos comparten un único estado.
import { drawMain } from './modules/main-view.js';
import { drawSidebar } from './modules/sidebar.js';

connectViews({main:drawMain, sidebar:drawSidebar});

document.addEventListener('DOMContentLoaded', () => {
  const style = document.createElement('style');
  style.textContent = RADAR_FONT_CSS;
  document.head.appendChild(style);
  refreshAll();
  Promise.all([
    document.fonts.load('700 32px "Barlow Condensed"'),
    document.fonts.load('400 14px "IBM Plex Sans"'),
    document.fonts.load('700 14px "IBM Plex Sans"'),
  ]).then(() => document.querySelectorAll('svg[id^="wheel-svg"]').forEach(fitLabelsToArcs));
});

// API pública para integraciones con versiones anteriores.
export { applyPreset } from './modules/categories.js';
export { bucketColor } from './modules/colors.js';
export { customPresetName, shortlistPresetLabel } from './modules/configuration.js';
export { el, opt } from './modules/dom.js';
export { comparisonContextLabel, groupRows } from './modules/filters.js';
export { minutesLabel, radarHeader } from './modules/header.js';
export { fetchFlagDataUri, svgStringToPngDataUrl } from './modules/media.js';
export { numVal } from './modules/numbers.js';
export { playerLabel, resolveCountryName, selectPlayerForWheel, sortedRowsForPicker, titleForRow } from './modules/players.js';
export { renderWheelSVG } from './modules/radar.js';
export { currentShortlistInfo, getShortlistItem, isShortlisted, loadShortlist, removeShortlistItem, renameCurrentShortlist, shortlistKey, updateShortlistItem, upsertShortlist } from './modules/shortlist-store.js';
export { state } from './modules/state.js';
export { computePercentile, fmtVal, minutesSummary, ordinal } from './modules/statistics.js';
export { refreshAll, renderMain } from './modules/views.js';
