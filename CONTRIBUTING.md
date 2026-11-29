# Contributing

## Run it

```
npm test                  # all tests, no accounts needed
npm run offline-demo      # the whole flow against a mock Flagsmith
npm run regflag -- doctor # check your setup against real Flagsmith
```

Needs Node.js 20 or newer. There are no packages to install.

## Where things live

Start with [docs/architecture.md](docs/architecture.md). In short: `regflag/src/engine.js` is the heart, `checker.js` is the safety net, and `mock/server.js` is a fake Flagsmith that the tests use.

## Rules of the road

- **Keep it dependency-free.** CommonJS, Node built-ins only.
- **Add a test with every change.** A new test file must also be added to the `test` script in `package.json`, which lists files explicitly so it works on every Node version.
- **Never commit secrets.** `.env` is git-ignored. Keys go in GitHub secrets or environment variables. Run `npm test` before you push.
- **Keep the safety rules.** The AI only proposes, only overrides are created or restored, and Production needs approval. Do not loosen the checker without a test that shows why.
- **Be careful with the workflows.** `regflag.yml` ran for real, so change it only if you can test it. Never put issue text inside a `run:` command.

## Commits and pull requests

- One logical change per commit, with a short message in the style `feat(area): what changed`, `fix(...)`, `test(...)` or `docs(...)`.
- Work on a branch and open a pull request. The other team member reviews it before it is merged.
- Each person commits their own work under their own GitHub account, and should be able to explain every line they submit.
- The apply job commits to `audit/` on the default branch, so run `git pull` before you push.

## Ideas that fit

- A second example rule, with a test.
- Screenshots in the README.
- Support for more than one audience in a plan.
- An MCP wrapper over the same engine.
