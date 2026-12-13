/* GoRide frontend: every record is read from and written to the Postgres API. */
const $ = id => document.getElementById(id);
const money = n => `NPR ${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;
const isAdminPage = () => /^\/admin(?:\.html)?\/?$/.test(location.pathname);
const AUTH_SESSION_PATH = isAdminPage() ? "/api/admin/session" : "/api/auth/session";
const pricing = window.GoRidePricing;

let session = null;
let state = {
  user: null,
  application: null,
  applications: [],
  rides: [],
  driver: { online: false, wallet: 0, completedRides: 0 },
  locations: [],
  driverQr: ""
};
let reviewApplicationId = null;
// Server time minus browser time, so offer countdowns are right even on a phone with a wrong clock.
let serverClockOffset = 0;
const offerWindows = new Map();

const ACTIVE_RIDE_STATUSES = ["accepted", "arrived", "in_progress"];
const PASSENGER_TRACKED_RIDE_STATUSES = ["searching", ...ACTIVE_RIDE_STATUSES];

function readSession() {
  // Authentication is held in the signed, HttpOnly Neon Auth cookie.
  return null;
}

function getSession() {
  return session ? session.user : null;
}

function setSession(next) {
  session = next && next.user ? next : null;
  if (!session) window.dispatchEvent(new Event("goride:signed-out"));
}

async function api(pathname, { method = "GET", body, signal } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";

  const response = await fetch(pathname, {
    method, signal,
    credentials: "same-origin",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });

  let data = null;
  try {
    data = await response.json();
  } catch {}

  if (response.status === 401) {
    setSession(null);
    if (isAdminPage() && document.body.classList.contains("admin-authenticated")) location.replace("/admin");
    if (!isAdminPage() && !location.pathname.endsWith("/auth.html")) location.replace("/auth.html");
    throw new Error("Please sign in again.");
  }
  if (!response.ok) throw new Error((data && data.error) || `Request failed (${response.status}).`);
  return data;
}

let nextRefresh = 0;
let lastApplied = 0;
async function refresh() {
  if (!session) return;
  const request = ++nextRefresh;
  const snapshot = await api("/api/state");
  if (request < lastApplied) return;
  lastApplied = request;
  const previousRides = new Map((state.rides || []).map(ride => [ride.id, ride]));
  state = snapshot;
  if (state.serverTime) serverClockOffset = Date.parse(state.serverTime) - Date.now();
  if (state.user) setSession({ user: state.user });
  renderProfileButton();
  render();
  window.dispatchEvent(new Event("goride:state-updated"));
  if (window.GoRideAlerts) {
    for (const ride of state.rides || []) {
      const event = window.GoRideProgress.eventFor(previousRides.get(ride.id), ride, getSession(), Date.now() + serverClockOffset);
      if (event) window.GoRideAlerts.notify(event);
    }
  }
}

async function bootstrap() {
  try {
    const auth = await api(AUTH_SESSION_PATH);
    if (!auth.user) {
      if (isAdminPage()) return;
      location.replace("/auth.html");
      return;
    }
    // A passenger/driver session must not redirect away from the admin login.
    // Leave the dedicated login gate visible; the admin sign-in form can replace
    // this session, and the server still enforces admin-only API permissions.
    if (isAdminPage() && auth.user.role !== "admin") return;
    setSession({ user: auth.user });
    document.body.classList.toggle("admin-authenticated", isAdminPage());
    window.dispatchEvent(new CustomEvent("goride:authenticated", { detail: { role: auth.user.role } }));
    document.querySelectorAll(".role-tab").forEach(tab => {
      tab.hidden = auth.user.role === "admin"
        ? tab.dataset.view === "admin"
        // Drivers can also ride, so they keep the passenger view as well as their own.
        : tab.dataset.view !== auth.user.role && !(auth.user.role === "driver" && tab.dataset.view === "passenger");
    });
    const initialView = auth.user.role === "admin" && !isAdminPage()
      ? "passenger"
      : auth.user.role;
    document.querySelectorAll(".view").forEach(view => {
      view.classList.toggle("active", view.id === initialView + "View");
    });
    await refresh();
  } catch (error) {
    if (!isAdminPage() && !location.pathname.endsWith("/auth.html")) location.replace("/auth.html");
  }
}

window.GoRide = {
  api,
  refresh,
  getSession,
  setSession,
  clearSession: () => setSession(null),
  state: () => state,
  estimateFare: (...args) => estimateFare(...args),
  distanceKm: pricing.distanceKm,
  setStop,
  statusLabel,
  escapeHTML,
  money
};

function escapeHTML(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}

function safeQrImage(value) {
  return typeof value === "string" && /^data:image\/(png|jpeg|webp);base64,/i.test(value) ? value : "";
}

function statusLabel(status) {
  return (
    {
      pending: "Pending",
      under_review: "Under review",
      action_required: "Action required",
      approved: "Approved",
      rejected: "Rejected",
      suspended: "Suspended"
    }[status] || "Pending"
  );
}

function setStatus(message, good = false, searching = false, error = false) {
  const box = $("rideStatus");
  box.textContent = message;
  box.className = "status-box" + (good ? " success" : "") + (searching ? " searching" : "") + (error ? " error" : "");
}

function switchView(view) {
  const current = getSession();
  if (!current || (current.role !== view &&
      !(current.role === "admin" && !isAdminPage() &&
        ["passenger", "driver"].includes(view)) &&
      !(current.role === "driver" && view === "passenger"))) return;
  document.querySelectorAll(".role-tab").forEach(tab => tab.classList.toggle("active", tab.dataset.view === view));
  Object.entries({ passenger: $("passengerView"), driver: $("driverView"), admin: $("adminView") }).forEach(([key, element]) => {
    if (element) element.classList.toggle("active", key === view);
  });
  render();
}

document.querySelectorAll(".role-tab").forEach(tab => tab.addEventListener("click", () => switchView(tab.dataset.view)));

const vehicle = $("vehicleType");
const bookingButton = $("bookingForm").querySelector('[type="submit"]');
let sendingRide = false;

function currentTrip() {
  return state.rides.find(ride => ride.passengerPhone === getSession()?.phone &&
    PASSENGER_TRACKED_RIDE_STATUSES.includes(ride.status));
}

function setStop(kind, place, preview = true) {
  const input = $(kind);
  input.value = place.name;
  // Notify GPS and suggestions of a deliberate edit, then attach the selected pin.
  input.dispatchEvent(new Event("input", { bubbles: true }));
  if (!pricing.isPin(place)) return;
  const point = { lat: place.lat, lng: place.lng };
  if (kind === "pickup") {
    window.goridePickupCoordinates = point;
    window.GoRideMap?.movePickupPin(point.lat, point.lng);
  } else {
    window.gorideDestinationCoordinates = point;
    if ($("cityQuery")) $("cityQuery").value = place.name;
    window.GoRideMap?.moveDestinationPin(point.lat, point.lng, place.name);
  }
  updateFare();
  if (preview) window.dispatchEvent(new Event("goride:route-preview"));
}

function estimateFare(type, pickup = window.goridePickupCoordinates, destination = window.gorideDestinationCoordinates) {
  return pricing.quote(type, pickup, destination)?.fare ?? null;
}

function updateFare() {
  const quote = pricing.quote(vehicle.value, window.goridePickupCoordinates, window.gorideDestinationCoordinates);
  $("fare").textContent = quote ? money(quote.fare) : "—";
  const detail = $("fareBasis");
  if (detail) detail.textContent = quote
    ? `${money(quote.base)} + ${money(quote.rate)}/km · ${quote.km.toFixed(2)} km straight line`
    : "Select two different stops to see your fare.";
  window.dispatchEvent(new CustomEvent("goride:fare-updated"));
}

function syncBookingButton() {
  const active = currentTrip();
  bookingButton.disabled = sendingRide || Boolean(active);
  if (!sendingRide) bookingButton.textContent = active ? "Ride already requested" : "Request ride";
}

vehicle.addEventListener("change", updateFare);
function updatePreferences() {
  if (!$("preferenceSummary")) return;
  $("preferenceSummary").textContent = [
    $("preferFemaleDriver")?.checked ? "Female driver" : "",
    $("quietRide").checked ? "Quiet" : "",
    $("chatOnly").checked ? "Chat" : ""
  ].filter(Boolean).join(" · ");
}
for (const id of ["quietRide", "chatOnly", "preferFemaleDriver"]) $(id)?.addEventListener("change", updatePreferences);
updatePreferences();
for (const id of ["pickup", "destination"]) {
  $(id).addEventListener("input", () => {
    if (!sendingRide) setStatus("");
  });
}

$("bookingForm").addEventListener("submit", async event => {
  event.preventDefault();
  if (sendingRide || currentTrip()) return;
  const pickup = $("pickup").value.trim();
  const destination = $("destination").value.trim();
  const pickupCoords = window.goridePickupCoordinates;
  const destinationCoords = window.gorideDestinationCoordinates;
  const expectedFare = estimateFare(vehicle.value, pickupCoords, destinationCoords);
  if (!pickup || !destination || expectedFare === null) {
    const missing = !pricing.isPin(pickupCoords) ? "pickup" : "destination";
    const message = pricing.isPin(pickupCoords) && pricing.isPin(destinationCoords)
      ? "Choose different pickup and destination pins."
      : `Select your ${missing} from suggestions or choose it on the map.`;
    if ($("routeSummary")) $("routeSummary").textContent = message;
    setStatus(message, false, false, true);
    $(missing).focus();
    return;
  }
  if ($("fare").textContent !== money(expectedFare)) {
    updateFare();
    setStatus("Your fare changed. Review it before you request a ride.", false, false, true);
    return;
  }
  sendingRide = true;
  $("bookingForm").inert = true;
  syncBookingButton();
  bookingButton.classList.add("is-searching");
  bookingButton.setAttribute("aria-busy", "true");
  bookingButton.innerHTML = '<span class="button-spinner" aria-hidden="true"></span> Sending request…';
  setStatus("Sending your ride request…", false, true);
  let ride;
  try {
    ride = await api("/api/rides", {
      method: "POST",
      body: { pickup, destination, vehicle: vehicle.value, payment: $("paymentMethod").value,
        requestedFemaleDriver: Boolean($("preferFemaleDriver")?.checked),
        verifyPickup: $("verifyPickup")?.checked, quietRide: $("quietRide")?.checked, chatOnly: $("chatOnly")?.checked,
        pickupNote: $("pickupNote")?.value.trim(), pickupCoords, destinationCoords, expectedFare }
    });
    // A poll started before the POST must not erase our newly saved ride.
    lastApplied = ++nextRefresh;
    if (!state.rides.some(item => item.id === ride.id)) state.rides.unshift(ride);
  } catch (err) {
    // The request may have committed even if its response never reached us.
    await refresh().catch(() => {});
    if (currentTrip()) window.GoRideSheet?.setState("idle");
    else setStatus(err.message, false, false, true);
    return;
  } finally {
    sendingRide = false;
    $("bookingForm").inert = false;
    bookingButton.classList.remove("is-searching");
    bookingButton.removeAttribute("aria-busy");
    syncBookingButton();
  }

  for (const id of ["verifyPickup", "quietRide", "chatOnly"]) {
    if ($(id)) $(id).checked = false;
  }
  updatePreferences();
  if ($("pickupNote")) {
    $("pickupNote").value = "";
    $("pickupNote").dispatchEvent(new Event("input"));
  }
  render();
  const confirmation = `Request ${ride.id} sent for ${money(ride.fare)}. Waiting for a driver to accept.`;
  setStatus(confirmation, true);
  refresh().catch(() => {}); // The live card is already usable if the next poll fails.
  window.dispatchEvent(new CustomEvent("goride:voice-response", { detail: confirmation }));
  if (window.speechSynthesis) {
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(confirmation));
  }
});

$("availabilityToggle").addEventListener("click", async () => {
  try {
    await api("/api/driver/availability", { method: "POST", body: { online: !state.driver.online } });
    await refresh();
    if (state.driver.online) {
      window.dispatchEvent(new CustomEvent("goride:driver-online"));
    }
  } catch (err) {
    $("availabilityHelp").textContent = err.message;
  }
});

$("driverApply").addEventListener("click", () => {
  const app = state.application;
  const title = $("driverApplicationTitle");
  const intro = $("driverApplicationIntro");
  const statusBox = $("driverApplicationStatus");
  const form = $("applicationForm");
  form.reset();
  form.querySelectorAll("input,select").forEach(element => (element.disabled = false));
  const currentUser = getSession();
  $("driverName").value = currentUser?.name || "";
  $("driverPhone").value = currentUser?.phone || "";
  $("driverName").readOnly = true;
  $("driverPhone").readOnly = true;
  const submitButton = form.querySelector('[type="submit"]');
  submitButton.disabled = false;

  if (app) {
    $("driverName").value = app.name || "";
    $("driverPhone").value = app.phone || "";
    $("driverLicense").value = app.license || "";
    $("driverVehicleNumber").value = app.vehicleNumber || "";
    $("driverVehicle").value = app.vehicle || "Bike";
    $("driverVehicleModel").value = app.vehicleModel || "";
    $("driverVehicleColor").value = app.vehicleColor || "";
    renderDriverSubscriptionOptions(app.vehicle || "Bike", app.subscriptionPlan || "demo_free");
    $("driverPhone").readOnly = true;
    $("applicationMessage").textContent =
      app.status === "action_required"
        ? "The admin requested corrections. Update the fields and resubmit your application."
        : `Your application is ${statusLabel(app.status)}.`;
    submitButton.textContent = app.status === "action_required" ? "Resubmit corrected application" : "Close application details";
    title.textContent = app.status === "action_required" ? "Update your application" : "Your driver application";
    intro.textContent = app.status === "action_required"
      ? "An administrator requested changes. Update the details below and resubmit for review."
      : "Review the details you submitted and check the latest application status.";
    statusBox.classList.remove("hidden");
    statusBox.innerHTML = `<strong>${escapeHTML(statusLabel(app.status))}</strong><span>${escapeHTML(app.adminNote || (app.status === "approved" ? "Your driver application is approved." : "Your application is saved. You can close this window while it is being reviewed."))}</span>`;
    if (app.status !== "action_required") {
      form.querySelectorAll("input,select").forEach(element => (element.disabled = true));
      submitButton.disabled = false;
    }
  } else {
    title.textContent = "Become a GoRide driver";
    intro.textContent = "Add your driver and vehicle details. Your application will be reviewed before you can receive rides.";
    statusBox.classList.add("hidden");
    statusBox.innerHTML = "";
    renderDriverSubscriptionOptions($("driverVehicle").value, "demo_free");
    $("applicationMessage").textContent = "Complete the form and choose a subscription plan.";
    submitButton.textContent = "Submit application";
  }
  $("applicationDialog").showModal();
});

$("closeApplication").addEventListener("click", () => $("applicationDialog").close());

$("applicationForm").addEventListener("submit", async event => {
  event.preventDefault();
  const message = $("applicationMessage");
  if (state.application && state.application.status !== "action_required") {
    $("applicationDialog").close();
    return;
  }
  try {
    const license = $("driverLicense").value.trim();
    const vehicleNumber = $("driverVehicleNumber").value.trim();
    const vehicleModel = $("driverVehicleModel").value.trim();
    const vehicleColor = $("driverVehicleColor").value.trim();
    const selectedPlan = document.querySelector('input[name="driverSubscription"]:checked');
    if (!selectedPlan) throw new Error("Choose a subscription plan.");
    if (!license || !vehicleNumber || !vehicleModel || !vehicleColor) {
      message.textContent = "Complete all required driver and vehicle fields.";
      return;
    }
    await api("/api/applications", {
      method: "POST",
      body: {
        license,
        vehicle: $("driverVehicle").value,
        vehicleNumber,
        vehicleModel,
        vehicleColor,
        subscriptionPlan: document.querySelector('input[name="driverSubscription"]:checked')?.value || "demo_free"
      }
    });
    await refresh();
    message.textContent = "Application saved. It is pending admin review.";
    $("driverApplicationTitle").textContent = "Application submitted";
    $("driverApplicationIntro").textContent = "Your details have been sent to GoRide for review.";
    $("driverApplicationStatus").classList.remove("hidden");
    $("driverApplicationStatus").innerHTML = "<strong>Pending review</strong><span>You can close this window. Your driver dashboard will show any status updates.</span>";
    $("applicationForm").reset();
    $("applicationForm").querySelector('[type="submit"]').textContent = "Submit application";
  } catch (err) {
    message.textContent = err.message;
  }
});

async function rideAction(id, action, extra = {}) {
  const actionButtons = [...document.querySelectorAll("#requestCard button, #activeRide button, #passengerActiveRide button")];
  actionButtons.forEach(button => { button.disabled = true; });
  // Show errors on the card for this ride: a driver may also be the passenger on a ride they booked.
  const actedRide = (state.rides || []).find(ride => ride.id === id);
  const host = actedRide && actedRide.passengerPhone && actedRide.passengerPhone === getSession()?.phone ? $("passengerActiveRide") : $("activeRide");
  host?.querySelector(".ride-action-error")?.remove();
  try {
    if (action === "accept" && $("requestCard")) {
      const button = $("acceptRide");
      if (button) button.textContent = "Accepting…";
    }
    await api(`/api/rides/${encodeURIComponent(id)}`, { method: "PATCH", body: { action, ...extra } });
    await refresh();
    if (action === "accept") {
      const notice = document.createElement("p");
      notice.className = "ride-action-confirmation";
      notice.setAttribute("role", "status");
      notice.textContent = "Ride accepted. Your active trip is now shown below.";
      $("activeRide")?.prepend(notice);
      setTimeout(() => notice.remove(), 5000);
    }
    return true;
  } catch (err) {
    const notice = document.createElement("p");
    notice.className = "ride-action-error";
    notice.setAttribute("role", "alert");
    notice.textContent = err.message || "The ride could not be updated. Please refresh and try again.";
    (host && !host.classList.contains("hidden") ? host : $("requestCard"))?.prepend(notice);
    if (action === "start") {
      $("startPin")?.select();
      await refresh().catch(() => {});
    }
    return false;
  } finally {
    actionButtons.forEach(button => {
      if (!button.isConnected) return;
      button.disabled = false;
      if (button.id === "acceptRide") button.textContent = "Accept ride";
    });
  }
}


const subscriptionCatalog={
 Car:[{value:"daily",label:"Daily",price:100,days:1},{value:"monthly",label:"Monthly",price:2000,days:30},{value:"yearly",label:"Yearly",price:20000,days:365}],
 Bike:[{value:"daily",label:"Daily",price:40,days:1},{value:"weekly",label:"Weekly",price:250,days:7},{value:"monthly",label:"Monthly",price:900,days:30}],
 "Auto / E-rickshaw":[{value:"daily",label:"Daily",price:40,days:1},{value:"weekly",label:"Weekly",price:250,days:7},{value:"monthly",label:"Monthly",price:900,days:30}]
};
function renderDriverSubscriptionOptions(type,selected="demo_free"){
 const host=document.querySelector(".subscription-picker");if(!host)return;
 const plans=subscriptionCatalog[type]||subscriptionCatalog.Bike;
 host.innerHTML='<legend class="field-label">Choose a driver subscription</legend>'+
 plans.map((p,i)=>`<label class="subscription-option"><input type="radio" name="driverSubscription" value="${p.value}" ${i===0?'required':''} ${selected===p.value?'checked':''}><span><strong>${p.label}</strong><b>NPR ${p.price.toLocaleString("en-IN")}</b><small>Valid for ${p.days} day(s)</small></span></label>`).join("")+
 `<label class="subscription-option demo-plan"><input type="radio" name="driverSubscription" value="demo_free" ${selected==="demo_free"?"checked":""}><span><strong>Free demo</strong><b>NPR 0</b><small>Testing only · no payment</small></span></label>`;
}
function subscriptionSummary(type,value){if(value==="demo_free"||!value)return "Free demo · NPR 0";const p=(subscriptionCatalog[type]||[]).find(x=>x.value===value);return p?`${p.label} · NPR ${p.price.toLocaleString("en-IN")}`:"Not selected";}
$("driverVehicle").addEventListener("change",()=>{const v=document.querySelector('input[name="driverSubscription"]:checked')?.value||"demo_free";renderDriverSubscriptionOptions($("driverVehicle").value,v);});
async function renderDriverSuggestions(){
 const host=$("driverSuggestionContent");if(!host)return;
 if(getSession()?.role!=="driver"){host.innerHTML="<p>Sign in with a driver account to see area suggestions.</p>";return;}
 const rides=state.rides.filter(r=>r.status==="searching" && r.offerExpiresAt);
 let drivers=[];
 if(rides.length)try{drivers=await api("/api/locations");}catch{}
 const groups=new Map();
 rides.forEach(r=>{const c=r.pickupCoords;const key=c?`${Number(c.lat).toFixed(2)}:${Number(c.lng).toFixed(2)}`:String(r.pickup||"Unknown").toLowerCase().trim();if(!groups.has(key))groups.set(key,{label:r.pickup||"Pickup area",count:0,coords:c||null});groups.get(key).count++;});
 const ranked=[...groups.values()].map(g=>{const nearby=g.coords?drivers.filter(d=>Math.hypot((d.lat-g.coords.lat)*111,(d.lng-g.coords.lng)*100)<=2.5).length:0;return {...g,nearby,score:g.count/(nearby+1)};}).sort((a,b)=>b.score-a.score||b.count-a.count);
 if(!ranked.length){host.innerHTML="<strong>No current demand signal</strong><p>Suggestions appear automatically when ride requests are available in the database.</p>";return;}
 const best=ranked[0];host.innerHTML=`<div class="suggestion-main"><span class="suggestion-pin">↗</span><div><strong>Move toward this pickup area</strong><h3>${escapeHTML(best.label)}</h3><p>${best.count} open request(s) · ${best.nearby} nearby driver(s)</p></div></div><p class="suggestion-advice">This area has the strongest current request-to-driver signal in available GoRide data.</p>`;
}
// Drafts stay local until the user presses Send. Both languages travel in the
// normal ride chat, so no location or conversation goes to a translation API.
const pickupPhrases = [
  ["Which gate are you at?", "तपाईं कुन गेटमा हुनुहुन्छ?"],
  ["I’m at the main gate.", "म मुख्य गेटमा छु।"],
  ["I’ll be there in two minutes.", "म दुई मिनेटमा आइपुग्छु।"]
];

function renderChatPanel(ride, hostId) {
  const host = $(hostId);
  let panel = host.querySelector(".goride-chat-panel");
  if (!panel) {
    panel = document.createElement("section");
    panel.className = "goride-chat-panel panel";
    panel.innerHTML = `<h3>Ride chat</h3><div class="trip-messages" role="log" aria-label="Messages"></div>
      ${["accepted", "arrived"].includes(ride.status)
        ? `<details class="pickup-phrases"><summary>Quick replies · <span lang="ne">छिटो जवाफ</span></summary>
            ${pickupPhrases.map(([en, ne], index) => `<button type="button" data-phrase="${index}">${en}<span lang="ne">${ne}</span></button>`).join("")}
           </details>` : ""}
      <form><input maxlength="300" aria-label="Message your ride partner" placeholder="Message your ride partner" required>
      <button class="primary-btn" type="submit">Send</button></form>`;
    host.appendChild(panel);
    panel.querySelectorAll("[data-phrase]").forEach(button => {
      button.onclick = () => {
        const input = panel.querySelector("input");
        const phrase = pickupPhrases[Number(button.dataset.phrase)].join(" ");
        const draft = [input.value.trim(), phrase].filter(Boolean).join(" ");
        if (draft.length <= input.maxLength) {
          input.value = draft;
          button.closest("details").open = false;
        } else {
          input.setCustomValidity("Shorten your draft before adding a quick reply.");
          input.reportValidity();
          input.setCustomValidity("");
        }
        input.focus();
      };
    });
    panel.querySelector("form").addEventListener("submit", async event => {
      event.preventDefault();
      const input = event.currentTarget.querySelector("input");
      const message = input.value.trim();
      if (message && await rideAction(ride.id, "chat", { message }) && input.value.trim() === message) input.value = "";
    });
  }
  const messages = ride.chat || [];
  const log = panel.querySelector(".trip-messages");
  if (log.dataset.count === String(messages.length)) return;
  log.dataset.count = String(messages.length);
  log.innerHTML = messages.map(message =>
    `<p><b>${escapeHTML(message.sender)}</b> ${escapeHTML(message.text)}</p>`
  ).join("") || "<p>No messages yet.</p>";
  log.scrollTop = log.scrollHeight;
}

function preferenceLabels(ride) {
  const requests = [ride.quietRide && "Quiet ride", ride.chatOnly && "Use chat for pickup"].filter(Boolean);
  return requests.length ? `<div class="trip-preferences">${requests.map(text => `<span>${text}</span>`).join("")}</div>` : "";
}

function passengerPickup(ride) {
  const car = ride.driverVehicle;
  const vehicleInfo = car
    ? `<p class="trip-plate"><strong>${escapeHTML(car.plate)}</strong> ${escapeHTML([car.color, car.model].filter(Boolean).join(" "))}</p>`
    : "";
  let verification = "";
  if (ride.pinLocked) {
    verification = '<div class="pickup-check"><b>PIN locked</b><p>Check the vehicle before generating a new code.</p><button class="secondary-btn" id="resetPickup">Get a new PIN</button></div>';
  } else if (ride.pickupPin) {
    verification = `<div class="pickup-check"><span>Pickup PIN</span><strong class="pickup-code">${escapeHTML(ride.pickupPin)}</strong>
      <p>Check the driver and plate first. Give this PIN in person only. Keep sign-in codes private.</p></div>`;
  } else if (ride.pinRequired) {
    verification = '<p class="pickup-check">Your pickup PIN will appear when the driver arrives.</p>';
  }
  return vehicleInfo + verification + preferenceLabels(ride);
}

function renderDriverTrip(active) {
  const card = $("activeRide");
  card.classList.toggle("hidden", !active);
  if (!active) {
    card.replaceChildren();
    delete card.dataset.tripKey;
    return;
  }
  // Keep the PIN and chat fields mounted during polling and incoming messages.
  const key = [active.id, active.status, active.pinRequired, active.pinLocked, active.quietRide, active.chatOnly].join("|");
  if (card.dataset.tripKey !== key) {
    card.dataset.tripKey = key;
    const nextStep = {
      accepted: { action: "arrive", label: "Mark arrived", message: "Driver accepted · travelling to pickup" },
      arrived: { action: "start", label: "Start trip", message: "Driver arrived · ready to start" },
      in_progress: { action: "complete", label: "Complete trip", message: "Trip in progress" }
    }[active.status];
    const needsPin = active.status === "arrived" && active.pinRequired;
    const pinField = needsPin && !active.pinLocked
      ? `<label class="driver-pin" for="startPin">Passenger’s pickup PIN
           <input id="startPin" inputmode="numeric" pattern="[0-9०-९]{4}" maxlength="4" required autocomplete="off" placeholder="4 digits">
           <small>Ask in person at pickup. Never ask for a sign-in code.</small></label>`
      : "";
    card.innerHTML = `<span class="live-badge"><i></i> ${escapeHTML(nextStep.message)}</span>
      <h3>Active passenger trip</h3>
      <p><b>Passenger</b> ${escapeHTML(active.passengerName || "Passenger")}</p>
      <p><b>Pickup</b> ${escapeHTML(driverPickupLabel(active.pickup))}</p>
      <p><b>Destination</b> ${escapeHTML(active.destination)}</p>
      <p><b>Vehicle</b> ${escapeHTML(active.vehicle)} · <b>Fare</b> ${money(active.fare)}</p>
      <p class="fine-print">Ride ${escapeHTML(active.id)}</p>
      ${preferenceLabels(active)}
      ${active.pinRequired && !needsPin ? '<p class="pickup-check">A pickup PIN is required after arrival.</p>' : ""}
      <form id="driverNextStep">${pinField}
        ${active.pinLocked ? '<p class="pickup-check" role="status">PIN locked. Ask the passenger to generate a new one.</p>' : ""}
        <div class="button-row">
          ${active.pinLocked ? "" : `<button type="submit" id="advanceRide" class="primary-btn">${needsPin ? "Verify and start" : escapeHTML(nextStep.label)}</button>`}
          <button type="button" id="cancelDriverRide" class="secondary-btn">Cancel ride</button>
        </div>
      </form>`;
    $("driverNextStep").onsubmit = event => {
      event.preventDefault();
      if (!active.pinLocked) rideAction(active.id, nextStep.action, needsPin ? { pickupPin: $("startPin").value } : {});
    };
    $("cancelDriverRide").onclick = () => {
      if (confirm("Cancel this ride? The passenger will be notified.")) rideAction(active.id, "cancel");
    };
  }
  renderChatPanel(active, "activeRide");
}

async function changeApplicationStatus(id, status) {
  const reasonNeeded = ["action_required", "rejected", "suspended"].includes(status);
  let note = "";
  if (reasonNeeded) {
    note = prompt(
      status === "action_required"
        ? "Tell the driver what needs correction:"
        : status === "rejected"
        ? "Enter the reason for rejection:"
        : "Enter the reason for suspension:"
    );
    if (note === null) return;
    note = note.trim();
    if (!note) {
      alert("A reason is required for this decision.");
      return;
    }
  }
  try {
    await api(`/api/applications/${encodeURIComponent(id)}`, { method: "PATCH", body: { status, note } });
    if ($("applicationReviewDialog").open) $("applicationReviewDialog").close();
    await refresh();
  } catch (err) {
    alert(err.message);
  }
}

function openApplicationReview(id) {
  const app = state.applications.find(a => a.id === id);
  if (!app) return;
  reviewApplicationId = id;
  const history = Array.isArray(app.history) ? app.history : [];
  $("applicationReviewContent").innerHTML = `
    <p class="eyebrow">DRIVER VERIFICATION · ${escapeHTML(app.id)}</p>
    <h2>${escapeHTML(app.name)}</h2>
    <span class="application-status status-${escapeHTML(app.status)}">${escapeHTML(statusLabel(app.status))}</span>
    <div class="review-details">
      <div><small>Phone</small><strong>${escapeHTML(app.phone)}</strong></div>
      <div><small>Driving licence (demo)</small><strong>${escapeHTML(app.license || "Not supplied")}</strong></div>
      <div><small>Vehicle type</small><strong>${escapeHTML(app.vehicle)}</strong></div>
      <div><small>Registration (demo)</small><strong>${escapeHTML(app.vehicleNumber || "Not supplied")}</strong></div>
      <div><small>Model and colour</small><strong>${escapeHTML(app.vehicleModel || "")} · ${escapeHTML(app.vehicleColor || "")}</strong></div>
      <div><small>Subscription</small><strong>${escapeHTML(subscriptionSummary(app.vehicle, app.subscriptionPlan))}</strong></div>
      <div><small>Submitted</small><strong>${escapeHTML(new Date(app.createdAt).toLocaleString())}</strong></div>
    </div>
    ${app.adminNote ? `<p class="admin-note"><b>Latest admin note:</b> ${escapeHTML(app.adminNote)}</p>` : ""}
    <h3>Application timeline</h3>
    <ol class="application-timeline">${
      history
        .map(
          h =>
            `<li><b>${escapeHTML(statusLabel(h.status))}</b><span>${escapeHTML(h.note || "")}</span><small>${escapeHTML(
              h.by || "System"
            )} · ${escapeHTML(new Date(h.at).toLocaleString())}</small></li>`
        )
        .join("") || "<li>Application submitted.</li>"
    }</ol>
    <div class="review-actions">
      <button type="button" class="secondary-btn" data-review-status="under_review">Mark under review</button>
      <button type="button" class="secondary-btn" data-review-status="action_required">Request correction</button>
      <button type="button" class="approve-btn" data-review-status="approved">Approve</button>
      <button type="button" class="secondary-btn" data-review-status="rejected">Reject</button>
      ${
        app.status === "approved"
          ? '<button type="button" class="secondary-btn" data-review-status="suspended">Suspend</button>'
          : ""
      }
    </div>`;
  $("applicationReviewContent").querySelectorAll("[data-review-status]").forEach(button =>
    button.addEventListener("click", () => {
      changeApplicationStatus(reviewApplicationId, button.dataset.reviewStatus);
    })
  );
  $("applicationReviewDialog").showModal();
}

$("applicationSearch")?.addEventListener("input", renderApplications);
$("applicationStatusFilter")?.addEventListener("change", renderApplications);

function renderApplications() {
  const query = ($("applicationSearch").value || "").trim().toLowerCase();
  const filter = $("applicationStatusFilter").value;
  const apps = state.applications.filter(app => {
    const hay = [app.id, app.name, app.phone, app.vehicle, app.vehicleNumber, app.vehicleModel, app.license]
      .join(" ")
      .toLowerCase();
    return (!query || hay.includes(query)) && (filter === "all" || app.status === filter);
  });
  const rows = $("applicationRows");
  rows.innerHTML = apps.length
    ? apps
        .map(
          app => `<tr>
    <td><strong>${escapeHTML(app.name)}</strong><small>${escapeHTML(app.phone)}</small><small>${escapeHTML(app.id)}</small></td>
    <td>${escapeHTML(app.vehicle)}<small>${escapeHTML(app.vehicleNumber || "No registration")}</small><small>${escapeHTML(
            app.vehicleModel || ""
          )} · ${escapeHTML(app.vehicleColor || "")}</small></td>
    <td><span class="application-status status-${escapeHTML(app.status)}">${escapeHTML(statusLabel(app.status))}</span><small>Updated: ${escapeHTML(
            new Date(app.updatedAt || app.createdAt).toLocaleDateString()
          )}</small></td>
    <td><button class="secondary-btn" data-review="${escapeHTML(app.id)}">Review details</button></td>
  </tr>`
        )
        .join("")
    : `<tr><td colspan="4">${
        state.applications.length ? "No matching applications." : "No applications submitted yet."
      }</td></tr>`;
  rows.querySelectorAll("[data-review]").forEach(button =>
    button.addEventListener("click", () => openApplicationReview(button.dataset.review))
  );
}

// Counts down each ride offer: a shrinking bar and seconds left; Accept is disabled once it expires.
function tickOfferTimers() {
  document.querySelectorAll(".offer-timer").forEach(timer => {
    const expires = Date.parse(timer.dataset.expires);
    if (!Number.isFinite(expires)) return;
    const remaining = Math.max(0, expires - (Date.now() + serverClockOffset));
    const id = timer.dataset.ride;
    if (!offerWindows.has(id)) offerWindows.set(id, Math.max(remaining, 1000));
    const fraction = Math.min(1, remaining / offerWindows.get(id));
    timer.querySelector(".offer-timer-bar").style.transform = `scaleX(${fraction})`;
    const seconds = Math.ceil(remaining / 1000);
    const label = timer.querySelector("small");
    timer.classList.toggle("is-urgent", seconds <= 5);
    timer.classList.toggle("is-expired", remaining === 0);
    label.textContent = remaining === 0 ? "Offer expired" : `Respond in ${seconds} s`;
    if (remaining === 0) { const accept = $("acceptRide"); if (accept) accept.disabled = true; }
  });
}
setInterval(tickOfferTimers, 250);

function loadPreviousTrip(ride, reverse) {
  if (currentTrip() || sendingRide || ride?.status !== "completed" ||
      ride.passengerPhone !== getSession()?.phone) return;
  const stops = ["pickup", "destination"].map(key => {
    const name = ride[key] === "My current location" ? "Previous pickup pin" : ride[key];
    return { name, ...ride[key + "Coords"] };
  });
  if (reverse) stops.reverse();
  $("historyDialog")?.close();
  window.GoRideSheet?.openBooking();
  if ($("pickupNote")) {
    $("pickupNote").value = "";
    $("pickupNote").dispatchEvent(new Event("input"));
  }
  setStop("pickup", stops[0], false);
  setStop("destination", stops[1], false);
  const type = ride.vehicle === "Auto / E-rickshaw" ? "Auto" : ride.vehicle;
  if ([...vehicle.options].some(option => option.value === type)) vehicle.value = type;
  vehicle.dispatchEvent(new Event("change"));
  window.dispatchEvent(new Event("goride:route-preview"));
  $("rideSheet")?.querySelector(".sheet-body")?.scrollTo(0, 0);
  $("passengerView").scrollIntoView({ block: "start", behavior: "instant" });
  $(pricing.isPin(stops[0]) && !pricing.isPin(stops[1]) ? "destination" : "pickup").focus({ preventScroll: true });
}

function renderRideHistory(history, current) {
  const own = state.rides.filter(ride => ride.passengerPhone === current.phone);
  const hasTrip = Boolean(currentTrip());
  // Preserve focus and horizontal scroll through live refreshes.
  const key = JSON.stringify([hasTrip, own.map(ride => [ride.id, ride.status, ride.fare])]);
  if (history.dataset.renderKey === key) return;
  history.dataset.renderKey = key;
  const latest = own.find(ride => ride.status === "completed");
  if ($("recentRoute")) {
    $("recentRoute").hidden = hasTrip || !latest;
    $("recentStops").textContent = latest ? (latest.pickup === "My current location" ? "Previous pickup" : latest.pickup) + " → " + latest.destination : "";
    $("rideAgain").onclick = latest ? () => loadPreviousTrip(latest, false) : null;
    $("returnTrip").onclick = latest ? () => loadPreviousTrip(latest, true) : null;
  }
  history.innerHTML =
    '<div class="panel-heading"><h2>Your ride history</h2><button id="refreshRecords" class="secondary-btn">Refresh</button></div>' +
    (own.length
      ? '<div class="table-scroll"><table><thead><tr><th>Route</th><th>Vehicle</th><th>Fare</th><th>Status</th></tr></thead><tbody>' +
        own.map(ride => {
          const actions = !hasTrip && ride.status === "completed" && $("rideSheet")
            ? `<div class="repeat-actions"><button type="button" data-repeat="forward">Ride again</button><button type="button" data-repeat="reverse">Return trip</button></div>`
            : "";
          const pickup = ride.pickup === "My current location" ? "Previous pickup pin" : ride.pickup;
          return `<tr data-trip-id="${escapeHTML(ride.id)}"><td>${escapeHTML(pickup)} → ${escapeHTML(ride.destination)}${actions}</td><td>${escapeHTML(ride.vehicle)}</td><td>${money(ride.fare)}</td><td>${escapeHTML(ride.status.replace("_", " "))}</td></tr>`;
        }).join("") + "</tbody></table></div>"
      : '<p class="fine-print">No rides booked yet.</p>');
  $("refreshRecords").onclick = () => refresh();
  history.querySelectorAll("[data-repeat]").forEach(button => {
    button.onclick = () => {
      const id = button.closest("[data-trip-id]").dataset.tripId;
      loadPreviousTrip(state.rides.find(ride => ride.id === id), button.dataset.repeat === "reverse");
    };
  });
}

function driverPickupLabel(value) {
  return String(value || "").trim().toLowerCase() === "my current location"
    ? "Passenger's current location (GPS)"
    : value;
}

function render() {
  const current = getSession();
  if (!current) return;

  const driverApplication = current.role === "driver" ? state.application : null;
  const approved = !!(driverApplication && driverApplication.status === "approved");
  const toggle = $("availabilityToggle");
  toggle.disabled = !approved;
  toggle.setAttribute("aria-pressed", String(state.driver.online && approved));

  const approvalBanner = $("driverView").querySelector(".approval-banner");
  if (approvalBanner) {
    const status = driverApplication?.status || "not submitted";
    const messages = {
      pending: "Your application is waiting for admin review.",
      under_review: "An admin is reviewing your application.",
      action_required: "The admin requested corrections. Check the latest note with the company admin.",
      approved: "Your application is approved. You can now go online.",
      rejected: "Your application was rejected. Review the admin's reason.",
      suspended: "Your driver access is suspended. Contact the company admin.",
      "not submitted": "Submit your driver application before going online."
    };
    approvalBanner.innerHTML = `<span class="approval-icon">${approved ? "✓" : "!"}</span><div><strong>Driver application: ${escapeHTML(
      statusLabel(status)
    )}</strong><small>${messages[status] || messages["not submitted"]}</small>${
      driverApplication?.adminNote
        ? `<small class="driver-admin-note">Admin note: ${escapeHTML(driverApplication.adminNote)}</small>`
        : ""
    }</div>`;
  }

  $("availabilityDot").style.background = state.driver.online ? "#16a36a" : "#9aa4b3";
  $("availabilityText").textContent = state.driver.online ? "Available" : "Offline";
  $("availabilityHelp").textContent = !approved
    ? "Admin approval required."
    : state.driver.online
    ? "You are online and can receive ride requests."
    : "You are offline.";

  renderDriverSuggestions();
  const active = state.rides.find(ride => ACTIVE_RIDE_STATUSES.includes(ride.status) && ride.driverPhone === current.phone);
  if (active) {
    $("availabilityDot").style.background = "#2563eb";
    $("availabilityText").textContent = "On trip";
    $("availabilityHelp").textContent = "You are temporarily unavailable for new requests while this trip is active.";
  }
  // A driver's own booking is never offered back to them.
  const available = state.driver.online && approved ? state.rides.filter(ride => ride.status === "searching" && ride.passengerPhone !== current.phone) : [];
  $("requestCount").textContent = String(available.length);
  $("requestEmpty").classList.toggle("hidden", available.length > 0);
  $("requestCard").classList.toggle("hidden", available.length === 0);
  if (available.length) {
    const ride = available[0];
    const { commission, earning } = pricing.splitFare(ride.fare);
    $("requestCard").innerHTML = `<div class="request-top"><strong>Ride request · ${escapeHTML(
      ride.id
    )}</strong><span class="new-tag">NEW</span></div><p><b>Pickup</b><span>${escapeHTML(
      driverPickupLabel(ride.pickup)
    )}</span></p><p><b>Drop-off</b><span>${escapeHTML(ride.destination)}</span></p><p><b>Ride</b><span>${escapeHTML(
      ride.vehicle
    )}</span></p><div class="request-fare"><span>Ride fare</span><strong>${money(ride.fare)}</strong></div>
    <p class="fine-print">You earn <strong>${money(earning)}</strong> after the ${money(commission)} GoRide fee, before expenses.</p>
    ${ride.offerExpiresAt ? `<div class="offer-timer" data-ride="${escapeHTML(ride.id)}" data-expires="${escapeHTML(ride.offerExpiresAt)}" role="timer" aria-live="off"><span class="offer-timer-track"><span class="offer-timer-bar"></span></span><small>Respond soon</small></div>` : ""}<div class="button-row"><button class="secondary-btn" id="rejectRide">Decline</button><button class="primary-btn" id="acceptRide">Accept ride</button></div>`;
    tickOfferTimers();
    $("rejectRide").onclick = () => rideAction(ride.id, "decline");
    $("acceptRide").onclick = () => rideAction(ride.id, "accept");
  }

  renderDriverTrip(active);

  const ratedRides=state.rides.filter(r=>r.status==="completed"&&r.rating!=null);
  let ratingSummary=document.getElementById("driverRatingSummary");
  if(current.role==="driver"){
    if(!ratingSummary){ratingSummary=document.createElement("section");ratingSummary.id="driverRatingSummary";ratingSummary.className="panel";$("driverView").appendChild(ratingSummary);}
    const average=ratedRides.length?(ratedRides.reduce((n,r)=>n+Number(r.rating),0)/ratedRides.length).toFixed(1):"Not rated yet";
    ratingSummary.innerHTML=`<h3>Passenger ratings</h3><strong>${average}${ratedRides.length?" ★":""}</strong><p class="fine-print">${ratedRides.length} completed ride rating(s).</p>`;
  }
  const adminView = $("adminView");
  if (adminView) {
    const pending = state.applications.filter(app =>
      ["pending", "under_review", "action_required"].includes(app.status)
    ).length;
    const pendingCount = $("pendingCount");
    if (pendingCount) pendingCount.textContent = String(pending).padStart(2, "0");
    renderApplications();

    const notice = adminView.querySelector(".notice span");
    if (notice) notice.textContent = "Records are stored in the GoRide Postgres database and shared across devices.";

    const stats = adminView.querySelectorAll(".admin-stats>div");
    if (stats.length >= 4) {
      stats[0].querySelector("strong").textContent = state.applications.filter(app => app.status === "approved").length;
      stats[1].querySelector("strong").textContent = state.rides.filter(ride => ACTIVE_RIDE_STATUSES.includes(ride.status)).length;
      stats[2].querySelector("strong").textContent = state.rides.filter(ride => ride.status === "completed").length;
      stats[3].querySelector("strong").textContent = pending;
    }
    const pendingLabel = adminView.querySelector(".pending-label");
    if (pendingLabel) pendingLabel.textContent = `${pending} awaiting action`;
  }

  let history = document.getElementById("rideHistory");
  if (!history) {
    history = document.createElement("section");
    history.id = "rideHistory";
    history.className = "panel";
    history.style.marginTop = "18px";
    $("passengerView").appendChild(history);
  }
  renderRideHistory(history, current);
  const passengerActive = currentTrip();
  syncBookingButton();
  let passengerRide=document.getElementById("passengerActiveRide");
  if(!passengerRide){passengerRide=document.createElement("section");passengerRide.id="passengerActiveRide";passengerRide.className="panel";history.after(passengerRide);}
  passengerRide.hidden=!passengerActive;
  if ($("tripActions")) {
    $("tripActions").hidden = !passengerActive;
    const matched = passengerActive && ACTIVE_RIDE_STATUSES.includes(passengerActive.status);
    $("tripChat").hidden = $("shareTrip").hidden = !matched;
    if (!matched) $("locateDriver").hidden = true;
  }
  window.dispatchEvent(new CustomEvent("goride:current-trip", {
    detail: passengerActive && ACTIVE_RIDE_STATUSES.includes(passengerActive.status)
      ? { id: passengerActive.id, sharingUntil: passengerActive.sharingUntil } : null
  }));
  if (!passengerActive) {
    passengerRide.dataset.tripKey = "";
    if (passengerRide.childElementCount) passengerRide.replaceChildren();
  }
  if(passengerActive){
    const statusText = {
      searching: !passengerActive.pickupCoords
        ? "Pickup pin missing. Cancel this request and choose a pickup on the map."
        : passengerActive.hasLiveOffer
          ? "Your request is with nearby drivers. Waiting for someone to accept."
          : passengerActive.requestedFemaleDriver
            ? "Looking for a female driver. You can widen your search at any time."
            : "Searching for an available driver. No one has accepted yet.",
      accepted: "A driver accepted your request and is travelling to the pickup.",
      arrived: "Your driver has arrived at the pickup location.",
      in_progress: "Your trip has started. Travel safely."
    }[passengerActive.status];
    const broadenButton = passengerActive.status === "searching" && passengerActive.requestedFemaleDriver
      ? '<button id="broadenDriverSearch" class="secondary-btn">Search all eligible drivers</button>'
      : "";
    const cancelButton = ["searching", "accepted", "arrived"].includes(passengerActive.status)
      ? '<button id="cancelPassengerRide" class="secondary-btn">Cancel ride</button>'
      : "";
    // Never put the actual PIN into a DOM attribute or a cache key.
    const tripKey = [passengerActive.id, passengerActive.status, passengerActive.hasLiveOffer, passengerActive.driverName, passengerActive.requestedFemaleDriver, passengerActive.arrivedAt, passengerActive.startedAt,
      passengerActive.pinRequired, passengerActive.pinLocked, Boolean(passengerActive.pickupPin),
      passengerActive.driverVehicle?.plate, passengerActive.quietRide, passengerActive.chatOnly].join("|");
    if (passengerRide.dataset.tripKey !== tripKey) {
      if (passengerRide.dataset.status !== passengerActive.status) {
        passengerRide.closest(".sheet-body")?.scrollTo(0, 0);
      }
      passengerRide.dataset.tripKey = tripKey;
      const step = { searching: 0, accepted: 1, arrived: 2, in_progress: 3 }[passengerActive.status] ?? 0;
      const steps = ["Requested", "Driver on the way", "Driver arrived", "On trip"]
        .map((label, index) => `<li class="${index < step ? "done" : index === step ? "current" : ""}"${index === step ? ' aria-current="step"' : ""}><span>${escapeHTML(label)}</span></li>`)
        .join("");
      const driverName = passengerActive.driverName || "Assigned GoRide driver";
      const initials = String(driverName).trim().split(/\s+/).slice(0, 2).map(part => part[0] || "").join("").toUpperCase() || "G";
      const driverBlock = passengerActive.status !== "searching"
        ? `<div class="trip-driver"><span class="trip-avatar" aria-hidden="true">${escapeHTML(initials)}</span><div><strong>${escapeHTML(driverName)}</strong><small>${escapeHTML(passengerActive.vehicle)} · ${money(passengerActive.fare)}</small></div></div>`
        : `<p class="trip-fare">${escapeHTML(passengerActive.vehicle)} · ${money(passengerActive.fare)}</p>`;
      const times = [
        passengerActive.arrivedAt ? "Driver arrived " + escapeHTML(new Date(passengerActive.arrivedAt).toLocaleTimeString()) : "",
        passengerActive.startedAt ? "Trip started " + escapeHTML(new Date(passengerActive.startedAt).toLocaleTimeString()) : ""
      ].filter(Boolean).join(" · ");
      passengerRide.dataset.status = passengerActive.status;
      passengerRide.innerHTML = `<div class="trip-head"><span class="trip-pulse" aria-hidden="true"></span><div><p class="eyebrow">Ride ${escapeHTML(passengerActive.id)} · ${escapeHTML(passengerActive.status.replace("_", " "))}</p><h3>${escapeHTML(statusText)}</h3></div></div>`
        + `<ol class="trip-steps" aria-label="Ride progress">${steps}</ol>`
        + driverBlock
        + (["accepted", "in_progress"].includes(passengerActive.status)
          ? `<div class="pickup-tracker"><div><strong id="trackStage">Waiting for driver GPS</strong><small id="trackEstimate"></small></div></div>` : "")
        + passengerPickup(passengerActive)
        + (times ? `<p class="fine-print">${times}</p>` : "")
        + (broadenButton || cancelButton ? `<div class="trip-actions">${broadenButton}${cancelButton}</div>` : "")
        + `<div class="trip-route"><p><span class="route-marker pickup" aria-hidden="true"></span><span><small>Pickup</small>${escapeHTML(passengerActive.pickup)}</span></p><p><span class="route-marker dest" aria-hidden="true"></span><span><small>Destination</small>${escapeHTML(passengerActive.destination)}</span></p></div>`;
      if ($("resetPickup")) $("resetPickup").onclick = () => rideAction(passengerActive.id, "reset_pin");
    }
    const pin = passengerRide.querySelector(".pickup-code");
    if (pin && pin.textContent !== passengerActive.pickupPin) pin.textContent = passengerActive.pickupPin;
    const sharing = $("shareTrip")?.querySelector("span");
    const label = passengerActive.sharingUntil ? "Manage sharing" : "Share trip";
    if (sharing && sharing.textContent !== label) sharing.textContent = label;
    if (ACTIVE_RIDE_STATUSES.includes(passengerActive.status)) renderChatPanel(passengerActive, "passengerActiveRide");
    if($("broadenDriverSearch")) $("broadenDriverSearch").onclick = () => {
      if (confirm("No female driver has accepted yet. Search all eligible drivers instead?")) {
        rideAction(passengerActive.id, "broaden_search");
      }
    };
    if($("cancelPassengerRide")) $("cancelPassengerRide").onclick = () => {
      if (confirm("Cancel this ride request?")) rideAction(passengerActive.id, "cancel");
    };
  }
  const unrated=state.rides.filter(r=>r.status==="completed"&&r.rating==null&&r.passengerPhone===current.phone);
  let ratingBox=document.getElementById("rideRatingBox");
  if(unrated.length){if(!ratingBox){ratingBox=document.createElement("section");ratingBox.id="rideRatingBox";ratingBox.className="panel";history.after(ratingBox);}
    ratingBox.innerHTML="<h3>Rate your completed ride</h3>"+unrated.map(r=>`<div><b>${escapeHTML(r.id)}</b><div>${[1,2,3,4,5].map(n=>`<button class="secondary-btn" data-rate="${n}" data-ride="${escapeHTML(r.id)}">${n} ★</button>`).join("")}</div></div>`).join("");
    ratingBox.querySelectorAll("[data-rate]").forEach(b=>b.addEventListener("click",()=>rideAction(b.dataset.ride,"rate",{rating:Number(b.dataset.rate)})));
  }else if(ratingBox)ratingBox.remove();



}

function openAccountPreview() {
  const user = getSession() || state.user || {};
  const role = user.role === "driver" ? "driver" : "passenger";
  const app = state.application;
  const completed = state.rides.filter(ride => ride.status === "completed");
  const roleRides = completed.filter(ride => role === "driver"
    ? ride.driverPhone === user.phone || ride.driverId === user.id
    : ride.passengerPhone === user.phone || ride.passengerId === user.id);
  const roleLabel = role === "driver" ? "Driver account" : "Passenger account";
  const initials = initialsFor(user.name);
  const avatar = safeAvatar(state.user?.avatar);
  const details = [
    ["Full name", user.name || "Not provided"],
    ["Email", user.email || "Not available"],
    ["Phone", user.phone || "Not provided"],
    ["Account type", roleLabel]
  ];
  const status = app ? statusLabel(app.status) : "Not applied";
  const statusClass = app ? "status-" + String(app.status).replace(/[^a-z_]/g,"") : "status-none";
  $("accountPreviewContent").innerHTML = `
    <div class="account-hero">
      <span class="account-avatar">${avatar ? `<img src="${escapeHTML(avatar)}" alt="">` : escapeHTML(initials || "G")}</span>
      <div class="account-hero-copy"><span class="account-kicker">GORIDE ACCOUNT</span><h2 id="accountTitle">${escapeHTML(user.name || "Welcome to GoRide")}</h2><p>${roleLabel} · Your profile at a glance</p></div>
      <span class="account-role-icon">${role === "driver" ? "↗" : "⌖"}</span>
    </div>
    <section class="account-section"><div class="account-section-heading"><div><span class="account-kicker">PROFILE DETAILS</span><h3>Personal information</h3></div><span class="account-secure">● Secure session</span></div>
      <div class="account-detail-grid">${details.map(([label,value])=>`<div class="account-detail"><small>${escapeHTML(label)}</small><strong>${escapeHTML(value)}</strong></div>`).join("")}</div>
    </section>
    ${role === "driver" ? `
      <section class="account-section"><div class="account-section-heading"><div><span class="account-kicker">DRIVER STATUS</span><h3>Driving overview</h3></div><span class="application-status ${statusClass}">${escapeHTML(status)}</span></div>
        <div class="account-stats"><div><strong>${state.driver.online ? "Online" : "Offline"}</strong><small>Availability</small></div><div><strong>${money(state.driver.wallet || 0)}</strong><small>Wallet balance</small></div><div><strong>${Number(state.driver.completedRides || roleRides.length)}</strong><small>Completed rides</small></div></div>
        <p class="account-note">${app ? "Your driver application is " + escapeHTML(status.toLowerCase()) + "." : "You have not submitted a driver application yet."} ${app?.adminNote ? "Latest admin note: " + escapeHTML(app.adminNote) : ""}</p>
      </section>` : `
      <section class="account-section"><div class="account-section-heading"><div><span class="account-kicker">PASSENGER ACTIVITY</span><h3>Your ride activity</h3></div></div>
        <div class="account-stats passenger-stats"><div><strong>${roleRides.length}</strong><small>Completed rides</small></div><div><strong>${state.rides.filter(ride => ride.status === "searching" || ["accepted","arrived","in_progress"].includes(ride.status)).length}</strong><small>Active / pending trips</small></div></div>
        <p class="account-note">Your ride requests and trip updates are managed from the passenger dashboard.</p>
      </section>`}
    <section class="account-section"><div class="account-section-heading"><div><span class="account-kicker">EDIT PROFILE</span><h3>Name and photo</h3></div></div>
      <form id="profileEditForm" class="profile-edit" novalidate>
        <div class="profile-photo-row">
          <span class="account-avatar profile-photo-preview" id="profilePhotoPreview">${avatar ? `<img src="${escapeHTML(avatar)}" alt="">` : escapeHTML(initials || "G")}</span>
          <div class="profile-photo-actions">
            <label class="secondary-btn" for="profilePhotoInput">Change photo</label>
            <input id="profilePhotoInput" class="sr-only" type="file" accept="image/png,image/jpeg,image/webp">
            <button type="button" class="text-btn" id="profilePhotoRemove"${avatar ? "" : " hidden"}>Remove photo</button>
            <small class="fine-print">PNG, JPEG or WebP. Cropped to a square.</small>
          </div>
        </div>
        <label class="field-label" for="profileEditName">Name</label>
        <input id="profileEditName" maxlength="80" minlength="2" required autocomplete="name" value="${escapeHTML(user.name || "")}">
        <p id="profileEditMessage" class="fine-print" role="status" aria-live="polite"></p>
        <button type="submit" class="primary-btn" id="profileEditSave">Save changes</button>
      </form>
    </section>
    <div class="account-footer"><span>Account data is shown from your current GoRide session.</span><button type="button" class="primary-btn" data-close-account>Done</button></div>`;
  bindProfileEdit(user);
  $("profileDialog").showModal();
}

function initialsFor(name) {
  return String(name || "GoRide").trim().split(/\s+/).slice(0, 2).map(part => part[0] || "").join("").toUpperCase() || "G";
}
// Only render server-validated image data URLs.
function safeAvatar(value) {
  return typeof value === "string" && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value) ? value : "";
}
// The header avatar shows the photo when one is set, otherwise initials.
function renderProfileButton() {
  const button = $("profileBtn");
  if (!button) return;
  const avatar = safeAvatar(state.user?.avatar);
  const name = state.user?.name || getSession()?.name || "";
  button.classList.toggle("has-photo", Boolean(avatar));
  button.innerHTML = avatar ? `<img src="${escapeHTML(avatar)}" alt="">` : escapeHTML(name ? initialsFor(name) : "Go");
}

// Square-crop and shrink a chosen photo in the browser before upload (256 px, about 20-40 KB).
function resizePhoto(file) {
  return new Promise((resolve, reject) => {
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return reject(new Error("Choose a PNG, JPEG or WebP image."));
    if (file.size > 15 * 1024 * 1024) return reject(new Error("That image is too large. Choose one under 15 MB."));
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      const size = 256;
      const side = Math.min(image.naturalWidth, image.naturalHeight);
      const canvas = document.createElement("canvas");
      canvas.width = size; canvas.height = size;
      canvas.getContext("2d").drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, size, size);
      URL.revokeObjectURL(url);
      let data = canvas.toDataURL("image/webp", 0.85);
      if (!data.startsWith("data:image/webp")) data = canvas.toDataURL("image/jpeg", 0.85);
      resolve(data);
    };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error("That file could not be read as an image.")); };
    image.src = url;
  });
}

function bindProfileEdit(user) {
  const form = $("profileEditForm");
  if (!form) return;
  let pendingAvatar;
  const message = $("profileEditMessage");
  const preview = $("profilePhotoPreview");
  const remove = $("profilePhotoRemove");
  const say = (text, kind = "") => { message.textContent = text; message.className = "fine-print" + (kind ? " " + kind : ""); };
  $("profilePhotoInput").addEventListener("change", async event => {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    try {
      pendingAvatar = await resizePhoto(file);
      preview.innerHTML = `<img src="${escapeHTML(pendingAvatar)}" alt="">`;
      remove.hidden = false;
      say("New photo ready. Save to apply it.");
    } catch (error) {
      say(error.message, "is-error");
    }
    event.target.value = "";
  });
  remove.addEventListener("click", () => {
    pendingAvatar = null;
    preview.textContent = initialsFor($("profileEditName").value || user.name);
    remove.hidden = true;
    say("Photo will be removed when you save.");
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const name = $("profileEditName").value.replace(/\s+/g, " ").trim();
    if (name.length < 2) { say("Enter your name (at least 2 characters).", "is-error"); $("profileEditName").focus(); return; }
    const body = {};
    if (name !== (state.user?.name || user.name)) body.name = name;
    if (pendingAvatar !== undefined) body.avatar = pendingAvatar;
    if (!Object.keys(body).length) { say("Nothing has changed."); return; }
    const save = $("profileEditSave");
    save.disabled = true;
    say("Saving…");
    try {
      const result = await api("/api/profile", { method: "PATCH", body });
      state.user = { ...(state.user || {}), ...result.user };
      setSession({ user: { ...(getSession() || {}), name: result.user.name } });
      pendingAvatar = undefined;
      renderProfileButton();
      $("accountTitle").textContent = result.user.name;
      say("Profile saved.", "is-success");
    } catch (error) {
      say(error.message, "is-error");
    } finally {
      save.disabled = false;
    }
  });
}
$("profileBtn").addEventListener("click", openAccountPreview);
const accountDialog = $("profileDialog");
function closeAccountPreview(event) {
  if (event) {
    event.preventDefault();
    event.stopPropagation();
  }
  if (accountDialog.open) accountDialog.close("done");
  // Restore focus and the user's previous dashboard position after closing.
  $("profileBtn")?.focus({ preventScroll: true });
}
// Delegated: the footer Done button is re-created each time the dialog opens.
accountDialog.addEventListener("click", event => {
  if (event.target.closest("[data-close-account]")) closeAccountPreview(event);
});
accountDialog.addEventListener("cancel", event => {
  event.preventDefault();
  closeAccountPreview();
});
accountDialog.addEventListener("click", event => {
  if (event.target === accountDialog) closeAccountPreview();
});
updateFare();

$("signOutBtn").addEventListener("click", async () => {
  const button = $("signOutBtn");
  if (!getSession() && !isAdminPage()) { location.href = "/auth.html"; return; }
  button.disabled = true;
  try {
    // Neon Auth is the sole identity/session provider on this application.
    const neon = await fetch("/api/auth/neon/sign-out", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    });
    if (!neon.ok) throw new Error("Could not end the email session. Please try again.");
    setSession(null);
    location.replace(isAdminPage() ? "/admin" : "/auth.html");
  } catch (error) {
    button.disabled = false;
    alert(error.message || "Sign out failed. Please try again.");
  }
});

// Register the map, location and trip listeners before the first session event,
// even when the session endpoint responds before the remaining scripts load.
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bootstrap, { once: true });
else bootstrap();
setInterval(()=>{if(getSession())refresh().catch(()=>{});},1500);
