/**
 * Every setting jukecord has, defined once: its environment variable, the group the panel shows it in, the kind of
 * value it holds, its default and limits, whether a change applies at once or after a restart, whether it is needed
 * before the database opens (bootstrap) or kept with the data (runtime), whether it is a secret, which services read
 * it, and its label and one-line explanation in English and Korean.
 *
 * src/config.ts reads every setting through this table (its names, defaults and limits); the settings page, the API's
 * answer and `jukecord settings` show it; the tests hold the examples, the guide's table and config.ts to it, so a
 * setting cannot be added in one place and forgotten in another. Nothing here needs Node: it is plain data and small
 * helpers.
 */

/**
 * What a setting holds, which says how its text is read and which control the panel gives it: free text, a secret
 * (never shown, only whether it is set), an address, a whole number, a duration ("60s", "5m"), a size ("2GiB"), yes or
 * no, one of a few words, a time of day ("04:30"), or a list of items.
 */
export type SettingKind =
  | 'text'
  | 'secret'
  | 'url'
  | 'integer'
  | 'duration'
  | 'size'
  | 'boolean'
  | 'choice'
  | 'time'
  | 'list';

/** The panel's groups, in the order the page shows them. */
export type GroupId =
  | 'server'
  | 'discord'
  | 'logins'
  | 'database'
  | 'cache'
  | 'authorities'
  | 'media'
  | 'backups'
  | 'logging'
  | 'services';

/** The services of a split jukecord a setting changes something in (one process is both). */
export type ServiceRole = 'core' | 'edge';

/** Words in each language the panel speaks. */
export interface Words {
  readonly en: string;
  readonly ko: string;
}

/** One setting. */
export interface SettingDefinition {
  /** The environment variable, which is also the setting's name everywhere (the API, the CLI, settings.json). */
  readonly name: string;
  readonly group: GroupId;
  /** The part of its group it belongs to, for a group in parts (the logins: Discord, SSO, the directory). */
  readonly part?: string;
  readonly kind: SettingKind;
  /** The default as the environment would hold it; null when there is none (the setting is off, or unset). */
  readonly default: string | null;
  /** What the default is when it is made from something else (the published port is the port), in words. */
  readonly defaultNote?: Words;
  /** The smallest and largest value, in the kind's own notation: "1", "5s", "64MiB". */
  readonly min?: string;
  readonly max?: string;
  /** The words of a choice, or the items a list may hold (a list without them takes any). */
  readonly choices?: readonly string[];
  /** For a list: what its items are written apart with (a DN has commas in it, so LDAP's groups take semicolons). */
  readonly separator?: string;
  /** The word that turns a duration or a time off ("0", "off"), when it can be. */
  readonly off?: string;
  /** For yes or no: the two words written for it, yes first (each setting kept its own: on/off, true/false). */
  readonly words?: readonly [string, string];
  /** The longest text it takes, in characters (a login key's words). */
  readonly maxLength?: number;
  /** The shortest text it takes, in characters (a secret shared between services). */
  readonly minLength?: number;
  /** Whether a change applies at once, or once jukecord restarts. */
  readonly applies: 'now' | 'restart';
  /**
   * bootstrap: needed before the database opens (kept in settings.json in the data folder); runtime: kept in the
   * database, shared by every service; environment: read from the environment only (the data folder itself).
   */
  readonly layer: 'bootstrap' | 'runtime' | 'environment';
  /** Never shown, never logged: only whether it is set. */
  readonly secret?: boolean;
  /**
   * Says where a saved secret goes (a directory's address, its encryption, its certificates, the account; a provider's
   * issuer and client), names a program or a file jukecord runs or reads, or turns off a guard jukecord keeps (the
   * refusal to fetch from private network addresses): kept in settings.json, which only the host's own process writes,
   * never in the database, whose rows another holder of its password could write (an edge, a copy from another
   * jukecord). In a split it comes from each service's environment, as settings.json's do.
   */
  readonly guarded?: boolean;
  /** Also read from the file <NAME>_FILE names (a Docker or Kubernetes secret). */
  readonly file?: boolean;
  /** The services it changes something in. */
  readonly roles: readonly ServiceRole[];
  /** Shown on the settings page; false for one that only says how jukecord was started (what restarts it). */
  readonly panel?: boolean;
  readonly label: Words;
  /** One line: what it is, and what its words mean when it has some. */
  readonly help: Words;
}

/** A group of the settings page, and its parts. */
export interface GroupDefinition {
  readonly id: GroupId;
  readonly label: Words;
  /** Parts shown and saved apart, each with its own test (the ways of logging in). */
  readonly parts?: readonly { readonly id: string; readonly label: Words }[];
}

export const GROUPS: readonly GroupDefinition[] = [
  { id: 'server', label: { en: 'Server and network', ko: '서버와 네트워크' } },
  { id: 'discord', label: { en: 'Discord', ko: '디스코드' } },
  {
    id: 'logins',
    label: { en: 'Logins', ko: '로그인' },
    parts: [
      { id: 'discord-login', label: { en: 'Discord login', ko: '디스코드 로그인' } },
      { id: 'sso', label: { en: 'SSO (OIDC)', ko: 'SSO(OIDC)' } },
      { id: 'directory', label: { en: 'Directory (LDAP, Active Directory)', ko: '디렉터리(LDAP, Active Directory)' } },
    ],
  },
  { id: 'database', label: { en: 'Database', ko: '데이터베이스' } },
  { id: 'cache', label: { en: 'Cache and bus', ko: '캐시와 버스' } },
  { id: 'authorities', label: { en: 'Certificate authorities', ko: '인증 기관' } },
  { id: 'media', label: { en: 'Media and limits', ko: '미디어와 제한' } },
  { id: 'backups', label: { en: 'Backups', ko: '백업' } },
  { id: 'logging', label: { en: 'Logging and monitoring', ko: '로그와 모니터링' } },
  { id: 'services', label: { en: 'Services', ko: '서비스' } },
];

