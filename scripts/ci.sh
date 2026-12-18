#!/usr/bin/env bash
# Every check a deploy depends on, in this order, stopping at the first failure:
#   typecheck  npx tsc --noEmit -p tsconfig.json
#   vitest     npx vitest run
#   pytest     python -m pytest pipeline/tests -q
#   build      npm run build
#   e2e        npx playwright test   (playwright.config.ts serves the build above with vite preview; a
#              server already on the port is reused only if it serves this very build)
# A summary with each step's result and duration is printed at the end, after a failure too, and the
# exit status is the failing step's (0 when everything passed).
#
# Usage: bash scripts/ci.sh            Works in Git Bash on Windows and in bash on Linux.
#        PYTHON=/path/to/python bash scripts/ci.sh   to choose the interpreter (default: python, else python3)
#        E2E_PORT=4192 bash scripts/ci.sh            to run the e2e tests on another port
set -uo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 1

if [ -n "${PYTHON:-}" ]; then
  PY=$PYTHON
elif command -v python >/dev/null 2>&1; then
  PY=python  # on Windows, python3 is often the Microsoft Store stub
else
  PY=python3
fi

STEPS=(typecheck vitest pytest build e2e)
names=()
results=()
times=()

now_us() {  # microseconds since the epoch
  if [ -n "${EPOCHREALTIME:-}" ]; then
    echo "${EPOCHREALTIME/[.,]/}"  # bash 5; the separator follows the locale
  else
    echo "$(( $(date +%s) * 1000000 ))"
  fi
}

seconds() {  # milliseconds -> "12.3 s"
  printf '%d.%d s' "$(( $1 / 1000 ))" "$(( ($1 % 1000) / 100 ))"
}

START=$(now_us)

summary() {
  local code=$1 i step result shown
  echo
  echo "CI summary"
  printf '  %-10s %-9s %9s\n' "step" "result" "time"
  for step in "${STEPS[@]}"; do
    shown=0
    for i in "${!names[@]}"; do
      if [ "${names[$i]}" = "$step" ]; then
        printf '  %-10s %-9s %9s\n' "$step" "${results[$i]}" "$(seconds "${times[$i]}")"
        shown=1
      fi
    done
    [ "$shown" -eq 1 ] || printf '  %-10s %-9s %9s\n' "$step" "not run" "-"
  done
  if [ "$code" -eq 0 ]; then result="pass"; else result="FAIL"; fi
  printf '  %-10s %-9s %9s\n' "total" "$result" "$(seconds $(( ($(now_us) - START) / 1000 )))"
  exit "$code"
}

step() {  # step NAME COMMAND...: run, time and record; on failure print the summary and exit
  local name=$1 t0 code
  shift
  echo
  echo "==> $name: $*"
  t0=$(now_us)
  "$@"
  code=$?
  names+=("$name")
  times+=("$(( ($(now_us) - t0) / 1000 ))")
  if [ "$code" -eq 0 ]; then
    results+=("pass")
  else
    results+=("FAIL ($code)")
    echo "==> $name failed (exit $code)"
    if [ "$name" = "e2e" ]; then
      echo "    traces and screenshots: test-results/; report: npx playwright show-report"
    fi
    summary "$code"
  fi
}

e2e() {
  # The build is fresh, so Playwright's web server only starts vite preview (E2E_NO_BUILD). A server
  # already on the port is reused only if it serves this very build: vite preview reads dist/ on every
  # request, and index.html names the hashed bundles. Anything else there would be tested by mistake.
  local url="http://localhost:${E2E_PORT:-4191}/"
  if curl -fsS --max-time 5 -o /dev/null "$url" 2>/dev/null; then
    if curl -fsS --max-time 5 "$url" | cmp -s - dist/index.html; then
      echo "$url already serves this build; reusing that server"
      E2E_NO_BUILD=1 E2E_REUSE_SERVER=1 npx --no-install playwright test
    else
      echo "$url is serving something other than this build; stop that server, or set E2E_PORT" >&2
      return 1
    fi
  else
    E2E_NO_BUILD=1 npx --no-install playwright test
  fi
}

echo "node $(node --version), npm $(npm --version), $("$PY" --version 2>&1)"
step typecheck npx --no-install tsc --noEmit -p tsconfig.json
step vitest npx --no-install vitest run
step pytest "$PY" -m pytest pipeline/tests -q
step build npm run build
step e2e e2e
summary 0
