# Setup guide

About 30 minutes. Do the parts in order: the local check in part 2 catches most problems before GitHub is involved.

## 1. Flagsmith

1. Sign up at [app.flagsmith.com](https://app.flagsmith.com) (free plan) and create an organisation.
2. Create a project named **RegFlag Demo** (or set `REGFLAG_PROJECT`). It comes with **Development** and **Production** environments.
3. Create three features (Features, then Create Feature). Use these exact values:

   | Name | Description |
   | --- | --- |
   | `personalised_ads` | Shows ads tailored to the user's activity |
   | `face_filter` | Camera filter that uses face detection |
   | `ai_chat` | Chatbot that talks to users |

   For each: **Enabled by default** on, **Value** empty, **Tags** none, **Server-side only** off. The note on the form says the feature is created for all environments.
4. Create an **Organisation API key**: Organisation settings, then API Access, then Create API Key. Copy it once.
5. Optional: the client-side key of the **Production** environment is under **SDK Keys**. `npm run demo` can also find it for you.

## 2. Check it locally

Store the key without typing it anywhere visible. With the key on your clipboard, in PowerShell:

```powershell
"FLAGSMITH_API_KEY=$((Get-Clipboard).Trim())" | Set-Content -Encoding ascii .env
```

Then:

```powershell
npm run regflag -- doctor
```

Every line should say `OK`. Then try a rehearsal, which only touches Development and puts it back:

```powershell
npm run regflag -- propose --rule-file examples/rule.txt
```

## 3. GitHub repo

| Where | Name | Value |
| --- | --- | --- |
| Settings, Collaborators | your teammate | add them |
| Secrets (Actions) | `FLAGSMITH_API_KEY` | the Organisation API key |
| Secrets (Actions) | `REGFLAG_AI_API_KEY` | optional; skip to use the offline stand-in |
| Variables (Actions) | `REGFLAG_AI_PROVIDER` | optional: `anthropic`, `gemini` or `openai` |
| Variables (Actions) | `REGFLAG_AI_MODEL` | required for `gemini` and `openai` |
| Environments | `production` | tick **Required reviewers**, add your teammate (the repo must be **public** on a free plan, or the option does not appear); optionally tick **Prevent self-review** |
| Issues, Labels | `regulation` | create the label |

## 4. First run in GitHub

1. Issues, then New issue, then **New rule**. Paste the rule from `examples/rule.txt`.
2. Add the `regulation` label. The **RegFlag** workflow starts.
3. Read the evidence pack that RegFlag posts on the issue.
4. In the Actions run, the reviewer clicks **Review deployments**, ticks `production`, and approves.
5. RegFlag applies the change, verifies it, comments, and commits an entry to `audit/`.
6. Check the demo app with `npm run demo`. It finds the Production client key from your `.env`.

## 5. Undo

Actions, then **RegFlag undo**, then Run workflow, with the plan id from the issue comment. Or locally: `npm run regflag -- undo --id <plan id>`.

## Troubleshooting

| Message | Cause and fix |
| --- | --- |
| `FLAGSMITH_API_KEY is not set` | Create `.env` (part 2) or add the secret (part 3). |
| `project "..." was not found` | The project name differs from `regflag.config.json`. Rename one or set `REGFLAG_PROJECT`. |
| `Every flag has a description` fails in `doctor` | Add descriptions. The AI uses them to choose flags. |
| `requires change requests` | The environment needs change requests, which RegFlag does not support. Turn them off for the demo environment. |
| `Production changed since this plan was made` | Someone changed the same flags after planning. Plan again. |
| `no passing rehearsal` | The rehearsal failed. Read the evidence pack's MISMATCH rows. |
| Rehearsal fails but the plan looks right | Another segment override may win for the same user. Check the flag's segment overrides in Flagsmith. |
| Plan rejected by the checker | Read the listed reasons. Usually a rule that names no audience or no matching flag. |

## What the first real run taught us

- **The repo must be public** for the `production` environment to offer **Required reviewers** on a free GitHub plan. A private repo shows no such option.
- **The `regulation` label must exist** before you can add it to an issue. Create it on the Labels page first.
- **Use a repository secret**, not an environment secret, for `FLAGSMITH_API_KEY`. Job 1 runs without the environment.
- **Testing alone?** Keep **Prevent self-review** off so you can approve your own run, and turn it on once your teammate is the reviewer.
- **Do not push while a run is waiting for review.** The apply job commits its audit entry to the same branch, and a push in between makes that commit fail (the apply itself still succeeds). Run `git pull` before your next push.
- **Run it again on the same issue** by removing and re-adding the `regulation` label. If the plan was already applied, run **RegFlag undo** first.
- **The issue form** is at `issues/new?template=new-rule.yml`. A blank issue with only the rule text also works.
