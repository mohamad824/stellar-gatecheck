// Pure web-UX helpers (browser + Node tests share this logic).
// A verdict describes ledger state at check time; after 60 s the
// freshness pill must say so instead of still reading "FRESH".
export const STALE_AFTER_SECONDS = 60;
export function freshnessPillState(checkedAt, nowMs = Date.now()) {
  const checked = typeof checkedAt === "string" ? Date.parse(checkedAt) : NaN;
  if (Number.isNaN(checked)) return { stale: false, ageSeconds: null };
  const ageSeconds = Math.max(0, Math.floor((nowMs - checked) / 1000));
  return { stale: ageSeconds > STALE_AFTER_SECONDS, ageSeconds };
}
// Batch rendering is capped so a 500-row result cannot freeze the
// page building hundreds of verdict cards at once; the summary and
// exports always cover every row, cards page in on demand.
export const RENDER_CAP = 100;
export function renderWindow(total, limit = RENDER_CAP) {
  const shown = Math.max(0, Math.min(total, limit));
  return { shown, hidden: total - shown, hasMore: total > shown,
    nextLimit: shown + RENDER_CAP };
}
