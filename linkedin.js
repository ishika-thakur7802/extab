// linkedin.js — "LinkedIn Data" view for eXtab
// Self-contained: handles its own view switching, so popup.js does not need changes.

const LINKEDIN_ORIGINS = ['https://*.linkedin.com/*'];
const PROFILE_URL_RE = /^https:\/\/([a-z0-9-]+\.)?linkedin\.com\/in\/[^/?#]+/i;

const CSV_COLUMNS = [
  ['name', 'Name'],
  ['headline', 'Headline'],
  ['location', 'Location'],
  ['currentTitle', 'Current Title'],
  ['currentCompany', 'Current Company'],
  ['experience', 'Experience'],
  ['education', 'Education'],
  ['skills', 'Skills'],
  ['about', 'About'],
  ['connections', 'Followers / Connections'],
  ['openToWork', 'Open To Work'],
  ['profileUrl', 'Profile URL'],
  ['capturedAt', 'Captured At'],
];

let rows = [];

/* ------------------------------------------------------------------ */
/* Page-context scraper                                                */
/* Runs INSIDE the LinkedIn tab via chrome.scripting.executeScript.    */
/* Must be fully self-contained (no references to outer scope).        */
/* ------------------------------------------------------------------ */
function extractProfile() {
  try {
    const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
    const txt = (el) => (el ? clean(el.innerText || el.textContent) : '');
    const unique = (arr) => [...new Set(arr)];
    const hasDate = (lines) => lines.some((l) => /\b(19|20)\d{2}\b|Present/i.test(l));

    // Find a profile card by its anchor id (experience, education, skills, about)
    const findSection = (id, headingRe) => {
      const anchor = document.getElementById(id);
      if (anchor && anchor.closest('section')) return anchor.closest('section');
      return (
        [...document.querySelectorAll('main section')].find((s) =>
          headingRe.test(txt(s.querySelector('h2')))
        ) || null
      );
    };

    // Visible text lines for one list item, excluding nested lists
    const ownLines = (li) =>
      unique(
        [...li.querySelectorAll('span[aria-hidden="true"]')]
          .filter((s) => s.closest('li') === li)
          .map(txt)
          .filter(Boolean)
      );

    const topLevelItems = (section) =>
      section
        ? [...section.querySelectorAll('li')].filter((li) => !li.parentElement.closest('li'))
        : [];

    const readItem = (li) => {
      const lines = ownLines(li);
      const subs = [...li.querySelectorAll('li')]
        .filter((n) => n.parentElement.closest('li') === li)
        .map((n) => ({ lines: ownLines(n) }))
        .filter((s) => hasDate(s.lines));
      return { lines, subs };
    };

    const formatItem = (item) => {
      if (item.subs.length) {
        const roles = item.subs
          .map((s) => s.lines.slice(0, 2).join(' '))
          .join('; ');
        return `${item.lines[0] || ''}: ${roles}`;
      }
      return item.lines.slice(0, 3).join(' | ');
    };

    // ---- Top card ----
    const main = document.querySelector('main') || document.body;
    const top = main.querySelector('section') || main;
    const h1 = main.querySelector('h1');

    let name = txt(h1);
    let headline = txt(top.querySelector('div.text-body-medium'));
    const locEl =
      top.querySelector('span.text-body-small.inline') ||
      top.querySelector('.text-body-small.t-black--light');
    const location = txt(locEl);

    // Fallback: "Name - Headline | LinkedIn" / "(3) Name | LinkedIn"
    if (!name || !headline) {
      const t = document.title.replace(/^\(\d+\)\s*/, '').replace(/\s*\|\s*LinkedIn.*$/i, '');
      const [n, ...rest] = t.split(' - ');
      if (!name) name = clean(n);
      if (!headline) headline = clean(rest.join(' - '));
    }

    const topText = txt(top);
    const connMatch = topText.match(/(\d[\d,.]*\+?[KkMm]?)\s+(followers|connections)/i);
    const connections = connMatch ? `${connMatch[1]} ${connMatch[2].toLowerCase()}` : '';
    const openToWork =
      !!document.querySelector('img[alt*="OPEN_TO_WORK" i], img[alt*="open to work" i]') ||
      /open to work/i.test(topText);

    // ---- Experience ----
    const expSection = findSection('experience', /^Experience$/i);
    const expItems = topLevelItems(expSection).map(readItem);
    let currentTitle = '';
    let currentCompany = '';
    if (expItems.length) {
      const first = expItems[0];
      if (first.subs.length) {
        currentCompany = first.lines[0] || '';
        currentTitle = first.subs[0].lines[0] || '';
      } else {
        currentTitle = first.lines[0] || '';
        currentCompany = (first.lines[1] || '').split(' · ')[0];
      }
    }
    const experience = expItems.slice(0, 6).map(formatItem).join(' || ');

    // ---- Education ----
    const eduSection = findSection('education', /^Education$/i);
    const education = topLevelItems(eduSection)
      .map(readItem)
      .slice(0, 4)
      .map((i) => i.lines.slice(0, 3).join(' | '))
      .join(' || ');

    // ---- Skills ----
    const skillSection = findSection('skills', /^Skills$/i);
    const skills = unique(
      topLevelItems(skillSection)
        .map((li) => ownLines(li)[0])
        .filter(Boolean)
    )
      .slice(0, 15)
      .join('; ');

    // ---- About ----
    const aboutSection = findSection('about', /^About$/i);
    let about = '';
    if (aboutSection) {
      const parts = unique(
        [...aboutSection.querySelectorAll('span[aria-hidden="true"]')].map(txt).filter(Boolean)
      ).filter((p) => !/^About$/i.test(p));
      about = parts.join(' ').slice(0, 1500);
    }

    return {
      ok: true,
      data: {
        name,
        headline,
        location,
        currentTitle,
        currentCompany,
        experience,
        education,
        skills,
        about,
        connections,
        openToWork: openToWork ? 'Yes' : 'No',
        profileUrl: location_href(),
        capturedAt: new Date().toISOString(),
      },
    };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }

  function location_href() {
    return window.location.href.split('?')[0].split('#')[0];
  }
}

/* ------------------------------------------------------------------ */
/* CSV                                                                 */
/* ------------------------------------------------------------------ */
function csvCell(value) {
  let s = value == null ? '' : String(value);
  // Neutralise spreadsheet formula injection (profile text is attacker-controlled)
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

function toCsv(data) {
  const header = CSV_COLUMNS.map(([, label]) => csvCell(label)).join(',');
  const lines = data.map((row) => CSV_COLUMNS.map(([key]) => csvCell(row[key])).join(','));
  return [header, ...lines].join('\r\n');
}

function downloadCsv(data) {
  // BOM so Excel reads UTF-8 (names with accents etc.) correctly
  const blob = new Blob(['\uFEFF' + toCsv(data)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const a = document.createElement('a');
  a.href = url;
  a.download = `linkedin-profiles-${stamp}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ------------------------------------------------------------------ */
/* Scan                                                                */
/* ------------------------------------------------------------------ */
async function ensurePermission() {
  if (await chrome.permissions.contains({ origins: LINKEDIN_ORIGINS })) return true;
  return chrome.permissions.request({ origins: LINKEDIN_ORIGINS });
}

async function scanLinkedInTabs(setStatus, renderList) {
  rows = [];
  renderList([]);

  const granted = await ensurePermission();
  if (!granted) {
    setStatus('LinkedIn access was not granted, so eXtab cannot read those tabs.');
    return;
  }

  const allTabs = await chrome.tabs.query({ currentWindow: true });
  const seen = new Set();
  const profileTabs = allTabs.filter((t) => {
    if (!t.url || !PROFILE_URL_RE.test(t.url)) return false;
    const key = t.url.split('?')[0].split('#')[0].replace(/\/$/, '').toLowerCase();
    if (seen.has(key)) return false; // skip duplicate tabs of the same profile
    seen.add(key);
    return true;
  });

  if (!profileTabs.length) {
    setStatus('No LinkedIn profile tabs (linkedin.com/in/...) found in this window.');
    return;
  }

  setStatus(`Reading ${profileTabs.length} profile tab(s)...`);
  const items = [];

  for (const tab of profileTabs) {
    const label = tab.title || tab.url;
    if (tab.discarded) {
      items.push({ ok: false, label, note: 'Tab is unloaded - open it once, then rescan.' });
      continue;
    }
    if (tab.status !== 'complete') {
      items.push({ ok: false, label, note: 'Still loading - rescan in a moment.' });
      continue;
    }
    try {
      const [injection] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: extractProfile,
      });
      const res = injection && injection.result;
      if (res && res.ok && res.data.name) {
        rows.push(res.data);
        items.push({
          ok: true,
          label: res.data.name,
          note: [res.data.headline, res.data.currentCompany].filter(Boolean).join(' - '),
        });
      } else {
        items.push({
          ok: false,
          label,
          note: (res && res.error) || 'Could not find profile details on this page.',
        });
      }
    } catch (err) {
      items.push({ ok: false, label, note: `Could not read tab: ${err.message}` });
    }
  }

  renderList(items);
  setStatus(`Captured ${rows.length} of ${profileTabs.length} profile(s).`);
}

/* ------------------------------------------------------------------ */
/* UI wiring                                                           */
/* ------------------------------------------------------------------ */
function init() {
  const $ = (id) => document.getElementById(id);
  const tabManagerView = $('tabManagerView');
  const linkedinView = $('linkedinView');
  const tabManagerBtn = $('viewTabManagerBtn');
  const linkedinBtn = $('viewLinkedInBtn');
  const scanBtn = $('scanLinkedInBtn');
  const downloadBtn = $('downloadLinkedInCsvBtn');
  const statusEl = $('linkedinStatus');
  const listEl = $('linkedinList');
  if (!tabManagerView || !linkedinView || !scanBtn) return;

  const showView = (which) => {
    const isLinkedIn = which === 'linkedin';
    tabManagerView.hidden = isLinkedIn;
    linkedinView.hidden = !isLinkedIn;
    tabManagerBtn.classList.toggle('active', !isLinkedIn);
    linkedinBtn.classList.toggle('active', isLinkedIn);
  };

  const setStatus = (msg) => {
    statusEl.textContent = msg;
  };

  const renderList = (items) => {
    listEl.textContent = '';
    for (const item of items) {
      const li = document.createElement('li');
      li.className = item.ok ? 'li-ok' : 'li-fail';
      const strong = document.createElement('strong');
      strong.textContent = item.label; // textContent only: scraped data is untrusted
      li.appendChild(strong);
      if (item.note) {
        const small = document.createElement('div');
        small.className = 'li-note';
        small.textContent = item.note;
        li.appendChild(small);
      }
      listEl.appendChild(li);
    }
    downloadBtn.disabled = rows.length === 0;
  };

  tabManagerBtn.addEventListener('click', () => showView('tabs'));
  linkedinBtn.addEventListener('click', () => showView('linkedin'));

  scanBtn.addEventListener('click', async () => {
    scanBtn.disabled = true;
    try {
      await scanLinkedInTabs(setStatus, renderList);
    } catch (err) {
      setStatus(`Something went wrong: ${err.message}`);
    } finally {
      scanBtn.disabled = false;
      downloadBtn.disabled = rows.length === 0;
    }
  });

  downloadBtn.addEventListener('click', () => {
    if (rows.length) downloadCsv(rows);
  });

  downloadBtn.disabled = true;
  showView('tabs');
}

init();
