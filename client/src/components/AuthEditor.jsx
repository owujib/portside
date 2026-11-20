import React, { useState } from 'react';
import { resolveAuth } from '@shared/model.js';
import VarInput, { useVars } from './VarInput.jsx';
import { Select, Toggle } from './ui.jsx';
import { api } from '../api.js';
import { useStore } from '../store.js';

export const AUTH_LABELS = {
  inherit: 'Inherit auth from parent',
  noauth: 'No Auth',
  basic: 'Basic Auth',
  bearer: 'Bearer Token',
  apikey: 'API Key',
  jwt: 'JWT Bearer',
  digest: 'Digest Auth',
  oauth1: 'OAuth 1.0',
  oauth2: 'OAuth 2.0',
  awsv4: 'AWS Signature',
  hawk: 'Hawk Authentication',
};

const F = (key, label, opts = {}) => ({ key, label, ...opts });
const FIELDS = {
  basic: [F('username', 'Username'), F('password', 'Password', { secret: true })],
  bearer: [F('token', 'Token', { secret: true })],
  apikey: [F('key', 'Key'), F('value', 'Value', { secret: true }), F('in', 'Add to', { options: [{ value: 'header', label: 'Header' }, { value: 'query', label: 'Query Params' }] })],
  jwt: [
    F('algorithm', 'Algorithm', { options: ['HS256', 'HS384', 'HS512', 'RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512'] }),
    F('secret', 'Secret (HS*)', { secret: true }),
    F('isSecretBase64Encoded', 'Secret Base64 encoded', { bool: true }),
    F('privateKey', 'Private key PEM (RS/PS/ES)', { multiline: true }),
    F('payload', 'Payload (JSON)', { multiline: true, placeholder: '{"sub": "1234567890", "iat": 1516239022}' }),
    F('header', 'Extra JWT headers (JSON)', { multiline: true, placeholder: '{"kid": "key-1"}' }),
    F('addTokenTo', 'Add JWT token to', { options: [{ value: 'header', label: 'Request Header' }, { value: 'queryParam', label: 'Query Param' }] }),
    F('headerPrefix', 'Header prefix', { placeholder: 'Bearer' }),
    F('queryParamKey', 'Query param name', { placeholder: 'token' }),
  ],
  digest: [
    F('username', 'Username'),
    F('password', 'Password', { secret: true }),
    F('realm', 'Realm', { advanced: true, placeholder: 'from server challenge' }),
    F('nonce', 'Nonce', { advanced: true, placeholder: 'from server challenge' }),
    F('algorithm', 'Algorithm', { advanced: true, options: ['', 'MD5', 'MD5-sess', 'SHA-256', 'SHA-256-sess', 'SHA-512-256'] }),
    F('qop', 'qop', { advanced: true }),
    F('opaque', 'Opaque', { advanced: true }),
  ],
  oauth1: [
    F('signatureMethod', 'Signature Method', { options: ['HMAC-SHA1', 'HMAC-SHA256', 'HMAC-SHA512', 'RSA-SHA1', 'RSA-SHA256', 'RSA-SHA512', 'PLAINTEXT'] }),
    F('consumerKey', 'Consumer Key'),
    F('consumerSecret', 'Consumer Secret', { secret: true }),
    F('token', 'Access Token'),
    F('tokenSecret', 'Token Secret', { secret: true }),
    F('privateKey', 'Private key (RSA)', { multiline: true }),
    F('addParamsToHeader', 'Add params to header', { bool: true, default: true }),
    F('callback', 'Callback URL', { advanced: true }),
    F('verifier', 'Verifier', { advanced: true }),
    F('timestamp', 'Timestamp', { advanced: true }),
    F('nonce', 'Nonce', { advanced: true }),
    F('version', 'Version', { advanced: true, placeholder: '1.0' }),
    F('realm', 'Realm', { advanced: true }),
  ],
  awsv4: [
    F('accessKey', 'AccessKey'),
    F('secretKey', 'SecretKey', { secret: true }),
    F('region', 'AWS Region', { placeholder: 'us-east-1' }),
    F('service', 'Service Name', { placeholder: 'execute-api' }),
    F('sessionToken', 'Session Token', { secret: true, advanced: true }),
    F('addAuthDataToQuery', 'Add auth data to query', { bool: true, advanced: true }),
  ],
  hawk: [F('authId', 'Hawk Auth ID'), F('authKey', 'Hawk Auth Key', { secret: true }), F('algorithm', 'Algorithm', { options: ['sha256', 'sha1'] }), F('extraData', 'ext', { advanced: true }), F('nonce', 'Nonce', { advanced: true }), F('timestamp', 'Timestamp', { advanced: true })],
};

