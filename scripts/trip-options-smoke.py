"""Run with Playwright and CHROMIUM set to the browser executable. Local fixtures only."""
import os
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


class Server(ThreadingHTTPServer):
    request_queue_size = 64


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def exercise(browser, origin, width, height):
    errors, actions, visits = [], [], []
    locations = []
    rider = dict(role="passenger", name="Test passenger", phone="9800000000")
    trip = dict(id="TRIP", passengerPhone=rider["phone"], driverName="Maya Rai",
                pickup="Traffic Chowk", destination="Biratnagar Airport", vehicle="Car", fare=208,
                status="arrived", pinRequired=True, pickupPin="0042", quietRide=True, chatOnly=True,
                driverVehicle=dict(plate="TEST 123", color="Silver", model="Alto"), chat=[])
    state = dict(user=rider, driver=dict(online=False), applications=[], rides=[trip], locations=[])
    public = dict(status="in_progress", vehicle="Car", remainingKm=3)
    token = "x" * 43

    def fixture(route):
        request = route.request
        if not request.url.startswith(origin + "/"):
            return route.abort()
        path = urlsplit(request.url).path
        if not path.startswith("/api/"):
            return route.continue_()
        data = {}
        if path == "/api/auth/session":
            data = {"user": rider}
        elif path == "/api/state":
            data = state
        elif path == "/api/locations":
            if request.method == "POST":
                locations.append(request.post_data_json)
                data = {"shared": True}
            else:
                data = []
        elif path == "/api/rides/TRIP":
            body = request.post_data_json
            actions.append(body)
            if body["action"] == "share":
                trip["sharingUntil"] = "2099-01-01T12:00:00.000Z"
                data = dict(token=token, expiresAt=trip["sharingUntil"])
            elif body["action"] == "stop_share":
                trip.pop("sharingUntil")
            elif body["action"] == "start":
                trip.update(status="in_progress", pinRequired=False)
        elif path == "/api/trip-status":
            visits.append((request.headers.get("origin"), request.url, request.post_data_json))
            if "sharingUntil" not in trip:
                return route.fulfill(status=404, json={})
            data = public
        route.fulfill(json=data)

    def open_page():
        page = browser.new_page(viewport={"width": width, "height": height}, reduced_motion="reduce")
        page.set_default_timeout(7000)
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.route("**/*", fixture)
        return page

    def capture(page, name):
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        if os.getenv("REVIEW_DIR"):
            page.screenshot(path=f"{os.environ['REVIEW_DIR']}/trip-{name}-{width}.png", animations="disabled")

    page = open_page()
    page.goto(origin)
    find = page.locator
    expect(find(".pickup-code")).to_have_text("0042")
    expect(find(".trip-plate")).to_contain_text("TEST 123")
    capture(page, "pickup")
    find(".pickup-phrases summary").click()
    find("[data-phrase='1']").click()
    draft = find(".goride-chat-panel input")
    expect(draft).to_have_value("I’m at the main gate. म मुख्य गेटमा छु।")
    assert not actions
    find("#shareTrip").click()
    find("#createTripLink").click()
    url = origin + "/trip.html#" + token
    expect(find("#shareUrl")).to_have_value(url)
    capture(page, "sharing")
    contact = open_page()
    contact.goto(url)
    expect(contact.locator("#summary")).to_contain_text("About 3 km")
    assert visits[-1] == (origin, origin + "/api/trip-status", {"token": token})
    capture(contact, "contact")
    contact.context.set_offline(True)
    contact.route("**/api/trip-status", lambda request: request.abort())
    contact.locator("#retry").click()
    expect(contact.locator("#badge")).to_have_text("Updates paused")
    assert "3 km" not in contact.locator("body").inner_text()
    contact.unroute("**/api/trip-status")
    contact.context.set_offline(False)
    contact.reload()
    expect(contact.locator("#summary")).to_contain_text("About 3 km")
    page.bring_to_front()
    find("#stopTripLink").click()
    expect(find("#shareNotice")).to_contain_text("Sharing stopped")
    expect(find("#shareUrl")).to_have_value("")
    expect(draft).to_have_value("I’m at the main gate. म मुख्य गेटमा छु।")
    contact.bring_to_front()
    contact.reload()
    expect(contact.locator("#stage")).to_have_text("This link is inactive")
    assert "3 km" not in contact.locator("body").inner_text()
    contact.close()
    rider.update(role="driver", phone="9800000001")
    trip.update(driverPhone=rider["phone"], passengerPhone="", passengerName="Test passenger")
    trip.pop("pickupPin")
    state["application"] = dict(status="approved", vehicle="Car", history=[])
    page.clock.install()
    page.add_init_script("""window.sample = { timestamp: Date.now(),
        coords: { latitude: 26.451, longitude: 87.275, accuracy: 10 } };
        Object.defineProperty(navigator, 'geolocation', { value: {
          getCurrentPosition(next) { next(window.sample); },
          watchPosition(next) { window.watchFix = next; return 1; }
        }});
    """)
    def upload(request):
        return request.url.endswith("/api/locations") and request.method == "POST"
    with page.expect_request(upload):
        page.reload()
    page.wait_for_function("typeof window.watchFix === 'function'")
    expect(find("#activeRide .trip-preferences")).to_contain_text("Quiet ride")
    find("#startPin").fill("00")
    trip["chat"].append(dict(sender="Passenger", text="At the gate"))
    page.evaluate("GoRide.refresh()")
    expect(find("#startPin")).to_have_value("00")
    expect(find("#startPin")).to_be_focused()
    expect(find(".trip-messages")).to_contain_text("At the gate")
    find("#startPin").fill("००४२")
    find("#advanceRide").click()
    expect(find("#advanceRide")).to_have_text("Complete trip")
    assert actions[-1] == {"action": "start", "pickupPin": "००४२"}
    page.clock.fast_forward(13000)
    page.evaluate("""watchFix({timestamp: Date.now() - 1000, coords: {...sample.coords, accuracy: 550}})""")
    page.evaluate("GoRide.refresh()")
    assert len(locations) == 1, "A stale or low-accuracy GPS reading was published"
    with page.expect_request(upload):
        page.evaluate("""() => {
          sample.timestamp = Date.now();
          sample.coords.latitude = 26.456;
          watchFix(sample);
        }""")
    page.evaluate("GoRide.refresh()")
    assert locations[-1]["lat"] == 26.456
    trip.update(status="completed", rating=5)
    page.evaluate("GoRide.refresh()")
    page.clock.fast_forward(13000)
    page.evaluate("watchFix({...sample, timestamp: Date.now()})")
    page.evaluate("GoRide.refresh()")
    assert len(locations) == 2, "Offline driver sent a post-trip location"
    assert not errors, errors
    page.close()
    print(f"PASS pickup, sharing, contact view, revocation and driver start at {width}x{height}")


if __name__ == "__main__":
    public_dir = Path(__file__).resolve().parents[1] / "public"
    with Server(("127.0.0.1", 0), partial(Handler, directory=public_dir)) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM"))
            for size in [(390, 844), (1440, 900)]:
                exercise(browser, f"http://127.0.0.1:{server.server_port}", *size)
            browser.close()
        server.shutdown()
