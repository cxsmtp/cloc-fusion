# Changelog

All notable changes to cloc-fusion. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.7.2] - 2026-12-17

### Security
Findings from a Checkmarx One scan of this repository, fixed:
- **Links accept only safe addresses.** The page and the web app build their interface from text nodes. Their element builders now also refuse `javascript:` and `data:` addresses in links and sources. Only web, blob, mailto and in-page addresses are allowed.
- **Saved settings never hold a token.** Tokens were already kept only in the tab's memory. Saving settings now also strips every sign-in field except the method, so nothing secret can reach browser storage.
- **Workflow actions are pinned to commits**, not movable tags. Dependabot now proposes weekly updates for them and for npm packages.
- **Releases carry signed build provenance.** `cloc-fusion.intoto.jsonl` (SLSA, Sigstore) covers every file in SHA256SUMS.txt. Check it with `gh attestation verify <file> --repo cxsmtp/cloc-fusion`.
- Links that open a new tab also send no referrer. The test mock of Bitbucket Data Center only serves repositories it knows. A test fixture no longer looks like a real credential in a URL.

## [1.7.1] - 2026-12-11

### Changed
- **Faster scans.** A repository's commit history and its lines are now read at the same time, instead of one after the other, in the standalone page, the web app and the command line. In a browser test with 40 Azure DevOps repositories, the scan took half the time (2.6 s instead of 5.1 s). One GitHub repository took 160 ms instead of 410 ms, with the same number of requests.
- **Long commit histories load faster.** When GitHub or GitLab says how many pages a list has, the pages are read four at a time and kept in order. Before, they were read one by one. This helps busy repositories with thousands of commits a year, and large organisations' repository lists.
- **Retries no longer hold up other repositories.** A request waiting to try again gives up its connection while it waits. Repositories that failed for a passing reason are retried two at a time per connection, not one at a time.
- The progress display redraws at most ten times a second during large scans.

### Fixed
- **Empty GitHub repositories are counted as empty, not as failures.** In 1.7.0 the standalone page reported a GitHub repository with no commits as failed ("HTTP 409: Git Repository is empty") and offered fixes. It is now counted as empty, like other repositories with no code.

### Added
- **The diagnostic log shows where the time goes.** For each repository it gives the seconds spent waiting behind other repositories on the same connection, reading the history, and reading the lines. Before, it gave one total that included the wait. Each connection also gets a typical and a slowest time for each part.

## [1.7.0] - 2026-12-11

### Changed
- **GitHub lines of code are exact in the standalone page.** GitHub's archive host only allows GitHub's own site, so the page used to estimate GitHub repositories from their language statistics. It now reads the files through GitHub's API, as it does for GitLab. One request lists every file (the recursive tree). GraphQL then reads 100 files per request, at one point of the 5,000 a GitHub token gets each hour. Files over the size limit are counted by their size, unread. Where GraphQL is not available, small repositories (up to 400 files to read) use one REST request per file. A repository is estimated, with the reason in the report's notes, only when the hourly limit is nearly used up or it has more than 100,000 files. Counts match the command line's archive count.
- **Clearer report tiles.** *Lines of code* now says "Priced as N blocks of 10,000 lines · each repository rounded up". *Fusion scans* says "Over 12 months · priced as N block-scans (each scan × its repository's blocks)". Both tiles explain the calculation with an example when you hover over them. The cadence text, the table headers, the command-line summary and the Markdown report use the same words.

## [1.6.1] - 2026-12-11

### Fixed
- **Bitbucket Cloud in the standalone page.** Repositories failed with "Failed to fetch" while downloading the code archive. Bitbucket's archive host (bitbucket.org) answers without the CORS header a browser needs, so a page can never read it, however often it retries. The page now reads Bitbucket Cloud repositories file by file through Bitbucket's API (api.bitbucket.org), which allows pages. It lists the files 100 at a time and reads each counted file. Counts match the archive exactly. Bitbucket Data Center, the command line and the web app are unchanged.
- *Read file by file* is also offered for Bitbucket Cloud repositories that need attention.

## [1.6.0] - 2026-12-11

Scans that fix themselves, and say exactly what happened.

