# Security policy

## Reporting

Found a bug in the bridge, the tools or the web app that has security impact? Please open a GitHub issue
**without** exploit details and ask for a private contact, or use GitHub's *Report a vulnerability* button
if it is enabled for this repository.

## Keeping your data out of git

Captures, configuration backups and logs of a GGS controller contain personal data: the controller's Wi-Fi MAC
(`pid`), the vendor account id (`uid`), the BLE address, IP addresses, network names and timestamps.

- Never commit `secrets.h`, captures (`*.pcap*`, `btsnoop_hci.log`), backups or `*.jsonl` logs – they are git-ignored.
- Install the hook once: `cp scripts/pre-commit .git/hooks/pre-commit`
- Check before pushing: `python scripts/leak_scan.py --history`
- CI (leak scan, tests, firmware build): copy `scripts/github-ci.yml` to `.github/workflows/ci.yml`
- Add your own identifiers to a file **outside** the repository and point `GGS_LEAK_DENYLIST` to it for an
  exact-match check.

When sharing logs in issues, replace identifiers with placeholders such as `AA:BB:CC:DD:EE:FF`, `<pid>`, `<uid>`.

## Controller security

The GGS controller accepts unauthenticated BLE connections. See
[docs/SECURITY_FINDINGS.md](docs/SECURITY_FINDINGS.md) for observations and owner recommendations.
