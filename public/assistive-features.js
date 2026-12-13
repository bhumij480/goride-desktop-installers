/* GoRide assistive features: pickup suggestions, booking assistant, ETA,
 * earnings coach, document checker, dispatch matching, risk/safety and demand.
 * Every panel reuses the existing components and is backed by the API server.
 * The small local model is optional: with no GORIDE_LOCAL_LLM_URL the API
 * answers with rules and the UI renders those answers unchanged.
 */
(() => {
  "use strict";
  const GoRide = window.GoRide;
  if (!GoRide || !document.body) return;

  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  const money = value => "NPR " + Math.round(Number(value) || 0).toLocaleString("en-IN");
  const role = () => GoRide.getSession()?.role || null;
  const isAdminPage = () => document.body.classList.contains("admin-page");
  const api = (path, options) => GoRide.api(path, options);
  const debounce = (fn, wait = 280) => {
    let timer;
    return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), wait); };
  };

  /* ---------------------------------------------------------------- helpers */

  function emptyBlock(symbol, title, copy) {
    return `<div class="empty-state"><span class="empty-symbol">${esc(symbol)}</span><strong>${esc(title)}</strong><p>${esc(copy)}</p></div>`;
  }
  function notice(title, copy) {
    return `<div class="notice"><strong>${esc(title)}</strong><span>${esc(copy)}</span></div>`;
  }
  function chips(items, emptyText) {
    if (!items.length) return `<p class="fine-print">${esc(emptyText)}</p>`;
    return `<div class="suggestion-alternatives">${items.join("")}</div>`;
  }

  /* ----------------------------------------------- passenger: pickup points */

  function initPickupAssistant() {
    const pickup = $("pickup");
    const destination = $("destination");
    if (!pickup || !destination || $("pickupSuggestionBox")) return;

    const box = document.createElement("div");
    box.id = "pickupSuggestionBox";
    box.className = "assistive-suggestions";
    box.setAttribute("aria-live", "polite");
    destination.closest(".input-wrap")?.insertAdjacentElement("afterend", box);

    // One suggestion tray for the two inputs. A delayed answer must never
    // replace a newer query or move a stop the rider already picked.
    let revision = 0;
    const lookup = debounce(async (input, query, version) => {
      const selected = () => input === pickup ? window.goridePickupCoordinates : window.gorideDestinationCoordinates;
      if (version !== revision || selected()) return;
      const places = new Map();
      const add = place => {
        const key = place.name.toLowerCase();
        if (window.GoRidePricing.isPin(place) && !places.has(key)) places.set(key, place);
      };
      (window.gorideLocalMatches?.(query) || []).forEach(add);
      try {
        const data = await api("/api/places/suggest?q=" + encodeURIComponent(query));
        (data.places || []).forEach(add);
      } catch {
        // The built-in landmarks and map picker still work without the API.
      }
      if (version !== revision || selected() || input.value.trim() !== query) return;
      const list = [...places.values()].slice(0, 4);
      const label = input === pickup ? "pickup" : "destination";
      box.innerHTML = chips(list.map((place, index) =>
        `<button type="button" class="suggestion-chip" data-stop="${index}">${esc(place.name)}${place.area && place.name !== place.area ? " · " + esc(place.area) : ""}</button>`
      ), "No matching " + label + ". Use the map pin to choose this stop.");
      box.querySelectorAll("[data-stop]").forEach(button => {
        button.addEventListener("click", () => {
          GoRide.setStop(input.id, list[Number(button.dataset.stop)]);
          const next = input === pickup && !window.gorideDestinationCoordinates ? destination : input;
          next.focus({ preventScroll: true });
        });
      });
    });
    for (const input of [pickup, destination]) {
      const suggest = () => {
        revision++;
        box.replaceChildren();
        const query = input.value.trim();
        if (query.length >= 3) lookup(input, query, revision);
      };
      input.addEventListener("input", suggest);
      input.addEventListener("focus", suggest);
    }
  }

  // Fall back to the existing travel-time model only if road routing is unavailable.
  async function updateEta() {
    const line = $("routeSummary");
    const from = window.goridePickupCoordinates;
    const to = window.gorideDestinationCoordinates;
    const distanceKm = GoRide.distanceKm(from, to);
    const vehicle = $("vehicleType").value;
    if (!line || !distanceKm || window.gorideRoute) return;
    const current = () => from === window.goridePickupCoordinates && to === window.gorideDestinationCoordinates &&
      vehicle === $("vehicleType").value && !window.gorideRoute;
    try {
      const data = await api("/api/eta", { method: "POST", body: { distanceKm, vehicle } });
      if (current()) line.textContent = data.minutes
        ? `About ${data.minutes} min in transit · Road route unavailable`
        : "Both pins are set. Road time is unavailable.";
    } catch {
      if (current()) line.textContent = "Both pins are set. Road time is unavailable.";
    }
  }

  /* ------------------------------------------------ passenger: assistant box */

  function initBookingAssistant() {
    const status = $("rideStatus");
    if (!status || $("assistantAsk")) return;
    const panel = document.createElement("div");
    panel.className = "assistant-box";
    panel.innerHTML = `
      <label class="field-label" for="assistantAsk">Ask GoRide to set up the ride</label>
      <div class="assistant-row">
        <input id="assistantAsk" maxlength="300" placeholder="e.g. book a car from the airport to itahari, pay by cash">
        <button id="assistantSend" class="secondary-btn" type="button">Ask</button>
      </div>
      <p id="assistantReply" class="fine-print" aria-live="polite">The guide reads your sentence, fills the form and never guesses a place.</p>`;
    if ($("assistantSlot")) $("assistantSlot").append(panel);
    else status.insertAdjacentElement("beforebegin", panel);

    $("assistantSend").addEventListener("click", async () => {
      const question = $("assistantAsk").value.trim();
      const reply = $("assistantReply");
      if (!question) { reply.textContent = "Type what you need first."; return; }
      $("assistantSend").disabled = true;
      reply.textContent = "Reading your request…";
      try {
        const data = await api("/api/assistant/booking", { method: "POST", body: { question } });
        const draft = data.draft || {};
        if (draft.pickup?.name) GoRide.setStop("pickup", draft.pickup, false);
        if (draft.destination?.name) GoRide.setStop("destination", draft.destination, false);
        if (draft.vehicle) $("vehicleType").value = draft.vehicle === "Auto / E-rickshaw" ? "Auto" : draft.vehicle;
        if (draft.payment === "Digital") $("paymentMethod").value = "Digital payment";
        else if (draft.payment) $("paymentMethod").value = "Cash";
        reply.textContent = data.reply;
        $("vehicleType").dispatchEvent(new Event("change"));
        window.dispatchEvent(new Event("goride:route-preview"));
      } catch (error) {
        reply.textContent = error.message;
      } finally {
        $("assistantSend").disabled = false;
      }
    });
    $("assistantAsk").addEventListener("keydown", event => {
      if (event.key === "Enter") { event.preventDefault(); $("assistantSend").click(); }
    });
  }

  /* ----------------------------------------------- driver: earnings coach */

  async function loadEarnings() {
    const target = $("earningsBody");
    if (!target) return;
    target.innerHTML = `<p class="fine-print">Loading your coaching report…</p>`;
    try {
      const data = await api("/api/insights/earnings");
      if (!data.trips) {
        target.innerHTML =
          emptyBlock("₨", "No completed trips yet", "Finish a ride and your best hours, best areas and next-week projection appear here.") +
          `<p class="fine-print">The coach only reads your own completed rides.</p>`;
        return;
      }
      target.innerHTML = `
        <div class="assistive-metrics">
          <article><small>Trips (7 days)</small><strong>${esc(data.trips)}</strong><span>${esc(money(data.totalEarning))} earned</span></article>
          <article><small>Daily average</small><strong>${esc(money(data.dailyAverage))}</strong><span>Active days only</span></article>
          <article><small>Next week</small><strong>${esc(money(data.projectionNextWeek))}</strong><span>${data.growthRate >= 0 ? "▲" : "▼"} ${Math.abs(Math.round(data.growthRate * 100))}% trend</span></article>
        </div>
        <h3 class="subheading">Best hours</h3>
        ${chips((data.bestHours || []).map(item => `<span>${String(item.hour).padStart(2, "0")}:00 · ${esc(money(item.earning))}</span>`), "Not enough trips to rank hours yet.")}
        <h3 class="subheading">Best pickup areas</h3>
        ${chips((data.bestAreas || []).map(item => `<span>${esc(item.area)} · ${esc(money(item.earning))}</span>`), "Not enough trips to rank areas yet.")}
        <h3 class="subheading">Coach suggestions</h3>
        <ul class="assistive-list">${(data.suggestions || []).map(item => `<li>${esc(item)}</li>`).join("")}</ul>`;
    } catch (error) {
      target.innerHTML = `<p class="fine-print">${esc(error.message)}</p>`;
    }
  }

  function initEarningsCoach() {
    if (!isAdminPage() && role() !== "driver") return;
    if (isAdminPage() || $("earningsPanel")) return;
    const anchor = $("driverSuggestionPanel");
    const grid = anchor?.parentElement;
    if (!anchor || !grid) return;
    const panel = document.createElement("section");
    panel.id = "earningsPanel";
    panel.className = "panel";
    panel.innerHTML = `
      <div class="panel-heading"><div><p class="eyebrow">EARNINGS COACH</p><h2>Your week at a glance</h2></div><span class="round-icon">₨</span></div>
      <div id="earningsBody"><p class="fine-print">Loading your coaching report…</p></div>
      <button id="earningsRefresh" class="secondary-btn" type="button">Refresh report</button>
      <p class="fine-print">Built from your completed rides only. Forecasts are estimates, not guaranteed earnings.</p>`;
    anchor.insertAdjacentElement("afterend", panel);
    $("earningsRefresh").addEventListener("click", loadEarnings);
    loadEarnings();
  }

  /* ------------------------------------------- driver: document checker */

  function initDocumentChecker() {
    const form = $("applicationForm");
    if (!form || $("documentCheckRun")) return;
    const box = document.createElement("div");
    box.className = "assistive-doccheck";
    box.innerHTML = `
      <button id="documentCheckRun" class="secondary-btn" type="button">Check documents before submitting</button>
      <div id="documentCheckResult" class="fine-print" aria-live="polite">Checks the licence, number plate, vehicle and plan formats locally on the server.</div>`;
    form.querySelector(".primary-btn[type=submit]")?.insertAdjacentElement("beforebegin", box);

    $("documentCheckRun").addEventListener("click", async () => {
      const out = $("documentCheckResult");
      const plan = document.querySelector("input[name=driverSubscription]:checked")?.value;
      out.textContent = "Checking formats…";
      try {
        const data = await api("/api/applications/validate", {
          method: "POST",
          body: {
            name: $("driverName").value.trim(),
            phone: $("driverPhone").value.trim(),
            license: $("driverLicense").value.trim(),
            vehicle: $("driverVehicle").value,
            vehicleNumber: $("driverVehicleNumber").value.trim(),
            vehicleModel: $("driverVehicleModel").value.trim(),
            vehicleColor: $("driverVehicleColor").value.trim(),
            subscriptionPlan: plan || "demo_free"
          }
        });
        const parts = [];
        parts.push(data.ok
          ? `<strong class="doccheck-ok">All checks passed.</strong>`
          : `<strong class="doccheck-bad">${data.errors.length} field(s) need attention.</strong>`);
        parts.push(`<ul class="assistive-list">${data.errors.map(item => `<li><b>${esc(item.field)}</b>: ${esc(item.message)}</li>`).join("")}</ul>`);
        if (data.warnings.length) {
          parts.push(`<p class="fine-print">Advisory</p><ul class="assistive-list">${data.warnings.map(item => `<li>${esc(item.message)}</li>`).join("")}</ul>`);
        }
        out.innerHTML = parts.join("");
      } catch (error) {
        out.textContent = error.message;
      }
    });
  }

  /* ---------------------------------------------------- admin: dispatch */

  async function runMatching() {
    const out = $("matchResult");
    const rideId = $("matchRideId").value.trim();
    if (!out) return;
    if (!rideId) { out.innerHTML = `<p class="fine-print">Enter a ride ID to rank drivers.</p>`; return; }
    out.innerHTML = `<p class="fine-print">Ranking available drivers…</p>`;
    try {
      const data = await api("/api/admin/rides/" + encodeURIComponent(rideId) + "/candidates");
      if (!data.candidates.length) {
        out.innerHTML =
          emptyBlock("⌖", "No eligible drivers", "No approved online driver without an active ride is within 12 km of this pickup.") +
          (data.note ? `<p class="fine-print">${esc(data.note)}</p>` : "");
        return;
      }
      out.innerHTML = `
        <div class="admin-ops-table-wrap"><table class="admin-ops-table">
          <thead><tr><th>#</th><th>Driver</th><th>Distance</th><th>Score</th><th>Breakdown</th><th>Action</th></tr></thead>
          <tbody>${data.candidates.map((candidate, index) => `
            <tr><td>${index + 1}</td><td><strong>${esc(candidate.name || "Driver")}</strong><small>${esc(candidate.phone)}</small></td>
            <td>${esc(candidate.distanceKm)} km</td><td><strong>${esc(candidate.score)}</strong></td>
            <td><small>distance ${candidate.breakdown.distance} · rating ${candidate.breakdown.rating} · free ${candidate.breakdown.availability} · vehicle ${candidate.breakdown.vehicle} · fresh ${candidate.breakdown.freshness}</small></td>
            <td><button type="button" class="secondary-btn assign-driver-btn" data-driver-phone="${esc(candidate.phone)}" ${data.status !== "searching" ? "disabled" : ""}>Assign</button></td></tr>`).join("")}
          </tbody></table></div>
        <p class="fine-print">Ride status: ${esc(data.status)} · rank = distance 45%, rating 20%, availability 20%, vehicle 10%, location freshness 5%. Assignment persists the ride as accepted for the chosen driver.</p>`;
      out.querySelectorAll(".assign-driver-btn").forEach(button => {
        button.addEventListener("click", () => assignDriver(rideId, button.dataset.driverPhone, button));
      });
    } catch (error) {
      out.innerHTML = `<div class="admin-ops-error">${esc(error.message)}</div>`;
    }
  }

  async function assignDriver(rideId, driverPhone, button) {
    const out = $("matchResult");
    if (!out) return;
    const buttons = out.querySelectorAll(".assign-driver-btn");
    buttons.forEach(item => { item.disabled = true; });
    if (button) button.textContent = "Assigning…";
    out.insertAdjacentHTML("afterbegin", `<p class="fine-print">Assigning ride ${esc(rideId)} to ${esc(driverPhone)}…</p>`);
    try {
      const data = await api("/api/admin/rides/" + encodeURIComponent(rideId) + "/assign", {
        method: "POST",
        body: { driverPhone }
      });
      out.innerHTML = `<div class="notice"><strong>Ride assigned</strong><span>${esc(data.rideId)} is now accepted by ${esc(data.driverPhone)}. The driver can mark arrival, start and complete the trip.</span></div>`;
    } catch (error) {
      out.innerHTML = `<div class="admin-ops-error">${esc(error.message)}</div>`;
      runMatching();
    }
  }

  /* ------------------------------------------------- admin: risk + safety */

  async function loadRisk() {
    const out = $("riskResult");
    if (!out) return;
    out.innerHTML = `<p class="fine-print">Reading safety events and fraud signals…</p>`;
    try {
      const data = await api("/api/admin/risk");
      const events = data.safetyEvents || [];
      const watchlist = data.watchlist || [];
      out.innerHTML = `
        <h3 class="subheading">Safety events</h3>
        ${events.length ? `<div class="admin-ops-table-wrap"><table class="admin-ops-table">
          <thead><tr><th>Ride</th><th>Kind</th><th>Severity</th><th>Detail</th><th>When</th></tr></thead>
          <tbody>${events.map(event => `<tr><td><strong>${esc(event.ride_id || "—")}</strong><small>${esc(event.driver_phone || "")}</small></td><td>${esc(event.kind)}</td><td><span class="application-status">${esc(event.severity)}</span></td><td><small>${esc(JSON.stringify(event.detail || {}))}</small></td><td>${esc(new Date(event.created_at).toLocaleString())}</td></tr>`).join("")}</tbody>
        </table></div>` : emptyBlock("✓", "No safety events", "Speeding, route deviations and long stops appear here after a safety scan.")}
        <h3 class="subheading">Fraud watchlist</h3>
        ${watchlist.length ? `<div class="admin-ops-table-wrap"><table class="admin-ops-table">
          <thead><tr><th>Driver</th><th>Score</th><th>Level</th><th>Signals</th></tr></thead>
          <tbody>${watchlist.map(entry => `<tr><td><strong>${esc(entry.phone)}</strong></td><td><strong>${esc(entry.score)}</strong></td><td><span class="application-status">${esc(entry.level)}</span></td><td><small>${esc(entry.signals.map(signal => signal.signal).join(", "))}</small></td></tr>`).join("")}</tbody>
        </table></div>` : emptyBlock("◎", "No fraud signals", "Cancellation bursts, high decline rates and zero-fare completions are scored here.")}`;
    } catch (error) {
      out.innerHTML = `<div class="admin-ops-error">${esc(error.message)}</div>`;
    }
  }

  async function runSafetyScan() {
    const out = $("safetyScanResult");
    const rideId = $("safetyRideId").value.trim();
    if (!out) return;
    if (!rideId) { out.innerHTML = `<p class="fine-print">Enter a ride ID to run the GPS rules.</p>`; return; }
    out.innerHTML = `<p class="fine-print">Running GPS rules…</p>`;
    try {
      const data = await api("/api/admin/safety/scan", { method: "POST", body: { rideId } });
      out.innerHTML = data.events.length
        ? `<ul class="assistive-list">${data.events.map(event => `<li><b>${esc(event.kind)}</b> (${esc(event.severity)}) · ${esc(JSON.stringify(event.detail))}</li>`).join("")}</ul>`
        : `<p class="fine-print">No anomalies detected for ${esc(rideId)}. Events are stored in the safety log.</p>`;
      loadRisk();
    } catch (error) {
      out.innerHTML = `<div class="admin-ops-error">${esc(error.message)}</div>`;
    }
  }

  /* ------------------------------------------------------ admin: demand */

  async function loadDemand() {
    const out = $("demandResult");
    if (!out) return;
    out.innerHTML = `<p class="fine-print">Forecasting demand…</p>`;
    try {
      const data = await api("/api/admin/insights/demand");
      if (!data.areas.length) {
        out.innerHTML = emptyBlock("↗", "No rides in the last 7 days", "Demand appears once passengers request rides; the forecast then projects the next three hours.");
        return;
      }
      out.innerHTML = `
        <div class="admin-ops-table-wrap"><table class="admin-ops-table">
          <thead><tr><th>Pickup area</th><th>Rides (7d)</th><th>Avg / hour</th><th>Trend</th><th>Next hours</th></tr></thead>
          <tbody>${data.areas.map(area => `<tr><td><strong>${esc(area.area)}</strong></td><td>${esc(area.observed)}</td><td>${esc(area.averagePerHour)}</td><td>${esc(area.direction)}</td><td><small>${area.forecast.map(slot => `${esc(slot.hour.slice(11))}:00 → ${esc(slot.expectedRides)}`).join(" · ")}</small></td></tr>`).join("")}</tbody>
        </table></div>`;
    } catch (error) {
      out.innerHTML = `<div class="admin-ops-error">${esc(error.message)}</div>`;
    }
  }

  /* ------------------------------------------------------------- mounting */

  function mountAdmin() {
    const view = $("adminView");
    if (!view || $("assistiveAdminPanel")) return;
    const panel = document.createElement("section");
    panel.id = "assistiveAdminPanel";
    panel.className = "panel";
    panel.innerHTML = `
      <div class="panel-heading"><div><p class="eyebrow">DISPATCH &amp; RISK</p><h2>Assistive operations</h2></div><span class="round-icon">✦</span></div>
      ${notice("Admin-only tools", "Matching, safety, fraud and demand read live operational rows. No authentication secrets are shown.")}
      <div class="assistive-tabs">
        <button type="button" class="active" data-assistive-tab="matching">Driver matching</button>
        <button type="button" data-assistive-tab="risk">Risk &amp; safety</button>
        <button type="button" data-assistive-tab="demand">Demand forecast</button>
      </div>
      <div data-assistive-pane="matching">
        <label class="field-label" for="matchRideId">Ride ID</label>
        <div class="assistant-row"><input id="matchRideId" maxlength="80" placeholder="Paste a ride ID from the Rides table"><button id="matchRun" class="secondary-btn" type="button">Rank drivers</button></div>
        <div id="matchResult" class="assistive-result">${emptyBlock("⌖", "No ride selected", "Enter a ride ID to rank the nearest eligible drivers.")}</div>
      </div>
      <div data-assistive-pane="risk" hidden>
        <div class="assistant-row"><input id="safetyRideId" maxlength="80" placeholder="Ride ID for a safety scan"><button id="safetyScan" class="secondary-btn" type="button">Run safety scan</button></div>
        <div id="safetyScanResult" class="fine-print"></div>
        <div id="riskResult" class="assistive-result"><p class="fine-print">Loading risk signals…</p></div>
      </div>
      <div data-assistive-pane="demand" hidden>
        <button id="demandRefresh" class="secondary-btn" type="button">Refresh forecast</button>
        <div id="demandResult" class="assistive-result"><p class="fine-print">Loading demand forecast…</p></div>
      </div>`;
    view.insertAdjacentElement("afterbegin", panel);

    panel.querySelectorAll("[data-assistive-tab]").forEach(button => {
      button.addEventListener("click", () => {
        panel.querySelectorAll("[data-assistive-tab]").forEach(tab => tab.classList.toggle("active", tab === button));
        panel.querySelectorAll("[data-assistive-pane]").forEach(pane => {
          pane.hidden = pane.dataset.assistivePane !== button.dataset.assistiveTab;
        });
      });
    });

    $("matchRun").addEventListener("click", runMatching);
    $("matchRideId").addEventListener("keydown", event => { if (event.key === "Enter") runMatching(); });
    $("safetyScan").addEventListener("click", runSafetyScan);
    $("demandRefresh").addEventListener("click", loadDemand);
    loadRisk();
    loadDemand();
  }

  function mountPassenger() {
    initPickupAssistant();
    initBookingAssistant();
  }

  window.addEventListener("goride:route-unavailable", updateEta);
  window.addEventListener("goride:route-preview", () => {
    if (!window.GoRideMap) updateEta();
  });
  $("vehicleType")?.addEventListener("change", updateEta);

  function mount() {
    const current = role();
    if (!current) return;
    if (isAdminPage()) {
      if (current === "admin") mountAdmin();
      return;
    }
    // Drivers can book in passenger mode too, so they get the same booking helpers.
    if (current === "passenger" || current === "driver") mountPassenger();
    if (current === "driver") { initEarningsCoach(); initDocumentChecker(); }
    if (current === "passenger") initDocumentChecker();
  }

  // The app announces the resolved session after /api/auth/session.
  window.addEventListener("goride:authenticated", mount);
  document.addEventListener("goride:authenticated", mount);
  let attempts = 0;
  const waitForSession = setInterval(() => {
    attempts += 1;
    if (role()) { clearInterval(waitForSession); mount(); }
    else if (attempts > 40) clearInterval(waitForSession);
  }, 250);
  if (role()) mount();
})();
