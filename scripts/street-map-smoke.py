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
    for width, height in [(390, 844), (1440, 900)]:
        page = browser.new_page(viewport={"width": width, "height": height}, ignore_https_errors=True)
        rides = []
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
        page.add_init_script("Object.defineProperty(navigator,'geolocation',{value:{getCurrentPosition:(ok,fail)=>fail({code:1})}})")
        page.goto(origin, wait_until="domcontentloaded", timeout=120000)
        page.wait_for_function("window.GoRideSheet && window.GoRide?.getSession()")
        query = page.locator("#cityQuery")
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
        page.locator("#bookingForm button[type=submit]").click()
        expect(page.locator("#rideStatus")).to_contain_text("Select your pickup")
        assert not rides
        page.locator("#pickup").fill("airport")
        page.locator("#pickupSuggestionBox button").first.click()
        page.locator(".pickup-note summary").click()
        page.locator("#pickupNote").fill("Meet by the sign")
        page.locator("#verifyPickup").check()
        page.locator(".ride-preferences summary").click()
        page.locator("#quietRide").check()
        page.locator("#chatOnly").check()
        expect(page.locator("#preferenceSummary")).to_have_text("Quiet · Chat")
        quote = page.locator("#fare").inner_text()
        page.locator("#bookingForm button[type=submit]").click()
        expect(page.locator("#rideStatus")).to_contain_text("LOCAL-1")
        assert len(rides) == 1 and rides[0]["pickupCoords"] == {"lat": 26.48139, "lng": 87.26389}
        assert rides[0]["destinationCoords"] == {"lat": 26.4451847, "lng": 87.2800537}
        assert rides[0]["pickupNote"] == "Meet by the sign"
        assert all(rides[0][key] for key in ("verifyPickup", "quietRide", "chatOnly"))
        assert quote == f"NPR {rides[0]['expectedFare']}"
        expect(page.locator("#bookingForm button[type=submit]")).to_be_disabled()
        expect(page.locator("#passengerActiveRide")).to_contain_text("No one has accepted")
        expect(page.locator("#bookingPanel")).to_be_hidden()
        state["rides"][0].update(status="completed", rating=5)
        page.evaluate("GoRide.refresh()")
        page.locator("[data-repeat=reverse]").click()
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
