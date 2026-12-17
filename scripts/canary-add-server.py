#!/usr/bin/env python3
"""Adds one real server to the canary and tests its BMC, read-only.

  scripts/canary-add-server.py 192.0.2.10     run it in a terminal of your own

It works through the public API with the owner's own login, so permissions and
the audit log apply. Passwords are typed here without echo, go only to the
application on this machine, and are never printed or stored. The server is
contacted only after a "y". What already exists is reused, nothing is changed
or deleted. CANARY_URL and CANARY_CA choose another stack (tests).
"""
import getpass, hashlib, ipaddress, json, os, pathlib, re, socket, ssl, subprocess, sys, time, urllib.error, urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
URL = os.environ.get("CANARY_URL", "https://localhost:9445")
CA = os.environ.get("CANARY_CA", str(ROOT / ".secrets-canary/tls_cert.pem"))
MODEL = ("Dell", "PowerEdge R640", 1)


class ApiError(Exception):
    def __init__(self, status, code):
        super().__init__(f"the application answered {status} {code}")
        self.code = code


class Api:
    def __init__(self):
        self.cookies, self.csrf = {}, ""
        self.open = urllib.request.build_opener(
            urllib.request.ProxyHandler({}),
            urllib.request.HTTPSHandler(context=ssl.create_default_context(cafile=CA))).open

    def call(self, method, path, body=None):
        head = {"Origin": URL, "Content-Type": "application/json", "X-CSRF-Token": self.csrf,
                "Cookie": "; ".join(f"{k}={v}" for k, v in self.cookies.items())}
        data = None if body is None else json.dumps(body).encode()
        try:
            res = self.open(urllib.request.Request(URL + "/api/v1" + path, data, head, method=method), timeout=30)
        except urllib.error.HTTPError as e:
            try:
                code = json.load(e)["error"]["code"]
            except (ValueError, KeyError, TypeError):
                code = ""
            raise ApiError(e.code, code) from None
        with res:
            for c in res.headers.get_all("Set-Cookie") or []:
                name, _, value = c.split(";")[0].partition("=")
                self.cookies[name] = value
            raw = res.read()
        return json.loads(raw) if raw else {}

    def all(self, path):
        items, cursor = [], None
        while True:
            sep = "&" if "?" in path else "?"
            page = self.call("GET", path + sep + "limit=200" + (f"&cursor={cursor}" if cursor else ""))
            items += page["items"]
            cursor = page.get("next_cursor")
            if not cursor:
                return items


def ask(text, default=""):
    return input(f"{text} [{default}]: " if default else f"{text}: ").strip() or default


def yes(text):
    return input(f"{text} [y/N]: ").strip().lower() in ("y", "ya")


def certificate(host):
    """The certificate the BMC presents. Nothing is sent beyond the TLS greeting."""
    ctx = ssl.create_default_context()
    ctx.check_hostname, ctx.verify_mode = False, ssl.CERT_NONE
    with socket.create_connection((host, 443), timeout=8) as raw, ctx.wrap_socket(raw) as tls:
        der = tls.getpeercert(binary_form=True)
    pem = ssl.DER_cert_to_PEM_cert(der).encode()
    run = lambda data, *a: subprocess.run(["openssl", *a], input=data, capture_output=True, check=True).stdout
    key = run(run(pem, "x509", "-pubkey", "-noout"), "pkey", "-pubin", "-outform", "der")
    about = run(pem, "x509", "-noout", "-subject", "-enddate").decode().strip()
    return about, hashlib.sha256(der).hexdigest(), hashlib.sha256(key).hexdigest()


def find_or_add(api, what, listing, match, path, body):
    for item in api.all(listing):
        if match(item):
            print(f"  exists   {what}")
            return item
    item = api.call("POST", path, body)
    print(f"  created  {what}")
    return item


def main():
    if len(sys.argv) != 2:
        sys.exit("Usage: scripts/canary-add-server.py IDRAC_IP_ADDRESS")
    try:
        host = str(ipaddress.IPv4Address(sys.argv[1]))
    except ValueError:
        sys.exit("Not a valid IP address. Example: 192.0.2.10")
    if not sys.stdin.isatty():
        sys.exit("Run this in a terminal of your own: it asks for passwords.")

    print(f"Real server to be contacted: iDRAC at {host}, read-only.")
    if not yes(f"Is {host} the iDRAC of your own {MODEL[1]} server, and may it be read?"):
        sys.exit("Cancelled. No server was contacted.")
    try:
        about, fingerprint, pin = certificate(host)
    except OSError as e:
        sys.exit(f"The iDRAC cannot be reached from this computer: {e}. No data was created.")
    print(f"\nCertificate presented by {host}:\n{about}")
    print("SHA-256 fingerprint:\n" + "\n".join(re.findall(".{32}", fingerprint)))
    print("Compare it in a browser: open the iDRAC, click the padlock, open the certificate details and look at the SHA-256 fingerprint.")
    if not yes("Does it match?"):
        sys.exit("Cancelled. No data was created and no password was sent.")

    print("\nSign in to the application at " + URL)
    api = Api()
    user = ask("Application username", "admin")
    api.call("POST", "/auth/login", {"username": user, "password": getpass.getpass("Application password (hidden): ")})
    me = api.call("GET", "/auth/me")
    api.csrf = me["csrf_token"]
    try:
        if me["session"]["mfa_pending"]:
            api.call("POST", "/auth/mfa/verify", {"code": ask("Authenticator code")})
            me = api.call("GET", "/auth/me")
            api.csrf = me["csrf_token"]
        add(api, me, host, pin)
    finally:
        api.call("POST", "/auth/logout")


