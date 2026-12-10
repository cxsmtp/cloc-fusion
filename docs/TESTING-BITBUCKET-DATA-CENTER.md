# Testing the Bitbucket Data Center integration

Two ways: a dry run that needs nothing but this repository, and a check against a real server
(your own, or a free trial one).

## 1. Dry run (two minutes, no server needed)

```sh
node bench/dry-run-bitbucket-server.mjs
```

It starts a stand-in Bitbucket Data Center on your machine (`bench/mock-bitbucket-server.js`):
real git repositories behind the same REST API 1.0 calls, paging, empty-repository answers,
archives and `/scm/…` git clones that Bitbucket uses. Then it scans it twice, through the
platform API and through git clones. It covers:

- two projects (PAY, OPS) and a personal project (~ALICE);
- a repository with `node_modules/` (must be excluded), one with an old commit outside the
  365-day window, and an empty repository (no commits yet).

A pass looks like this:

```
Platform API: 5 found, 5 measured, 0 failed
  ~ALICE/sandbox     2 lines   1 commits
  OPS/empty          0 lines   0 commits  (empty)
  OPS/infra          3 lines   1 commits
  PAY/api            3 lines   3 commits
  PAY/web            4 lines   1 commits
git clones  : 5 found, 5 measured, 0 failed
  … the same five lines …

PASS: both engines found every repository, failed none, and agree on every line count.
```

The same check runs on every change in CI (`test/bitbucket-server.test.js`).

## 2. Against a real server

### Get a server (skip if you have one)

Atlassian's own image, with a free 30-day trial license:

1. Start it:
   ```sh
   docker run -d --name bitbucket -p 7990:7990 -p 7999:7999 \
     -v bitbucket-data:/var/atlassian/application-data/bitbucket atlassian/bitbucket
   ```
2. Open http://localhost:7990 and follow the setup: choose the internal database (fine for a
   test), and paste a trial license. Get one at https://my.atlassian.com: *New Trial* →
   *Bitbucket* → *Data Center*, server ID as shown on the setup page.
3. Create an administrator, then a project (for example `PAY`) and a repository in it, and push
   some code to it: `git push http://localhost:7990/scm/pay/<repo>.git main`.

### Create the token

*Profile picture → Manage account → HTTP access tokens → Create token*, with:

| Permission | Why |
|---|---|
| Project read | list projects |
| Repository read | list repositories, read their files and commits |

Everything cloc-fusion does is read-only. A project or repository access token with the same
permissions also works, for that project or repository only.

### Run the checks

In the web app or the page: *Add a connection* → *Bitbucket Data Center / Server*, API address
`http://localhost:7990` (or your server's address, the one you open in a browser), paste the
token, *Sign in*, keep *Everything this token can see*, then *Calculate Fusion credits*.

Or from the command line, with a configuration file:

```json
{
  "connections": [
    { "name": "bitbucket.acme.com", "provider": "bitbucket-server", "apiUrl": "https://bitbucket.acme.com",
      "auth": { "method": "http-token", "token": { "env": "BITBUCKET_TOKEN" } }, "orgs": "all" }
  ]
}
```

```sh
export BITBUCKET_TOKEN=…            # the HTTP access token
cloc-fusion doctor                 # signs in and reports the user (from Bitbucket's X-AUSERNAME)
cloc-fusion list                   # every project and repository found, personal ones included
cloc-fusion scan --limit 2         # measures two repositories end to end
cloc-fusion scan                   # everything
```

What to check:

- `doctor` says *signed in as* your user;
- `list` shows every project you expect, plus personal repositories (`~USER/…`);
- `scan --limit 2` measures both with no ✗ lines; an empty repository shows as *(empty)*, not an
  error;
- optionally, the same numbers with `--engine api` and `--engine git`.

If something fails, the message names the call and the HTTP status. 401 means the token is wrong
or expired; 403, a missing permission; 404 on a project, that the token cannot see it.
