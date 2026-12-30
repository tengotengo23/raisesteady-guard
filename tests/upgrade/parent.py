"""Drives the parent page of a disposable guest as a parent would. Loopback
only, one fictional PIN. Prints check names, never page contents or tokens."""
import html, http.cookiejar, json, os, re, sys, threading, time, urllib.error, urllib.parse, urllib.request
from pathlib import Path
B, PIN = "http://127.0.0.1:47615", os.environ.get("LAB_PIN", "2863")
KEPT = os.environ.get("LAB_COOKIE")  # keeps this person's own browser cookie between calls
jar = http.cookiejar.MozillaCookieJar(KEPT) if KEPT else http.cookiejar.CookieJar()
if KEPT and Path(KEPT).exists():
    jar.load(ignore_discard=True)
op = urllib.request.build_opener(urllib.request.ProxyHandler({}), urllib.request.HTTPCookieProcessor(jar))

def ask(path, fields=None):
    data = urllib.parse.urlencode(fields).encode() if fields is not None else None
    return op.open(urllib.request.Request(B + path, data, {"Origin": B}), timeout=10).read().decode()

def answer(path, fields=None):
    """The HTTP status and what the page was told to say (err, ok, left)."""
    data = urllib.parse.urlencode(fields).encode() if fields is not None else None
    try:
        r = op.open(urllib.request.Request(B + path, data, {"Origin": B}), timeout=20)
    except urllib.error.HTTPError as e:
        return e.code, {}
    return r.status, dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(r.geturl()).query))

def questions(page):
    """Settings the page asks about: file, names, the state seen, the choices offered."""
    out = []
    for path, value, rest in re.findall(r'<code style="overflow-wrap:anywhere">([^<]*?) · ([^<]*)</code>(.*?)</div>', page, re.S):
        seen = re.search(r'name="seen" value="([0-9a-f]{64})"', rest)
        out.append(dict(file=html.unescape(path), names=sorted(json.loads(html.unescape(value))) if value.startswith("{") else [],
                        seen=seen and seen[1], choices=re.findall(r'name="decision" value="(\w+)"', rest)))
    return out

def csrf(page):
    return re.search(r'name="csrf" value="([^"]+)"', page)[1]

def check(label, ok):
    print("PASS" if ok else "FAIL", label, flush=True)
    if not ok:
        sys.exit(1)

def state():
    for _ in range(60):
        try:
            return json.loads(ask("/parent/state"))
        except OSError:
            time.sleep(0.25)
    check("the parent page answers", False)

def attr(tag, name):
    m = re.search(r'\b%s="([^"]*)"' % name, tag)
    return m and html.unescape(m[1])

def form(page, action):
    """The fields of one form exactly as shown."""
    f = next(x for x in re.findall(r"<form.*?</form>", page, re.S) if 'action="%s"' % action in x)
    out = {}
    for t in re.findall(r"<input[^>]*>", f):
        n = attr(t, "name")
        if n and (attr(t, "type") not in ("checkbox", "radio") or re.search(r"\bchecked\b", t)):
            out[n] = attr(t, "value") or ("on" if attr(t, "type") == "checkbox" else "")
    for n, body in re.findall(r'<select[^>]*name="([^"]*)"[^>]*>(.*?)</select>', f, re.S):
        m = re.search(r'<option[^>]*value="([^"]*)"[^>]*\bselected\b', body) or re.search(r'<option[^>]*value="([^"]*)"', body)
        out[n] = html.unescape(m[1])
    for n, body in re.findall(r'<textarea[^>]*name="([^"]*)"[^>]*>(.*?)</textarea>', f, re.S):
        out[n] = html.unescape(body)
    return out

def login():
    check("the fictional PIN opens the parent page", "/parent/logout" in ask("/parent/login", {"lang": "en", "pin": PIN}))
    return ask("/parent?lang=en")

def enforced(dns):
    c = Path("/etc/chromium/policies/managed/raisesteady-guard.json")
    f = Path("/etc/firefox/policies/policies.json")
    check("the rule files exist", c.exists() and f.exists())
    chrome, fire = json.loads(c.read_text()), json.loads(f.read_text())["policies"]
    check("family DNS in the Chromium rules is " + dns, (chrome.get("DnsOverHttpsMode") == "secure") == (dns == "on"))
    check("family DNS in the Firefox rules is " + dns, (fire.get("DNSOverHTTPS", {}).get("Locked") is True) == (dns == "on"))

