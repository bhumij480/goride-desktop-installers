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
  let lastSampleTime = 0;
  let sentAt = -Infinity;
  let sending = false;
  let requestingFix = false;
  let shareContext = null;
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

  // A timer must never relabel a cached position as a new fix. Acquire a
  // fresh sample for stationary drivers, and let the watch handle movement.
  function watchMovement() {
    if (watchId !== null || !navigator.geolocation?.watchPosition) return;
    watchId = navigator.geolocation.watchPosition(pos => updateMyPosition(pos, false), err => setGpsStatus(gpsError(err)),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
  }

  function requestDriverFix() {
    if (!driverCanShare() || !navigator.geolocation || requestingFix || locationRequestPending) return;
    requestingFix = true;
    navigator.geolocation.getCurrentPosition(pos => {
      requestingFix = false;
      if (driverCanShare()) {
        updateMyPosition(pos, false);
        watchMovement();
      }
    }, error => {
      requestingFix = false;
      setGpsStatus(gpsError(error));
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 });
  }

  window.addEventListener('goride:state-updated', () => {
    const context = driverCanShare() ? currentAssignedRide()?.id || 'online' : null;
    if (context !== shareContext) {
      shareContext = context;
      sentAt = -Infinity;
      if (context) requestDriverFix();
    }
  });

  async function shareDriverLocation() {
    if (!lastCoords || !driverCanShare() || sending || performance.now() - sentAt < 4000) return;
    sending = true;
    sentAt = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const result = await GoRide.api('/api/locations', { method: 'POST', body: lastCoords, signal: controller.signal });
      setGpsStatus(result.shared ? 'Location shared with GoRide.' : result.reason);
    } catch {
      setGpsStatus('Location update failed. Retrying with the next GPS reading.');
    } finally {
      clearTimeout(timer);
      sending = false;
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

    maps.forEach(({ map, role }) => {
      (sharedMarkers[role] || []).forEach(marker => map.removeLayer(marker));
      sharedMarkers[role] = [];
      if (role !== user.role) return;

      if (ownMarkers[role]) map.removeLayer(ownMarkers[role]);
      if (lastCoords && (role !== 'driver' || Date.now() - lastSampleTime < 45000)) {
        ownMarkers[role] = L.marker([lastCoords.lat, lastCoords.lng], { icon: personIcon(role) })
          .bindPopup('Your live location')
          .addTo(map);
      }
      const assigned = currentAssignedRide();
      if (assigned?.pickupCoords) {
        sharedMarkers[role].push(L.marker([assigned.pickupCoords.lat, assigned.pickupCoords.lng], { icon: personIcon('passenger') })
          .bindPopup(document.createTextNode('Passenger pickup: ' + String(assigned.pickup || 'Pickup location')))
          .addTo(map));
      }
      if (assigned?.destinationCoords) {
        sharedMarkers[role].push(L.marker([assigned.destinationCoords.lat, assigned.destinationCoords.lng])
          .bindPopup(document.createTextNode('Destination: ' + String(assigned.destination || 'Destination')))
          .addTo(map));
      }
    });
    renderAssignedRoute();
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

  function renderAssignedRoute() {
    const user = currentUser();
    if (user?.role !== 'driver') return;
    const ride = currentAssignedRide();
    if (!ride) {
      Object.keys(routes).forEach(key => delete routes[key]);
      clearRoute();
      routeStatus('Live driver-to-pickup and passenger-to-destination routes appear after a ride is accepted.');
      return;
    }
    const pickup = ride.pickupCoords, destination = ride.destinationCoords;
    const driver = Date.now() - lastSampleTime < 45000 ? lastCoords : null;
    if (!pickup || !destination) {
      routeStatus(!destination ? 'Destination could not be located. Please select a recognised destination name.' : 'Pickup GPS coordinates are missing. Enable GPS before booking.');
      return;
    }
    if (ride.status === 'in_progress') {
      if (!driver) { clearRoute(); routeStatus('Trip started. Waiting for the driver GPS update...'); return; }
      requestRoadRoute(ride, driver, destination, 'trip');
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
    if (!driver) { clearRoute(); routeStatus('Ride accepted. Waiting for live driver GPS...'); return; }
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
      watchMovement();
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

  // Resolve a GPS point to a nearby named landmark/POI, then a road and neighbourhood.
  // Coordinates remain exact and are never replaced by the display label.
  async function lookupNearbyPlace(lat, lng) {
    const url = 'https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&zoom=18&lat=' + encodeURIComponent(lat) + '&lon=' + encodeURIComponent(lng);
    const response = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error('Reverse lookup unavailable');
    const data = await response.json();
    const a = data.address || {};
    const city = a.city || a.town || a.municipality || a.county || 'Biratnagar';
    const locality = a.neighbourhood || a.suburb || a.quarter || a.village || a.residential || '';
    const road = a.road || a.pedestrian || a.residential || a.footway || '';
    let landmark = a.amenity || a.shop || a.tourism || a.building || a.leisure || a.historic || '';
    // Search a wider area: a named public place is more useful than a city label.
    if (!landmark) {
      const query = '[out:json][timeout:12];(nwr(around:1200,' + lat + ',' + lng + ')[name][~"^(amenity|shop|tourism|leisure|historic|building|public_transport|office|healthcare|craft|sport)$"~"."];);out center tags;';
      const endpoints = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
      for (const endpoint of endpoints) {
        try {
          const poiResponse = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', Accept: 'application/json' },
            body: 'data=' + encodeURIComponent(query),
            signal: AbortSignal.timeout(13000)
          });
          if (!poiResponse.ok) continue;
          const result = await poiResponse.json();
          const candidates = (result.elements || []).map(item => {
            const tags = item.tags || {}, point = item.center || item;
            if (!tags.name || !Number.isFinite(point.lat) || !Number.isFinite(point.lon)) return null;
            const north = (point.lat - lat) * 111320;
            const east = (point.lon - lng) * 111320 * Math.cos(lat * Math.PI / 180);
            const distance = Math.hypot(north, east);
            const kind = [tags.amenity,tags.shop,tags.tourism,tags.leisure,tags.historic,tags.public_transport,tags.healthcare,tags.sport].filter(Boolean).join(' ');
            const priority = /hospital|clinic|school|university|college|market|place_of_worship|temple|bus_station|railway_station|mall|supermarket|hotel|park|museum|library|stadium/.test(kind) ? 0 : 1;
            return { name: tags.name, distance, priority };
          }).filter(Boolean).sort((x,y) => x.priority-y.priority || x.distance-y.distance);
          if (candidates.length) { landmark = candidates[0].name; break; }
        } catch { /* Try the next public map-data endpoint. */ }
      }
    }
    const displayParts = [];
    if (landmark && !/^(biratnagar|morang)$/i.test(landmark)) displayParts.push(landmark);
    if (road && !displayParts.includes(road)) displayParts.push(road);
    if (locality && !displayParts.includes(locality)) displayParts.push(locality);
    // Nominatim's full display name often contains a road/locality even when
    // its structured address only returns the city. Never use city alone.
    if (!displayParts.length && data.display_name) {
      const pieces = data.display_name.split(',').map(s => s.trim()).filter(Boolean);
      const useful = pieces.filter(s => !/^(biratnagar|morang|nepal)$/i.test(s));
      displayParts.push(...useful.slice(0, 2));
    }
    const name = displayParts.length ? displayParts.join(', ') : 'Nearby place near ' + city;
    return { name, area: city };
  }

  async function reverseGeocode(lat, lng) {
    const pickup = $('pickup');
    if (!pickup || pickupManuallyEdited) return;
    const requestedAt = Date.now();
    if (requestedAt - lastReverseGeocodeAt < 1000) return;
    lastReverseGeocodeAt = requestedAt;
    const coordinates = { lat, lng };
    try {
      const details = await lookupNearbyPlace(lat, lng);
      const placeName = details.name;
      if (!placeName || pickupManuallyEdited || window.goridePickupCoordinates?.lat !== coordinates.lat ||
          window.goridePickupCoordinates?.lng !== coordinates.lng) return;
      pickup.value = placeName;
      setGpsStatus('Nearby pickup reference: ' + placeName);
    } catch {
      if (!pickupManuallyEdited && window.goridePickupCoordinates?.lat === coordinates.lat &&
          window.goridePickupCoordinates?.lng === coordinates.lng) {
        pickup.value = 'My current location';
        setGpsStatus('Using your exact GPS position. Nearby place names are temporarily unavailable.');
      }
    }
  }

  function updateMyPosition(pos, resolveAddress) {
    const user = currentUser();
    if (!user) return;
    const lat = pos.coords.latitude, lng = pos.coords.longitude, accuracy = pos.coords.accuracy;
    if (user.role === 'driver') {
      if (!Number.isFinite(pos.timestamp) || pos.timestamp <= lastSampleTime || Date.now() - pos.timestamp > 10000) return;
      if (driverCanShare() && accuracy > 100) {
        setGpsStatus('GPS accuracy is low. Waiting for a more precise position.');
        return;
      }
      lastSampleTime = pos.timestamp;
    }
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
      if (role === 'passenger') {
        locateMe(false);
      } else if (role === 'driver') {
        locateMe(false);
      }
    }, 450);
  });

  setInterval(() => {
    if (currentUser()?.role !== 'driver') return;
    if (performance.now() - sentAt >= 10000) requestDriverFix();
    renderAllMaps();
  }, 12000);

  $("gorideLocate")?.addEventListener("click", () => locateMe(true));
  initMaps();
})();