// Both services: every process reads it (a split jukecord's core and edges, or the one process).
const BOTH: readonly ServiceRole[] = ['core', 'edge'];
// What the core alone does: Discord, the players, the media, the backups.
const CORE: readonly ServiceRole[] = ['core'];
// What the edges alone do: the panel, the API, the logins, the live connections.
const EDGE: readonly ServiceRole[] = ['edge'];

/** Every setting, group by group in the page's order. */
export const SETTINGS: readonly SettingDefinition[] = [
  // Server and network: where jukecord listens and how it is reached.
  {
    name: 'JUKECORD_HOST',
    group: 'server',
    kind: 'text',
    default: '127.0.0.1',
    applies: 'restart',
    layer: 'bootstrap',
    roles: BOTH,
    label: { en: 'Listen address', ko: '수신 주소' },
    help: {
      en: 'The address the panel and the API listen on; 0.0.0.0 is every network',
      ko: '패널과 API가 연결을 받는 주소. 0.0.0.0은 모든 네트워크',
    },
  },
  {
    name: 'JUKECORD_PORT',
    group: 'server',
    kind: 'integer',
    default: '8795',
    min: '1',
    max: '65535',
    applies: 'restart',
    layer: 'bootstrap',
    roles: BOTH,
    label: { en: 'Port', ko: '포트' },
    help: { en: 'The port the panel and the API listen on', ko: '패널과 API가 연결을 받는 포트' },
  },
  {
    name: 'JUKECORD_PUBLISHED_PORT',
    group: 'server',
    kind: 'integer',
    default: null,
    defaultNote: { en: 'the port', ko: '포트와 같음' },
    min: '1',
    max: '65535',
    applies: 'restart',
    layer: 'runtime',
    roles: EDGE,
    label: { en: 'Port on this machine', ko: '이 컴퓨터의 포트' },
    help: {
      en: 'The port links use to reach jukecord when there is no public address; Compose sets it to the one it publishes',
      ko: '공개 주소가 없을 때 링크에 쓰는 포트. Compose가 밖으로 연 포트로 정함',
    },
  },
  {
    name: 'JUKECORD_PUBLIC_URL',
    group: 'server',
    kind: 'url',
    default: null,
    applies: 'restart',
    layer: 'runtime',
    roles: BOTH,
    label: { en: 'Public address', ko: '공개 주소' },
    help: {
      en: 'The address people open the panel at from other machines; logins and links use it',
      ko: '다른 컴퓨터에서 패널을 여는 주소. 로그인과 링크가 이 주소를 씀',
    },
  },
  {
    name: 'JUKECORD_TRUST_PROXY',
    group: 'server',
    kind: 'text',
    default: 'false',
    applies: 'restart',
    layer: 'runtime',
    roles: EDGE,
    label: { en: 'Reverse proxy', ko: '리버스 프록시' },
    help: {
      en: 'How many reverse proxies stand in front of jukecord, or their addresses: jukecord reads each browser’s own address from what they pass on',
      ko: 'jukecord 앞에 있는 리버스 프록시의 수나 주소. 이 프록시가 넘겨주는 브라우저 주소를 씀',
    },
  },
  {
    name: 'JUKECORD_LIVE_MAX',
    group: 'server',
    kind: 'integer',
    default: '1000',
    min: '10',
    max: '100000',
    applies: 'now',
    layer: 'runtime',
    roles: EDGE,
    label: { en: 'Panels open at once', ko: '동시에 열린 패널' },
    help: {
      en: 'How many panels may be open at once; also ten for each login and twenty for each address',
      ko: '한 번에 열어 둘 수 있는 패널 수. 로그인마다 10개, 주소마다 20개까지',
    },
  },
  {
    name: 'JUKECORD_DATA_DIR',
    group: 'server',
    kind: 'text',
    default: './data',
    applies: 'restart',
    layer: 'environment',
    roles: BOTH,
    label: { en: 'Data folder', ko: '데이터 폴더' },
    help: {
      en: 'Where the database, the media cache, the logs, the backups and settings.json are',
      ko: '데이터베이스, 미디어 캐시, 로그, 백업, settings.json이 있는 폴더',
    },
  },
  {
    name: 'JUKECORD_SUPERVISOR',
    group: 'server',
    kind: 'choice',
    default: null,
    defaultNote: { en: 'found out at the start', ko: '시작할 때 알아냄' },
    choices: ['docker', 'kubernetes', 'systemd', 'launcher', 'none'],
    applies: 'restart',
    layer: 'environment',
    roles: BOTH,
    panel: false,
    label: { en: 'What starts jukecord again', ko: 'jukecord를 다시 띄우는 것' },
    help: {
      en: 'What starts jukecord again when it restarts itself: docker, kubernetes, systemd, launcher or none',
      ko: 'jukecord가 스스로 다시 시작할 때 다시 띄우는 것: docker, kubernetes, systemd, launcher, none',
    },
  },

  // Discord: the bot.
  {
    name: 'JUKECORD_DISCORD_TOKEN',
    group: 'discord',
    kind: 'secret',
    default: null,
    applies: 'restart',
    layer: 'runtime',
    secret: true,
    file: true,
    roles: CORE,
    label: { en: 'Bot token', ko: '봇 토큰' },
    help: {
      en: "The Discord bot's token; without it jukecord plays in browsers only",
      ko: '디스코드 봇의 토큰. 없으면 브라우저에서만 재생함',
    },
  },
  {
    name: 'JUKECORD_VOICE_IDLE',
    group: 'discord',
    kind: 'duration',
    default: '5m',
    min: '10s',
    max: '24h',
    off: '0',
    applies: 'now',
    layer: 'runtime',
    roles: CORE,
    label: { en: 'Leave voice when alone for', ko: '혼자 남은 봇이 나가기까지' },
    help: {
      en: 'How long the bot stays alone in a voice channel before it leaves; turned off, it stays',
      ko: '음성 채널에 혼자 남은 봇이 나가기까지 기다리는 시간. 끄면 나가지 않음',
    },
  },

  // Logins: logging in with Discord.
  {
    name: 'JUKECORD_DISCORD_CLIENT_ID',
    group: 'logins',
    part: 'discord-login',
    kind: 'text',
    default: null,
    applies: 'restart',
    layer: 'runtime',
    roles: EDGE,
    label: { en: 'Application ID', ko: '애플리케이션 ID' },
    help: {
      en: "The Discord application's ID, for logging in with Discord",
      ko: '디스코드 로그인에 쓰는 애플리케이션 ID',
    },
  },
  {
    name: 'JUKECORD_DISCORD_CLIENT_SECRET',
    group: 'logins',
    part: 'discord-login',
    kind: 'secret',
    default: null,
    applies: 'restart',
    layer: 'runtime',
    secret: true,
    file: true,
    roles: EDGE,
    label: { en: 'Client secret', ko: '클라이언트 시크릿' },
    help: {
      en: "The application's OAuth2 client secret, for logging in with Discord",
      ko: '디스코드 로그인에 쓰는 애플리케이션의 OAuth2 클라이언트 시크릿',
    },
  },

  // Logins: SSO through an OpenID Connect provider.
  {
    name: 'JUKECORD_OIDC_ISSUER',
    group: 'logins',
    part: 'sso',
    kind: 'url',
    default: null,
    applies: 'restart',
    layer: 'runtime',
    guarded: true,
    roles: EDGE,
    label: { en: 'Issuer', ko: '발급자 주소' },
    help: {
      en: "The identity provider's issuer address; SSO is on once it is set",
      ko: 'ID 공급자의 발급자(issuer) 주소. 이 주소가 있으면 SSO가 켜짐',
    },
  },
  {
    name: 'JUKECORD_OIDC_CLIENT_ID',
    group: 'logins',
    part: 'sso',
    kind: 'text',
    default: null,
    applies: 'restart',
    layer: 'runtime',
    guarded: true,
    roles: EDGE,
    label: { en: 'Client ID', ko: '클라이언트 ID' },
    help: { en: 'jukecord’s client ID at the provider', ko: '공급자에 등록한 jukecord 클라이언트의 ID' },
  },
  {
    name: 'JUKECORD_OIDC_CLIENT_SECRET',
    group: 'logins',
    part: 'sso',
    kind: 'secret',
    default: null,
    applies: 'restart',
    layer: 'runtime',
    secret: true,
    file: true,
    roles: EDGE,
    label: { en: 'Client secret', ko: '클라이언트 시크릿' },
    help: {
      en: "The client's secret; none for a public client, which proves itself with PKCE",
      ko: '클라이언트 시크릿. 공개 클라이언트는 시크릿 없이 PKCE로 확인함',
    },
  },
  {
    name: 'JUKECORD_OIDC_SCOPES',
    group: 'logins',
    part: 'sso',
    kind: 'list',
    default: 'openid profile',
    separator: ' ',
    applies: 'restart',
    layer: 'runtime',
    roles: EDGE,
    label: { en: 'Scopes', ko: '스코프' },
    help: { en: 'The scopes asked for; openid always, and first', ko: '요청하는 스코프. openid는 늘 맨 앞에 요청함' },
  },
  {
    name: 'JUKECORD_OIDC_GROUPS_CLAIM',
    group: 'logins',
    part: 'sso',
    kind: 'text',
    default: 'groups',
    applies: 'restart',
    layer: 'runtime',
    roles: EDGE,
    label: { en: 'Groups claim', ko: '그룹 클레임' },
    help: {
      en: 'Where the groups or roles are among the claims: a name, or a path like realm_access.roles',
      ko: '그룹이나 역할이 든 클레임. 이름이나 realm_access.roles 같은 경로',
    },
  },
  {
    name: 'JUKECORD_OIDC_ADMIN_GROUPS',
    group: 'logins',
    part: 'sso',
    kind: 'list',
    default: null,
    separator: ', ',
    applies: 'restart',
    layer: 'runtime',
    roles: EDGE,
    label: { en: 'Groups that manage', ko: '관리 그룹' },
    help: {
      en: 'Groups whose people may do what the host may; * is everyone the provider lets in',
      ko: '호스트와 같은 일을 할 수 있는 그룹. *는 공급자가 들여보내는 모든 사람',
    },
  },
  {
    name: 'JUKECORD_OIDC_CONTROL_GROUPS',
    group: 'logins',
    part: 'sso',
    kind: 'list',
    default: null,
    separator: ', ',
    applies: 'restart',
    layer: 'runtime',
    roles: EDGE,
    label: { en: 'Groups that control', ko: '조작 그룹' },
    help: { en: 'Groups whose people change the music in every server', ko: '모든 서버에서 음악을 바꿀 수 있는 그룹' },
  },
  {
    name: 'JUKECORD_OIDC_READ_GROUPS',
    group: 'logins',
    part: 'sso',
    kind: 'list',
    default: null,
    separator: ', ',
    applies: 'restart',
    layer: 'runtime',
    roles: EDGE,
    label: { en: 'Groups that view', ko: '보기 그룹' },
    help: { en: 'Groups whose people look and listen', ko: '보고 듣기만 하는 그룹' },
  },
  {
    name: 'JUKECORD_OIDC_LABEL',
    group: 'logins',
    part: 'sso',
    kind: 'text',
    default: null,
    defaultNote: { en: 'Log in with SSO', ko: 'SSO로 로그인' },
    maxLength: 40,
    applies: 'restart',
    layer: 'runtime',
    roles: EDGE,
    label: { en: 'Login button text', ko: '로그인 버튼 문구' },
    help: {
      en: 'What the login page’s button for SSO says, in your own words (“Log in with Keycloak”)',
      ko: '로그인 화면의 SSO 버튼에 보일 문구. 예: Keycloak으로 로그인',
    },
  },
  {
    name: 'JUKECORD_OIDC_DISCORD_CLAIM',
    group: 'logins',
    part: 'sso',
    kind: 'text',
    default: null,
    applies: 'restart',
    layer: 'runtime',
    roles: EDGE,
    label: { en: 'Discord ID claim', ko: '디스코드 ID 클레임' },
    help: {
      en: 'A claim with a Discord user ID: a login that has one is that Discord user',
      ko: '디스코드 사용자 ID가 든 클레임. 이 값이 있는 로그인은 그 디스코드 사용자로 들어감',
    },
  },

  // Logins: accounts of an LDAP directory or Active Directory.
  {
    name: 'JUKECORD_LDAP_URL',
    group: 'logins',
    part: 'directory',
    kind: 'url',
    default: null,
    applies: 'restart',
    layer: 'runtime',
    guarded: true,
    roles: EDGE,
    label: { en: 'Directory address', ko: '디렉터리 주소' },
    help: {
      en: "The directory's address, ldap:// or ldaps://; setting it turns directory logins on",
      ko: '디렉터리의 ldap:// 또는 ldaps:// 주소. 이 주소가 있으면 디렉터리 계정 로그인이 켜짐',
    },
  },
  {
    name: 'JUKECORD_LDAP_STARTTLS',
    group: 'logins',
    part: 'directory',
    kind: 'boolean',
    default: 'no',
    words: ['yes', 'no'],
    applies: 'restart',
    layer: 'runtime',
    guarded: true,
    roles: EDGE,
    label: { en: 'StartTLS', ko: 'StartTLS' },
    help: {
      en: 'Encrypts an ldap:// connection before anything is sent',
      ko: 'ldap:// 연결을 처음부터 암호화함',
    },
  },
  {
    name: 'JUKECORD_LDAP_CA_FILE',
    group: 'logins',
    part: 'directory',
    kind: 'text',
    default: null,
    // What the directory's connection trusts with none named: every connection's, the built-in authorities and
    // the host's own (JUKECORD_CA_FILE).
    defaultNote: { en: 'built-in and the host’s own', ko: '기본 인증 기관과 직접 더한 인증 기관' },
    applies: 'restart',
    layer: 'runtime',
    guarded: true,
    roles: EDGE,
    label: { en: 'CA certificates file', ko: 'CA 인증서 파일' },
    help: {
      en: "A PEM file of the authorities that signed the directory's certificate, used for it in place of every connection's",
      ko: '디렉터리 인증서를 확인할 인증 기관의 PEM 파일. 다른 연결이 쓰는 인증 기관 대신 이 파일을 씀',
    },
  },
  {
    name: 'JUKECORD_LDAP_BIND_DN',
    group: 'logins',
    part: 'directory',
    kind: 'text',
    default: null,
    defaultNote: { en: 'an anonymous search', ko: '익명 검색' },
    applies: 'restart',
    layer: 'runtime',
    guarded: true,
    roles: EDGE,
    label: { en: 'Service account', ko: '서비스 계정' },
    help: {
      en: 'The account that finds people: a DN, or name@domain for Active Directory',
      ko: '사람을 찾는 계정. DN이나 Active Directory의 이름@도메인',
    },
  },
  {
    name: 'JUKECORD_LDAP_BIND_PASSWORD',
    group: 'logins',
    part: 'directory',
    kind: 'secret',
    default: null,
    applies: 'restart',
    layer: 'runtime',
    secret: true,
    file: true,
    roles: EDGE,
    label: { en: 'Service account password', ko: '서비스 계정 비밀번호' },
    help: {
      en: 'Set together with the service account; neither when the directory is searched without logging in',
      ko: '서비스 계정과 함께 정함. 로그인 없이 검색하는 디렉터리면 둘 다 비워 둠',
    },
  },
  {
    name: 'JUKECORD_LDAP_BASE_DN',
    group: 'logins',
    part: 'directory',
    kind: 'text',
    default: null,
    applies: 'restart',
    layer: 'runtime',
    roles: EDGE,
    label: { en: 'Base DN', ko: '기준 DN' },
    help: { en: 'Where people are looked for', ko: '사람을 찾는 위치' },
  },
  {
    name: 'JUKECORD_LDAP_USER_FILTER',
    group: 'logins',
    part: 'directory',
    kind: 'text',
    default: '(uid={username})',
    applies: 'restart',
    layer: 'runtime',
    roles: EDGE,
    label: { en: 'User filter', ko: '사용자 필터' },
    help: {
      en: "The filter that finds one person, {username} where the name typed goes (Active Directory's: (sAMAccountName={username}))",
      ko: '한 사람을 찾는 필터. {username} 자리에 입력한 이름이 들어감(Active Directory는 (sAMAccountName={username}))',
    },
  },
  {
    name: 'JUKECORD_LDAP_GROUP_FILTER',
    group: 'logins',
    part: 'directory',
    kind: 'text',
    default: null,
    defaultNote: { en: 'memberOf', ko: 'memberOf' },
    applies: 'restart',
    layer: 'runtime',
    roles: EDGE,
    label: { en: 'Group filter', ko: '그룹 필터' },
    help: {
      en: "A filter that finds a person's groups, with {dn} or {username}, in place of their memberOf",
      ko: '사람의 그룹을 찾는 필터. {dn}이나 {username}을 쓰고, memberOf 대신 쓰임',
    },
  },
  {
    name: 'JUKECORD_LDAP_GROUP_BASE_DN',
    group: 'logins',
    part: 'directory',
    kind: 'text',
    default: null,
    defaultNote: { en: 'the base DN', ko: '기준 DN' },
    applies: 'restart',
    layer: 'runtime',
    roles: EDGE,
    label: { en: 'Group base DN', ko: '그룹 기준 DN' },
    help: { en: 'Where groups are looked for', ko: '그룹을 찾는 위치' },
  },
  {
    name: 'JUKECORD_LDAP_NESTED_GROUPS',
    group: 'logins',
    part: 'directory',
    kind: 'boolean',
    default: 'no',
    words: ['yes', 'no'],
    applies: 'restart',
    layer: 'runtime',
    roles: EDGE,
    label: { en: 'Nested groups', ko: '중첩 그룹' },
    help: {
      en: "Reads groups inside groups, by Active Directory's own rule",
      ko: 'Active Directory 방식으로 그룹 안의 그룹까지 읽음',
    },
  },
  {
    name: 'JUKECORD_LDAP_ADMIN_GROUPS',
    group: 'logins',
    part: 'directory',
    kind: 'list',
    default: null,
    separator: '; ',
    applies: 'restart',
    layer: 'runtime',
    roles: EDGE,
    label: { en: 'Groups that manage', ko: '관리 그룹' },
    help: {
      en: 'Groups (DNs or names) whose people may do what the host may; * is everyone the directory knows',
      ko: '호스트와 같은 일을 할 수 있는 그룹(DN이나 이름). *는 디렉터리의 모든 사람',
    },
  },
  {
    name: 'JUKECORD_LDAP_CONTROL_GROUPS',
    group: 'logins',
    part: 'directory',
    kind: 'list',
    default: null,
    separator: '; ',
    applies: 'restart',
    layer: 'runtime',
    roles: EDGE,
    label: { en: 'Groups that control', ko: '조작 그룹' },
    help: {
      en: 'Groups (DNs or names) whose people change the music in every server',
      ko: '모든 서버에서 음악을 바꿀 수 있는 그룹(DN이나 이름)',
    },
  },
  {
    name: 'JUKECORD_LDAP_READ_GROUPS',
    group: 'logins',
    part: 'directory',
    kind: 'list',
    default: null,
    separator: '; ',
    applies: 'restart',
    layer: 'runtime',
    roles: EDGE,
    label: { en: 'Groups that view', ko: '보기 그룹' },
    help: { en: 'Groups (DNs or names) whose people look and listen', ko: '보고 듣기만 하는 그룹(DN이나 이름)' },
  },
  {
    name: 'JUKECORD_LDAP_TIMEOUT',
    group: 'logins',
    part: 'directory',
    kind: 'duration',
    default: '10s',
    min: '1s',
    max: '60s',
    applies: 'restart',
    layer: 'runtime',
    roles: EDGE,
    label: { en: 'Time limit', ko: '제한 시간' },
    help: {
      en: 'How long connecting and each request after it may take',
      ko: '연결과 그 뒤의 요청마다 기다리는 가장 긴 시간',
    },
  },
  {
    name: 'JUKECORD_LDAP_LABEL',
    group: 'logins',
    part: 'directory',
    kind: 'text',
    default: null,
    defaultNote: { en: 'the panel’s own', ko: '패널의 기본 문구' },
    maxLength: 40,
    applies: 'restart',
    layer: 'runtime',
    roles: EDGE,
    label: { en: 'Login button text', ko: '로그인 버튼 문구' },
    help: {
      en: 'What the login page’s button for directory accounts says, in your own words',
      ko: '로그인 화면의 디렉터리 계정 버튼에 보일 문구',
    },
  },

  // Database: where jukecord keeps its data.
  {
    name: 'JUKECORD_DATABASE_URL',
    group: 'database',
    kind: 'url',
    default: 'sqlite:',
    applies: 'restart',
    layer: 'bootstrap',
    secret: true,
    file: true,
    roles: BOTH,
    label: { en: 'Database', ko: '데이터베이스' },
    help: {
      en: 'Where the data is: sqlite: (the data folder’s file), sqlite:/a/file.db, postgres://… or mysql://…',
      ko: '데이터가 있는 곳: sqlite:(데이터 폴더의 파일), sqlite:/경로/파일.db, postgres://…, mysql://…',
    },
  },
  {
    name: 'JUKECORD_DATABASE_POOL',
    group: 'database',
    kind: 'integer',
    default: '10',
    min: '1',
    max: '100',
    applies: 'restart',
    layer: 'bootstrap',
    roles: BOTH,
    label: { en: 'Database connections', ko: '최대 연결 수' },
    help: {
      en: 'How many connections jukecord opens to a database server at most; SQLite uses one',
      ko: '데이터베이스 서버에 여는 연결의 최대 수(SQLite는 하나)',
    },
  },

  // Cache and bus: where the services of a split jukecord talk, and the shared cache (Redis or Valkey).
  {
    name: 'JUKECORD_BUS_URL',
    group: 'cache',
    kind: 'url',
    default: null,
    applies: 'restart',
    layer: 'environment',
    secret: true,
    file: true,
    roles: BOTH,
    label: { en: 'Bus', ko: '버스' },
    help: {
      en: 'The Redis or Valkey server the services of a split jukecord talk through (redis://, rediss:// for TLS)',
      ko: '나눠 띄운 jukecord의 서비스들이 주고받는 Redis 또는 Valkey 서버(redis://, TLS는 rediss://)',
    },
  },
  {
    name: 'JUKECORD_CACHE_URL',
    group: 'cache',
    kind: 'url',
    default: 'memory',
    defaultNote: { en: 'memory; in a split, the bus’s server', ko: '메모리. 나눠 띄우면 버스의 서버' },
    applies: 'restart',
    layer: 'bootstrap',
    secret: true,
    file: true,
    roles: BOTH,
    label: { en: 'Shared cache', ko: '공유 캐시' },
    help: {
      en: 'Where the rates, logins and searches are kept between requests: in memory, or on a Redis or Valkey server',
      ko: '요청 사이에 속도 제한, 로그인, 검색 결과를 두는 곳: 메모리, 또는 Redis나 Valkey 서버',
    },
  },
  {
    name: 'JUKECORD_KEY_PREFIX',
    group: 'cache',
    kind: 'text',
    default: 'jukecord',
    maxLength: 64,
    applies: 'restart',
    layer: 'bootstrap',
    roles: BOTH,
    label: { en: 'Key prefix', ko: '키 접두어' },
    help: {
      en: 'Put before the name of every key and channel jukecord keeps on that server, so several jukecords can share one',
      ko: '그 서버에 두는 키와 채널 이름 앞에 붙는 말. 여러 jukecord가 서버 하나를 함께 쓸 수 있음',
    },
  },

  // The host's own certificate authorities: trusted by every connection jukecord makes over TLS (the database, the bus
  // and the cache, the identity provider, the directory) besides Node's own, from the start on (src/authorities.ts).
  // Needed before the database opens, so kept in settings.json; the page keeps a PEM pasted there as a file of the
  // data folder and points this at it.
  {
    name: 'JUKECORD_CA_FILE',
    group: 'authorities',
    kind: 'text',
    default: null,
    defaultNote: { en: 'built-in only', ko: '기본 인증 기관만' },
    applies: 'restart',
    layer: 'bootstrap',
    roles: BOTH,
    label: { en: 'Certificate authorities', ko: '인증 기관' },
    help: {
      en: 'A PEM file of certificate authorities every TLS connection trusts besides the built-in ones: the database, the bus and cache, the identity provider, the directory',
      ko: '모든 TLS 연결이 기본 인증 기관과 함께 믿는 인증 기관의 PEM 파일. 데이터베이스, 버스와 캐시, ID 공급자, 디렉터리에 씀',
    },
  },

  // Media and limits: what may be added, how tracks are fetched, and the outside services asked.
  {
    name: 'JUKECORD_QUEUE_MAX',
    group: 'media',
    kind: 'integer',
    default: '1000',
    min: '10',
    max: '100000',
    applies: 'now',
    layer: 'runtime',
    roles: CORE,
    label: { en: 'Longest queue', ko: '대기열 길이' },
    help: { en: "The most tracks a server's queue holds", ko: '한 서버의 대기열에 들어가는 곡의 최대 수' },
  },
  {
    name: 'JUKECORD_TRACK_MAX',
    group: 'media',
    kind: 'duration',
    default: '3h',
    min: '1m',
    max: '24h',
    applies: 'now',
    layer: 'runtime',
    roles: CORE,
    label: { en: 'Longest track', ko: '가장 긴 곡' },
    help: { en: 'The longest track that may be added', ko: '추가할 수 있는 곡의 최대 길이' },
  },
  {
    name: 'JUKECORD_REST_AFTER',
    group: 'media',
    kind: 'duration',
    default: '2m',
    min: '10s',
    max: '24h',
    off: '0',
    applies: 'now',
    layer: 'runtime',
    roles: CORE,
    label: { en: 'Pause when nobody listens for', ko: '아무도 안 들으면 멈추기까지' },
    help: {
      en: 'How long a server nobody hears plays on before it pauses; turned off, it plays on',
      ko: '아무도 듣지 않는 서버가 멈추기 전까지 재생하는 시간. 끄면 계속 재생',
    },
  },
  {
    name: 'JUKECORD_CACHE_MAX',
    group: 'media',
    kind: 'size',
    default: '2GiB',
    min: '64MiB',
    applies: 'now',
    layer: 'runtime',
    roles: CORE,
    label: { en: 'Media cache size', ko: '미디어 캐시 크기' },
    help: {
      en: 'The most the media cache holds; the tracks played longest ago go first',
      ko: '미디어 캐시의 최대 크기. 가장 오래전에 재생한 곡부터 지움',
    },
  },
  {
    name: 'JUKECORD_FETCH_TIMEOUT',
    group: 'media',
    kind: 'duration',
    default: '60s',
    min: '5s',
    max: '10m',
    applies: 'restart',
    layer: 'runtime',
    roles: CORE,
    label: { en: 'Time to get a track', ko: '곡을 받는 제한 시간' },
    help: { en: 'How long getting one track may take', ko: '곡 하나를 받는 데 기다리는 가장 긴 시간' },
  },
  {
    name: 'JUKECORD_PREFETCH',
    group: 'media',
    kind: 'integer',
    default: '2',
    min: '0',
    max: '5',
    applies: 'now',
    layer: 'runtime',
    roles: CORE,
    label: { en: 'Tracks fetched ahead', ko: '미리 받는 곡' },
    help: { en: 'How many of the next tracks are fetched ahead of time', ko: '다음 곡 가운데 미리 받아 두는 곡 수' },
  },
  {
    name: 'JUKECORD_ALLOW_PRIVATE_ADDRESSES',
    group: 'media',
    kind: 'boolean',
    default: 'false',
    words: ['true', 'false'],
    applies: 'restart',
    layer: 'runtime',
    // It turns off the guard that keeps the fetches of tracks off the private networks jukecord's machine reaches:
    // settings.json's alone (see guarded), never a row another holder of the database's password could write.
    guarded: true,
    roles: CORE,
    label: { en: 'Private network addresses', ko: '사설망 주소' },
    help: {
      en: 'Also fetches from addresses on private networks (a media server on the local network)',
      ko: '로컬 네트워크의 미디어 서버 같은 사설망 주소에서도 받음',
    },
  },
  {
    name: 'JUKECORD_YTDLP_COOKIES',
    group: 'media',
    kind: 'text',
    default: null,
    applies: 'restart',
    layer: 'runtime',
    guarded: true,
    roles: CORE,
    label: { en: 'Cookies file for yt-dlp', ko: 'yt-dlp 쿠키 파일' },
    help: {
      en: "A cookies file for YouTube's sign-in check; yt-dlp gets a copy of it",
      ko: 'YouTube의 로그인 확인에 쓰는 쿠키 파일. yt-dlp는 그 사본을 씀',
    },
  },
  {
    name: 'JUKECORD_YTDLP',
    group: 'media',
    kind: 'text',
    default: 'yt-dlp',
    applies: 'restart',
    layer: 'runtime',
    guarded: true,
    roles: CORE,
    label: { en: 'yt-dlp program', ko: 'yt-dlp 프로그램' },
    help: { en: 'The yt-dlp program jukecord runs', ko: 'jukecord가 실행하는 yt-dlp 프로그램' },
  },
  {
    name: 'JUKECORD_FFMPEG',
    group: 'media',
    kind: 'text',
    default: 'ffmpeg',
    applies: 'restart',
    layer: 'runtime',
    guarded: true,
    roles: CORE,
    label: { en: 'FFmpeg program', ko: 'FFmpeg 프로그램' },
    help: { en: 'The ffmpeg program jukecord runs', ko: 'jukecord가 실행하는 ffmpeg 프로그램' },
  },
  {
    name: 'JUKECORD_LYRICS',
    group: 'media',
    kind: 'boolean',
    default: 'on',
    words: ['on', 'off'],
    applies: 'now',
    layer: 'runtime',
    roles: CORE,
    label: { en: 'Lyrics', ko: '가사' },
    help: {
      en: 'Lyrics of the track playing, from LRCLIB; turned off, LRCLIB is asked nothing',
      ko: '재생 중인 곡의 가사를 LRCLIB에서 찾음. 끄면 LRCLIB에 아무것도 묻지 않음',
    },
  },
  {
    name: 'JUKECORD_LINK_SERVICES',
    group: 'media',
    kind: 'list',
    default: 'deezer, spotify, apple-music',
    choices: ['deezer', 'spotify', 'apple-music'],
    separator: ', ',
    off: 'none',
    applies: 'now',
    layer: 'runtime',
    roles: CORE,
    label: { en: 'Links read', ko: '읽는 링크' },
    help: {
      en: 'The music services whose links jukecord reads and finds on YouTube',
      ko: '링크를 읽어 YouTube에서 찾아 주는 음악 서비스',
    },
  },
  {
    name: 'JUKECORD_SPOTIFY_CLIENT_ID',
    group: 'media',
    kind: 'text',
    default: null,
    applies: 'now',
    layer: 'runtime',
    roles: CORE,
    label: { en: 'Spotify app', ko: 'Spotify 앱' },
    help: {
      en: 'Your own Spotify app’s client ID, for Spotify albums and playlists',
      ko: 'Spotify 앨범과 플레이리스트에 쓰는 내 Spotify 앱의 클라이언트 ID',
    },
  },
  {
    name: 'JUKECORD_SPOTIFY_CLIENT_SECRET',
    group: 'media',
    kind: 'secret',
    default: null,
    applies: 'now',
    layer: 'runtime',
    secret: true,
    file: true,
    roles: CORE,
    label: { en: 'Spotify app secret', ko: 'Spotify 앱 시크릿' },
    help: {
      en: 'Set together with the client ID: the two are one Spotify app’s',
      ko: '클라이언트 ID와 함께 정함. 둘 다 같은 Spotify 앱의 것',
    },
  },

  // Backups.
  {
    name: 'JUKECORD_BACKUP_AT',
    group: 'backups',
    kind: 'time',
    default: 'off',
    off: 'off',
    applies: 'now',
    layer: 'runtime',
    roles: CORE,
    label: { en: 'Daily backup at', ko: '매일 백업하는 시각' },
    help: {
      en: 'A backup of the database every day at this time, in jukecord’s time zone; turned off, none is made',
      ko: '매일 jukecord 시간대의 이 시각에 데이터베이스를 백업함. 끄면 백업하지 않음',
    },
  },
  {
    name: 'JUKECORD_BACKUP_KEEP',
    group: 'backups',
    kind: 'integer',
    default: '7',
    min: '1',
    max: '365',
    applies: 'now',
    layer: 'runtime',
    roles: CORE,
    label: { en: 'Backups kept', ko: '남기는 백업' },
    help: {
      en: 'How many backups the backups folder keeps; the oldest go first',
      ko: '백업 폴더에 남기는 백업 수. 넘치면 오래된 것부터 지움',
    },
  },

  // Logging and monitoring.
  {
    name: 'JUKECORD_LOG_LEVEL',
    group: 'logging',
    kind: 'choice',
    default: 'info',
    choices: ['debug', 'info', 'warn', 'error'],
    applies: 'now',
    layer: 'runtime',
    roles: BOTH,
    label: { en: 'Log level', ko: '로그 수준' },
    help: {
      en: 'How much the log keeps: every detail, the usual, or warnings and errors only',
      ko: '로그에 남길 만큼: 세부까지 모두, 보통, 또는 경고와 오류만',
    },
  },
  {
    name: 'JUKECORD_LOG_FORMAT',
    group: 'logging',
    kind: 'choice',
    default: 'text',
    choices: ['text', 'json'],
    applies: 'now',
    layer: 'runtime',
    roles: BOTH,
    label: { en: 'Console lines', ko: '콘솔 출력 형식' },
    help: {
      en: "The console's lines as text, or as JSON for a log shipper; the log files are JSON either way",
      ko: '콘솔 줄을 글로, 또는 로그 수집기에 맞춰 JSON으로 씀. 로그 파일은 늘 JSON',
    },
  },
  {
    name: 'JUKECORD_LOG_MAX',
    group: 'logging',
    kind: 'size',
    default: '5MiB',
    min: '64KiB',
    applies: 'now',
    layer: 'runtime',
    roles: BOTH,
    label: { en: 'Log file size', ko: '로그 파일 크기' },
    help: { en: 'The size at which a log file is put aside for a new one', ko: '로그 파일을 새로 시작하는 크기' },
  },
  {
    name: 'JUKECORD_LOG_FILES',
    group: 'logging',
    kind: 'integer',
    default: '5',
    min: '1',
    max: '50',
    applies: 'now',
    layer: 'runtime',
    roles: BOTH,
    label: { en: 'Log files kept', ko: '남기는 로그 파일' },
    help: { en: 'How many log files are kept, the current one included', ko: '지금 파일을 넣어 남기는 로그 파일 수' },
  },
  {
    name: 'JUKECORD_METRICS_TOKEN',
    group: 'logging',
    kind: 'secret',
    default: null,
    applies: 'now',
    layer: 'runtime',
    secret: true,
    file: true,
    roles: BOTH,
    label: { en: 'Metrics token', ko: '메트릭 토큰' },
    help: {
      en: 'A token that lets a scraper read /metrics from anywhere (Authorization: Bearer)',
      ko: '어디서든 /metrics를 읽게 해 주는 토큰(Authorization: Bearer)',
    },
  },

  // Services: the role of this process, and how a split jukecord's edges reach their core.
  {
    name: 'JUKECORD_ROLE',
    group: 'services',
    kind: 'choice',
    default: 'all',
    choices: ['all', 'core', 'edge'],
    applies: 'restart',
    layer: 'environment',
    roles: BOTH,
    label: { en: 'Role', ko: '역할' },
    help: {
      en: 'One process does everything; or a core (Discord, the players and the media) and edges (the panel and the API)',
      ko: '한 프로세스가 모두 맡거나, 디스코드·플레이어·미디어를 맡는 코어와 패널·API를 맡는 에지로 나눔',
    },
  },
  {
    name: 'JUKECORD_INTERNAL_PORT',
    group: 'services',
    kind: 'integer',
    default: '8796',
    min: '1',
    max: '65535',
    applies: 'restart',
    layer: 'environment',
    roles: CORE,
    label: { en: 'Internal port', ko: '내부 포트' },
    help: {
      en: "The core's port for its edges: the audio and the covers, for edges only",
      ko: '코어가 에지에만 여는 포트. 음원과 커버 이미지를 보냄',
    },
  },
  {
    name: 'JUKECORD_INTERNAL_SECRET',
    group: 'services',
    kind: 'secret',
    default: null,
    minLength: 32,
    applies: 'restart',
    layer: 'environment',
    secret: true,
    file: true,
    roles: BOTH,
    label: { en: 'Internal secret', ko: '내부 비밀 값' },
    help: {
      en: 'The secret the core and its edges share, 32 characters or more',
      ko: '코어와 에지가 함께 쓰는 32자 이상의 비밀 값',
    },
  },
  {
    name: 'JUKECORD_CORE_URL',
    group: 'services',
    kind: 'url',
    default: null,
    applies: 'restart',
    layer: 'environment',
    roles: EDGE,
    label: { en: "Core's address", ko: '코어 주소' },
    help: {
      en: "Where an edge reaches the core's internal port (http://core:8796)",
      ko: '에지가 코어의 내부 포트에 연결하는 주소(http://core:8796)',
    },
  },
];

