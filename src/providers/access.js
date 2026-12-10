// The access each platform's token needs, shown when a connection's platform is picked (web app,
// standalone page) and in the README. Everything is read-only: cloc-fusion never writes,
// comments or changes anything on a platform.
export const ACCESS = {
  github: {
    items: [
      { need: 'repo', why: 'read the files and commit history of private repositories (classic tokens have no narrower read-only scope; nothing is written)' },
      { need: 'read:org', why: 'list your organizations, private memberships included' },
    ],
    notes: [
      'Fine-grained token instead: Contents (Read) and Metadata (Read) on the repositories, for each organization it should cover.',
      'Organizations with SAML SSO: authorize the token for each one (token settings → Configure SSO).',
    ],
  },
  gitlab: {
    items: [
      { need: 'read_api', why: 'list your groups, projects and commits' },
      { need: 'read_repository', why: 'download each project’s code' },
    ],
    notes: ['Role Reporter or higher in the groups: a Guest cannot read the code of private projects.'],
  },
  azure: {
    items: [
      { need: 'Code (Read)', why: 'list repositories, in every project, and read their files and commits' },
      { need: 'User Profile (Read)', why: 'find your organizations', optional: 'or type the organization’s name in the connection' },
    ],
    notes: ['Organization: “All accessible organizations” to scan several; a token made for one organization works when that organization is named in the connection.'],
  },
  bitbucket: {
    items: [
      { need: 'read:repository:bitbucket', why: 'list repositories and read their files and commits' },
      { need: 'read:user:bitbucket', why: 'show which account is signed in, and find your own workspace' },
      { need: 'read:workspace:bitbucket', why: 'list all the workspaces you belong to', optional: 'without it, only your own workspace; type others by name' },
    ],
    notes: ['A workspace, project or repository access token instead: Repositories (Read).'],
  },
  'bitbucket-server': {
    items: [
      { need: 'Project read', why: 'list projects' },
      { need: 'Repository read', why: 'list repositories and read their files and commits' },
    ],
    notes: [],
  },
  generic: {
    items: [{ need: 'Read (clone) access', why: 'to every clone URL listed' }],
    notes: [],
  },
};

export const READ_ONLY = 'Read-only: cloc-fusion never writes, comments or changes anything.';