### Added
- **Repositories at once adapts by itself.** Each connection starts at a level that is safe for its platform and plan (GitLab.com free plans: 2; Azure DevOps: 4; Bitbucket Cloud: 3; GitHub.com: 6; your own servers: 6 to 8). It reads one more at a time after a run of successes, and halves as soon as the platform pushes back (throttling, no answer, a dropped connection). Paid and self-hosted platforms that never push back climb to the ceiling; free plans settle low. *Auto* is the new default in the standalone page. A number chosen there is the most it uses, and it still slows down when needed. The command line and web app adapt per connection too, within `concurrency`.
- **Automatic retries.** Repositories that fail for a passing reason are tried again one at a time after a pause: twice in the standalone page, once in the command line and web app. In the standalone page, an Azure DevOps repository whose zip archive will not download is then read file by file, one small request per file.
- **Options for whatever still fails.** Under the progress, each repository that still needs attention shows what happened, during which step, why, and its options: *Retry*, *Read file by file* (Azure DevOps), *Measure a zip I download* (download the code signed in, then pick the file; history is still read from the platform), *Count lines, assume the change frequency* (when only the history fails), and *Leave it out* (adds a rule). The report updates as soon as one works. *Retry* can also be applied to all of them at once.
- **Download the log.** A plain-text diagnostic log of the scan. It holds the settings, each connection's sign-in state and how its parallel limit moved, a summary, and every repository still needing attention: what happened, the error, the request, why, what was tried and the options. It also has what was fixed and how, every repository with how it was read, its time, lines, commits, developers and change frequency, the *Why numbers may differ* notes, and the full timeline. It contains no tokens. Available under the progress and next to the report downloads.
- A note in every report when repositories have an assumed change frequency because their history could not be read.

### Fixed
- Azure DevOps repositories failing with "Failed to fetch" or "network error" in the standalone page. These were Azure DevOps answers a browser cannot read (it sends throttling and some refusals without CORS headers) or downloads cut off part-way. They are now retried more slowly, then read file by file, and anything left is explained with options to fix it.

## [1.5.0] - 2026-12-10

For customers who don't use Git.

### Added
- **Folders and zip files: code that is not in Git.** Each folder, `.zip`, `.tar.gz` or `.tgz` file is measured as one project, with the same counting rules as a repository (languages, exclusions, the dense-file rule) and version-control folders (`.svn`, `.hg`, `$tf`…) skipped. With no commit history, each project is planned at an assumed change frequency, *About once a month* (6 scans a year) unless another is picked; the report marks it as assumed and speaks of projects.
  - **The standalone page:** *No Git? Measure folders or zip files* at the end of the Connect step. Add a folder (or a folder of projects) or archives, pick the frequency, and calculate. Files are read in the page and never uploaded. Changing the frequency after a scan reprices at once. Connections that are not signed in are left out, so folders can be scanned alone.
  - **The command line:** `cloc-fusion folder <path>...`, with `--each` (every folder and archive inside is a project) and `--frequency` (weekly, 2-weeks, monthly, quarterly, yearly…). Works without a configuration file, using the default pricing. The report never contains the folders' location on disk.

- **Why numbers may differ.** Every report explains, from its own numbers, where two figures can look inconsistent: lines of code that are estimated rather than counted (and for which repositories), the commit total over the commit window against the 90-day commits in the contributors file, one name with several email addresses (counted once per address), AI assistants or automation counted as developers (with the `bots` setting to leave them out), bots, per-repository developer counts that add up to more than the total, repositories whose authors could not be read, failed, skipped and empty repositories, and listing problems. The notes are folded at the bottom of the live estimate (web app and standalone page) and of the HTML report, listed in the Markdown report and the command-line summary, and included as `notes` in the JSON report.

- **Claude is a bot by default.** Commits by Claude (`noreply@anthropic.com`) are listed in the contributors file, marked *Bot*, and no longer counted as developers.

### Changed
- **A connection folds once it is signed in**, in the web app and the standalone page, so the screen stays short. If nothing was picked to scan yet, it covers everything the sign-in can see; *Edit* opens it to narrow that down.
- **Minimize buttons**: an open connection shows *Minimize* at the right of its header (where *Close* was) and again at the bottom of the card.

### Fixed
- The standalone page no longer shows the estimated-lines notice as a yellow warning box, which read like an error: it is now the first of the notes.
- The standalone page's Ready check no longer shows a stray "null" line when no folders or archives are added.

## [1.4.3] - 2026-12-10

A simpler screen: connect, then calculate. Every integration checked against real or faithful servers.

### Added
- **Fusion models: Opus 5.5 (the default, 2 credits per 10K LOC), Haiku 5.5 (1.5), Mythos (10) and GPT-6 Astra (18).** Until now no default model was set, so the first in the list was used. Settings saved before Mythos and GPT-6 Astra existed (the standalone page's browser storage, the web app's configuration file) get them once, when they load; a model you delete stays deleted, and your own rates are kept.
- **GitLab in the standalone page.** GitLab refuses archive downloads from any web page, so the page lists each repository's files with GitLab's tree API and reads them 100 at a time through GitLab's GraphQL API (`blobs`), with exact line counts. GitLab.com's free plan allows 100 API requests a minute per user: one request per 100 files keeps the page at roughly 5,000 files a minute, where one request per file managed about 100. Older self-managed servers without GraphQL `blobs` are read one file per request. The page notes the free-plan limit when GitLab.com is picked and while it scans.