function Field({ f, value, onChange }) {
  if (f.options)
    return <Select value={value ?? (typeof f.options[0] === 'string' ? f.options[0] : f.options[0].value)} onChange={onChange} options={f.options} />;
  if (f.bool) return <Toggle checked={value ?? f.default ?? false} onChange={onChange} />;
  if (f.multiline) return <textarea className="input mono" rows={4} value={value || ''} placeholder={f.placeholder} onChange={(e) => onChange(e.target.value)} spellCheck={false} />;
  return <VarInput value={value ?? ''} placeholder={f.placeholder || f.label} onChange={onChange} />;
}

function FieldGrid({ fields, auth, set }) {
  const [adv, setAdv] = useState(false);
  const basic = fields.filter((f) => !f.advanced);
  const advanced = fields.filter((f) => f.advanced);
  return (
    <div className="auth-fields">
      {basic.map((f) => (
        <label key={f.key} className="form-row">
          <span>{f.label}</span>
          <Field f={f} value={auth[f.key]} onChange={(v) => set({ [f.key]: v })} />
        </label>
      ))}
      {advanced.length > 0 && (
        <>
          <button className="link-btn" onClick={() => setAdv(!adv)}>
            {adv ? 'Hide' : 'Show'} advanced configuration
          </button>
          {adv &&
            advanced.map((f) => (
              <label key={f.key} className="form-row">
                <span>{f.label}</span>
                <Field f={f} value={auth[f.key]} onChange={(v) => set({ [f.key]: v })} />
              </label>
            ))}
        </>
      )}
    </div>
  );
}

