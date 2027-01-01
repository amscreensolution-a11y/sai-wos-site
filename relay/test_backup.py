#!/usr/bin/env python3
"""nightly backup from the Cloudflare copy (stored key or the run's GitHub token): merged with the last good backup, only new photos, Google only for the rest,
works while Google is at its limit. Needs: wrangler dev (this folder) on 127.0.0.1:8670 with BKEYS for SHRISAI, GHREPO and GH_API=http://127.0.0.1:8672."""
import json, os, subprocess, sys, threading, time, urllib.request, shutil, http.server, socketserver
RL, BK, KEY = "http://127.0.0.1:8670", "z" * 32, "q" * 24
SCRIPT = os.environ.get("BK_SCRIPT", "/home/claude/sai-workshop-os/.github/cloud_backup.py")
P = F = 0
def ok(n, c, x=""):
    global P, F
    if c: P += 1; print("  ok  " + n)
    else: F += 1; print("  FAIL " + n + ("  " + str(x)[:500] if x != "" else ""))
# --- a stand-in for Google's Firestore REST: lists, counts reads, can refuse (429) ---
G = {"reads": [], "quota": False, "patch": []}
DOCS = {"wos_codes": [], "c_SHRISAI_dev": [{"id": "D1", "f": {"st": {"stringValue": "ALLOWED"}}}],
        "c_SHRISAI_jobs": [{"id": "R-0001", "f": {"id": {"stringValue": "R-0001"}, "st": {"stringValue": "GOOGLE ONLY"}, "up": {"integerValue": "5"}}}],
        "c_SHRISAI_ph": [{"id": "GPH1", "f": {"id": {"stringValue": "GPH1"}, "d": {"stringValue": "data:image/jpeg;base64,GG"}}}]}
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        path = self.path.split("?")[0].strip("/"); G["reads"].append(path)
        if G["quota"]: self.send_response(429); self.end_headers(); self.wfile.write(b'{"error":"quota"}'); return
        if path.count("/") == 1:  # one document (status)
            self.send_response(404); self.end_headers(); return
        L = DOCS.get(path, [])
        body = {"documents": [{"name": "x/" + path + "/" + d["id"], "updateTime": "2026-12-01T00:00:00Z", "fields": d["f"]} for d in L]}
        self.send_response(200); self.send_header("content-type", "application/json"); self.end_headers(); self.wfile.write(json.dumps(body).encode())
    def do_PATCH(self):
        n = int(self.headers.get("content-length") or 0); G["patch"].append(self.rfile.read(n))
        if G["quota"]: self.send_response(429); self.end_headers(); return
        self.send_response(200); self.end_headers(); self.wfile.write(b"{}")
