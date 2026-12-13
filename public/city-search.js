(() => {
  // Campus and airport reference points, not entrances.
  const places = [
    // https://search.gurubaa.com/listing/arniko-awasiya-secondary-school/
    // https://nepal.worldplaces.me/review/98183016-arniko-2-science-college-biratnagar.html
    {name:'Arniko College', area:'Arniko Marg · Campus location', aliases:['arniko tole','arniko foundation','araniko college'],lat:26.4451847,lng:87.2800537},
    // https://en.wikipedia.org/wiki/Biratnagar_Airport
    {name:'Biratnagar Airport', area:'Biratnagar · Airport location', aliases:['BIR','VNVT','airport'],lat:26.48139,lng:87.26389}
  ];
  const bounds = {south:26.405, north:26.505, west:87.225, east:87.33};
  const categoryTypes = {
    Hotels:['hotel','guest_house','hostel','motel','apartment','resort'],
    Restaurants:['restaurant','fast_food','food_court','bar','pub'],
    'Cafés':['cafe','restaurant'],
    ATMs:['atm','bank'],
    Hospitals:['hospital','clinic','doctors'],
    Pharmacies:['pharmacy','chemist'],
    'Bus stops':['bus_station','bus_stop','station'],
    Attractions:['park','attraction','stadium','viewpoint','museum','zoo','theme_park','artwork','cinema']
  };
  // Free-text searches return road segments and mis-tagged buildings, so each
  // chip asks Nominatim for its OSM category inside the Biratnagar viewbox.
  // ATMs carry no OSM points of their own, so the chip lists the banks that host them.
  const categorySearches = {
    Hotels:['[hotel]'],
    Restaurants:['[restaurant]'],
    'Cafés':['[cafe]'],
    ATMs:['[bank]'],
    Hospitals:['[hospital]'],
    Pharmacies:['[pharmacy]','[chemist]'],
    'Bus stops':['[bus stop]','[bus station]'],
    Attractions:['[park]','[attraction]','[stadium]']
  };
  const viewbox = [bounds.west, bounds.north, bounds.east, bounds.south].join(',');
  const roadLike = /\b(Marg|Road|Street|Path|Highway|Lane|Sadak)\b/i;
  const postcodeOnly = /^Biratnagar[-\s]\d+$/i;
  const attractionJunk = /\b(home|residence|house|office|pvt|ltd|limited|enterprise|enterprises|snooker|wires)\b/i;
  // Mappers tag private homes as shops and attractions; keep guest houses and
  // other real business names that legitimately contain the same words.
  const residential = /\b(home|residence)\b|\bhouse\b/i;
  const businessHouse = /(guest\s*house|sweet\s*house|rest\s*house|biryani\s*house|bhojanalaya)/i;
  // Nominatim sometimes returns a mapper's mislabelled place node as the second
  // address component (for example "parkinglot and waitingspot for trucks").
  const junkArea = /(parking|waiting\s*spot|for trucks|no name|unnamed|lost and found)/i;
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

  function areaLabel(row) {
    const parts = row.display_name.split(',').map(part => part.trim()).slice(1).filter(part => part && !junkArea.test(part));
    return parts.slice(0, 2).join(', ');
  }
  const get = id => document.getElementById(id);
  const query = get('cityQuery');
  const chips = [...document.querySelectorAll('#mapChips button')];
  const profile = get('cityProfile');
  if (profile) profile.onclick = () => get('profileBtn')?.click();
  const drive = get('cityDrive');
  if (drive) drive.onclick = () => {
    get('settingsTrigger')?.click();
    get('navDrive')?.click();
  };
  let selected;
  let searchRequest = 0;

  function inBiratnagar(place) {
    return Number.isFinite(place.lat) && Number.isFinite(place.lng) &&
      place.lat >= bounds.south && place.lat <= bounds.north &&
      place.lng >= bounds.west && place.lng <= bounds.east;
  }

  function clearResults() {
    get('cityResults').replaceChildren();
    get('cityStatus').textContent = '';
  }

  function setActiveChip(label = '') {
    for (const chip of chips) chip.classList.toggle('active', chip.dataset.cat === label);
  }

  function selectPlace(place) {
    selected = place;
    query.value = place.name;
    get('cityResults').replaceChildren();
    get('cityStatus').textContent = '';
    get('cityName').textContent = place.name;
    get('cityArea').textContent = place.area;
    get('cityPlace').hidden = false;
    window.dispatchEvent(new CustomEvent('goride:place-selected',{detail:place}));
    get('cityRide').focus({preventScroll:true});
  }

  function renderResults(items, emptyMessage) {
    const results = get('cityResults');
    results.replaceChildren();
    results.removeAttribute('aria-busy');
    get('cityStatus').textContent = items.length ? '' : emptyMessage;
    for (const place of items) {
      const option = document.createElement('button');
      option.type = 'button';
      const label = document.createElement('span');
      const name = document.createElement('strong');
      name.textContent = place.name;
      label.append(name);
      if (place.area) {
        const area = document.createElement('small');
        area.textContent = place.area;
        label.append(area);
      }
      option.append(label);
      option.onclick = () => selectPlace(place);
      results.append(option);
    }
  }

  // Free-text search: any named place inside Biratnagar, after a short pause in typing
  // (Nominatim asks for at most one request per second).
  let textTimer = null;
  function shapeText(rows) {
    const seen = new Set();
    return rows.map(row => ({
      name: (row.name || row.display_name.split(',')[0]).trim(),
      area: areaLabel(row),
      aliases: [],
      type: row.type,
      lat: Number(row.lat),
      lng: Number(row.lon)
    })).filter(place => place.name && !postcodeOnly.test(place.name) && inBiratnagar(place)).filter(place => {
      const key = (place.name + '|' + place.area).toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, 8);
  }

  const localMatches = term => places.filter(place => [place.name, ...place.aliases]
    .some(name => name.toLowerCase().includes(term.toLowerCase())));
  window.gorideLocalMatches = localMatches;

  // remote = false shows local matches only (used on focus, so clicking the box sends no request).
  function search(remote = true) {
    setActiveChip();
    const term = query.value.trim();
    const matches = localMatches(term);
    clearTimeout(textTimer);
    if (term.length < 3 || remote === false) {
      if (remote === false && term.length >= 3) { renderResults(matches, ''); return; }
      renderResults(matches, term ? 'Keep typing to search places in Biratnagar.' : 'Search any place, pick a category, or double-tap the map.');
      return;
    }
    renderResults(matches, '');
    if (!matches.length) get('cityStatus').textContent = 'Searching places in Biratnagar…';
    const request = searchRequest;
    textTimer = setTimeout(async () => {
      try {
        let found = shapeText(await fetchCategoryRows(term));
        // OpenStreetMap often spells "Chowk" as "Chok" in Biratnagar; try the other spelling once.
        const variant = /chowk/i.test(term) ? term.replace(/chowk/gi, 'Chok') : /chok/i.test(term) ? term.replace(/chok/gi, 'Chowk') : '';
        if (!found.length && variant) {
          await pause(1100);
          if (request !== searchRequest) return;
          found = shapeText(await fetchCategoryRows(variant));
        }
        if (request !== searchRequest || !query.closest('.city-search').contains(document.activeElement)) return;
        const known = new Set(matches.map(place => place.name.toLowerCase()));
        renderResults([...matches, ...found.filter(place => !known.has(place.name.toLowerCase()))].slice(0, 10), `No places found for “${term}” in Biratnagar. Try another name or tap the map.`);
      } catch {
        if (request === searchRequest) renderResults(matches, 'Place search is unavailable right now. Try Arniko College, Biratnagar Airport, or tap the map.');
      }
    }, 600);
  }

  async function fetchCategoryRows(term) {
    const response = await fetch(
      `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=20&countrycodes=np&viewbox=${viewbox}&bounded=1&q=${encodeURIComponent(term)}`,
      {headers:{Accept:'application/json'}}
    );
    if (!response.ok) throw new Error('Place search unavailable');
    return response.json();
  }

  function shapeCategory(rows, category) {
    const types = categoryTypes[category];
    const seen = new Set();
    return rows.map(row => ({
      name: (row.name || row.display_name.split(',')[0]).trim(),
      area: areaLabel(row),
      aliases: [],
      type: row.type,
      lat: Number(row.lat),
      lng: Number(row.lon),
      category
    })).filter(place => (!types || types.includes(place.type)) &&
      !roadLike.test(place.name) &&
      !postcodeOnly.test(place.name) &&
      !(residential.test(place.name) && !businessHouse.test(place.name)) &&
      (category !== 'Attractions' || !attractionJunk.test(place.name)) &&
      inBiratnagar(place)
    ).filter(place => {
      const key = place.name.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, 12);
  }

  async function searchCategory(category) {
    const request = ++searchRequest;
    get('cityPlace').hidden = true;
    query.value = category;
    setActiveChip(category);
    // Placeholder rows hold the space while Nominatim answers.
    get('cityResults').replaceChildren(...Array.from({length:3},()=>Object.assign(document.createElement('div'),{className:'skeleton-row'})));
    get('cityResults').setAttribute('aria-busy','true');
    get('cityStatus').textContent = `Searching ${category.toLowerCase()} in Biratnagar…`;
    try {
      const terms = categorySearches[category] || [category + ' in Biratnagar'];
      const rows = [];
      for (let index = 0; index < terms.length; index += 1) {
        // Nominatim allows one request per second, so extra terms are spaced out.
        if (index) await pause(1100);
        rows.push(...await fetchCategoryRows(terms[index]));
        if (request !== searchRequest) return;
      }
      renderResults(shapeCategory(rows, category), `No ${category.toLowerCase()} found inside Biratnagar.`);
    } catch {
      if (request !== searchRequest) return;
      renderResults([], 'Could not load places right now. Try Arniko College or Biratnagar Airport.');
    }
  }

  for (const chip of chips) {
    chip.onclick = () => searchCategory(chip.dataset.cat);
  }

  // Map taps, long-presses and draggable pins (map-tools.js) reuse this exact flow.
  window.gorideSelectPlace = selectPlace;
  window.gorideSelectedPlace = () => selected;

  query.addEventListener('input', () => {
    searchRequest += 1;
    get('cityPlace').hidden = true;
    setActiveChip();
    search();
  });
  query.addEventListener('focus', () => search(false));
  query.closest('.city-search').addEventListener('focusout', event => {
    if (!event.currentTarget.contains(event.relatedTarget)) clearResults();
  });
  query.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'Enter') {
      event.preventDefault();
      get('cityResults').firstElementChild?.focus();
    }
    if (event.key === 'Escape') clearResults();
  });
  get('cityRide').onclick = () => {
    window.GoRide.setStop('destination', selected);
    get('pickup').focus();
  };
})();