function OAuth2({ auth, set }) {
  const vars = useVars();
  const toast = useStore((s) => s.toast);
  const [busy, setBusy] = useState(false);
  const grant = auth.grant_type || 'authorization_code';
  const redirect = auth.redirect_uri || `${location.origin}/oauth/callback`;
  const r = (k) => vars.resolve(auth[k] || '');

  const finishToken = (tok) => {
    set({ accessToken: tok.access_token, refreshToken: tok.refresh_token || auth.refreshToken || '', tokenType: tok.token_type || '', expiresAt: tok.expires_in ? Date.now() + tok.expires_in * 1000 : null, idToken: tok.id_token || '' });
    toast('Access token received', 'success');
  };

  const getToken = async () => {
    setBusy(true);
    try {
      const base = {
        accessTokenUrl: r('accessTokenUrl'),
        clientId: r('clientId'),
        clientSecret: r('clientSecret'),
        scope: r('scope'),
        audience: r('audience'),
        resource: r('resource'),
        client_authentication: auth.client_authentication || 'header',
      };
      if (grant === 'client_credentials' || grant === 'password') {
        finishToken(await api.oauth2Token({ ...base, grant_type: grant, username: r('username'), password: r('password') }));
        return;
      }
      const pkce = grant === 'authorization_code_with_pkce' ? await api.pkce(auth.challengeAlgorithm === 'plain' ? 'plain' : 'S256') : null;
      const state = r('state') || Math.random().toString(36).slice(2);
      const u = new URL(r('authUrl'));
      u.searchParams.set('response_type', grant === 'implicit' ? 'token' : 'code');
      u.searchParams.set('client_id', base.clientId);
      u.searchParams.set('redirect_uri', redirect);
      if (base.scope) u.searchParams.set('scope', base.scope);
      u.searchParams.set('state', state);
      if (base.audience) u.searchParams.set('audience', base.audience);
      if (pkce) {
        u.searchParams.set('code_challenge', pkce.challenge);
        u.searchParams.set('code_challenge_method', auth.challengeAlgorithm === 'plain' ? 'plain' : 'S256');
      }
      const popup = window.open(u.href, 'dispatch-oauth', 'width=520,height=720');
      if (!popup) throw new Error('Popup blocked. Allow popups for this page.');
      const data = await new Promise((resolve, reject) => {
        const timer = setInterval(() => {
          if (popup.closed) {
            clearInterval(timer);
            window.removeEventListener('message', onMsg);
            reject(new Error('Authorization window was closed'));
          }
        }, 500);
        function onMsg(e) {
          if (e.origin !== location.origin || e.data?.type !== 'dispatch-oauth') return;
          clearInterval(timer);
          window.removeEventListener('message', onMsg);
          resolve(e.data);
        }
        window.addEventListener('message', onMsg);
      });
      const params = new URLSearchParams(grant === 'implicit' ? data.hash.slice(1) : data.search.slice(1));
      if (params.get('error')) throw new Error(params.get('error_description') || params.get('error'));
      if (params.get('state') && params.get('state') !== state) throw new Error('State mismatch');
      if (grant === 'implicit') return finishToken({ access_token: params.get('access_token'), token_type: params.get('token_type'), expires_in: Number(params.get('expires_in')) || null });
      finishToken(await api.oauth2Token({ ...base, grant_type: grant, code: params.get('code'), redirect_uri: redirect, code_verifier: pkce?.verifier }));
    } catch (e) {
      toast('OAuth 2.0: ' + e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const refresh = async () => {
    setBusy(true);
    try {
      finishToken(await api.oauth2Token({ grant_type: 'refresh_token', refreshToken: r('refreshToken'), accessTokenUrl: r('accessTokenUrl'), clientId: r('clientId'), clientSecret: r('clientSecret'), client_authentication: auth.client_authentication || 'header' }));
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const show = (k) =>
    ({
      authUrl: ['authorization_code', 'authorization_code_with_pkce', 'implicit'],
      redirect_uri: ['authorization_code', 'authorization_code_with_pkce', 'implicit'],
      accessTokenUrl: ['authorization_code', 'authorization_code_with_pkce', 'password', 'client_credentials'],
      clientSecret: ['authorization_code', 'authorization_code_with_pkce', 'password', 'client_credentials'],
      username: ['password'],
      password: ['password'],
      challengeAlgorithm: ['authorization_code_with_pkce'],
      autoFetch: ['password', 'client_credentials'],
    })[k]?.includes(grant) ?? true;

  const cfg = [
    F('grant_type', 'Grant type', {
      options: [
        { value: 'authorization_code', label: 'Authorization Code' },
        { value: 'authorization_code_with_pkce', label: 'Authorization Code (With PKCE)' },
        { value: 'implicit', label: 'Implicit' },
        { value: 'password', label: 'Password Credentials' },
        { value: 'client_credentials', label: 'Client Credentials' },
      ],
    }),
    F('redirect_uri', 'Callback URL', { placeholder: redirect }),
    F('authUrl', 'Auth URL'),
    F('accessTokenUrl', 'Access Token URL'),
    F('clientId', 'Client ID'),
    F('clientSecret', 'Client Secret'),
    F('username', 'Username'),
    F('password', 'Password'),
    F('challengeAlgorithm', 'Code Challenge Method', { options: ['S256', 'plain'] }),
    F('scope', 'Scope', { placeholder: 'e.g. read:org' }),
    F('state', 'State'),
    F('audience', 'Audience'),
    F('client_authentication', 'Client Authentication', { options: [{ value: 'header', label: 'Send as Basic Auth header' }, { value: 'body', label: 'Send client credentials in body' }] }),
    F('autoFetch', 'Auto-fetch token when empty', { bool: true }),
  ].filter((f) => show(f.key));

  return (
    <div className="auth-fields">
      <div className="section-title">Current Token</div>
      <label className="form-row">
        <span>Access Token</span>
        <VarInput value={auth.accessToken || ''} onChange={(v) => set({ accessToken: v })} placeholder="Access token" />
      </label>
      {auth.expiresAt && (
        <div className="hint form-row-hint">
          {auth.expiresAt > Date.now() ? `Expires ${new Date(auth.expiresAt).toLocaleString()}` : 'Token expired'}
        </div>
      )}
      <label className="form-row">
        <span>Header Prefix</span>
        <VarInput value={auth.headerPrefix ?? 'Bearer'} onChange={(v) => set({ headerPrefix: v })} />
      </label>
      <label className="form-row">
        <span>Add token to</span>
        <Select value={auth.addTokenTo || 'header'} onChange={(v) => set({ addTokenTo: v })} options={[{ value: 'header', label: 'Request Headers' }, { value: 'queryParams', label: 'Request URL' }]} />
      </label>
      <div className="section-title">Configure New Token</div>
      {cfg.map((f) => (
        <label key={f.key} className="form-row">
          <span>{f.label}</span>
          <Field f={f} value={auth[f.key]} onChange={(v) => set({ [f.key]: v })} />
        </label>
      ))}
      <div className="row gap">
        <button className="btn btn-primary" onClick={getToken} disabled={busy}>
          {busy ? 'Working…' : 'Get New Access Token'}
        </button>
        {auth.refreshToken && (
          <button className="btn" onClick={refresh} disabled={busy}>
            Refresh Token
          </button>
        )}
        {auth.accessToken && (
          <button className="btn" onClick={() => set({ accessToken: '', refreshToken: '', expiresAt: null })}>
            Clear Token
          </button>
        )}
      </div>
      {['authorization_code', 'authorization_code_with_pkce', 'implicit'].includes(grant) && (
        <div className="hint">
          Register <code>{redirect}</code> as a redirect URI with your provider.
        </div>
      )}
    </div>
  );
}

export default function AuthEditor({ auth = { type: 'inherit' }, onChange, chain = [], allowInherit = true }) {
  const set = (patch) => onChange({ ...auth, ...patch });
  const types = Object.keys(AUTH_LABELS).filter((t) => allowInherit || t !== 'inherit');
  const inherited = auth.type === 'inherit' ? resolveAuth(chain) : null;
  return (
    <div className="auth-editor">
      <div className="auth-left">
        <label className="form-col">
          <span className="label">Auth Type</span>
          <Select value={auth.type} onChange={(type) => onChange({ ...auth, type })} options={types.map((t) => ({ value: t, label: AUTH_LABELS[t] }))} />
        </label>
        <p className="hint">
          {auth.type === 'inherit'
            ? 'The authorization header will be automatically generated when you send the request, based on the parent folder or collection.'
            : auth.type === 'noauth'
              ? 'This request does not use any authorization.'
              : 'The authorization header will be automatically generated when you send the request. Use variables to keep secrets out of requests.'}
        </p>
      </div>
      <div className="auth-right">
        {auth.type === 'inherit' && (
          <div className="hint">
            {inherited?.source ? (
              <>
                This request is using <b>{AUTH_LABELS[inherited.auth.type]}</b> from <b>{inherited.source.name}</b>.
              </>
            ) : (
              'No auth configured on any parent. The request is sent without authorization.'
            )}
          </div>
        )}
        {FIELDS[auth.type] && <FieldGrid fields={FIELDS[auth.type]} auth={auth} set={set} />}
        {auth.type === 'oauth2' && <OAuth2 auth={auth} set={set} />}
      </div>
    </div>
  );
}
