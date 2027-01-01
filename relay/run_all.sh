#!/bin/bash
# runs every relay test against local wrangler dev instances (one per port), fresh storage each time
cd "$(dirname "$0")"
SH='{"SHEETTEST":"http://127.0.0.1:8799/exec","PHOTOTEST":"http://127.0.0.1:8797/exec","OLDSCRIPT":"http://127.0.0.1:8795/exec","KICKTEST":"http://127.0.0.1:8798/exec"}'
BK='{"FULLTEST":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","HASHTEST":"sha256:9432eaeb3d35fc96836055c988e45bd07ef2ef9f63c88f8f3f22f5287a4cb32a"}'
pkill -f "wrangler dev --port 87" 2>/dev/null; sleep 1
start(){ rm -rf /tmp/rl_$1; npx wrangler dev --port $1 --ip 127.0.0.1 --inspector-port $2 --persist-to /tmp/rl_$1 --var "SHEETS:$SH" --var "BKEYS:$BK" $3 > /tmp/rl_$1.log 2>&1 & }
start 8787 9387; start 8791 9391; start 8792 9392 "--var SEED_CAP:200"; start 8793 9393; start 8794 9394; start 8796 9396; start 8790 9390
for p in 8787 8791 8792 8793 8794 8796 8790; do for i in $(seq 1 60); do curl -s --noproxy 127.0.0.1 http://127.0.0.1:$p/health >/dev/null 2>&1 && break; sleep 1; done; done
R=0
for t in "test_relay" "test_sheet" "test_full" "test_photos" "test_oldscript" "test_join" "test_thumbs"; do
  out=$(node $t.mjs 2>&1); echo "$t: $(echo "$out" | grep -E '^PASS|PASS [0-9]+' | tail -1)"; echo "$out" | grep FAIL | grep -v "FAIL 0" ; echo "$out" | grep -q "FAIL 0" || R=1
done
pkill -f "wrangler dev --port 87" 2>/dev/null
rm -rf /tmp/rl_8794; npx wrangler dev --port 8794 --ip 127.0.0.1 --inspector-port 9394 --persist-to /tmp/rl_8794 > /tmp/rl_8794.log 2>&1 &
for i in $(seq 1 60); do curl -s --noproxy 127.0.0.1 http://127.0.0.1:8794/health >/dev/null 2>&1 && break; sleep 1; done
out=$(node test_range.mjs 2>&1); echo "test_range: $(echo "$out" | grep -E 'PASS' | tail -1)"; echo "$out" | grep -q "FAIL 0" || R=1
pkill -f "wrangler dev --port 87" 2>/dev/null
exit $R
