/**
 * PACC Runtime Self-Healer — injected into Playwright child processes via
 *   NODE_OPTIONS=--require <path-to-this-file>
 *
 * GUARANTEES / LIMITS (read before trusting it):
 *  - Non-destructive. We wrap Locator/Page action methods; we never touch `expect`.
 *    Genuine assertion value mismatches remain hard failures, by design.
 *  - Deterministic tiers work fully offline. The LLM tier engages ONLY when both
 *    PACC_HEAL_LLM_URL and PACC_HEAL_API_KEY are set, with a 4s abort timeout.
 *  - A fingerprint baseline (from a previous successful action in any run of the same
 *    project) is required for locator healing. On a brand-new flow with no cached
 *    fingerprint there is nothing to heal from (except the LLM tier, if configured).
 *  - Healed actions are re-verified (count() === 1 && isVisible()) before execution,
 *    but a healed click can still land on the wrong element in adversarial DOMs.
 *  - Any internal failure is swallowed silently — the test run itself must never
 *    crash because of this file.
 *
 * Structured markers on stdout (single line each):
 *   @@PACC_RUNTIME_HEAL@@{json}
 * The main process strips these from the terminal stream and persists them.
 */
'use strict';

if (process.env.PACC_RUNTIME_HEALING === '1') {
  try {
    main();
  } catch {
    /* never break the user's run */
  }
}

