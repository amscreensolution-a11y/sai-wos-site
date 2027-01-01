"""line_fill.py against a local relay: records, photos + previews, remembered, live copy kept, complete-up-to time"""
import base64, io, json, os, shutil, subprocess, sys, time, urllib.request
from PIL import Image
B = "http://127.0.0.1:8789"; CID = "FILLTEST"; D = "/tmp/tfill/data"; KEY = "tg." + "f" * 40
P = F = 0
def ok(n, c, x=None):
    global P, F
    if c: P += 1; print("  ok  " + n)
    else: F += 1; print("  FAIL " + n + ("  " + json.dumps(x)[:300] if x is not None else ""))
def enc(v):
    if isinstance(v, bool): return {"booleanValue": v}
    if isinstance(v, int): return {"integerValue": str(v)}
    if isinstance(v, str): return {"stringValue": v}
    if isinstance(v, dict): return {"mapValue": {"fields": {k: enc(x) for k, x in v.items()}}}
    if isinstance(v, list): return {"arrayValue": {"values": [enc(x) for x in v]}}
    return {"nullValue": None}
def req(path, body, h=None):
    r = urllib.request.Request(B + path, data=json.dumps(body).encode(), method="POST", headers=dict({"Content-Type": "application/json"}, **(h or {})))
    with urllib.request.urlopen(r, timeout=30) as x: return json.loads(x.read())
def jpg(c, px=900):
    b = io.BytesIO(); Image.new("RGB", (px, px), c).save(b, "JPEG", quality=90); return "data:image/jpeg;base64," + base64.b64encode(b.getvalue()).decode()
shutil.rmtree("/tmp/tfill", ignore_errors=True); os.makedirs(D + "/ph/" + CID)
now = int(time.time() * 1000)
with open(D + "/%s_jobs.jsonl" % CID, "w") as f:
    for i in range(1, 601): f.write(json.dumps({"id": "R-%d" % i, "fields": enc({"id": "R-%d" % i, "up": 1000 + i, "model": "M%d" % i, "sup": 5})["mapValue"]["fields"]}) + "\n")
with open(D + "/%s_meta.jsonl" % CID, "w") as f:
    f.write(json.dumps({"id": "main", "fields": enc({"shop": "x", "up": 7})["mapValue"]["fields"]}) + "\n"); f.write(json.dumps({"id": "vaultX", "fields": enc({"s": "no"})["mapValue"]["fields"]}) + "\n")
for i in range(5): json.dump({"id": "P%d" % i, "fields": enc({"d": jpg((40 * i, 90, 200)), "ts": now})["mapValue"]["fields"]}, open(D + "/ph/%s/P%d.json" % (CID, i), "w"))
json.dump({"id": "PT", "fields": enc({"tg": "abc", "ts": now})["mapValue"]["fields"]}, open(D + "/ph/%s/PT.json" % CID, "w"))
json.dump({"t": "x", "status": {CID: {"ok": True, "fullAt": now - 3600e3}}}, open(D + "/STATUS.json", "w"))
# a phone is on the line first, and R-5 was changed live
import websocket
ws = websocket.create_connection(B.replace("http", "ws") + "/ws?cid=" + CID); ws.send(json.dumps({"t": "hi", "k": KEY, "cid": CID, "p": {"dev": "PH1"}, "cur": 0})); time.sleep(0.4)
ws.send(json.dumps({"t": "put", "c": "jobs", "id": "R-5", "d": {"id": "R-5", "up": 99, "model": "LIVE"}})); time.sleep(0.5)
env = dict(os.environ, RL_URL=B, GH_TOKEN="ghs_" + "g" * 36, RL_GH_CIDS=CID, BK_WAIT="0.01")
out = subprocess.run([sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".github", "line_fill.py"), D], env=env, capture_output=True, text=True, timeout=120)
print(out.stdout.strip()); print(out.stderr.strip()[-600:])
st = req("/st", {"cid": CID, "k": KEY})
ok("all 600 repairs and the shop settings are in the copy (the vault is not)", st["docs"] == 601 and st["old"] == 600, st)
ok("5 photos and their 5 previews are on the line", st["ph"] == 5 and st["th"] == 5, st)
ok("the copy is marked complete up to the full Google read", abs(st["seedDone"] - (now - 3600e3)) < 2, st["seedDone"])
sent = json.load(open(D + "/line_sent_%s.json" % CID))
ok("the photos sent are remembered (the one without a picture is not)", sorted(sent) == ["P0", "P1", "P2", "P3", "P4"], sent)
r0 = st["rowsToday"]
out2 = subprocess.run([sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".github", "line_fill.py"), D], env=env, capture_output=True, text=True, timeout=120)
st2 = req("/st", {"cid": CID, "k": KEY})
ok("the next night writes nothing new (everything already there)", st2["rowsToday"] - r0 <= 2, (r0, st2["rowsToday"], out2.stdout))
# live copy kept: a fresh phone's full load shows R-5 as LIVE
ws2 = websocket.create_connection(B.replace("http", "ws") + "/ws?cid=" + CID); ws2.send(json.dumps({"t": "hi", "k": KEY, "cid": CID, "p": {"dev": "PH2"}, "cur": 0, "full": 1}))
ws2.settimeout(3); docs = {}; got = []
for _ in range(50):
    m = None
    while True:
        m = json.loads(ws2.recv()); got.append(m.get("t"))
        if m.get("t") == "docs": break
    for x in m.get("L") or []: docs[x["c"] + "/" + x["id"]] = x.get("d")
    if not m.get("more"): break
    ws2.send(json.dumps({"t": "more", "cur": m["seq"], "full": 1}))
r5 = docs.get("jobs/R-5")
ok("the repair changed live on a phone is not overwritten by the older backup copy", (r5 or {}).get("model") == "LIVE", (len(docs), got[:12]))
bad = subprocess.run([sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".github", "line_fill.py"), D], env=dict(env, GH_TOKEN="ghs_" + "b" * 36), capture_output=True, text=True, timeout=60)
ok("a wrong token fills nothing and says it carries on next run", "not filled this run" in bad.stdout and bad.returncode == 1, bad.stdout)
print("\nPASS %d  FAIL %d" % (P, F)); sys.exit(1 if F else 0)
