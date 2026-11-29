# Demo video script (2 to 3 minutes)

One story: a rule arrives, RegFlag proves the fix, a human approves, the app changes, and it can be undone.

## Before recording

- Production is clean (no RegFlag overrides). If an earlier test left a change applied, run the **RegFlag undo** workflow first and approve it. Then run `npm run regflag -- doctor` and check the flags are on.
- Demo app running (`npm run demo` finds the Production client key from your `.env`), open on the **Minor in X** persona.
- A fresh issue ready from the **New rule** template. Hide `.env` and never show a key.
- Your teammate is signed in as the reviewer.
- Record on Saturday, not in the last hour before the deadline.

## Scenes

| Time | Show | Say |
| --- | --- | --- |
| 0:00 to 0:15 | A rule on screen: "No personalised ads for under-18s in country X." | "A new rule arrives. Today an engineer hunts through flags and code by hand, with no proof and no record." |
| 0:15 to 0:35 | Demo app: click through the three personas. The minor in X sees ads. | "This app's features are switched by Flagsmith flags. Right now everyone sees ads." |
| 0:35 to 1:00 | Open the issue, add the `regulation` label, switch to the Actions run. | "RegFlag runs in GitHub. It reads our flags and code, and an AI proposes a plan. Plain code checks the plan." |
| 1:00 to 1:30 | The evidence pack comment: audience, the one flag changed, flags left alone, the proof table. | "It tried the change in Development on test users. Only the minor in X changes. Everyone else is untouched." |
| 1:30 to 2:00 | Reviewer approves the `production` deployment. The apply job runs and comments. | "Nothing reaches Production until a required reviewer approves. Then RegFlag applies it and re-checks the users." |
| 2:00 to 2:20 | Reload the demo app: ads are gone for the minor in X only. | "Only the minor in X lost ads. Adult in X and minor in Y are unchanged." |
| 2:20 to 2:40 | Run the undo workflow. Reload the demo app. Run `git pull` and `npm run regflag -- audit` to show the audit entry. | "One click undoes it, and the audit entry records the rule, the approver and the time." |
| 2:40 to 3:00 | The Flagsmith dashboard: the segment and the override, then back to the repo. | "Without Flagsmith there are no flags, segments or overrides to change. The AI only proposes; a human approves." |

## Notes

- Say once that the rule is made up and this is not legal advice.
- Mention the optional MCP wrapper only if it exists by then.
- Keep the first 15 seconds on the problem. If a step is slow, cut to the result.
