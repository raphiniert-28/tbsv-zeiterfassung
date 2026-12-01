/* TBSV Zeit- & Spesenerfassung – App-Logik */
(function () {
  'use strict';

  const CFG = window.TBSV_CONFIG || {};
  const API_URL = String(CFG.apiUrl || '').trim();
  const DEMO = !API_URL;
  const DEFAULT_CATS = ['Verbandsarbeit', 'Jugendarbeit', 'Breitensport', 'Leistungssport', 'ÖBSV', 'Landesmeisterschaften', 'Staatsmeisterschaften'];
  const MONTHS = ['Jän', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];

  const $ = (id) => document.getElementById(id);
  const store = {
    get(k, s) { try { return (s ? sessionStorage : localStorage).getItem(k) || ''; } catch (e) { return ''; } },
    set(k, v, s) { try { (s ? sessionStorage : localStorage).setItem(k, v); } catch (e) { /* privat */ } },
    del(k, s) { try { (s ? sessionStorage : localStorage).removeItem(k); } catch (e) { /* privat */ } }
  };

  // PIN: ohne „angemeldet bleiben“ nur bis die App/der Tab geschlossen wird (sessionStorage)
  const pinStore = {
    get() { return store.get('tbsv-pin', true) || (store.get('tbsv-remember') === '1' ? store.get('tbsv-pin') : ''); },
    set(pin, remember) {
      this.clear();
      if (remember) { store.set('tbsv-pin', pin); store.set('tbsv-remember', '1'); } else store.set('tbsv-pin', pin, true);
    },
    clear() { store.del('tbsv-pin'); store.del('tbsv-pin', true); store.del('tbsv-remember'); }
  };
  if (store.get('tbsv-pin') && store.get('tbsv-remember') !== '1') store.del('tbsv-pin'); // alte Versionen: dauerhaft gespeicherten PIN entfernen

  const state = {
    persons: [], entries: [], settings: { kmRate: 0.5 }, categories: DEFAULT_CATS.slice(),
    me: store.get('tbsv-me'), pin: pinStore.get(), adminPin: store.get('tbsv-admin', true),
    editing: null, shown: 0, loaded: false, busy: false
  };

  /* ---------------- Formatierung ---------------- */
  const nf = new Intl.NumberFormat('de-AT', { maximumFractionDigits: 2 });
  const nf1 = new Intl.NumberFormat('de-AT', { maximumFractionDigits: 1 });
  const eur = new Intl.NumberFormat('de-AT', { style: 'currency', currency: 'EUR' });
  const num = (v) => { const n = Number(v); return isFinite(n) ? n : 0; };
  const fmtH = (v) => nf.format(num(v)) + ' h';
  const fmtKm = (v) => nf1.format(num(v)) + ' km';
  const fmtEur = (v) => eur.format(num(v));
  const todayIso = () => { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  const pad = (n) => String(n).padStart(2, '0');
  const fmtDate = (iso) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    if (!m) return iso || '';
    const d = new Date(+m[1], +m[2] - 1, +m[3]);
    return d.toLocaleDateString('de-AT', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
  };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uuid = () => (window.crypto && crypto.randomUUID) ? crypto.randomUUID()
    : 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);

  const rate = () => num(state.settings.kmRate);
  const costOf = (e) => num(e.cash) + num(e.km) * rate();

  /* ---------------- Personen-Helfer ---------------- */
  const personByName = (n) => state.persons.find((p) => p.name === n);
  const activePersons = () => state.persons.filter((p) => p.active);
  const isAdminName = (n) => { const p = personByName(n); return !!p && p.role === 'admin'; };
  const meIsAdmin = () => isAdminName(state.me);
  const adminUnlocked = () => meIsAdmin() && !!state.adminPin;
  const canEdit = (e) => e.person === state.me || adminUnlocked();

  /* Zufällige Geräte-Kennung: Bei falschen PINs sperrt der Server nur dieses Gerät */
  let deviceId = store.get('tbsv-device');
  if (!deviceId) { deviceId = uuid(); store.set('tbsv-device', deviceId); }

  /* ---------------- Server-Verbindung ---------------- */
  async function api(action, payload) {
    const body = Object.assign({ action: action, pin: state.pin, actor: state.me, device: deviceId }, payload || {});
    if (adminUnlocked() || action === 'checkAdmin') body.adminPin = body.adminPin || state.adminPin;
    let data;
    if (DEMO) {
      data = demoApi(body);
    } else {
      let res;
      try {
        res = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), redirect: 'follow' });
      } catch (e) {
        throw Object.assign(new Error('Keine Verbindung zum Server. Bitte Internetverbindung prüfen.'), { code: 'NET' });
      }
      try { data = await res.json(); } catch (e) {
        throw Object.assign(new Error('Server-Antwort ungültig (' + res.status + '). Ist die Web-App-Adresse richtig?'), { code: 'BAD' });
      }
    }
    if (!data.ok) {
      if (data.code === 'ADMIN_PIN') { state.adminPin = ''; store.del('tbsv-admin', true); }
      throw Object.assign(new Error(data.error || 'Unbekannter Fehler'), { code: data.code });
    }
    return data;
  }

  /* Demo-Modus: gleiche Logik wie der Google-Server, aber lokal auf dem Gerät */
  function demoApi(req) {
    const KEY = 'tbsv-demo-db';
    let db;
    try { db = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { db = null; }
    if (!db) {
      db = { persons: ['Admin', 'Hans-Jürgen Schlechter', 'Martin Burtscher', 'Martin Heitz', 'Martin Unterlechner', 'Andreas Olbrich', 'Tanja Brüstle']
        .map((n, i) => ({ name: n, active: true, role: i === 0 ? 'admin' : '' })), entries: [], settings: { kmRate: 0.5 } };
    }
    const save = () => { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) { /* voll */ } };
    const fail = (m, c) => ({ ok: false, error: m, code: c || '' });
    if (req.pin !== '1234') return fail('PIN ist falsch.', 'PIN');
    const isAdmin = req.adminPin === '9876';
    const needAdmin = ['checkAdmin', 'addPerson', 'renamePerson', 'setPersonActive', 'setSettings'];
    if (needAdmin.indexOf(req.action) >= 0 && !isAdmin) return fail('Admin-PIN ist falsch.', 'ADMIN_PIN');
    const now = new Date().toISOString();
    switch (req.action) {
      case 'load': return { ok: true, persons: db.persons, entries: db.entries, settings: db.settings, categories: DEFAULT_CATS };
      case 'checkAdmin': return { ok: true };
      case 'saveEntry': {
        const e = Object.assign({}, req.entry);
        const p = db.persons.find((x) => x.name === e.person);
        if (!p || !p.active) return fail('Person ist nicht aktiv.');
        const i = db.entries.findIndex((x) => x.id === e.id);
        if (i >= 0) {
          if (!isAdmin && db.entries[i].person !== req.actor) return fail('Nur eigene Einträge können bearbeitet werden.');
          e.createdAt = db.entries[i].createdAt; e.updatedAt = now; db.entries[i] = e;
        } else {
          if (!isAdmin && e.person !== req.actor) return fail('Einträge können nur für die eigene Person angelegt werden.');
          e.createdAt = now; e.updatedAt = now; db.entries.push(e);
        }
        save(); return { ok: true, entry: e };
      }
      case 'deleteEntry': {
        const x = db.entries.find((y) => y.id === req.id);
        if (x && !isAdmin && x.person !== req.actor) return fail('Nur eigene Einträge können gelöscht werden.');
        db.entries = db.entries.filter((y) => y.id !== req.id); save(); return { ok: true, deleted: true };
      }
      case 'addPerson': {
        const n = String(req.name || '').replace(/\s+/g, ' ').trim();
        if (n.length < 2) return fail('Name muss mindestens 2 Zeichen haben.');
        if (db.persons.some((p) => p.name.toLowerCase() === n.toLowerCase())) return fail('„' + n + '“ gibt es schon.');
        db.persons.push({ name: n, active: true, role: '' }); save(); return { ok: true, persons: db.persons };
      }
      case 'renamePerson': {
        const n = String(req.newName || '').replace(/\s+/g, ' ').trim();
        if (n.length < 2) return fail('Name muss mindestens 2 Zeichen haben.');
        if (db.persons.some((p) => p.name.toLowerCase() === n.toLowerCase())) return fail('„' + n + '“ gibt es schon.');
        const p = db.persons.find((x) => x.name === req.oldName);
        if (!p) return fail('Person nicht gefunden.');
        if (p.role === 'admin') return fail('Der Admin kann nicht umbenannt werden.');
        p.name = n; db.entries.forEach((e) => { if (e.person === req.oldName) e.person = n; });
        save(); return { ok: true, persons: db.persons, entries: db.entries };
      }
      case 'setPersonActive': {
        const p = db.persons.find((x) => x.name === req.name);
        if (!p) return fail('Person nicht gefunden.');
        if (p.role === 'admin') return fail('Der Admin kann nicht deaktiviert werden.');
        p.active = !!req.active; save(); return { ok: true, persons: db.persons };
      }
      case 'setSettings': db.settings.kmRate = num(req.settings.kmRate); save(); return { ok: true, settings: db.settings };
      default: return fail('Unbekannte Aktion.');
    }
  }

  /* Zwischenspeicher der zuletzt geladenen Daten: App zeigt sie sofort an und aktualisiert im Hintergrund.
     Mit „angemeldet bleiben“ dauerhaft auf dem Gerät, sonst nur bis zum Schließen. */
  const dataCache = {
    key: 'tbsv-cache',
    save(d) {
      const json = JSON.stringify({ persons: d.persons, entries: d.entries, settings: d.settings, categories: d.categories });
      const keep = store.get('tbsv-remember') === '1';
      store.del(this.key, !keep);
      store.set(this.key, json, !keep);
    },
    read() { try { return JSON.parse(store.get(this.key, true) || store.get(this.key) || 'null'); } catch (e) { return null; } },
    clear() { store.del(this.key); store.del(this.key, true); }
  };

  /* ---------------- Laden & Start ---------------- */
  async function load(opts) {
    opts = opts || {};
    if (!state.pin) { showGate(); return; }
    $('refresh').classList.add('spinning');
    if (!state.loaded) { $('syncBanner').textContent = 'Daten werden geladen …'; $('syncBanner').hidden = false; }
    const t0 = Date.now();
    try {
      const d = await api('load');
      applyData(d);
      dataCache.save(d);
      state.loaded = true;
      $('syncBanner').hidden = true;
      if (!personByName(state.me) || !personByName(state.me).active) { showGate(true); return; }
      renderAll();
      if (opts.toast) toast('Daten aktualisiert (' + nf1.format((Date.now() - t0) / 1000) + ' s)');
    } catch (e) {
      if (e.code === 'PIN' || e.code === 'LOCKED') { state.pin = ''; pinStore.clear(); dataCache.clear(); showGate(false, e.code === 'PIN' ? 'Der Vorstands-PIN wurde geändert. Bitte den neuen PIN eingeben.' : e.message); return; }
      $('syncBanner').textContent = e.message + (state.loaded ? ' Angezeigt wird der zuletzt geladene Stand.' : '');
      $('syncBanner').hidden = false;
      if (!opts.silent) toast(e.message, true);
    } finally {
      $('refresh').classList.remove('spinning');
    }
  }

  function applyData(d) {
    if (d.persons) state.persons = d.persons;
    if (d.entries) state.entries = d.entries.map(normalizeEntry);
    if (d.settings) state.settings = d.settings;
    if (d.categories && d.categories.length) state.categories = d.categories;
  }
  function normalizeEntry(e) {
    return Object.assign({}, e, { hours: num(e.hours), km: num(e.km), oneway: num(e.oneway), cash: num(e.cash), roundtrip: String(e.roundtrip) === '1' ? '1' : '0' });
  }

  /* ---------------- Start-Dialog (PIN + Person) ---------------- */
  function showGate(personOnly, error) {
    $('gate').hidden = false;
    document.body.style.overflow = 'hidden';
    const sel = $('gatePerson');
    if (personOnly && state.pin) {
      $('gatePin').value = '';
      $('gatePin').closest('.field').hidden = true;
      fillPersonSelect(sel, activePersons(), state.me);
      sel.disabled = false;
      sel.closest('.field').hidden = false;
      $('gateHint').textContent = 'Wer bist du?';
      $('gateBtn').textContent = 'Los geht’s';
    } else {
      $('gatePin').value = '';
      $('gatePin').closest('.field').hidden = false;
      sel.disabled = true;
      sel.closest('.field').hidden = true;
      $('gateHint').textContent = 'Bitte mit dem Vorstands-PIN anmelden.';
      $('gateBtn').textContent = 'Weiter';
      setTimeout(() => $('gatePin').focus(), 50);
    }
    $('gateError').hidden = !error;
    $('gateError').textContent = error || '';
  }
  function hideGate() { $('gate').hidden = true; document.body.style.overflow = ''; }

  $('gateForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const sel = $('gatePerson');
    const btn = $('gateBtn');
    $('gateError').hidden = true;
    if (sel.disabled) {
      const pin = $('gatePin').value.trim();
      if (!pin) { $('gateError').textContent = 'Bitte PIN eingeben.'; $('gateError').hidden = false; return; }
      state.pin = pin;
      btn.disabled = true; btn.textContent = 'Prüfe …';
      try {
        const d = await api('load');
        applyData(d);
        pinStore.set(pin, $('gateRemember').checked);
        dataCache.save(d);
        $('gatePin').value = '';
        state.loaded = true;
        fillPersonSelect(sel, activePersons(), state.me);
        sel.disabled = false;
        sel.closest('.field').hidden = false;
        $('gateHint').textContent = 'Wer bist du?';
        $('gatePin').closest('.field').hidden = true;
        btn.textContent = 'Los geht’s';
        sel.focus();
      } catch (e) {
        state.pin = '';
        $('gateError').textContent = e.message; $('gateError').hidden = false;
        btn.textContent = 'Weiter';
      } finally { btn.disabled = false; }
      return;
    }
    setMe(sel.value);
    hideGate();
    renderAll();
  });

  function fillPersonSelect(sel, list, selected, extra) {
    sel.innerHTML = '';
    (extra || []).forEach((o) => sel.add(new Option(o[1], o[0])));
    list.forEach((p) => sel.add(new Option(p.name, p.name)));
    if (selected != null && Array.from(sel.options).some((o) => o.value === selected)) sel.value = selected;
  }

  function setMe(name) {
    if (state.me !== name) { state.adminPin = ''; store.del('tbsv-admin', true); }
    state.me = name;
    store.set('tbsv-me', name);
    if (state.editing) resetForm();
  }

  $('me').addEventListener('change', () => { setMe($('me').value); renderAll(); toast('Angemeldet als ' + state.me); });
  $('refresh').addEventListener('click', () => load({ toast: true }));
  $('logout').addEventListener('click', (ev) => {
    ev.preventDefault();
    ask({ title: 'PIN auf diesem Gerät zurücksetzen?', text: 'Beim nächsten Öffnen müssen Vorstands-PIN und Person neu eingegeben werden.', ok: 'Zurücksetzen', danger: true }).then((yes) => {
      if (!yes) return;
      pinStore.clear(); dataCache.clear(); store.del('tbsv-me');
      store.del('tbsv-admin', true);
      state.pin = state.me = state.adminPin = '';
      showGate();
    });
  });

  /* ---------------- Rendern ---------------- */
  function renderAll() {
    fillPersonSelect($('me'), activePersons(), state.me);
    $('me').value = state.me;
    renderFormMeta();
    renderFilters();
    renderStats();
    renderEntries();
    renderAdmin();
  }

  function renderFormMeta() {
    const cat = $('cat');
    if (cat.options.length !== state.categories.length) {
      const v = cat.value;
      cat.innerHTML = '';
      state.categories.forEach((c) => cat.add(new Option(c, c)));
      if (v) cat.value = v;
    }
    const admin = adminUnlocked();
    $('forPersonField').hidden = !admin;
    if (admin) {
      const cur = $('forPerson').value || state.me;
      fillPersonSelect($('forPerson'), activePersons(), cur);
    }
    $('formFor').textContent = admin ? 'Admin' : 'für ' + (state.me || '–');
  }

  /* ---------------- Formular ---------------- */
  const F = ['date', 'cat', 'note', 'start', 'end', 'hours', 'origin', 'destination', 'oneway', 'km', 'cash', 'receipt'];
  $('date').value = todayIso();

  function minutes(t) { const m = /^(\d{1,2}):(\d{2})/.exec(t || ''); return m ? (+m[1]) * 60 + (+m[2]) : null; }
  function recalcHours() {
    const a = minutes($('start').value), b = minutes($('end').value);
    if (a == null || b == null) return;
    const h = ((b - a + 1440) % 1440) / 60;
    $('hours').value = String(Math.round(h * 100) / 100);
  }
  $('start').addEventListener('change', recalcHours);
  $('end').addEventListener('change', recalcHours);

  const roundtrip = () => (document.querySelector('input[name="roundtrip"]:checked') || {}).value || '0';
  function setRoundtrip(v) { document.querySelectorAll('input[name="roundtrip"]').forEach((r) => { r.checked = r.value === String(v); }); }
  function recalcKm() {
    if ($('oneway').value === '') return;
    $('km').value = String(Math.round(num($('oneway').value) * (roundtrip() === '1' ? 2 : 1) * 10) / 10);
  }
  $('oneway').addEventListener('input', recalcKm);
  document.querySelectorAll('input[name="roundtrip"]').forEach((r) => r.addEventListener('change', recalcKm));

  function setRouteStatus(text, kind) {
    const s = $('routeStatus');
    s.textContent = text;
    s.className = 'hint span-2' + (kind ? ' is-' + kind : '');
  }
  ['origin', 'destination'].forEach((id) => $(id).addEventListener('input', () => {
    if ($('routeStatus').textContent) setRouteStatus('Strecke geändert – bitte erneut berechnen.');
  }));

  $('maps').addEventListener('click', () => {
    const a = $('origin').value.trim(), b = $('destination').value.trim();
    if (!a || !b) { setRouteStatus('Bitte Start- und Zielort eingeben.', 'error'); return; }
    window.open('https://www.google.com/maps/dir/?api=1&origin=' + encodeURIComponent(a) + '&destination=' + encodeURIComponent(b) + '&travelmode=driving', '_blank', 'noopener');
  });

  async function geocode(place) {
    const res = await fetch('https://photon.komoot.io/api/?limit=5&lang=de&q=' + encodeURIComponent(place), { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error('Ortsuche nicht erreichbar');
    const data = await res.json();
    if (!data.features || !data.features.length) throw new Error('Ort nicht gefunden: ' + place);
    const wanted = place.toLowerCase();
    const best = data.features.find((f) => { const p = f.properties || {}; return [p.name, p.city, p.street, p.state].some((v) => v && wanted.includes(String(v).toLowerCase())); }) || data.features[0];
    return best.geometry.coordinates;
  }
  let routeReq = 0;
  $('calculate').addEventListener('click', async () => {
    const a = $('origin').value.trim(), b = $('destination').value.trim(), btn = $('calculate');
    if (!a || !b) { setRouteStatus('Bitte Start- und Zielort eingeben.', 'error'); return; }
    const my = ++routeReq;
    btn.disabled = true;
    setRouteStatus('Strecke wird berechnet …');
    try {
      const [p, q] = await Promise.all([geocode(a), geocode(b)]);
      const res = await fetch('https://router.project-osrm.org/route/v1/driving/' + p[0] + ',' + p[1] + ';' + q[0] + ',' + q[1] + '?overview=false&alternatives=false');
      if (!res.ok) throw new Error('Routenserver nicht erreichbar');
      const r = await res.json();
      if (r.code !== 'Ok' || !r.routes || !r.routes.length) throw new Error('Keine befahrbare Route gefunden');
      if (my !== routeReq) return;
      const km = Math.round(r.routes[0].distance / 100) / 10;
      $('oneway').value = String(km);
      recalcKm();
      setRouteStatus('Berechnet: ' + fmtKm(km) + ' einfach · ' + fmtKm($('km').value) + ' gesamt. Bitte kurz prüfen.', 'ok');
    } catch (e) {
      const msg = e instanceof TypeError ? 'Kartendienst nicht erreichbar (keine Internetverbindung?)' : e.message;
      if (my === routeReq) setRouteStatus('Automatische Berechnung nicht möglich: ' + msg + '. Bitte Kilometer manuell eintragen.', 'error');
    } finally { if (my === routeReq) btn.disabled = false; }
  });

  // Zum Formular springen – und darin ganz nach oben (am PC ist das Formular eine eigene Scroll-Fläche)
  function goToForm() {
    const f = $('erfassen');
    const smooth = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    if (getComputedStyle(f).position === 'sticky') window.scrollTo({ top: 0, behavior: smooth });
    else f.scrollIntoView({ behavior: smooth, block: 'start' });
    f.scrollTo({ top: 0, behavior: smooth });
  }

  function formError(msg, fieldId) {
    const el = $('formError');
    F.forEach((id) => $(id).removeAttribute('aria-invalid'));
    if (!msg) { el.hidden = true; return; }
    el.textContent = msg; el.hidden = false;
    if (fieldId) { $(fieldId).setAttribute('aria-invalid', 'true'); $(fieldId).focus(); }
  }

  function resetForm() {
    state.editing = null;
    $('form').reset();
    $('date').value = todayIso();
    setRoundtrip('0');
    setRouteStatus('');
    formError('');
    $('save').textContent = 'Eintrag speichern';
    $('formTitle').textContent = 'Neuer Eintrag';
    $('cancel').hidden = true;
    renderFormMeta();
    document.querySelectorAll('.entry.is-editing').forEach((x) => x.classList.remove('is-editing'));
  }
  $('cancel').addEventListener('click', resetForm);

  $('form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (state.busy) return;
    const v = (id) => $(id).value.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v('date'))) return formError('Bitte ein gültiges Datum wählen.', 'date');
    if (!v('note')) return formError('Bitte Tätigkeit / Anlass angeben.', 'note');
    for (const id of ['hours', 'oneway', 'km', 'cash']) {
      if ($(id).validity && $(id).validity.badInput) return formError('Bitte eine gültige Zahl eingeben.', id);
      if (num($(id).value) < 0) return formError('Negative Werte sind nicht möglich.', id);
    }
    if (num(v('hours')) === 0 && num(v('km')) === 0 && num(v('cash')) === 0) {
      return formError('Bitte Stunden, Kilometer oder Barauslagen eintragen.', 'hours');
    }
    if (num(v('hours')) > 24) return formError('Mehr als 24 Stunden an einem Tag? Bitte prüfen.', 'hours');
    formError('');

    const person = adminUnlocked() ? $('forPerson').value : state.me;
    const entry = {
      id: state.editing || uuid(), person: person,
      date: v('date'), cat: $('cat').value, note: v('note'), start: v('start'), end: v('end'),
      hours: num(v('hours')), origin: v('origin'), destination: v('destination'),
      oneway: num(v('oneway')), roundtrip: roundtrip(), km: num(v('km')), cash: num(v('cash')), receipt: v('receipt')
    };
    state.busy = true;
    const btn = $('save'); const label = btn.textContent;
    btn.disabled = true; btn.textContent = 'Speichere …';
    try {
      const d = await api('saveEntry', { entry: entry });
      const saved = normalizeEntry(d.entry);
      const i = state.entries.findIndex((x) => x.id === saved.id);
      if (i >= 0) state.entries[i] = saved; else state.entries.push(saved);
      const wasEditing = !!state.editing;
      resetForm();
      renderStats(); renderEntries();
      toast(wasEditing ? 'Änderungen gespeichert' : 'Eintrag gespeichert');
    } catch (e) {
      formError(e.message);
      btn.textContent = label;
    } finally { state.busy = false; btn.disabled = false; if (btn.textContent === 'Speichere …') btn.textContent = label; }
  });

  function startEdit(e) {
    state.editing = e.id;
    F.forEach((k) => { $(k).value = e[k] == null ? '' : String(e[k]); });
    ['hours', 'oneway', 'km', 'cash'].forEach((k) => { if (!num(e[k])) $(k).value = ''; });
    setRoundtrip(e.roundtrip);
    if (adminUnlocked()) $('forPerson').value = e.person;
    $('formTitle').textContent = 'Eintrag bearbeiten';
    $('save').textContent = 'Änderungen speichern';
    $('cancel').hidden = false;
    formError(''); setRouteStatus('');
    document.querySelectorAll('.entry').forEach((x) => x.classList.toggle('is-editing', x.dataset.id === e.id));
    goToForm();
    setTimeout(() => $('note').focus({ preventScroll: true }), 350);
  }

  async function deleteEntry(e) {
    await ask({
      title: 'Eintrag endgültig löschen?',
      text: fmtDate(e.date) + ' · ' + e.person + ' · „' + e.note + '“. Das kann nicht rückgängig gemacht werden.',
      ok: 'Endgültig löschen', danger: true,
      action: async () => {
        await api('deleteEntry', { id: e.id });
        state.entries = state.entries.filter((x) => x.id !== e.id);
        if (state.editing === e.id) resetForm();
        renderStats(); renderEntries();
        toast('Eintrag gelöscht');
      }
    });
  }

  /* ---------------- Filter (Jahr / Quartal / Monat – Jahre ergeben sich automatisch) ---------------- */
  const MONTHS_LONG = ['Jänner', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
  // Jahresliste: ab FIRST_YEAR bis mindestens SHOW_UNTIL – danach wächst sie automatisch mit
  const FIRST_YEAR = 2026, SHOW_UNTIL = 2032;
  function yearSpan() {
    const now = new Date().getFullYear();
    const ys = state.entries.map((e) => +String(e.date).slice(0, 4)).filter((y) => y > 1999);
    return { min: Math.min.apply(null, ys.concat([FIRST_YEAR])), max: Math.max.apply(null, ys.concat([now, SHOW_UNTIL])) };
  }
  function renderFilters() {
    const fp = $('fPerson'), cur = fp.value || 'all';
    fillPersonSelect(fp, activePersons(), cur, [['all', 'Alle Personen']]);
    if (!fp.value) fp.value = 'all';
    const fc = $('fCat'), cc = fc.value;
    fc.innerHTML = '';
    fc.add(new Option('Alle Kategorien', ''));
    state.categories.forEach((c) => fc.add(new Option(c, c)));
    fc.value = cc;
    const fy = $('fYear'), cy = fy.value || String(new Date().getFullYear());
    const span = yearSpan();
    fy.innerHTML = '';
    for (let y = span.max; y >= span.min; y--) fy.add(new Option(String(y), String(y)));
    fy.add(new Option('Alle Jahre', 'all'));
    fy.value = Array.from(fy.options).some((o) => o.value === cy) ? cy : String(new Date().getFullYear());
    const fpd = $('fPeriod');
    if (!fpd.options.length) {
      fpd.add(new Option('Ganzes Jahr', ''));
      const qg = document.createElement('optgroup'); qg.label = 'Quartal';
      ['1. Quartal (Jän–Mär)', '2. Quartal (Apr–Jun)', '3. Quartal (Jul–Sep)', '4. Quartal (Okt–Dez)'].forEach((t, i) => qg.appendChild(new Option(t, 'q' + (i + 1))));
      const mg = document.createElement('optgroup'); mg.label = 'Monat';
      MONTHS_LONG.forEach((t, i) => mg.appendChild(new Option(t, 'm' + pad(i + 1))));
      fpd.append(qg, mg);
    }
    fpd.disabled = fy.value === 'all';
  }
  ['fPerson', 'fCat', 'fYear', 'fPeriod'].forEach((id) => $(id).addEventListener('change', () => {
    $('fPeriod').disabled = $('fYear').value === 'all';
    state.shown = pageSize(); renderStats(); renderEntries();
  }));
  document.querySelectorAll('input[name="metric"]').forEach((r) => r.addEventListener('change', renderCharts));

  function currentFilter() {
    const year = $('fYear').value || String(new Date().getFullYear());
    const period = year === 'all' ? '' : $('fPeriod').value;
    let from = '', to = '', label = 'Alle Jahre';
    if (year !== 'all') {
      let m1 = 1, m2 = 12;
      label = year;
      if (/^q\d$/.test(period)) { const q = +period[1]; m1 = q * 3 - 2; m2 = q * 3; label = q + '. Quartal ' + year; }
      if (/^m\d\d$/.test(period)) { m1 = m2 = +period.slice(1); label = MONTHS_LONG[m1 - 1] + ' ' + year; }
      from = year + '-' + pad(m1) + '-01'; to = year + '-' + pad(m2) + '-31';
    }
    return { person: $('fPerson').value || 'all', cat: $('fCat').value, year: year, period: period, from: from, to: to, label: label };
  }
  // Einträge deaktivierter Personen sind überall ausgeblendet (Statistik, Liste, Export)
  function isHiddenPerson(name) { const p = personByName(name); return !!p && !p.active; }
  function filtered(f) {
    return state.entries.filter((e) => !isHiddenPerson(e.person) &&
      (f.person === 'all' || e.person === f.person) &&
      (!f.cat || e.cat === f.cat) &&
      (!f.from || e.date >= f.from) && (!f.to || e.date <= f.to));
  }
  function sums(list) {
    return list.reduce((s, e) => { s.hours += num(e.hours); s.km += num(e.km); s.cash += num(e.cash); s.n++; return s; }, { hours: 0, km: 0, cash: 0, n: 0 });
  }

  /* ---------------- Statistik ---------------- */
  function renderStats() {
    const f = currentFilter();
    const data = filtered(f);
    const s = sums(data);
    const travel = s.km * rate();
    const tiles = [
      ['Arbeitsstunden', nf.format(s.hours)],
      ['Kilometer', nf1.format(s.km)],
      ['Fahrtkosten', fmtEur(travel)],
      ['Barauslagen', fmtEur(s.cash)],
      ['Gesamtkosten', fmtEur(s.cash + travel), true]
    ];
    $('kpis').innerHTML = tiles.map((t) => '<div class="kpi' + (t[2] ? ' kpi-total' : '') + '"><span>' + esc(t[0]) + '</span><strong title="' + esc(t[1]) + '">' + esc(t[1]) + '</strong></div>').join('');
    renderCharts();
    renderCatTable(data);
    $('exportRange').textContent = f.label;
  }

  function metric() { return (document.querySelector('input[name="metric"]:checked') || {}).value || 'hours'; }
  function metricVal(list, m) {
    if (m === 'km') return list.reduce((s, e) => s + num(e.km), 0);
    if (m === 'cost') return list.reduce((s, e) => s + costOf(e), 0);
    return list.reduce((s, e) => s + num(e.hours), 0);
  }
  const metricFmt = (m, v) => m === 'km' ? fmtKm(v) : m === 'cost' ? fmtEur(v) : fmtH(v);
  const metricName = { hours: 'Stunden', km: 'Kilometer', cost: 'Kosten' };

  function tipHtml(title, list) {
    const s = sums(list);
    return '<strong>' + esc(title) + '</strong>' + fmtH(s.hours) + ' · ' + fmtKm(s.km) + '<br>' +
      'Kosten ' + fmtEur(s.cash + s.km * rate()) + ' · ' + s.n + (s.n === 1 ? ' Eintrag' : ' Einträge');
  }

  function renderCharts() {
    tip.hidden = true;
    const f = currentFilter();
    const data = filtered(f);
    const m = metric();

    // Nach Person (nur bei „Alle Personen“)
    const showPerson = f.person === 'all';
    $('chartPersonWrap').hidden = !showPerson;
    if (showPerson) {
      const names = new Set(data.map((e) => e.person));
      const visible = state.persons.filter((p) => p.active && (p.role !== 'admin' || names.has(p.name))).map((p) => p.name);
      const items = visible.map((n) => { const l = data.filter((e) => e.person === n); return { label: n, value: metricVal(l, m), list: l }; });
      const rest = data.filter((e) => visible.indexOf(e.person) < 0);
      if (rest.length) items.push({ label: 'Sonstige', value: metricVal(rest, m), list: rest, last: true });
      $('chartPersonTitle').textContent = metricName[m] + ' nach Person';
      hbars($('chartPerson'), items, m);
    }
    // Nach Kategorie
    $('chartCatTitle').textContent = metricName[m] + ' nach Kategorie' + (showPerson ? '' : ' · ' + f.person);
    hbars($('chartCat'), state.categories.map((c) => { const l = data.filter((e) => e.cat === c); return { label: c, value: metricVal(l, m), list: l }; }), m);
    // Zeitverlauf: pro Jahr / Monat / Tag – je nach Auswahl
    const b = buckets(f, data);
    $('chartMonthTitle').textContent = metricName[m] + ' ' + b.title + (showPerson ? '' : ' · ' + f.person);
    columns($('chartMonth'), b.items.map((it) => Object.assign(it, { value: metricVal(it.list, m) })), m, b.title);
  }

  function hbars(el, items, m) {
    items.sort((a, b) => (a.last ? 1 : 0) - (b.last ? 1 : 0) || b.value - a.value || a.label.localeCompare(b.label, 'de'));
    const max = Math.max.apply(null, items.map((i) => i.value).concat([0]));
    if (!items.length) { el.innerHTML = '<p class="chart-empty">Keine Daten</p>'; return; }
    el.innerHTML = items.map((it, idx) => {
      const w = max > 0 ? Math.max(it.value / max * 100, it.value > 0 ? 1 : 0) : 0;
      return '<div class="hbar' + (it.value ? '' : ' is-zero') + '" tabindex="0" data-i="' + idx + '" aria-label="' + esc(it.label + ': ' + metricFmt(m, it.value)) + '">' +
        '<span class="hbar-name" title="' + esc(it.label) + '">' + esc(it.label) + '</span>' +
        '<span class="hbar-track"><span class="hbar-fill" style="width:' + w.toFixed(2) + '%"></span></span>' +
        '<span class="hbar-val">' + esc(metricFmt(m, it.value)) + '</span></div>';
    }).join('');
    el.querySelectorAll('.hbar').forEach((row) => {
      const it = items[+row.dataset.i];
      bindTip(row, () => tipHtml(it.label, it.list));
    });
  }

  function buckets(f, data) {
    const items = [];
    if (f.year === 'all') {
      const ys = data.map((e) => +e.date.slice(0, 4));
      const span = { min: Math.min.apply(null, ys.concat([FIRST_YEAR])), max: Math.max.apply(null, ys.concat([new Date().getFullYear()])) };
      for (let y = span.min; y <= span.max; y++) {
        items.push({ label: String(y), sub: '', title: 'Jahr ' + y, list: data.filter((e) => e.date.slice(0, 4) === String(y)) });
      }
      return { title: 'pro Jahr', items: items };
    }
    if (/^m\d\d$/.test(f.period)) {
      const y = +f.year, mo = +f.period.slice(1), days = new Date(y, mo, 0).getDate();
      for (let d = 1; d <= days; d++) {
        const key = f.year + '-' + pad(mo) + '-' + pad(d);
        items.push({ label: String(d), sub: '', title: d + '. ' + MONTHS_LONG[mo - 1] + ' ' + y, list: data.filter((e) => e.date === key), every: 5 });
      }
      return { title: 'pro Tag', items: items };
    }
    const m1 = +f.from.slice(5, 7), m2 = +f.to.slice(5, 7);
    for (let mo = m1; mo <= m2; mo++) {
      const key = f.year + '-' + pad(mo);
      items.push({ label: MONTHS[mo - 1], sub: mo === m1 ? f.year : '', title: MONTHS_LONG[mo - 1] + ' ' + f.year, list: data.filter((e) => e.date.slice(0, 7) === key) });
    }
    return { title: 'pro Monat', items: items };
  }

  function niceMax(v) {
    if (v <= 0) return 1;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    const n = v / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
  }

  function columns(el, items, m, title) {
    if (!items.length) { el.innerHTML = '<p class="chart-empty">Keine Daten</p>'; return; }
    const W = Math.max(280, Math.round(el.clientWidth || 640)), H = W < 520 ? 200 : 240, L = 44, R = 8, T = 10, B = 30;
    const iw = W - L - R, ih = H - T - B;
    const max = niceMax(Math.max.apply(null, items.map((i) => i.value)));
    const step = iw / items.length;
    const bw = Math.max(4, Math.min(36, step * 0.62));
    const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max);
    const tickFmt = (v) => m === 'cost' ? nf.format(Math.round(v)) + ' €' : nf.format(Math.round(v * 10) / 10);
    const every = items.length > 20 ? (W < 520 ? 5 : 3) : items.length > 12 ? 2 : 1;
    let svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(metricName[m] + ' ' + (title || '')) + '">';
    svg += '<g class="grid">' + ticks.map((t) => { const y = T + ih - t / max * ih; return '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y.toFixed(1) + '" y2="' + y.toFixed(1) + '"/>'; }).join('') + '</g>';
    svg += '<g class="axis">' + ticks.map((t) => { const y = T + ih - t / max * ih; return '<text x="' + (L - 6) + '" y="' + (y + 4).toFixed(1) + '" text-anchor="end">' + esc(tickFmt(t)) + '</text>'; }).join('');
    svg += items.map((it, i) => {
      if (i % every) return '';
      const x = L + step * i + step / 2;
      return '<text x="' + x.toFixed(1) + '" y="' + (H - 14) + '" text-anchor="middle">' + esc(it.label) + '</text>' +
        (it.sub ? '<text x="' + x.toFixed(1) + '" y="' + (H - 1) + '" text-anchor="middle">' + esc(it.sub) + '</text>' : '');
    }).join('') + '</g>';
    svg += items.map((it, i) => {
      const h = it.value > 0 ? Math.max(2, it.value / max * ih) : 0;
      const x = L + step * i + (step - bw) / 2;
      const y = T + ih - h;
      const r = Math.min(4, bw / 2, h);
      const path = h > 0 ? 'M' + x + ',' + (T + ih) + 'V' + (y + r) + 'Q' + x + ',' + y + ' ' + (x + r) + ',' + y + 'H' + (x + bw - r) + 'Q' + (x + bw) + ',' + y + ' ' + (x + bw) + ',' + (y + r) + 'V' + (T + ih) + 'Z' : '';
      return '<g class="col" tabindex="0" data-i="' + i + '" aria-label="' + esc(it.title + ': ' + metricFmt(m, it.value)) + '">' +
        '<rect class="hit" x="' + (L + step * i).toFixed(1) + '" y="' + T + '" width="' + step.toFixed(1) + '" height="' + ih + '"/>' +
        (path ? '<path class="bar" d="' + path + '"/>' : '') + '</g>';
    }).join('');
    svg += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + (T + ih) + '" y2="' + (T + ih) + '" stroke="#aebccb"/>';
    svg += '</svg>';
    el.innerHTML = svg;
    el.querySelectorAll('g.col').forEach((g) => { const it = items[+g.dataset.i]; bindTip(g, () => tipHtml(it.title, it.list)); });
  }

  function renderCatTable(data) {
    const rows = state.categories.map((c) => { const s = sums(data.filter((e) => e.cat === c)); return [c, s]; });
    const t = sums(data);
    const cells = (s) => '<td>' + nf.format(s.hours) + '</td><td>' + nf1.format(s.km) + '</td><td>' + fmtEur(s.km * rate()) + '</td><td>' + fmtEur(s.cash) + '</td><td>' + fmtEur(s.cash + s.km * rate()) + '</td>';
    $('catTable').innerHTML = '<thead><tr><th>Kategorie</th><th>Stunden</th><th>km</th><th>Fahrtkosten</th><th>Barauslagen</th><th>Gesamt</th></tr></thead><tbody>' +
      rows.map((r) => '<tr><td>' + esc(r[0]) + '</td>' + cells(r[1]) + '</tr>').join('') +
      '</tbody><tfoot><tr><td>Gesamt</td>' + cells(t) + '</tr></tfoot>';
  }

  /* Tooltip (Maus, Tastatur und Antippen) */
  const tip = $('tooltip');
  let tipTimer = 0;
  function placeTip(x, y) {
    const r = tip.getBoundingClientRect();
    let left = x + 14, top = y - r.height - 12;
    if (left + r.width > window.innerWidth - 8) left = x - r.width - 14;
    if (left < 8) left = 8;
    if (top < 8) top = y + 18;
    tip.style.left = left + 'px'; tip.style.top = top + 'px';
  }
  function bindTip(el, html) {
    const show = (x, y) => { clearTimeout(tipTimer); tip.innerHTML = html(); tip.hidden = false; placeTip(x, y); };
    el.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') show(e.clientX, e.clientY); });
    el.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' && !tip.hidden) placeTip(e.clientX, e.clientY); });
    el.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') tip.hidden = true; });
    el.addEventListener('pointerup', (e) => { if (e.pointerType !== 'mouse') { show(e.clientX, e.clientY); tipTimer = setTimeout(() => { tip.hidden = true; }, 3000); } });
    el.addEventListener('focus', () => { const r = el.getBoundingClientRect(); show(r.left + r.width / 2, r.top); });
    el.addEventListener('blur', () => { tip.hidden = true; });
  }
  window.addEventListener('scroll', () => {
    tip.hidden = true;
    document.querySelector('.topbar').classList.toggle('is-compact', window.scrollY > 40);
  }, { passive: true });
  let resizeTimer = 0, lastW = window.innerWidth;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (window.innerWidth !== lastW && state.loaded) { lastW = window.innerWidth; renderCharts(); } }, 200);
  });

  /* ---------------- Einträge ---------------- */
  function pageSize() { const v = $('pageSize').value; return v === 'all' ? Infinity : (+v || 10); }
  $('pageSize').value = store.get('tbsv-pagesize') || '10';
  $('pageSize').addEventListener('change', () => { store.set('tbsv-pagesize', $('pageSize').value); state.shown = pageSize(); renderEntries(); });

  function renderEntries() {
    if (state.loaded) dataCache.save(state);
    const f = currentFilter();
    const hidden = (e) => { const p = personByName(e.person); return p && !p.active; };
    const data = filtered(f).filter((e) => !hidden(e)).sort((a, b) => b.date.localeCompare(a.date) || String(b.createdAt).localeCompare(String(a.createdAt)));
    const ul = $('entries');
    $('entriesInfo').textContent = f.label + ' · ' + (f.person === 'all' ? 'alle Personen' : f.person) + (f.cat ? ' · ' + f.cat : '') + ' · ' + data.length + (data.length === 1 ? ' Eintrag' : ' Einträge');
    if (!data.length) {
      ul.innerHTML = '<li class="empty">Keine Einträge für ' + esc(f.label) + '.</li>';
      $('more').hidden = true;
      return;
    }
    if (!state.shown) state.shown = pageSize();
    const shown = data.slice(0, state.shown);
    const monthSums = {};
    data.forEach((e) => { const k = e.date.slice(0, 7); (monthSums[k] = monthSums[k] || []).push(e); });
    let lastMonth = '';
    ul.innerHTML = shown.map((e) => {
      let head = '';
      const mk = e.date.slice(0, 7);
      if (mk !== lastMonth) {
        lastMonth = mk;
        const s = sums(monthSums[mk]);
        head = '<li class="month-head"><span>' + esc(MONTHS_LONG[+mk.slice(5, 7) - 1] + ' ' + mk.slice(0, 4)) + '</span>' +
          '<span>' + s.n + (s.n === 1 ? ' Eintrag' : ' Einträge') + ' · ' + fmtH(s.hours) + (s.km ? ' · ' + fmtKm(s.km) : '') + '</span></li>';
      }
      const meta = [];
      if (num(e.hours)) meta.push('<span><b>' + fmtH(e.hours) + '</b>' + (e.start && e.end ? ' (' + esc(e.start) + '–' + esc(e.end) + ')' : '') + '</span>');
      if (num(e.km)) meta.push('<span><b>' + fmtKm(e.km) + '</b>' + (e.origin || e.destination ? ' ' + esc(e.origin || '?') + ' → ' + esc(e.destination || '?') + (e.roundtrip === '1' ? ' ↺' : '') : '') + '</span>');
      if (num(e.cash)) meta.push('<span><b>' + fmtEur(e.cash) + '</b> bar' + (e.receipt ? ' · ' + esc(e.receipt) : '') + '</span>');
      const actions = canEdit(e)
        ? '<div class="entry-actions"><button type="button" class="btn btn-ghost btn-sm" data-act="edit">Bearbeiten</button><button type="button" class="btn btn-danger btn-sm" data-act="del">Löschen</button></div>'
        : '';
      return head + '<li class="entry' + (state.editing === e.id ? ' is-editing' : '') + '" data-id="' + esc(e.id) + '">' +
        '<div class="entry-top"><span class="date">' + esc(fmtDate(e.date)) + '</span><span class="tag">' + esc(e.cat) + '</span><span>' + esc(e.person) + '</span></div>' +
        '<div class="entry-note">' + esc(e.note) + '</div>' +
        (meta.length ? '<div class="entry-meta">' + meta.join('') + '</div>' : '') + actions + '</li>';
    }).join('');
    const rest = data.length - shown.length;
    $('more').hidden = rest <= 0;
    $('more').textContent = 'Weitere ' + Math.min(rest, pageSize() === Infinity ? rest : pageSize()) + ' anzeigen (noch ' + rest + ')';
  }
  $('entries').addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-act]');
    if (!b || !b.closest('.entry')) return;
    const e = state.entries.find((x) => x.id === b.closest('.entry').dataset.id);
    if (!e) return;
    if (b.dataset.act === 'edit') startEdit(e); else deleteEntry(e);
  });
  $('more').addEventListener('click', () => { state.shown += pageSize(); renderEntries(); });

  /* ---------------- Verwaltung ---------------- */
  function renderAdmin() {
    const show = meIsAdmin();
    $('verwaltung').hidden = !show;
    $('navAdmin').hidden = !show;
    if (!show) return;
    const unlocked = adminUnlocked();
    $('adminUnlock').hidden = unlocked;
    $('adminBody').hidden = !unlocked;
    if (!unlocked) return;
    const counts = {};
    state.entries.forEach((e) => { counts[e.person] = (counts[e.person] || 0) + 1; });
    const pf = (document.querySelector('input[name="pfilter"]:checked') || {}).value || 'active';
    const list = state.persons.map((p, i) => ({ p: p, i: i }))
      .filter((x) => pf === 'all' || (pf === 'active' ? x.p.active : !x.p.active));
    $('people').innerHTML = list.length ? list.map((x) => {
      const p = x.p, admin = p.role === 'admin';
      return '<li class="person' + (p.active ? '' : ' is-inactive') + '" data-i="' + x.i + '">' +
        '<span class="person-name">' + esc(p.name) + '</span>' +
        (admin ? '<span class="badge">Admin</span>' : '') + (!p.active ? '<span class="badge">inaktiv</span>' : '') +
        '<span class="badge">' + (counts[p.name] || 0) + ' Einträge</span>' +
        (admin ? '' : '<button type="button" class="btn btn-ghost btn-sm" data-act="rename">Umbenennen</button>' +
          '<button type="button" class="btn btn-sm ' + (p.active ? 'btn-danger' : 'btn-tonal') + '" data-act="toggle">' + (p.active ? 'Deaktivieren' : 'Aktivieren') + '</button>') +
        '</li>';
    }).join('') : '<li class="people-empty">' + (pf === 'inactive' ? 'Keine inaktiven Personen.' : 'Keine Personen.') + '</li>';
    $('rate').value = String(rate());
  }
  document.querySelectorAll('input[name="pfilter"]').forEach((r) => r.addEventListener('change', renderAdmin));

  $('adminUnlock').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const pin = $('adminPin').value.trim();
    if (!pin) return;
    try {
      await api('checkAdmin', { adminPin: pin });
      state.adminPin = pin; store.set('tbsv-admin', pin, true);
      $('adminPin').value = '';
      renderAll();
      toast('Verwaltung entsperrt');
    } catch (e) { toast(e.message, true); }
  });
  $('adminLock').addEventListener('click', () => { state.adminPin = ''; store.del('tbsv-admin', true); renderAll(); });

  $('people').addEventListener('click', async (ev) => {
    const b = ev.target.closest('button[data-act]');
    if (!b) return;
    const p = state.persons[+b.closest('.person').dataset.i];
    if (!p) return;
    if (b.dataset.act === 'rename') {
      await ask({
        title: 'Person umbenennen', text: 'Alle bisherigen Einträge von „' + p.name + '“ werden mit umbenannt.',
        label: 'Neuer Name', value: p.name, ok: 'Umbenennen',
        action: async (n) => {
          if (!n || n.length < 2) throw new Error('Bitte einen Namen mit mindestens 2 Zeichen eingeben.');
          if (n === p.name) return;
          const d = await api('renamePerson', { oldName: p.name, newName: n });
          applyData(d);
          if (state.me === p.name) { state.me = n; store.set('tbsv-me', n); }
          renderAll();
          toast('Umbenannt in „' + n + '“');
        }
      });
      return;
    }
    if (p.active) {
      await ask({
        title: '„' + p.name + '“ deaktivieren?', text: 'Die Person und ihre Einträge sind danach in der App, in der Statistik und im Export nicht mehr enthalten. Die Daten bleiben gespeichert – nach dem Aktivieren ist alles wieder da.',
        ok: 'Deaktivieren', danger: true,
        action: async () => { applyData(await api('setPersonActive', { name: p.name, active: false })); renderAll(); toast('„' + p.name + '“ deaktiviert'); }
      });
    } else {
      try { applyData(await api('setPersonActive', { name: p.name, active: true })); renderAll(); toast('„' + p.name + '“ aktiviert'); } catch (e) { toast(e.message, true); }
    }
  });
  $('addPerson').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const n = $('newPerson').value.trim();
    if (!n) return;
    try {
      applyData(await api('addPerson', { name: n }));
      $('newPerson').value = '';
      renderAll();
      toast(n + ' hinzugefügt');
    } catch (e) { toast(e.message, true); }
  });
  $('rateForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      applyData(await api('setSettings', { settings: { kmRate: num($('rate').value) } }));
      renderAll();
      toast('Kilometersatz gespeichert');
    } catch (e) { toast(e.message, true); }
  });

  /* ---------------- Export: alle Personen, gewählter Zeitraum ---------------- */
  const EXPORT_HEAD = ['Datum', 'Person', 'Kategorie', 'Tätigkeit', 'Beginn', 'Ende', 'Stunden', 'Von', 'Nach', 'Einfache Strecke km', 'Retour', 'Kilometer gesamt', 'Barauslagen EUR', 'Beleg', 'Fahrtkosten EUR', 'Gesamtkosten EUR'];
  const EXPORT_WIDTHS = [12, 24, 22, 44, 8, 8, 9, 22, 22, 12, 8, 12, 14, 18, 14, 15];
  function exportTables() {
    const f = currentFilter();
    const all = filtered({ person: 'all', cat: '', from: f.from, to: f.to })
      .sort((a, b) => a.date.localeCompare(b.date) || String(a.createdAt).localeCompare(String(b.createdAt)));
    const r2 = (v) => Math.round(v * 100) / 100;
    const k = rate();
    const entryRow = (e) => [e.date, e.person, e.cat, e.note, e.start, e.end, num(e.hours), e.origin, e.destination, num(e.oneway), e.roundtrip === '1' ? 'Ja' : 'Nein', num(e.km), num(e.cash), e.receipt, r2(num(e.km) * k), r2(costOf(e))];
    const totalRow = (list) => { const s = sums(list); return ['GESAMT', '', '', s.n + (s.n === 1 ? ' Eintrag' : ' Einträge'), '', '', r2(s.hours), '', '', '', '', r2(s.km), r2(s.cash), '', r2(s.km * k), r2(s.cash + s.km * k)]; };
    const entrySheet = (list) => [EXPORT_HEAD].concat(list.map(entryRow), list.length ? [totalRow(list)] : []);
    const group = (title, keys, keyOf) => {
      const rows = [[title, 'Stunden', 'Kilometer', 'Fahrtkosten EUR', 'Barauslagen EUR', 'Gesamtkosten EUR', 'Einträge']];
      keys.forEach((key) => {
        const s = sums(all.filter((e) => keyOf(e) === key));
        rows.push([key, r2(s.hours), r2(s.km), r2(s.km * k), r2(s.cash), r2(s.cash + s.km * k), s.n]);
      });
      const t = sums(all);
      rows.push(['GESAMT', r2(t.hours), r2(t.km), r2(t.km * k), r2(t.cash), r2(t.cash + t.km * k), t.n]);
      return rows;
    };
    // Personen in der Reihenfolge der Personenliste; alle, die im Zeitraum Einträge haben
    const order = state.persons.map((p) => p.name);
    all.forEach((e) => { if (order.indexOf(e.person) < 0) order.push(e.person); });
    const people = order.filter((n) => all.some((e) => e.person === n));
    const months = Array.from(new Set(all.map((e) => e.date.slice(0, 7)))).sort();
    const pivot = [['Person (Stunden)'].concat(state.categories, ['Gesamt'])];
    people.forEach((n) => {
      const l = all.filter((e) => e.person === n);
      pivot.push([n].concat(state.categories.map((c) => r2(sums(l.filter((e) => e.cat === c)).hours)), [r2(sums(l).hours)]));
    });
    pivot.push(['GESAMT'].concat(state.categories.map((c) => r2(sums(all.filter((e) => e.cat === c)).hours)), [r2(sums(all).hours)]));
    return {
      label: f.label, all: all,
      allSheet: entrySheet(all),
      perPerson: people.map((n) => ({ name: n, rows: entrySheet(all.filter((e) => e.person === n)) })),
      byPerson: group('Person', people, (e) => e.person),
      byCat: group('Kategorie', state.categories, (e) => e.cat),
      byMonth: group('Monat', months, (e) => e.date.slice(0, 7)),
      pivot: pivot,
      info: [['Info', ''], ['Zeitraum', f.label], ['Exportiert am', new Date().toLocaleString('de-AT')], ['Exportiert von', state.me], ['Kilometersatz EUR/km', k], ['Anzahl Einträge', all.length], ['Umfang', 'Alle aktiven Personen mit Einträgen']]
    };
  }

  async function deliver(blob, filename) {
    const file = new File([blob], filename, { type: blob.type });
    const touch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    if (touch && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: filename }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
    }
    const a = document.createElement('a');
    const url = URL.createObjectURL(blob);
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast('Datei heruntergeladen');
  }
  const fileLabel = (label) => label.replace(/\./g, '').replace(/\s+/g, '_');

  $('exportXlsx').addEventListener('click', () => {
    const t = exportTables();
    if (!t.all.length) { toast('Keine Einträge für ' + t.label, true); return; }
    const last = (rows) => [0, rows.length - 1];
    const sheets = [{ name: 'Alle Personen', rows: t.allSheet, widths: EXPORT_WIDTHS, boldRows: last(t.allSheet) }]
      .concat(t.perPerson.map((p) => ({ name: p.name, rows: p.rows, widths: EXPORT_WIDTHS, boldRows: last(p.rows) })))
      .concat([
        { name: 'Nach Person', rows: t.byPerson, widths: [26, 11, 11, 15, 15, 16, 10], boldRows: last(t.byPerson) },
        { name: 'Nach Kategorie', rows: t.byCat, widths: [24, 11, 11, 15, 15, 16, 10], boldRows: last(t.byCat) },
        { name: 'Person x Kategorie', rows: t.pivot, widths: [26].concat(state.categories.map(() => 14), [11]), boldRows: last(t.pivot) },
        { name: 'Nach Monat', rows: t.byMonth, widths: [12, 11, 11, 15, 15, 16, 10], boldRows: last(t.byMonth) },
        { name: 'Info', rows: t.info, widths: [24, 34] }
      ]);
    deliver(window.XlsxLite.build(sheets), 'TBSV_Statistik_' + fileLabel(t.label) + '.xlsx');
  });

  $('exportCsv').addEventListener('click', () => {
    const t = exportTables();
    if (!t.all.length) { toast('Keine Einträge für ' + t.label, true); return; }
    const cell = (v) => typeof v === 'number' ? String(v).replace('.', ',') : '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const csv = '﻿' + t.allSheet.map((r) => r.map(cell).join(';')).join('\r\n');
    deliver(new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'TBSV_Eintraege_' + fileLabel(t.label) + '.csv');
  });

  /* ---------------- Dialog (statt Browser-Popups) ---------------- */
  let modalState = null;
  function ask(o) {
    return new Promise((resolve) => {
      modalState = { o: o, resolve: resolve };
      $('modalTitle').textContent = o.title;
      $('modalText').textContent = o.text || '';
      $('modalField').hidden = o.value === undefined;
      $('modalLabel').textContent = o.label || '';
      $('modalInput').value = o.value === undefined ? '' : o.value;
      $('modalError').hidden = true;
      $('modalOk').textContent = o.ok || 'OK';
      $('modalOk').className = 'btn ' + (o.danger ? 'btn-danger-solid' : 'btn-primary');
      $('modalOk').disabled = false;
      $('modal').hidden = false;
      setTimeout(() => (o.value === undefined ? $('modalCancel') : $('modalInput')).focus(), 30);
    });
  }
  function closeModal(result) {
    if (!modalState) return;
    $('modal').hidden = true;
    const r = modalState.resolve; modalState = null;
    r(result);
  }
  $('modalCancel').addEventListener('click', () => closeModal(false));
  $('modal').addEventListener('click', (ev) => { if (ev.target === $('modal')) closeModal(false); });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && modalState) closeModal(false); });
  $('modalForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!modalState) return;
    const val = $('modalInput').value.replace(/\s+/g, ' ').trim();
    const o = modalState.o;
    if (!o.action) { closeModal(o.value === undefined ? true : val); return; }
    $('modalOk').disabled = true;
    try {
      await o.action(val);
      closeModal(true);
    } catch (e) {
      $('modalError').textContent = e.message; $('modalError').hidden = false;
      $('modalOk').disabled = false;
    }
  });

  /* ---------------- Toast ---------------- */
  let toastTimer = 0;
  function toast(msg, err) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.toggle('is-error', !!err);
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, err ? 5000 : 2600);
  }

  /* ---------------- Start ---------------- */
  $('demoBanner').hidden = !DEMO;
  // Klick auf „Erfassen“: zum Formular springen und darin ganz nach oben (am PC scrollt das Formular eigenständig)
  document.querySelectorAll('a[href="#erfassen"]').forEach((a) => a.addEventListener('click', (ev) => { ev.preventDefault(); goToForm(); }));
  $('appVersion').textContent = 'Version ' + (window.TBSV_VERSION || '–');
  renderFormMeta();
  if (!state.pin) showGate();
  else {
    const cached = dataCache.read();
    if (cached && personByNameIn(cached, state.me)) { applyData(cached); state.loaded = true; renderAll(); }
    load({ silent: !!cached });
  }
  function personByNameIn(d, n) { return (d.persons || []).some((p) => p.name === n && p.active); }

  // Daten aktuell halten, wenn mehrere Personen gleichzeitig arbeiten
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state.pin && state.loaded) load({ silent: true }); });
  setInterval(() => { if (document.visibilityState === 'visible' && state.pin && state.loaded && !state.busy) load({ silent: true }); }, 120000);

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {}));
  }
})();