/**
 * Variables of the deployment that jukecord itself does not read (Compose's published address and image): known, so
 * that passing them through from .env raises no "not a jukecord setting".
 */
export const DEPLOYMENT_VARIABLES: readonly string[] = ['JUKECORD_BIND', 'JUKECORD_IMAGE'];

/**
 * The jukecord command's own settings (src/cli/main.ts): where it connects, its token and its server. The same .env
 * holds them beside jukecord's, so jukecord knows them, and reads none of them.
 */
export const COMMAND_VARIABLES: readonly string[] = ['JUKECORD_URL', 'JUKECORD_TOKEN', 'JUKECORD_GUILD'];

// The table by name, for the lookups below.
const BY_NAME: ReadonlyMap<string, SettingDefinition> = new Map(SETTINGS.map((setting) => [setting.name, setting]));

/** A setting's definition by its name; a name that is not in the table is a mistake in jukecord's own code. */
export function definition(name: string): SettingDefinition {
  const found = BY_NAME.get(name);
  if (!found) throw new Error(`${name} is not in the settings table`);
  return found;
}

/** A setting's definition by its name, or null for a name that is no setting. */
export function findDefinition(name: string): SettingDefinition | null {
  return BY_NAME.get(name) ?? null;
}

/** Every variable jukecord knows: each setting, the _FILE twin of each read from a file, and the deployment's. */
export const KNOWN_VARIABLES: readonly string[] = [
  ...SETTINGS.flatMap((setting) => (setting.file ? [setting.name, `${setting.name}_FILE`] : [setting.name])),
  ...DEPLOYMENT_VARIABLES,
];

/** Where a saved value of a setting is kept: settings.json beside the data (bootstrap ones and secrets), or the database. */
export function storedIn(setting: SettingDefinition): 'file' | 'database' | 'nowhere' {
  if (setting.layer === 'environment') return 'nowhere';
  return setting.layer === 'bootstrap' || setting.secret || setting.guarded ? 'file' : 'database';
}

/** The settings of one group, in the table's order. */
export function settingsOf(group: GroupId): readonly SettingDefinition[] {
  return SETTINGS.filter((setting) => setting.group === group);
}
