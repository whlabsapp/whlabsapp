// Sends email from the lab's own Google Workspace mailbox (for example
// orders@whlabs.com) through the Gmail API. No password or key is stored: the
// app's service account signs a short-lived request, and Google Workspace has to
// have been told to accept it for sending mail (infra/enable-mail.sh explains the
// one-time setup). Until that is done, send() fails with a plain reason.
import { GoogleAuth } from 'google-auth-library';

const SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const line = (v) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim();
const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const word = (v) => (/^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, 'utf8').toString('base64')}?=`);

// The message as the mail system wants it.
export function buildMessage({ from, fromName, to, subject, text }) {
  const body = Buffer.from(String(text).replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
  return [
    `From: ${fromName ? `"${line(fromName).replace(/["\\]/g, '')}" ` : ''}<${line(from)}>`,
    `To: <${line(to)}>`,
    `Subject: ${word(line(subject))}`,
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', body,
  ].join('\r\n');
}

let cached = null; // { token, until }
async function mailboxToken(config) {
  if (cached && cached.until > Date.now() + 60000) return cached.token;
  const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });
  const client = await auth.getClient();
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: config.mail.account, sub: config.mail.sender, scope: SCOPE, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3000 };
  let signed;
  try {
    signed = (await client.request({ url: `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${encodeURIComponent(config.mail.account)}:signJwt`, method: 'POST', data: { payload: JSON.stringify(claims) } })).data.signedJwt;
  } catch (err) {
    throw new Error('Email is not set up yet: the app is not allowed to sign mail requests. Run infra/enable-mail.sh in Cloud Shell.', { cause: err });
  }
  const res = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signed }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error(`Email is not set up yet: Google Workspace has not authorised the app to send mail as ${config.mail.sender}. A Workspace super admin does this once in admin.google.com (see infra/enable-mail.sh).`);
  cached = { token: data.access_token, until: Date.now() + (data.expires_in || 3000) * 1000 };
  return cached.token;
}

export const mailConfigured = (config) => Boolean(config.mail.send || (config.mail.sender && config.mail.account));

export async function sendMail(config, { to, subject, text }) {
  const message = { from: config.mail.sender, fromName: 'W.H. Laboratories', to, subject, text };
  if (config.mail.send) return config.mail.send(message); // tests
  if (!mailConfigured(config)) throw new Error('Email is not set up yet (no sending address is configured).');
  const token = await mailboxToken(config);
  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ raw: b64url(buildMessage(message)) }) });
  if (!res.ok) {
    const detail = (await res.json().catch(() => null))?.error?.message || `Gmail answered ${res.status}`;
    throw new Error(/has not been used|is disabled/i.test(detail) ? 'Email is not set up yet: the Gmail API is not switched on for the project. Run infra/enable-mail.sh in Cloud Shell.' : `The email could not be sent: ${detail}`);
  }
}
