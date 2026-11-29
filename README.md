# RegFlag

**A GitHub agent that turns a new rule into safe, approved feature-flag changes.**

Built for the [Toggle Wars hackathon](https://www.wemakedevs.org/hackathons/flagsmith) (WeMakeDevs and Flagsmith), **Track 2: AI Agents and Feature Flags**.

## Demo video

[![RegFlag demo video: a new rule goes in, a safe and approved flag change comes out](https://img.youtube.com/vi/ySGPjH7KlCU/maxresdefault.jpg)](https://youtu.be/ySGPjH7KlCU)

**[Watch the 3½-minute demo on YouTube](https://youtu.be/ySGPjH7KlCU).** It follows one rule from a GitHub issue to the evidence pack, the required-reviewer approval, the verified change in Production, the audit entry and the undo. The footage comes from real runs on GitHub and Flagsmith. The AI step in the demo uses the offline stand-in brain (see [Honest limits](#honest-limits)).

## The problem

A new rule arrives, such as *"no personalised ads for under-18s in country X"*. Engineers must find the affected features, write targeting rules by hand, and hope nothing else breaks. There is no proof it works and no record of who approved it.

## What RegFlag does

1. Someone opens a **GitHub issue** with the rule, and a maintainer adds the `regulation` label.
2. A **GitHub Action** reads your Flagsmith flags (names and descriptions) and scans your code for where each flag is used.
3. An **AI brain** proposes a plan: which flags change, for which audience (a Flagsmith segment). Plain code **checks** the plan.
4. RegFlag **rehearses** the change in the Development environment and tests sample users (who should change, and who must not).
5. It posts an **evidence pack** in the issue: rule, flags, change, and before/after proof.
6. A **required reviewer** approves the `production` environment. Only then is the change applied to Production and verified.
7. An **audit entry** is saved, and one command undoes everything.

```mermaid
flowchart LR
  A[Issue with the rule<br/>maintainer adds label] --> B[Read flags + scan code]
  B --> C[AI proposes a plan]
  C --> D{Code checks the plan}
  D -- fails --> X[Stop: nothing changed]
  D -- ok --> E[Rehearse in Development<br/>on test users]
  E --> F[Evidence pack in the issue]
  F --> G{{Required reviewer approves}}
  G --> H[Apply to Production + verify]
  H --> I[Audit entry + undo]
```

## Try it in 30 seconds (no accounts, no keys)

Needs Node.js 20 or newer.

```
npm run offline-demo
```

This starts a mock Flagsmith and runs the real RegFlag engine: plan, rehearse, apply, undo. You see who loses ads (only the minor in X) and that everyone else is untouched. The brain here is an offline stand-in; use a real AI provider for real rules.

## Use it for real

A longer step-by-step version is in [docs/setup.md](docs/setup.md). Run `npm run regflag -- doctor` to check your setup.

### 1. Flagsmith

1. Create a free [Flagsmith Cloud](https://app.flagsmith.com) project (Development and Production come with it).
2. Create three flags with **clear descriptions** (the AI reads them): `personalised_ads`, `face_filter`, `ai_chat`.
3. Create an **Organisation API key** (Organisation settings, then API Access).
4. Put the project name in `regflag.config.json` (or set `REGFLAG_PROJECT`).

### 2. GitHub repo

| Where | Name | What |
| --- | --- | --- |
| Secret | `FLAGSMITH_API_KEY` | The Organisation API key |
| Secret | `REGFLAG_AI_API_KEY` | Key for your AI provider (skip to use the offline stand-in) |
| Variable | `REGFLAG_AI_PROVIDER` | `anthropic`, `gemini` or `openai` (default: `mock`) |
| Variable | `REGFLAG_AI_MODEL` | Model name (required for `gemini` and `openai`) |
| Variable | `REGFLAG_PROJECT` | Flagsmith project name (if not in the config file) |
| Environment | `production` | Add **required reviewers**. This is the approval gate. |
| Label | `regulation` | Adding it starts a run |

### 3. Run it

1. Open an issue from the **New rule** template and paste the rule.
2. A maintainer adds the `regulation` label. RegFlag comments with the evidence pack.
3. A reviewer opens the Actions run and approves the `production` environment.
4. RegFlag applies the change, verifies it, comments, and commits an entry to `audit/`.
5. To undo, run the **RegFlag undo** workflow with the plan id from the issue.

### The demo app

```
npm run demo
```

Open http://127.0.0.1:3000 and switch between the three personas (minor in X, adult in X, minor in Y) to watch the change land. With `FLAGSMITH_API_KEY` in `.env`, the app finds the Production client key by itself. You can also set `FLAGSMITH_ENV_KEY` yourself.

## Commands

```
npm run regflag -- doctor                         # check the setup before a real run
npm run regflag -- audit                          # list applied plans and who approved them
npm run regflag -- flags                          # list flags and where the code uses them
npm run regflag -- propose --rule-file examples/rule.txt   # plan + rehearse, writes the evidence pack
npm run regflag -- apply --id <plan id> --approve <plan id>
npm run regflag -- undo --id <plan id>
```

Also: `plan` and `rehearse` separately, `--rule "text"`, and `--issue-event <file>` (used by the workflow). Keys come from environment variables or a local `.env` (see `.env.example`).

## Safety design

- **The AI only proposes.** Plain code does every change.
- **The checker** rejects unknown flags, unknown trait names, deletions, too many flags, and plans without proof users inside and outside the audience.
- **Rehearse first.** Every plan is tried in Development, then Development is put back exactly as it was.
- **Approval is tied to the plan.** The plan has a fingerprint (hash). Apply refuses a changed plan, a wrong approval, or a stale plan (Production changed after planning).
- **Verified apply.** After applying, RegFlag re-checks the test users in Production and rolls back automatically if anything is off.
- **Undo is always possible.** The previous state is saved in the audit entry.
- **Only two kinds of action:** create or restore a segment override. RegFlag never deletes flags or edits their defaults.
- **Untrusted input.** The issue text is data. It is read from the event file (never pasted into a shell), and the prompt marks it as untrusted. Only users who can add labels can start a run.
- **Secrets** live in GitHub secrets or environment variables, and are redacted from error messages.

## How Flagsmith is used

- **Management API:** list projects, environments, features and segments; create a segment; read, create and delete segment overrides (the `/api/__future__/` routes, which the official Flagsmith CLI also uses and which support versioned environments).
- **SDK API:** evaluate test users with transient identities and traits (nothing is stored).
- **Flagsmith CLI** (v2, [`@flagsmith/cli`](https://www.npmjs.com/package/@flagsmith/cli)): a second opinion on every proof. After RegFlag's own check passes, it runs `flagsmith evaluate --identity ... --trait ...` for each test user in Development, and again in Production after an apply. If the CLI and RegFlag disagree, the rehearsal fails, or the apply is rolled back. The CLI only reads: RegFlag still makes every change through the Management API. `REGFLAG_CLI_CHECK` is `auto` (use it if installed, the default), `on` (require it, as the GitHub workflow does) or `off`.
- Without Flagsmith there are no flags, segments or overrides to change, so it is core to the project.

## AI brain

`REGFLAG_AI_PROVIDER` selects the brain: `anthropic`, `gemini`, `openai` (any OpenAI-compatible server via `REGFLAG_AI_BASE_URL`) or `mock`. It makes one call, returns JSON, and the checker validates it. The `mock` provider is a rule-based stand-in that only understands simple rules.

## Layout

```
regflag/src/      engine, Flagsmith client, brain, checker, scanner, evidence pack
regflag/bin/      the regflag command
demo-app/         SocialApp demo with a persona switcher
mock/             offline mock Flagsmith (tests and demos)
.github/          issue template and workflows (plan, apply with approval, undo)
test/             unit and end-to-end tests
docs/             setup guide, architecture and demo video script
SECURITY.md       threat model and good practice
CONTRIBUTING.md   how to work on the project
```

## Tests

```
npm test
```

50 tests cover the checker, scanner, AI adapters, Flagsmith client (headers, error redaction, request bodies), the CLI second opinion (agreeing, disagreeing and missing CLI), the setup check, the audit list, the demo key lookup, issue parsing, and the full plan, rehearse, apply and undo flow, including stale plans, tampered plans, wrong approvals, failed rehearsals, automatic rollback and re-applying an undone plan.

## Honest limits

- **Verified live on 2026-11-28** against a Flagsmith Cloud free-plan project: `doctor`, `flags`, `propose` (rehearsal in Development), and `apply` and `undo` in Production all worked, and each left Flagsmith exactly as it found it. Only the minor in X lost ads. That run used the offline stand-in brain.
- **Verified in GitHub Actions on 2026-11-29:** adding the `regulation` label to an issue started the workflow. Job 1 posted the evidence pack, Job 2 waited for a required reviewer, applied the change after approval, commented the result and committed an audit entry. Only the minor in X lost ads.
- **Flagsmith CLI second opinion verified live on 2026-11-29** from the command line against the same Flagsmith Cloud project, with `@flagsmith/cli` v2.0.0: rehearsal in Development, apply in Production (the CLI agreed with RegFlag for all three test users, and the audit entry records it), then undo. Production was left clean.
- **Not yet verified live:** a real AI provider, the undo *workflow* in GitHub (undo itself was verified from the command line), and a GitHub Actions run with the new CLI install step (the unit tests do pass on GitHub's Linux runners, and the CLI itself was verified from the command line).
- The automated tests and the offline demo run against a **mock** Flagsmith that mirrors the documented API.
- Flagsmith Edge can take a few seconds to reflect a change, so RegFlag polls for up to 45 seconds (`REGFLAG_POLL_TIMEOUT_MS`).
- Environments with **change requests** enabled are not supported (RegFlag stops with a clear message).
- One audience (segment) per plan. A rule with several audiences needs several issues.
- Segment overrides are added after existing ones (lowest precedence). If another override wins for the same user, the rehearsal fails instead of silently doing nothing.
- The stand-in brain is deliberately simple.
- Not legal advice. The demo rule is made up, and a human always decides.

## Built with

Written with the help of an AI coding assistant (Claude Code). The authors review and can explain every part.

## License

MIT
