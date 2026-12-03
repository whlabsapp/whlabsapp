// Manage users, tablets and the audit log. Admins only, full sign-in only.
import express from 'express';
import { audit } from '../audit.js';
import { sendMail } from '../mail.js';
import { withTransaction } from '../db.js';
import { generatePassword, generatePin, hashSecret, randomToken, sha256, signToken } from '../secrets.js';
import { COOKIE, DEVICE_TTL_MS, VIEW_AS_TTL_MS, clearCookie, publicUser, requireAdmin, setCookie } from '../session.js';

export const ROLES = ['admin', 'office', 'signatory', 'tech'];
export const DEPARTMENTS = ['NDE', 'Metallurgical', 'Mechanical', 'Chemical', 'Welding', 'Office'];

function cleanRoles(input) {
  if (!Array.isArray(input)) return null;
  const roles = [...new Set(input.map(String))];
  return roles.every((r) => ROLES.includes(r)) ? roles : null;
}

function cleanDepartment(input) {
  if (input === undefined || input === null || input === '') return null;
  return DEPARTMENTS.includes(String(input)) ? String(input) : undefined;
}

// An admin who can actually get in: Google, or an app account with a password.
const ABLE_ADMIN = "active AND 'admin' = ANY(roles) AND (auth_type = 'google' OR password_hash IS NOT NULL)";

