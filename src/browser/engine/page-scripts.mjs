// 页面内注入的辅助脚本（字符串形式拼进 Runtime.evaluate）。
// 只依赖标准 DOM；不修改 DOM 属性，节点身份用元素 expando（__floriaUid）维持。
export const PAGE_HELPERS = `
  var FLORIA_SKIP_TAGS = { SCRIPT:1, STYLE:1, NOSCRIPT:1, TEMPLATE:1, META:1, LINK:1, HEAD:1, TITLE:1, BASE:1, PARAM:1, SOURCE:1, TRACK:1 };
  var FLORIA_REF_ROLES = { link:1, button:1, textbox:1, searchbox:1, checkbox:1, radio:1, combobox:1, option:1, slider:1, spinbutton:1, tab:1, menuitem:1, menuitemcheckbox:1, menuitemradio:1, switch:1, treeitem:1, iframe:1 };
  var FLORIA_EMIT_ROLES = { link:1, button:1, textbox:1, searchbox:1, checkbox:1, radio:1, combobox:1, option:1, slider:1, spinbutton:1, tab:1, menuitem:1, menuitemcheckbox:1, menuitemradio:1, switch:1, treeitem:1, iframe:1, img:1, heading:1, navigation:1, main:1, list:1, listitem:1, table:1, row:1, columnheader:1, cell:1, form:1, banner:1, contentinfo:1, article:1, complementary:1, region:1, dialog:1 };
  var FLORIA_TEXT_ROLES = { textbox:1, searchbox:1, combobox:1, checkbox:1, radio:1, slider:1, spinbutton:1, switch:1, img:1, option:1 };

  function floriaNorm(s) { return String(s == null ? '' : s).replace(/\\s+/g, ' ').trim(); }
  function floriaClip(s, n) { s = floriaNorm(s); return s.length > n ? s.slice(0, n - 1) + '\\u2026' : s; }
  function floriaEscAttr(s) { return String(s).replace(/\\\\/g, '\\\\\\\\').replace(/"/g, '\\\\"'); }
  function floriaEscStr(s) { return JSON.stringify(String(s)).slice(1, -1); }

  function floriaRoleOf(el) {
    var explicit = (el.getAttribute('role') || '').trim().split(/\\s+/)[0];
    if (explicit) return explicit.toLowerCase();
    var tag = el.tagName;
    if (tag === 'A' && el.hasAttribute('href')) return 'link';
    if (tag === 'AREA' && el.hasAttribute('href')) return 'link';
    if (tag === 'BUTTON' || tag === 'SUMMARY') return 'button';
    if (tag === 'INPUT') {
      var t = String(el.type || 'text').toLowerCase();
      if (t === 'button' || t === 'submit' || t === 'reset' || t === 'image') return 'button';
      if (t === 'checkbox') return 'checkbox';
      if (t === 'radio') return 'radio';
      if (t === 'range') return 'slider';
      if (t === 'number') return 'spinbutton';
      if (t === 'search') return 'searchbox';
      if (t === 'file') return 'button';
      if (t === 'hidden') return 'hidden';
      return 'textbox';
    }
    if (tag === 'TEXTAREA') return 'textbox';
    if (tag === 'SELECT') return 'combobox';
    if (tag === 'OPTION') return 'option';
    if (tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'H4' || tag === 'H5' || tag === 'H6') return 'heading';
    if (tag === 'IMG') return 'img';
    if (tag === 'IFRAME' || tag === 'FRAME') return 'iframe';
    if (tag === 'NAV') return 'navigation';
    if (tag === 'MAIN') return 'main';
    if (tag === 'UL' || tag === 'OL') return 'list';
    if (tag === 'LI') return 'listitem';
    if (tag === 'TABLE') return 'table';
    if (tag === 'TR') return 'row';
    if (tag === 'TH') return 'columnheader';
    if (tag === 'TD') return 'cell';
    if (tag === 'FORM') return 'form';
    if (tag === 'HEADER') return 'banner';
    if (tag === 'FOOTER') return 'contentinfo';
    if (tag === 'ARTICLE') return 'article';
    if (tag === 'ASIDE') return 'complementary';
    if (tag === 'SECTION') return 'region';
    if (tag === 'DIALOG') return 'dialog';
    if (tag === 'P') return 'paragraph';
    return 'generic';
  }

  function floriaNameOf(el, role, doc) {
    var aria = el.getAttribute('aria-label');
    if (aria && aria.trim()) return floriaClip(aria, 120);
    var labelledby = el.getAttribute('aria-labelledby');
    if (labelledby) {
      var parts = labelledby.split(/\\s+/).map(function (id) { var n = doc.getElementById(id); return n ? n.textContent : ''; });
      var t2 = floriaNorm(parts.join(' '));
      if (t2) return floriaClip(t2, 120);
    }
    var tag = el.tagName;
    if (tag === 'IMG') { var alt = el.getAttribute('alt'); if (alt && alt.trim()) return floriaClip(alt, 120); }
    if (role === 'button' && tag === 'INPUT') {
      var v = el.value || '';
      if (v && v.trim()) return floriaClip(v, 120);
      if (el.type === 'submit') return 'Submit';
      if (el.type === 'reset') return 'Reset';
      var al = el.getAttribute('aria-label'); if (al) return floriaClip(al, 120);
      return '';
    }
    if (role === 'textbox' || role === 'searchbox' || role === 'combobox' || role === 'slider' || role === 'spinbutton') {
      var ph = el.getAttribute('placeholder');
      if (ph && ph.trim()) return floriaClip(ph, 120);
      if (el.id) {
        var lab = doc.querySelector('label[for="' + el.id.replace(/"/g, '\\\\"') + '"]');
        if (lab && floriaNorm(lab.textContent)) return floriaClip(lab.textContent, 120);
      }
      var anc = el.closest ? el.closest('label') : null;
      if (anc && floriaNorm(anc.textContent)) return floriaClip(anc.textContent, 120);
      var nm = el.getAttribute('name');
      if (nm && nm.trim()) return floriaClip(nm, 120);
      var title0 = el.getAttribute('title');
      if (title0 && title0.trim()) return floriaClip(title0, 120);
      return '';
    }
    if (role === 'iframe') {
      var title = el.getAttribute('title');
      if (title && title.trim()) return floriaClip(title, 120);
      var nm2 = el.getAttribute('name');
      if (nm2 && nm2.trim()) return floriaClip(nm2, 120);
      try { var d = el.contentDocument; if (d && d.title) return floriaClip(d.title, 120); } catch (e) {}
      return '';
    }
    if (!FLORIA_TEXT_ROLES[role]) {
      var tc = floriaNorm(el.textContent || '');
      if (tc) return floriaClip(tc, 120);
    }
    var title1 = el.getAttribute('title');
    if (title1 && title1.trim()) return floriaClip(title1, 120);
    return '';
  }

  function floriaVisible(el) {
    if (el.hidden) return false;
    var cs = getComputedStyle(el);
    if (!cs) return true;
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
    return true;
  }

  function floriaChildren(el) {
    var out = [];
    try {
      if (el.tagName === 'SLOT' && typeof el.assignedNodes === 'function') {
        out = el.assignedNodes({ flatten: true });
        return out;
      }
      if (el.shadowRoot && el.shadowRoot.childNodes && el.shadowRoot.childNodes.length) {
        return Array.prototype.slice.call(el.shadowRoot.childNodes);
      }
    } catch (e) {}
    return Array.prototype.slice.call(el.childNodes || []);
  }

  function floriaUid(el) {
    if (!el.__floriaUid) {
      window.__floriaUidSeq = (window.__floriaUidSeq || 0) + 1;
      el.__floriaUid = window.__floriaUidSeq;
    }
    var map = window.__floriaByUid || (window.__floriaByUid = {});
    map[el.__floriaUid] = el;
    return el.__floriaUid;
  }

  function floriaCollect(doc, out, depth) {
    if (!doc || depth > 12) return;
    var root = doc.documentElement;
    if (!root) return;
    var stack = [root];
    while (stack.length) {
      var el = stack.pop();
      if (!el || el.nodeType !== 1) continue;
      if (!floriaVisible(el)) continue;
      out.push(el);
      var kids = floriaChildren(el);
      for (var i = kids.length - 1; i >= 0; i--) {
        var k = kids[i];
        if (!k || k.nodeType !== 1) continue;
        if (FLORIA_SKIP_TAGS[k.tagName]) continue;
        stack.push(k);
        if (k.tagName === 'IFRAME' || k.tagName === 'FRAME') {
          try { if (k.contentDocument && k.contentDocument.documentElement) floriaCollect(k.contentDocument, out, depth + 1); } catch (e) {}
        }
      }
    }
  }

  function floriaRoleNameKey(role, name) { return role + '|' + name; }

  function floriaInViewport(el) {
    var r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    var w = (el.ownerDocument && el.ownerDocument.defaultView) || window;
    var vw = w.innerWidth || 0, vh = w.innerHeight || 0;
    if (vw === 0 || vh === 0) return true;
    return r.bottom >= 0 && r.right >= 0 && r.top <= vh && r.left <= vw;
  }

  function floriaBoxOffset(el) {
    var r = el.getBoundingClientRect();
    var doc = el.ownerDocument || document;
    var win = doc.defaultView || window;
    var left = r.left, top = r.top, width = r.width, height = r.height;
    var guard = 0;
    while (win && win !== window && win.frameElement && guard < 8) {
      var fr = win.frameElement.getBoundingClientRect();
      left += fr.left; top += fr.top;
      win = win.parent; guard++;
    }
    return { x: left + width / 2, y: top + height / 2, left: left, top: top, width: width, height: height, vw: (window.innerWidth || 0), vh: (window.innerHeight || 0), sx: (window.scrollX || 0), sy: (window.scrollY || 0) };
  }

  function floriaUniqueCss(el, doc, tag, name) {
    if (el.id) {
      var idSel = /^[A-Za-z_][A-Za-z0-9_-]*$/.test(el.id) ? '#' + el.id : '[id="' + floriaEscAttr(el.id) + '"]';
      try { if (doc.querySelectorAll(idSel).length === 1) return 'loc=css:' +idSel; } catch (e) {}
    }
    function trySel(sel) { try { return doc.querySelectorAll(sel).length === 1 ? sel : ''; } catch (e) { return ''; } }
    var t = tag.toLowerCase();
    var nm = el.getAttribute('name');
    if (nm) {
      var s = trySel(t + '[name="' + floriaEscAttr(nm) + '"]');
      if (s) return 'loc=css:' +s;
      var ty = el.getAttribute('type');
      if (ty) { s = trySel(t + '[type="' + floriaEscAttr(ty) + '"][name="' + floriaEscAttr(nm) + '"]'); if (s) return 'loc=css:' +s; }
    }
    var al = el.getAttribute('aria-label');
    if (al) { var s2 = trySel(t + '[aria-label="' + floriaEscAttr(al) + '"]'); if (s2) return 'loc=css:' +s2; }
    var ph = el.getAttribute('placeholder');
    if (ph) { var s3 = trySel(t + '[placeholder="' + floriaEscAttr(ph) + '"]'); if (s3) return 'loc=css:' +s3; }
    var href = el.getAttribute('href');
    if (href) { var s4 = trySel(t + '[href="' + floriaEscAttr(href) + '"]'); if (s4) return 'loc=css:' +s4; }
    return '';
  }

  function floriaSnapshot(opts) {
    opts = opts || {};
    var scope = opts.scope || 'full_page';
    var byUid = window.__floriaByUid || (window.__floriaByUid = {});
    var startEl = document.documentElement;
    if (opts.rootUid != null) {
      startEl = byUid[opts.rootUid];
      if (!startEl) return JSON.stringify({ error: 'E_STALE_REF', message: '快照根引用已失效，请重新快照' });
    }
    if (scope === 'viewport') {
      // 触发一次布局刷新，避免 --lazy 几何滞后
      try { window.getComputedStyle(document.documentElement).width; } catch (e) {}
    }
    // 全量角色/名称计数（用于稳定定位符唯一性）
    var allEls = [];
    floriaCollect(document, allEls, 0);
    var counts = {};
    var i, el, role, name;
    for (i = 0; i < allEls.length; i++) {
      el = allEls[i];
      role = floriaRoleOf(el);
      if (!FLORIA_EMIT_ROLES[role]) continue;
      name = floriaNameOf(el, role, el.ownerDocument || document);
      var key = floriaRoleNameKey(role, name);
      counts[key] = (counts[key] || 0) + 1;
    }
    var lines = [];
    var refs = [];
    var total = 0;
    var MAX_LINES = 1500;
    var MAX_REFS = 300;

    function pushLine(depth, text, refInfo) {
      if (lines.length >= MAX_LINES) return;
      lines.push({ d: depth, t: text });
      if (refInfo) refs.push(refInfo);
    }

    function computeLoc(el2, role2, name2) {
      var doc = el2.ownerDocument || document;
      if (name2 && counts[floriaRoleNameKey(role2, name2)] === 1 && role2 !== 'generic' && role2 !== 'paragraph') {
        return 'loc=role:' + role2 + '[name="' + floriaEscAttr(name2) + '"]';
      }
      return floriaUniqueCss(el2, doc, el2.tagName, name2);
    }

    function walk(node, depth, suppressText, frameProvenance) {
      if (total > MAX_LINES || !node) return;
      if (node.nodeType === 3) {
        if (suppressText) return;
        var tv = floriaNorm(node.nodeValue);
        if (tv) { total++; pushLine(depth, 'text "' + floriaEscStr(floriaClip(tv, 200)) + '"'); }
        return;
      }
      if (node.nodeType === 11) { // shadow root / fragment
        var sk = node.childNodes || [];
        for (var si = 0; si < sk.length; si++) walk(sk[si], depth, suppressText, frameProvenance);
        return;
      }
      if (node.nodeType !== 1) return;
      el = node;
      if (FLORIA_SKIP_TAGS[el.tagName]) return;
      if (!floriaVisible(el)) return;
      if (el.tagName === 'INPUT' && String(el.type || '').toLowerCase() === 'hidden') return;
      role = floriaRoleOf(el);
      var interactive = !!FLORIA_REF_ROLES[role];
      var emit = !!FLORIA_EMIT_ROLES[role];
      name = emit ? floriaNameOf(el, role, el.ownerDocument || document) : '';
      var inScope = true;
      if (scope === 'viewport' && interactive) {
        try { inScope = floriaInViewport(el); } catch (e) { inScope = true; }
      } else if (scope === 'viewport' && emit) {
        try { if (!floriaInViewport(el)) inScope = false; } catch (e) {}
      }
      var suppressKidsText = suppressText;
      if (emit && inScope) {
        var lineText = role + (name ? ' "' + floriaEscStr(name) + '"' : '');
        if (role === 'heading') {
          var lvl = el.tagName && /^H([1-6])$/.test(el.tagName) ? el.tagName[1] : (el.getAttribute('aria-level') || '2');
          lineText += ' [level=' + lvl + ']';
        }
        if (role === 'textbox' || role === 'searchbox' || role === 'combobox') {
          if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
            if (el.value) lineText += ' [value="' + floriaEscStr(floriaClip(el.value, 60)) + '"]';
          }
        }
        if (role === 'checkbox' || role === 'radio' || role === 'switch') {
          var checked = el.checked === true || el.getAttribute('aria-checked') === 'true';
          if (checked) lineText += ' [checked]';
        }
        if (el.disabled === true || el.getAttribute('aria-disabled') === 'true') lineText += ' [disabled]';
        if (el.getAttribute('aria-expanded') === 'true') lineText += ' [expanded]';
        if (el.getAttribute('aria-expanded') === 'false') lineText += ' [collapsed]';
        if (role === 'iframe') {
          var url = el.src || '';
          try { if (el.contentWindow && el.contentWindow.location.href && el.contentWindow.location.href !== 'about:blank') url = el.contentWindow.location.href; } catch (e) {}
          if (url && url !== 'about:blank') lineText += ' url=' + url;
        }
        var refInfo = null;
        if (interactive && refs.length < MAX_REFS) {
          var uid = floriaUid(el);
          var loc = computeLoc(el, role, name);
          lineText += ' [ref=@' + uid + (loc ? ', ' + loc : '') + ']';
          refInfo = { uid: uid, role: role, name: name, loc: loc || undefined, frameProvenance: frameProvenance };
        }
        total++;
        pushLine(depth, lineText, refInfo);
        suppressKidsText = interactive && !!name;
      }
      // 子节点
      if (interactive && name && role !== 'iframe' && role !== 'option') {
        // 交互元素的文本已作为名字，不再展开文本，但保留嵌套语义节点
        var ck = floriaChildren(el);
        for (var ci = 0; ci < ck.length; ci++) {
          if (ck[ci].nodeType === 1) walk(ck[ci], depth + 1, true, frameProvenance);
        }
        return;
      }
      if (role === 'iframe') {
        var childDoc = null;
        try { childDoc = el.contentDocument; } catch (e) { childDoc = null; }
        if (childDoc && childDoc.documentElement) {
          walk(childDoc.documentElement, depth + 1, false, 'frame');
        }
        return;
      }
      var kids = floriaChildren(el);
      for (var j = 0; j < kids.length; j++) {
        var kid = kids[j];
        if (kid.nodeType === 1 && FLORIA_SKIP_TAGS[kid.tagName]) continue;
        walk(kid, depth, suppressKidsText, frameProvenance);
      }
    }

    walk(startEl, 0, false, 'page');
    var content = lines.map(function (l) { return new Array(l.d + 1).join('  ') + l.t; }).join('\\n');
    return JSON.stringify({ content: content, refs: refs });
  }

  // ---------------- 目标解析 ----------------

  function floriaParseTarget(target) {
    var raw = String(target == null ? '' : target).trim();
    if (!raw) return { kind: 'invalid' };
    if (raw.charAt(0) === '@') return { kind: 'ref', refId: raw.slice(1) };
    if (/^ref=/i.test(raw)) return { kind: 'ref', refId: raw.slice(4).trim() };
    if (/^loc=css:/i.test(raw)) return { kind: 'css', sel: raw.slice(8) };
    if (/^css=/i.test(raw)) return { kind: 'css', sel: raw.slice(4) };
    if (/^loc=role:/i.test(raw)) {
      var rest = raw.slice(9).trim();
      var m = rest.match(/^([A-Za-z][A-Za-z0-9_-]*)(?:\\[name(\\*?)])\\s*$/);
      var m2 = rest.match(/^([A-Za-z][A-Za-z0-9_-]*)(?:\\[name(\\*?)=(?:"((?:\\\\.|[^"\\\\])*)"|'((?:\\\\.|[^'\\\\])*)'|([^\\]]+))\\])?/);
      if (!m2) return { kind: 'invalid' };
      var roleName = m2[1].toLowerCase();
      var op = m2[2] || '';
      var nm = m2[3] != null ? m2[3] : (m2[4] != null ? m2[4] : m2[5]);
      if (nm != null) nm = nm.replace(/\\\\"/g, '"').replace(/\\\\\\\\/g, '\\\\').trim();
      return { kind: 'role', role: roleName, name: nm == null ? '' : nm, partial: op === '*' };
    }
    if (/^loc=href:/i.test(raw)) return { kind: 'href', value: raw.slice(9).trim() };
    if (/^text=/i.test(raw)) {
      var v = raw.slice(5).trim();
      var exact = false;
      if (v.length >= 2 && v.charAt(0) === '"' && v.charAt(v.length - 1) === '"') {
        exact = true;
        v = v.slice(1, -1).replace(/\\\\"/g, '"').replace(/\\\\\\\\/g, '\\\\');
      }
      return { kind: 'text', value: v, exact: exact };
    }
    if (/^xpath=/i.test(raw)) return { kind: 'xpath', expr: raw.slice(6) };
    return { kind: 'css', sel: raw };
  }

  function floriaResolveTargetInPage(target, doc) {
    doc = doc || document;
    var t = floriaParseTarget(target);
    if (t.kind === 'invalid') return { error: 'E_TARGET_NOT_FOUND', message: '无法解析 target' };
    if (t.kind === 'ref') {
      var byUid = window.__floriaByUid || {};
      var elR = byUid[t.refId];
      if (!elR) return { error: 'E_STALE_REF', message: '引用已失效，请重新快照' };
      return { el: elR };
    }
    if (t.kind === 'css') {
      var list;
      try { list = doc.querySelectorAll(t.sel); } catch (e) { return { error: 'E_TARGET_NOT_FOUND', message: 'CSS 选择器无效：' + t.sel }; }
      if (!list.length) return { error: 'E_TARGET_NOT_FOUND', message: '未找到匹配元素：' + t.sel };
      if (list.length > 1) return { error: 'E_TARGET_AMBIGUOUS', message: '匹配到 ' + list.length + ' 个元素：' + t.sel };
      return { el: list[0] };
    }
    if (t.kind === 'role') {
      var all = [];
      floriaCollect(doc, all, 0);
      var matched = [];
      for (var i = 0; i < all.length; i++) {
        var e = all[i];
        if (floriaRoleOf(e) !== t.role) continue;
        var nm = floriaNameOf(e, t.role, e.ownerDocument || doc);
        if (t.name) {
          if (t.partial ? nm.indexOf(t.name) < 0 : nm !== t.name) continue;
        }
        matched.push(e);
      }
      if (!matched.length) return { error: 'E_TARGET_NOT_FOUND', message: '未找到角色元素：' + t.role + (t.name ? '[' + t.name + ']' : '') };
      if (matched.length > 1) return { error: 'E_TARGET_AMBIGUOUS', message: '角色定位匹配到 ' + matched.length + ' 个元素' };
      return { el: matched[0] };
    }
    if (t.kind === 'href') {
      var links = doc.querySelectorAll('a[href], area[href]');
      var hits = [];
      for (var li = 0; li < links.length; li++) {
        var a = links[li];
        var attr = a.getAttribute('href') || '';
        var abs = '';
        try { abs = a.href || ''; } catch (e2) {}
        var hit = attr === t.value || abs === t.value;
        if (!hit && abs) {
          try {
            var u = new URL(abs);
            hit = (u.pathname + u.search) === t.value || u.pathname === t.value;
          } catch (e3) {}
        }
        if (hit) hits.push(a);
      }
      if (!hits.length) return { error: 'E_TARGET_NOT_FOUND', message: '未找到链接：' + t.value };
      if (hits.length > 1) return { error: 'E_TARGET_AMBIGUOUS', message: '链接定位匹配到 ' + hits.length + ' 个元素' };
      return { el: hits[0] };
    }
    if (t.kind === 'text') {
      var all2 = [];
      floriaCollect(doc, all2, 0);
      var q = floriaNorm(t.value).toLowerCase();
      var cands = [];
      for (var ti = 0; ti < all2.length; ti++) {
        var te = all2[ti];
        if (te.tagName === 'SCRIPT' || te.tagName === 'STYLE') continue;
        var txt = floriaNorm(te.textContent || '');
        if (!txt) continue;
        var ok = t.exact ? (floriaNorm(te.textContent || '') === floriaNorm(t.value)) : txt.toLowerCase().indexOf(q) >= 0;
        if (ok) cands.push(te);
      }
      // 保留最内层候选
      var inner = cands.filter(function (c) {
        return !cands.some(function (o) { return o !== c && c.contains(o); });
      });
      if (!inner.length) return { error: 'E_TARGET_NOT_FOUND', message: '未找到文本：' + t.value };
      if (inner.length > 1) return { error: 'E_TARGET_AMBIGUOUS', message: '文本定位匹配到 ' + inner.length + ' 个元素' };
      return { el: inner[0] };
    }
    if (t.kind === 'xpath') {
      var res = doc.evaluate(t.expr, doc, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
      var xs = [];
      for (var xi = 0; xi < res.snapshotLength; xi++) {
        var xn = res.snapshotItem(xi);
        if (xn && xn.nodeType === 1) xs.push(xn);
      }
      if (!xs.length) return { error: 'E_TARGET_NOT_FOUND', message: 'XPath 未找到元素：' + t.expr };
      if (xs.length > 1) return { error: 'E_TARGET_AMBIGUOUS', message: 'XPath 匹配到 ' + xs.length + ' 个元素' };
      return { el: xs[0] };
    }
    return { error: 'E_TARGET_NOT_FOUND', message: '不支持的 target 形式' };
  }

  function floriaResolveRefOrTarget(target) {
    var t = floriaParseTarget(target);
    if (t.kind === 'ref') {
      var el = (window.__floriaByUid || {})[t.refId];
      if (!el) return { error: 'E_STALE_REF', message: '引用已失效，请重新快照' };
      return { el: el, refId: t.refId };
    }
    return floriaResolveTargetInPage(target, document);
  }

  function floriaScrollIntoView(el) {
    try {
      var r = el.getBoundingClientRect();
      var w = (el.ownerDocument && el.ownerDocument.defaultView) || window;
      var vh = w.innerHeight || 0, vw = w.innerWidth || 0;
      if (r.top < 0 || r.left < 0 || r.bottom > vh || r.right > vw) {
        el.scrollIntoView({ block: 'center', inline: 'center' });
      }
    } catch (e) {}
  }

  function floriaInView(el) {
    try {
      var r = el.getBoundingClientRect();
      var w = (el.ownerDocument && el.ownerDocument.defaultView) || window;
      var vw = w.innerWidth || 0, vh = w.innerHeight || 0;
      if (vw === 0 || vh === 0) return true;
      return r.top >= 0 && r.left >= 0 && r.bottom <= vh && r.right <= vw;
    } catch (e) { return true; }
  }

  function floriaScrollTarget(target) {
    var r = floriaResolveRefOrTarget(target);
    if (r.error) return JSON.stringify(r);
    var el = r.el;
    if (floriaInView(el)) return JSON.stringify({ ok: true, scrolled: false });
    try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) {}
    return JSON.stringify({ ok: true, scrolled: true });
  }

  function floriaActionPoint(target) {
    var r = floriaResolveRefOrTarget(target);
    if (r.error) return JSON.stringify(r);
    var el = r.el;
    var box = floriaBoxOffset(el);
    var visible = true;
    try {
      var cs = getComputedStyle(el);
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) visible = false;
    } catch (e2) {}
    if (!visible || (box.width === 0 && box.height === 0)) {
      return JSON.stringify({ error: 'E_NOT_INTERACTABLE', message: '目标不可见或尺寸为 0' });
    }
    return JSON.stringify({ ok: true, x: box.x, y: box.y, left: box.left, top: box.top, width: box.width, height: box.height, tag: el.tagName, text: floriaClip(el.textContent || '', 80) });
  }

  function floriaFocus(target) {
    var r = floriaResolveRefOrTarget(target);
    if (r.error) return JSON.stringify(r);
    try { r.el.scrollIntoView && floriaScrollIntoView(r.el); r.el.focus && r.el.focus(); } catch (e) {}
    return JSON.stringify({ ok: true });
  }

  function floriaFillAction(target, value) {
    var r = floriaResolveRefOrTarget(target);
    if (r.error) return JSON.stringify(r);
    var el = r.el;
    var val = value == null ? '' : String(value);
    var tag = el.tagName;
    try { el.focus && el.focus(); } catch (e) {}
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      var proto = tag === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      var desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) desc.set.call(el, val); else el.value = val;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return JSON.stringify({ ok: true, value: el.value });
    }
    if (el.isContentEditable) {
      try {
        var sel = window.getSelection();
        var range = document.createRange();
        range.selectNodeContents(el);
        sel.removeAllRanges(); sel.addRange(range);
        if (!document.execCommand('insertText', false, val)) {
          el.textContent = val;
          el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: val }));
        }
      } catch (e2) { el.textContent = val; }
      return JSON.stringify({ ok: true, value: el.textContent });
    }
    if (tag === 'SELECT') {
      // 退化为 select 文本匹配
      return JSON.stringify({ error: 'E_TARGET_NOT_FOUND', message: 'fill 不支持 select，请用 page.select' });
    }
    return JSON.stringify({ error: 'E_NOT_INTERACTABLE', message: '目标不可编辑：' + tag });
  }

  function floriaSelectAction(target, spec) {
    var r = floriaResolveRefOrTarget(target);
    if (r.error) return JSON.stringify(r);
    var el = r.el;
    if (el.tagName !== 'SELECT') return JSON.stringify({ error: 'E_TARGET_NOT_FOUND', message: '目标不是 select' });
    var opts = Array.prototype.slice.call(el.options || []);
    var wanted = [];
    if (spec && Array.isArray(spec.values)) wanted = spec.values.map(String);
    else if (spec && spec.value != null) wanted = [String(spec.value)];
    var chosen = [];
    if (spec && spec.index != null) {
      var oi = Number(spec.index);
      if (opts[oi]) chosen.push(opts[oi]);
    } else if (spec && spec.label != null) {
      chosen = opts.filter(function (o) { return floriaNorm(o.label || o.textContent) === floriaNorm(spec.label); });
    } else if (wanted.length) {
      chosen = opts.filter(function (o) { return wanted.indexOf(o.value) >= 0 || wanted.indexOf(floriaNorm(o.label || o.textContent)) >= 0; });
    } else {
      chosen = [];
    }
    if (!chosen.length && !(spec && (spec.value === null || (Array.isArray(spec.values) && !spec.values.length)))) {
      return JSON.stringify({ error: 'E_TARGET_NOT_FOUND', message: 'select 未找到匹配选项' });
    }
    if (!el.multiple) {
      opts.forEach(function (o) { o.selected = false; });
      if (chosen[0]) chosen[0].selected = true;
    } else {
      opts.forEach(function (o) { o.selected = false; });
      chosen.forEach(function (o) { o.selected = true; });
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return JSON.stringify({ ok: true, values: Array.prototype.slice.call(el.selectedOptions || []).map(function (o) { return o.value; }) });
  }

  function floriaScrollAction(target, deltaX, deltaY) {
    if (target != null && target !== '') {
      var r = floriaResolveRefOrTarget(target);
      if (r.error) return JSON.stringify(r);
      try { r.el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) {}
      return JSON.stringify({ ok: true });
    }
    var dx = Number(deltaX) || 0, dy = Number(deltaY) || 0;
    window.scrollBy(dx, dy);
    return JSON.stringify({ ok: true, scrollX: window.scrollX, scrollY: window.scrollY });
  }

  // 滚轮：moli 的 CDP Input mouseWheel 不滚动，改在页内按指针位置滚动（可滚动容器优先，回退文档滚动）。
  function floriaWheel(x, y, deltaX, deltaY) {
    var dx = Number(deltaX) || 0, dy = Number(deltaY) || 0;
    var node = null;
    try { node = document.elementFromPoint(Number(x) || 0, Number(y) || 0); } catch (e) { node = null; }
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      var cs = getComputedStyle(node);
      var oy = cs.overflowY, ox = cs.overflowX;
      var scrollableY = !!dy && (oy === 'auto' || oy === 'scroll' || oy === 'overlay') && node.scrollHeight > node.clientHeight + 1;
      var scrollableX = !!dx && (ox === 'auto' || ox === 'scroll' || ox === 'overlay') && node.scrollWidth > node.clientWidth + 1;
      if (scrollableY || scrollableX) {
        var beforeTop = node.scrollTop, beforeLeft = node.scrollLeft;
        if (scrollableY) node.scrollTop += dy;
        if (scrollableX) node.scrollLeft += dx;
        if (node.scrollTop !== beforeTop || node.scrollLeft !== beforeLeft) {
          return JSON.stringify({ ok: true, target: node.tagName, scrollTop: node.scrollTop, scrollLeft: node.scrollLeft });
        }
      }
      node = node.parentElement;
    }
    window.scrollBy(dx, dy);
    return JSON.stringify({ ok: true, target: 'window', scrollX: window.scrollX, scrollY: window.scrollY });
  }

  function floriaStateInfo() {
    return JSON.stringify({
      url: location.href,
      title: document.title || '',
      ready: document.readyState || '',
      w: window.innerWidth || 0,
      h: window.innerHeight || 0,
      sw: Math.max(document.documentElement ? document.documentElement.scrollWidth : 0, document.body ? document.body.scrollWidth : 0),
      sh: Math.max(document.documentElement ? document.documentElement.scrollHeight : 0, document.body ? document.body.scrollHeight : 0)
    });
  }

  function floriaWaitCheck(spec) {
    if (spec.for === 'selector') {
      var el;
      try { el = document.querySelector(spec.selector); } catch (e) { return JSON.stringify({ error: 'E_TARGET_NOT_FOUND', message: 'CSS 选择器无效' }); }
      if (spec.state === 'hidden') return JSON.stringify({ ok: !el || !floriaVisible(el) });
      if (spec.state === 'attached') return JSON.stringify({ ok: !!el });
      return JSON.stringify({ ok: !!el && floriaVisible(el) });
    }
    if (spec.for === 'url') {
      var href = location.href;
      var want = String(spec.url || '');
      var ok;
      if (want.indexOf('*') >= 0) {
        var re = new RegExp('^' + want.split('*').map(function (p) { return p.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&'); }).join('.*') + '$');
        ok = re.test(href);
      } else {
        ok = href === want || href.indexOf(want) >= 0;
      }
      return JSON.stringify({ ok: ok, url: href });
    }
    if (spec.for === 'function') {
      try {
        var fn = new Function('return (' + spec.expression + ')');
        return JSON.stringify({ ok: !!fn() });
      } catch (e2) { return JSON.stringify({ ok: false, error: String(e2 && e2.message || e2) }); }
    }
    if (spec.for === 'load') {
      return JSON.stringify({ ok: document.readyState === 'complete' });
    }
    return JSON.stringify({ error: 'E_TARGET_NOT_FOUND', message: '未知 wait 条件' });
  }
`;
