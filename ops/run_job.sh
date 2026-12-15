#!/bin/bash
# crontab 統一入口：載入 venv 與 .env，再交給 job_runner.py 執行並記錄到 job_runs。
# 用法：run_job.sh <script.py> [參數...]
# 取代原本每行重複的 `cd … && source venv/bin/activate && set -a && source .env && set +a && python3 …`
set -u
BACKEND="$(cd "$(dirname "$0")/../backend" && pwd)"
cd "$BACKEND" || exit 1
set -a
# shellcheck disable=SC1091
source .env
set +a
export PYTHONUNBUFFERED=1
exec "$BACKEND/venv/bin/python" "$BACKEND/../ops/job_runner.py" "$@"
