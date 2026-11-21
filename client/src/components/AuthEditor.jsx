import React, { useState } from 'react';
import { resolveAuth } from '@shared/model.js';
import VarInput, { useVars } from './VarInput.jsx';
import { Select, Toggle, IconButton } from './ui.jsx';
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
  ntlm: 'NTLM Authentication',
  edgegrid: 'Akamai EdgeGrid',
  asap: 'ASAP (Atlassian)',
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
    F('privateKey', 'Private key PEM (RS/PS/ES)', { multiline: true, secret: true }),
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
    F('privateKey', 'Private key (RSA)', { multiline: true, secret: true }),
    F('addParamsToHeader', 'Add params to header', { bool: true, default: true }),
    F('callback', 'Callback URL', { advanced: true }),
    F('verifier', 'Verifier', { advanced: true }),
    F('timestamp', 'Timestamp', { advanced: true }),
    F('nonce', 'Nonce', { advanced: true }),
    F('version', 'Version', { advanced: true, placeholder: '1.0' }),
    F('realm', 'Realm', { advanced: true }),
  ],
  awsv4: [
    F('accessKey', 'AccessKey', { secret: true }),
    F('secretKey', 'SecretKey', { secret: true }),
    F('region', 'AWS Region', { placeholder: 'us-east-1' }),
    F('service', 'Service Name', { placeholder: 'execute-api' }),
    F('sessionToken', 'Session Token', { secret: true, advanced: true }),
    F('addAuthDataToQuery', 'Add auth data to query', { bool: true, advanced: true }),
  ],
  hawk: [
    F('authId', 'Hawk Auth ID'),
    F('authKey', 'Hawk Auth Key', { secret: true }),
    F('algorithm', 'Algorithm', { options: ['sha256', 'sha1'] }),
    F('user', 'User', { advanced: true }),
    F('nonce', 'Nonce', { advanced: true }),
    F('extraData', 'ext', { advanced: true }),
    F('app', 'app', { advanced: true }),
    F('delegation', 'dlg', { advanced: true }),
    F('timestamp', 'Timestamp', { advanced: true }),
    F('includePayloadHash', 'Include payload hash', { bool: true, advanced: true }),
  ],
  ntlm: [
    F('username', 'Username', { placeholder: 'user, DOMAIN\\user or user@domain' }),
    F('password', 'Password', { secret: true }),
    F('domain', 'Domain', { advanced: true }),
    F('workstation', 'Workstation', { advanced: true }),
  ],
  edgegrid: [
    F('accessToken', 'Access Token', { secret: true }),
    F('clientToken', 'Client Token', { secret: true }),
    F('clientSecret', 'Client Secret', { secret: true }),
    F('nonce', 'Nonce', { advanced: true, placeholder: 'random per request' }),
    F('timestamp', 'Timestamp', { advanced: true, placeholder: 'current time, e.g. 20260101T00:00:00+0000' }),
    F('headersToSign', 'Headers to Sign', { advanced: true, placeholder: 'comma separated, e.g. X-Custom' }),
    F('maxBodySize', 'Max body size (bytes)', { advanced: true, placeholder: '131072' }),
  ],
  asap: [
    F('alg', 'Algorithm', { options: ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512'] }),
    F('iss', 'Issuer'),
    F('aud', 'Audience'),
    F('kid', 'Key ID'),
    F('privateKey', 'Private key PEM', { multiline: true, secret: true, placeholder: '-----BEGIN PRIVATE KEY-----' }),
    F('sub', 'Subject', { advanced: true, placeholder: 'defaults to the issuer' }),
    F('claims', 'Additional claims (JSON)', { advanced: true, multiline: true, placeholder: '{"scope": "read"}' }),
    F('exp', 'Expiry (seconds)', { advanced: true, placeholder: '3600' }),
  ],
};

/** Secret fields are masked until revealed; values can still use {{variables}}. */
function SecretInput({ value, onChange, placeholder, multiline }) {
  const [show, setShow] = useState(false);
  return (
    <div className={`secret-input ${multiline ? 'multi' : ''}`}>
      {multiline && !show ? (
        <div className="secret-mask" onClick={() => setShow(true)} title="Click to show">
          {value ? '•'.repeat(Math.min(32, String(value).length)) + (String(value).length > 32 ? ' …' : '') : <span className="hint">{placeholder}</span>}
        </div>
      ) : multiline ? (
        <textarea className="input mono" rows={4} value={value || ''} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} spellCheck={false} autoFocus />
      ) : (
        <VarInput value={value ?? ''} type={show ? 'text' : 'password'} placeholder={placeholder} onChange={onChange} />
      )}
      <IconButton icon={show ? 'eyeOff' : 'eye'} title={show ? 'Hide' : 'Show'} onClick={() => setShow(!show)} />
    </div>
  );
}

