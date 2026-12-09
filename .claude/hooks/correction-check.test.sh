#!/usr/bin/env bash
# Tests for .claude/hooks/correction-check.sh. Run: .claude/hooks/correction-check.test.sh
set -uo pipefail
cd "$(dirname "$0")"

fail=0
check() { # expect(match|none) prompt
  local expect=$1 prompt=$2 out
  out=$(python3 -I -c 'import json,sys; print(json.dumps({"prompt": sys.argv[1]}))' "$prompt" | ./correction-check.sh)
  if [ "$expect" = match ] && [[ "$out" != *additionalContext* ]]; then
    echo "FAIL (expected a match): $prompt"; fail=1
  elif [ "$expect" = none ] && [ -n "$out" ]; then
    echo "FAIL (expected no match): $prompt"; fail=1
  fi
}

check match "No, use bun run test, not bun test"
check match "I told you to prefix HOME= on every exponential call"
check match "Don't use useEffect for derived state"
check match "You forgot the Co-Authored-By trailer again"
check match "That's not how we label tickets"
check match "Why did you set the ticket to DONE?"
check match "Stop adding comments that explain the workaround"
check match "Use the CLI instead of the MCP tools"
check none  "Write the weekly reliability update"
check none  "What's the state of the geocoding pillar?"
check none  "Ok implement this"
check none  "Is there nothing left to do?"
check none  ""

# A long correction (pasted logs after it) must still match (pipefail + grep -q).
long=$(python3 -I -c 'print("No, use the other file.\n" + "log line\n" * 50000)')
check match "$long"

# Without python3 the hook matches the raw JSON instead of skipping.
nopy=$(mktemp -d); for b in bash cat grep; do ln -s "$(command -v $b)" "$nopy/$b"; done
out=$(printf '{"prompt":"No, use bun run test"}' | PATH="$nopy" ./correction-check.sh)
rm -rf "$nopy"
[[ "$out" == *additionalContext* ]] || { echo "FAIL: no match without python3"; fail=1; }

# Bad input must never fail the hook.
out=$(printf 'not json' | ./correction-check.sh); rc=$?
[ $rc -eq 0 ] && [ -z "$out" ] || { echo "FAIL: bad input"; fail=1; }

# The output must be valid JSON.
python3 -I -c 'import json,sys; print(json.dumps({"prompt": "no, wrong file"}))' \
  | ./correction-check.sh | python3 -I -c 'import json,sys; json.load(sys.stdin)' \
  || { echo "FAIL: output is not JSON"; fail=1; }

[ $fail -eq 0 ] && echo "PASS: correction-check" || exit 1
