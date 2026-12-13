/*
 * GoRide map tools: picking places and coordinates on the map, and helpers for
 * moving around it. Presentation and selection only — booking, fares and GPS
 * stay in app.js, local-features.js and the map script in index.html.
 *
 *   - Tap a place icon on the map to select it (same flow as search results).
 *   - Long-press (touch) or right-click (mouse) anywhere to drop a pin; the
 *     address is looked up with OpenStreetMap Nominatim.
 *   - Drag the pickup or destination pin to fine-tune it.
 *   - "Choose on map": move the map under a fixed centre pin, then confirm.
 *   - Copy coordinates, set any place as pickup, reset north, show the route.
 */
(() => {
  const $ = id => document.getElementById(id);
  const BOUNDS = { south: 26.405, north: 26.505, west: 87.225, east: 87.33 };
  const inBounds = (lat, lng) => lat >= BOUNDS.south && lat <= BOUNDS.north && lng >= BOUNDS.west && lng <= BOUNDS.east;
  const fmt = n => Number(n).toFixed(5);
  const coordsText = (lat, lng) => `${fmt(lat)}, ${fmt(lng)}`;
  const pretty = value => String(value || '').replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase());

  /* ------------------------------------------------------- address lookup */
  const cache = new Map();
  let lastLookupAt = 0;
  const cache = new Map();
  let lastLookupAt = 0;
  async function reverseGeocode(lat, lng) {
    const key = `${lat.toFixed(4)},${lng.toFixed(4)}`;
    if (cache.has(key)) return cache.get(key);
    const wait = 1050 - (Date.now() - lastLookupAt);
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
    lastLookupAt = Date.now();
    const fallback = { name: 'Nearby place unavailable', area: 'Biratnagar' };
    try {
      const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&lat=${lat}&lon=${lng}`;
      const response = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!response.ok) return fallback;
      const data = await response.json(), a = data.address || {};
      const city = a.city || a.town || a.municipality || a.county || 'Biratnagar';
      const locality = a.neighbourhood || a.suburb || a.quarter || a.village || a.residential || '';
      const road = a.road || a.pedestrian || a.residential || a.footway || '';
      let landmark = a.amenity || a.shop || a.tourism || a.building || a.leisure || a.historic || '';
      if (!landmark) {
        const query = '[out:json][timeout:12];(nwr(around:1200,' + lat + ',' + lng + ')[name][~"^(amenity|shop|tourism|leisure|historic|building|public_transport|office|healthcare|craft|sport)$"~"."];);out center tags;';
        for (const endpoint of ['https://overpass-api.de/api/interpreter','https://overpass.kumi.systems/api/interpreter']) {
          try {
            const poiResponse = await fetch(endpoint, { method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded;charset=UTF-8',Accept:'application/json'}, body:'data='+encodeURIComponent(query), signal:AbortSignal.timeout(13000) });
            if (!poiResponse.ok) continue;
            const result = await poiResponse.json();
            const candidates = (result.elements || []).map(item => {
              const tags=item.tags||{}, point=item.center||item;
              if(!tags.name||!Number.isFinite(point.lat)||!Number.isFinite(point.lon)) return null;
              const north=(point.lat-lat)*111320, east=(point.lon-lng)*111320*Math.cos(lat*Math.PI/180), distance=Math.hypot(north,east);
              const kind=[tags.amenity,tags.shop,tags.tourism,tags.leisure,tags.historic,tags.public_transport,tags.healthcare,tags.sport].filter(Boolean).join(' ');
              const priority=/hospital|clinic|school|university|college|market|place_of_worship|temple|bus_station|railway_station|mall|supermarket|hotel|park|museum|library|stadium/.test(kind)?0:1;
              return {name:tags.name,distance,priority};
            }).filter(Boolean).sort((x,y)=>x.priority-y.priority||x.distance-y.distance);
            if(candidates.length){landmark=candidates[0].name;break;}
          } catch { /* Try the next map-data endpoint. */ }
        }
      }
      const parts=[];
      if(landmark&&!/^(biratnagar|morang)$/i.test(landmark)) parts.push(landmark);
      if(road&&!parts.includes(road)) parts.push(road);
      if(locality&&!parts.includes(locality)) parts.push(locality);
      if(!parts.length&&data.display_name){
        const useful=data.display_name.split(',').map(s=>s.trim()).filter(s=>s&&!/^(biratnagar|morang|nepal)$/i.test(s));
        parts.push(...useful.slice(0,2));
      }
      const result={name:parts.length?parts.join(', '):'Nearby place near '+city,area:city};
      cache.set(key,result);
      return result;
    } catch { return fallback; }
  }

  /* ------------------------------------------------ pickup / destination */
  const sheet = () => window.GoRideSheet;
  function setPickup(name, lat, lng) {
    window.GoRide.setStop('pickup', { name, lat, lng });
  }
  function setDestination(name, lat, lng) {
    window.GoRide.setStop('destination', { name, lat, lng });
  }

  /* ------------------------------------------------------- place card */
  function showPlaceDetails(place) {
    const coords = $('placeCoords');
    if (coords) coords.textContent = coordsText(place.lat, place.lng);
    const kind = $('placeKind');
    if (kind) kind.textContent = place.dropped ? 'Dropped pin' : place.category ? place.category : 'Place';
  }
  window.addEventListener('goride:place-selected', event => showPlaceDetails(event.detail));

  function refreshSelected(place, details) {
    Object.assign(place, details);
    if (window.gorideSelectedPlace?.() !== place) return;
    $('cityName').textContent = place.name;
    $('cityArea').textContent = place.area;
    const query = $('cityQuery');
    if (query) query.value = place.name;
    showPlaceDetails(place);
  }

  async function dropPin(lat, lng) {
    if (!inBounds(lat, lng) || picking) return;
    navigator.vibrate?.(12);
    const place = { name: 'Dropped pin', area: 'Finding the address…', aliases: [], lat, lng, dropped: true };
    window.gorideSelectPlace?.(place);
    refreshSelected(place, await reverseGeocode(lat, lng));
  }

  $('placeCopy')?.addEventListener('click', async () => {
    const place = window.gorideSelectedPlace?.();
    const button = $('placeCopy');
    if (!place || !button) return;
    const text = coordsText(place.lat, place.lng);
    try { await navigator.clipboard.writeText(text); } catch { /* clipboard blocked: the coordinates stay visible to copy by hand */ }
    const label = button.querySelector('span');
    if (label) { label.textContent = 'Copied'; setTimeout(() => { label.textContent = 'Copy'; }, 1600); }
  });

  $('placeSetPickup')?.addEventListener('click', () => {
    const place = window.gorideSelectedPlace?.();
    if (!place) return;
    // This spot becomes the pickup, so it should not also wear the destination pin.
    window.dispatchEvent(new Event('goride:place-cleared'));
    setPickup(place.name, place.lat, place.lng);
    const dest = window.gorideDestinationCoordinates;
    if (dest && $('destination')?.value.trim()) window.GoRideMap?.moveDestinationPin(dest.lat, dest.lng, $('destination').value);
    sheet()?.openBooking();
    requestAnimationFrame(() => {
      const destination = $('destination');
      if (destination && !destination.value.trim()) destination.focus({ preventScroll: true });
    });
  });

  /* ---------------------------------------------------- choose on map */
  const picker = $('mapPicker');
  let picking = null;
  let pickToken = 0;
  let pickResult = null;

  async function describeCentre() {
    const map = window.GoRideMap?.map;
    if (!map || !picking) return;
    const token = ++pickToken;
    const { lat, lng } = map.getCenter();
    $('mapPickerCoords').textContent = coordsText(lat, lng);
    $('mapPickerName').textContent = 'Finding the address…';
    const details = await reverseGeocode(lat, lng);
    if (token !== pickToken || !picking) return;
    pickResult = { ...details, lat, lng };
    $('mapPickerName').textContent = details.name + (details.area ? ` · ${details.area}` : '');
  }
  let describeTimer = null;
  function onPickMove() { picker.classList.add('moving'); pickResult = null; }
  function onPickEnd() {
    picker.classList.remove('moving');
    clearTimeout(describeTimer);
    describeTimer = setTimeout(describeCentre, 350);
  }

  function startPicking(target) {
    const map = window.GoRideMap?.map;
    if (!map || !picker) return;
    picking = target;
    document.body.classList.add('picking-on-map');
    picker.hidden = false;
    $('mapPickerTitle').textContent = target === 'pickup' ? 'Set pickup' : 'Set destination';
    $('mapPickerConfirm').textContent = target === 'pickup' ? 'Confirm pickup' : 'Confirm destination';
    // Pickup starts at the chosen pickup or GPS; destination starts where it was, else the current view.
    const known = target === 'pickup'
      ? window.goridePickupCoordinates || window.gorideCurrentLocation
      : window.gorideDestinationCoordinates;
    const centre = known && inBounds(known.lat, known.lng) ? [known.lng, known.lat] : map.getCenter();
    // The pin sits at the true centre, so drop the sheet padding while picking.
    map.easeTo({ center: centre, zoom: Math.max(map.getZoom(), 16), padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 500 });
    map.on('movestart', onPickMove);
    map.on('moveend', onPickEnd);
    describeCentre();
    // On phones the confirm bar covers the bottom, so credits and controls sit above it.
    requestAnimationFrame(() => {
      const bar = picker.querySelector('.map-picker-bar');
      const phone = !window.matchMedia('(min-width: 900px)').matches;
      document.querySelector('.city-map')?.style.setProperty('--picker-h', phone && bar ? bar.offsetHeight + 'px' : '0px');
    });
    $('mapPickerConfirm').focus({ preventScroll: true });
  }
  function stopPicking() {
    const map = window.GoRideMap?.map;
    if (map) { map.off('movestart', onPickMove); map.off('moveend', onPickEnd); }
    picking = null;
    pickResult = null;
    document.body.classList.remove('picking-on-map');
    if (picker) picker.hidden = true;
  }
  async function confirmPicking() {
    const map = window.GoRideMap?.map;
    if (!map || !picking) return;
    const target = picking;
    const { lat, lng } = map.getCenter();
    const button = $('mapPickerConfirm');
    button.disabled = true;
    const details = pickResult && Math.abs(pickResult.lat - lat) < 1e-6 && Math.abs(pickResult.lng - lng) < 1e-6
      ? pickResult
      : await reverseGeocode(lat, lng);
    button.disabled = false;
    stopPicking();
    if (target === 'pickup') setPickup(details.name, lat, lng);
    else setDestination(details.name, lat, lng);
    sheet()?.openBooking();
  }

  document.querySelectorAll('.route-pick').forEach(button => {
    button.addEventListener('click', () => startPicking(button.dataset.pick));
  });
  $('mapPickerConfirm')?.addEventListener('click', confirmPicking);
  $('mapPickerCancel')?.addEventListener('click', stopPicking);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && picking) stopPicking();
  });

  /* -------------------------------------------------- dragged pins */
  window.addEventListener('goride:pin-moved', async event => {
    const { kind, lat, lng } = event.detail || {};
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    if (kind === 'pickup') {
      setPickup('Pinned location', lat, lng);
      const pin = window.goridePickupCoordinates;
      const details = await reverseGeocode(lat, lng);
      const pickup = $('pickup');
      // Refine the label only if the rider has not typed something else meanwhile.
      if (pickup && pin === window.goridePickupCoordinates) pickup.value = details.name;
      return;
    }
    const place = window.gorideSelectedPlace?.();
    const placeOpen = $('cityPlace') && !$('cityPlace').hidden;
    if (placeOpen && place) {
      refreshSelected(place, { lat, lng, name: 'Dropped pin', area: 'Finding the address…', dropped: true });
      refreshSelected(place, await reverseGeocode(lat, lng));
    } else {
      setDestination('Pinned location', lat, lng);
      const pin = window.gorideDestinationCoordinates;
      const details = await reverseGeocode(lat, lng);
      if (pin === window.gorideDestinationCoordinates) $('destination').value = details.name;
    }
  });

  /* ------------------------------------------- map gestures and controls */
  function init() {
    const api = window.GoRideMap;
    const map = api?.map;
    if (!map) return;

    const canvas = map.getCanvas();
    canvas.setAttribute('aria-label', 'Map of Biratnagar. Arrow keys pan, plus and minus zoom. Double-tap, double-click or long-press to drop a pin.');

    // Tap a place icon to select it.
    const poiLayers = () => (map.getStyle()?.layers || [])
      .filter(layer => layer.metadata?.['goride:group'] === 'labels' && ['poi', 'aerodrome_label'].includes(layer['source-layer']))
      .map(layer => layer.id);
    function poiAt(point) {
      const layers = poiLayers().filter(id => map.getLayer(id));
      if (!layers.length) return null;
      return map.queryRenderedFeatures(point, { layers }).find(feature => feature.properties && (feature.properties['name:latin'] || feature.properties.name));
    }
    map.on('click', event => {
      if (picking) return;
      const feature = poiAt(event.point);
      if (!feature) return;
      const props = feature.properties;
      const [lng, lat] = feature.geometry.type === 'Point' ? feature.geometry.coordinates : [event.lngLat.lng, event.lngLat.lat];
      const category = pretty(props.subclass || props.class);
      window.gorideSelectPlace?.({ name: props['name:latin'] || props.name, area: category ? `${category} · Biratnagar` : 'Biratnagar', category, aliases: [], lat, lng });
    });
    map.on('mousemove', event => {
      if (picking) return;
      canvas.style.cursor = poiAt(event.point) ? 'pointer' : '';
    });

    // Double click, right-click (mouse), double tap or long-press (touch) drops a pin.
    // Android fires a contextmenu event after a long-press too; ignore it so only one pin drops.
    let lastTouchAt = 0;
    map.on('dblclick', event => {
      event.preventDefault();
      if (Date.now() - lastTouchAt < 800) return;
      dropPin(event.lngLat.lat, event.lngLat.lng);
    });
    map.on('contextmenu', event => {
      event.preventDefault();
      if (Date.now() - lastTouchAt < 800) return;
      dropPin(event.lngLat.lat, event.lngLat.lng);
    });
    let lastTap = null;
    let pressTimer = null;
    let pressStart = null;
    const cancelPress = () => { clearTimeout(pressTimer); pressTimer = null; };
    map.on('touchstart', event => {
      cancelPress();
      lastTouchAt = Date.now();
      if (event.originalEvent.touches.length !== 1) { lastTap = null; return; }
      pressStart = event.point;
      const lngLat = event.lngLat;
      pressTimer = setTimeout(() => { pressTimer = null; dropPin(lngLat.lat, lngLat.lng); }, 550);
    });
    map.on('touchmove', event => {
      if (pressStart && (Math.abs(event.point.x - pressStart.x) > 8 || Math.abs(event.point.y - pressStart.y) > 8)) cancelPress();
    });
    map.on('touchend', event => {
      lastTouchAt = Date.now();
      const wasPress = pressTimer !== null;
      cancelPress();
      if (!wasPress || picking || event.originalEvent.touches.length) return;
      // Double tap: two quick taps close together.
      const now = Date.now();
      const point = event.point;
      if (lastTap && now - lastTap.at < 320 && Math.abs(point.x - lastTap.x) < 30 && Math.abs(point.y - lastTap.y) < 30) {
        lastTap = null;
        dropPin(event.lngLat.lat, event.lngLat.lng);
      } else {
        lastTap = { at: now, x: point.x, y: point.y };
      }
    });
    map.on('touchcancel', cancelPress);
    map.on('movestart', cancelPress);

    // Compass: shown once the map is rotated or tilted; resets to north.
    const compass = $('mapCompass');
    const syncCompass = () => {
      if (!compass) return;
      const bearing = map.getBearing();
      compass.hidden = Math.abs(bearing) < 0.5 && map.getPitch() < 0.5;
      const icon = compass.querySelector('svg');
      if (icon) icon.style.transform = `rotate(${-bearing}deg)`;
    };
    map.on('rotate', syncCompass);
    map.on('pitch', syncCompass);
    compass?.addEventListener('click', () => map.easeTo({ bearing: 0, pitch: 0, duration: 400 }));
    syncCompass();

    // Show the whole route once one is drawn.
    const fit = $('mapFitRoute');
    const syncFit = () => { if (fit) fit.hidden = !api.hasRoute(); };
    window.addEventListener('goride:fare-updated', syncFit);
    window.addEventListener('goride:place-cleared', () => setTimeout(syncFit, 0));
    fit?.addEventListener('click', () => api.fitRoute());
    syncFit();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
