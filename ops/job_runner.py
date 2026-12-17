"""排程執行紀錄（1.4）：包住每一支 crontab 排程，把開始／結束時間、成敗、筆數寫進 job_runs。

用法（由 ops/run_job.sh 呼叫，工作目錄是 backend/）：
    venv/bin/python ../ops/job_runner.py daily_update.py [參數...]

為什麼用外層包裝而不是在每支腳本裡加 decorator：
- 腳本當掉、被砍、import 就失敗、甚至根本沒啟動，外層都記得到；寫在腳本裡就記不到這些情況。
- 14 支腳本不用各改一次。

判定：
- 結束代碼非 0（含被 signal 砍掉）→ failed
- 腳本印出 `JOB_RESULT rows=N failed=M steps_failed=a,b`，且 M>0 或有子步驟失敗 → warning
- 其他 → success
failed 只在「上一次不是 failed」時發 Telegram（每 2 分鐘的排程壞掉時才不會洗版），恢復時再發一次。
紀錄寫入失敗不影響排程本身執行。
"""
import collections
import os
import json
import re
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

sys.path.insert(0, os.getcwd())  # backend/，才 import 得到 app.db

TZ = ZoneInfo("Asia/Taipei")
RESULT_RE = re.compile(r"^JOB_RESULT rows=(\d+) failed=(\d+)(?: steps_failed=(\S+))?")
# X2：步驟＝輸出行開頭的「[標籤]」，標籤換了就算進入下一步；不必改各支腳本就能知道每步花多久
STEP_RE = re.compile(r"^\[([^\]]{1,30})\]")


def _now() -> datetime:
    return datetime.now(TZ).replace(tzinfo=None)


def _iso(dt: datetime) -> str:
    return dt.isoformat(timespec="seconds")


def _notify(text: str):
    # 維運告警只發個人，不發群組
    token, chat_id = os.environ.get("TELEGRAM_BOT_TOKEN"), os.environ.get("TELEGRAM_CHAT_ID")
    if not token or not chat_id:
        return
    try:
        payload = urllib.parse.urlencode({"chat_id": chat_id, "text": text}).encode()
        urllib.request.urlopen(f"https://api.telegram.org/bot{token}/sendMessage", payload, timeout=10)
    except Exception as e:
        print(f"[job_runner] Telegram 通知失敗: {e}", flush=True)


def main() -> int:
    if len(sys.argv) < 2:
        print("用法: job_runner.py <script.py> [args...]", file=sys.stderr)
        return 2
    script, args = sys.argv[1], sys.argv[2:]
    job = script.removesuffix(".py")

    db = None
    run_id = None
    started = _now()
    try:
        from app import db as _db
        db = _db
        db.ensure_job_runs_table()
        run_id = db.record_job_start(job, _iso(started))
    except Exception as e:
        print(f"[job_runner] 寫入開始紀錄失敗（照樣執行排程）: {e}", flush=True)

    tail = collections.deque(maxlen=15)
    result = None
    t0 = time.monotonic()
    steps: dict[str, float] = {}      # 標籤 → 累計秒數（同一標籤出現多段會加總）
    cur_step, cur_at = None, t0
    # -u：子程序輸出不緩衝，log 跟原本一樣即時
    proc = subprocess.Popen(
        [sys.executable, "-u", os.path.join("scripts", script), *args],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1,
    )
    for line in proc.stdout:
        sys.stdout.write(line)
        sys.stdout.flush()
        tail.append(line.rstrip())
        sm = STEP_RE.match(line.strip())
        if sm and sm.group(1) not in ("job_runner", "TG") and sm.group(1) != cur_step:
            now_m = time.monotonic()
            if cur_step:
                steps[cur_step] = steps.get(cur_step, 0) + now_m - cur_at
            cur_step, cur_at = sm.group(1), now_m
        m = RESULT_RE.match(line.strip())
        if m:
            result = m
    exit_code = proc.wait()
    duration = time.monotonic() - t0
    if cur_step:
        steps[cur_step] = steps.get(cur_step, 0) + time.monotonic() - cur_at
    steps_json = json.dumps({k: round(v, 1) for k, v in steps.items()}, ensure_ascii=False) if steps else None
    if steps:
        top = sorted(steps.items(), key=lambda kv: -kv[1])[:8]
        print("[job_runner] 步驟耗時：" + "、".join(f"{k} {v:.0f}s" for k, v in top), flush=True)

    rows = int(result.group(1)) if result else None
    message = None
    if exit_code != 0:
        status = "failed"
        message = "\n".join(tail)[-2000:]
    elif result and (int(result.group(2)) > 0 or (result.group(3) or "-") != "-"):
        status = "warning"
        parts = []
        if int(result.group(2)) > 0:
            parts.append(f"個別失敗 {result.group(2)} 筆")
        if (result.group(3) or "-") != "-":
            parts.append(f"子步驟失敗：{result.group(3)}")
        message = "；".join(parts)
    else:
        status = "success"

    print(f"[job_runner] {job} {status}（exit={exit_code}，{duration:.0f}s）", flush=True)

    if db and run_id:
        try:
            db.record_job_finish(run_id, _iso(_now()), status, exit_code, duration, rows, message, steps_json)
            prev = db.get_previous_job_status(job, run_id)
            if status == "failed" and prev != "failed":
                _notify(f"🔴 [排程失敗] {job}（exit={exit_code}）\n{(message or '')[-600:]}")
            elif status != "failed" and prev == "failed":
                _notify(f"🟢 [排程恢復] {job} 已恢復正常")
            now = _now()
            db.prune_job_runs(_iso(now - timedelta(days=30)), _iso(now - timedelta(days=90)))
        except Exception as e:
            print(f"[job_runner] 寫入結束紀錄失敗: {e}", flush=True)
    elif status == "failed":
        # 連 DB 都寫不進去時，至少發一次通知
        _notify(f"🔴 [排程失敗] {job}（exit={exit_code}，且無法寫入 job_runs）")

    return exit_code


if __name__ == "__main__":
    sys.exit(main())