def add(api, me, host, pin):
    have = {p["permission"] for p in me["permissions"] if p["all_sites"]}
    if missing := {"inventory.write", "credentials.manage"} - have:
        sys.exit(f"This account lacks the permissions {', '.join(sorted(missing))}. Grant it the Inventory admin and Security admin roles first.")

    print("\nPress Enter to use the value in brackets. Names can be changed later, codes cannot.")
    site_code = ask("Site code", "DC1").upper()
    rack_code = ask("Rack code", "A01").upper()
    name = ask("Server name", "r640-01")
    by = lambda key, value: lambda i: i[key].lower() == value.lower()
    site = find_or_add(api, f"site {site_code}", "/sites", by("code", site_code), "/sites", {"code": site_code, "name": f"Data Center {site_code}"})
    racks = [r for r in api.all(f"/racks?site_id={site['id']}") if r["code"].upper() == rack_code]
    if racks:
        print(f"  exists   rack {rack_code}")
    else:
        rooms = api.all(f"/rooms?site_id={site['id']}")
        room = rooms[0] if rooms else api.call("POST", "/rooms", {"site_id": site["id"], "code": "R1", "name": "Server Room"})
        api.call("POST", "/racks", {"room_id": room["id"], "code": rack_code, "name": f"Rack {rack_code}", "height_u": 42})
        print(f"  created  rack {rack_code}, 42 U, in room {room['code']}")
    maker, model, height = MODEL
    kind = find_or_add(api, f"device type {maker} {model}", "/device-types", by("model", model), "/device-types",
                       {"manufacturer": maker, "model": model, "category": "server", "height_u": height})
    device = find_or_add(api, f"device {name}", f"/devices?site_id={site['id']}", by("name", name), "/devices",
                         {"site_id": site["id"], "type_id": kind["id"], "name": name, "lifecycle": "active"})
    try:
        api.call("GET", f"/devices/{device['id']}/bmc")
        sys.exit(f"{name} already has a BMC. Change it on the BMC tab in the application.")
    except ApiError as e:
        if e.code != "bmc_not_configured":
            raise
    find_or_add(api, f"management network {host}/32", "/bmc/management-cidrs", lambda c: c["site_id"] == site["id"] and c["cidr"] == f"{host}/32" and c["port"] == 443,
                "/bmc/management-cidrs", {"site_id": site["id"], "cidr": f"{host}/32", "description": f"iDRAC {name}"})

    print("\niDRAC account for this application only, with Read Only privilege:")
    login = ask("Username iDRAC")
    secret = getpass.getpass("iDRAC password (hidden): ")
    if not login or not secret:
        sys.exit("Empty, so the iDRAC was not registered. Run this command again; the data above will be reused.")
    api.call("POST", f"/devices/{device['id']}/bmc", {"host": host, "tls": {"mode": "pin", "pin_sha256": pin}, "credential": {"username": login, "password": secret}})
    print("  testing once, for at most 1 minute …")
    for _ in range(60):
        ep = api.call("GET", f"/devices/{device['id']}/bmc")
        if ep["status"] in ("ready", "needs_review", "failed"):
            break
        time.sleep(1)
    page = f"{URL}/infrastructure/devices/{device['id']}"
    print({
        "ready": "\nREADY. Open this page, go to the BMC tab and click Start monitoring:",
        "needs_review": "\nConnected successfully. Open this page, go to the BMC tab, select Review identity, Use BMC identity,\nthen Start monitoring:",
        "failed": f"\nFAILED: {ep['connectivity']}. No retry was made to avoid locking the iDRAC account. Check the BMC tab:",
    }.get(ep["status"], "\nThe test has not finished. See the result on the BMC tab:") + f"\n{page}")


if __name__ == "__main__":
    try:
        main()
    except (KeyboardInterrupt, EOFError):
        sys.exit("\nCancelled.")
    except ApiError as e:
        sys.exit(f"\nStopped: {e}.")
    except urllib.error.URLError as e:
        sys.exit(f"\nCannot open the application at {URL}: {e.reason}. Run scripts/canary.sh first.")
