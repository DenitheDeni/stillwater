/* ==========================================================================
   Stillwater — Main Application Controller
   Flow:
     1. Distraction Vault Intake (park tempting links + optional micro-task)
     2. Tapering Fluid Sandbox (vivid -> muted -> controls lock -> dull grey)
     3. 5-Minute Rule Launchpad (micro-step shrinker + guilt-free contract)
     4. 5-Minute Active Focus Sprint (drift-proof timer + brown noise)
     5. Honest Check-In (ride momentum +5/+10/+25m OR guilt-free vault unlock)
   ========================================================================== */

(function (global) {
  'use strict';

  const STORAGE_VAULT_KEY = 'stillwater_vault_v1';
  const STORAGE_STATS_KEY = 'stillwater_stats_v1';
  const STORAGE_HISTORY_KEY = 'stillwater_history_v1';
  const STORAGE_WEEKLY_SEEN_KEY = 'stillwater_weekly_seen_v1';
  const STORAGE_WEEKLY_AUTO_KEY = 'stillwater_weekly_auto_v1';
  const STORAGE_BOUNCE_KEY = 'stillwater_last_open_v1';
  const RING_CIRCUMFERENCE = 2 * Math.PI * 106; // matches r="106" in index.html

  const QUICK_SITES = [
    'youtube.com',
    'reddit.com',
    'tiktok.com',
    'x.com',
    'instagram.com',
    'twitch.tv',
    'netflix.com',
    'news.ycombinator.com'
  ];

  const TASK_IDEAS = [
    'Write two rough sentences',
    'Open the doc and read 1 page',
    'Reply to 2 emails',
    'Do the first couple of questions',
    'Clean up one small section'
  ];

  const POST_FADE_SETTLE_SEC = 2.5; // Wait until all grey trails finish fading before asking to work

  const TAPER_WHISPERS = [
    { at: 0.00, text: 'Go ahead, play with the fluid and let your mind decompress.' }
  ];

  /* ========================================================================
     PURE HELPERS (also exported for verification tests)
     ======================================================================== */

  function clamp(v, min, max) {
    return v < min ? min : v > max ? max : v;
  }

  function dateToKey(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }

  function todayKey() {
    return dateToKey(new Date());
  }

  const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const SHORT_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  function getWeekDates(referenceDate, weekOffset) {
    const ref = referenceDate ? new Date(referenceDate.getTime()) : new Date();
    const todayStr = dateToKey(ref);
    const offsetFromMon = (ref.getDay() + 6) % 7; // Mon=0 .. Sun=6
    const monday = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() - offsetFromMon + (weekOffset || 0) * 7);

    const days = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
      const key = dateToKey(d);
      days.push({
        key: key,
        label: SHORT_DAYS[i],
        isToday: key === todayStr
      });
    }

    const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
    const rangeLabel = SHORT_MONTHS[monday.getMonth()] + ' ' + monday.getDate() +
      ' - ' + SHORT_MONTHS[sunday.getMonth()] + ' ' + sunday.getDate();

    return {
      weekId: days[0].key,
      rangeLabel: rangeLabel,
      days: days
    };
  }

  function computeWeeklySummary(history, referenceDate, weekOffset) {
    const week = getWeekDates(referenceDate, weekOffset || 0);
    const safeHistory = history && typeof history === 'object' ? history : {};

    let totalMinutes = 0;
    let totalSessions = 0;
    let totalSandboxUses = 0;
    let activeDays = 0;
    const taskSet = new Set();
    const tasks = [];

    const dayRows = week.days.map(function (d) {
      const entry = safeHistory[d.key] || {};
      const mins = Number(entry.minutes) || 0;
      const sessions = Number(entry.sessions) || 0;
      const sandboxUses = Number(entry.sandboxUses) || 0;

      totalMinutes += mins;
      totalSessions += sessions;
      totalSandboxUses += sandboxUses;
      if (mins > 0 || sessions > 0 || sandboxUses > 0) activeDays++;

      if (Array.isArray(entry.tasks)) {
        entry.tasks.forEach(function (t) {
          const clean = String(t || '').trim();
          if (clean && !taskSet.has(clean) && tasks.length < 6) {
            taskSet.add(clean);
            tasks.push(clean);
          }
        });
      }

      return {
        key: d.key,
        label: d.label,
        isToday: d.isToday,
        minutes: mins,
        sessions: sessions,
        sandboxUses: sandboxUses
      };
    });

    let praiseTitle = '';
    let praiseBody = '';
    let note = '';

    if (totalSessions >= 7 || totalMinutes >= 60) {
      praiseTitle = 'You had a great week.';
      praiseBody = 'You focused for ' + totalMinutes + ' minutes across ' + totalSessions + ' ' +
        (totalSessions === 1 ? 'session' : 'sessions') + ' on ' + activeDays + ' ' +
        (activeDays === 1 ? 'day' : 'days') + '. Following through when distractions are right there takes real effort, so genuinely well done.';
      note = 'Keep whatever rhythm worked for you this week. Small starts really add up.';
    } else if (totalSessions >= 3 || totalMinutes >= 20) {
      praiseTitle = 'Really solid week.';
      praiseBody = 'You put in ' + totalMinutes + ' minutes across ' + totalSessions + ' ' +
        (totalSessions === 1 ? 'session' : 'sessions') + ' on ' + activeDays + ' ' +
        (activeDays === 1 ? 'day' : 'days') + '. Showing up steadily like that is something to feel good about.';
      note = 'Even short 5-minute sessions build the habit of getting started.';
    } else if (totalSessions >= 1 || totalMinutes >= 1) {
      praiseTitle = 'You showed up this week.';
      praiseBody = 'You put in ' + totalMinutes + ' minutes across ' + totalSessions + ' ' +
        (totalSessions === 1 ? 'session' : 'sessions') + '. Getting started when you would rather scroll is a real win, and every time makes the next start a bit easier.';
      note = 'You do not need a perfect week for your progress to count.';
    } else if (totalSandboxUses >= 1) {
      praiseTitle = 'You paused before scrolling.';
      praiseBody = 'You chose the fluid sandbox ' + totalSandboxUses + ' ' +
        (totalSandboxUses === 1 ? 'time' : 'times') + ' this week instead of jumping straight into distracting sites. Catching yourself in the moment is a genuine step forward.';
      note = 'Next time you feel up to it, try following a pause with one 5-minute timer.';
    } else {
      praiseTitle = weekOffset === -1 ? 'Quiet week.' : 'Fresh week ahead.';
      praiseBody = weekOffset === -1
        ? 'Nothing was logged last week, and that is completely fine. You can start fresh anytime with just 5 minutes.'
        : 'Nothing logged yet this week, and that is completely okay. Even a single 5-minute start counts whenever you feel ready.';
      note = 'Small starts are enough.';
    }

    return {
      weekId: week.weekId,
      rangeLabel: week.rangeLabel,
      totalMinutes: totalMinutes,
      totalSessions: totalSessions,
      totalSandboxUses: totalSandboxUses,
      activeDays: activeDays,
      tasks: tasks,
      days: dayRows,
      praiseTitle: praiseTitle,
      praiseBody: praiseBody,
      note: note
    };
  }

  function shouldAutoOpenWeeklySummary(history, referenceDate, lastSeenWeekId, autoEnabled) {
    if (autoEnabled === false) {
      return { open: false, weekOffset: 0, weekId: null };
    }
    const now = referenceDate ? new Date(referenceDate.getTime()) : new Date();
    const dayOfWeek = now.getDay(); // 0 = Sunday
    const thisWeek = getWeekDates(now, 0);

    // End of week (Sunday): open this week's summary once automatically
    if (dayOfWeek === 0 && lastSeenWeekId !== thisWeek.weekId) {
      return { open: true, weekOffset: 0, weekId: thisWeek.weekId };
    }

    // If user didn't open the site on Sunday, catch them gently early next week (Mon-Wed) if last week had activity
    if (dayOfWeek >= 1 && dayOfWeek <= 3) {
      const lastWeek = getWeekDates(now, -1);
      if (lastSeenWeekId !== lastWeek.weekId && lastSeenWeekId !== thisWeek.weekId) {
        const lastSum = computeWeeklySummary(history, now, -1);
        if (lastSum.totalMinutes > 0 || lastSum.totalSandboxUses > 0) {
          return { open: true, weekOffset: -1, weekId: lastWeek.weekId };
        }
      }
    }

    return { open: false, weekOffset: 0, weekId: null };
  }

  /**
   * Parse user-pasted URLs/domains (single or comma/space/newline-separated).
   * Returns array of { domain: string, url: string }.
   */
  function parseDistractionInput(raw) {
    if (!raw || typeof raw !== 'string') return [];
    const tokens = raw.split(/[\s,;]+/).map(function (s) { return s.trim(); }).filter(Boolean);
    const results = [];
    const seen = new Set();

    for (let i = 0; i < tokens.length; i++) {
      let token = tokens[i].replace(/^[("'<[]+|[)"'>\].!?]+$/g, '');
      if (!token) continue;

      let candidate = token;
      if (!/^https?:\/\//i.test(candidate)) {
        candidate = 'https://' + candidate;
      }

      try {
        const parsed = new URL(candidate);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
        const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
        if (!host || host.indexOf('.') === -1 || host.startsWith('.') || host.endsWith('.')) continue;
        if (seen.has(host)) continue;
        seen.add(host);
        results.push({ domain: host, url: parsed.href });
      } catch (e) {
        // Ignore malformed tokens
      }
    }
    return results;
  }

  function formatMMSS(totalSeconds) {
    const sec = Math.max(0, Math.ceil(totalSeconds));
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

  /**
   * Compute full control-degradation & visual taper state from boredom progress t in [0, 1].
   */
  function computeTaperState(t) {
    const b = clamp(t, 0, 1);
    const stim = 1 - b;
    const saturation = clamp(1 - Math.pow(clamp((b - 0.22) / 0.76, 0, 1), 1.25), 0, 1);

    let phase = 'Vivid';
    if (b >= 0.94) phase = 'Still';
    else if (b >= 0.82) phase = 'Monochrome';
    else if (b >= 0.56) phase = 'Flattening';
    else if (b >= 0.28) phase = 'Cooling';

    // Progressive control lock thresholds & shrinking slider caps across the full taper
    const burstDimming = b >= 0.26 && b < 0.35;
    const burstLocked = b >= 0.35;

    const paletteDimming = b >= 0.39 && b < 0.48;
    const paletteLocked = b >= 0.48;

    const glowDimming = b >= 0.50 && b < 0.58;
    const glowLocked = b >= 0.58;

    const flowDimming = b >= 0.60 && b < 0.68;
    const flowLocked = b >= 0.68;

    const curlCap = Math.round(clamp(1 - clamp((b - 0.40) / 0.40, 0, 1), 0, 1) * 100);
    const curlDimming = b >= 0.56 && b < 0.80;
    const curlLocked = b >= 0.80;

    const brushCap = Math.round(12 + clamp(1 - clamp((b - 0.52) / 0.36, 0, 1), 0, 1) * 88);
    const brushDimming = b >= 0.68 && b < 0.88;
    const brushLocked = b >= 0.88;

    const dockCollapsed = b >= 0.94;

    return {
      boredom: b,
      stimulation: stim,
      stimPercent: Math.round(stim * 100),
      saturation: saturation,
      phase: phase,
      controls: {
        burst: { dimming: burstDimming, locked: burstLocked },
        palette: { dimming: paletteDimming, locked: paletteLocked },
        glow: { dimming: glowDimming, locked: glowLocked },
        flow: { dimming: flowDimming, locked: flowLocked },
        curl: { cap: curlCap, dimming: curlDimming, locked: curlLocked },
        brush: { cap: brushCap, dimming: brushDimming, locked: brushLocked },
        dockCollapsed: dockCollapsed
      }
    };
  }

  function buildUserscript(sites, appUrl) {
    if (!sites.length) return '// Add at least one distracting site first.';
    var rawUrl = (appUrl || 'http://localhost:8000/').split('?')[0].split('#')[0];
    var targetUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : 'http://localhost:8000/';
    const matchLines = [];
    sites.forEach(function (s) {
      matchLines.push('// @match        *://' + s.domain + '/*');
      matchLines.push('// @match        *://*.' + s.domain + '/*');
    });

    return [
      '// ==UserScript==',
      '// @name         Stillwater — Optional Stress-Relief Pop-Up',
      '// @namespace    stillwater-focus',
      '// @version      1.1',
      '// @description  Floats an optional stress-relief fluid sandbox offer on distracting sites (never locks you out).',
      matchLines.join('\n'),
      '// @run-at       document-end',
      '// @noframes',
      '// @grant        none',
      '// ==/UserScript==',
      '',
      '(function () {',
      '  "use strict";',
      '  var host = location.hostname.replace(/^www\\./, "");',
      '  var dismissKey = "stillwater_dismissed_" + host;',
      '  if (document.getElementById("stillwater-offer-host")) return;',
      '  try { if (sessionStorage.getItem(dismissKey)) return; } catch (e) {}',
      '',
      '  var stillwaterBase = ' + JSON.stringify(targetUrl) + ';',
      '  var sandboxHref = stillwaterBase + "?from=" + encodeURIComponent(host) + "&autostart=1";',
      '',
      '  function mountPopup() {',
      '    if (document.getElementById("stillwater-offer-host")) return;',
      '    var root = document.createElement("div");',
      '    root.id = "stillwater-offer-host";',
      '    root.style.cssText = "position:fixed;bottom:20px;right:20px;z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;line-height:normal;";',
      '',
      '    var card = document.createElement("div");',
      '    card.style.cssText = "width:340px;max-width:calc(100vw - 32px);background:#121624;color:#f2f4fa;border:1px solid rgba(255,255,255,0.16);border-radius:18px;box-shadow:0 22px 60px rgba(0,0,0,0.55);overflow:hidden;";',
      '',
      '    var header = document.createElement("div");',
      '    header.style.cssText = "padding:12px 16px;background:linear-gradient(110deg,#1a1f36,#1b2e44);border-bottom:1px solid rgba(255,255,255,0.08);display:flex;justify-content:space-between;align-items:center;";',
      '',
      '    var badge = document.createElement("span");',
      '    badge.textContent = "STILLWATER · OPTIONAL PAUSE";',
      '    badge.style.cssText = "font-size:11px;font-weight:700;color:#67e8f9;letter-spacing:0.04em;";',
      '',
      '    var closeBtn = document.createElement("button");',
      '    closeBtn.type = "button";',
      '    closeBtn.textContent = "×";',
      '    closeBtn.setAttribute("aria-label", "Close pop-up");',
      '    closeBtn.style.cssText = "background:none;border:none;color:#94a3b8;font-size:20px;cursor:pointer;line-height:1;padding:0 2px;";',
      '',
      '    header.appendChild(badge);',
      '    header.appendChild(closeBtn);',
      '',
      '    var body = document.createElement("div");',
      '    body.style.cssText = "padding:16px;";',
      '',
      '    var title = document.createElement("div");',
      '    title.textContent = "Unwind before scrolling " + host + "?";',
      '    title.style.cssText = "font-size:16px;font-weight:700;margin-bottom:6px;color:#f2f4fa;";',
      '',
      '    var copy = document.createElement("div");',
      '    copy.textContent = "Try a soothing neon fluid sandbox instead. Zero lockouts, you can always stay here.";',
      '    copy.style.cssText = "font-size:13px;line-height:1.5;color:#a6b0c7;margin-bottom:14px;";',
      '',
      '    var launchLink = document.createElement("a");',
      '    launchLink.href = sandboxHref;',
      '    launchLink.textContent = "✦ Unwind in Fluid Sandbox instead";',
      '    launchLink.style.cssText = "display:block;text-align:center;padding:10px 14px;border-radius:10px;background:linear-gradient(100deg,#6d4aff,#22b8cf);color:#fff;font-weight:600;font-size:13px;text-decoration:none;margin-bottom:8px;";',
      '',
      '    var stayBtn = document.createElement("button");',
      '    stayBtn.type = "button";',
      '    stayBtn.textContent = "No thanks, continue to " + host;',
      '    stayBtn.style.cssText = "width:100%;padding:8px 12px;border-radius:10px;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.12);color:#cbd5e1;font-size:12px;cursor:pointer;";',
      '',
      '    body.appendChild(title);',
      '    body.appendChild(copy);',
      '    body.appendChild(launchLink);',
      '    body.appendChild(stayBtn);',
      '',
      '    card.appendChild(header);',
      '    card.appendChild(body);',
      '    root.appendChild(card);',
      '    (document.body || document.documentElement).appendChild(root);',
      '',
      '    function dismiss() {',
      '      try { sessionStorage.setItem(dismissKey, "1"); } catch (e) {}',
      '      root.remove();',
      '    }',
      '    closeBtn.addEventListener("click", dismiss);',
      '    stayBtn.addEventListener("click", dismiss);',
      '  }',
      '',
      '  if (document.body) {',
      '    mountPopup();',
      '  } else {',
      '    document.addEventListener("DOMContentLoaded", mountPopup, { once: true });',
      '  }',
      '})();'
    ].join('\n');
  }

  /**
   * Detect whether the visitor arrived via a redirect (e.g. LeechBlock NG `?redirect=1&from=$U`
   * or `?from=youtube.com`) vs. a normal direct visit.
   * Normal visits ALWAYS return { isRedirect: false, autostart: false, site: null }.
   */
  function detectRedirect(searchStr) {
    if (!searchStr || typeof searchStr !== 'string') {
      return { isRedirect: false, autostart: false, site: null };
    }
    const params = new URLSearchParams(searchStr);
    const autostart = params.get('autostart') === '1';
    const hasRedirectFlag = params.has('redirect') && params.get('redirect') !== '0' && params.get('redirect') !== 'false';
    const rawSite = params.get('from') || params.get('url') || params.get('blocked') || params.get('site') || '';
    const hasSourceParam = Boolean(rawSite.trim());

    if (!hasRedirectFlag && !hasSourceParam && !autostart) {
      return { isRedirect: false, autostart: false, site: null };
    }

    const parsed = parseDistractionInput(rawSite);
    const site = parsed.length > 0 ? parsed[0] : null;
    const hasAllowInParam = /stillwater-allow|stillwater_allow=1/i.test(rawSite);
    return {
      isRedirect: hasRedirectFlag || hasSourceParam,
      autostart: autostart,
      site: site,
      bouncedFromAllow: hasAllowInParam
    };
  }

  /**
   * Append Stillwater's allow marker (#stillwater-allow or ?stillwater_allow=1)
   * so the Stillwater Redirector extension automatically pauses redirecting that site
   * when the user clicks "No thanks, open anyway" or takes a break.
   */
  function buildAllowUrl(rawUrl, fallbackDomain) {
    try {
      const candidate = rawUrl && /^https?:\/\//i.test(rawUrl)
        ? rawUrl
        : 'https://' + (fallbackDomain || '');
      const u = new URL(candidate);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '#';
      if (!u.hash) {
        u.hash = 'stillwater-allow';
      } else if (u.hash !== '#stillwater-allow') {
        u.searchParams.set('stillwater_allow', '1');
      }
      return u.href;
    } catch (e) {
      return fallbackDomain ? 'https://' + fallbackDomain + '/#stillwater-allow' : '#';
    }
  }

  // Export testable pure helpers for Node verification if run outside browser
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      parseDistractionInput: parseDistractionInput,
      computeTaperState: computeTaperState,
      formatMMSS: formatMMSS,
      buildUserscript: buildUserscript,
      detectRedirect: detectRedirect,
      buildAllowUrl: buildAllowUrl,
      getWeekDates: getWeekDates,
      computeWeeklySummary: computeWeeklySummary,
      shouldAutoOpenWeeklySummary: shouldAutoOpenWeeklySummary,
      POST_FADE_SETTLE_SEC: POST_FADE_SETTLE_SEC
    };
    return;
  }

  /* ========================================================================
     APP STATE & DOM REFERENCES
     ======================================================================== */

  const state = {
    stage: 'intake', // 'intake' | 'sandbox' | 'bridge' | 'timer' | 'complete'
    vault: [],       // [{ domain, url }]
    taskText: '',
    taperDuration: 120,        // user-selected pace on intake (45 | 120 | 210)
    activeTaperDuration: 120,  // active sandbox run duration
    fastPreview: false,

    // Sandbox runtime
    sandboxElapsed: 0,
    postFadeElapsed: 0,
    sandboxLastFrame: 0,
    sandboxRaf: null,
    boredOverlayShown: false,
    boredOverlayDismissed: false,
    lastWhisperIndex: -1,
    activePalette: 'prism',
    activeFlow: 'free',
    glowEnabled: true,

    // Timer runtime
    timerTotalSec: 300,
    timerRemainingMs: 300000,
    timerEndAt: 0,
    timerPaused: false,
    timerInterval: null,
    sessionMinutesTotal: 0,
    isExtensionSprint: false,

    // Currently offered site inside optional pop-up
    offerSite: null,
    offerIsRedirect: false,

    // Persisted daily stats & weekly history
    stats: { date: todayKey(), startsToday: 0, minutesToday: 0 },
    history: {},
    weeklyAutoEnabled: true,
    weeklyViewOffset: 0
  };

  const audio = new global.StillwaterAudio();
  let fluid = null;

  const $ = function (id) { return document.getElementById(id); };

  const views = {
    intake: $('view-intake'),
    sandbox: $('view-sandbox'),
    bridge: $('view-bridge'),
    timer: $('view-timer'),
    complete: $('view-complete')
  };

  /* ========================================================================
     PERSISTENCE
     ======================================================================== */

  function loadPersistedState() {
    try {
      const savedVault = JSON.parse(localStorage.getItem(STORAGE_VAULT_KEY) || '[]');
      if (Array.isArray(savedVault)) {
        state.vault = savedVault.filter(function (item) {
          return item && typeof item.domain === 'string' && typeof item.url === 'string';
        });
      }
    } catch (e) {}

    try {
      const savedStats = JSON.parse(localStorage.getItem(STORAGE_STATS_KEY) || 'null');
      const today = todayKey();
      if (savedStats && savedStats.date === today) {
        state.stats = {
          date: today,
          startsToday: Number(savedStats.startsToday) || 0,
          minutesToday: Number(savedStats.minutesToday) || 0
        };
      } else {
        state.stats = { date: today, startsToday: 0, minutesToday: 0 };
      }
    } catch (e) {}
    try {
      const savedHistory = JSON.parse(localStorage.getItem(STORAGE_HISTORY_KEY) || '{}');
      if (savedHistory && typeof savedHistory === 'object') {
        state.history = savedHistory;
      }
    } catch (e) {}

    // Migrate today's stats into history if not yet recorded there
    const today = todayKey();
    if (!state.history[today] && (state.stats.startsToday > 0 || state.stats.minutesToday > 0)) {
      state.history[today] = {
        sessions: state.stats.startsToday,
        minutes: state.stats.minutesToday,
        sandboxUses: 0,
        tasks: []
      };
      saveHistory();
    }

    try {
      const autoPref = localStorage.getItem(STORAGE_WEEKLY_AUTO_KEY);
      state.weeklyAutoEnabled = autoPref === null ? true : autoPref !== 'false';
    } catch (e) {}
  }

  function saveVault() {
    try {
      localStorage.setItem(STORAGE_VAULT_KEY, JSON.stringify(state.vault));
    } catch (e) {}
  }

  function saveStats() {
    try {
      localStorage.setItem(STORAGE_STATS_KEY, JSON.stringify(state.stats));
    } catch (e) {}
  }

  function saveHistory() {
    try {
      // Keep the most recent 60 days of history so storage stays tiny
      const keys = Object.keys(state.history).sort();
      if (keys.length > 60) {
        keys.slice(0, keys.length - 60).forEach(function (k) {
          delete state.history[k];
        });
      }
      localStorage.setItem(STORAGE_HISTORY_KEY, JSON.stringify(state.history));
    } catch (e) {}
  }

  function recordDayActivity(delta) {
    const key = todayKey();
    if (!state.history[key]) {
      state.history[key] = { sessions: 0, minutes: 0, sandboxUses: 0, tasks: [] };
    }
    const entry = state.history[key];
    if (delta.sessions) entry.sessions = (Number(entry.sessions) || 0) + delta.sessions;
    if (delta.minutes) entry.minutes = (Number(entry.minutes) || 0) + delta.minutes;
    if (delta.sandboxUses) entry.sandboxUses = (Number(entry.sandboxUses) || 0) + delta.sandboxUses;
    if (delta.task) {
      const clean = String(delta.task).trim();
      if (clean) {
        if (!Array.isArray(entry.tasks)) entry.tasks = [];
        if (entry.tasks.indexOf(clean) === -1) {
          entry.tasks.push(clean);
        }
      }
    }
    saveHistory();
  }

  /* ========================================================================
     STAGE NAVIGATION
     ======================================================================== */

  function setStage(nextStage) {
    // Cleanup outgoing stage
    if (state.stage === 'sandbox' && nextStage !== 'sandbox') {
      stopSandbox();
    }
    if (state.stage === 'timer' && nextStage !== 'timer') {
      stopTimerLoop();
      audio.stopFocusNoise();
      updateNoiseButtonUI(false);
    }

    state.stage = nextStage;
    document.body.setAttribute('data-stage', nextStage);

    Object.keys(views).forEach(function (key) {
      if (views[key]) {
        views[key].hidden = key !== nextStage;
      }
    });

    if (nextStage !== 'timer') {
      document.title = 'Stillwater — Taper Out of Procrastination';
    }
  }

  /* ========================================================================
     VIEW 1: INTAKE / VAULT RENDERING & EVENTS
     ======================================================================== */

  function renderStatsPill() {
    const n = state.stats.startsToday;
    const mins = state.stats.minutesToday;
    let label = n === 1 ? '1 start today' : n + ' starts today';
    if (mins > 0) label += ' · ' + mins + 'm focused';
    $('stats-pill-text').textContent = label;
  }

  function renderQuickSites() {
    const container = $('quick-sites');
    container.innerHTML = '';
    const parkedSet = new Set(state.vault.map(function (s) { return s.domain; }));

    QUICK_SITES.forEach(function (domain) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const added = parkedSet.has(domain);
      btn.className = 'quick-chip' + (added ? ' is-added' : '');
      btn.textContent = (added ? '✓ ' : '+ ') + domain;
      btn.addEventListener('click', function () {
        if (added) {
          removeSiteFromVault(domain);
        } else {
          addSitesToVault(domain);
        }
      });
      container.appendChild(btn);
    });
  }

  function renderTaskSuggestions() {
    const container = $('task-suggestions');
    container.innerHTML = '';
    TASK_IDEAS.forEach(function (idea) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'quick-chip';
      btn.textContent = idea;
      btn.addEventListener('click', function () {
        $('task-input').value = idea;
        state.taskText = idea;
      });
      container.appendChild(btn);
    });
  }

  function renderVaultList() {
    const list = $('vault-list');
    const badge = $('vault-count-badge');
    const hint = $('vault-click-hint');
    const count = state.vault.length;

    badge.textContent = count === 1 ? '1 added' : count + ' added';
    badge.classList.toggle('has-sites', count > 0);
    hint.hidden = count === 0;

    list.innerHTML = '';
    if (count === 0) {
      const p = document.createElement('p');
      p.className = 'vault-empty';
      p.textContent = 'Add distracting websites above to dissolve them in the sandbox or export a redirect setup.';
      list.appendChild(p);
    } else {
      state.vault.forEach(function (item) {
        const chip = document.createElement('span');
        chip.className = 'vault-chip';

        const text = document.createElement('span');
        text.className = 'vault-chip__trigger';
        text.style.cursor = 'default';
        text.textContent = item.domain;

        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'vault-chip__remove';
        rm.setAttribute('aria-label', 'Remove ' + item.domain);
        rm.textContent = '×';
        rm.addEventListener('click', function (e) {
          e.stopPropagation();
          removeSiteFromVault(item.domain);
        });

        chip.appendChild(text);
        chip.appendChild(rm);
        list.appendChild(chip);
      });
    }

    const btnLabel = $('launch-btn-label');
    btnLabel.textContent = 'Open Fluid Sandbox';

    renderQuickSites();
  }

  function addSitesToVault(rawInput) {
    const parsed = parseDistractionInput(rawInput);
    if (parsed.length === 0) return 0;
    const existing = new Set(state.vault.map(function (s) { return s.domain; }));
    let addedCount = 0;

    parsed.forEach(function (entry) {
      if (!existing.has(entry.domain)) {
        state.vault.push(entry);
        existing.add(entry.domain);
        addedCount++;
      }
    });

    if (addedCount > 0) {
      saveVault();
      renderVaultList();
      hideIntakeError();
    }
    return addedCount;
  }

  function removeSiteFromVault(domain) {
    state.vault = state.vault.filter(function (s) { return s.domain !== domain; });
    saveVault();
    renderVaultList();
  }

  function showIntakeError(msg) {
    const el = $('intake-error');
    el.textContent = msg;
    el.hidden = false;
  }

  function hideIntakeError() {
    $('intake-error').hidden = true;
  }

  function bindIntakeEvents() {
    $('site-form').addEventListener('submit', function (e) {
      e.preventDefault();
      const input = $('site-input');
      const val = input.value.trim();
      if (!val) return;
      const added = addSitesToVault(val);
      if (added > 0) {
        input.value = '';
      } else {
        // Check if already parked vs invalid
        const parsed = parseDistractionInput(val);
        if (parsed.length > 0) {
          input.value = '';
          showIntakeError('Already parked in your distraction vault.');
        } else {
          showIntakeError('Please enter a valid website domain or URL (e.g. youtube.com).');
        }
      }
    });

    $('task-input').addEventListener('input', function (e) {
      state.taskText = e.target.value.trim();
    });

    // Taper duration segmented buttons
    const durBtns = document.querySelectorAll('.segmented__btn[data-duration]');
    durBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        const secs = Number(btn.getAttribute('data-duration')) || 120;
        state.taperDuration = secs;
        durBtns.forEach(function (b) {
          const active = b === btn;
          b.classList.toggle('segmented__btn--active', active);
          b.setAttribute('aria-checked', String(active));
        });
      });
    });

    // Direct sandbox launch (normal visit primary button)
    $('btn-launch-sandbox').addEventListener('click', function () {
      const pending = $('site-input').value.trim();
      if (pending) {
        addSitesToVault(pending);
        $('site-input').value = '';
      }
      state.taskText = $('task-input').value.trim();
      hideIntakeError();
      audio.ensureContext();
      launchSandbox();
    });

    // Direct 5-minute timer launch right from the home page
    $('btn-intake-start-timer').addEventListener('click', function () {
      const pending = $('site-input').value.trim();
      if (pending) {
        addSitesToVault(pending);
        $('site-input').value = '';
      }
      state.taskText = $('task-input').value.trim();
      state.sessionMinutesTotal = 0;
      state.isExtensionSprint = false;
      hideIntakeError();
      startFocusSprint(5);
    });

    // Optional setup-drawer preview button (lets you test how redirected visitors see the pop-up)
    $('btn-preview-popup').addEventListener('click', function () {
      const sampleSite = state.vault.length > 0
        ? state.vault[0]
        : { domain: 'youtube.com', url: 'https://www.youtube.com' };
      openOfferPopup(sampleSite, false);
    });

    // Redirect URL helper for LeechBlock NG & Userscript
    const urlInput = $('userscript-url-input');
    const redirectUrlInput = $('redirect-url-input');
    const currentHref = (global.location && global.location.href) || '';
    const baseAppUrl = /^https?:\/\//i.test(currentHref)
      ? currentHref.split('?')[0].split('#')[0]
      : 'http://localhost:8000/';

    if (urlInput) {
      urlInput.value = baseAppUrl;
    }
    if (redirectUrlInput) {
      redirectUrlInput.value = baseAppUrl + '?redirect=1&from=$U';
    }

    $('btn-copy-redirect-url').addEventListener('click', function () {
      const feedback = $('blocker-feedback');
      const text = redirectUrlInput ? redirectUrlInput.value : baseAppUrl + '?redirect=1&from=$U';
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () {
          feedback.textContent = 'Copied LeechBlock NG redirect URL!';
        }).catch(function () {
          feedback.textContent = 'Select and copy the URL box above.';
        });
      } else {
        feedback.textContent = 'Select and copy the URL box above.';
      }
    });

    function getTargetUserscriptUrl() {
      const custom = urlInput ? urlInput.value.trim() : '';
      if (/^https?:\/\//i.test(custom)) return custom;
      return baseAppUrl;
    }

    $('btn-copy-userscript').addEventListener('click', function () {
      const feedback = $('blocker-feedback');
      if (state.vault.length === 0) {
        feedback.textContent = 'Add at least one site first.';
        return;
      }
      const targetUrl = getTargetUserscriptUrl();
      const scriptText = buildUserscript(state.vault, targetUrl);
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(scriptText).then(function () {
          feedback.textContent = 'Copied pop-up script (points to ' + targetUrl + ').';
        }).catch(function () {
          feedback.textContent = 'Clipboard blocked—use Download .user.js instead.';
        });
      } else {
        feedback.textContent = 'Clipboard unavailable—use Download .user.js instead.';
      }
    });

    $('btn-download-userscript').addEventListener('click', function () {
      const feedback = $('blocker-feedback');
      if (state.vault.length === 0) {
        feedback.textContent = 'Add at least one site first.';
        return;
      }
      const targetUrl = getTargetUserscriptUrl();
      const content = buildUserscript(state.vault, targetUrl);
      const blob = new Blob([content], { type: 'text/javascript;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'stillwater-optional-popup.user.js';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      feedback.textContent = 'Downloaded stillwater-optional-popup.user.js (points to ' + targetUrl + ').';
    });

    // Optional Stress-Relief Pop-Up Modal events (redirect-only)
    $('btn-offer-close').addEventListener('click', closeOfferPopup);
    $('btn-offer-dismiss').addEventListener('click', closeOfferPopup);
    $('offer-backdrop').addEventListener('click', closeOfferPopup);
    $('btn-offer-continue').addEventListener('click', function (e) {
      const href = $('btn-offer-continue').getAttribute('href');
      if (!href || href === '#') {
        e.preventDefault();
        closeOfferPopup();
        return;
      }
      // Record that the user just chose to continue so we can detect if LeechBlock bounces them back
      try {
        localStorage.setItem(STORAGE_BOUNCE_KEY, JSON.stringify({
          domain: state.offerSite ? state.offerSite.domain : '',
          at: Date.now()
        }));
      } catch (err) {}

      if (state.offerIsRedirect) {
        // Explicitly navigate in the same tab so hiding the modal never cancels navigation
        e.preventDefault();
        global.location.assign(href);
      } else {
        // Preview mode opens in a new tab; wait briefly before hiding modal
        setTimeout(closeOfferPopup, 120);
      }
    });
    $('btn-offer-sandbox').addEventListener('click', function () {
      const chosen = state.offerSite;
      closeOfferPopup();
      state.taskText = $('task-input').value.trim();
      audio.ensureContext();
      launchSandbox(undefined, chosen);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !$('offer-popup').hidden) {
        closeOfferPopup();
      }
    });
  }

  function openOfferPopup(site, isRedirectVisit, bouncedByBlocker) {
    state.offerSite = site || null;
    state.offerIsRedirect = Boolean(isRedirectVisit);
    const titleEl = $('offer-title');
    const continueLink = $('btn-offer-continue');
    const dismissBtn = $('btn-offer-dismiss');
    const guideBox = $('offer-blocker-guide');

    if (site && site.domain) {
      titleEl.textContent = '';
      titleEl.appendChild(document.createTextNode('Heading to '));
      const domSpan = document.createElement('span');
      domSpan.id = 'offer-domain';
      domSpan.className = 'offer-domain';
      domSpan.textContent = site.domain;
      titleEl.appendChild(domSpan);
      titleEl.appendChild(document.createTextNode('?'));

      $('offer-continue-domain').textContent = site.domain;
      $('offer-guide-domain').textContent = site.domain;
      $('offer-guide-domain-2').textContent = site.domain;

      if (bouncedByBlocker) {
        $('offer-continue-prefix').textContent = 'Open ';
        $('offer-continue-suffix').textContent = ' now →';
        guideBox.hidden = false;
      } else {
        $('offer-continue-prefix').textContent = 'No thanks, open ';
        $('offer-continue-suffix').textContent = ' anyway →';
        guideBox.hidden = true;
      }

      continueLink.href = buildAllowUrl(site.url, site.domain);
      if (state.offerIsRedirect) {
        continueLink.removeAttribute('target');
        continueLink.removeAttribute('rel');
      } else {
        continueLink.setAttribute('target', '_blank');
        continueLink.setAttribute('rel', 'noopener noreferrer');
      }
      continueLink.hidden = false;
      dismissBtn.hidden = true;
    } else {
      titleEl.textContent = 'Want to unwind in the sandbox instead?';
      guideBox.hidden = !bouncedByBlocker;
      continueLink.hidden = true;
      dismissBtn.hidden = false;
    }

    if (state.offerIsRedirect) {
      document.body.setAttribute('data-redirect-overlay', 'true');
    } else {
      document.body.removeAttribute('data-redirect-overlay');
    }

    $('offer-popup').hidden = false;
    if (bouncedByBlocker && !continueLink.hidden) {
      continueLink.focus();
    } else {
      $('btn-offer-sandbox').focus();
    }
  }

  function closeOfferPopup() {
    $('offer-popup').hidden = true;
    $('offer-blocker-guide').hidden = true;
    document.body.removeAttribute('data-redirect-overlay');
    state.offerSite = null;
    state.offerIsRedirect = false;
  }

  /* ========================================================================
     VIEW 2: TAPERING FLUID SANDBOX
     ======================================================================== */

  function initFluidEngine() {
    if (fluid) return;
    fluid = new global.StillwaterFluid($('fluid-canvas'), $('fx-canvas'), {
      onInteract: function (intensity, normX) {
        audio.playFluidPluck(intensity, normX);
      }
    });
  }

  function resetSandboxControlsUI() {
    state.activePalette = 'prism';
    state.activeFlow = 'free';
    state.glowEnabled = true;
    state.fastPreview = false;
    state.boredOverlayShown = false;
    state.boredOverlayDismissed = false;
    state.lastWhisperIndex = -1;

    $('btn-speed-toggle').classList.remove('is-fast');
    $('btn-speed-toggle').setAttribute('aria-pressed', 'false');
    $('speed-label').textContent = '1×';

    $('bored-overlay').hidden = true;
    $('vault-nudge-toast').hidden = true;
    $('btn-open-timer-sandbox').hidden = false;
    $('btn-skip-to-work').hidden = true;
    $('btn-skip-to-work').classList.remove('is-ready-pulse');
    $('sandbox-controls').classList.remove('is-collapsed');
    $('dock-empty-msg').hidden = true;

    // Reset all 6 control wrappers
    ['wrap-burst', 'wrap-palette', 'wrap-glow', 'wrap-flow', 'wrap-curl', 'wrap-brush'].forEach(function (id) {
      const el = $(id);
      el.classList.remove('is-dimming', 'is-locked');
    });

    $('ctrl-burst').disabled = false;
    $('state-burst').textContent = 'Active';

    $('state-palette').textContent = 'Prism';
    document.querySelectorAll('#ctrl-palette .swatch').forEach(function (sw) {
      sw.disabled = false;
      sw.classList.toggle('swatch--active', sw.getAttribute('data-palette') === 'prism');
    });

    $('ctrl-glow').disabled = false;
    $('ctrl-glow').classList.add('is-on');
    $('ctrl-glow').setAttribute('aria-pressed', 'true');
    $('ctrl-glow').textContent = 'Glow: On';
    $('state-glow').textContent = 'On';

    $('state-flow').textContent = 'Free';
    document.querySelectorAll('#ctrl-flow .mini-seg__btn').forEach(function (b) {
      b.disabled = false;
      b.classList.toggle('is-active', b.getAttribute('data-flow') === 'free');
    });

    $('ctrl-curl').disabled = false;
    $('ctrl-curl').value = '85';
    $('state-curl').textContent = '85%';

    $('ctrl-brush').disabled = false;
    $('ctrl-brush').value = '80';
    $('state-brush').textContent = '80%';

    ['tag-color', 'tag-swirl', 'tag-glow', 'tag-controls'].forEach(function (id) {
      $(id).classList.remove('is-faded');
    });

    if (fluid) {
      fluid.setUserControls({
        palette: 'prism',
        flowMode: 'free',
        curl: 0.85,
        brush: 0.80,
        glow: true
      });
      fluid.setTaperProgress(0);
    }
  }

  function updateHudVaultSummary() {
    const n = state.vault.length;
    let label = 'Sites: ';
    if (n === 0) {
      label += 'none';
    } else if (n <= 2) {
      label += state.vault.map(function (s) { return s.domain; }).join(', ');
    } else {
      label += state.vault[0].domain + ', ' + state.vault[1].domain + ' +' + (n - 2);
    }
    $('hud-vault-text').textContent = label;

    // Populate voluntary direct links inside the HUD popover (never locked out!)
    const linksBox = $('hud-open-links');
    linksBox.innerHTML = '';
    if (n === 0) {
      const span = document.createElement('span');
      span.textContent = 'No sites added yet.';
      linksBox.appendChild(span);
    } else {
      state.vault.forEach(function (item) {
        try {
          const u = new URL(item.url);
          if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
          const a = document.createElement('a');
          a.className = 'hud-open-link';
          a.href = buildAllowUrl(u.href, item.domain);
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.textContent = item.domain + ' ↗';
          linksBox.appendChild(a);
        } catch (e) {}
      });
    }
  }

  /**
   * Visually dissolve the distracting site badge(s) into vibrant fluid splashes!
   */
  function playUrlDissolveRitual(prioritySite) {
    const layer = $('dissolve-layer');
    layer.innerHTML = '';
    const sample = prioritySite ? [prioritySite] : state.vault.slice(0, 6);

    sample.forEach(function (item, idx) {
      const pill = document.createElement('div');
      pill.className = 'dissolve-pill';
      pill.textContent = item.domain;

      // Distribute gently across the central canvas region
      const angle = (idx / Math.max(1, sample.length)) * Math.PI * 2 - Math.PI / 2;
      const spreadX = sample.length === 1 ? 0 : Math.cos(angle) * 0.18;
      const spreadY = sample.length === 1 ? 0 : Math.sin(angle) * 0.14;
      const nx = 0.5 + spreadX;
      const ny = 0.46 + spreadY;

      pill.style.left = (nx * 100) + '%';
      pill.style.top = (ny * 100) + '%';
      layer.appendChild(pill);

      const delay = 220 + idx * 170;
      setTimeout(function () {
        if (state.stage !== 'sandbox') return;
        pill.classList.add('is-melting');
        if (fluid) {
          fluid.burst(nx, ny, 10);
        }
        if (idx === 0) {
          audio.playBurstChord();
        }
      }, delay);

      setTimeout(function () {
        if (pill.parentNode) pill.parentNode.removeChild(pill);
      }, delay + 1000);
    });
  }

  function launchSandbox(overrideDuration, prioritySite) {
    state.activeTaperDuration = typeof overrideDuration === 'number'
      ? overrideDuration
      : state.taperDuration;

    setStage('sandbox');
    recordDayActivity({ sandboxUses: 1 });
    initFluidEngine();
    resetSandboxControlsUI();
    updateHudVaultSummary();

    audio.setBoredom(0);
    fluid.start();

    // Opening burst + dissolve distracting site badge(s) into colorful liquid
    setTimeout(function () {
      if (state.stage !== 'sandbox') return;
      if (prioritySite || state.vault.length > 0) {
        playUrlDissolveRitual(prioritySite);
      } else {
        fluid.burst(0.5, 0.48, 12);
      }
    }, 120);

    state.sandboxElapsed = 0;
    state.postFadeElapsed = 0;
    state.sandboxLastFrame = performance.now();
    applyTaperFrame(0);

    function tickTaper(now) {
      if (state.stage !== 'sandbox') return;
      const dt = Math.min(0.1, Math.max(0, (now - state.sandboxLastFrame) / 1000));
      state.sandboxLastFrame = now;

      const mult = state.fastPreview ? 3.5 : 1.0;
      state.sandboxElapsed += dt * mult;
      const progress = clamp(state.sandboxElapsed / state.activeTaperDuration, 0, 1);

      if (progress >= 1.0) {
        state.postFadeElapsed += dt * mult;
      }

      applyTaperFrame(progress);
      state.sandboxRaf = global.requestAnimationFrame(tickTaper);
    }

    state.sandboxRaf = global.requestAnimationFrame(tickTaper);
  }

  function stopSandbox() {
    if (state.sandboxRaf) {
      global.cancelAnimationFrame(state.sandboxRaf);
      state.sandboxRaf = null;
    }
    if (fluid) {
      fluid.stop();
    }
    $('dissolve-layer').innerHTML = '';
  }

  function setWhisperText(newText) {
    const el = $('taper-whisper');
    if (el.textContent === newText) return;
    el.classList.add('is-swapping');
    setTimeout(function () {
      el.textContent = newText;
      el.classList.remove('is-swapping');
    }, 260);
  }

  function applyTaperFrame(progress) {
    const ts = computeTaperState(progress);

    // 1. Update fluid physics & audio filter
    if (fluid) fluid.setTaperProgress(ts.boredom);
    audio.setBoredom(ts.boredom);

    // 2. Drive live CSS variables so HUD + control dock desaturate with the fluid
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty('--stim', ts.stimulation.toFixed(3));
    rootStyle.setProperty('--bored', ts.boredom.toFixed(3));
    rootStyle.setProperty('--ui-sat', Math.round(ts.saturation * 100) + '%');

    // 3. HUD stimulation readout
    $('phase-label').textContent = ts.phase;
    $('stim-percent').textContent = ts.stimPercent + '%';
    $('stim-bar').style.width = ts.stimPercent + '%';

    $('tag-glow').classList.toggle('is-faded', ts.controls.glow.locked);
    $('tag-swirl').classList.toggle('is-faded', ts.controls.curl.locked);
    $('tag-color').classList.toggle('is-faded', ts.saturation <= 0.08);
    $('tag-controls').classList.toggle('is-faded', ts.controls.dockCollapsed);

    // 4. Progressively dim, creep down, lock, and collapse sandbox controls
    const c = ts.controls;

    // 4a. Burst
    const wrapBurst = $('wrap-burst');
    wrapBurst.classList.toggle('is-dimming', c.burst.dimming);
    wrapBurst.classList.toggle('is-locked', c.burst.locked);
    if (c.burst.locked && !$('ctrl-burst').disabled) {
      $('ctrl-burst').disabled = true;
      $('state-burst').textContent = 'Drained';
    }

    // 4b. Palette
    const wrapPalette = $('wrap-palette');
    wrapPalette.classList.toggle('is-dimming', c.palette.dimming);
    wrapPalette.classList.toggle('is-locked', c.palette.locked);
    if (c.palette.locked) {
      $('state-palette').textContent = 'Faded';
      document.querySelectorAll('#ctrl-palette .swatch').forEach(function (sw) {
        sw.disabled = true;
      });
    }

    // 4c. Glow
    const wrapGlow = $('wrap-glow');
    wrapGlow.classList.toggle('is-dimming', c.glow.dimming);
    wrapGlow.classList.toggle('is-locked', c.glow.locked);
    if (c.glow.locked && !$('ctrl-glow').disabled) {
      state.glowEnabled = false;
      $('ctrl-glow').disabled = true;
      $('ctrl-glow').classList.remove('is-on');
      $('ctrl-glow').setAttribute('aria-pressed', 'false');
      $('ctrl-glow').textContent = 'Glow: Off';
      $('state-glow').textContent = 'Dimmed';
      if (fluid) fluid.setUserControls({ glow: false });
    }

    // 4d. Flow Mode
    const wrapFlow = $('wrap-flow');
    wrapFlow.classList.toggle('is-dimming', c.flow.dimming);
    wrapFlow.classList.toggle('is-locked', c.flow.locked);
    if (c.flow.locked && state.activeFlow !== 'still') {
      state.activeFlow = 'still';
      $('state-flow').textContent = 'Still';
      document.querySelectorAll('#ctrl-flow .mini-seg__btn').forEach(function (b) {
        b.disabled = true;
        b.classList.remove('is-active');
      });
      if (fluid) fluid.setUserControls({ flowMode: 'still' });
    }

    // 4e. Curl Slider (visibly creeps downward toward 0!)
    const wrapCurl = $('wrap-curl');
    const curlSlider = $('ctrl-curl');
    wrapCurl.classList.toggle('is-dimming', c.curl.dimming);
    wrapCurl.classList.toggle('is-locked', c.curl.locked);
    if (Number(curlSlider.value) > c.curl.cap) {
      curlSlider.value = String(c.curl.cap);
      if (fluid) fluid.setUserControls({ curl: c.curl.cap / 100 });
    }
    if (c.curl.locked) {
      curlSlider.disabled = true;
      curlSlider.value = '0';
      $('state-curl').textContent = 'Flat';
    } else {
      $('state-curl').textContent = curlSlider.value + '%';
    }

    // 4f. Brush Slider (visibly shrinks downward!)
    const wrapBrush = $('wrap-brush');
    const brushSlider = $('ctrl-brush');
    wrapBrush.classList.toggle('is-dimming', c.brush.dimming);
    wrapBrush.classList.toggle('is-locked', c.brush.locked);
    if (Number(brushSlider.value) > c.brush.cap) {
      brushSlider.value = String(c.brush.cap);
      if (fluid) fluid.setUserControls({ brush: c.brush.cap / 100 });
    }
    if (c.brush.locked) {
      brushSlider.disabled = true;
      brushSlider.value = '12';
      $('state-brush').textContent = 'Sluggish';
    } else {
      $('state-brush').textContent = brushSlider.value + '%';
    }

    // 4g. Collapse entire dock once everything has drained
    const dock = $('sandbox-controls');
    if (c.dockCollapsed && !dock.classList.contains('is-collapsed')) {
      dock.classList.add('is-collapsed');
      $('dock-empty-msg').hidden = false;
    }

    // 5. Ambient whispers
    let whisperIdx = 0;
    for (let i = TAPER_WHISPERS.length - 1; i >= 0; i--) {
      if (ts.boredom >= TAPER_WHISPERS[i].at) {
        whisperIdx = i;
        break;
      }
    }
    if (whisperIdx !== state.lastWhisperIndex) {
      state.lastWhisperIndex = whisperIdx;
      setWhisperText(TAPER_WHISPERS[whisperIdx].text);
    }

    // 6. ONLY show the work pop-up AFTER everything has completely faded & settled in flat grey
    const readyToAskWork = ts.boredom >= 1.0 && state.postFadeElapsed >= POST_FADE_SETTLE_SEC;
    $('btn-open-timer-sandbox').hidden = readyToAskWork;
    $('btn-skip-to-work').hidden = !readyToAskWork;
    $('btn-skip-to-work').classList.toggle('is-ready-pulse', readyToAskWork);
    if (readyToAskWork && !state.boredOverlayShown && !state.boredOverlayDismissed) {
      state.boredOverlayShown = true;
      $('bored-overlay').hidden = false;
    }
  }

  function bindSandboxEvents() {
    // Voluntary sites popover (shows clickable links so user is never locked out)
    $('hud-vault-pill').addEventListener('click', function () {
      const toast = $('vault-nudge-toast');
      toast.hidden = !toast.hidden;
    });

    // Audio mute toggle
    $('btn-sandbox-audio').addEventListener('click', function () {
      const btn = $('btn-sandbox-audio');
      const currentlyOn = btn.getAttribute('aria-pressed') === 'true';
      const nextOn = !currentlyOn;
      btn.setAttribute('aria-pressed', String(nextOn));
      $('audio-icon').textContent = nextOn ? '🔊' : '🔇';
      audio.setSandboxMuted(!nextOn);
    });

    // Fast-forward taper toggle (great for previewing or faster wind-down)
    $('btn-speed-toggle').addEventListener('click', function () {
      state.fastPreview = !state.fastPreview;
      const btn = $('btn-speed-toggle');
      btn.classList.toggle('is-fast', state.fastPreview);
      btn.setAttribute('aria-pressed', String(state.fastPreview));
      $('speed-label').textContent = state.fastPreview ? '3.5×' : '1×';
    });

    // Open 5-minute timer anytime from the sandbox HUD
    $('btn-open-timer-sandbox').addEventListener('click', function () {
      openBridgeView();
    });

    // Post-fade CTA to 5-minute timer
    $('btn-skip-to-work').addEventListener('click', function () {
      openBridgeView();
    });

    // Control 1: Random multi-color splashes
    $('ctrl-burst').addEventListener('click', function () {
      if ($('ctrl-burst').disabled || !fluid) return;
      fluid.randomSplashes();
      audio.playBurstChord();
    });

    // Control 2: Palette
    document.querySelectorAll('#ctrl-palette .swatch').forEach(function (sw) {
      sw.addEventListener('click', function () {
        if (sw.disabled || !fluid) return;
        const pal = sw.getAttribute('data-palette');
        state.activePalette = pal;
        $('state-palette').textContent = pal.charAt(0).toUpperCase() + pal.slice(1);
        document.querySelectorAll('#ctrl-palette .swatch').forEach(function (o) {
          o.classList.toggle('swatch--active', o === sw);
        });
        fluid.setUserControls({ palette: pal });
        fluid.burst(0.5, 0.48, 7);
      });
    });

    // Control 3: Glow toggle
    $('ctrl-glow').addEventListener('click', function () {
      if ($('ctrl-glow').disabled || !fluid) return;
      state.glowEnabled = !state.glowEnabled;
      const btn = $('ctrl-glow');
      btn.classList.toggle('is-on', state.glowEnabled);
      btn.setAttribute('aria-pressed', String(state.glowEnabled));
      btn.textContent = state.glowEnabled ? 'Glow: On' : 'Glow: Off';
      $('state-glow').textContent = state.glowEnabled ? 'On' : 'Off';
      fluid.setUserControls({ glow: state.glowEnabled });
    });

    // Control 4: Flow mode
    document.querySelectorAll('#ctrl-flow .mini-seg__btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (btn.disabled || !fluid) return;
        const mode = btn.getAttribute('data-flow');
        state.activeFlow = mode;
        $('state-flow').textContent = btn.textContent;
        document.querySelectorAll('#ctrl-flow .mini-seg__btn').forEach(function (o) {
          o.classList.toggle('is-active', o === btn);
        });
        fluid.setUserControls({ flowMode: mode });
      });
    });

    // Control 5: Curl slider (clamped by live taper cap!)
    $('ctrl-curl').addEventListener('input', function (e) {
      if (!fluid) return;
      const progress = clamp(state.sandboxElapsed / state.activeTaperDuration, 0, 1);
      const cap = computeTaperState(progress).controls.curl.cap;
      const clamped = Math.min(Number(e.target.value), cap);
      e.target.value = String(clamped);
      $('state-curl').textContent = clamped + '%';
      fluid.setUserControls({ curl: clamped / 100 });
    });

    // Control 6: Brush slider (clamped by live taper cap!)
    $('ctrl-brush').addEventListener('input', function (e) {
      if (!fluid) return;
      const progress = clamp(state.sandboxElapsed / state.activeTaperDuration, 0, 1);
      const cap = computeTaperState(progress).controls.brush.cap;
      const clamped = Math.min(Number(e.target.value), cap);
      e.target.value = String(clamped);
      $('state-brush').textContent = clamped + '%';
      fluid.setUserControls({ brush: clamped / 100 });
    });

    // Boredom overlay actions
    $('btn-enter-bridge').addEventListener('click', function () {
      openBridgeView();
    });

    $('btn-linger-grey').addEventListener('click', function () {
      state.boredOverlayDismissed = true;
      $('bored-overlay').hidden = true;
    });
  }

  /* ========================================================================
     VIEW 3: 5-MINUTE WORK LAUNCHPAD
     ======================================================================== */

  function openBridgeView() {
    setStage('bridge');
    const taskInput = $('bridge-task-input');
    taskInput.value = state.taskText || '';

    // Highlight matching suggestion if any
    document.querySelectorAll('#five-min-suggestions .suggestion-item').forEach(function (btn) {
      const text = btn.getAttribute('data-suggestion') || '';
      btn.classList.toggle('is-selected', Boolean(state.taskText) && text === state.taskText);
    });
  }

  function bindBridgeEvents() {
    $('btn-back-intake').addEventListener('click', function () {
      setStage('intake');
      renderStatsPill();
    });

    document.querySelectorAll('#five-min-suggestions .suggestion-item').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const text = btn.getAttribute('data-suggestion') || btn.textContent.trim();
        $('bridge-task-input').value = text;
        state.taskText = text;
        document.querySelectorAll('#five-min-suggestions .suggestion-item').forEach(function (other) {
          other.classList.toggle('is-selected', other === btn);
        });
      });
    });

    $('bridge-task-input').addEventListener('input', function (e) {
      state.taskText = e.target.value.trim();
      document.querySelectorAll('#five-min-suggestions .suggestion-item').forEach(function (btn) {
        btn.classList.toggle('is-selected', (btn.getAttribute('data-suggestion') || '') === state.taskText);
      });
    });

    $('bridge-task-input').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        $('btn-start-five').click();
      }
    });

    $('btn-start-five').addEventListener('click', function () {
      state.taskText = $('bridge-task-input').value.trim();
      state.sessionMinutesTotal = 0;
      state.isExtensionSprint = false;
      startFocusSprint(5);
    });
  }

  /* ========================================================================
     VIEW 4: ACTIVE 5-MINUTE FOCUS TIMER
     ======================================================================== */

  function updateNoiseButtonUI(isOn) {
    const btn = $('btn-focus-noise');
    btn.classList.toggle('is-active', isOn);
    btn.setAttribute('aria-pressed', String(isOn));
    btn.textContent = isOn ? 'Brown Noise: On' : 'Brown Noise: Off';
  }

  function coachMessageFor(remainingSec, totalSec, isExtension) {
    const ratio = remainingSec / Math.max(1, totalSec);
    if (isExtension) {
      if (ratio > 0.7) return 'Take it one step at a time.';
      if (ratio > 0.3) return 'Doing well. Stay with it.';
      return 'Wrapping up soon.';
    }
    if (remainingSec > 240) {
      return 'Just get started. It doesn\'t need to be good.';
    }
    if (remainingSec > 150) {
      return 'First minute done. Keep going at your own pace.';
    }
    if (remainingSec > 60) {
      return 'About halfway there.';
    }
    if (remainingSec > 20) {
      return 'Less than a minute left.';
    }
    return 'Almost done.';
  }

  function startFocusSprint(minutes) {
    setStage('timer');
    audio.ensureContext();

    state.timerTotalSec = minutes * 60;
    state.timerRemainingMs = state.timerTotalSec * 1000;
    state.timerEndAt = Date.now() + state.timerRemainingMs;
    state.timerPaused = false;

    $('timer-sprint-label').textContent = state.isExtensionSprint
      ? minutes + '-Minute Timer'
      : '5-Minute Timer';

    $('timer-task-text').textContent = state.taskText || '5 minutes of work';

    const vCount = state.vault.length;
    $('timer-vault-chip').textContent = vCount > 0
      ? vCount + (vCount === 1 ? ' site set aside' : ' sites set aside')
      : '5-minute timer';

    $('btn-timer-pause').textContent = 'Pause';
    $('timer-substatus').textContent = 'Focusing';

    renderTimerDisplay();
    stopTimerLoop();
    state.timerInterval = setInterval(tickFocusTimer, 250);
  }

  function stopTimerLoop() {
    if (state.timerInterval) {
      clearInterval(state.timerInterval);
      state.timerInterval = null;
    }
  }

  function renderTimerDisplay() {
    const remSec = Math.max(0, state.timerRemainingMs / 1000);
    const formatted = formatMMSS(remSec);
    $('timer-display').textContent = formatted;
    document.title = formatted + ' · Focus — Stillwater';

    const progress = clamp(1 - remSec / Math.max(1, state.timerTotalSec), 0, 1);
    const offset = RING_CIRCUMFERENCE * progress;
    $('progress-ring-bar').style.strokeDasharray = String(RING_CIRCUMFERENCE.toFixed(2));
    $('progress-ring-bar').style.strokeDashoffset = String(offset.toFixed(2));

    $('timer-coach').textContent = coachMessageFor(remSec, state.timerTotalSec, state.isExtensionSprint);
  }

  function tickFocusTimer() {
    if (state.timerPaused) return;
    state.timerRemainingMs = Math.max(0, state.timerEndAt - Date.now());
    renderTimerDisplay();

    if (state.timerRemainingMs <= 0) {
      finishSprint(Math.round(state.timerTotalSec / 60));
    }
  }

  function finishSprint(completedMinutes) {
    stopTimerLoop();
    audio.stopFocusNoise();
    updateNoiseButtonUI(false);
    audio.playCompletionChime();

    const mins = Math.max(1, completedMinutes);
    state.sessionMinutesTotal += mins;

    // Reset daily bucket if date rolled over
    const today = todayKey();
    if (state.stats.date !== today) {
      state.stats = { date: today, startsToday: 0, minutesToday: 0 };
    }
    if (!state.isExtensionSprint) {
      state.stats.startsToday += 1;
    }
    state.stats.minutesToday += mins;
    saveStats();
    recordDayActivity({
      sessions: state.isExtensionSprint ? 0 : 1,
      minutes: mins,
      task: state.taskText
    });

    openCompleteView();
  }

  function bindTimerEvents() {
    $('btn-timer-pause').addEventListener('click', function () {
      if (state.timerPaused) {
        state.timerPaused = false;
        state.timerEndAt = Date.now() + state.timerRemainingMs;
        $('btn-timer-pause').textContent = 'Pause';
        $('timer-substatus').textContent = 'Focusing';
      } else {
        state.timerRemainingMs = Math.max(0, state.timerEndAt - Date.now());
        state.timerPaused = true;
        $('btn-timer-pause').textContent = 'Resume';
        $('timer-substatus').textContent = 'Paused';
        document.title = 'Paused · Stillwater';
      }
    });

    $('btn-focus-noise').addEventListener('click', function () {
      const on = audio.toggleFocusNoise();
      updateNoiseButtonUI(on);
    });

    $('btn-timer-done-early').addEventListener('click', function () {
      const elapsedSec = state.timerTotalSec - state.timerRemainingMs / 1000;
      const mins = Math.max(1, Math.round(elapsedSec / 60));
      finishSprint(mins);
    });

    $('btn-relapse-taper').addEventListener('click', function () {
      // Quick 45s emergency taper if procrastination urge returns mid-sprint
      launchSandbox(45);
    });
  }

  /* ========================================================================
     VIEW 5: COMPLETION & HONEST 5-MINUTE CHECK-IN
     ======================================================================== */

  function openCompleteView() {
    setStage('complete');

    $('sum-minutes').textContent = state.sessionMinutesTotal + 'm';
    $('sum-parked').textContent = String(state.vault.length);
    $('sum-today').textContent = state.stats.minutesToday + 'm';

    const n = state.stats.startsToday;
    $('complete-streak-chip').textContent = n === 1 ? '1 session today' : n + ' sessions today';

    $('unlocked-vault-box').hidden = true;
    renderStatsPill();
  }

  function bindCompleteEvents() {
    // Keep going preset buttons (20, 30, 60 min)
    document.querySelectorAll('[data-extend]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const extraMins = Number(btn.getAttribute('data-extend')) || 20;
        state.isExtensionSprint = true;
        startFocusSprint(extraMins);
      });
    });

    // Custom timer duration after the initial 5 minutes
    $('custom-extend-form').addEventListener('submit', function (e) {
      e.preventDefault();
      const input = $('custom-extend-input');
      const mins = Math.round(Number(input.value));
      if (!Number.isFinite(mins) || mins < 1 || mins > 240) {
        input.focus();
        return;
      }
      input.value = '';
      state.isExtensionSprint = true;
      startFocusSprint(mins);
    });

    // Honor the 5-minute contract: unlock parked links guilt-free
    $('btn-unlock-vault').addEventListener('click', function () {
      const box = $('unlocked-vault-box');
      const list = $('unlocked-links');
      list.innerHTML = '';

      if (state.vault.length === 0) {
        const span = document.createElement('span');
        span.className = 'unlocked-vault__note';
        span.textContent = 'No sites saved yet. Enjoy your break.';
        list.appendChild(span);
      } else {
        state.vault.forEach(function (item) {
          // Validate safe http/https URL before creating anchor
          try {
            const u = new URL(item.url);
            if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
            const a = document.createElement('a');
            a.className = 'unlocked-link';
            a.href = buildAllowUrl(u.href, item.domain);
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            a.textContent = item.domain + ' ↗';
            list.appendChild(a);
          } catch (e) {}
        });
      }

      box.hidden = false;
    });

    $('btn-new-session').addEventListener('click', function () {
      setStage('intake');
      renderStatsPill();
    });

    $('btn-complete-weekly').addEventListener('click', function () {
      openWeeklyModal(0, false);
    });
  }

  /* ========================================================================
     WEEKLY SUMMARY MODAL (Manual + End-of-Week Auto-Open)
     ======================================================================== */

  function renderWeeklySummary(weekOffset, isAutoOpen) {
    state.weeklyViewOffset = weekOffset || 0;
    const summary = computeWeeklySummary(state.history, new Date(), state.weeklyViewOffset);

    $('weekly-range').textContent = summary.rangeLabel;
    $('weekly-auto-badge').hidden = !isAutoOpen;
    $('btn-week-current').classList.toggle('is-active', state.weeklyViewOffset === 0);
    $('btn-week-previous').classList.toggle('is-active', state.weeklyViewOffset === -1);

    $('weekly-praise-title').textContent = summary.praiseTitle;
    $('weekly-praise-body').textContent = summary.praiseBody;
    $('weekly-note').textContent = summary.note;

    $('wk-minutes').textContent = summary.totalMinutes + 'm';
    $('wk-sessions').textContent = String(summary.totalSessions);
    $('wk-days').textContent = summary.activeDays + ' / 7';
    $('wk-sandbox').textContent = String(summary.totalSandboxUses);

    // Render 7-day bar chart (Mon - Sun)
    const barsEl = $('weekly-bars');
    barsEl.innerHTML = '';
    let maxMins = 10;
    summary.days.forEach(function (d) {
      if (d.minutes > maxMins) maxMins = d.minutes;
    });

    summary.days.forEach(function (d) {
      const col = document.createElement('div');
      col.className = 'weekly-bar-col' + (d.isToday ? ' is-today' : '');

      const val = document.createElement('span');
      val.className = 'weekly-bar-val';
      if (d.minutes > 0) {
        val.textContent = d.minutes + 'm';
      } else if (d.sandboxUses > 0) {
        val.textContent = '•';
      }

      const track = document.createElement('div');
      track.className = 'weekly-bar-track';

      const fill = document.createElement('div');
      fill.className = 'weekly-bar-fill';
      if (d.minutes > 0) {
        const pct = Math.max(12, Math.round((d.minutes / maxMins) * 100));
        fill.style.height = pct + '%';
      } else if (d.sandboxUses > 0) {
        fill.classList.add('is-sandbox-only');
        fill.style.height = '14%';
      } else {
        fill.style.height = '0%';
      }

      const dayLbl = document.createElement('span');
      dayLbl.className = 'weekly-bar-day';
      dayLbl.textContent = d.label;

      track.appendChild(fill);
      col.appendChild(val);
      col.appendChild(track);
      col.appendChild(dayLbl);
      barsEl.appendChild(col);
    });

    // Render tasks worked on this week
    const tasksWrap = $('weekly-tasks-wrap');
    const tasksList = $('weekly-tasks-list');
    tasksList.innerHTML = '';
    if (summary.tasks.length > 0) {
      summary.tasks.forEach(function (t) {
        const li = document.createElement('li');
        li.textContent = t;
        tasksList.appendChild(li);
      });
      tasksWrap.hidden = false;
    } else {
      tasksWrap.hidden = true;
    }

    $('chk-weekly-auto').checked = state.weeklyAutoEnabled;
  }

  function openWeeklyModal(weekOffset, isAutoOpen) {
    renderWeeklySummary(typeof weekOffset === 'number' ? weekOffset : 0, Boolean(isAutoOpen));
    $('weekly-modal').hidden = false;
    $('btn-weekly-done').focus();
  }

  function closeWeeklyModal() {
    $('weekly-modal').hidden = true;
  }

  function bindWeeklyEvents() {
    $('btn-weekly-summary').addEventListener('click', function () {
      openWeeklyModal(0, false);
    });
    $('btn-weekly-close').addEventListener('click', closeWeeklyModal);
    $('btn-weekly-done').addEventListener('click', closeWeeklyModal);
    $('weekly-backdrop').addEventListener('click', closeWeeklyModal);

    $('btn-week-current').addEventListener('click', function () {
      renderWeeklySummary(0, false);
    });
    $('btn-week-previous').addEventListener('click', function () {
      renderWeeklySummary(-1, false);
    });

    $('chk-weekly-auto').addEventListener('change', function (e) {
      state.weeklyAutoEnabled = e.target.checked;
      try {
        localStorage.setItem(STORAGE_WEEKLY_AUTO_KEY, String(state.weeklyAutoEnabled));
      } catch (err) {}
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !$('weekly-modal').hidden) {
        closeWeeklyModal();
      }
    });
  }

  function checkAutoOpenWeeklySummary() {
    let lastSeen = '';
    try {
      lastSeen = localStorage.getItem(STORAGE_WEEKLY_SEEN_KEY) || '';
    } catch (e) {}

    const decision = shouldAutoOpenWeeklySummary(state.history, new Date(), lastSeen, state.weeklyAutoEnabled);
    if (decision.open && decision.weekId) {
      try {
        localStorage.setItem(STORAGE_WEEKLY_SEEN_KEY, decision.weekId);
      } catch (e) {}
      openWeeklyModal(decision.weekOffset, true);
    }
  }

  /* ========================================================================
     BOOTSTRAP
     ======================================================================== */

  function wasRecentlyBounced(site) {
    try {
      const raw = localStorage.getItem(STORAGE_BOUNCE_KEY);
      if (!raw) return false;
      const data = JSON.parse(raw);
      const ageMs = Date.now() - (Number(data.at) || 0);
      if (ageMs < 0 || ageMs > 12000) {
        localStorage.removeItem(STORAGE_BOUNCE_KEY);
        return false;
      }
      if (!site || !data.domain || data.domain === site.domain) {
        localStorage.removeItem(STORAGE_BOUNCE_KEY);
        return true;
      }
    } catch (e) {}
    return false;
  }

  function handleDeepLinkLaunch() {
    try {
      const redirectInfo = detectRedirect(global.location && global.location.search);
      if (!redirectInfo.isRedirect && !redirectInfo.autostart) {
        // Normal visit: keep the redirect pop-up hidden, and check end-of-week auto-summary
        closeOfferPopup();
        checkAutoOpenWeeklySummary();
        return;
      }

      if (redirectInfo.site) {
        addSitesToVault(redirectInfo.site.url);
      }

      if (redirectInfo.autostart) {
        launchSandbox(undefined, redirectInfo.site);
      } else if (redirectInfo.isRedirect) {
        const bounced = Boolean(redirectInfo.bouncedFromAllow) || wasRecentlyBounced(redirectInfo.site);
        openOfferPopup(redirectInfo.site, true, bounced);
      }
    } catch (e) {}
  }

  function init() {
    loadPersistedState();
    renderStatsPill();
    renderTaskSuggestions();
    renderVaultList();

    bindIntakeEvents();
    bindSandboxEvents();
    bindBridgeEvents();
    bindTimerEvents();
    bindCompleteEvents();
    bindWeeklyEvents();
    handleDeepLinkLaunch();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(typeof window !== 'undefined' ? window : globalThis);
