"""Check passenger actions before Playwright can scroll them into view. Loopback fixtures only."""
import os
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


class Server(ThreadingHTTPServer):
    request_queue_size = 64


def exercise(browser, origin, width, height):
    page = browser.new_page(viewport={"width": width, "height": height}, reduced_motion="reduce")
    page.set_default_timeout(6000)
    errors, posts = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    user = dict(role="passenger", name="Fixture Passenger", phone="9800000001")
    ride = dict(id="LAST", passengerPhone=user["phone"], status="completed", rating=5, vehicle="Car",
                pickup="Traffic Chowk", pickupCoords=dict(lat=26.4547, lng=87.2748),
                destination="Biratnagar Airport", destinationCoords=dict(lat=26.48139, lng=87.26389), fare=208)
    state = dict(user=user, driver=dict(online=False), applications=[], rides=[ride])

    def fixture(route):
        req = route.request
        if not req.url.startswith(origin + "/"):
            return route.abort()
        path = urlsplit(req.url).path
        if not path.startswith("/api/"):
            return route.continue_()
        if req.method == "POST" and path == "/api/rides":
            posts.append(req.post_data_json)
        route.fulfill(json={"/api/auth/session": {"user": user}, "/api/state": state,
                            "/api/locations": []}.get(path, {}))

    def visible(*selectors):
        page.evaluate("""() => Promise.all(document.getAnimations()
            .filter(a => a.effect.getComputedTiming().iterations !== Infinity)
            .map(a => a.finished.catch(() => {})))""")
        for selector in selectors:
            result = page.evaluate("""selector => {
                const el = document.querySelector(selector);
                if (!el) return 'missing';
                const r = el.getBoundingClientRect();
                const x = r.x + r.width / 2;
                const y = r.y + r.height / 2;
                const hit = document.elementFromPoint(x, y);
                if (r.width < 48 || r.height < 48 || r.top < 0 || r.bottom > innerHeight + 1 ||
                    r.left < 0 || r.right > innerWidth + 1 || !el.contains(hit))
                    return {box: r.toJSON(), coveredBy: hit?.id || hit?.className};
                return null;
            }""", selector)
            assert result is None, (width, height, selector, result)
        assert page.evaluate("scrollY === 0 && document.documentElement.scrollWidth <= innerWidth")

    def capture(name):
        if os.getenv("REVIEW_DIR"):
            page.screenshot(path=f"{os.environ['REVIEW_DIR']}/actions-{width}-{name}.png", animations="disabled")

    def audit(selector):
        if os.getenv("AXE_JS") and width in (390, 1366):
            issues = page.evaluate("""async selector => (await axe.run(document.querySelector(selector)))
                .violations.map(v => [v.id, v.nodes.map(n => n.target)])""", selector)
            assert not issues, (selector, issues)

    page.route("**/*", fixture)
    page.goto(origin, wait_until="networkidle")
    page.wait_for_function("window.GoRide?.state().rides.length")
    if os.getenv("AXE_JS") and width in (390, 1366):
        page.add_script_tag(path=os.environ["AXE_JS"])
    find = page.locator
    capture("home")
    visible("#planRide", "#quickHistory", "#quickAlerts", "#rideAgain", "#returnTrip")
    audit("#rideShortcuts")
    find("#quickHistory").click()
    expect(find("#historyDialog")).to_be_visible()
    capture("history")
    page.keyboard.press("Escape")
    expect(find("#quickHistory")).to_be_focused()
    find("#rideAgain").click()
    expect(find("#pickup")).to_have_value("Traffic Chowk")
    expect(find("#destination")).to_have_value("Biratnagar Airport")
    find("#bookingBack").click()
    if find("#cityPlace").is_visible():
        find("#placeClose").click()
    find("#returnTrip").click()
    expect(find("#pickup")).to_have_value("Biratnagar Airport")
    expect(find("#destination")).to_have_value("Traffic Chowk")
    visible("#paymentAction", "#noteAction", "#pinAction", "#preferenceAction",
            "#bookingForm button[type=submit]", ".ride-option", ".ride-option:nth-of-type(3)")
    audit(".booking-actions")
    labels = find(".booking-actions").aria_snapshot()
    assert "Pickup PIN" in labels and "Preferences" in labels, labels
    capture("booking")
    find("#noteAction").focus()
    page.keyboard.press("Enter")
    find("#pickupNote").fill("Blue gate")
    page.keyboard.press("Enter")
    expect(find("#noteAction")).to_be_focused()
    find("#pinAction").click()
    expect(find("#verifyPickup")).to_be_checked()
    find("#preferenceAction").click()
    expect(find("#quietRide")).to_be_visible()
    find("#quietRide").check()
    capture("preferences")
    page.keyboard.press("Escape")
    expect(find("#preferenceAction")).to_be_focused()
    find("#paymentAction").click()
    find("label:has([value='Digital payment'])").click()
    expect(find("#paymentMethod")).to_have_value("Digital payment")
    expect(find("#pickupNote")).to_have_value("Blue gate")
    assert not posts
    find("#bookingBack").click()
    if find("#cityPlace").is_visible():
        find("#placeClose").click()
    find("#planRide").click()
    expect(find("#bookingPanel")).to_be_visible()
    find("#askRide").click()
    expect(find("#assistantAsk")).to_be_visible()
    page.keyboard.press("Escape")
    page.evaluate("GoRideSheet.setState('idle')")
    ride.update(status="arrived", driverName="Test Driver", pinRequired=True, pickupPin="0042",
                driverVehicle=dict(plate="TEST 123", color="Silver", model="Alto"), chat=[])
    page.evaluate("GoRide.refresh()")
    expect(find(".pickup-code")).to_have_text("0042")
    visible("#tripChat", "#shareTrip", "#tripAlerts")
    capture("pickup")
    find("#tripChat").click()
    expect(find(".goride-chat-panel input")).to_be_focused()
    expect(find(".goride-chat-panel input")).to_be_in_viewport()
    visible("#tripChat", "#shareTrip", "#tripAlerts")
    find("#shareTrip").click()
    expect(find("#shareTripDialog")).to_be_visible()
    page.keyboard.press("Escape")
    audit("#tripActions")
    if find("#tripChat").inner_text() == "Trip info":
        find("#tripChat").click()
        expect(find(".pickup-code")).to_be_in_viewport()
    assert page.evaluate("scrollY === 0")
    assert not errors and not posts, (errors, posts)
    print(f"PASS quick actions at {width}x{height}")
    page.close()


if __name__ == "__main__":
    public = Path(__file__).resolve().parents[1] / "public"
    server = Server(("127.0.0.1", 0), partial(Handler, directory=public))
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM", "/usr/bin/chromium"))
            for viewport in [(1366, 768), (390, 844), (1280, 720), (360, 640), (320, 568), (1920, 1080), (1024, 600)]:
                exercise(browser, f"http://127.0.0.1:{server.server_port}", *viewport)
            browser.close()
    finally:
        server.shutdown()
