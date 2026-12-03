// Cookies, sessions and the guards routes use.
//
// Two kinds of session:
//   full - signed in with Google or an app password. Lasts 12 hours.
//   pin  - signed in with a PIN on an enrolled tablet. Lasts 30 minutes of
//          inactivity, is tied to that tablet, and cannot do admin work.
import { sha256, signToken, verifyToken } from './secrets.js';

export const FULL_TTL_MS = 12 * 60 * 60 * 1000;
export const PIN_TTL_MS = 30 * 60 * 1000;
export const DEVICE_TTL_MS = 365 * 24 * 60 * 60 * 1000;

export const COOKIE = { session: 'wh_session', device: 'wh_device', oauth: 'wh_oauth', viewAs: 'wh_viewas' };
export const VIEW_AS_TTL_MS = 30 * 60 * 1000;

export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const name = part.slice(0, eq).trim();
    if (!name || name in out) continue;
    try {
      out[name] = decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      // ignore a malformed cookie
    }
  }
  return out;
}

export function setCookie(res, config, name, value, maxAgeMs) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  parts.push(`Max-Age=${Math.floor(maxAgeMs / 1000)}`);
  if (config.cookieSecure) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

export function clearCookie(res, config, name) {
  setCookie(res, config, name, '', 0);
}

export function issueSession(res, config, user, kind, deviceId = null) {
  const ttl = kind === 'pin' ? PIN_TTL_MS : FULL_TTL_MS;
  const payload = { u: String(user.id), v: user.session_version, k: kind, d: deviceId === null ? null : String(deviceId), exp: Date.now() + ttl };
  setCookie(res, config, COOKIE.session, signToken(payload, config.sessionSecret), ttl);
  return payload;
}

// What the browser is allowed to know about a person.
export function publicUser(row) {
  return {
    id: String(row.id),
    displayName: row.display_name,
    authType: row.auth_type,
    email: row.email,
    username: row.username,
    roles: row.roles,
    department: row.department,
    active: row.active,
    hasPin: row.pin_hash != null,
    hasPassword: row.password_hash != null,
    mustChangePin: row.must_change_pin,
    mustChangePassword: row.must_change_password,
    pinLocked: row.pin_locked_until != null && new Date(row.pin_locked_until) > new Date(),
    passwordLocked: row.password_locked_until != null && new Date(row.password_locked_until) > new Date(),
    lastLoginAt: row.last_login_at,
    invitedAt: row.invited_at ?? null,
    inviteCount: row.invite_count ?? 0,
    createdAt: row.created_at,
  };
}

export function sessionMiddleware({ config, pool }) {
  return async function loadSession(req, res, next) {
    req.cookies = parseCookies(req.headers.cookie);
    req.user = null;
    req.session = null;
    req.device = null;

    const deviceToken = req.cookies[COOKIE.device];
    if (deviceToken) {
      const { rows } = await pool.query(
        'SELECT id, name FROM devices WHERE token_hash = $1 AND revoked_at IS NULL',
        [sha256(deviceToken)],
      );
      if (rows[0]) req.device = { id: String(rows[0].id), name: rows[0].name };
    }

    const session = verifyToken(req.cookies[COOKIE.session], config.sessionSecret);
    if (session) {
      const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [session.u]);
      const row = rows[0];
      const deviceOk = session.k === 'full' || (req.device && req.device.id === session.d);
      if (row && row.active && row.session_version === session.v && deviceOk) {
        req.user = publicUser(row);
        req.session = { kind: session.k, deviceId: session.d, expiresAt: session.exp };
        // Keep a tablet session alive while it is being used.
        if (session.k === 'pin' && session.exp - Date.now() < PIN_TTL_MS / 2) {
          const fresh = issueSession(res, config, row, 'pin', session.d);
          req.session.expiresAt = fresh.exp;
        }
        // View as: an admin on a full sign-in looks at the app as another person
        // would see it. It is a look only; every change is refused (see app.js).
        const view = verifyToken(req.cookies[COOKIE.viewAs], config.sessionSecret);
        if (view && view.a === req.user.id && session.k === 'full' && req.user.roles.includes('admin')) {
          const other = (await pool.query('SELECT * FROM users WHERE id = $1 AND active', [view.u])).rows[0];
          if (other) { req.viewAs = { admin: req.user, until: view.exp }; req.user = publicUser(other); }
        }
      }
    }
    next();
  };
}

// ---- guards ----

export function requireUser(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please sign in.' });
  next();
}

// Blocks everything except changing the credential while a temporary one is in use.
export function requireSettled(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please sign in.' });
  if (req.session.kind === 'pin' && req.user.mustChangePin) {
    return res.status(403).json({ error: 'Choose your own PIN first.', mustChangePin: true });
  }
  if (req.session.kind === 'full' && req.user.authType === 'local' && req.user.mustChangePassword) {
    return res.status(403).json({ error: 'Choose your own password first.', mustChangePassword: true });
  }
  next();
}

export function requireRole(...roles) {
  return function roleGuard(req, res, next) {
    requireSettled(req, res, () => {
      if (!req.user.roles.some((r) => roles.includes(r))) {
        return res.status(403).json({ error: 'You do not have permission to do that.' });
      }
      next();
    });
  };
}

// Admin work needs a full sign-in; a tablet PIN is not enough.
export function requireAdmin(req, res, next) {
  requireRole('admin')(req, res, () => {
    if (req.session.kind !== 'full') {
      return res.status(403).json({ error: 'Sign in with your password or Google account to manage this.' });
    }
    next();
  });
}
