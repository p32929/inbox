// Inbox page script: moves between addresses, messages, Starred and actions without reloading the page.
// It reads the same JSON API as the rest of the site. Text from the server goes through esc() before it is put on the page.
// Without this script the links and forms still work as normal page loads.
(function () {
  'use strict';
  var app = document.querySelector('.app');
  if (!app) return; // the login page has no app
  var side = app.querySelector('.side'), listPane = app.querySelector('.list-pane'), readerPane = app.querySelector('.reader-pane');
  var state = { to: '', starred: false, id: '' }; // what is on screen now
  var ibs = [], starredList = []; // addresses and starred messages, as last loaded
  var seq = 0; // each navigation takes a number; answers to older ones are dropped
  var STAR = 'M12 2.8l2.8 5.7 6.3.9-4.6 4.4 1.1 6.2L12 17.3l-5.6 2.9 1.1-6.2-4.6-4.4 6.3-.9z';

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }
  function ico(d, cls, fill) { return '<svg class="ico ' + (cls || '') + '" viewBox="0 0 24 24" fill="' + (fill || 'none') + '" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>'; }
  var I = {
    mail: ico('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>'),
    back: ico('<path d="M19 12H5M12 19l-7-7 7-7"/>'),
    trash: ico('<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>'),
    clip: ico('<path d="M21.4 11.1l-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5"/>'),
    file: ico('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>'),
    more: ico('<circle cx="12" cy="5" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="12" cy="19" r="1.6"/>')
  };
  var starIco = function (on) { return ico('<path d="' + STAR + '"/>', '', on ? 'currentColor' : 'none'); };
  var avatarBg = function (s) { return 'hsl(' + (Array.from(s).reduce(function (h, c) { return h + c.charCodeAt(0); }, 0) % 360) + ' 60% 42%)'; };

  // JSON API call. A 401 means the login ended: go to the login page.
  function api(path, body) {
    var opt = { credentials: 'same-origin' };
    if (body !== undefined) { opt.method = 'POST'; opt.headers = { 'Content-Type': 'application/json' }; opt.body = JSON.stringify(body); }
    return fetch(path, opt).then(function (r) {
      if (r.status === 401) { location.href = '/'; return new Promise(function () {}); }
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) { var e = new Error(j.error || 'Request failed (' + r.status + ')'); e.status = r.status; throw e; }
        return j;
      });
    });
  }

  // URLs look like the server's: /?to=ADDRESS, /?starred=1, and &id=MESSAGE on top of either.
  function fromUrl(href) {
    var p = new URL(href, location.href).searchParams;
    return { to: (p.get('to') || '').toLowerCase(), starred: p.get('starred') === '1', id: p.get('id') || '', images: p.get('images') === '1' };
  }
  function toUrl(s) {
    var q = [];
    if (s.starred) q.push('starred=1'); else if (s.to) q.push('to=' + encodeURIComponent(s.to));
    if (s.id) q.push('id=' + encodeURIComponent(s.id));
    if (s.id && s.images) q.push('images=1');
    return '/' + (q.length ? '?' + q.join('&') : '');
  }

  // Load one view and paint it. mode: 'push' (new history entry), 'replace', or 'none' (already there, or the back button).
  function show(href, mode) {
    var s = fromUrl(href), my = ++seq;
    if (mode === 'push' && href !== location.pathname + location.search) history.pushState(null, '', href);
    else if (mode === 'replace') history.replaceState(null, '', href);
    var menu = document.getElementById('menu'); if (menu) menu.checked = false; // close the phone menu
    app.classList.add('loading');
    var openP = s.id ? api('/api/message/' + encodeURIComponent(s.id)).catch(function (e) { if (e.status === 404) return { missing: true }; throw e; }) : Promise.resolve(null);
    Promise.all([api('/api/inboxes'), api('/api/starred'), openP]).then(function (r) {
      if (my !== seq) return;
      var open = r[2] && !r[2].missing ? r[2] : null;
      if (open) s.to = open.to; // an open message keeps its address highlighted
      else if (!s.to && !s.starred && r[0].length) s.to = r[0][0].to; // open the newest address by default
      s.id = open ? open.id : '';
      ibs = r[0]; starredList = r[1]; state = s;
      var needList = !s.starred && s.to;
      return (needList ? api('/api/messages?to=' + encodeURIComponent(s.to) + '&limit=200') : Promise.resolve([])).then(function (items) {
        if (my !== seq) return;
        paint(s.starred ? starredList : items, open, !!(r[2] && r[2].missing));
      });
    }).catch(function (e) { if (my === seq) showError(e.message); });
  }

  function paint(items, open, missing) {
    app.classList.remove('loading');
    app.classList.toggle('is-open', !!open);
    side.querySelector('.side-nav').innerHTML = sideNav();
    listPane.innerHTML = listHtml(items, open ? open.id : '');
    readerPane.innerHTML = open ? readerHtml(open) : missing ? '<div class="empty-reader"><div><p class="m-0">No such message.</p></div></div>' : '<div class="empty-reader"><div>' + I.mail + '<p class="m-0">Select a message to read.</p></div></div>';
    readerPane.scrollTop = 0;
  }

  // Starred link and address links, with counts. Same markup as the server's side menu.
  function sideNav() {
    var s = state;
    return '<ul class="uk-nav uk-nav-default"><li' + (s.starred ? ' class="uk-active"' : '') + '><a href="/?starred=1"' + (s.starred ? ' aria-current="page"' : '') + '>' + starIco(true) + '<span class="txt">Starred</span><span class="uk-badge uk-badge-secondary">' + starredList.length + '</span></a></li></ul>' +
      '<div class="side-label">Addresses</div>' +
      (ibs.length ? '<ul class="uk-nav uk-nav-default">' + ibs.map(function (i) {
        var on = !s.starred && i.to === s.to;
        return '<li' + (on ? ' class="uk-active"' : '') + '><a href="' + esc('/?to=' + encodeURIComponent(i.to)) + '"' + (on ? ' aria-current="page"' : '') + '><span class="txt">' + esc(i.to) + '</span><span class="uk-badge uk-badge-secondary">' + i.count + '</span></a></li>';
      }).join('') + '</ul>' : '<p class="uk-text-meta m-0">No addresses yet.</p>');
  }

  function starBtn(id, on) {
    var label = on ? 'Unstar' : 'Star';
    return '<button class="uk-btn uk-btn-ghost uk-btn-icon uk-btn-sm star' + (on ? ' on' : '') + '" type="button" name="id" value="' + esc(id) + '" aria-label="' + label + ' message" title="' + label + '">' + starIco(!!on) + '</button>';
  }

  function listHtml(items, openId) {
    var s = state, starredMode = s.starred;
    if (!s.to && !starredMode) return '<div class="pane-head"><h2>Inbox</h2></div><div class="empty">No addresses yet. Mail sent to your addresses will show up here.</div>';
    var head = '<div class="pane-head"><h2>' + esc(starredMode ? 'Starred' : s.to) + '</h2><span class="uk-text-meta">' + plural(items.length, 'message') + '</span></div>';
    if (!items.length) return head + '<div class="empty">' + (starredMode ? 'No starred messages yet. Press the star on a message to add it here.' : 'No messages for ' + esc(s.to) + ' yet.') + '</div>';
    var rows = items.map(function (m) {
      var cur = m.id === openId;
      return '<li class="mrow' + (cur ? ' current' : '') + '"><div class="mcol"><input class="uk-checkbox" type="checkbox" name="ids" value="' + esc(m.id) + '" aria-label="Select message">' + starBtn(m.id, m.starred) + '</div>' +
        '<a class="mlink" href="' + esc(toUrl({ to: s.to, starred: starredMode, id: m.id })) + '"' + (cur ? ' aria-current="true"' : '') + '><div class="row-top"><span class="sender">' + esc(m.name || m.addr) + '</span><span class="row-right">' + clipBadge(m) + '<time class="time">' + esc(m.when) + '</time></span></div>' +
        '<div class="subj">' + esc(m.title || '(no subject)') + '</div><div class="prev">' + esc(m.preview) + '</div>' +
        (starredMode ? '<div class="addr-line">' + esc(m.to) + '</div>' : '') + '</a></li>';
    }).join('');
    return head + '<form method="post" action="/confirm" class="list-form"><div class="toolbar">' +
      '<label class="check-all"><input class="uk-checkbox" type="checkbox" name="all" value="1"><span>Select all</span></label>' +
      '<div class="sel-bar"><button class="uk-btn uk-btn-destructive uk-btn-sm" type="button" name="op" value="delete">Delete selected</button></div>' +
      (starredMode ? '' : '<button class="uk-btn uk-btn-secondary uk-btn-sm delete-all" type="button" name="op" value="all">Delete all</button>') +
      '</div><ul class="uk-list msgs">' + rows + '</ul></form>';
  }

  function clipBadge(m) { return m.clips ? '<span class="clip" title="' + esc(plural(m.clips, 'attachment')) + '">' + I.clip + '<span>' + m.clips + '</span></span>' : ''; }
  // Attachments under the mail: a card with a picture for images, a chip for other files. Same markup as the server draws.
  function attachHtml(list) {
    if (!list || !list.length) return '';
    return '<div class="atts"><div class="atts-head">' + I.clip + '<span>' + esc(plural(list.length, 'attachment')) + '</span></div><div class="att-list">' +
      list.map(function (a) {
        if (a.image) return '<a class="att att-img" href="' + esc(a.url) + '" download title="' + esc(a.name) + '"><span class="att-thumb"><img src="' + esc(a.thumb) + '" alt="" loading="lazy"></span><span class="att-name">' + esc(a.name) + '</span><span class="att-size">' + esc(a.sizeText) + '</span></a>';
        return '<a class="att" href="' + esc(a.url) + '" download title="' + esc(a.name) + '"><span class="att-ico">' + I.file + (a.ext ? '<span class="att-ext">' + esc(a.ext) + '</span>' : '') + '</span><span class="att-txt"><span class="att-name">' + esc(a.name) + '</span><span class="att-size">' + esc(a.sizeText) + '</span></span></a>';
      }).join('') + '</div></div>';
  }
  // The three-dot menu (Popover API, no script needed to open it). Same markup as the server draws.
  function moreBtn(id) {
    var u = '/api/message/' + encodeURIComponent(id);
    return '<button class="uk-btn uk-btn-ghost uk-btn-icon uk-btn-sm more-btn" type="button" popovertarget="more-menu" aria-label="More options" title="More options">' + I.more + '</button>' +
      '<div id="more-menu" popover class="more-menu"><a class="more-item" href="' + u + '/original" target="_blank" rel="noopener">Show original</a><a class="more-item" href="' + u + '/eml" download>Download message (.eml)</a></div>';
  }

  function readerHtml(m) {
    var s = state, name = m.name || m.addr, back = toUrl({ to: s.to, starred: s.starred });
    var frame = m.htmlUrl ? '<iframe class="mail-frame" title="Message" sandbox="allow-popups allow-popups-to-escape-sandbox allow-same-origin" referrerpolicy="no-referrer" src="' + esc(m.htmlUrl + (s.images ? '?images=1' : '')) + '"></iframe>' : '<div class="body">' + esc(m.body || '(empty message)') + '</div>';
    var imgs = m.htmlUrl && m.remote && !s.images ? '<div class="img-bar"><span>Images are hidden to protect your privacy.</span><a class="uk-btn uk-btn-secondary uk-btn-sm" href="' + esc(toUrl({ to: s.to, starred: s.starred, id: m.id, images: true })) + '">Show images</a></div>' : '';
    return '<article class="reader"><div class="reader-bar">' +
      '<a class="uk-btn uk-btn-ghost uk-btn-sm reader-back" href="' + esc(back) + '">' + I.back + '<span>Back</span></a><span class="sp"></span>' +
      starBtn(m.id, m.starred) +
      '<button class="uk-btn uk-btn-ghost uk-btn-icon uk-btn-sm reader-delete" type="button" aria-label="Delete message" title="Delete message">' + I.trash + '</button>' +
      moreBtn(m.id) + '</div>' +
      '<div class="reader-inner"><h1>' + esc(m.title || '(no subject)') + '</h1>' +
      '<div class="from"><span class="uk-avatar uk-avatar-rounded avatar" style="background:' + avatarBg(name) + '">' + esc(name.trim().charAt(0).toUpperCase() || '?') + '</span>' +
      '<div class="from-main"><div class="fline">' + (m.name ? '<span class="fname">' + esc(m.name) + '</span> <span class="fmeta">&lt;' + esc(m.addr) + '&gt;</span>' : '<span class="fname">' + esc(m.addr) + '</span>') + '</div><div class="fmeta">to ' + esc(m.to) + '</div></div>' +
      '<time class="fdate" title="' + esc(m.full) + '">' + esc(m.stamp) + '</time></div>' +
      imgs + frame + attachHtml(m.attachments) + '</div></article>';
  }

  // Small alerts placed under the pane heading (or the reader bar).
  function inlineAlert(host, cls, html) {
    document.querySelectorAll('.inline-alert').forEach(function (el) { el.remove(); });
    var ref = host.querySelector('.pane-head, .reader-bar');
    if (ref) ref.insertAdjacentHTML('afterend', '<div class="uk-alert uk-alert-destructive flash inline-alert' + (cls ? ' ' + cls : '') + '">' + html + '</div>');
    else host.insertAdjacentHTML('afterbegin', '<div class="uk-alert uk-alert-destructive flash inline-alert' + (cls ? ' ' + cls : '') + '">' + html + '</div>');
  }
  function showError(msg) {
    app.classList.remove('loading');
    inlineAlert(app.classList.contains('is-open') ? readerPane : listPane, '', '<p class="m-0">' + esc(msg) + '</p>');
  }

  // Delete: first a confirm bar, then the API call. `pending` holds what to delete.
  var pending = null;
  function askDelete(host, question, body) {
    pending = { body: body, host: host };
    inlineAlert(host, 'confirm-bar', '<p class="m-0">' + esc(question) + '</p><p class="uk-text-meta m-0 mt-2">This cannot be undone.</p>' +
      '<div class="actions mt-4"><button class="uk-btn uk-btn-destructive uk-btn-sm confirm-yes" type="button">Yes, delete</button>' +
      '<button class="uk-btn uk-btn-secondary uk-btn-sm confirm-no" type="button">Cancel</button></div>');
  }
  function clearPending() { pending = null; document.querySelectorAll('.confirm-bar').forEach(function (el) { el.remove(); }); }
  function runPending() {
    var p = pending; clearPending();
    if (!p) return;
    var isAll = !!p.body.to, ids = p.body.ids || [];
    api(isAll ? '/api/delete-all' : '/api/delete', p.body).then(function () {
      // If the open message was deleted, go to its list. Otherwise redraw the same view.
      var gone = isAll ? !!state.id : ids.indexOf(state.id) >= 0;
      if (gone) show(toUrl({ to: state.to, starred: state.starred }), 'replace');
      else show(toUrl(state), 'none');
    }).catch(function (e) { showError(e.message); });
  }
  function askDeleteAll() {
    var to = state.to, ib = ibs.find(function (i) { return i.to === to; });
    askDelete(listPane, 'Delete all ' + plural(ib ? ib.count : 0, 'message') + ' for ' + to + '?', { to: to });
  }
  function checkedIds() { return Array.prototype.map.call(listPane.querySelectorAll('input[name=ids]:checked'), function (i) { return i.value; }); }

  // Star or unstar: update the button and the Starred count in place.
  function toggleStar(btn) {
    var id = btn.value, on = !btn.classList.contains('on');
    api('/api/star', { id: id, starred: on }).then(function () {
      if (state.starred && !on) return show(toUrl(state), 'none'); // it left the Starred list
      app.querySelectorAll('button.star').forEach(function (b) { if (b.value === id) b.outerHTML = starBtn(id, on); });
      return Promise.all([api('/api/inboxes'), api('/api/starred')]).then(function (r) {
        ibs = r[0]; starredList = r[1];
        side.querySelector('.side-nav').innerHTML = sideNav();
      });
    }).catch(function (e) { showError(e.message); });
  }

  // The mail frame grows to fit its mail, so the reader scrolls and the attachments follow the text.
  // Same origin (allow-same-origin) but no scripts: this only reads the height.
  function fitFrame(frame) {
    var d; try { d = frame.contentDocument; } catch (e) { return; }
    if (!d || !d.documentElement || d.URL === 'about:blank') return; // the empty page before the mail loads
    frame.style.height = '0px'; // shrink first: a frame never reports less than its own height
    frame.style.height = Math.min(d.documentElement.scrollHeight + 4, 20000) + 'px';
  }
  function watchFrame(frame) {
    var d; try { d = frame.contentDocument; } catch (e) { return; }
    if (!d) return;
    fitFrame(frame);
    // Pictures load after the page: loads and errors inside the frame do not bubble, so listen in the capture phase.
    d.addEventListener('load', function () { fitFrame(frame); }, true);
    d.addEventListener('error', function () { fitFrame(frame); }, true);
  }
  // A new mail frame (or a reload with pictures) finishes loading: measure it again.
  document.addEventListener('load', function (e) { if (e.target.classList && e.target.classList.contains('mail-frame')) watchFrame(e.target); }, true);
  window.addEventListener('resize', function () { document.querySelectorAll('.mail-frame').forEach(fitFrame); });
  document.querySelectorAll('.mail-frame').forEach(watchFrame); // the frame on the first page load

  // One place for every click inside the app.
  app.addEventListener('click', function (e) {
    var a = e.target.closest('a[href]'), b = e.target.closest('button');
    if (a && a.getAttribute('href').indexOf('/?') === 0 && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
      e.preventDefault(); show(a.getAttribute('href'), 'push'); return;
    }
    if (!b) return;
    if (b.classList.contains('star')) { e.preventDefault(); toggleStar(b); return; }
    if (b.classList.contains('reader-delete')) { e.preventDefault(); askDelete(readerPane, 'Delete this message?', { ids: [state.id] }); return; }
    if (b.classList.contains('confirm-yes')) { e.preventDefault(); runPending(); return; }
    if (b.classList.contains('confirm-no')) { e.preventDefault(); clearPending(); return; }
    if (b.name === 'op' && b.form) {
      e.preventDefault();
      if (b.value === 'all') return askDeleteAll();
      var ids = checkedIds();
      if (!ids.length) return inlineAlert(listPane, '', '<p class="m-0">Nothing selected.</p>');
      askDelete(listPane, 'Delete ' + plural(ids.length, 'selected message') + '?', { ids: ids });
    }
  });
  // Select all ticks every row in the list.
  app.addEventListener('change', function (e) {
    if (e.target.name === 'all') listPane.querySelectorAll('input[name=ids]').forEach(function (i) { i.checked = e.target.checked; });
  });
  // Back and forward buttons: draw the view for the address bar.
  window.addEventListener('popstate', function () { show(location.href, 'none'); });
})();