srv = socketserver.ThreadingTCPServer(("127.0.0.1", 8671), H); srv.daemon_threads = True
threading.Thread(target=srv.serve_forever, daemon=True).start()
# --- a stand-in for GitHub: a run's token opens the private repository, another token does not ---
class GH(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        good = self.headers.get("Authorization") == "Bearer ghs_" + "g" * 36 and self.path == "/repos/amscreensolution-a11y/sai-workshop-os"
        self.send_response(200 if good else 404); self.send_header("content-type", "application/json"); self.end_headers()
        self.wfile.write(json.dumps({"full_name": "amscreensolution-a11y/sai-workshop-os", "private": True} if good else {"message": "Not Found"}).encode())
gsrv = socketserver.ThreadingTCPServer(("127.0.0.1", 8672), GH); gsrv.daemon_threads = True
threading.Thread(target=gsrv.serve_forever, daemon=True).start()
# --- the line's copy: live records, old records copied in, photos ---
def post(path, body):
    r = urllib.request.Request(RL + path, data=json.dumps(body).encode(), method="POST"); return json.loads(urllib.request.urlopen(r).read())
def ws_put(recs):  # live puts through the WebSocket (node helper)
    js = "const ws=new WebSocket('%s/ws?cid=SHRISAI'.replace('http','ws'));ws.onopen=()=>{ws.send(JSON.stringify({t:'hi',k:'%s',cid:'SHRISAI',p:{dev:'T'},cur:0}));let i=0;for(const r of %s)ws.send(JSON.stringify({t:'put',c:r.c,id:r.id,tag:'t'+(i++),d:r.d}));setTimeout(()=>process.exit(0),800)};" % (RL, KEY, json.dumps(recs))
    subprocess.run(["node", "-e", js], check=True, timeout=30)
t = int(time.time() * 1000)
ws_put([{"c": "jobs", "id": "R-0100", "d": {"id": "R-0100", "st": "READY", "up": t}},
        {"c": "sale", "id": "B-0100", "d": {"id": "B-0100", "total": 100, "up": t}},
        {"c": "rpl", "id": "RP-1", "d": {"id": "RP-1", "name": "Combo", "up": t}},
        {"c": "_meta", "id": "main", "d": {"settings": {"shop": "SAI"}, "up": t}},
        {"c": "ph", "id": "LPH1", "d": {"id": "LPH1", "d": "data:image/jpeg;base64,L1", "ts": t}}])
post("/shp?cid=SHRISAI", {"k": KEY, "store": 1, "sheet": 0, "recs": [{"c": "jobs", "id": "R-0050", "d": {"id": "R-0050", "st": "DELIVERED", "up": 1000}},
     {"c": "party", "id": "PA1", "d": {"id": "PA1", "name": "KDM", "up": 1000}}], "phs": {"SPH1": "data:image/jpeg;base64,S1"}})
# --- the last good backup (a git repo with a 'backups' branch) ---
W = "/tmp/bkt"; shutil.rmtree(W, ignore_errors=True); os.makedirs(W + "/repo/data/ph/SHRISAI")
def wj(p, L):
    with open(p, "w") as f:
        for d in L: f.write(json.dumps(d, sort_keys=True) + "\n")
wj(W + "/repo/data/SHRISAI_jobs.jsonl", [{"id": "R-0050", "updated": "x", "fields": {"id": {"stringValue": "R-0050"}, "st": {"stringValue": "OLD BACKUP, NEWER"}, "up": {"integerValue": "2000"}}},
                                         {"id": "R-0009", "updated": "x", "fields": {"id": {"stringValue": "R-0009"}, "st": {"stringValue": "ONLY IN OLD BACKUP"}, "up": {"integerValue": "9"}}}])
with open(W + "/repo/data/ph/SHRISAI/OLDPH.json", "w") as f: f.write(json.dumps({"id": "OLDPH", "fields": {"d": {"stringValue": "data:image/jpeg;base64,OO"}}}) + "\n")
with open(W + "/repo/data/STATUS.json", "w") as f: json.dump({"t": "2026-12-29T00:00:00Z", "status": {"SHRISAI": {"ok": True}}}, f)
g = lambda *a: subprocess.run(["git"] + list(a), cwd=W + "/repo", capture_output=True, check=True)
g("init", "-q", "-b", "backups"); g("-c", "user.email=t@t", "-c", "user.name=t", "add", "."); g("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "prev")
def run(out, **env):
    e = dict(os.environ, FB_KEY="x", FB_BASE="http://127.0.0.1:8671", RL_URL=RL, RL_BKEYS=json.dumps({"SHRISAI": BK}), BK_OUT=out, BK_WAIT="0.001", BK_PREV="backups", BK_FULL="0")
    e.update(env); r = subprocess.run([sys.executable, SCRIPT], cwd=W + "/repo", env=e, capture_output=True, text=True, timeout=300)
    return r.returncode, r.stdout + r.stderr
def rd(p):
    try: return {json.loads(l)["id"]: json.loads(l) for l in open(p)}
    except FileNotFoundError: return {}
# run 1: normal night
G["reads"].clear(); code, log = run(W + "/o1")
jobs = rd(W + "/o1/SHRISAI_jobs.jsonl"); st = json.load(open(W + "/o1/STATUS.json"))["status"]["SHRISAI"]
ok("run 1 finished", code == 0, log)
ok("repairs: the line's copy merged with the last backup (newer wins, nothing dropped)", set(jobs) == {"R-0100", "R-0050", "R-0009"} and jobs["R-0050"]["fields"]["st"]["stringValue"] == "OLD BACKUP, NEWER" and jobs["R-0100"]["fields"]["st"]["stringValue"] == "READY", list(jobs))
ok("bills, parties, replacements, settings come from the line", "B-0100" in rd(W + "/o1/SHRISAI_sale.jsonl") and "PA1" in rd(W + "/o1/SHRISAI_party.jsonl") and "RP-1" in rd(W + "/o1/SHRISAI_rpl.jsonl") and "main" in rd(W + "/o1/SHRISAI_meta.jsonl"))
ok("new photos from the line written as their own files; the old one not fetched again", sorted(os.listdir(W + "/o1/ph/SHRISAI")) == ["LPH1.json", "SPH1.json"] and st["n"]["ph"] == 3 and st["phRid"] >= 2, (os.listdir(W + "/o1/ph/SHRISAI"), st))
ph = json.load(open(W + "/o1/ph/SHRISAI/LPH1.json"))
ok("a photo file keeps Google's format (restorable the same way)", ph["fields"]["d"]["stringValue"].startswith("data:image") and ph["id"] == "LPH1")
line_reads = [r for r in G["reads"] if any(r.endswith("_" + c) for c in ("jobs", "sale", "party", "ph", "msg", "prod", "cust", "pay"))]
ok("Google was not read for the shop's records or photos — only for the rest (devices …)", not line_reads and "c_SHRISAI_dev" in G["reads"], (line_reads, G["reads"][:8]))
ok("the app is told where the data came from", any(b"Cloudflare copy" in p for p in G["patch"]))
# commit run 1 as the new last good backup, add a photo on the line, run 2: only that photo
def keep(out):
    subprocess.run("cp %s/*.jsonl %s/STATUS.json %s/repo/data/ && cp -r %s/ph/. %s/repo/data/ph/" % (out, out, W, out, W), shell=True, check=True)
    g("-c", "user.email=t@t", "-c", "user.name=t", "add", "."); g("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "n")
keep(W + "/o1")
ws_put([{"c": "ph", "id": "LPH2", "d": {"id": "LPH2", "d": "data:image/jpeg;base64,L2", "ts": t}}])
code, log = run(W + "/o2"); st2 = json.load(open(W + "/o2/STATUS.json"))["status"]["SHRISAI"]
ok("run 2: only the photo added since — the rest is not downloaded again", code == 0 and sorted(os.listdir(W + "/o2/ph/SHRISAI")) == ["LPH2.json"] and st2["n"]["ph"] == 4 and st2["phRid"] > st["phRid"], (os.listdir(W + "/o2/ph/SHRISAI"), st2.get("phRid"), log[-400:]))
ok("…and the photo list still names every photo", set(rd(W + "/o2/SHRISAI_ph.jsonl")) >= {"LPH1", "LPH2", "SPH1"}, list(rd(W + "/o2/SHRISAI_ph.jsonl")))
keep(W + "/o2")
# run 3: Google at its daily limit
G["quota"] = True; code, log = run(W + "/o3"); G["quota"] = False
j3 = rd(W + "/o3/SHRISAI_jobs.jsonl"); st3 = json.load(open(W + "/o3/STATUS.json"))["status"]["SHRISAI"]
ok("Google at its limit: the shop's records are still backed up from the line, and the job does not fail", code == 0 and set(j3) == {"R-0100", "R-0050", "R-0009"} and "dev" in st3["failed"] and not (set(st3["failed"]) & {"jobs", "sale", "ph"}), (code, st3.get("failed"), log[-500:]))
# run 4: Sunday check — Google read in full too, and what only Google had is added
code, log = run(W + "/o4", BK_FULL="1"); j4 = rd(W + "/o4/SHRISAI_jobs.jsonl")
ok("weekly check: the record only Google had is added; the photo only Google had too", code == 0 and "R-0001" in j4 and os.path.exists(W + "/o4/ph/SHRISAI/GPH1.json") and {"R-0100", "R-0009"} <= set(j4), (list(j4), log[-400:]))
# run 5: the line unreachable → Google as before
code, log = run(W + "/o5", RL_URL="http://127.0.0.1:1"); j5 = rd(W + "/o5/SHRISAI_jobs.jsonl")
ok("line unreachable: Google as before", code == 0 and "R-0001" in j5 and "backup line not reachable" in log, log[-400:])
# run 6/7: no stored key — the run's own GitHub token
code, log = run(W + "/o6", RL_BKEYS="", GH_TOKEN="ghs_" + "g" * 36)
ok("no stored key: the run's own GitHub token opens the line's copy", code == 0 and "backup line copy" in log and "R-0100" in rd(W + "/o6/SHRISAI_jobs.jsonl"), log[-400:])
code, log = run(W + "/o7", RL_BKEYS="", GH_TOKEN="ghs_" + "b" * 36)
ok("a token that does not open the repository is refused (Google as before)", code == 0 and "backup line not reachable" in log and "403" in log, log[-400:])
print("\nPASS %d  FAIL %d" % (P, F)); srv.shutdown(); sys.exit(1 if F else 0)
