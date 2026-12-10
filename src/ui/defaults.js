// The web app's starting settings when there is no configuration file yet: the configuration the
// team shared (engine, scan window, Fusion models and pricing, a GitHub connection signed in through
// the browser). Everything is editable on the page and saved to cloc-fusion.config.json.
export const UI_DEFAULTS = {
  "engine": "auto",
  "windowDays": 365,
  "concurrency": 8,
  "discoveryConcurrency": 8,
  "repoTimeoutMinutes": 30,
  "maxArchiveBytes": 4294967296,
  "includeArchived": true,
  "includeForks": false,
  "includeMerges": false,
  "maxFileBytes": 2097152,
  "countMinified": false,
  "locBasis": "code",
  "countCategories": [
    "code",
    "markup",
    "iac"
  ],
  "exclude": [],
  "include": [],
  "fusion": {
    "periodMonths": 12,
    "combine": "higher",
    "defaultScans": 1,
    "models": [
      {
        "id": "model-2",
        "name": "Opus 5.5",
        "creditsPer10k": 2
      },
      {
        "id": "model-1",
        "name": "Haiku 5.5",
        "creditsPer10k": 1.5
      },
      {
        "id": "mythos",
        "name": "Mythos",
        "creditsPer10k": 10
      },
      {
        "id": "gpt-6-astra",
        "name": "GPT-6 Astra",
        "creditsPer10k": 18
      }
    ],
    "defaultModel": "model-2",
    "offered": ["gpt-6-astra", "mythos"],
    "byFrequency": {},
    "byCriticality": {}
  },
  "totals": {
    "extraPercent": 20,
    "bundleCredits": 10000
  },
  "overrides": {},
  "connections": [
    {
      "provider": "github",
      "auth": {
        "method": "gh-cli"
      },
      "name": "github.com",
      "orgs": "all"
    }
  ]
};