export function adminRoutes({ config, pool }) {
  const router = express.Router();
  router.use('/api/admin', requireAdmin);

  router.get('/api/admin/options', (req, res) => {
    res.json({ roles: ROLES, departments: DEPARTMENTS, hostedDomain: config.google.hostedDomain });
  });

  // ---- users ----

  router.get('/api/admin/users', async (req, res) => {
    const { rows } = await pool.query('SELECT * FROM users ORDER BY active DESC, lower(display_name)');
    res.json({ users: rows.map(publicUser) });
  });

  router.post('/api/admin/users', async (req, res) => {
    const body = req.body || {};
    const displayName = String(body.displayName || '').trim();
    const authType = body.authType === 'google' ? 'google' : 'local';
    const roles = cleanRoles(body.roles);
    const department = cleanDepartment(body.department);
    if (displayName.length < 2 || displayName.length > 80) return res.status(400).json({ error: 'Enter the person\'s name.' });
    if (!roles || roles.length === 0) return res.status(400).json({ error: 'Pick at least one role.' });
    if (department === undefined) return res.status(400).json({ error: 'Pick a department from the list.' });

    let email = null;
    let username = null;
    if (authType === 'google') {
      email = String(body.email || '').trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+$/.test(email) || !email.endsWith(`@${config.google.hostedDomain}`)) {
        return res.status(400).json({ error: `Google sign-in needs an @${config.google.hostedDomain} address.` });
      }
    } else {
      username = String(body.username || '').trim().toLowerCase();
      if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
        return res.status(400).json({ error: 'A username is 3 to 32 letters, numbers, dots, dashes or underscores.' });
      }
    }
    const wantPin = body.withPin !== false && (authType === 'local' || body.withPin === true);
    const wantPassword = authType === 'local' && body.withPassword === true;
    if (authType === 'local' && !wantPin && !wantPassword) {
      return res.status(400).json({ error: 'An app account needs a PIN, a password, or both.' });
    }
    if (roles.includes('admin') && authType === 'local' && !wantPassword) {
      return res.status(400).json({ error: 'An admin app account needs a password; a PIN alone cannot do admin work.' });
    }

    const tempPin = wantPin ? generatePin() : null;
    const tempPassword = wantPassword ? generatePassword() : null;
    let row;
    try {
      row = (await pool.query(
        `INSERT INTO users (display_name, auth_type, email, username, roles, department,
           pin_hash, must_change_pin, password_hash, must_change_password, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
        [displayName, authType, email, username, roles, department,
          tempPin ? await hashSecret(tempPin) : null, Boolean(tempPin),
          tempPassword ? await hashSecret(tempPassword) : null, Boolean(tempPassword), req.user.id],
      )).rows[0];
    } catch (err) {
      if (err.code === '23505') {
        return res.status(409).json({ error: authType === 'google' ? 'That email is already added.' : 'That username is taken.' });
      }
      throw err;
    }
    await audit(pool, req, 'user.created', { entity: 'user', entityId: row.id, detail: { authType, roles, department } });
    const invite = body.invite === true && row.email ? await sendInvite(req, row) : null;
    // Temporary credentials are shown once here and never stored in readable form.
    res.status(201).json({ user: invite?.user || publicUser(row), tempPin, tempPassword, invite: invite && { sent: invite.sent, reason: invite.reason, message: invite.message } });
  });

  // ---- invitations ----
  // An invitation is an email saying the person has been added and how to sign
  // in. It carries no password or secret link: the person signs in with their own
  // Google account, so a forwarded or intercepted invitation opens nothing.
  const inviteText = (req, row) => {
    const url = config.publicUrl || `${req.protocol}://${req.get('host')}`;
    const access = [row.roles.join(', '), row.department].filter(Boolean).join(' · ');
    return {
      subject: 'You have been added to the W.H. Laboratories app',
      text: [
        `Hi ${row.display_name.split(/\s+/)[0]},`, '',
        `${req.user.displayName} has added you to the W.H. Laboratories app, where the lab's work is tracked.`, '',
        `Open it here: ${url}`,
        `Choose "Sign in with Google" and use your ${row.email} account. There is no new password to remember.`, '',
        `Your access: ${access}.`, '',
        'If you were not expecting this, reply to this email.',
      ].join('\n'),
    };
  };
  async function sendInvite(req, row) {
    const message = inviteText(req, row);
    try {
      await sendMail(config, { to: row.email, ...message });
    } catch (err) {
      // not sent: the admin gets the wording to pass on by hand
      return { sent: false, reason: err.message, message };
    }
    const updated = (await pool.query('UPDATE users SET invited_at = now(), invite_count = invite_count + 1 WHERE id = $1 RETURNING *', [row.id])).rows[0];
    await audit(pool, req, updated.invite_count > 1 ? 'user.invite_resent' : 'user.invited', { entity: 'user', entityId: row.id, detail: { to: row.email } });
    return { sent: true, user: publicUser(updated) };
  }

  router.post('/api/admin/users/:id/invite', async (req, res) => {
    if (!/^\d+$/.test(req.params.id)) return res.status(404).json({ error: 'No such person.' });
    const row = (await pool.query('SELECT * FROM users WHERE id = $1', [req.params.id])).rows[0];
    if (!row) return res.status(404).json({ error: 'No such person.' });
    if (!row.email) return res.status(400).json({ error: 'This person signs in with a username, so there is no address to send an invitation to. Give them their temporary PIN or password in person.' });
    if (!row.active) return res.status(400).json({ error: 'This person is turned off. Turn them on before inviting them.' });
    if (row.invited_at && Date.now() - new Date(row.invited_at).getTime() < 60000) return res.status(429).json({ error: 'An invitation was sent to this person less than a minute ago.' });
    const r = await sendInvite(req, row);
    res.json({ sent: r.sent, reason: r.reason, message: r.sent ? undefined : r.message, user: r.user || publicUser(row) });
  });

  router.patch('/api/admin/users/:id', async (req, res) => {
    const id = req.params.id;
    if (!/^\d+$/.test(id)) return res.status(404).json({ error: 'No such person.' });
    const body = req.body || {};
    const result = await withTransaction(pool, async (db) => {
      const row = (await db.query('SELECT * FROM users WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!row) return { status: 404, error: 'No such person.' };

      const next = { display_name: row.display_name, roles: row.roles, department: row.department, active: row.active };
      if (body.displayName !== undefined) {
        const name = String(body.displayName).trim();
        if (name.length < 2 || name.length > 80) return { status: 400, error: 'Enter the person\'s name.' };
        next.display_name = name;
      }
      if (body.roles !== undefined) {
        const roles = cleanRoles(body.roles);
        if (!roles || roles.length === 0) return { status: 400, error: 'Pick at least one role.' };
        next.roles = roles;
      }
      if (body.department !== undefined) {
        const department = cleanDepartment(body.department);
        if (department === undefined) return { status: 400, error: 'Pick a department from the list.' };
        next.department = department;
      }
      if (body.active !== undefined) next.active = Boolean(body.active);

      if (next.roles.includes('admin') && row.auth_type === 'local' && !row.password_hash) {
        return { status: 400, error: 'Give this account a password before making it an admin.' };
      }
      const wasAbleAdmin = row.active && row.roles.includes('admin') && (row.auth_type === 'google' || row.password_hash);
      const staysAbleAdmin = next.active && next.roles.includes('admin');
      if (wasAbleAdmin && !staysAbleAdmin) {
        const others = await db.query(`SELECT 1 FROM users WHERE ${ABLE_ADMIN} AND id <> $1 LIMIT 1`, [id]);
        if (others.rowCount === 0) return { status: 400, error: 'This is the only admin. Make someone else an admin first.' };
      }

      // Turning someone off, or changing what they may do, signs them out everywhere.
      const bump = next.active !== row.active || JSON.stringify(next.roles) !== JSON.stringify(row.roles);
      const updated = (await db.query(
        `UPDATE users SET display_name = $2, roles = $3, department = $4, active = $5,
           session_version = session_version + $6, updated_at = now() WHERE id = $1 RETURNING *`,
        [id, next.display_name, next.roles, next.department, next.active, bump ? 1 : 0],
      )).rows[0];
      await audit(db, req, 'user.updated', {
        entity: 'user', entityId: id,
        detail: { before: { roles: row.roles, department: row.department, active: row.active }, after: { roles: next.roles, department: next.department, active: next.active } },
      });
      return { user: publicUser(updated) };
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json(result);
  });

  router.post('/api/admin/users/:id/reset-pin', async (req, res) => {
    const id = req.params.id;
    if (!/^\d+$/.test(id)) return res.status(404).json({ error: 'No such person.' });
    const tempPin = generatePin();
    const row = (await pool.query(
      `UPDATE users SET pin_hash = $2, must_change_pin = true, failed_pin_count = 0, pin_locked_until = NULL,
         updated_at = now() WHERE id = $1 RETURNING *`,
      [id, await hashSecret(tempPin)],
    )).rows[0];
    if (!row) return res.status(404).json({ error: 'No such person.' });
    await audit(pool, req, 'user.pin_reset', { entity: 'user', entityId: id });
    res.json({ user: publicUser(row), tempPin });
  });

  router.post('/api/admin/users/:id/remove-pin', async (req, res) => {
    const id = req.params.id;
    if (!/^\d+$/.test(id)) return res.status(404).json({ error: 'No such person.' });
    const current = (await pool.query('SELECT * FROM users WHERE id = $1', [id])).rows[0];
    if (!current) return res.status(404).json({ error: 'No such person.' });
    if (current.auth_type === 'local' && !current.password_hash) {
      return res.status(400).json({ error: 'This account only has a PIN. Turn the account off instead.' });
    }
    const row = (await pool.query(
      `UPDATE users SET pin_hash = NULL, must_change_pin = false, failed_pin_count = 0, pin_locked_until = NULL,
         session_version = session_version + 1, updated_at = now() WHERE id = $1 RETURNING *`,
      [id],
    )).rows[0];
    await audit(pool, req, 'user.pin_removed', { entity: 'user', entityId: id });
    res.json({ user: publicUser(row) });
  });

  // View as: the admin sees the app as this person does, for 30 minutes or until
  // stopped. Nothing can be changed while it is on, so nothing is ever done in
  // another person's name.
  router.post('/api/admin/view-as/:id', async (req, res) => {
    if (!/^\d+$/.test(req.params.id)) return res.status(404).json({ error: 'No such person.' });
    const other = (await pool.query('SELECT id, display_name, active FROM users WHERE id = $1', [req.params.id])).rows[0];
    if (!other) return res.status(404).json({ error: 'No such person.' });
    if (String(other.id) === req.user.id) return res.status(400).json({ error: 'That is you.' });
    if (!other.active) return res.status(400).json({ error: 'This person is turned off and cannot sign in, so there is nothing to view.' });
    setCookie(res, config, COOKIE.viewAs, signToken({ a: req.user.id, u: String(other.id), exp: Date.now() + VIEW_AS_TTL_MS }, config.sessionSecret), VIEW_AS_TTL_MS);
    await audit(pool, req, 'admin.view_as_started', { entity: 'user', entityId: other.id, detail: { viewed: other.display_name } });
    res.json({ ok: true });
  });

  router.post('/api/admin/users/:id/reset-password', async (req, res) => {
    const id = req.params.id;
    if (!/^\d+$/.test(id)) return res.status(404).json({ error: 'No such person.' });
    const current = (await pool.query('SELECT auth_type FROM users WHERE id = $1', [id])).rows[0];
    if (!current) return res.status(404).json({ error: 'No such person.' });
    if (current.auth_type !== 'local') return res.status(400).json({ error: 'This person signs in with Google; there is no app password to reset.' });
    const tempPassword = generatePassword();
    const row = (await pool.query(
      `UPDATE users SET password_hash = $2, must_change_password = true, failed_password_count = 0,
         password_locked_until = NULL, session_version = session_version + 1, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [id, await hashSecret(tempPassword)],
    )).rows[0];
    await audit(pool, req, 'user.password_reset', { entity: 'user', entityId: id });
    res.json({ user: publicUser(row), tempPassword });
  });

  // ---- tablets ----

  router.get('/api/admin/devices', async (req, res) => {
    const { rows } = await pool.query(
      `SELECT d.id, d.name, d.enrolled_at, d.last_seen_at, d.revoked_at, u.display_name AS enrolled_by
       FROM devices d JOIN users u ON u.id = d.enrolled_by ORDER BY d.revoked_at IS NOT NULL, lower(d.name)`,
    );
    res.json({
      thisDeviceId: req.device?.id ?? null,
      devices: rows.map((r) => ({
        id: String(r.id), name: r.name, enrolledAt: r.enrolled_at, enrolledBy: r.enrolled_by,
        lastSeenAt: r.last_seen_at, revokedAt: r.revoked_at,
      })),
    });
  });

  // Enrols the browser the admin is using right now as a tablet.
  router.post('/api/admin/devices', async (req, res) => {
    const name = String(req.body?.name || '').trim();
    if (name.length < 2 || name.length > 60) return res.status(400).json({ error: 'Give the tablet a name, like "NDE tablet".' });
    if (req.device) return res.status(409).json({ error: `This device is already set up as "${req.device.name}".` });
    const token = randomToken(32);
    const row = (await pool.query(
      'INSERT INTO devices (name, token_hash, enrolled_by) VALUES ($1, $2, $3) RETURNING id, name',
      [name, sha256(token), req.user.id],
    )).rows[0];
    setCookie(res, config, COOKIE.device, token, DEVICE_TTL_MS);
    await audit(pool, req, 'device.enrolled', { entity: 'device', entityId: row.id, detail: { name } });
    res.status(201).json({ device: { id: String(row.id), name: row.name } });
  });

  router.post('/api/admin/devices/:id/revoke', async (req, res) => {
    const id = req.params.id;
    if (!/^\d+$/.test(id)) return res.status(404).json({ error: 'No such tablet.' });
    const row = (await pool.query(
      'UPDATE devices SET revoked_at = now(), revoked_by = $2 WHERE id = $1 AND revoked_at IS NULL RETURNING id, name',
      [id, req.user.id],
    )).rows[0];
    if (!row) return res.status(404).json({ error: 'No such tablet, or it is already removed.' });
    if (req.device && req.device.id === String(row.id)) clearCookie(res, config, COOKIE.device);
    await audit(pool, req, 'device.revoked', { entity: 'device', entityId: id, detail: { name: row.name } });
    res.json({ ok: true });
  });

  // ---- audit log ----

  router.get('/api/admin/audit', async (req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
    const { rows } = await pool.query(
      `SELECT a.id, a.at, a.action, a.entity, a.entity_id, a.detail, u.display_name AS user_name, d.name AS device_name
       FROM audit_log a LEFT JOIN users u ON u.id = a.user_id LEFT JOIN devices d ON d.id = a.device_id
       ORDER BY a.id DESC LIMIT $1`,
      [limit],
    );
    res.json({
      entries: rows.map((r) => ({
        id: String(r.id), at: r.at, action: r.action, entity: r.entity, entityId: r.entity_id,
        detail: r.detail, userName: r.user_name, deviceName: r.device_name,
      })),
    });
  });

  return router;
}
