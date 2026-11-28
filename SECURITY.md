# Security notes

RegFlag changes who sees which feature in production, so it is built to limit what a mistake or an attacker can do.

## What it can change

Only two things, both in Flagsmith: **create** or **restore** a segment override on an existing flag. It never deletes flags, never edits a flag's default, and never touches more than five flags in one plan.

## Threats and what limits them

| Threat | What limits it | What is left |
| --- | --- | --- |
| A malicious rule in an issue tries to steer the AI (prompt injection) | The rule is marked as untrusted data in the prompt. The checker only accepts existing flags, known trait names, listed operators and the override action. The change is rehearsed on test users and a human approves it. | A convincing but wrong plan can still be approved by a careless reviewer. Read the evidence pack. |
| A stranger starts a run | The workflow starts only when the `regulation` label is added. Only people with triage or write access can add labels. | Anyone with that access can start a plan (not apply it). |
| Shell injection from issue text | The issue text is read from the event JSON file and never placed inside a `run:` command. The plan id is checked to be 16 hex characters. Other inputs go through environment variables. | None known. |
| Key leaks | Keys live only in GitHub secrets and local environment variables. Error messages redact them. Evidence packs and audit entries contain no keys. `.env` is git-ignored. | A person who can edit workflows on a branch with secret access could exfiltrate secrets. Use branch protection and keep secrets on the `production` environment. |
| The plan changes between planning and applying | The plan has a fingerprint. Apply refuses a changed plan, a wrong approval, or a plan whose Production state changed after planning. | Artifacts are kept for 7 days. |
| Applying a change that does not work | After applying, RegFlag re-checks the test users in Production and rolls back on any mismatch. | Flagsmith Edge can take a few seconds to update, so RegFlag waits and retries. |
| The requester approves their own change | Not prevented by default. | Turn on "Prevent self-review" for the `production` environment. |

## Good practice

- Create a dedicated Organisation API key for RegFlag and delete it when the project ends. It has wide access.
- Do not put confidential details in issues on a public repo. The rule text is copied into the audit entry.
- Keep the repo's default branch protected, and let a second person approve `production` deployments.
- RegFlag is not legal advice. A human decides.

## Reporting a problem

Open an issue without secrets or exploit details, or contact the maintainers privately through GitHub.