function main() {
  var fs = require('fs');
  var path = require('path');

  var PROJECT_ROOT = process.env.PACC_PROJECT_ROOT || process.cwd();
  var EXECUTION_ID = process.env.PACC_EXECUTION_ID || '';
  var PACC_DIR = path.join(PROJECT_ROOT, '.pacc');
  var REGISTRY_PATH = path.join(PACC_DIR, 'locator-registry.json');
  var HISTORY_PATH = path.join(PACC_DIR, 'locator-history.json');
  var MARKER = '@@PACC_RUNTIME_HEAL@@';

  // ── Resolve the project's own @playwright/test (NOT this app's modules) ──────
  var pwTest;
  try {
    pwTest = require(require.resolve('@playwright/test', { paths: [PROJECT_ROOT] }));
  } catch (e1) {
    try {
      pwTest = require(require.resolve('@playwright/test', { paths: [process.cwd(), __dirname] }));
    } catch (e2) {
      return; // user project has no @playwright/test on this tree — do nothing
    }
  }

  var Page;
  try {
    Page = pwTest.Page; // usually NOT exported
  } catch (e) {
    Page = undefined;
  }
  // Playwright does not export the Page class from '@playwright/test'. Recover it by
  // patching the class behind a live instance created lazily — but we cannot create
  // a page here. Instead patch through exported constructors where available, and
  // fall back to walking a dummy object's prototype via a fresh context is impossible
  // without a browser. So: patch Locator (exported) and Page (via playwright-core path).
  var Locator;
  try {
    Locator = pwTest.Locator;
  } catch (e) {
    Locator = undefined;
  }

  // playwright-core is the implementation root; its client modules export the classes.
  function reqCore(rel) {
    return require(require.resolve(rel, { paths: [PROJECT_ROOT] }));
  }
  if (!Locator) {
    try {
      Locator = reqCore('playwright-core/lib/client/locator').Locator;
    } catch (e) {
      try {
        Locator = reqCore('playwright/lib/client/locator').Locator;
      } catch (e2) {
        /* leave undefined */
      }
    }
  }
  if (!Page) {
    try {
      Page = reqCore('playwright-core/lib/client/page').Page;
    } catch (e) {
      try {
        Page = reqCore('playwright/lib/client/page').Page;
      } catch (e2) {
        /* leave undefined */
      }
    }
  }

  // ── Small fs helpers ─────────────────────────────────────────────────────────
  function readJsonSafe(file, fallback) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf-8'));
    } catch (e) {
      return fallback;
    }
  }
  function writeJsonAtomic(file, data) {
    try {
      fs.mkdirSync(PACC_DIR, { recursive: true });
      var tmp = file + '.tmp-' + process.pid + '-' + Date.now();
      fs.writeFileSync(tmp, JSON.stringify(data));
      fs.renameSync(tmp, file);
      return true;
    } catch (e) {
      return false;
    }
  }

  // ── Fingerprint registry (cached read) ──────────────────────────────────────
  var REG_CACHE = null;
  var REG_CACHE_AT = 0;
  function readRegistry() {
    var now = Date.now();
    if (REG_CACHE && now - REG_CACHE_AT < 5000) return REG_CACHE;
    REG_CACHE = readJsonSafe(REGISTRY_PATH, {}) || {};
    REG_CACHE_AT = now;
    return REG_CACHE;
  }
  function writeRegistry(reg) {
    // Cap the registry — evict the stalest entries first.
    var keys = Object.keys(reg);
    if (keys.length > 1000) {
      keys.sort(function (a, b) {
        return (reg[a].capturedAt || 0) - (reg[b].capturedAt || 0);
      });
      for (var i = 0; i < keys.length - 1000; i++) delete reg[keys[i]];
    }
    writeJsonAtomic(REGISTRY_PATH, reg);
    REG_CACHE = reg;
    REG_CACHE_AT = Date.now();
  }

  function appendHistory(evt) {
    try {
      var list = readJsonSafe(HISTORY_PATH, []);
      if (!Array.isArray(list)) list = [];
      list.push(evt);
      if (list.length > 500) list = list.slice(list.length - 500);
      writeJsonAtomic(HISTORY_PATH, list);
    } catch (e) {
      /* history is best-effort */
    }
  }

  function emitMarker(evt) {
    try {
      process.stdout.write(MARKER + JSON.stringify(evt) + '\n');
    } catch (e) {
      /* stdout may be closed */
    }
    appendHistory(evt);
  }

  function callSite() {
    try {
      var stack = new Error().stack || '';
      var lines = stack.split('\n').slice(2);
      for (var i = 0; i < lines.length; i++) {
        var m = lines[i].match(/\(?([^()\s]+\.(?:spec|test|setup|fixtures?)\.[jt]sx?):(\d+):\d+\)?/);
        if (m) return { file: m[1], line: Number(m[2]) };
      }
      for (var j = 0; j < lines.length; j++) {
        var m2 = lines[j].match(/\(\s*([^()\s]+\.[jt]sx?):(\d+):\d+\s*\)?$/);
        if (m2 && !m2[1].includes('node_modules')) return { file: m2[1], line: Number(m2[2]) };
      }
    } catch (e) {
      /* ignore */
    }
    return null;
  }

  function timeoutMessage(err) {
    return (err && (err.message || String(err))) || '';
  }
  function isTimeoutError(err) {
    if (!err) return false;
    if (err.name === 'TimeoutError') return true;
    return /timed out|timeout(?: of [\d]+ms)? exceeded/i.test(timeoutMessage(err));
  }
  function isStrictModeViolation(err) {
    return /strict mode violation/i.test(timeoutMessage(err));
  }
  function isLocatorFailure(err) {
    return isTimeoutError(err) || isStrictModeViolation(err);
  }

  function locatorKey(locator) {
    try {
      if (locator && typeof locator._selector === 'string' && locator._selector) {
        return locator._selector.replace(/\s+/g, ' ').trim();
      }
    } catch (e) {
      /* private field unavailable */
    }
    try {
      var s = String(locator.toString());
      if (s && s !== '[object Object]') return 's:' + s;
    } catch (e) {
      /* ignore */
    }
    return null;
  }

  // ── Reconstruct the call-site (source) expression from Playwright's _selector ──
  // This is what allows "Sync to Source File" to find `page.getByRole(...)` in the
  // user's spec instead of the internal `internal:role=…` notation that never appears
  // in source code. Best-effort: returns null when any segment is unrecognised.
  function jsStringEscape(s) {
    return String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  }
  function unescapeAttr(v) {
    return String(v).replace(/\\(.)/g, '$1');
  }
  function parseQuotedText(seg) {
    // internal:text=/^"(...)"([si])$/ or internal:label=…
    var m = seg.match(/^"((?:[^"\\]|\\.)*)"([si]?)$/);
    if (!m) return null;
    try {
      return { text: JSON.parse('"' + m[1] + '"'), exact: m[2] === 's' };
    } catch (e) {
      return { text: unescapeAttr(m[1]), exact: m[2] === 's' };
    }
  }
  function segToCall(seg) {
    var m;
    if (/^xpath=/.test(seg)) return null; // too risky to round-trip
    if ((m = seg.match(/^internal:role=([A-Za-z0-9_-]+)(.*)$/))) {
      var role = m[1];
      var rest = m[2] || '';
      var opts = [];
      var re = /\[([A-Za-z-]+)=("((?:[^"\\]|\\.)*)"([si]?)|[^\]]*)\]/g;
      var mm;
      while ((mm = re.exec(rest))) {
        var key = mm[1];
        var rawQuoted = mm[3] !== undefined ? unescapeAttr(mm[3]) : null;
        var suffix = mm[4] || '';
        var rawVal = mm[2] || '';
        if (key === 'name' && rawQuoted !== null) {
          opts.push('name: \'' + jsStringEscape(rawQuoted) + '\'');
          if (suffix === 's') opts.push('exact: true');
        } else if (key === 'level') {
          opts.push('level: ' + Number(rawVal));
        } else if (key === 'include-hidden') {
          opts.push('includeHidden: ' + (rawVal === 'true'));
        } else if (['checked', 'disabled', 'selected', 'expanded', 'pressed'].indexOf(key) !== -1) {
          opts.push(key + ': ' + (rawVal === 'true'));
        }
        // unknown props are dropped silently — better a valid subset than a crash
      }
      return "getByRole('" + role + "'" + (opts.length ? ', { ' + opts.join(', ') + ' }' : '') + ')';
    }
    if ((m = seg.match(/^internal:testid=\[[A-Za-z0-9_-]+="((?:[^"\\]|\\.)*)"[si]?\]$/))) {
      return "getByTestId('" + jsStringEscape(unescapeAttr(m[1])) + "')";
    }
    if ((m = seg.match(/^internal:text=(.*)$/))) {
      var t = parseQuotedText(m[1]);
      return t ? "getByText('" + jsStringEscape(t.text) + "'" + (t.exact ? ', { exact: true }' : '') + ')' : null;
    }
    if ((m = seg.match(/^internal:label=(.*)$/))) {
      var l = parseQuotedText(m[1]);
      return l ? "getByLabel('" + jsStringEscape(l.text) + "'" + (l.exact ? ', { exact: true }' : '') + ')' : null;
    }
    if ((m = seg.match(/^internal:attr=\[([A-Za-z-]+)="((?:[^"\\]|\\.)*)"([si]?)\]$/))) {
      var attr = m[1];
      var method = attr === 'placeholder' ? 'getByPlaceholder' : attr === 'alt' ? 'getByAltText' : attr === 'title' ? 'getByTitle' : null;
      if (!method) return null;
      return method + "('" + jsStringEscape(unescapeAttr(m[2])) + "'" + (m[3] === 's' ? ', { exact: true }' : '') + ')';
    }
    if ((m = seg.match(/^nth=(-?\d+)$/))) {
      return 'nth(' + Number(m[1]) + ')';
    }
    if (seg.indexOf('internal:') === 0) return null; // unrecognised internal engine
    // Plain CSS / text engine — pass through with escaping.
    return "locator('" + jsStringEscape(seg) + "')";
  }
  function splitChain(selector) {
    return String(selector)
      .split(' >> ')
      .map(function (s) {
        return s.trim();
      })
      .filter(Boolean);
  }
  function assembleChain(calls) {
    if (!calls.length) return null;
    var expr = 'page.' + calls[0];
    for (var i = 1; i < calls.length; i++) expr += '.' + calls[i];
    return expr;
  }
  function reconstructSourceExpression(selector) {
    var parts = splitChain(selector);
    if (!parts.length) return null;
    var calls = [];
    for (var i = 0; i < parts.length; i++) {
      var c = segToCall(parts[i]);
      if (!c) return null;
      calls.push(c);
    }
    return assembleChain(calls);
  }
  function healedSourceExpression(selector, candidateCall) {
    var parts = splitChain(selector);
    if (parts.length <= 1) {
      var single = candidateCall.indexOf('page.') === 0 ? candidateCall : 'page.' + candidateCall;
      return single;
    }
    var calls = [];
    for (var i = 0; i < parts.length - 1; i++) {
      var c = segToCall(parts[i]);
      if (!c) return null;
      calls.push(c);
    }
    calls.push(candidateCall);
    return assembleChain(calls);
  }

  // ── Fingerprint capture (any open element under this locator) ───────────────
  function captureFingerprint(locator) {
    return locator
      .first()
      .evaluate(function (el) {
        function implicitRole(e) {
          var tag = (e.tagName || '').toLowerCase();
          var type = ((e.getAttribute('type') || '') + '').toLowerCase();
          if (tag === 'button') return 'button';
          if (tag === 'a') return e.hasAttribute('href') ? 'link' : null;
          if (/^h[1-6]$/.test(tag)) return 'heading';
          if (tag === 'select') return 'combobox';
          if (tag === 'textarea') return 'textbox';
          if (tag === 'nav') return 'navigation';
          if (tag === 'img') return e.getAttribute('alt') ? 'img' : null;
          if (tag === 'input') {
            if (type === 'checkbox') return 'checkbox';
            if (type === 'radio') return 'radio';
            if (type === 'search') return 'searchbox';
            if (['button', 'submit', 'reset', 'image'].indexOf(type) !== -1) return 'button';
            return 'textbox';
          }
          return null;
        }
        function accessibleName(e) {
          var aria = e.getAttribute('aria-label');
          if (aria && aria.trim()) return aria.trim().slice(0, 120);
          var by = e.getAttribute('aria-labelledby');
          if (by) {
            var t = by
              .split(/\s+/)
              .map(function (id) {
                var n = document.getElementById(id);
                return n ? (n.innerText || n.textContent || '').trim() : '';
              })
              .join(' ')
              .trim();
            if (t) return t.slice(0, 120);
          }
          if (e.id) {
            try {
              var lbl = document.querySelector('label[for="' + (window.CSS && CSS.escape ? CSS.escape(e.id) : e.id) + '"]');
              if (lbl && (lbl.innerText || lbl.textContent || '').trim()) return lbl.innerText.trim().slice(0, 120);
            } catch (err) {
              /* bad selector escaping — skip label lookup */
            }
          }
          var ph = e.getAttribute('placeholder');
          if (ph && ph.trim()) return ph.trim().slice(0, 120);
          var alt = e.getAttribute('alt');
          if (alt && alt.trim()) return alt.trim().slice(0, 120);
          var title = e.getAttribute('title');
          if (title && title.trim()) return title.trim().slice(0, 120);
          var txt = (e.innerText || e.textContent || '').replace(/\s+/g, ' ').trim();
          if (txt) return txt.slice(0, 120);
          var val = e.value;
          if (typeof val === 'string' && val.trim()) return val.trim().slice(0, 120);
          return '';
        }
        var tagName = (el.tagName || '').toLowerCase();
        var txt = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
        return {
          tagName: tagName,
          role: el.getAttribute('role') || implicitRole(el),
          accessibleName: accessibleName(el),
          dataTestId:
            el.getAttribute('data-testid') || el.getAttribute('data-test-id') || el.getAttribute('data-test') || null,
          id: el.id || null,
          placeholder: el.getAttribute('placeholder') || null,
          ariaLabel: el.getAttribute('aria-label') || null,
          innerText: txt ? txt.slice(0, 80) : '',
          href: el.getAttribute('href') || null,
          capturedAt: Date.now(),
        };
      })
      .catch(function () {
        return null;
      });
  }

  function recordFingerprint(locator) {
    var key = locatorKey(locator);
    if (!key) return Promise.resolve();
    return captureFingerprint(locator).then(function (fp) {
      if (!fp) return;
      var reg = readRegistry();
      var prev = reg[key];
      // Keep the richer capture (some fields drop out on error states) by merging.
      reg[key] = prev ? Object.assign({}, prev, fp, { hits: (prev.hits || 1) + 1 }) : fp;
      writeRegistry(reg);
    });
  }

  // ── Safe LLM-locator expression parser (NO eval) ─────────────────────────────
  function splitTopLevelArgs(s) {
    var parts = [];
    var depth = 0;
    var cur = '';
    var quote = null;
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i);
      if (quote) {
        cur += c;
        if (c === quote && s.charAt(i - 1) !== '\\') quote = null;
        continue;
      }
      if (c === "'" || c === '"' || c === '`') {
        quote = c;
        cur += c;
        continue;
      }
      if (c === '{' || c === '[' || c === '(') depth++;
      if (c === '}' || c === ']' || c === ')') depth--;
      if (c === ',' && depth === 0) {
        parts.push(cur);
        cur = '';
        continue;
      }
      cur += c;
    }
    if (cur.trim()) parts.push(cur);
    return parts.map(function (p) {
      return p.trim();
    });
  }
  function parseStringLiteral(tok) {
    var m = tok.match(/^'([^'\\]*(?:\\.[^'\\]*)*)'$|^"([^"\\]*(?:\\.[^"\\]*)*)"$|^`([^`\\$]*)`$/);
    if (!m) return null;
    var raw = m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3];
    try {
      // Unescape common sequences safely.
      return raw.replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    } catch (e) {
      return null;
    }
  }
  function parseObjectLiteral(tok, allowedKeys) {
    if (tok.charAt(0) !== '{' || tok.charAt(tok.length - 1) !== '}') return null;
    var inner = tok.slice(1, -1).trim();
    if (!inner) return {};
    var out = {};
    var entries = splitTopLevelArgs(inner);
    for (var i = 0; i < entries.length; i++) {
      var em = entries[i].match(/^([A-Za-z_][\w$-]*)\s*:\s*(.+)$/);
      if (!em) return null;
      var key = em[1];
      if (allowedKeys.indexOf(key) === -1) return null; // reject unknown keys outright
      var vraw = em[2].trim();
      if (vraw === 'true') out[key] = true;
      else if (vraw === 'false') out[key] = false;
      else if (/^-?\d+(\.\d+)?$/.test(vraw)) out[key] = Number(vraw);
      else {
        var sv = parseStringLiteral(vraw);
        if (sv === null) return null;
        out[key] = sv;
      }
    }
    return out;
  }
  function parseLocatorExpression(text) {
    if (!text) return null;
    var m = String(text).match(
      /\b(getBy(?:TestId|Role|Label|Placeholder|Text|AltText|Title)|locator)\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)/
    );
    if (!m) return null;
    var method = m[1];
    var argString = m[2];
    if (/eval|require|process\.|__proto__|constructor|=>|;|\$\{|globalThis|window\./i.test(argString + ' ' + method)) {
      return null;
    }
    var parts = splitTopLevelArgs(argString);
    if (parts.length < 1 || parts.length > 2) return null;
    var first = parseStringLiteral(parts[0]);
    if (first === null) return null;
    var options = undefined;
    if (parts.length === 2) {
      var spec = {
        getByRole: ['name', 'exact', 'checked', 'pressed', 'level', 'selected', 'expanded'],
        getByText: ['exact'],
        getByLabel: ['exact'],
        getByPlaceholder: ['exact'],
        getByAltText: ['exact'],
        getByTitle: ['exact'],
        getByTestId: [],
        locator: [],
      }[method];
      if (!spec) return null;
      options = parseObjectLiteral(parts[1], spec);
      if (options === null) return null;
    }
    return { method: method, arg: first, options: options };
  }

  // ── LLM tier (optional, env-gated, 4s abort) ─────────────────────────────────
  function queryLlmForLocator(fp, domList) {
    var url = process.env.PACC_HEAL_LLM_URL;
    var key = process.env.PACC_HEAL_API_KEY;
    if (!url || !key) return Promise.resolve(null);
    return new Promise(function (resolve) {
      var done = false;
      var finish = function (v) {
        if (!done) {
          done = true;
          resolve(v);
        }
      };
      var timer = setTimeout(function () {
        finish(null);
      }, 4000);
      try {
        var model = process.env.PACC_HEAL_MODEL || 'gemini-2.5-flash';
        var prompt =
          'A Playwright test step failed because its locator no longer matches any element.\n' +
          'Fingerprint of the intended element (captured when the test last passed):\n' +
          JSON.stringify(fp) +
          '\nVisible interactive elements currently on the page:\n' +
          JSON.stringify(domList).slice(0, 6000) +
          '\nReply with EXACTLY ONE Playwright locator expression and nothing else, e.g. page.getByRole(\'button\', { name: \'Save\', exact: true }). Prefer getByTestId > getByRole(with exact name) > getByLabel > getByPlaceholder > getByText. No prose.';
        var https = require('https');
        var http = require('http');
        var u = new URL(url);
        var payload = JSON.stringify({
          model: model,
          messages: [
            { role: 'system', content: 'You repair brittle Playwright locators. Reply with one locator expression only.' },
            { role: 'user', content: prompt },
          ],
          temperature: 0,
          max_tokens: 120,
        });
        var lib = u.protocol === 'http:' ? http : https;
        var req = lib.request(
          {
            method: 'POST',
            hostname: u.hostname,
            port: u.port || (u.protocol === 'http:' ? 80 : 443),
            path: u.pathname + u.search,
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer ' + key,
              'Content-Length': Buffer.byteLength(payload),
            },
            timeout: 4000,
          },
          function (res) {
            var chunks = [];
            res.on('data', function (c) {
              chunks.push(c);
            });
            res.on('end', function () {
              try {
                var body = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
                var text =
                  (body.choices && body.choices[0] && body.choices[0].message && body.choices[0].message.content) ||
                  (body.candidates && body.candidates[0] && body.candidates[0].content && body.candidates[0].content.parts && body.candidates[0].content.parts[0] && body.candidates[0].content.parts[0].text) ||
                  '';
                clearTimeout(timer);
                finish(String(text || '').trim());
              } catch (e) {
                clearTimeout(timer);
                finish(null);
              }
            });
          }
        );
        req.on('timeout', function () {
          req.destroy();
          clearTimeout(timer);
          finish(null);
        });
        req.on('error', function () {
          clearTimeout(timer);
          finish(null);
        });
        req.write(payload);
        req.end();
      } catch (e) {
        clearTimeout(timer);
        finish(null);
      }
    });
  }

  // ── Healing pipeline ─────────────────────────────────────────────────────────
  function visibleInteractives(page) {
    return page
      .evaluate(function () {
        var sel = 'button, a, input, select, textarea, [role], [data-testid], [aria-label]';
        var out = [];
        var nodes = document.querySelectorAll(sel);
        for (var i = 0; i < nodes.length; i++) {
          var el = nodes[i];
          var r = el.getBoundingClientRect();
          var visible = r.width > 0 && r.height > 0 && (el.offsetParent !== null || el.getClientRects().length > 0);
          if (!visible) continue;
          out.push({
            tag: (el.tagName || '').toLowerCase(),
            role: el.getAttribute('role') || '',
            text: (el.innerText || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 60),
            aria: (el.getAttribute('aria-label') || '').slice(0, 60),
            testid: el.getAttribute('data-testid') || '',
            id: el.id || '',
            placeholder: el.getAttribute('placeholder') || '',
            href: el.getAttribute('href') || '',
          });
          if (out.length >= 60) break;
        }
        return out;
      })
      .catch(function () {
        return [];
      });
  }

  function serializeParsedLocator(parsed) {
    var arg = "'" + jsStringEscape(parsed.arg) + "'";
    if (parsed.method === 'locator') return 'locator(' + arg + ')';
    if (!parsed.options) return parsed.method + '(' + arg + ')';
    var opts = Object.keys(parsed.options).map(function (k) {
      var v = parsed.options[k];
      return k + ': ' + (typeof v === 'string' ? "'" + jsStringEscape(v) + "'" : String(v));
    });
    return parsed.method + '(' + arg + ', { ' + opts.join(', ') + ' })';
  }

  async function firstResolving(page, candidates) {
    for (var i = 0; i < candidates.length; i++) {
      try {
        var c = candidates[i].build();
        if (!c) continue;
        var n = await c.count();
        if (n !== 1) continue;
        var vis = await c.isVisible().catch(function () {
          return false;
        });
        if (!vis) continue;
        return { locator: c, tier: candidates[i].tier, confidence: candidates[i].confidence, source: candidates[i].source };
      } catch (e) {
        /* next tier */
      }
    }
    return null;
  }

  async function healWithFingerprint(locator, err) {
    var key = locatorKey(locator);
    if (!key) return { ok: false, reason: 'no-key' };
    var fp = readRegistry()[key];
    if (!fp) return { ok: false, reason: 'no-fingerprint' };
    var page;
    try {
      page = locator.page();
    } catch (e) {
      return { ok: false, reason: 'no-page' };
    }
    void err;

    var candidates = [];
    if (fp.dataTestId) {
      candidates.push({ tier: 'getByTestId', confidence: 0.98, build: function () { return page.getByTestId(fp.dataTestId); }, source: "getByTestId('" + jsStringEscape(fp.dataTestId) + "')" });
    }
    if (fp.role && fp.accessibleName) {
      (function (role, name) {
        candidates.push({ tier: 'getByRole', confidence: 0.9, build: function () { return page.getByRole(role, { name: name, exact: true }); }, source: "getByRole('" + role + "', { name: '" + jsStringEscape(name) + "', exact: true })" });
      })(fp.role, fp.accessibleName);
    } else if (fp.role && fp.innerText) {
      (function (role, name) {
        candidates.push({ tier: 'getByRole', confidence: 0.8, build: function () { return page.getByRole(role, { name: name, exact: true }); }, source: "getByRole('" + role + "', { name: '" + jsStringEscape(name) + "', exact: true })" });
      })(fp.role, fp.innerText.slice(0, 80));
    }
    if (fp.ariaLabel) {
      candidates.push({ tier: 'getByLabel', confidence: 0.85, build: function () { return page.getByLabel(fp.ariaLabel, { exact: true }); }, source: "getByLabel('" + jsStringEscape(fp.ariaLabel) + "', { exact: true })" });
    }
    if (fp.placeholder) {
      candidates.push({ tier: 'getByPlaceholder', confidence: 0.8, build: function () { return page.getByPlaceholder(fp.placeholder, { exact: true }); }, source: "getByPlaceholder('" + jsStringEscape(fp.placeholder) + "', { exact: true })" });
    }
    if (fp.innerText) {
      candidates.push({ tier: 'getByText', confidence: 0.6, build: function () { return page.getByText(fp.innerText.slice(0, 80), { exact: true }); }, source: "getByText('" + jsStringEscape(fp.innerText.slice(0, 80)) + "', { exact: true })" });
    }

    var hit = await firstResolving(page, candidates);
    var strategy = hit ? 'fingerprint_heuristic' : null;

    // ── Optional LLM tier ──
    if (!hit && process.env.PACC_HEAL_LLM_URL && process.env.PACC_HEAL_API_KEY) {
      var dom = await visibleInteractives(page);
      var raw = await queryLlmForLocator(fp, dom);
      var parsed = parseLocatorExpression(raw);
      if (parsed) {
        var built = null;
        try {
          if (parsed.method === 'locator') {
            built = page.locator(parsed.arg);
          } else if (parsed.options) {
            built = page[parsed.method](parsed.arg, parsed.options);
          } else {
            built = page[parsed.method](parsed.arg);
          }
        } catch (e) {
          built = null;
        }
        if (built) {
          try {
            var n = await built.count();
            var vis = n === 1 && (await built.isVisible().catch(function () { return false; }));
            if (n === 1 && vis) {
              hit = { locator: built, tier: 'llm:' + parsed.method, confidence: 0.5, source: serializeParsedLocator(parsed) };
              strategy = 'ai_dom_recovery';
            }
          } catch (e) {
            /* LLM candidate failed verification */
          }
        }
      }
    }

    if (!hit) return { ok: false, reason: 'unresolved' };
    var rawKey = locatorKey(locator) || '';
    var originalSource = reconstructSourceExpression(rawKey) || safeToString(locator);
    var healedSource = healedSourceExpression(rawKey, hit.source) || 'page.' + hit.source;
    return {
      ok: true,
      healedLocator: hit.locator,
      healedSelector: healedSource,
      originalSelector: originalSource,
      strategy: strategy,
      confidence: hit.confidence,
      tier: hit.tier,
    };
  }

  function safeToString(locator) {
    try {
      var s = String(locator);
      return s && s !== '[object Object]' ? s : locatorKey(locator) || 'locator(…)';
    } catch (e) {
      return 'locator(…)';
    }
  }

  async function dismissBlockingModal(page) {
    try {
      return await page.evaluate(function () {
        var dismissed = 0;
        var modals = document.querySelectorAll(
          '[role="dialog"], [aria-modal="true"], .modal.show, .modal.in, .ant-modal-wrap, .v-modal, .ReactModal__Overlay, [data-backdrop], .modal-backdrop'
        );
        for (var i = 0; i < modals.length; i++) {
          var m = modals[i];
          var r = m.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;
          var closeBtn = m.querySelector(
            '[aria-label*="close" i], [aria-label*="dismiss" i], button.close, .modal-close, .ant-modal-close, [data-dismiss="modal"], .ReactModal__CloseButton'
          );
          if (closeBtn) {
            var cr = closeBtn.getBoundingClientRect();
            if (cr.width > 0 && cr.height > 0) {
              try {
                closeBtn.click();
                dismissed++;
              } catch (e) {
                /* ignore single-close failure */
              }
            }
          }
        }
        return dismissed;
      });
    } catch (e) {
      return 0;
    }
  }

  function readinessProbe(page) {
    return page
      .evaluate(function () {
        return {
          readyState: document.readyState,
          pendingResources: (performance.getEntriesByType('resource') || []).length,
          hasModal: !!document.querySelector('[role="dialog"], [aria-modal="true"], .modal.show, .modal-backdrop'),
        };
      })
      .catch(function () {
        return { readyState: 'unknown', pendingResources: -1, hasModal: false };
      });
  }

  function makeEvent(partial) {
    var site = callSite();
    return Object.assign(
      {
        v: 1,
        execution_id: EXECUTION_ID,
        test_title: null,
        spec_file: site ? site.file : null,
        line_number: site ? site.line : null,
        timestamp: new Date().toISOString(),
      },
      partial
    );
  }

  function emitHealEvent(partial) {
    emitMarker(makeEvent(partial));
  }

  async function executeOriginalAction(healedLocator, originalMethod, args) {
    var fn = healedLocator[originalMethod];
    if (typeof fn !== 'function') throw new Error('healed locator lost method ' + originalMethod);
    return await fn.apply(healedLocator, args);
  }

  /** Full recovery attempt for a locator action that threw. Returns {done, result?, error?}. */
  async function attemptLocatorRecovery(thisLoc, method, args, err, originalFn, probeOnly) {
    var page = null;
    try {
      page = thisLoc.page();
    } catch (e) {
      page = null;
    }

    // ── Tier 1: fingerprint-guided re-resolution (locator & strict-mode errors) ──
    var rawKeyForEvents = locatorKey(thisLoc) || '';
    var originalEventLocator = reconstructSourceExpression(rawKeyForEvents) || safeToString(thisLoc);
    if (isLocatorFailure(err)) {
      var healed = await healWithFingerprint(thisLoc, err);
      if (!healed.ok && healed.reason !== 'no-fingerprint' && healed.reason !== 'no-key') {
        // A real baseline existed but every tier failed — surface that as heal_failed.
        emitHealEvent({
          heal_type: 'locator',
          original_locator: originalEventLocator,
          healed_locator: null,
          strategy: 'fingerprint_heuristic',
          confidence: 0,
          outcome: 'heal_failed',
          detail: 'unresolved: ' + healed.reason,
        });
      }
      if (healed.ok) {
        try {
          var result = await executeOriginalAction(healed.healedLocator, method, args);
          emitHealEvent({
            heal_type: 'locator',
            original_locator: healed.originalSelector,
            healed_locator: healed.healedSelector,
            strategy: healed.strategy,
            confidence: healed.confidence,
            outcome: 'healed_passed',
            detail: healed.tier,
          });
          return { done: true, result: result };
        } catch (healedErr) {
          emitHealEvent({
            heal_type: 'locator',
            original_locator: healed.originalSelector,
            healed_locator: healed.healedSelector,
            strategy: healed.strategy,
            confidence: healed.confidence,
            outcome: 'heal_failed',
            detail: 'healed candidate rejected the action: ' + timeoutMessage(healedErr).slice(0, 200),
          });
          return { done: true, error: err };
        }
      }
    }

    // ── Tier 2: adaptive sync recovery (timeouts only; skipped in fast-probe mode
    //    where we already KNOW the element does not resolve) ──
    if (isTimeoutError(err) && page && !probeOnly) {
      var probe = await readinessProbe(page);
      var dismissed = await dismissBlockingModal(page);
      try {
        await page.waitForTimeout(5000);
      } catch (e) {
        await new Promise(function (r) {
          setTimeout(r, 5000);
        });
      }
      try {
        var retryResult = await originalFn.apply(thisLoc, args);
        emitHealEvent({
          heal_type: 'timeout',
          original_locator: originalEventLocator,
          healed_locator: originalEventLocator + ' (retried after +5000ms adaptive grace; readyState=' + probe.readyState + '; modals dismissed=' + dismissed + ')',
          strategy: 'adaptive_sync_wait',
          confidence: 0.75,
          outcome: 'healed_passed',
          detail: 'readyState=' + probe.readyState,
        });
        return { done: true, result: retryResult };
      } catch (retryErr) {
        emitHealEvent({
          heal_type: 'timeout',
          original_locator: originalEventLocator,
          healed_locator: originalEventLocator,
          strategy: 'adaptive_sync_wait',
          confidence: 0.2,
          outcome: 'heal_failed',
          detail: 'retry failed after adaptive grace; readyState=' + probe.readyState,
        });
        return { done: true, error: err };
      }
    }

    return { done: false };
  }

  // ── Wrap Locator action methods ─────────────────────────────────────────────
  function wrapLocatorMethod(proto, name) {
    var original = proto[name];
    if (typeof original !== 'function' || original.__paccWrapped) return;
    var wrapped = async function paccWrapped() {
      var args = Array.prototype.slice.call(arguments);
      var key = locatorKey(this);
      var cached = key ? readRegistry()[key] : undefined;

      // Fast probe: when a cached fingerprint exists and the element no longer resolves,
      // attempt healing immediately instead of stalling on the full action timeout.
      if (cached && name !== 'waitFor') {
        var count = -1;
        try {
          count = await this.count();
        } catch (e) {
          count = -1;
        }
        if (count === 0) {
          // Known-missing element + cached fingerprint: heal fast or fail fast —
          // never stall the suite on a full action timeout for an element we know is absent.
          var pre = await attemptLocatorRecovery(this, name, args, makeTimeoutError(), original, true);
          if (pre.done && pre.error === undefined) return pre.result;
          throw pre.error || makeTimeoutError();
        }
      }

      try {
        var res = await original.apply(this, args);
        // Refresh the fingerprint BEFORE returning so short-lived processes
        // (and immediate process.exit) never lose the record.
        await recordFingerprint(this).catch(function () {});
        return res;
      } catch (err) {
        if (!isLocatorFailure(err)) throw err;
        var out = await attemptLocatorRecovery(this, name, args, err, original);
        if (out.done && out.error === undefined) return out.result;
        if (out.done && out.error) throw out.error;
        throw err;
      }
    };
    wrapped.__paccWrapped = true;
    try {
      Object.defineProperty(wrapped, 'name', { value: name });
    } catch (e) {
      /* non-fatal */
    }
    proto[name] = wrapped;
  }

  function makeTimeoutError() {
    var e = new Error('TimeoutError: locator probe found 0 matches (runtime self-heal engaged)');
    e.name = 'TimeoutError';
    return e;
  }

  // ── Wrap Page.goto (sync/navigation timeouts) ──────────────────────────────
  function wrapPageGoto() {
    if (!Page || !Page.prototype) return;
    var original = Page.prototype.goto;
    if (typeof original !== 'function' || original.__paccWrapped) return;
    var wrapped = async function paccGoto() {
      var args = Array.prototype.slice.call(arguments);
      try {
        return await original.apply(this, args);
      } catch (err) {
        if (!isTimeoutError(err)) throw err;
        var probe = await readinessProbe(this);
        var dismissed = await dismissBlockingModal(this);
        try {
          await this.waitForTimeout(5000);
        } catch (e) {
          await new Promise(function (r) {
            setTimeout(r, 5000);
          });
        }
        var target = typeof args[0] === 'string' ? args[0] : '';
        try {
          var res = await original.apply(this, args);
          emitHealEvent({
            heal_type: 'timeout',
            original_locator: 'page.goto(' + JSON.stringify(target) + ')',
            healed_locator: 'page.goto(' + JSON.stringify(target) + ') (retried after +5000ms adaptive grace; readyState=' + probe.readyState + '; modals dismissed=' + dismissed + ')',
            strategy: 'adaptive_sync_wait',
            confidence: 0.75,
            outcome: 'healed_passed',
            detail: 'readyState=' + probe.readyState,
          });
          return res;
        } catch (retryErr) {
          emitHealEvent({
            heal_type: 'timeout',
            original_locator: 'page.goto(' + JSON.stringify(target) + ')',
            healed_locator: 'page.goto(' + JSON.stringify(target) + ')',
            strategy: 'adaptive_sync_wait',
            confidence: 0.2,
            outcome: 'heal_failed',
            detail: 'retry failed after adaptive grace; readyState=' + probe.readyState,
          });
          throw err;
        }
      }
    };
    wrapped.__paccWrapped = true;
    try {
      Object.defineProperty(wrapped, 'name', { value: 'goto' });
    } catch (e) {
      /* non-fatal */
    }
    Page.prototype.goto = wrapped;
  }

  if (Locator && Locator.prototype) {
    ['click', 'fill', 'press', 'check', 'uncheck', 'selectOption', 'hover', 'waitFor'].forEach(function (name) {
      try {
        wrapLocatorMethod(Locator.prototype, name);
      } catch (e) {
        /* skip one method, keep the rest */
      }
    });
  }
  wrapPageGoto();
}
