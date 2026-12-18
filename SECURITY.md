# Security policy

## Reporting a vulnerability

Report vulnerabilities privately through GitHub: open the repository's **Security** tab and select **Report a vulnerability**. Don't open a public issue, pull request, or discussion for a suspected vulnerability.

Include the affected version (`noemata --version`), your platform, the project configuration involved (with credentials removed), and the steps to reproduce the issue.

We acknowledge reports and coordinate a fix and disclosure date with you through the private advisory.

## Supported versions

The two latest minor releases of `noemata` receive security fixes as patch releases. Older minor releases and `noemata@canary` builds don't receive fixes; upgrade to a supported release.

## Scope

In scope:

- The `noemata` CLI and the server it starts.
- The web UI.
- The integrations, frame packs, and skills shipped in this repository.

Out of scope:

- Vulnerabilities in ClickHouse or the OpenTelemetry collector. Report those to the upstream projects. Issues in how Noemata downloads, configures, or exposes them are in scope.
- Findings that require an attacker who already controls the machine or the user account that runs Noemata.