def main(cmd, *rest):
    s = state()
    if cmd in ("decline", "accept"):
        check("setup is pending", s["setup"])
        t = re.search(r'name="csrf" value="([^"]+)"', ask("/parent?lang=en"))[1]
        f = {"lang": "en", "band": "9-12", "pinNew": PIN, "pinAgain": PIN, "csrf": t}
        ask("/parent/setup", f)
        check("without the agreement setup stays pending", state()["setup"])
        if cmd == "accept":
            if rest and rest[0] == "on":
                f["dns"] = "on"
            check("setup is accepted", "/parent/logout" in ask("/parent/setup", dict(f, agree="yes")) and not state()["setup"])
    elif cmd == "login":
        check("setup is kept", not s["setup"])
        login()
        if rest:
            enforced(rest[0])
    elif cmd in ("save", "apps"):
        # the settings, or game time and programs: name=value, name=- for a switch turned off
        f = form(login(), "/parent/" + cmd)
        for a in rest:
            k, v = a.split("=", 1)
            if v == "-":
                f.pop(k, None)
            else:
                f[k] = v
        code, said = answer("/parent/" + cmd, f)
        print("ANSWER", said.get("err", said.get("ok", code)), flush=True)
        check("saved " + " ".join(rest), True)
    elif cmd == "pause":
        # Pause the internet: 30, 60, 120, tomorrow or resume
        code, said = answer("/parent/pause", dict(form(login(), "/parent/pause"), dur=rest[0]))
        check("the pause is taken", code == 200 and "err" not in said)
    elif cmd == "request":
        # the first open request that offers this answer
        f = next(x for x in re.findall(r"<form.*?</form>", login(), re.S)
                 if 'action="/parent/request"' in x and 'name="answer" value="%s"' % rest[0] in x)
        code, said = answer("/parent/request", dict(form(f, "/parent/request"), answer=rest[0]))
        check("the answer %s is taken" % rest[0], code == 200 and said.get("ok") == "req_done")
    elif cmd == "setup-says":
        # part of an English sentence of the first page, before anybody has set Guard up
        check("setup is pending", s["setup"])
        check("the setup page says: " + rest[0], rest[0] in html.unescape(ask("/parent?lang=en")))
    elif cmd == "asks":
        # part of an English sentence of the page that asks for the PIN
        page = ask("/parent?lang=en")
        check("the PIN question says: " + rest[0], "/parent/logout" not in page and rest[0] in html.unescape(re.sub("<[^>]+>", "", page)))
    elif cmd == "refused":
        # Somebody who may not set Guard up here: neither the form nor a post.
        check("the form is refused (%s)" % answer("/parent?lang=en")[0], answer("/parent?lang=en")[0] == 403)
        code = answer("/parent/setup", {"lang": "en", "band": "9-12", "pinNew": "9999", "pinAgain": "9999", "agree": "yes", "csrf": "x" * 43})[0]
        check("a posted form is refused (%s)" % code, code == 403 and state()["setup"])
    elif cmd == "try":
        code, said = answer("/parent/login", {"lang": "en", "pin": PIN})
        print("ANSWER", said.get("err", "signed-in"), said.get("left", said.get("wait", "-")), flush=True)
        sys.exit(0 if "err" not in said and code == 200 else 1)
    elif cmd == "guess":
        for _ in range(int(rest[0])):
            said = answer("/parent/login", {"lang": "en", "pin": "0000"})[1]
        print("ANSWER", said.get("err", "signed-in"), said.get("left", said.get("wait", "-")), flush=True)
        check("a guessed PIN never opens the page", "err" in said)
    elif cmd == "open":
        check("this browser is still signed in", "/parent/logout" in ask("/parent?lang=en"))
    elif cmd == "closed":
        page = ask("/parent?lang=en")
        check("this browser sees only the PIN question", "/parent/logout" not in page and "/parent/login" in page)
        code, said = answer("/parent/save", {"lang": "en", "a": "0", "csrf": "x" * 43, "familyDns": "on"})
        check("a save without a PIN goes nowhere (%s)" % code, "ok" not in said)
        code, said = answer("/parent/policy", {"lang": "en", "csrf": "x" * 43, "decision": "remove", "seen": "0" * 64})
        check("a decision without a PIN goes nowhere (%s)" % code, "ok" not in said)
    elif cmd == "questions":
        login()
        page = ask("/parent?lang=en")
        rows = questions(page)
        for q in rows:
            print("QUESTION", q["file"], ",".join(q["names"]) or "-", ",".join(q["choices"]) or "no-buttons", flush=True)
        print("QUESTIONS", len(rows), flush=True)
        if rest:
            q = next(q for q in rows if q["file"] == rest[0] and rest[1] in q["choices"])
            f = {"lang": "en", "csrf": csrf(page), "seen": q["seen"], "decision": rest[1]}
            if len(rest) > 2 and rest[2] == "race":
                got, gate = [], threading.Barrier(2)
                def one(d):
                    gate.wait()
                    got.append(answer("/parent/policy", dict(f, decision=d))[1])
                t = [threading.Thread(target=one, args=(d,)) for d in (rest[1], rest[3])]
                [x.start() for x in t]
                [x.join() for x in t]
                check("of two answers at the same moment one counts", sorted("ok" in g for g in got) == [False, True])
            else:
                code, said = answer("/parent/policy", f)
                check("the answer is taken", code == 200 and said.get("ok") == "saved")
                code, said = answer("/parent/policy", f)
                check("the same answer again is refused as old", said.get("err") == "policyReviewError")
    elif cmd == "no-decision":
        # Signed in with the PIN, but from an account that is no administrator.
        login()
        page = ask("/parent?lang=en")
        rows = questions(page)
        check("the question is shown without buttons", rows and all(not q["choices"] and not q["seen"] for q in rows))
        code = answer("/parent/policy", {"lang": "en", "csrf": csrf(page), "decision": "remove", "seen": "0" * 64})[0]
        check("a posted decision is refused (%s)" % code, code == 403)
    elif cmd == "says":
        # yes|no and part of an English sentence of the page
        there = rest[1] in html.unescape(login())
        check("the page %s: %s" % ("says" if there else "does not say", rest[1]), there == (rest[0] == "yes"))
    elif cmd == "enforced":
        enforced(rest[0])
    elif cmd == "pending":
        sys.exit(0 if s["setup"] else 1)
    elif cmd == "setting":
        # on|off as the form shows one switch
        print("on" if rest[0] in form(login(), "/parent/save") else "off", flush=True)
    else:
        sys.exit("unknown command")

try:
    main(*sys.argv[1:])
finally:
    if KEPT:
        jar.save(ignore_discard=True)
        os.chmod(KEPT, 0o600)