function Field({ f, value, onChange }) {
  if (f.options)
    return <Select value={value ?? (typeof f.options[0] === 'string' ? f.options[0] : f.options[0].value)} onChange={onChange} options={f.options} />;
  if (f.bool) return <Toggle checked={value ?? f.default ?? false} onChange={onChange} />;
  if (f.secret) return <SecretInput value={value} onChange={onChange} placeholder={f.placeholder || f.label} multiline={f.multiline} />;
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

/** OAuth 2.0 token list: tokens are kept per auth config on this device and never exported. */
function TokenManager({ auth, set, onUse, onClose }) {
  const tokens = auth.tokens || [];
  const expired = tokens.filter((t) => t.expiresAt && t.expiresAt < Date.now());
  const [open, setOpen] = useState(null);
  const remove = (ids) => {
    const left = tokens.filter((t) => !ids.includes(t.id));
    set({ tokens: left, ...(ids.includes(auth.currentTokenId) ? { currentTokenId: null } : {}) });
  };
  return (
    <div className="token-manager">
      <div className="row gap">
        <b>Manage access tokens</b>
        <span className="hint small">{tokens.length} saved · kept on this device, never exported</span>
        <div className="spacer" />
        <button className="btn btn-sm btn-secondary" disabled={!expired.length} onClick={() => remove(expired.map((t) => t.id))}>
          Delete expired ({expired.length})
        </button>
        <button className="btn btn-sm btn-secondary" disabled={!tokens.length} onClick={() => remove(tokens.map((t) => t.id))}>
          Delete all
        </button>
        <button className="btn btn-sm" onClick={onClose}>
          Close
        </button>
      </div>
      {tokens.length === 0 && <div className="hint">No tokens yet. Use Get New Access Token below.</div>}
      {tokens.map((t) => {
        const isExpired = t.expiresAt && t.expiresAt < Date.now();
        return (
          <div key={t.id} className={`token-row ${t.id === auth.currentTokenId ? 'current' : ''}`}>
            <div className="row gap">
              <button className="link-btn token-name" onClick={() => setOpen(open === t.id ? null : t.id)}>
                {t.name}
              </button>
              {t.id === auth.currentTokenId && <span className="var-note">in use</span>}
              {isExpired && <span className="var-note warn">expired</span>}
              <span className="hint small">{t.expiresAt ? (isExpired ? 'expired ' : 'expires ') + new Date(t.expiresAt).toLocaleString() : 'no expiry given'}</span>
              <div className="spacer" />
              <button className="btn btn-sm btn-secondary" onClick={() => onUse(t)}>
                Use token
              </button>
              <IconButton icon="trash" title="Delete token" onClick={() => remove([t.id])} />
            </div>
            {open === t.id && (
              <dl className="token-details">
                <dt>Token type</dt>
                <dd>{t.tokenType || '—'}</dd>
                <dt>Scope</dt>
                <dd>{t.scope || '—'}</dd>
                <dt>Received</dt>
                <dd>{new Date(t.createdAt).toLocaleString()}</dd>
                <dt>Access token</dt>
                <dd className="mono">
                  {String(t.accessToken).slice(0, 12)}… ({String(t.accessToken).length} characters)
                </dd>
                <dt>Refresh token</dt>
                <dd>{t.refreshToken ? 'yes' : 'no'}</dd>
                <dt>ID token</dt>
                <dd>{t.idToken ? 'yes' : 'no'}</dd>
              </dl>
            )}
          </div>
        );
      })}
    </div>
  );
}

function OAuth2({ auth, set }) {
  const vars = useVars();
  const toast = useStore((s) => s.toast);
  const [busy, setBusy] = useState(false);
  const [manage, setManage] = useState(false);
  const grant = auth.grant_type || 'authorization_code';
  const redirect = auth.redirect_uri || `${location.origin}/oauth/callback`;
  const r = (k) => vars.resolve(auth[k] || '');

  // Every token received is kept in the token list (stays on this device; never exported) and becomes current.
  const finishToken = (tok, refreshedId) => {
    const entry = {
      id: refreshedId || Math.random().toString(36).slice(2),
      name: auth.tokenName || 'Token ' + new Date().toLocaleString(),
      accessToken: tok.access_token,
      refreshToken: tok.refresh_token || auth.refreshToken || '',
      tokenType: tok.token_type || '',
      idToken: tok.id_token || '',
      scope: tok.scope || r('scope'),
      expiresAt: tok.expires_in ? Date.now() + tok.expires_in * 1000 : null,
      createdAt: Date.now(),
    };
    if (refreshedId) entry.name = (auth.tokens || []).find((t) => t.id === refreshedId)?.name || entry.name;
    const tokens = [entry, ...(auth.tokens || []).filter((t) => t.id !== entry.id)].slice(0, 20);
    set({ accessToken: entry.accessToken, refreshToken: entry.refreshToken, tokenType: entry.tokenType, expiresAt: entry.expiresAt, idToken: entry.idToken, currentTokenId: entry.id, tokens });
    toast(refreshedId ? 'Access token refreshed' : 'Access token received', 'success');
  };
  const useToken = (t) => set({ accessToken: t.accessToken, refreshToken: t.refreshToken || '', tokenType: t.tokenType || '', expiresAt: t.expiresAt || null, idToken: t.idToken || '', currentTokenId: t.id });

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
      finishToken(await api.oauth2Token({ grant_type: 'refresh_token', refreshToken: auth.refreshToken, accessTokenUrl: r('accessTokenUrl'), clientId: r('clientId'), clientSecret: r('clientSecret'), client_authentication: auth.client_authentication || 'header' }), auth.currentTokenId);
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
    F('tokenName', 'Token Name', { placeholder: 'e.g. Staging admin' }),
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
    F('clientSecret', 'Client Secret', { secret: true }),
    F('username', 'Username'),
    F('password', 'Password', { secret: true }),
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
      {(auth.tokens || []).length > 0 && (
        <label className="form-row">
          <span>Token</span>
          <Select
            value={auth.currentTokenId && auth.tokens.some((t) => t.id === auth.currentTokenId) ? auth.currentTokenId : ''}
            onChange={(id) => (id === '__manage' ? setManage(true) : id ? useToken(auth.tokens.find((t) => t.id === id)) : null)}
            options={[
              { value: '', label: auth.accessToken ? 'Custom token' : 'Select a token' },
              { divider: true },
              ...auth.tokens.map((t) => ({ value: t.id, label: t.name + (t.expiresAt && t.expiresAt < Date.now() ? ' (expired)' : '') })),
              { divider: true },
              { value: '__manage', label: 'Manage tokens…' },
            ]}
          />
        </label>
      )}
      <label className="form-row">
        <span>Access Token</span>
        <SecretInput value={auth.accessToken || ''} onChange={(v) => set({ accessToken: v, currentTokenId: null })} placeholder="Access token" />
      </label>
      {auth.expiresAt && (
        <div className={`hint form-row-hint ${auth.expiresAt > Date.now() ? '' : 'warn-text'}`}>
          {auth.expiresAt > Date.now()
            ? `Expires ${new Date(auth.expiresAt).toLocaleString()}`
            : `Expired ${new Date(auth.expiresAt).toLocaleString()}${auth.refreshToken && auth.autoRefresh !== false ? ': it will be refreshed on the next send' : ''}`}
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
      <label className="form-row">
        <span>Auto-refresh token</span>
        <Toggle checked={auth.autoRefresh !== false} onChange={(v) => set({ autoRefresh: v })} />
      </label>
      <div className="hint form-row-hint">When the token has expired and a refresh token is available, it is refreshed before the request is sent.</div>
      {manage && <TokenManager auth={auth} set={set} onUse={useToken} onClose={() => setManage(false)} />}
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
          <button className="btn" onClick={() => set({ accessToken: '', refreshToken: '', expiresAt: null, idToken: '', currentTokenId: null })}>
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
  const openSource = (colId, nodeId) => {
    const st = useStore.getState();
    if (!colId) return;
    st.openItem(colId, nodeId);
    st.setTabUi(useStore.getState().activeTabId, { tab: 'auth' });
  };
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
              ? allowInherit
                ? 'This request does not use any authorization.'
                : 'No authorization: requests that inherit from here are sent without it.'
              : 'The authorization header will be automatically generated when you send the request. Use variables to keep secrets out of requests.'}
        </p>
      </div>
      <div className="auth-right">
        {auth.type === 'inherit' && (
          <div className="hint">
            {inherited?.source ? (
              <>
                This request is using <b>{AUTH_LABELS[inherited.auth.type] || inherited.auth.type}</b> from{' '}
                <button className="link-btn" title="Open its Authorization settings" onClick={() => openSource(chain[0]?.id, inherited.source.id)}>
                  {inherited.source.name}
                </button>
                .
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
