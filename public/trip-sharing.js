(() => {
  "use strict";
  const get = id => document.getElementById(id);
  const dialog = get("shareTripDialog");
  const create = get("createTripLink");
  const stop = get("stopTripLink");
  const url = get("shareUrl");
  const notice = get("shareNotice");
  const send = get("sendTripLink");
  const copy = get("copyTripLink");
  let trip = null;
  let link = null;
  let busy = false;

  function render() {
    if (!trip) return;
    const shared = Date.parse(trip.sharingUntil) > Date.now();
    const available = shared && link && link.expiresAt === trip.sharingUntil;
    get("shareState").textContent = !shared ? "" : available
      ? "Sharing until " + new Date(trip.sharingUntil).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : "Sharing is active. Creating a new link will disable the previous one.";
    url.value = available ? link.url : "";
    get("shareTools").hidden = !available;
    send.hidden = !navigator.share;
    create.hidden = Boolean(available);
    create.textContent = shared ? "Replace link" : "Create link";
    stop.hidden = !shared;
    for (const button of [create, stop, copy, send]) button.disabled = busy;
  }

  async function change(action) {
    if (busy || !trip) return;
    busy = true;
    const id = trip.id;
    notice.textContent = action === "share" ? "Creating link…" : "Stopping sharing…";
    render();
    try {
      const result = await window.GoRide.api("/api/rides/" + encodeURIComponent(id), {
        method: "PATCH", body: { action }
      });
      if (trip?.id !== id) return;
      // Keep the bearer token in memory and in the URL fragment only.
      link = result.token ? {
        url: location.origin + "/trip.html#" + result.token, expiresAt: result.expiresAt
      } : null;
      trip = { ...trip, sharingUntil: link?.expiresAt };
      notice.textContent = link ? "Link ready." : "Sharing stopped. The old link no longer works.";
      await window.GoRide.refresh().catch(() => {});
    } catch (error) {
      notice.textContent = error.message;
    } finally {
      busy = false;
      render();
    }
  }

  window.addEventListener("goride:current-trip", event => {
    const next = event.detail;
    if (next?.id !== trip?.id) {
      link = null;
      if (dialog.open) dialog.close();
    }
    if (!busy || next?.id !== trip?.id) {
      trip = next;
      if (trip?.sharingUntil !== link?.expiresAt) link = null;
      if (dialog.open) render();
    }
  });
  document.addEventListener("click", event => {
    if (!trip || !event.target.closest("#shareTrip")) return;
    notice.textContent = "";
    render();
    dialog.showModal();
  });
  dialog.addEventListener("close", () => { url.value = ""; });
  create.addEventListener("click", () => change("share"));
  stop.addEventListener("click", () => change("stop_share"));
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(url.value);
      notice.textContent = "Link copied.";
    } catch {
      url.focus();
      url.select();
      notice.textContent = "Copy the selected link to share it.";
    }
  });
  send.addEventListener("click", async () => {
    try {
      await navigator.share({ title: "GoRiDE trip", text: "Follow my trip on GoRiDE", url: url.value });
    } catch (error) {
      if (error.name !== "AbortError") notice.textContent = "Use Copy link instead.";
    }
  });
})();
