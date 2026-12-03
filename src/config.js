// Reads settings from environment variables. Secrets arrive as env vars too
// (Cloud Run mounts them from Secret Manager); nothing secret lives in the repo.

function required(env, name) {
  const v = env[name];
  if (!v) throw new Error(`Missing required environment variable ${name}`);
  return v;
}

export function loadConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV || 'development';
  const sessionSecret = required(env, 'SESSION_SECRET');
  if (sessionSecret.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters');
  return {
    nodeEnv,
    port: Number(env.PORT || 8080),
    // Public address of the app, e.g. https://whlabsapp-xxxx.run.app. When unset
    // it is taken from each request (fine locally; set it in production).
    publicUrl: (env.PUBLIC_URL || '').replace(/\/+$/, ''),
    sessionSecret,
    cookieSecure: nodeEnv === 'production',
    db: {
      host: env.DB_HOST || 'localhost',
      port: Number(env.DB_PORT || 5432),
      database: env.DB_NAME || 'whlabsapp',
      user: env.DB_USER || 'whlabsapp',
      password: env.DB_PASSWORD || '',
      max: Number(env.DB_POOL_MAX || 8),
    },
    google: {
      clientId: env.GOOGLE_CLIENT_ID || '',
      clientSecret: env.GOOGLE_CLIENT_SECRET || '',
      hostedDomain: (env.GOOGLE_HOSTED_DOMAIN || 'whlabs.com').toLowerCase(),
    },
    // The first Google sign-in from this address becomes the first admin,
    // but only while no admin exists yet.
    bootstrapAdminEmail: (env.BOOTSTRAP_ADMIN_EMAIL || '').toLowerCase(),
    // Uploaded files: a bucket in production, or a folder for local runs.
    // The lab's DASHBOARD spreadsheet, mirrored until cutover. The ID is not a secret.
    sheets: { id: env.SYNC_SHEET_ID || '1GDhE5EZ2y8EgLbqxBmFcKlOYtokmCsp15QTTwY4Ib30', account: env.SERVICE_ACCOUNT_EMAIL || '' },
    // Invitations are sent from this mailbox by the app's service account (infra/enable-mail.sh).
    mail: { sender: (env.MAIL_SENDER || '').toLowerCase(), account: env.SERVICE_ACCOUNT_EMAIL || '' },
    pdf: {}, // tests put a stand-in converter here
    // Claude reads incoming requests. The key comes from Secret Manager; without it intake stays off.
    claude: { apiKey: env.ANTHROPIC_API_KEY || '', model: env.CLAUDE_MODEL || 'claude-sonnet-5-5' },
    files: { bucket: env.FILES_BUCKET || '', dir: env.FILES_DIR || '' },
  };
}
