# cloc-fusion

**Size every repository you own for Checkmarx One Fusion in minutes.**

cloc-fusion connects to GitHub, GitLab, Azure DevOps and Bitbucket, across as many organizations as you have. For every repository it counts lines of code and recent commits. From the commit rate it suggests how often the repository needs a Fusion scan, then works out the credits your whole estate needs. The answer is an HTML, CSV, JSON and Markdown report.

- **Or just one HTML file.** Open `cloc-fusion.html` in your browser: no install, no hosting, no server. It signs in, scans and prices right in the page.
- **A web app, not a command line.** Run it and your browser opens: sign in through the browser, check the pricing, press *Calculate Fusion credits*, and watch the credits add up.
- **No Git? Folders and zip files too.** Code kept outside Git, or exported from SVN, TFVC, Perforce or a file share, is measured from folders and `.zip`/`.tar.gz` files: in the HTML page or with `cloc-fusion folder` ([how](#code-that-is-not-in-git)).
- **On-premises.** It runs on your machine, next to your own GitHub Enterprise Server, GitLab, Azure DevOps Server or Bitbucket Data Center as well as the cloud platforms. Code, figures and tokens stay with you; there is no cloud service in between.
- **You choose the models.** Pick which Fusion model each repository gets by change frequency or one by one, in the app or right in the HTML report, and every total follows.
- **Nothing to install.** One file for Windows, macOS or Linux, with no runtime, git or packages needed.
- **Every platform, every organization**, picked in a guided setup that also handles SSO sign-in.
- **Built for scale:** benchmarked at 10,000 repositories, with 47,000+ API calls and injected failures, and 0 lost ([benchmarks](docs/BENCHMARKS.md)).
- **Secure by design:** tokens are never stored by default, never leave their host, and never appear in reports ([security](SECURITY.md)).
- **A report you'll want to show:** the Checkmarx look, light and dark, with one-click CSV download of the plan.
- **Always current:** `cloc-fusion version` tells you what you have, and `cloc-fusion update` installs the latest release after checking its checksum.

## Quick start

**The quickest way: one HTML file.** Download [`cloc-fusion.html`](cloc-fusion.html) (also attached to every release) and double-click it. Add your connections, paste a token for each (*Create a token* opens the right page with the right permissions ticked), and press *Calculate Fusion credits*. See [the standalone page](#the-standalone-page-one-html-file) for what it can and can't do compared with the app.

**The full app:**

1. **Download** the file for your system from [Releases](../../releases), or from the *Standalone executables* workflow run's artifacts:
   `cloc-fusion-windows-x64.exe` · `cloc-fusion-macos-arm64` · `cloc-fusion-macos-x64` · `cloc-fusion-linux-x64` · `cloc-fusion-linux-arm64`
2. **Run it.** Double-click the file, or run `cloc-fusion` with no arguments. The web app opens in your browser at `http://127.0.0.1:4747`, already set up with sensible defaults (Fusion models Opus 5.5 at 2 credits per 10K LOC, the default, Haiku 5.5 at 1.5, Mythos at 10 and GPT-6 Astra at 18, 20% headroom, bundles of 10,000 credits, the last 365 days of commits).
3. **Sign in** to each connection with the *Sign in* button: GitHub through your browser, Microsoft Entra ID for Azure DevOps, or a token page opened with the right permissions ticked.
4. **Calculate Fusion credits.** Progress and the credit estimate update live; open the full report when it is done.

On macOS or Linux, run `chmod +x` on the file first. If you have Node.js 18+, you can also run it from source with `node bin/cloc-fusion.js`. Prefer the terminal? `cloc-fusion init` and `cloc-fusion scan` do the same without a browser.

## What you get

This example is priced at 2 credits per 10K LOC; you set your own rate.

| Repository | LOC | Commits / week | Change frequency | Fusion scans / yr | Credits |
|---|--:|--:|---|--:|--:|
| payments-api | 182,400 | 9.4 | More than 5 a week | 52 | 1,976 |
| web-portal | 61,200 | 2.1 | 1 to 5 a week | 26 | 364 |
| legacy-batch | 23,900 | 0 | Not in the window | 1 | 6 |

The report also shows totals, the number of credit bundles you need, and the **contributing developers in the last 90 days**: per repository, per organization and unique across the estate, with the full list of people and bots and the repositories each contributed to. It breaks the estate down by change frequency, organization, Fusion model and language, and includes a 52-week activity sparkline per repository.

## Verified: security and performance

| | Status |
|---|---|
| **Checkmarx One** (SAST, SCA, IaC, secrets, API security, containers, AI supply chain) | ✅ No open exploitable finding: each one fixed, or by design with the reason given |
| **Open-source components** | ✅ 0 known vulnerabilities (Checkmarx SCA and `npm audit`, every version) · no runtime dependencies · [SBOM](docs/sbom.cdx.json) |
| **Scale** | ✅ 10,000 repositories, 0 failures, on both engines; the API engine through 681 injected errors |
| **Speed** (1.3.0, 4 CPUs) | 10,000 repos in 44.5 s (API engine) or 5.2 min (git engine) · line counting 132 MB/s per core · 10,000-repo report in 1.8 s |
| **Tests** | ✅ 66 tests on Node 18 and 22, Windows, macOS and Linux |

The full scan history, every finding and what was done about it, the bill of materials and the benchmark by version are in the [security and performance report](docs/SECURITY-REPORT.md). Each version's status is also in the [CHANGELOG](CHANGELOG.md).

---

## Details

- [The standalone page (one HTML file)](#the-standalone-page-one-html-file)
- [How the calculation works](#how-the-calculation-works)
- [Connecting and signing in](#connecting-and-signing-in)
- [Commands](#commands)
- [How repositories are measured](#how-repositories-are-measured)
- [Reports](#reports)
- [Configuration](#configuration)
- [Scale and performance](#scale-and-performance)
- [Security](#security)
- [AI onboarding plan](#ai-onboarding-plan)
- [Building from source](#building-from-source)
- [Versions and updates](#versions-and-updates)

### The standalone page (one HTML file)

`cloc-fusion.html` is the whole tool in one file that opens straight from disk: no Node.js, no executable, no server. It uses the same engine as the app (same discovery, line counting, commit rules, Fusion pricing and report), compiled for the browser.

| | Standalone page | App (`cloc-fusion` / executable) |
|---|---|---|
| Install | None: open the file | None (single executable) or Node.js 18+ |
| Sign-in | A token per connection, kept in the page's memory only | Browser sign-in (GitHub CLI, Microsoft Entra ID, device flow) or a token |
| GitHub | **Exact**: the page lists the files in one request and reads 100 files per GraphQL request (one point of GitHub's 5,000 an hour), or one REST request per file for small repositories when GraphQL is not available. Estimated from GitHub's language statistics, and marked ≈, only when the hourly limit would run out or a repository has over 100,000 files | Always exact (git clones or archives) |
| GitLab, Azure DevOps, Bitbucket Cloud | Exact (archives) | Exact |
| Bitbucket Data Center, self-hosted servers | Works when the server allows cross-origin requests (CORS) | Always |
| Generic Git servers | Not available (needs git) | Yes |
| Scale | Hundreds to a few thousand repositories per run (browser memory) | 10,000+ |
| Saved | Settings in this browser (never tokens); export/import as `cloc-fusion.config.json` | Settings file, tokens in your keychain/env |

Results are the full report: open it from the page, or download it as HTML, CSV or JSON. Settings files move freely between the page, the app and the CLI.

**Branding:** the page and the HTML report carry the Checkmarx logo and use the operating system's own typeface (San Francisco on macOS, Segoe UI on Windows), so nothing is embedded and the files stay small.

Rebuild it after changing the code with `node scripts/build-standalone.mjs` (esbuild at build time only; the page itself has no dependencies). Releases rebuild and attach it with its SHA-256.

### How the calculation works

Every commit to the default branch runs a pipeline, so commit frequency stands in for scan frequency. The rules are the same as the Cx Credits Calculator's Fusion page:

| Commits on the default branch | Fusion scans in 12 months |
|---|--:|
| More than 5 a week | 52 (weekly) |
| 1 to 5 a week | 26 |
| About once in 2 weeks | 12 |
| About once a month | 6 |
| About once in 2 months | 4 |
| About once in 3 months | 4 |
| About once in 6 months | 2 |
| About once a year, or none in the window | 1 |

**Credits = 10K units × Fusion scans × credits per 10K LOC.** A repository's 10K units are its lines of code ÷ 10,000, rounded up per repository (12,000 lines count as 2). The total can add an extra % for headroom and is rounded up to whole bundles.

You can change any of this:
- the projection period (`--period-months`);
- the scans for each bucket (`fusion.byFrequency`);
- several Fusion models, each with its own rate;
- in the configuration file only, a criticality from 1 to 5 per repository (`overrides`), which raises its scans through `fusion.byCriticality` (by default the higher of frequency and criticality wins). The app, the page and the report don't show it;
- per-repository overrides that pin `scans`, a `model` or `loc`, or `exclude` the repository.

**Which model a repository gets**, as in the Cx Credits Calculator: the model picked for that repository, else the model of its change frequency, else the default model. So you can put the busiest repositories on one model, a few chosen ones on another, and everything else on the default.

**Tune the plan in the report.** The HTML report has the same controls in its *Choose your Fusion models* section: models and their credits, scans and model per change frequency, the projection period, the extra % and the bundle size, plus a scans and model picker on every row of the repository table. Every figure on the page follows instantly, even with 10,000 repositories. Choices are remembered in that browser; *Download settings* saves them as `cloc-fusion-settings.json`, which the web app imports (*Import settings*) and `cloc-fusion price --config cloc-fusion-settings.json` reads.

### Connecting and signing in

**In the web app**, each connection has a *Sign in* button. A connection must be signed in before a scan can start, and the app checks every sign-in when it opens. The methods it offers depend on the platform and on what is installed:

| Method | How it works |
|---|---|
| Sign in with GitHub | Runs `gh auth login --web`: the page shows a one-time code and opens GitHub, where you approve it (SAML SSO / Okta included). |
| Sign in with Microsoft | Runs `az login`: the Microsoft sign-in opens in your browser (Entra ID, including Okta federation). |
| Sign in in the browser | OAuth device flow on GitHub or GitLab, when an OAuth app id is set (`oauth.clientId`, or `CLOC_FUSION_GITHUB_CLIENT_ID` / `CLOC_FUSION_GITLAB_CLIENT_ID`). |
| Create a token in the browser | Opens the platform's token page with the right scopes ticked where the platform allows it. Paste the token once: it is kept in `~/.cloc-fusion/credentials.json` (owner-only), never in the settings file. |

**In the terminal**, `cloc-fusion init` asks for the platform and sign-in method, explains where to create the token and which scopes it needs, tests it, and lists your organizations to choose from. You can pick several or `all`. Add as many connections as you need, for example github.com plus Enterprise Server plus Azure DevOps.

Every connection shows the access its token needs, and what each permission is for, as soon as its platform is picked in the app or the page. All of it is read-only: cloc-fusion never writes, comments or changes anything.

| Platform | Sign-in | Scopes |
|---|---|---|
| GitHub (.com, Enterprise Server) | Personal access token, or reuse `gh auth login` | `repo`, `read:org` (fine-grained: Metadata + Contents read) |
| GitLab (.com, self-managed) | Personal, group or project access token | `read_api`, `read_repository` |
| Azure DevOps (Services, Server) | Personal access token, or Microsoft Entra ID via `az login` | Code (Read); User Profile (Read) to find your organizations (optional: a token for one organization works when the organization is named) |
| Bitbucket Cloud | Atlassian API token with scopes (email optional), or a workspace/project access token | `read:repository`, `read:user`; `read:workspace` to list all your workspaces (optional: without it, your own workspace, others by name) |
| Bitbucket Data Center | HTTP access token | Project read, Repository read ([how to test it](docs/TESTING-BITBUCKET-DATA-CENTER.md), with or without a server) |
| Any other Git | None, username + token, or bearer token | Read access to the clone URLs |

**`all` means every repository.** With `"orgs": "all"` (*Everything this token can see* in the app and the page) a scan covers every organization the sign-in lists and, on GitHub and GitLab, every other repository it can reach: your own, those shared with you as a collaborator, and those of organizations that don't appear in the list. Each repository is counted once and grouped under its real owner. Set `"includePersonal": false` to scan the organizations only. Picking organizations one by one scans just those (*My own repositories* adds the ones you own).

**Okta and other SSO.** No platform accepts an Okta token on its API directly: Okta signs you in to the platform, and the platform issues the credential the tool uses.
- **GitHub with SAML SSO:** authorize the token for each organization (*Configure SSO → Authorize*), or use `gh auth login`.
- **Azure DevOps with Entra ID federated to Okta:** choose `az login`. It opens your Okta sign-in, and the tool fetches a fresh token on every run.

**Where tokens come from:** an environment variable (recommended), a command such as `op read …` or `vault kv get …`, or the config file itself (written owner-only).

### Commands

| Command | What it does |
|---|---|
| `ui` | The web app (the default when no command is given). `--port <n>`, `--no-open` |
| `init` | Setup wizard: connections, organizations, Fusion pricing |
| `scan` | Discover, measure, price and write the reports |
| `list` | Show what a scan would cover, without measuring |
| `folder <path>...` | No Git: measure folders and `.zip`/`.tar.gz` files as projects. `--each`, `--frequency` ([details](#code-that-is-not-in-git)) |
| `price` | Re-price an existing report (new rate, period, extra %, models or repository rules) without rescanning; `--config` also takes settings downloaded from a report |
| `doctor` | Check the engine and every connection's sign-in |
| `ai-plan` | Ask Claude for a phased onboarding plan (optional) |
| `version` | This copy's version and build, and whether a newer release is out |
| `changelog` | What changed (`--all`, or `--since <version>`) |
| `update` | Install the latest release, checksum-verified (`--check` only checks) |

Common options:
- `--credits-per-10k <n>`, `--period-months <n>`, `--extra-percent <n>`
- `--only <connection[/org]>`, `--limit <n>`
- `--engine auto|git|api`, `--concurrency <n>`, `--window-days <n>`
- `--resume <report.json>`, `--format html,csv,json,md`, `--out <dir>`

`cloc-fusion --help` lists them all.

### How repositories are measured

There are two engines, and both produce the same numbers. `--engine auto`, the default, picks git when it is installed.

| | Git engine | API engine |
|---|---|---|
| Needs | git 2.31+ | nothing |
| Lines of code | Bare, blob-less, shallow clone of the default branch. Only the files that count are fetched, in one batch. | The default branch's archive (.tar.gz, or .zip for Azure), streamed and counted in memory |
| Commits | `git log` over the window | The platform's commit API |
| Best for | Large estates: clones don't use API rate limits | Quick runs on machines without git |

Neither engine writes a working tree, and clones are deleted as soon as a repository is measured.

**Lines of code** means code lines only, with no blanks or comments, counted the way cloc counts them. About 75 languages are recognised, in 5 categories: code, markup, iac, data and docs. By default code, markup and IaC count. Dependencies (`node_modules`, `vendor`…), build output, minified and generated files, and lock files are excluded. Change this with `locBasis`, `countCategories` and `exclude`/`include` path globs. On Express, the counts come within 0.4% of cloc.

**Dense files** (minified or generated code that puts a whole program on a few very long lines) are counted by size, the way Checkmarx sizes them:

| Rule | Value |
|---|---|
| The file is at least | 64 KB (65,536 bytes) |
| and has more than | 512 bytes per line of code |
| then it counts as | `ceil(file size in bytes / 40)` lines |

So a 300 KB one-line bundle counts as 7,680 lines, not 1. A file too big to read (over `maxFileBytes`, 2 MB by default) is counted from its size the same way rather than dropped. Files named as minified (`*.min.js`, `*.min.css`, `*-bundle.js`) are excluded by default. Tick *Count minified files* in the app or the page (`"countMinified": true` in the configuration) to count them, sized by this rule. Either way, minified code under any other name is caught by the rule, and source maps, lock files, dependencies and build folders stay excluded. The report says how many files were counted by size, and the CSV has a *Dense files* column per repository.

**Commits** means non-merge commits on the default branch within the window (365 days by default), plus active authors and the last commit date. A repository younger than the window uses its own age.

**Contributors (90 days)** come from the commit history: everyone who committed to the default branch in the last 90 days, with their name, email, commits and the repositories they contributed to. Each person is listed once by email (case-insensitive) and counted once across the estate and per organization. Bots (dependabot, renovate, github-actions, any `[bot]` account, Claude (`noreply@anthropic.com`), and any you name with `"bots": ["svc-*", "*jenkins*"]` in the configuration) are listed as bots and not counted as developers. The list is in the report's *Contributors* section and in `cloc-fusion-contributors.csv`. Someone who commits under two email addresses is listed twice.

**When something fails.** Scans correct themselves. Each connection reads as many repositories at once as its platform allows: it starts low on free plans (GitLab.com, Bitbucket Cloud), climbs while everything succeeds, and slows down as soon as the platform pushes back. Failures for a passing reason (no answer, a dropped connection, throttling) are retried after a pause, two at a time per connection. In the standalone page, an Azure DevOps repository whose archive will not download is then read file by file. Anything still failing is listed under the progress with what happened, why, and options: retry, read file by file, measure a zip you download, count lines with an assumed change frequency, or leave it out. **Download the log** for a detailed, token-free account of the scan.

**Why numbers may differ.** Each report ends with notes that explain, with the figures, any place two numbers can look inconsistent. For example: lines of code estimated for some repositories; the commit total (commit window) against the contributors file (90 days); one name under several email addresses; AI assistants or automation counted as developers. They are folded at the bottom of the live estimate and the HTML report, listed in the Markdown report and the command-line summary, and in the JSON report as `notes` (`id`, `level`, `title`, `detail`, `items`).

### Code that is not in Git

For teams that keep code in folders, on a file share, or in SVN, TFVC or Perforce (export or check out the code first). Each folder, `.zip`, `.tar.gz` or `.tgz` file is one project, counted with exactly the same rules as a repository: the same languages, the same exclusions (dependencies, build output, minified files), the dense-file rule, and version-control folders (`.git`, `.svn`, `.hg`, `$tf`…) skipped.

There is no commit history, so the Fusion cadence cannot come from commits: each project is planned at an **assumed change frequency**, *About once a month* (6 scans a year) unless you pick another. The report marks it as assumed. Repository rules (scans, model, lines, exclude) apply by project name as usual.

**In the HTML page:** open *No Git? Measure folders or zip files* at the end of the Connect step, add a folder or `.zip`/`.tar.gz` files, pick the change frequency, and press *Calculate Fusion credits*. The files are read in the page; nothing is uploaded. Tick *Each folder or archive inside the folder I pick is its own project* to add a whole folder of projects at once. Git connections that are not signed in are left out, so you can scan folders alone.

**On the command line:**

```
cloc-fusion folder ./payments ./web-portal.zip            # two projects
cloc-fusion folder /srv/code --each                        # every folder and archive inside /srv/code
cloc-fusion folder /srv/code --each --frequency 2-weeks    # changes about every 2 weeks: 12 scans a year
```

`--frequency` takes `weekly` (52 scans a year), `1-5-week` (26), `2-weeks` (12), `monthly` (6), `2-months` (4), `quarterly` (4), `6-months` (2), `yearly` (1) or `dormant` (1). Pricing comes from `cloc-fusion.config.json` when there is one, otherwise the defaults; `--credits-per-10k`, `--period-months` and the other pricing options work as for `scan`. The report never contains the folders' location on disk.

### Reports

Reports are written to `cloc-fusion-output/`:

- **HTML**: one self-contained file that works offline, in the next-gen look (from the Cx Detection Date Base Reminder app's design):
  - **Themes:** Obsidian (dark, the default), Daylight or Auto, with five accents; the choice is remembered on each device.
  - **Overview:** a hero with the credit total in a readiness ring, the *Discovered → Measured → Planned → Ready for Fusion* journey, and summary tiles.
  - **Detail:** Fusion cadence bars, breakdowns by organization, model and language, and a sortable, filterable repository table that pages through 10,000+ rows smoothly.
  - **Motion:** figures count up and sections ease in. It respects reduced motion and prints cleanly.
  - **Tune the plan:** choose models, scans and pricing on the page; every figure and the CSV follow (see [How the calculation works](#how-the-calculation-works)).
  - **Download** the whole plan, or the current view, as CSV in one click.
- **CSV**: one row per repository, safe to open in Excel (formula injection is defused).
- **JSON**: everything, including per-language counts and settings. `price` and `--resume` read it back.
- **Markdown**: a summary for wikis and pull requests.

### Configuration

`cloc-fusion init` writes `cloc-fusion.config.json`. See [the annotated example](examples/cloc-fusion.config.example.json).

| Key | Default | Meaning |
|---|---|---|
| `engine` | `auto` | `auto`, `git` or `api` |
| `windowDays` | 365 | Commit history window |
| `concurrency` / `discoveryConcurrency` | 8 / 8 | Repositories measured / organizations listed in parallel |
| `includeArchived` / `includeForks` / `includeMerges` | false | |
| `locBasis` | `code` | `code`, `code+comments` or `all` |
| `countCategories` | code, markup, iac | Also available: `data`, `docs` |
| `exclude` / `include` | [] | Path globs inside repositories, e.g. `**/test/**` |
| `maxFileBytes` / `maxArchiveBytes` | 2 MB / 4 GB | Size limits (a file over `maxFileBytes` is counted from its size) |
| `countMinified` | `false` | Count `*.min.js`, `*.min.css` and `*-bundle.js` files (sized as dense files) instead of excluding them |
| `repoTimeoutMinutes` | 30 | Per-repository limit |
| `connections[]` | | `name`, `provider`, `apiUrl`, `auth`, `orgs` (list or `all`), `includePersonal`, `include`/`exclude` (repository globs) |
| `fusion` | | `periodMonths`, `models[] {id, name, creditsPer10k}`, `byFrequency`, `byCriticality`, `combine` |
| `totals` | 0% / 10,000 | `extraPercent`, `bundleCredits` |
| `overrides` | | `{"<repo or glob>": {criticality, scans, model, loc, exclude}}` |
| `bots` | [] | Extra commit authors to list as bots (email or name globs), e.g. `["svc-*", "*jenkins*"]` |

### Scale and performance

These results come from the mock-API and local-git [benchmarks](docs/BENCHMARKS.md), run on 1.3.0 on a 4-CPU machine (all versions: [report](docs/SECURITY-REPORT.md#performance)):

- **API engine:** 10,000 repositories, 47,451 requests including 681 injected 429/502 errors. **0 failures**, 44.5 s, 299 MB peak memory.
- **Git engine:** 10,000 repositories cloned and measured. **0 failures**, 5.2 min on 4 CPUs, 145 MB.
- **Line counting:** 132 MB/s per core (about 7 million lines a second).
- **Reports:** 10,000 repositories built in 0.12 s and written in 1.8 s. The HTML report opens in 0.6 s.

**Built to survive long runs:**
- Retries with backoff on 429, 5xx and network errors; the GitHub rate-limit reset is honoured.
- One failing repository never stops a scan.
- A checkpoint is written every 30 seconds; `--resume` continues from it.

**Real-platform limits:** GitHub allows 5,000 API calls an hour per token. For estates over a few thousand repositories, use the git engine (clones don't count against the limit) or split organizations across tokens.

Reproduce the benchmarks with `node bench/bench.js` (or `--repos 1000`).

### Security

A summary; [SECURITY.md](SECURITY.md) has the threat model and every protection.

- **Tokens:**
  - Referenced, not stored, by default.
  - Sent only to the platform's own API origin; never to other hosts, through redirects, or in pagination links.
  - Passed to git through environment variables scoped to the repository's origin, never on a command line.
  - Never written into reports.
- **Git is locked down:** https only (file/http only for servers you configure), clone hosts checked against the connection, URLs and branches validated, and no option injection.
- **Hostile input is bounded:** API answers are capped at 64 MB, archives have decompression limits, archive entries are never written to disk, and report data is escaped (HTML, CSV and Markdown).
- **The web app is local only:** it listens on 127.0.0.1, refuses any other `Host` (no DNS rebinding), requires a random per-run key on every call, and serves a strict Content Security Policy.
- **Small attack surface:** no runtime dependencies (the optional AI plan uses the Anthropic SDK); scanned with Checkmarx One and regression-tested in `test/security.test.js`. See the [security and performance report](docs/SECURITY-REPORT.md).

### AI onboarding plan

```
cloc-fusion ai-plan --input cloc-fusion-output/cloc-fusion-report.json [--anonymize]
```

Claude (`claude-opus-5-5` by default) reads the report and writes `cloc-fusion-onboarding-plan.md`. The plan covers onboarding waves, a credit budget across the period, the levers to reduce spend, and data gaps. It needs an Anthropic API key (`ANTHROPIC_API_KEY`). The standalone executables include the SDK; from source, run `npm install @anthropic-ai/sdk` first. `--anonymize` replaces repository and organization names with hashes before anything is sent.

### Building from source

```
npm test                          # 64 tests: engines, providers, reports, web app, standalone page, security, versioning
node bench/bench.js --repos 1000  # benchmarks
node scripts/build-binary.mjs     # standalone executable for this OS → dist/
```

### Versions and updates

The version lives in one place (`src/version.js`). Tests keep it in step with `package.json` and the newest [CHANGELOG.md](CHANGELOG.md) entry.

**Releasing:** bump the version, add its CHANGELOG entry, and push to the default branch. CI then tags the commit `vX.Y.Z`, builds the five executables, and publishes the release with `SHA256SUMS.txt` and signed build provenance (`cloc-fusion.intoto.jsonl`; check a file with `gh attestation verify <file> --repo cxsmtp/cloc-fusion`), using that changelog entry as the notes. Pushing a `v*` tag yourself works too.

```
cloc-fusion version        # e.g. 1.2.0 · standalone executable · built 2026-10-15 from 1a2b3c4d5e6f
cloc-fusion changelog      # what's new; --since 1.1.0 for everything after yours
cloc-fusion update         # download the latest release, verify its SHA-256, swap it in
```

Long-running commands also print a one-line notice when a newer release is out. They check once a day, never in CI; turn it off with `CLOC_FUSION_NO_UPDATE_CHECK=1`. For a private repository, set `GITHUB_TOKEN` or sign in with `gh auth login`.

Every change is recorded in [CHANGELOG.md](CHANGELOG.md).
