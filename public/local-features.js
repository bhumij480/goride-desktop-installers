/* GoRide live maps. Sign-in is handled by Neon Auth; app.js owns the session. */
(() => {
  // Remove data left behind by the old browser-only demo (it stored sign-in secrets in plain text).
  ['goride_demo_session_v1', 'goride_local_users_v1', 'goride_demo_locations_v2', 'goride_assigned_route_v1', 'goride_local_v1'].forEach(key => {
    try { localStorage.removeItem(key); sessionStorage.removeItem(key); } catch {}
  });
  const GoRide = window.GoRide;
  window.goridePickupCoordinates = null;
  const $ = id => document.getElementById(id);

  let watchId = null;
  let lastCoords = null;
  let maps = [];
  let ownMarkers = {};
  let ownAccuracyCircles = {};
  let sharedMarkers = {};
  let locations = [];
  let locationRequestPending = false;
  let pickupManuallyEdited = false;
  let lastReverseGeocodeAt = 0;
  const routes = {};
  const routeLayers = {};
  const routeFittedRideIds = {};
  const lastRouteFetchAt = {};
  const routeFetchInFlight = {};

  const style = document.createElement('style');
  style.textContent = `
    /* Panels, popups and GPS status are styled by ui.css / rider.css; only map pins live here. */
    .goride-person-pin{width:30px;height:30px;border:3px solid #fff;border-radius:50% 50% 50% 0;transform:rotate(-45deg);box-shadow:0 2px 8px rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center}
    .goride-person-pin span{transform:rotate(45deg);font-size:14px;font-weight:900;color:#fff}
    .goride-driver-pin{background:#0f1b2d}.goride-passenger-pin{background:#d93f3f}
    .goride-current-location-icon{background:transparent!important;border:0!important}
    .goride-current-location-dot{position:absolute;left:9px;top:9px;width:12px;height:12px;border:3px solid #fff;border-radius:50%;background:#1677ff;box-shadow:0 1px 7px rgba(0,0,0,.5);z-index:2}
    .goride-current-location-pulse{position:absolute;left:4px;top:4px;width:22px;height:22px;border-radius:50%;background:rgba(22,119,255,.22);animation:goride-location-pulse 1.8s infinite}
    @keyframes goride-location-pulse{0%{transform:scale(.65);opacity:.9}100%{transform:scale(1.65);opacity:0}}
    .map-art{height:auto!important;min-height:0!important;background:transparent!important}
    .map-art>.map-grid,.map-art>.road,.map-art>.map-label,.map-art>.driver-marker,.map-art>.you-marker,.map-art>.map-legend{display:none!important}
  `;
  document.head.appendChild(style);

  function currentUser() {
    return GoRide.getSession();
  }

  function currentAssignedRide() {
    const user = currentUser();
    if (!user) return null;
    return GoRide.state().rides.find(r => ['accepted', 'arrived', 'in_progress'].includes(r.status) && (
      (user.role === 'driver' && r.driverPhone === user.phone) ||
      (user.role === 'passenger' && r.passengerPhone === user.phone)
    )) || null;
  }

  function driverCanShare() {
    const user = currentUser();
    const state = GoRide.state();
    return Boolean(user && user.role === 'driver' && state.application?.status === 'approved' &&
      (state.driver.online || currentAssignedRide()));
  }

  async function refreshLocations() {
    if (!currentUser()) return;
    try {
      locations = await GoRide.api('/api/locations');
    } catch {
      return;
    }
    renderAllMaps();
  }

  async function shareDriverLocation() {
    if (!lastCoords || !driverCanShare()) return;
    try {
      const result = await GoRide.api('/api/locations', { method: 'POST', body: lastCoords });
      setGpsStatus(result.shared ? 'Location shared with GoRide.' : result.reason);
    } catch (error) {
      setGpsStatus(error.message);
    }
  }

  // Passenger map
  const passengerMapArt = document.querySelector('#passengerView .map-art');
  if (passengerMapArt) {
    passengerMapArt.innerHTML = `
      <div id="gorideLiveMap"></div>
      <div id="gorideLocationTools">
        <button id="gorideLocate" type="button">Use my current location</button>
        <span id="gorideGpsStatus">Allow location access to detect your pickup automatically.</span>
      </div>
      <p id="gorideRouteStatus" class="fine-print" aria-live="polite">Your driver's road route will appear while they travel to your pickup.</p>`;
  }

  function clearStop(kind) {
    if (kind === 'pickup') window.goridePickupCoordinates = null;
    else window.gorideDestinationCoordinates = null;
    window.gorideRoute = null;
    window.GoRideMap?.clearStop(kind);
    const summary = $('routeSummary');
    if (summary) summary.textContent = 'Select a suggested stop or use the map pin for each address.';
    updateFare();
  }
  $('pickup')?.addEventListener('input', () => {
    pickupManuallyEdited = true;
    if ($('gorideGpsStatus')) $('gorideGpsStatus').textContent = '';
    clearStop('pickup');
  });
  $('destination')?.addEventListener('input', () => clearStop('destination'));

  // Add a separate live map to the driver dashboard.
  const requestPanel = document.querySelector('#driverView .request-panel');
  if (requestPanel) {
    const driverMapPanel = document.createElement('section');
    driverMapPanel.className = 'panel goride-map-panel';
    driverMapPanel.innerHTML = `
      <div class="map-top">
        <div><p class="eyebrow">LIVE MAP</p><h2>Driver map</h2></div>
        <span class="live-badge"><i></i> Live</span>
      </div>
      <div id="gorideDriverMap"></div>
      <div id="gorideLocationTools">
        <span id="gorideDriverGpsStatus">Driver GPS starts automatically when you sign in. Allow location access in your browser.</span>
      </div>
      <p id="gorideDriverRouteStatus" class="fine-print" aria-live="polite">The route to your passenger will appear after you accept a ride.</p>`;
    requestPanel.parentNode.insertBefore(driverMapPanel, requestPanel);
  }

  function initMaps() {
    if (!window.L) {
      setGpsStatus('Free map library could not load. Check your internet connection and refresh.');
      return;
    }

    const mapDefinitions = [
      { id: 'gorideLiveMap', role: 'passenger' },
      { id: 'gorideDriverMap', role: 'driver' }
    ];

    mapDefinitions.forEach(def => {
      const el = $(def.id);
      if (!el || maps.some(item => item.role === def.role)) return;

      const map = L.map(el, { scrollWheelZoom: true }).setView([26.4525, 87.2718], 13);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors'
      }).addTo(map);

      maps.push({ map, role: def.role });
      setTimeout(() => map.invalidateSize(), 250);
    });

    renderAllMaps();
  }

  function personIcon(kind) {
    const driver = kind === 'driver';
    return L.divIcon({className:'goride-person-marker',html:'<div class="goride-person-pin '+(driver?'goride-driver-pin':'goride-passenger-pin')+'"><span>'+(driver?'D':'P')+'</span></div>',iconSize:[30,36],iconAnchor:[15,34],popupAnchor:[0,-32]});
  }

  function renderAllMaps() {
    const user = currentUser();
    if (!user || !window.L || !maps.length) return;

    const now = Date.now();
    const fresh = locations.filter(p =>
      Number.isFinite(p.lat) && Number.isFinite(p.lng) && now - Number(p.updatedAt) < 120000
    );

    maps.forEach(({ map, role }) => {
      (sharedMarkers[role] || []).forEach(marker => map.removeLayer(marker));
      sharedMarkers[role] = [];
      if (role !== user.role) return;

      if (role === 'passenger') {
        sharedMarkers[role] = fresh.map(person => L.marker([person.lat, person.lng], { icon: personIcon('driver') })
          .bindPopup(person.isAssigned ? 'Your driver' : 'Available driver')
          .addTo(map));
      }

      if (ownMarkers[role]) map.removeLayer(ownMarkers[role]);
      if (lastCoords) {
        ownMarkers[role] = L.marker([lastCoords.lat, lastCoords.lng], { icon: personIcon(role) })
          .bindPopup('Your live location')
          .addTo(map);
      }
      const assigned = currentAssignedRide();
      if (assigned?.pickupCoords) {
        sharedMarkers[role].push(L.marker([assigned.pickupCoords.lat, assigned.pickupCoords.lng], { icon: personIcon('passenger') })
          .bindPopup('Passenger pickup: ' + String(assigned.pickup || 'Pickup location'))
          .addTo(map));
      }
      if (assigned?.destinationCoords) {
        sharedMarkers[role].push(L.marker([assigned.destinationCoords.lat, assigned.destinationCoords.lng])
          .bindPopup('Destination: ' + String(assigned.destination || 'Destination'))
          .addTo(map));
      }
    });
    renderAssignedRoute(fresh);
  }

  function routeStatus(message) {
    const p = $('gorideRouteStatus'), d = $('gorideDriverRouteStatus');
    if (p) p.textContent = message;
    if (d) d.textContent = message;
  }

  function clearRoute() {
    maps.forEach(({ map, role }) => {
      Object.keys(routeLayers).filter(key => key.startsWith(role + ':')).forEach(key => {
        if (routeLayers[key]) map.removeLayer(routeLayers[key]);
        delete routeLayers[key];
      });
    });
  }

  function drawRoute(kind, rideId, color, userRole) {
    const data = routes[kind];
    if (!data || data.rideId !== rideId) return;
    maps.forEach(({ map, role }) => {
      if (role !== userRole) return;
      const key = role + ':' + kind;
      if (routeLayers[key]) map.removeLayer(routeLayers[key]);
      routeLayers[key] = L.geoJSON(data.geometry, { style: { color, weight: 6, opacity: .92 } }).addTo(map);
      const fitKey = rideId + ':' + kind;
      if (routeFittedRideIds[key] !== fitKey && routeLayers[key].getBounds().isValid()) {
        routeFittedRideIds[key] = fitKey;
        map.fitBounds(routeLayers[key].getBounds().pad(.18), { maxZoom: 16 });
      }
    });
  }

  function renderAssignedRoute(fresh) {
    const user = currentUser();
    const ride = currentAssignedRide();
    if (!ride) {
      Object.keys(routes).forEach(key => delete routes[key]);
      clearRoute();
      routeStatus('Live driver-to-pickup and passenger-to-destination routes appear after a ride is accepted.');
      return;
    }
    const pickup = ride.pickupCoords, destination = ride.destinationCoords;
    const driver = user.role === 'driver' ? lastCoords : fresh.find(p => p.isAssigned);
    if (!pickup || !destination) {
      routeStatus(!destination ? 'Destination could not be located. Please select a recognised destination name.' : 'Pickup GPS coordinates are missing. Enable GPS before booking.');
      return;
    }
    if (ride.status === 'in_progress') {
      const liveDriver = user.role === 'driver' ? lastCoords : fresh.find(p => p.isAssigned);
      if (!liveDriver) { routeStatus('Trip started. Waiting for the driver GPS update...'); return; }
      requestRoadRoute(ride, liveDriver, destination, 'trip');
      drawRoute('trip', ride.id, '#16a34a', user.role);
      routeStatus('Green route: live driver location → passenger destination.');
      return;
    }
    if (ride.status === 'arrived') {
      requestRoadRoute(ride, pickup, destination, 'destination');
      drawRoute('destination', ride.id, '#16a34a', user.role);
      routeStatus('Green route: passenger pickup → destination. Driver has arrived.');
      return;
    }
    if (!driver) { routeStatus('Ride accepted. Waiting for live driver GPS...'); return; }
    requestRoadRoute(ride, driver, pickup, 'pickup');
    requestRoadRoute(ride, pickup, destination, 'destination');
    drawRoute('pickup', ride.id, '#1769e0', user.role);
    drawRoute('destination', ride.id, '#16a34a', user.role);
    routeStatus('Blue line: driver → passenger pickup. Green line: passenger pickup → destination.');
  }

    function requestRoadRoute(ride, driver, pickup, kind = 'pickup') {
    const now = Date.now();
    if (routeFetchInFlight[kind] || now - (lastRouteFetchAt[kind] || 0) < 15000) return;
    const previous = routes[kind];
    const moved = !previous || previous.rideId !== ride.id || Math.abs(previous.driverLat - driver.lat) > 0.00035 || Math.abs(previous.driverLng - driver.lng) > 0.00035;
    if (!moved && now - previous.updatedAt <= 30000) return;
    routeFetchInFlight[kind] = true;
    lastRouteFetchAt[kind] = now;
    const url = 'https://router.project-osrm.org/route/v1/driving/' + encodeURIComponent(driver.lng) + ',' + encodeURIComponent(driver.lat) + ';' + encodeURIComponent(pickup.lng) + ',' + encodeURIComponent(pickup.lat) + '?overview=full&geometries=geojson&steps=false';
    fetch(url, { headers: { 'Accept': 'application/json' } })
      .then(response => { if (!response.ok) throw new Error('Routing service unavailable'); return response.json(); })
      .then(data => {
        const best = data && data.code === 'Ok' && data.routes && data.routes[0];
        if (!best || !best.geometry || !Array.isArray(best.geometry.coordinates)) throw new Error('No road route found');
        routes[kind] = { rideId: ride.id, geometry: best.geometry, distance: best.distance, duration: best.duration, driverLat: driver.lat, driverLng: driver.lng, updatedAt: Date.now() };
        renderAllMaps();
      })
      .catch(() => routeStatus('Road route is temporarily unavailable. Check the driver GPS and try again.'))
      .finally(() => { routeFetchInFlight[kind] = false; });
  }

  function locateMe(fromButton) {
    if (!currentUser()) return;
    if (fromButton) pickupManuallyEdited = false;
    if (!navigator.geolocation) {
      setGpsStatus('GPS is unavailable. Choose a suggested pickup or use the map.');
      return;
    }
    if (!window.isSecureContext && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') { setGpsStatus('GPS requires HTTPS or localhost.'); return; }
    if (locationRequestPending) return;
    locationRequestPending = true;
    setGpsStatus('Requesting GPS permission and finding your location...');
    navigator.geolocation.getCurrentPosition(pos => {
      locationRequestPending = false;
      updateMyPosition(pos, true);
      if (watchId === null) watchId = navigator.geolocation.watchPosition(nextPos => updateMyPosition(nextPos, false), err => setGpsStatus(gpsError(err)), { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
    }, err => {
      locationRequestPending = false;
      if (!pickupManuallyEdited) setGpsStatus(gpsError(err) + ' Choose a suggested pickup or use the map.');
      if (currentUser()?.role === 'passenger' && !pickupManuallyEdited) {
        const pickup = $('pickup');
        if (pickup) pickup.value = '';
        clearStop('pickup');
      }
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
  }

  // Do not replace GPS coordinates with a nearby village name from reverse geocoding.
  // The returned address may be a locality centroid or a neighbouring settlement.
  async function reverseGeocode(lat, lng) {
    const pickup = $('pickup');
    if (!pickup || pickupManuallyEdited) return;
    pickup.value = 'My current location';
    setGpsStatus('Using your device GPS position. Accuracy is shown on the map.');
  }

  function updateMyPosition(pos, resolveAddress) {
    const user = currentUser();
    if (!user) return;
    const lat = pos.coords.latitude, lng = pos.coords.longitude, accuracy = pos.coords.accuracy;
    lastCoords = { lat, lng, accuracy };
    window.gorideCurrentLocation = lastCoords;
    window.dispatchEvent(new CustomEvent('goride:location-updated', { detail: lastCoords }));
    maps.forEach(({ map, role }) => { if (user.role === role) map.setView([lat, lng], 16); });
    setGpsStatus('Device GPS fix received · estimated accuracy ' + Math.round(accuracy) + ' m. The blue dot is your reported position.');
    const booking = user.role === 'passenger' || document.getElementById('passengerView')?.classList.contains('active');
    if (booking) {
      // Only a fresh location request can move the pickup. Watch updates move
      // the blue dot without changing the price the rider is reviewing.
      if (!pickupManuallyEdited && (resolveAddress || !window.goridePickupCoordinates)) {
        clearStop('pickup');
        window.goridePickupCoordinates = { lat, lng };
        const pickup = $('pickup');
        if (pickup) pickup.value = 'My current location';
        window.GoRideMap?.movePickupPin(lat, lng);
        updateFare();
        if (window.gorideDestinationCoordinates) window.dispatchEvent(new Event('goride:route-preview'));
      }
      if (resolveAddress) reverseGeocode(lat, lng);
    }
    if (user.role === 'driver') {
      if (driverCanShare()) shareDriverLocation();
      else setGpsStatus('Your location stays private until you are approved and online.');
    }
    renderAllMaps();
  }

  // A driver switching to passenger mode already has a GPS fix: use it as the pickup.
  const passengerView = $('passengerView');
  if (passengerView) new MutationObserver(() => {
    const pickup = $('pickup');
    if (!passengerView.classList.contains('active') || !pickup || pickupManuallyEdited || !lastCoords || pickup.value.trim()) return;
    window.goridePickupCoordinates = { lat: lastCoords.lat, lng: lastCoords.lng };
    pickup.value = 'My current location';
    updateFare();
  }).observe(passengerView, { attributes: true, attributeFilter: ['class'] });

  function setGpsStatus(message) {
    const passengerStatus = $('gorideGpsStatus');
    const driverStatus = $('gorideDriverGpsStatus');
    if (passengerStatus && !pickupManuallyEdited) passengerStatus.textContent = message;
    if (driverStatus) driverStatus.textContent = message;
  }

  function gpsError(err) {
    if (err.code === 1) return 'Location permission denied. Allow location access in browser settings.';
    if (err.code === 2) return 'Location unavailable. Check your device location setting.';
    if (err.code === 3) return 'Location request timed out. Try again.';
    return 'Could not get your location.';
  }

  // app.js announces the signed-in role: open that dashboard and start the maps.
  window.addEventListener('goride:driver-online', () => {
    if (currentUser()?.role === 'driver' && GoRide.state().driver.online) {
      locateMe(false);
    }
  });

  window.addEventListener('goride:authenticated', event => {
    const { role } = event.detail;
    document.querySelector(`.role-tab[data-view="${role}"]`)?.click();
    setTimeout(() => {
      maps.forEach(({ map }) => map.invalidateSize());
      refreshLocations();
      if (role === 'passenger') {
        locateMe(false);
      } else if (role === 'driver') {
        locateMe(false);
      }
    }, 450);
  });

  setInterval(() => {
    if (currentUser()?.role === 'driver') shareDriverLocation();
    refreshLocations();
  }, 10000);

  $("gorideLocate")?.addEventListener("click", () => locateMe(true));
  initMaps();
})();
