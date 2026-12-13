"""Run with Python Playwright and Chromium. Only loopback API fixtures receive requests."""
import subprocess
import json
import os
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from functools import lru_cache
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]
@lru_cache(maxsize=256)
def asset(url):
    body = subprocess.check_output(["curl","-fsSL","--compressed","--retry","2","--max-time","25","-A","GoRide-Biratnagar-Review/1.0",url])
    mime = "text/javascript" if url.endswith(".js") else "text/css" if url.endswith(".css") else "application/octet-stream"
    return mime, body


class FixtureHandler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if not self.path.startswith("/test-asset/"):
            return super().do_GET()
        url = self.path.removeprefix("/test-asset/")
        if not url.startswith(("https://unpkg.com/maplibre-gl@4.7.1/dist/", "https://tiles.openfreemap.org/")):
            return self.send_error(404)
        try:
            mime, body = asset(url)
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(body)
        except (OSError, subprocess.CalledProcessError):
            self.send_error(502)

class FixtureServer(ThreadingHTTPServer):
    # Allow the page's scripts and map tiles to connect in the same burst.
    request_queue_size = 64


server = FixtureServer(("127.0.0.1", 0), partial(FixtureHandler, directory=root / "public"))
Thread(target=server.serve_forever, daemon=True).start()
origin = f"http://127.0.0.1:{server.server_port}"
user = {"id": "fixture", "name": "Test Passenger", "role": "passenger", "phone": "9800000000"}
state = dict(user=user, driver={"online": False}, applications=[], rides=[], locations=[])

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM", "/usr/bin/chromium"),
                                         args=["--no-sandbox", "--enable-unsafe-swiftshader"])
    for width, height in [(390, 844), (1366, 768), (1440, 900)]:
        page = browser.new_page(viewport={"width": width, "height": height}, ignore_https_errors=True)
        rides = []
        tracking = {"serverTime": 100000, "status": "accepted", "position": None}
        state["rides"] = []
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        def fixture(route):
            path = urlsplit(route.request.url).path
            status = 200
            data = {}
            if path == "/api/auth/session":
                data = {"user": user if not page.url.endswith("/auth.html") else None}
            elif path == "/api/state":
                data = state
            elif path == "/api/rides/LOCAL-1/tracking":
                data = tracking
            elif path == "/api/rides" and route.request.method == "POST":
                rides.append(route.request.post_data_json)
                data = dict(rides[-1], id="LOCAL-1", fare=rides[-1]["expectedFare"],
                            passengerPhone=user["phone"], status="searching")
                state["rides"] = [data]
            elif path == "/api/places/suggest":
                data = {"places": []}
            elif path.endswith("/locations"):
                data = []
            route.fulfill(status=status, content_type="application/json", body=json.dumps(data))
        page.route("https://**/*", lambda route: route.abort())
        page.route("https://nominatim.openstreetmap.org/search**", lambda route: route.fulfill(json=[]))
        page.route("https://unpkg.com/maplibre-gl@4.7.1/dist/**", lambda route: route.fulfill(status=302,headers={"Location":origin+"/test-asset/"+route.request.url,"Access-Control-Allow-Origin":"*"}))
        page.route("https://tiles.openfreemap.org/**", lambda route: route.fulfill(status=302,headers={"Location":origin+"/test-asset/"+route.request.url,"Access-Control-Allow-Origin":"*"}))
        page.route(origin + "/api/**", fixture)
        page.add_init_script("""window.alerts = [];
            window.Notification = class {
              static permission = 'default';
              static async requestPermission() { return this.permission = 'granted'; }
              constructor(title, options) { window.alerts.push(options.body); }
            };
            Object.defineProperty(navigator, 'serviceWorker', {value: undefined});
        """)
        page.add_init_script("Object.defineProperty(navigator,'geolocation',{value:{getCurrentPosition:(ok,fail)=>fail({code:1})}})")
        page.goto(origin, wait_until="domcontentloaded", timeout=120000)
        page.wait_for_function("window.GoRideSheet && window.GoRide?.getSession()")
        query = page.locator("#cityQuery")
        def click_visible(selector):
            # Locator.click may scroll even before a pointer event. Use the actual
            # on-screen center, including when suggestions have changed the layout.
            page.wait_for_function("""selector => {
                const el = document.querySelector(selector);
                if (!el || el.disabled) return false;
                const rect = el.getBoundingClientRect();
                return rect.top >= 0 && rect.bottom <= innerHeight &&
                    el.contains(document.elementFromPoint(rect.x + rect.width/2, rect.y + rect.height/2));
            }""", arg=selector, timeout=5000)
            box = page.locator(selector).bounding_box()
            assert page.evaluate("scrollY === 0"), selector
            page.mouse.click(box["x"] + box["width"]/2, box["y"] + box["height"]/2)

        def capture(state):
            page.wait_for_selector('#map-bg[data-streets="true"]', timeout=90000)
            if os.getenv("REVIEW_DIR"):
                page.screenshot(path=f"{os.environ['REVIEW_DIR']}/streets-{width}-{state}.png", animations="disabled")
        capture("open")
        query.fill("unknown fixture")
        expect(page.locator("#cityStatus")).to_contain_text("No places found")
        query.fill("araniko")
        query.press("ArrowDown")
        page.keyboard.press("Enter")
        expect(page.locator("#cityName")).to_have_text("Arniko College")
        expect(page.locator("#map-bg .maplibregl-marker")).to_be_visible(timeout=20000)
        page.wait_for_timeout(1500)
        capture("selected")
        page.locator("#cityRide").click()
        expect(page.locator("#destination")).to_have_value("Arniko College")
        assert not rides
        page.locator("#pickup").fill("Manual fixture pickup")
        expect(page.locator("#pickupSuggestionBox")).not_to_be_empty()
        click_visible("#bookingForm button[type=submit]")
        expect(page.locator("#rideStatus")).to_contain_text("Select your pickup")
        assert not rides
        page.locator("#pickup").fill("airport")
        page.locator("#pickupSuggestionBox button").first.click()
        click_visible("#noteAction")
        page.locator("#pickupNote").fill("Meet by the sign")
        page.locator("#noteDialog button").click()
        click_visible("#pinAction")
        click_visible("#preferenceAction")
        page.locator("#quietRide").check()
        page.locator("#chatOnly").check()
        expect(page.locator("#preferenceSummary")).to_have_text("Quiet · Chat")
        page.locator("#preferencesDialog button").click()
        page.wait_for_timeout(1000)
        capture("booking")
        assert page.evaluate("scrollY === 0"), "Choosing trip options moved the page"
        quote = page.locator("#fare").inner_text()
        click_visible("#bookingForm button[type=submit]")
        expect(page.locator("#rideStatus")).to_contain_text("LOCAL-1")
        assert len(rides) == 1 and rides[0]["pickupCoords"] == {"lat": 26.48139, "lng": 87.26389}
        assert rides[0]["destinationCoords"] == {"lat": 26.4451847, "lng": 87.2800537}
        assert rides[0]["pickupNote"] == "Meet by the sign"
        assert all(rides[0][key] for key in ("verifyPickup", "quietRide", "chatOnly"))
        assert quote == f"NPR {rides[0]['expectedFare']}"
        expect(page.locator("#bookingForm button[type=submit]")).to_be_disabled()
        expect(page.locator("#passengerActiveRide")).to_contain_text("No one has accepted")
        expect(page.locator("#bookingPanel")).to_be_hidden()
        assert page.evaluate("Notification.permission") == "default"
        page.locator("#mapMenu").click()
        page.locator("#rideAlerts").click()
        expect(page.locator("#rideAlerts")).to_have_attribute("aria-pressed", "true")
        page.keyboard.press("Escape")
        page.locator("#map-bg").click(position={"x": 350, "y": 180}, force=True)
        page.route("https://router.project-osrm.org/**", lambda route: route.fulfill(json={
            "code": "Ok", "routes": [{"duration": 185, "distance": 1420,
            "geometry": {"coordinates": [[87.271, 26.473], [87.266, 26.476], [87.26389, 26.48139]]}}]
        }))
        tracking["position"] = dict(lat=26.473, lng=87.271, updatedAt=99000)
        state["rides"][0].update(status="accepted", driverName="Test Driver")
        page.evaluate("GoRide.refresh()")
        expect(page.locator("#trackEstimate")).to_have_text("About 4 min · 1.4 km by road")
        marker = page.locator(".goride-live-driver")
        expect(marker).to_be_visible()
        click_visible("#locateDriver")
        page.wait_for_timeout(350)
        capture("live")
        page.wait_for_function("""() => {
            const rect = document.querySelector('.goride-live-driver').getBoundingClientRect();
            const sheet = document.getElementById('rideSheet').getBoundingClientRect();
            return rect.top >= 70 && rect.right <= innerWidth && (rect.bottom <= sheet.top || rect.left >= sheet.right);
        }""", timeout=4000)
        tracking["position"] = dict(lat=26.481, lng=87.264, updatedAt=99000)
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        expect(page.locator("#trackStage")).to_have_text("Driver near pickup")
        page.evaluate("GoRide.refresh()")
        assert page.evaluate("alerts.filter(t => t.includes('near the pickup')).length") == 1
        tracking["position"]["updatedAt"] = 55000
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        expect(marker).to_have_count(0)
        expect(page.locator("#trackStage")).to_have_text("Waiting for driver GPS")
        assert not page.evaluate("GoRideMap.hasRoute()")
        tracking.update(status="arrived", position=dict(lat=26.481, lng=87.264, updatedAt=99000))
        state["rides"][0].update(status="arrived")
        page.evaluate("GoRide.refresh()")
        expect(page.locator(".ride-notice")).to_contain_text("has arrived")
        expect(marker).to_be_visible()
        expect(page.locator("#trackEstimate")).to_have_count(0)
        tracking.update(status="in_progress", position=dict(lat=26.473, lng=87.271, updatedAt=99500))
        page.route("https://router.project-osrm.org/**", lambda route: route.abort())
        state["rides"][0].update(status="in_progress")
        page.evaluate("GoRide.refresh()")
        expect(page.locator("#trackStage")).to_have_text("To your destination")
        expect(page.locator("#trackEstimate")).to_contain_text("direct · No road ETA")
        expect(marker).to_be_visible()
        state["rides"][0].update(status="completed", rating=5)
        page.evaluate("GoRide.refresh()")
        expect(marker).to_have_count(0)
        assert page.evaluate("alerts.length") == 5
        assert page.evaluate("alerts.every(t => !t.includes('Test Driver') && !t.includes('Airport'))")
        page.locator("#mapMenu").click()
        page.locator("#rideAlerts").click()
        expect(page.locator("#rideAlerts")).to_have_attribute("aria-pressed", "false")
        page.evaluate("GoRideAlerts.notify('offer')")
        expect(page.locator(".ride-notice")).to_contain_text("New ride request")
        assert page.evaluate("alerts.length") == 5
        page.locator("#mapMenu").click()
        page.wait_for_timeout(500)
        capture("recent")
        page.locator("#returnTrip").click()
        expect(page.locator("#pickup")).to_have_value("Arniko College")
        expect(page.locator("#destination")).to_have_value("Biratnagar Airport")
        expect(page.locator("#pickupNote")).to_have_value("")
        expect(page.locator("#verifyPickup")).not_to_be_checked()
        expect(page.locator("#quietRide")).not_to_be_checked()
        expect(page.locator("#chatOnly")).not_to_be_checked()
        expect(page.locator("#fare")).to_have_text(quote)
        expect(query).to_have_value("Biratnagar Airport")
        capture("return")
        page.wait_for_function("""() => {
            const pins = [...document.querySelectorAll('#map-bg .goride-pin')];
            const sheet = document.querySelector('#rideSheet').getBoundingClientRect();
            return pins.length === 2 && pins.every(pin => {
                const rect = pin.getBoundingClientRect();
                return rect.top >= 64 && rect.bottom <= innerHeight && rect.left >= 0 && rect.right <= innerWidth
                    && (rect.bottom <= sheet.top || rect.left >= sheet.right);
            });
        }""", timeout=8000)
        assert len(rides) == 1 and not errors, errors
        print(f"PASS streets and booking at {width}x{height}")
        page.close()
server.shutdown()
