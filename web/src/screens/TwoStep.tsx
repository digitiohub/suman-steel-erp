import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { Card, Centred, Field, Notice, Problem } from '../ui';

interface Setup {
  secret: string;
  otpauthUrl: string;
  qrSvg: string;
}

/** First login: scan the QR code, enter the first code, save the recovery codes. */
export function TotpSetupScreen({ onDone, onLogout }: { onDone: () => void; onLogout: () => void }) {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Setup>('POST', '/auth/totp/setup')
      .then(setSetup)
      .catch((err) => setProblem(err instanceof ApiError ? err.message : 'Something went wrong.'));
  }, []);

  async function confirm(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      const result = await api<{ recoveryCodes: string[] }>('POST', '/auth/totp/confirm', { code });
      setRecoveryCodes(result.recoveryCodes);
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }

  if (recoveryCodes) {
    return (
      <Centred>
        <Card title="Your recovery codes">
          <Notice>2-step verification is on.</Notice>
          <p>
            If you ever lose your phone, one of these codes lets you in instead. Each code works once. <strong>They are shown only now:</strong> print them or
            write them down and keep them somewhere safe, not on your phone.
          </p>
          <ol className="codes">
            {recoveryCodes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ol>
          <button className="primary" type="button" onClick={onDone}>
            I have saved my codes
          </button>
        </Card>
      </Centred>
    );
  }

  return (
    <Centred>
      <Card title="Set up 2-step verification">
        <p>
          Every login needs a 6-digit code from an authenticator app on your phone (for example Google Authenticator or Microsoft Authenticator). Install
          one, then scan this code with it.
        </p>
        {setup ? (
          <>
            <div className="qr" dangerouslySetInnerHTML={{ __html: setup.qrSvg }} />
            <p className="small muted">
              Cannot scan? Enter this key in the app by hand: <span className="secret">{setup.secret}</span>
            </p>
            <form onSubmit={confirm}>
              <Field label="Enter the 6-digit code the app shows now">
                <input type="text" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} required autoFocus />
              </Field>
              <Problem message={problem} />
              <div className="row">
                <button className="primary" type="submit" disabled={busy}>
                  Turn on 2-step verification
                </button>
                <button className="secondary" type="button" onClick={onLogout}>
                  Log out
                </button>
              </div>
            </form>
          </>
        ) : (
          <Problem message={problem} />
        )}
      </Card>
    </Centred>
  );
}

/** Every login after set-up: the code from the app, or a recovery code. */
export function EnterCodeScreen({ onVerified, onLogout }: { onVerified: () => void; onLogout: () => void }) {
  const [useRecovery, setUseRecovery] = useState(false);
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      await api('POST', useRecovery ? '/auth/recovery' : '/auth/totp/verify', { code });
      onVerified();
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Centred>
      <Card title={useRecovery ? 'Use a recovery code' : 'Enter your 2-step code'}>
        <form onSubmit={submit}>
          {useRecovery ? (
            <p>Enter one of the recovery codes you saved when you set up 2-step verification. Each code works once.</p>
          ) : (
            <p>Open the authenticator app on your phone and enter the 6-digit code it shows for SUMAN STEELS ERP.</p>
          )}
          <Field label={useRecovery ? 'Recovery code' : '6-digit code'}>
            <input
              type="text"
              inputMode={useRecovery ? 'text' : 'numeric'}
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder={useRecovery ? 'K7MP-3QRT-9XWA' : '123456'}
              required
              autoFocus
            />
          </Field>
          <Problem message={problem} />
          <div className="row">
            <button className="primary" type="submit" disabled={busy}>
              Continue
            </button>
            <button className="secondary" type="button" onClick={onLogout}>
              Log out
            </button>
          </div>
        </form>
        <p className="small" style={{ marginTop: '1rem' }}>
          {useRecovery ? (
            <button className="link-button" type="button" onClick={() => setUseRecovery(false)}>
              Back to the code from the app
            </button>
          ) : (
            <button className="link-button" type="button" onClick={() => setUseRecovery(true)}>
              Lost your phone? Use a recovery code
            </button>
          )}
        </p>
      </Card>
    </Centred>
  );
}
