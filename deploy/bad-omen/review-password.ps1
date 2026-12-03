# Google Play's reviewers sign in with REVIEW_PASSWORD (README, "Signing in"). Run this on your PC:
# it makes one in bad-omen's .env if there isn't one yet, and copies it to your clipboard without
# showing it, for Play Console's App content > Sign in details > Password. Run it again any time to
# copy the password again.
#
#   .\deploy\bad-omen\review-password.ps1
$ErrorActionPreference = "Stop"
$remote = @'
set -eu
cd ~/album-viewer
if ! grep -q '^REVIEW_PASSWORD=.' .env; then
  p=$(python3 -c 'import secrets; a="abcdefghjkmnpqrstuvwxyz23456789"; print("-".join("".join(secrets.choice(a) for _ in range(4)) for _ in range(4)))')
  sed -i '/^REVIEW_PASSWORD=/d' .env
  printf '\n# Google Play app review: the reviewers sign in with this (README, "Signing in")\nREVIEW_PASSWORD=%s\n' "$p" >> .env
  docker compose up -d >/dev/null 2>&1 || true
  echo "Made a review password on bad-omen." >&2
fi
grep '^REVIEW_PASSWORD=' .env | cut -d= -f2-
'@
# PowerShell ends what it pipes to ssh with a Windows line break; tr drops the \r bash would choke on.
$password = (($remote -replace "`r", "") | ssh bad-omen "tr -d '\r' | bash -s") | Select-Object -Last 1
if (-not $password -or $password.Length -lt 12) { throw "Couldn't read the review password from bad-omen" }
Set-Clipboard -Value $password.Trim()
"The review password is on your clipboard. Paste it into the Password box in Play Console."
