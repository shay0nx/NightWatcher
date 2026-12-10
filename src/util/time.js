'use strict';
// Timestamps are always YYYY-MM-DDTHH:MM:SS+06:00 (PS §7.2), i.e. Dhaka local time.
const TS_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\+06:00$/;

function parseTs(ts) {
  const m = TS_RE.exec(ts);
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  return Date.UTC(y, mo - 1, d, h, mi, s) - 6 * 3600 * 1000;
}
const dhakaHour = (ts) => Number(ts.slice(11, 13));
const dhakaDate = (ts) => ts.slice(0, 10);
const dayNumber = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return Math.floor(Date.UTC(y, m - 1, d) / 86400000); };

module.exports = { parseTs, dhakaHour, dhakaDate, dayNumber };
