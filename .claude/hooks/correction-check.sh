#!/usr/bin/env bash
# UserPromptSubmit hook. When the user's message looks like a correction of the
# agent, add a one-line reminder to the context: after the fix, offer a
# check that stops the mistake next time (CLEAR ADR 0003).
#
# The hook only decides WHEN to ask. The agent decides whether the message is a
# correction and which fix fits. A false match costs one ignored line.
#
# Test: .claude/hooks/correction-check.test.sh. Source: clear-home scripts/correction-check.sh (ADR 0003 there).
set -euo pipefail

prompt=$(python3 -I -c 'import json,sys
try:
    print(json.load(sys.stdin).get("prompt", ""))
except Exception:
    pass' 2>/dev/null || true)

[ -z "$prompt" ] && exit 0

# Correction phrases. Keep them specific: words like "no" or "don't" alone
# match too many ordinary requests.
pattern="(^|[^a-z])(no,|nope|that's wrong|that is wrong|that's not (right|how|what)|this is wrong|wrong (file|place|repo|branch|way)|i told you|i said|i asked (you )?(to|for|not)|as i said|again\?|stop (doing|using|adding)|don't (do|use|add|ever|keep)|do not (do|use|add)|never (do|use|add)|you (forgot|missed|didn't|did not|keep|always|shouldn't|should not)|why did you|instead of|not what i (asked|meant|wanted)|undo (that|this)|revert (that|this))"

if printf '%s' "$prompt" | tr '[:upper:]' '[:lower:]' | grep -Eq "$pattern"; then
  cat <<'EOF'
{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"Correction check: this message may correct you. If it does, fix the problem first. Then, if the same mistake can happen again, offer in one line the strongest fix that stops it next time, in this order (CLEAR ADR 0003): 1) a better API or boundary, 2) a lint rule, type, import ban or CI step (freeze old cases with a ratchet; the error message says how to fix the root cause), 3) a test, 4) a hook in .claude/settings.json, 5) prose in AGENTS.md or a skill, only if judgment is needed. Check first for an existing check that should have caught it. Build it only after a yes. The full steps are the capture-correction skill in clear-home. If the message is not a correction, ignore this note."}}
EOF
fi
exit 0
