# Architecture

RegFlag is a small command-line program. The same code runs on your laptop and inside GitHub Actions. The AI only proposes; plain code checks, rehearses, applies and undoes.

## The pieces

```mermaid
flowchart LR
  subgraph GitHub
    I[Issue + regulation label] --> J1[Job 1: plan and rehearse]
    J1 --> G{{production approval}}
    G --> J2[Job 2: apply]
  end
  J1 --> CLI[RegFlag CLI]
  J2 --> CLI
  CLI --> AI[AI model API]
  CLI --> FS[Flagsmith: Management API and SDK API]
  CLI -.second opinion.-> FC[Flagsmith CLI: flagsmith evaluate]
  CLI --> A[(audit/ in the repo)]
```

| File | What it does |
| --- | --- |
| `regflag/bin/regflag.js` | The command. Reads arguments, calls the engine, writes the report and the GitHub step outputs. |
| `regflag/src/engine.js` | Plan, rehearse, apply and undo. The plan fingerprint, the stale-state check and the automatic rollback live here. |
| `regflag/src/brain.js` | The one AI call (Anthropic, Gemini or an OpenAI-compatible server) and the offline stand-in. |
| `regflag/src/checker.js` | Normalises the AI's JSON and decides if it is acceptable. |
| `regflag/src/scanner.js` | Finds where each flag is used in the code. |
| `regflag/src/segments.js` | Evaluates segment conditions locally, to pick test users and work out expectations. |
| `regflag/src/flagsmith.js` | The Flagsmith API client. |
| `regflag/src/evidence.js` | Renders the evidence pack and the rejection report as Markdown. |
| `regflag/src/issue.js` | Reads the rule from a GitHub issue form. |
| `regflag/src/doctor.js` | The setup check. |
| `regflag/src/audit.js` | Lists the audit entries. |
| `regflag/src/config.js`, `util.js` | Settings, `.env` loading, hashing and secret redaction. |
| `mock/server.js` | A fake Flagsmith with the same endpoints, for tests and offline demos. |
| `demo-app/` | The SocialApp demo with a persona switcher. |
| `.github/workflows/` | `regflag.yml` (plan, approval, apply), `regflag-undo.yml`, `test.yml`. |

## Life of a plan

```
rule --> planned --> rehearsed --> applied --> undone
                                      ^           |
                                      +-----------+  (an undone plan can be applied again)
```

1. **Plan.** The rule is read, the code is scanned, the AI proposes JSON, and the checker validates it. The plan gets a fingerprint (a 16-character hash). `regflag-out/<id>/bundle.json` stores the rule, the plan and a snapshot of the current overrides.
2. **Rehearse.** A segment is created or reused, the override is set in Development, the test users are evaluated, and Development is put back exactly as it was. The result is stored in the bundle and rendered as `evidence.md`.
3. **Apply.** Needs `--approve <id>` equal to the plan id, an unchanged fingerprint, a passing rehearsal, and Production overrides that still match the snapshot. After applying, the test users are checked again. Any mismatch rolls the change back. On success `audit/<id>.json` and `.md` are written.
4. **Undo.** Reads the audit entry, deletes the overrides RegFlag created (or restores what was there before), and marks the entry as undone.

## The plan (what the AI returns)

```json
{
  "rule_summary": "one sentence",
  "segment": { "name": "...", "description": "...", "conditions": [{ "property": "country", "operator": "EQUAL", "value": "X" }] },
  "affected_flags": [{ "flag": "personalised_ads", "action": "override_segment", "override": { "enabled": false }, "reason": "..." }],
  "unchanged_flags": [{ "flag": "face_filter", "reason": "..." }],
  "test_users": [{ "id": "minor-in-x", "label": "Minor in X", "traits": { "country": "X", "age_group": "minor" } }]
}
```

Expectations are computed, not trusted: a test user inside the segment must see the new value for the affected flags, and every other combination must be unchanged from before.

## Flagsmith calls

Management calls send `Authorization: Api-Key <organisation key>`. Evaluation sends `X-Environment-Key`.

| Purpose | Call |
| --- | --- |
| Find the project | `GET /api/v1/projects/` |
| Find the environments | `GET /api/v1/environments/?project=ID` |
| List flags | `GET /api/v1/projects/ID/features/?page_size=999` |
| List and create segments | `GET` and `POST /api/v1/projects/ID/segments/` |
| Read overrides | `GET /api/__future__/environments/KEY/features/FID/` |
| Create or update an override | `PATCH` the same path with `segment_overrides` |
| Remove an override | `DELETE /api/__future__/environments/KEY/features/FID/segment-overrides/SID/` |
| What would a user see? | `POST /api/v1/identities/` on the Edge API, with `transient: true` |

## Design decisions

- **The AI never touches Flagsmith.** Its output is data. The checker and the engine are the only code that acts.
- **Overrides only.** Creating or restoring a segment override is easy to reverse. Deleting flags or editing defaults is not, so it is not allowed.
- **The `__future__` routes.** The official Flagsmith CLI uses them, and the older create route refuses environments with v2 feature versioning.
- **Transient identities.** Evaluation never stores test users in Flagsmith.
- **A second opinion from the official CLI.** RegFlag's own client proves each change. The Flagsmith CLI (`flagsmith evaluate`, read-only) then resolves the same test users independently. If the two disagree, the rehearsal fails or the apply rolls back. The CLI never makes changes. The code is in `regflag/src/cli-check.js`, and the CLI is started without a shell so nothing in a flag or trait name can run as a command.
- **Development is restored after every rehearsal.** A rehearsal leaves no trace except the shared segment.
- **The fingerprint and the snapshot.** The fingerprint ties approval to the exact plan. The snapshot catches Production changing between planning and applying.
- **The artifact between jobs.** Job 2 receives Job 1's plan as an artifact, so what was rehearsed is what is applied.
