/*
 * GoRide rider shell: drives the bottom sheet (mobile) / side panel (desktop)
 * on the map-first passenger screen. Presentation only — search, booking,
 * GPS and ride logic stay in city-search.js, app.js and local-features.js.
 *
 * Sheet states: idle (closed) → place (destination details) → booking
 * (pickup and ride form). An active trip card shows in any state.
 */
(() => {
  const $ = id => document.getElementById(id);
  const map = document.querySelector('.city-map');
  const sheet = $('rideSheet');
  const place = $('cityPlace');
  const booking = $('bookingPanel');
  const trip = $('passengerActiveRide');
  if (!map || !sheet || !place || !booking) return;

  let state = 'idle';

  function syncVisibility() {
    const hasTrip = Boolean(trip && !trip.hidden && trip.textContent.trim());
    booking.hidden = state !== 'booking';
    if (state === 'booking') place.hidden = true;
    sheet.dataset.state = state;
    sheet.hidden = state === 'idle' && !hasTrip;
    document.body.classList.toggle('sheet-open', !sheet.hidden);
    measure();
  }

  function setState(next) {
    if (state === next) return;
    state = next;
    syncVisibility();
    sheet.querySelector('.sheet-body').scrollTop = 0;
    if (state === 'booking') booking.querySelector('.booking-fields').scrollTop = 0;
  }

  // The map controls, wordmark and credits sit just above the sheet on phones.
  function measure() {
    const desktop = window.matchMedia('(min-width: 900px)').matches;
    const height = sheet.hidden || desktop ? 0 : Math.round(sheet.getBoundingClientRect().height);
    map.style.setProperty('--sheet-h', height + 'px');
    document.documentElement.style.setProperty('--gr-sheet-h', height + 'px');
  }

  function openBooking() {
    setState('booking');
  }

  function focusMapAction() {
    // Focusing the search field reopens its dropdown and hides the shortcuts.
    const plan = $('planRide');
    (plan.getClientRects().length ? plan : $('mapDirections')).focus({ preventScroll: true });
  }

  function closePlace() {
    place.hidden = true;
    const query = $('cityQuery');
    if (query) query.value = '';
    window.dispatchEvent(new Event('goride:place-cleared'));
    setState('idle');
    focusMapAction();
  }

  // Map shortcuts use the same booking and history paths as the main menu.
  $('planRide').addEventListener('click', () => $('mapDirections').click());
  $('quickHistory').addEventListener('click', () => $('viewHistoryBtn').click());

  const body = sheet.querySelector('.sheet-body');
  const chatButton = $('tripChat');
  function showDetails() {
    if (!chatButton.dataset.showingChat) return;
    delete chatButton.dataset.showingChat;
    chatButton.querySelector('span').textContent = 'Chat';
    chatButton.querySelector('use').setAttribute('href', '#i-chat');
  }
  chatButton.addEventListener('click', () => {
    if (chatButton.dataset.showingChat) {
      body.scrollTop = 0;
      showDetails();
      return;
    }
    trip.querySelector('.goride-chat-panel input')?.focus({ preventScroll: true });
    body.scrollTop = body.scrollHeight;
    if (body.scrollTop > 0) {
      chatButton.dataset.showingChat = 'true';
      chatButton.querySelector('span').textContent = 'Trip info';
      chatButton.querySelector('use').setAttribute('href', '#i-route');
    }
  });
  body.addEventListener('scroll', () => {
    if (body.scrollTop + body.clientHeight < body.scrollHeight - 2 || !body.scrollTop) showDetails();
  }, { passive: true });

  booking.querySelectorAll('[data-options]').forEach(button => {
    button.addEventListener('click', () => $(button.dataset.options).showModal());
  });

  function reflectOptions() {
    const note = Boolean($('pickupNote').value.trim());
    $('noteAction').classList.toggle('selected', note);
    $('noteAction').querySelector('span').textContent = note ? 'Note added' : 'Add note';
    $('pinAction').querySelector('span').textContent = $('verifyPickup').checked ? 'PIN on' : 'Pickup PIN';
    const preferences = ['preferFemaleDriver', 'quietRide', 'chatOnly'].some(id => $(id).checked);
    $('preferenceAction').classList.toggle('selected', preferences);
    const payment = $('paymentMethod').value === 'Cash' ? 'Cash' : 'Digital';
    $('paymentAction').querySelector('span').textContent = payment;
    $('paymentAction').setAttribute('aria-label', 'Payment, ' + payment);
  }
  for (const id of ['pickupNote', 'verifyPickup', 'preferFemaleDriver', 'quietRide', 'chatOnly']) {
    $(id).addEventListener('input', reflectOptions);
  }
  reflectOptions();

  // Capture phase: open the form before city-search.js / the map script move focus into it.
  document.addEventListener('click', event => {
    if (event.target.closest('#cityRide, #mapDirections')) openBooking();
  }, true);
  $('cityRide')?.addEventListener('click', () => {
    requestAnimationFrame(() => $('pickup')?.focus({ preventScroll: true }));
  });
  $('mapDirections')?.addEventListener('click', () => {
    requestAnimationFrame(() => {
      const pickup = $('pickup');
      const destination = $('destination');
      (pickup && pickup.value.trim() && destination && !destination.value.trim() ? destination : pickup)?.focus({ preventScroll: true });
    });
  });
  $('placeClose')?.addEventListener('click', closePlace);
  $('bookingBack')?.addEventListener('click', () => {
    const hasPlace = Boolean($('cityName')?.textContent.trim()) && $('destination')?.value.trim() === $('cityName').textContent.trim();
    if (hasPlace) {
      place.hidden = false;
      setState('place');
      $('cityRide')?.focus({ preventScroll: true });
    } else {
      setState('idle');
      focusMapAction();
    }
  });
  sheet.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (state === 'booking') $('bookingBack')?.click();
    else if (state === 'place') closePlace();
  });

  // city-search.js shows and hides the place card directly; follow it.
  new MutationObserver(() => {
    if (!place.hidden && state !== 'place') setState('place');
    else if (place.hidden && state === 'place') setState('idle');
  }).observe(place, { attributes: true, attributeFilter: ['hidden'] });

  // app.js fills and toggles the active trip card.
  if (trip) new MutationObserver(syncVisibility).observe(trip, { attributes: true, attributeFilter: ['hidden'], childList: true });

  // A voice or assistant draft that fills the form brings the booking form forward.
  window.addEventListener('goride:route-preview', () => { if (state === 'idle') openBooking(); });
  $('destination')?.addEventListener('input', () => { if (state === 'idle' && $('destination').value.trim()) openBooking(); });

  // Keep the menu button's expanded state in step with the shared menu.
  const menu = $('settingsMenu');
  const mapMenu = $('mapMenu');
  if (menu && mapMenu) {
    new MutationObserver(() => mapMenu.setAttribute('aria-expanded', String(!menu.hidden))).observe(menu, { attributes: true, attributeFilter: ['hidden'] });
  }

  if ('ResizeObserver' in window) new ResizeObserver(measure).observe(sheet);
  window.addEventListener('resize', measure);
  window.addEventListener('scroll', () => {
    document.body.classList.toggle('map-scrolled', window.scrollY > map.offsetHeight * 0.5);
  }, { passive: true });

  /* ----------------------------------------------- booking form controls */
  // The ride cards and payment control drive the original <select> elements,
  // so app.js, the voice assistant and the booking assistant keep working unchanged.
  const vehicleSelect = $('vehicleType');
  const paymentSelect = $('paymentMethod');
  const rideRadios = [...document.querySelectorAll('input[name="rideOption"]')];
  const payRadios = [...document.querySelectorAll('input[name="payOption"]')];
  const money = value => (window.GoRide?.money ? window.GoRide.money(value) : 'NPR ' + Math.round(value));

  function syncControls() {
    reflectOptions();
    if (vehicleSelect) rideRadios.forEach(radio => { radio.checked = radio.value === vehicleSelect.value; });
    if (paymentSelect) payRadios.forEach(radio => { radio.checked = radio.value === paymentSelect.value; });
    if (window.GoRide?.estimateFare) {
      document.querySelectorAll('[data-fare-for]').forEach(node => {
        const amount = window.GoRide.estimateFare(node.dataset.fareFor);
        node.textContent = amount == null ? '—' : money(amount);
      });
    }
    const meta = $('tripMeta');
    if (meta && vehicleSelect && paymentSelect) {
      const ride = vehicleSelect.value === 'Auto' ? 'Auto' : vehicleSelect.value;
      meta.textContent = `${ride} · ${paymentSelect.value === 'Cash' ? 'Cash' : 'Digital'}`;
    }
  }
  rideRadios.forEach(radio => radio.addEventListener('change', () => {
    if (!radio.checked || !vehicleSelect) return;
    vehicleSelect.value = radio.value;
    vehicleSelect.dispatchEvent(new Event('change', { bubbles: true }));
    syncControls();
  }));
  payRadios.forEach(radio => radio.addEventListener('change', () => {
    if (!radio.checked || !paymentSelect) return;
    paymentSelect.value = radio.value;
    paymentSelect.dispatchEvent(new Event('change', { bubbles: true }));
    $('paymentDialog').close();
    syncControls();
  }));
  vehicleSelect?.addEventListener('change', syncControls);
  window.addEventListener('goride:fare-updated', syncControls);
  window.addEventListener('goride:location-updated', syncControls);

  // After a successful request, show the live trip card instead of the form.
  const status = $('rideStatus');
  if (status) new MutationObserver(() => {
    if (status.classList.contains('success') && state === 'booking') {
      setTimeout(() => {
        if (state === 'booking' && status.classList.contains('success') && trip && !trip.hidden) {
          place.hidden = true;
          setState('idle');
        }
      }, 1000);
    }
  }).observe(status, { attributes: true, attributeFilter: ['class'] });
  const originalOpenBooking = openBooking;
  openBooking = () => {
    if (status && status.classList.contains('success')) { status.className = 'status-box'; status.textContent = ''; }
    originalOpenBooking();
    syncControls();
  };

  // Place card: distance from you and the cheapest fare, once GPS is known.
  window.addEventListener('goride:place-selected', event => {
    const meta = $('placeMeta');
    const spot = event.detail;
    const here = window.gorideCurrentLocation;
    if (!meta || !spot) return;
    if (here && window.GoRide?.distanceKm) {
      const km = window.GoRide.distanceKm(here, spot);
      const bike = window.GoRide.estimateFare('Bike', here, spot);
      if (bike == null) {
        meta.textContent = 'Choose a pickup different from this destination.';
        return;
      }
      meta.replaceChildren(`${km.toFixed(1)} km direct · Bike `, Object.assign(document.createElement('b'), { textContent: money(bike) }));
    } else {
      meta.textContent = "Choose your pickup next. You'll see the fare before you confirm.";
    }
  });

  /* ------------------------------------------------------ driver layout */
  // local-features.js adds the live driver map beside the request list; show it in the side column.
  const side = document.querySelector('.driver-side');
  const driverMap = document.querySelector('#driverView .goride-map-panel');
  if (side && driverMap) side.prepend(driverMap);

  /* ------------------------------------------ passenger / driver switch */
  // A light-switch style toggle on the side of the page. Accounts with both
  // views (admins) switch directly; passenger-only and driver-only accounts
  // are told what the other mode needs, because the server keeps booking for
  // passengers and availability for drivers.
  const modeSwitch = $('modeSwitch');
  const modePopover = $('modePopover');
  let modeTarget = null;
  const currentMode = () => ($('driverView')?.classList.contains('active') ? 'driver' : 'passenger');
  function syncMode() {
    if (!modeSwitch) return;
    const mode = currentMode();
    modeSwitch.setAttribute('aria-checked', String(mode === 'driver'));
    modeSwitch.dataset.mode = mode;
    const label = $('modeSwitchLabel');
    if (label) label.textContent = mode === 'driver' ? 'Driver' : 'Passenger';
  }
  function closeModePopover() {
    if (!modePopover || modePopover.hidden) return;
    modePopover.hidden = true;
    modeSwitch?.focus({ preventScroll: true });
  }
  modeSwitch?.addEventListener('click', event => {
    event.stopPropagation();
    const target = currentMode() === 'driver' ? 'passenger' : 'driver';
    const tab = document.querySelector(`.role-tab[data-view="${target}"]`);
    if (tab && !tab.hidden) {
      if (modePopover) modePopover.hidden = true;
      tab.click();
      return;
    }
    if (!window.GoRide?.getSession()) { location.href = '/auth.html'; return; }
    modeTarget = target;
    $('modePopoverTitle').textContent = target === 'driver' ? 'Drive with GoRiDE' : 'Passenger mode needs a passenger account';
    $('modePopoverText').textContent = target === 'driver'
      ? 'Apply with this same account. GoRiDE reviews your licence and vehicle before you can go online, and you can still book rides.'
      : "You're signed in as a driver. Use a passenger account to book rides.";
    $('modePopoverGo').textContent = target === 'driver' ? 'Apply to drive' : 'Create a passenger account';
    modeSwitch.classList.remove('nudge');
    void modeSwitch.offsetWidth;
    modeSwitch.classList.add('nudge');
    modePopover.hidden = false;
    $('modePopoverGo').focus({ preventScroll: true });
  });
  $('modePopoverClose')?.addEventListener('click', closeModePopover);
  $('modePopoverGo')?.addEventListener('click', async () => {
    const go = $('modePopoverGo');
    go.disabled = true;
    if (modeTarget === 'driver') {
      // Same account becomes a driver applicant, then the application form opens.
      // (Signing out and back in with the same email used to reopen the passenger account: a loop.)
      try {
        await window.GoRide.api('/api/account/become-driver', { method: 'POST', body: {} });
        location.replace('/?apply=driver');
      } catch (error) {
        go.disabled = false;
        $('modePopoverText').textContent = error.message || 'Could not start your driver application. Please try again.';
      }
      return;
    }
    try {
      // Sign out first, otherwise the sign-in page sends a signed-in user straight back.
      const response = await fetch('/api/auth/neon/sign-out', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (!response.ok) throw new Error('sign-out failed');
      location.replace(`/auth.html?role=${modeTarget === 'driver' ? 'driver' : 'passenger'}`);
    } catch {
      go.disabled = false;
      $('modePopoverText').textContent = 'Could not sign out just now. Please try again, or sign out from the menu.';
    }
  });
  modePopover?.addEventListener('click', event => event.stopPropagation());
  document.addEventListener('click', () => { if (modePopover && !modePopover.hidden) modePopover.hidden = true; });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') closeModePopover(); });
  // Arriving from "Apply to drive": open the driver dashboard and the application form.
  if (new URLSearchParams(location.search).get('apply') === 'driver') {
    window.addEventListener('goride:authenticated', event => {
      if (event.detail?.role !== 'driver') return;
      history.replaceState(null, '', location.pathname);
      setTimeout(() => {
        document.querySelector('.role-tab[data-view="driver"]')?.click();
        $('driverApply')?.click();
      }, 700);
    });
  }
  ['passengerView', 'driverView'].forEach(id => {
    const view = $(id);
    if (view) new MutationObserver(syncMode).observe(view, { attributes: true, attributeFilter: ['class'] });
  });
  syncMode();

  /* ---------------------------------------------- driver document formats */
  // Live formatting and plain-language errors for the licence and number plate.
  // The server enforces the same rules and stores the canonical form.
  const DOCS = {
    licence: {
      format(value) {
        // Always regroup from the digits: 01-02-03456789.
        const digits = value.replace(/\D/g, '').slice(0, 14);
        return [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4)].filter(Boolean).join('-');
      },
      test: value => /^\d{2,4}[-\s]?\d{1,3}[-\s]?\d{5,8}$/.test(value),
      message: 'Licence number should look like 01-02-03456789.'
    },
    plate: {
      format: value => value.toUpperCase().replace(/[^A-Z0-9\s-]/g, '').replace(/[\s-]+/g, ' ').replace(/([A-Z])(\d)/g, '$1 $2').replace(/(\d)([A-Z])/g, '$1 $2').replace(/^ /, '').slice(0, 20),
      test: value => /^[A-Z]{2,3}[\s-]?\d{1,2}[\s-]?[A-Z]{1,3}[\s-]?\d{3,4}([\s-]?\d{1,3})?$/i.test(value.trim()),
      message: 'Number plate should look like KO 1 PA 1234.'
    }
  };
  const docChecks = [];
  document.querySelectorAll('[data-doc]').forEach(input => {
    const rule = DOCS[input.dataset.doc];
    const hint = $(input.getAttribute('aria-describedby'));
    const original = hint ? hint.textContent : '';
    const check = show => {
      const value = input.value.trim();
      const ok = !value || rule.test(value);
      input.setCustomValidity(ok ? '' : rule.message);
      input.setAttribute('aria-invalid', String(!ok && show));
      if (hint) { hint.textContent = !ok && show ? rule.message : original; hint.classList.toggle('is-error', !ok && show); }
    };
    input.addEventListener('input', () => {
      const end = input.selectionEnd === input.value.length;
      const next = rule.format(input.value);
      if (next !== input.value) { input.value = next; if (end) input.setSelectionRange(next.length, next.length); }
      check(input.getAttribute('aria-invalid') === 'true');
    });
    input.addEventListener('blur', () => { input.value = input.value.trim(); check(true); });
    docChecks.push(check);
  });
  // Values set by the app (prefill, reset) fire no input event, so re-check right before the browser validates.
  const applicationForm = $('applicationForm');
  applicationForm?.addEventListener('click', event => {
    if (event.target.closest('button[type="submit"]')) docChecks.forEach(check => check(true));
  }, true);
  applicationForm?.addEventListener('reset', () => setTimeout(() => docChecks.forEach(check => check(false)), 0));

  // map-tools.js opens the booking form after a map pick and reads the sheet state.
  window.GoRideSheet = { openBooking: () => openBooking(), setState, state: () => state, measure };

  syncControls();
  syncVisibility();
})();
