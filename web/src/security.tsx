import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { api, apiUrl } from './api';
import type { SecurityEvent, User } from './types';
import { Actions, CodeField, date, ErrorText, Field, Form, label, Loading, Notice, Table, useAction, useData, value } from './ui';

type Setup = { secret: string; qr?: string };

export function AccountSecurity({ user, refresh }: { user: User; refresh: () => void }) {
  const location = useLocation();
  const requested = location.state?.returnTo;
  const returnTo = typeof requested === 'string' && requested.startsWith('/rooms/') && !requested.includes('\\') ? requested : '/rooms';
  const [setup, setSetup] = useState<Setup>();
  const [turningOff, setTurningOff] = useState(false);
  const [changed, setChanged] = useState<boolean>();
  const action = useAction();
  const enabled = changed ?? user.twoStep;

  function saved(enabled: boolean) {
    setChanged(enabled);
    setSetup(undefined);
    setTurningOff(false);
    refresh();
  }

  return <section className="settings-stack">
    <div>
      <Link className="breadcrumb" to={returnTo}>{returnTo === '/rooms' ? '← Data rooms' : '← Back to room'}</Link>
      <h1>Security</h1>
    </div>
    <section className="panel">
      <div className="section-heading"><h2>Two-step sign-in</h2><span className={enabled ? 'pill pill-enabled' : 'pill'}>{enabled ? 'On' : 'Off'}</span></div>
      <div className="panel-body">
        {setup ? <TurnOn setup={setup} cancel={() => setSetup(undefined)} saved={() => saved(true)} /> :
          turningOff ? <TurnOff cancel={() => setTurningOff(false)} saved={() => saved(false)} /> :
          <div className="form">
            {changed === true && <Notice>Two-step sign-in is on. You were signed out on other devices. If you lose your phone, an administrator can give you a reset link.</Notice>}
            {changed === false && <Notice>Two-step sign-in is off.</Notice>}
            {changed === undefined && <p className="muted">Use a code from an authenticator app each time you sign in.</p>}
            <ErrorText error={action.error} />
            <Actions>
              {enabled ? <button onClick={() => setTurningOff(true)}>Turn off</button> :
                <button className="primary" disabled={action.busy} onClick={() => void action.run(async () => {
                  const { secret, uri } = await api.send<{ secret: string; uri: string }>('/auth/two-step/setup', 'POST');
                  const qr = await import('qrcode').then(({ default: QRCode }) => QRCode.toDataURL(uri, { width: 192 })).catch(() => undefined);
                  setSetup({ secret, qr });
                })}>Turn on</button>}
            </Actions>
          </div>}
      </div>
    </section>
  </section>;
}

function TurnOn({ setup, cancel, saved }: { setup: Setup; cancel: () => void; saved: () => void }) {
  const action = useAction();
  return <Form submit={(data) => void action.run(async () => {
    await api.send('/auth/two-step/enable', 'POST', { code: value(data, 'code') });
    saved();
  })}>
    {setup.qr && <>
      <p>Scan this QR code with your authenticator app.</p>
      <img className="setup-qr" src={setup.qr} width={192} height={192} alt="Two-step sign-in setup QR code" />
    </>}
    <Field name={setup.qr ? 'Or enter this key in the app' : 'Enter this key in your authenticator app'}>
      <input readOnly value={setup.secret.match(/.{1,4}/g)?.join(' ') ?? setup.secret} onFocus={(event) => event.currentTarget.select()} />
    </Field>
    <p>Enter the 6-digit code from the app to finish setup.</p>
    <CodeField autoFocus />
    <ErrorText error={action.error} />
    <Actions><button type="button" disabled={action.busy} onClick={cancel}>Cancel</button><button className="primary" disabled={action.busy}>Turn on two-step sign-in</button></Actions>
  </Form>;
}

function TurnOff({ cancel, saved }: { cancel: () => void; saved: () => void }) {
  const action = useAction();
  return <Form submit={(data) => void action.run(async () => {
    await api.send('/auth/two-step/disable', 'POST', { password: value(data, 'password'), code: value(data, 'code') });
    saved();
  })}>
    <p>Enter your password and a current code from your authenticator app.</p>
    <Field name="Password"><input name="password" type="password" autoComplete="current-password" required autoFocus /></Field>
    <CodeField />
    <ErrorText error={action.error} />
    <Actions><button type="button" disabled={action.busy} onClick={cancel}>Cancel</button><button className="danger" disabled={action.busy}>Turn off two-step sign-in</button></Actions>
  </Form>;
}

const eventLabels: Record<string, string> = {
  sign_in: 'Signed in',
  sign_in_failed: 'Sign-in failed',
  sign_in_locked: 'Account locked',
  two_step_failed: 'Wrong two-step code',
  two_step_enabled: 'Two-step sign-in turned on',
  two_step_disabled: 'Two-step sign-in turned off',
  password_set: 'Password set from a link',
  password_changed: 'Password changed',
  link_issued: 'Link issued',
  person_added: 'Person added',
  person_disabled: 'Person disabled',
  person_enabled: 'Person enabled',
  room_erased: 'Room erased',
};

const failedEvents = new Set(['sign_in_failed', 'sign_in_locked', 'two_step_failed']);

export function SecurityLog() {
  const events = useData<SecurityEvent[]>('/security-events');
  return <section>
    <Link className="breadcrumb" to="/firm-staff">← Firm staff</Link>
    <div className="page-heading">
      <h1>Security log</h1>
      <a className="button" href={apiUrl('/security-events?format=csv')} download>Export CSV</a>
    </div>
    {events.data ? <Table name="Security log" headings={['Time', 'Person', 'Event', 'Detail', 'IP address']}>
      {events.data.map((entry) => <tr key={entry.id}>
        <td>{date(entry.at, true)}</td><td>{entry.email}</td>
        <td className={failedEvents.has(entry.event) ? 'error-text' : undefined}>{eventLabels[entry.event] ?? label(entry.event)}</td>
        <td>{entry.detail || '—'}</td><td>{entry.ip || '—'}</td>
      </tr>)}
      {!events.data.length && <tr><td className="empty" colSpan={5}>No security events yet.</td></tr>}
    </Table> : <Loading error={events.error} />}
  </section>;
}