### Changed
- **One step, with options built in.** The web app and the standalone page open on *Connect* (platform, sign in) and *Calculate Fusion credits*. Pricing and models, scan settings and repository rules are folded into one *Options* panel, closed by default. A connection's name and server address are folded too, and open by themselves when a platform needs an address (Bitbucket Data Center). Shorter intro text.
- **Light theme by default** in the web app, the standalone page and the HTML report; a theme someone picked is kept.
- **Rate limits are waited out, not failed:** after a 429, every request to that platform pauses until the limit resets (GitLab's RateLimit-Reset, Retry-After, or up to a minute), instead of retrying within seconds.

### Changed
- **Bitbucket Data Center**, checked end to end against a stand-in server that answers like Bitbucket (`bench/mock-bitbucket-server.js`, real git repositories), through both engines:
  - **Dependencies were counted as code by the API engine:** Bitbucket's archives have no top folder, and the reader stripped one, so `node_modules/…` escaped the exclusions. Archives are now requested with a prefix.
  - **An empty repository failed the git engine;** Bitbucket's "204 No Content" for its default branch now marks it empty.
  - **Personal repositories (`~USER` projects) are included** in *Everything this token can see*.
  - `node bench/dry-run-bitbucket-server.mjs` runs the same dry run anywhere, and [docs/TESTING-BITBUCKET-DATA-CENTER.md](docs/TESTING-BITBUCKET-DATA-CENTER.md) has the steps for a real server (a free trial one included).
- **Each connection shows the access its token needs**, under the platform picker in the web app and the standalone page: every permission, what it is used for, which ones are optional, and that everything is read-only (`src/providers/access.js`, also in the README).
- **Azure DevOps** needs one permission less in the standalone page: its sign-in check lists the named organization's repositories (Code read) instead of its projects.
- **Bitbucket Cloud**:
  - an Atlassian API token works without the account email (sent as a Bearer token);
  - a token without `read:workspace` scans your own workspace instead of failing, and says how to reach others;
  - git clones with an API token use its own user name (`x-bitbucket-api-token-auth`), however it was entered;
  - the signed-in account is shown for access tokens that have one.
  - Verified with real tokens: both engines measure the same repositories and lines, with and without `read:workspace`.
- **Connections are named after what they connect to:** `github.com`, `gitlab.com`, `dev.azure.com`, `bitbucket.org`, or a self-hosted server's host (`-2`, `-3` keep names unique), in the web app, the standalone page and the setup wizard, instead of `connection-1`. The name follows the connection's platform and address until you type your own.

### Fixed
- The standalone page's live estimate no longer shows a stray "null".
- **GitLab archives no longer fail with "HTTP 406 Not Acceptable"** in the command line and the web app. GitLab refuses an archive request carrying `Sec-Fetch-Mode: cors` as hotlinking, and Node's built-in fetch always sends that header. Archives are now downloaded with Node's plain https client (`src/nodefetch.js`), which honours `HTTPS_PROXY` and `NO_PROXY`. Verified on a GitLab.com group: 11 of 11 projects measured, where every one failed before. Browsers send that header on every request, so the standalone page reads GitLab files one by one instead (see Added).
- **Azure DevOps sign-in explains a token limited to one organization.** Such a token cannot list organizations through Microsoft's profile service. Its refusal reaches a web page without CORS headers, so the standalone page used to report "could not reach app.vssps.visualstudio.com" and blame CORS. The page now says to type the organization's name, which it then signs in with, and the app and CLI say the same instead of a bare 401.
- **No personal name left from older settings.** A connection still called `cxsmtp-git` (the default before 1.4.2), in the standalone page's browser storage or a configuration file, is renamed `github.com` when the settings load, unless a connection already has that name. A token saved under the old name is still used, so nobody has to sign in again.

## [1.4.2] - 2026-11-12

### Changed
- **Fusion scans by change frequency is one compact strip** in the web app and the standalone page: the nine frequencies across with short names (*5+ a week* … *Dormant*, full wording on hover), the scans below, and the model row only when there is more than one model. A changed number is highlighted and *Reset to suggested* puts them all back. About a quarter of the height of the old table.
- The default GitHub connection (used when there is no configuration file) is named `github` instead of a personal account name, and covers everything the sign-in can see (every organization and your own repositories) instead of only your own repositories.

## [1.4.1] - 2026-11-05

A simpler pricing screen for new customers.

### Changed
- **Criticality is no longer shown.** The *By criticality* section, the *If cadences disagree* choice and the criticality column in repository rules are gone from the web app and the standalone page, and the *By criticality* block, the tie-break and the per-repository criticality picker from the HTML report: new customers price by change frequency and per repository. A configuration that already sets `byCriticality` or a repository's `criticality` is still priced the same, and the CSV keeps its Criticality column.

## [1.4.0] - 2026-11-05

Minified and generated code sized the way Checkmarx sizes it, and your choice whether to count minified files.

### Added
- **Count minified files, or exclude them.** A *Count minified files (\*.min.js, \*.min.css, \*-bundle.js)* checkbox in the web app and the standalone page, `"countMinified": true` in the configuration. Off by default (excluded, as before); on, they are counted and sized by the dense-file rule below. Dependencies, build output, source maps and lock files stay excluded either way.

### Changed
- The main button reads **Calculate Fusion credits** (was *Run the Fusion scan*) in the web app and the standalone page: it sizes the estate and works out the credits, it doesn't start a Fusion scan.
- **Dense files are counted by size, the way Checkmarx sizes them.** A file of at least 64 KB with more than 512 bytes per line of code (minified or generated code, often a whole program on one line) counts as `ceil(bytes / 40)` lines instead of its line count: a 300 KB one-line bundle is 7,680 lines, not 1. The rule catches minified code under any name; files named as minified follow the new *Count minified files* setting. The same in the git engine, the API engine and the standalone page.
- **No file is dropped for its size.** A file over `maxFileBytes` (2 MB by default) is counted from its size, as a dense file, instead of being skipped.
- Reports show how many files were counted by size: the HTML report's footer, a *Dense files (counted by size)* CSV column per repository, and `counts.denseFiles` in the JSON.

### Verification
- **Tests:** 70 passing, including the rule's boundaries (64 KB minus one byte, exactly 512 bytes per line, no code line), an oversized file counted by size, and minified files excluded by default and counted with `countMinified`.
- **Line counting speed** unchanged: 133 MB/s per core.

## [1.3.2] - 2026-10-26

No repository left out.

### Changed
- **"Every organization" now means every repository the sign-in can reach.** On GitHub and GitLab a scan set to `all` (*Everything this token can see*) also covers your own repositories, those shared with you as a collaborator, and those of organizations the platform doesn't list (on GitHub, `/user/repos` with every affiliation; on GitLab, every project you are a member of). Until now personal repositories were left out of `all`, so a personal account's repositories never appeared. Each repository is counted once and grouped under its real owner. `"includePersonal": false` scans the organizations only. Applies to the CLI, the web app and the standalone page.
- Repositories from *My own repositories* are grouped under your account name instead of `@me`.
- The setup wizard offers to include your own and shared repositories, yes by default.

### Verification
- **Tests:** 67 passing, including a scan where a personal repository list overlaps an organization's (each repository counted once) and one with `includePersonal: false`.

## [1.3.1] - 2026-10-21

Security fixes from the Checkmarx One scans, a bill of materials with every release, and the security and performance report.

### Security
- The "create a token" link is only ever an http(s) URL, whatever the configured API address holds (Checkmarx).
- The setup wizard saves a pasted token to the owner-only `~/.cloc-fusion/credentials.json`, as the web app does, instead of the configuration file, so the configuration file can be shared (Checkmarx).
- The zip reader refuses a central directory over 256 MB before allocating for it (Checkmarx).
- Releases attach a CycloneDX bill of materials (`cloc-fusion-sbom.cdx.json`), and the release stops if `npm audit` reports a high or critical vulnerability.

### Added
- [Security and performance report](docs/SECURITY-REPORT.md): every Checkmarx One scan, every finding and what was done about it, the open-source components and their status, and the benchmark by version. A summary is at the top of the README.

### Fixed
- The benchmark's report sizes listed the contributors CSV in place of the report CSV.

### Verification
- **Checkmarx One** on 627c309 (SAST, SCA, KICS, secret detection, API security): 1 critical, 9 high, 10 medium, 14 low; no new findings, the two fixed findings gone, 0 SCA findings. Every remaining finding is by design ([report](docs/SECURITY-REPORT.md#by-design)).
- **Open-source components:** 0 known vulnerabilities.
- **Tests:** 66 passing.

## [1.3.0] - 2026-10-20

The web app, the standalone HTML page, browser sign-in, and choosing your Fusion models.

### Added
- **Contributors in the last 90 days, from the commit history.** Every person and bot who committed to a default branch in the last 90 days, with the repositories they contributed to:
  - each person once, by email (case-insensitive), with their name, commits and last commit; the developer count is unique across the estate and per organization;
  - bots (dependabot, renovate, github-actions, any `[bot]` account, plus any you name in `"bots": ["svc-*"]`) are listed as bots and not counted as developers;
  - in the HTML report (a headline tile, the summary, organization and repository columns, and a searchable *Contributors* section with a Developers/Bots filter), a `cloc-fusion-contributors.csv` next to the reports, the JSON, the Markdown summary, the console summary, the web app and the standalone page;
  - the same from the git engine (`git log`), the API engine and the browser.
- **The standalone page: `cloc-fusion.html`.** The whole tool in one HTML file that opens straight from disk, with no install, no Node.js and no hosting. Connections (GitHub, GitLab, Azure DevOps, Bitbucket Cloud and Data Center), Fusion pricing with models per frequency and criticality, scan settings and repository rules, the scan with live progress, and the full report (HTML, CSV, JSON), all in the page and on the same engine as the CLI.
  - Signs in with a token per connection (*Create a token* opens the platform's page with the scopes ticked); tokens stay in the page's memory only.
  - GitLab, Azure DevOps and Bitbucket are counted exactly. GitHub is exact when it lets the page download archives; otherwise lines are estimated from its language statistics and marked ≈ in the report.
  - Settings are remembered in the browser (never tokens) and export/import as `cloc-fusion.config.json`. Releases attach the page with its SHA-256; `node scripts/build-standalone.mjs` rebuilds it.
- **The web app.** `cloc-fusion` with no command (or `cloc-fusion ui`, or a double-click on the executable) opens a local page in your browser, in the next-gen look:
  - **Connections:** add GitHub, GitLab, Azure DevOps, Bitbucket or any Git; pick organizations from the ones found, or every one.
  - **Fusion pricing, scan settings and repository rules**, with the same options as the configuration file.
  - **Run the Fusion scan** with live progress, a stop button, and a credit estimate that follows every pricing change without rescanning. Reports open from the page.
  - Starts with these defaults when there is no configuration file: models *haiku* (1.5 credits per 10K LOC) and *opus 4.7* (2.5), 20% on top, bundles of 10,000, 365 days of commits, code + markup + IaC, archived repositories included, forks and merges excluded, and a GitHub connection through the GitHub CLI.
  - `--port` (default 4747) and `--no-open`.
- **Browser sign-in.** Every connection must be signed in before a scan, from its *Sign in* button: GitHub through `gh auth login --web` (one-time code, SSO / Okta included), Microsoft Entra ID through `az login`, the OAuth device flow on GitHub and GitLab when an app id is set, or the platform's token page opened with the right scopes and the token pasted once. Pasted and device tokens are kept in `~/.cloc-fusion/credentials.json` (owner-only), referenced from the settings as `"token": { "saved": true }`.
- **Choose the model per change frequency** in the app, next to the scans, as in the Cx Credits Calculator. The rules explain which model a repository gets: its own, else its frequency's (or criticality's), else the default.
- **Tune the plan in the HTML report.** A *Choose your Fusion models* section turns the report into a calculator: models and credits, a default model, scans and model per change frequency and per criticality, period, extra % and bundle size, and a criticality, scans and model picker on every repository row. The hero, tiles, cadence, organizations, models, table and CSV all follow; tested at 10,000 repositories. Choices are remembered per report in that browser, *Reset* goes back, and *Download settings* saves `cloc-fusion-settings.json`.
- **Import settings** in the app, and `cloc-fusion price --config <settings>`, read those downloaded settings.

### Changed
- **Checkmarx branding on the standalone page and the HTML report:** the Checkmarx logo replaces the cloc·fusion wordmark; the operating system's own typeface (San Francisco on macOS, Segoe UI on Windows), with no embedded fonts, so the page is about 175 KB; a calm, solid look with one brand colour and no gradients, glows or animated backgrounds; labels and figures in the same typeface, with aligned digits in tables and figures.
- The engine's shared parts (report builder, repository discovery rules, tar parser, commit statistics, token pages) are plain JavaScript modules, used by the CLI, the app and the standalone page alike. Line counting is faster (about 155 MB/s per core, from 110).
- `price` (CLI and app) applies repository rules (criticality, scans, model, lines) without a rescan.
- The report's repository table shows the plan first: change frequency, criticality, Fusion scans, model and credits, then the measurements. The CSV gains a Criticality column.
- `cloc-fusion` with no arguments starts the web app; `--help` shows the commands.

### Security
- **Checkmarx One scan of this release** (SAST, SCA, KICS, secret detection; 3 critical, 10 high, 11 medium, 15 low), every finding triaged. Fixed:
  - command injection on Windows: the GitHub host taken from the API address went to `gh` through the Windows shell, and a URL host may contain `&` or `$()`; only a plain host name is accepted now (critical);
  - prototype pollution: the web app and the standalone page keep per-connection state in prototype-free maps (high);
  - Content Security Policies: the web app's scripts run by a per-response nonce; the standalone page connects to https servers only (high/medium);
  - imported settings are taken key by key with type checks (high);
  - SHA-256 instead of SHA-1 for work-folder names, a validated `CLOC_FUSION_UPDATE_REPO`, and a constant-time key check (medium/low);
  - the test mock uses a random token and allows only a page opened from disk (critical/high, test code).
- By design, and documented in SECURITY.md: requests to the API and clone addresses you configure (SSRF), http for servers you configured as http, the `command` token source running your own command through your shell, tokens kept in owner-only files when you choose to store them, and the release download whose SHA-256 is checked before use. The secret-detection hit is a fake `user:token@` URL in the test that proves such URLs are refused.
- The web app listens on 127.0.0.1 only, checks the `Host` header, needs a per-run key on every call, accepts JSON only, and serves a strict Content Security Policy. See [SECURITY.md](SECURITY.md#the-web-app).

### Verification
- **Checkmarx One** (SAST, SCA, KICS, secret detection, API security; containers and AI supply chain on a later scan): the release scan found 1 critical, 10 high, 11 medium and 14 low, down from 3 critical and 15 low before the fixes listed under *Security*. Every finding is fixed or by design, with the reason in the [security and performance report](docs/SECURITY-REPORT.md).
- **Open-source components:** 0 known vulnerabilities (Checkmarx SCA, `npm audit`). No runtime dependencies; the optional Anthropic SDK and its 7 dependencies are listed in the [SBOM](docs/sbom.cdx.json).
- **Performance** (10,000 repositories, 4 CPUs): API engine 10,000 measured, **0 failed**, 47,451 requests with 681 injected errors, 44.5 s (225 repos/s, from 135), 299 MB; git engine 10,000 measured, **0 failed**, 5.2 min (from 9.3–12.7), 145 MB; report built in 0.12 s and written in 1.8 s; line counting 132 MB/s per core.
- **Tests:** 65 passing on Node 18 and 22, on Windows, macOS and Linux.

## [1.2.1] - 2026-10-15

### Fixed
- **`cloc-fusion update` downloads the release file itself.** In 1.2.0 the API client's default `Accept` header overrode the download's, so GitHub returned the file's metadata. The checksum check caught it and nothing was changed, but the update could not complete. 1.2.0 users: download 1.2.1 once from the Releases page; `update` works from then on.
- Standalone executables no longer print "Code cache data rejected" on machines whose CPU differs from the build machine's. The code cache is off; start-up is unchanged in practice.

### Changed
- Benchmark and test fault injection is deterministic: a share of URLs fail on their first attempt only. Retries are exercised on every run, and no run can exhaust them by chance (a CI run on Windows did).
- Verified end to end: a 1.1.9 executable updated itself to the published 1.2.0 release, and the installed file matches the release's SHA-256.

### Verification
- **Open-source components:** 0 known vulnerabilities in this version's lockfile (`npm audit`, checked 2026-10-20).
- **Checkmarx One:** not scanned at this version; see 1.3.0.
- **Performance:** measuring code unchanged since 1.1.0 (see its benchmark).

## [1.2.0] - 2026-10-15

The next-gen look, and always knowing which version you have.

### Added
- **Built-in version and history.** `cloc-fusion version` shows the version, the build (commit and date for standalone executables) and the platform, and says whether a newer release is out. `cloc-fusion changelog` prints this changelog from inside the tool: `--all` for every release, `--since <version>` for what changed after yours. Every report records the version that made it.
- **Self-update.** `cloc-fusion update` replaces a standalone executable with the latest release for this platform:
  - it checks the file against the release's `SHA256SUMS.txt` and runs it once before it switches over, and nothing changes if either check fails;
  - `update --check` only checks and exits with code 10 when an update is available;
  - private repositories use `GITHUB_TOKEN` or `gh auth login`.
- **Update notice.** `scan`, `list`, `doctor`, `price` and `init` check for a newer release at most once a day and print a one-line notice at the end. It never delays a command by more than about 2.5 s, is skipped in CI, and is turned off with `CLOC_FUSION_NO_UPDATE_CHECK=1`.
- **Version-controlled releases.** One version source (`src/version.js`), checked against `package.json` and the newest CHANGELOG entry by `test/version.test.js`. Pushing a new version to the default branch makes CI:
  - create the git tag `vX.Y.Z`;
  - build and smoke-test the executables (each must report that version);
  - publish the release with `SHA256SUMS.txt`, using the version's CHANGELOG section as the notes.

  A mismatched tag, version or changelog stops the release.
- **Next-gen report look**, from the Cx Detection Date Base Reminder app's design (`nextgen.css`):
  - **Themes and accents:** Obsidian (dark, the default) and Daylight, plus Auto. Five accents: indigo, cyan, emerald, violet and amber. The choice is remembered on each device.
  - **Surfaces:** glass panels over an ambient aurora glow, with the accent's indigo → cyan gradients. Plus Jakarta Sans and JetBrains Mono are embedded (SIL OFL 1.1, `assets/fonts`), so the report renders the same offline.
  - **Hero:** the credit total in a glowing readiness ring, a *Discovered → Measured → Planned → Ready for Fusion* journey, and a golden *Download the Fusion plan* button.
  - **Motion:** figures count up, cadence and language bars grow in, and sections ease in as you scroll. Hover glows and press feedback on every button; smooth theme cross-fades.
  - **Downloads and printing:** the whole plan or the current filtered view as CSV, straight from the page (formulas defused). The print view is clean.
  - **Accessibility:** honours *reduced motion*, keeps focus rings, and works at phone width.
- **Next-gen terminal look:** a gradient banner, a gradient progress bar, green ✓ and red ✗, and a closing *Ready for Fusion* line. Colour only on a terminal; `NO_COLOR` turns it off and `FORCE_COLOR` forces it.

### Changed
- Report title is now *Fusion Readiness Report*.
- Standalone executables carry their commit, build date and the full changelog.

### Fixed
- Piping output into a command that stops reading (`| head`) exits quietly instead of failing with EPIPE.

### Verification
- **Open-source components:** 0 known vulnerabilities in this version's lockfile (`npm audit`, checked 2026-10-20).
- **Checkmarx One:** not scanned at this version; see 1.3.0.
- **Performance:** measuring code unchanged since 1.1.0 (see its benchmark).

## [1.1.0] - 2026-10-15

Zero-install, hardened, and proven at 10,000 repositories.

### Added
- **Standalone executables** for Windows (x64), macOS (Apple silicon and Intel) and Linux (x64 and arm64). One file with Node.js built in: download it and run it. No Node.js, npm or git needed. Built by `scripts/build-binary.mjs` and the *Standalone executables* workflow, which publishes them on every `v*` tag with SHA-256 checksums.
- **Git-free API engine** (`--engine api`). It measures repositories through the platform APIs alone: the default branch's archive is streamed and counted in memory, and commits come from the commit API. GitHub, GitLab and Bitbucket send `.tar.gz` archives; Azure DevOps sends `.zip`.
- **Engine auto-selection** (`--engine auto`, the default). The git engine runs when git 2.31 or newer is installed, and the API engine runs otherwise. `doctor` reports which engine will run.
- Built-in **tar and zip readers** (`src/archive.js`) on Node's zlib, with long-name support (pax and GNU) and decompression limits.
- **Benchmark harness** (`bench/bench.js`) with a GitHub-compatible mock API (`bench/mock-github.js`). It has fault injection and a separate download host that must never see the token. The scenarios cover the API engine, the git engine, report generation and line counting. Results are in [docs/BENCHMARKS.md](docs/BENCHMARKS.md).
- **Security documentation and regression tests**: [SECURITY.md](SECURITY.md) and `test/security.test.js`.
- HTML report: paged repository table (250 rows at a time, *Show more* / *Show all*), a debounced filter, sparklines drawn as a single path each, and a cached collator for sorting. A 10,000-row report loads in about 0.6 s and sorts in about 0.3 s.
- New settings: `engine`, `discoveryConcurrency` (8), `repoTimeoutMinutes` (30), `maxArchiveBytes` (4 GB).
- CI: Node 18 and 22 on Windows, macOS and Linux; a benchmark job; least-privilege workflow permissions.

### Changed
- Default `concurrency` raised from 4 to 8.
- Organizations are listed in parallel (8 at a time), and Bitbucket Data Center default branches are looked up in parallel.
- Line counting is about 3× faster (about 35 → 90–110 MB/s per core). It now makes a single pass with no per-line strings, jumps over plain code with a regex, and caches comment ends, so the work stays linear even in huge files.
- File selection compiles exclude/include globs once per repository instead of once per file. Overrides are compiled once per scan.
- When the same repository is reached twice, the copy that is measured wins over a skipped one.
- The work folder is now a private random temp folder for each run, removed afterwards (`--work-dir` still overrides).

### Security
- **The API client only sends credentials to the configured API origin**, plus a short list of known hosts (Azure DevOps' profile service, bitbucket.org downloads). It refuses API calls or pagination links to other hosts. Redirects are followed by hand: without credentials to other hosts, and never from https down to http.
- **Git:** the auth header is scoped to the repository's own origin (`http.<origin>/.extraHeader`), and only the expected transports are allowed (`GIT_ALLOW_PROTOCOL`). Clone URLs must be https (or http/file for servers you configure). They must point to a host of that connection and are passed after `--`, so they can never be read as options. Branch names are validated. `GIT_SSH_COMMAND` and `GIT_CONFIG_PARAMETERS` are cleared for git's processes.
- **Bounded inputs:** API answers are capped at 64 MB, archives at `maxArchiveBytes` uncompressed, and files counted at `maxFileBytes`. Zip64 and malformed archives are refused.
- **Reports:** only http(s) repository links appear in the HTML report. Markdown cells are escaped. Accumulators built from report files are prototype-free, so a crafted `--resume` file cannot pollute prototypes.

- **Independent audit fixes:**
  - Git no longer follows redirects (`http.followRedirects=false`), so the auth header can't travel to a redirect's host.
  - Credentials are refused over plain http unless the connection itself is http.
  - Clone URLs with embedded credentials are rejected at load time.
  - Hostile inputs are bounded:
    - Globs compile to a linear form, and paths over 4,096 characters are skipped, which prevents regex backtracking.
    - Commit pagination is capped for Bitbucket, Bitbucket Data Center and Azure DevOps.
    - Zip reading has a total decompression budget and rejects entries that share data.
  - The CSV formula guard is no longer bypassable with numeric prefixes.
  - `gh` and `az` token helpers run without a shell.
  - Config files holding a token are written atomically as owner-only.
  - Terminal control characters are stripped from logged text.
  - `--anonymize` uses salted SHA-256.

### Fixed
- Archive downloads are allowed up to 30 minutes instead of the 60-second API timeout.
- Pagination tolerates a non-list page instead of throwing.

### Verification
- **Performance** (10,000 repositories, 4 CPUs, [benchmarks](docs/BENCHMARKS.md)): API engine 10,000 measured, **0 failed**, 47,525 requests with 755 injected errors, 74 s, 310 MB; git engine 10,000 measured, **0 failed**, 9.3–12.7 min, under 200 MB; report written in 3.3 s; line counting 77–110 MB/s per core; a 10,000-row HTML report loads in 0.57 s.
- **Open-source components:** 0 known vulnerabilities in this version's lockfile (`npm audit`, checked 2026-10-20).
- **Checkmarx One:** not scanned at this version; see 1.3.0.

## [1.0.0] - 2026-10-15

First release.

### Added
- **CLI** `cloc-fusion` with the commands `init`, `scan`, `list`, `price`, `ai-plan` and `doctor`.
- **Connections** to GitHub (github.com and Enterprise Server), GitLab (gitlab.com and self-managed), Azure DevOps (Services and Server), Bitbucket Cloud, Bitbucket Data Center, and any other Git server (a list of clone URLs). One configuration can hold many connections and organizations; each connection can scan a list of organizations or `all` of them.
- **Setup wizard** (`init`). It shows where to create a token and which scopes it needs for each platform, tests the connection, discovers organizations to pick from, and sets Fusion pricing. Sign-in options include personal access tokens, Atlassian API tokens, access tokens, the GitHub CLI (`gh auth login`) and Microsoft Entra ID via the Azure CLI (`az login`), which covers Okta/SAML SSO setups.
- **Secrets by reference**: an environment variable, a command such as a password manager CLI, or stored in the config file (written owner-only).
- **Git engine**: bare, blob-less, shallow clone of the default branch over the commit window. Only the files that count are fetched, in one batch, and read with `git cat-file --batch`. No working tree is written.
- **Line counting** like cloc: code, comment and blank lines for about 75 languages in 5 categories (code, markup, iac, data, docs). Dependencies, build output, generated and minified files are excluded. Results come within 0.4% of cloc on Express.
- **Commit activity**: commits on the default branch in the window (merges optional), active authors, last commit date and a 52-week series.
- **Fusion model**, the same arithmetic as the Cx Credits Calculator:
  - Commit frequency maps to change-frequency buckets: more than 5 commits a week gives one Fusion scan a week, and slower buckets step down to 1 a year.
  - Credits = 10K units (rounded up per repository) × scans × the model's credits per 10K LOC.
  - Optional per-repository criticality, overrides, multiple models, an extra % on top, and bundles.
- **Reports** in HTML (self-contained, sortable, light and dark), CSV, JSON and Markdown, plus a console summary.
- **`price`**: re-price a report with new settings without scanning again. **`--resume`**: continue from a partial report; a checkpoint is written every 30 seconds.
- **AI onboarding plan** (`ai-plan`, optional): Claude writes a phased Fusion onboarding plan from the report; `--anonymize` hashes names first.
- Proxy support (`HTTPS_PROXY`) and friendly errors for authentication, rate limits and sign-in pages.

### Verification
- **Open-source components:** 0 known vulnerabilities in this version's lockfile (`npm audit`, checked 2026-10-20).
- **Checkmarx One:** a scan was started but did not complete; see 1.3.0.
- **Performance:** not benchmarked at scale; see 1.1.0.

[Unreleased]: https://github.com/cxsmtp/cloc-fusion/compare/v1.4.3...HEAD
[1.4.3]: https://github.com/cxsmtp/cloc-fusion/compare/v1.4.2...v1.4.3
[1.4.2]: https://github.com/cxsmtp/cloc-fusion/compare/v1.4.1...v1.4.2
[1.4.1]: https://github.com/cxsmtp/cloc-fusion/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/cxsmtp/cloc-fusion/compare/v1.3.2...v1.4.0
[1.3.2]: https://github.com/cxsmtp/cloc-fusion/compare/v1.3.1...v1.3.2
[1.3.1]: https://github.com/cxsmtp/cloc-fusion/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/cxsmtp/cloc-fusion/compare/v1.2.1...v1.3.0
[1.2.1]: https://github.com/cxsmtp/cloc-fusion/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/cxsmtp/cloc-fusion/compare/e4bc001...v1.2.0
[1.1.0]: https://github.com/cxsmtp/cloc-fusion/compare/17bd63c...e4bc001
[1.0.0]: https://github.com/cxsmtp/cloc-fusion/commit/17bd63c
