import { lazy, Suspense, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, NavLink, Outlet, Route, Routes, useLocation, useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router-dom';
import { api, ApiError, features, onApiError, roomPath, withQuery } from './api';
import { Actions, CodeField, date, ErrorText, Field, Form, Loading, Modal, NameDialog, Notice, Pill, Table, useAction, useData, value } from './ui';
import type { Room, RoomMe, User } from './types';
import { Documents } from './documents';
import { FirmStaff, People } from './people';
import { Questions } from './questions';
import { Reports } from './reports';
import { Settings } from './settings';
import { AccountSecurity, SecurityLog } from './security';
import './styles.css';

import { useRoom, type RoomContext } from './room-context';

const Viewer = lazy(() => import('./viewer').then((module) => ({ default: module.Viewer })));
type AccountContext = { user: User; refresh: () => void };

function App() {
  const navigate = useNavigate();
  const location = useLocation();
  const status = useData<{ setUp: boolean; twoStep?: boolean }>('/auth/status');
  const [termsRoom, setTermsRoom] = useState('');
  const [roomUpdate, setRoomUpdate] = useState<{ base: string }>();
  useLayoutEffect(() => onApiError((error, path) => {
    if (error.status === 401 && location.pathname !== '/sign-in' && location.pathname !== '/set-password') {
      const next = location.pathname + location.search;
      navigate(withQuery('/sign-in', { next }), { replace: true });
    }
    const base = path.match(/^\/rooms\/[^/?]+/)?.[0];
    if (base && (location.pathname === base || location.pathname.startsWith(base + '/'))) {
      if (error.status === 428) setTermsRoom(base);
      const accessChanged = (error.status === 403 && error.code !== 'cross_origin') || error.code === 'room_not_active';
      if (accessChanged && path !== base + '/me') setRoomUpdate({ base });
    }
  }), [location.pathname, location.search, navigate]);

  if (!status.data) return <AuthFrame title="Hornburg"><Loading error={status.error} />{status.error && <button onClick={status.refresh}>Try again</button>}</AuthFrame>;
  features.twoStep = !!status.data?.twoStep;
  if (!status.data.setUp) return <Setup />;
  return <Routes>
    <Route path="/sign-in" element={<SignIn />} />
    <Route path="/set-password" element={<SetPassword />} />
    <Route element={<Account />}>
      <Route path="/rooms" element={<Rooms />} />
      <Route path="/firm-staff" element={<FirmStaffPage />} />
      <Route path="/security" element={<SecurityPage />} />
      <Route path="/security-log" element={<SecurityLogPage />} />
      <Route path="/rooms/:roomId" element={<RoomShell pending={termsRoom} update={roomUpdate} accepted={() => setTermsRoom('')} />}>
        <Route index element={<Navigate replace to="documents" />} />
        <Route path="documents" element={<Documents />} />
        <Route path="documents/:docId" element={<Suspense fallback={<Loading />}><Viewer /></Suspense>} />
        <Route path="qa" element={<Questions />} />
        <Route path="people" element={<AdminOnly><People /></AdminOnly>} />
        <Route path="reports" element={<AdminOnly><Reports /></AdminOnly>} />
        <Route path="settings" element={<AdminOnly><Settings /></AdminOnly>} />
        <Route path="*" element={<Navigate replace to="documents" />} />
      </Route>
    </Route>
    <Route path="*" element={<Navigate replace to="/rooms" />} />
  </Routes>;
}

function Brand() {
  return <span className="brand"><img width="23" height="23" src="/icon.svg" alt="" />Hornburg</span>;
}

function AuthFrame({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return <main className="auth-page">
    <header className="top-bar"><Brand /></header>
    <div className="auth-card">
      <h1>{title}</h1>
      {description && <p className="muted">{description}</p>}
      {children}
    </div>
  </main>;
}

function Setup() {
  const action = useAction();
  return <AuthFrame title="Set up Hornburg" description="Create your firm and its first administrator account.">
    <Form submit={(data) => void action.run(async () => {
      const result = await api.send<{ inviteToken: string }>('/auth/bootstrap', 'POST', {
        firmName: value(data, 'firmName'), name: value(data, 'name'), email: value(data, 'email'),
        token: value(data, 'token') || undefined,
      });
      // A full page load, so the app starts again knowing the firm exists and
      // goes straight to the password screen. Switching screens in place raced
      // with the signed-in area loading, which sent the new admin to sign-in.
      window.location.replace(withQuery('/set-password', { token: result.inviteToken }));
    })}>
      <Field name="Firm name"><input name="firmName" maxLength={200} required autoFocus /></Field>
      <Field name="Your name"><input name="name" autoComplete="name" maxLength={200} required /></Field>
      <Field name="Email"><input name="email" type="email" autoComplete="email" maxLength={254} required /></Field>
      <details className="setup-token"><summary>Setup token (if configured)</summary>
        <Field name="Setup token"><input name="token" type="password" autoComplete="off" /></Field>
      </details>
      <ErrorText error={action.error} />
      <button className="primary" disabled={action.busy}>Create firm</button>
    </Form>
  </AuthFrame>;
}

function SignIn() {
  const action = useAction();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [credentials, setCredentials] = useState<{ email: string; password: string }>();
  const [params] = useSearchParams();
  const next = params.get('next');
  const returnTo = next && /^\/(?:rooms(?:\/[^?]*)?|firm-staff|security|security-log)(?:\?|$)/.test(next) && !next.includes('\\') ? next : '/rooms';
  const signedIn = () => navigate(returnTo, { replace: true });
  if (credentials) return <SignInCode credentials={credentials} back={() => setCredentials(undefined)} done={signedIn} />;
  return <AuthFrame title="Sign in" description="Access your Hornburg data rooms.">
    {next && <Notice>Sign in to continue to the page you requested.</Notice>}
    <Form submit={(data) => void action.run(async () => {
      const details = { email: value(data, 'email').trim().toLowerCase(), password: value(data, 'password') };
      try {
        await api.send('/auth/sign-in', 'POST', details);
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 401 && error.code === 'two_step_required')) throw error;
        setEmail(details.email);
        setCredentials(details);
        return;
      }
      signedIn();
    })}>
      <Field name="Email"><input name="email" type="email" autoComplete="username" defaultValue={email} required autoFocus /></Field>
      <Field name="Password"><input name="password" type="password" autoComplete="current-password" required /></Field>
      <ErrorText error={action.error} />
      <button className="primary" disabled={action.busy}>Sign in</button>
    </Form>
  </AuthFrame>;
}

function SignInCode({ credentials, back, done }: {
  credentials: { email: string; password: string }; back: () => void; done: () => void;
}) {
  const action = useAction();
  const { search } = useLocation();
  return <AuthFrame title="Two-step sign-in" description="Enter the 6-digit code from your authenticator app.">
    <Form submit={(data) => void action.run(async () => {
      await api.send('/auth/sign-in', 'POST', { ...credentials, code: value(data, 'code') });
      done();
    })}>
      <CodeField autoFocus />
      <ErrorText error={action.error} />
      <button className="primary" disabled={action.busy}>Sign in</button>
    </Form>
    <Link to={{ pathname: '/sign-in', search }} aria-disabled={action.busy} onClick={(event) => {
      event.preventDefault();
      if (!action.busy) back();
    }}>Back</Link>
  </AuthFrame>;
}

function SetPassword() {
  const action = useAction();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const token = params.get('token');
  return <AuthFrame title="Set your password" description="Choose a password with at least 12 characters.">
    {token ? <Form submit={(data) => void action.run(async () => {
      await api.send('/auth/set-password', 'POST', { token, password: value(data, 'password') });
      navigate('/rooms', { replace: true });
    })}>
      <Field name="New password"><input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={200} required autoFocus /></Field>
      <ErrorText error={action.error} />
      <button className="primary" disabled={action.busy}>Set password</button>
    </Form> : <Notice kind="error">This link is missing its token. Ask your administrator for a new link.</Notice>}
    <Link to="/sign-in">Back to sign in</Link>
  </AuthFrame>;
}

function Account() {
  const account = useData<User>('/auth/me');
  if (!account.data) return <AuthFrame title="Hornburg"><Loading error={account.error} />{account.error && <button onClick={account.refresh}>Try again</button>}</AuthFrame>;
  return <Outlet context={{ user: account.data, refresh: account.refresh } satisfies AccountContext} />;
}

function Header({ user, roomName }: { user: User; roomName?: string }) {
  const navigate = useNavigate();
  const [password, setPassword] = useState(false);
  const action = useAction();
  return <>
    <header className="top-bar">
      <div className="top-start">
        <Link className="brand-link" to="/rooms" aria-label="Hornburg data rooms"><Brand /></Link>
        {roomName ? <span className="top-context" title={roomName}>{roomName}</span> : user.firmName && <span className="top-context">{user.firmName}</span>}
      </div>
      <details className="user-menu">
        <summary aria-label={user.name + ' account menu'}><span className="avatar" aria-hidden="true">{user.name.trim().slice(0, 1).toUpperCase()}</span><span className="user-name">{user.name}</span><span aria-hidden="true">▾</span></summary>
        <div className="user-options">
          <span className="menu-email">{user.email}</span>
          <Link to="/rooms" onClick={(event) => event.currentTarget.closest('details')?.removeAttribute('open')}>All rooms</Link>
          {user.isFirmAdmin && <Link to="/firm-staff" onClick={(event) => event.currentTarget.closest('details')?.removeAttribute('open')}>Firm staff</Link>}
          {features.twoStep && <Link to="/security" onClick={(event) => event.currentTarget.closest('details')?.removeAttribute('open')}>Security</Link>}
          <button onClick={(event) => { event.currentTarget.closest('details')?.removeAttribute('open'); setPassword(true); }}>Change password</button>
          <button disabled={action.busy} onClick={() => void action.run(async () => {
            await api.send('/auth/sign-out', 'POST');
            navigate('/sign-in', { replace: true });
          })}>Sign out</button>
          <ErrorText error={action.error} />
        </div>
      </details>
    </header>
    {password && <ChangePassword close={() => setPassword(false)} />}
  </>;
}

function ChangePassword({ close }: { close: () => void }) {
  const action = useAction();
  const [saved, setSaved] = useState(false);
  return <Modal title="Change password" close={close}>
    {saved ? <div className="form"><Notice>Your password was changed.</Notice><Actions><button onClick={close}>Done</button></Actions></div> :
      <Form submit={(data) => void action.run(async () => {
        await api.send('/auth/change-password', 'POST', { current: value(data, 'current'), password: value(data, 'password') });
        setSaved(true);
      })}>
        <Field name="Current password"><input name="current" type="password" autoComplete="current-password" required autoFocus /></Field>
        <Field name="New password (at least 12 characters)"><input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={200} required /></Field>
        <ErrorText error={action.error} />
        <Actions><button type="button" onClick={close}>Cancel</button><button className="primary" disabled={action.busy}>Change password</button></Actions>
      </Form>}
  </Modal>;
}

function Rooms() {
  const { user } = useOutletContext<AccountContext>();
  const rooms = useData<Room[]>('/rooms');
  const [creating, setCreating] = useState(false);
  const navigate = useNavigate();
  return <>
    <Header user={user} />
    <main className="workspace">
      <div className="page-heading"><h1>Data rooms</h1><Actions>
        {user.isFirmAdmin && <><Link className="button" to="/firm-staff">Firm staff</Link><button className="primary" onClick={() => setCreating(true)}>New room</button></>}
      </Actions></div>
      {rooms.data && <Table name="Data rooms" headings={['Room name', 'Status', 'Created']}>
        {rooms.data.map((room) => <tr key={room.id}>
          <td><Link className="row-name" to={roomPath(room.id) + '/documents'}>{room.name}</Link>
            {room.requireTwoStep && <p><small className="muted">Two-step sign-in required</small></p>}
          </td><td><Pill value={room.status} /></td><td>{date(room.createdAt)}</td>
        </tr>)}
        {!rooms.data.length && <tr><td className="empty" colSpan={3}>No data rooms yet.</td></tr>}
      </Table>}
      {!rooms.data && <Loading error={rooms.error} />}
      {creating && <NameDialog title="New room" button="Create room" close={() => setCreating(false)} save={async (name) => {
        const room = await api.send<{ id: string }>('/rooms', 'POST', { name });
        navigate(roomPath(room.id) + '/documents');
      }} />}
    </main>
  </>;
}

function FirmStaffPage() {
  const { user } = useOutletContext<AccountContext>();
  return user.isFirmAdmin ? <><Header user={user} /><main className="workspace"><FirmStaff user={user} /></main></> : <Navigate replace to="/rooms" />;
}

function SecurityPage() {
  const { user, refresh } = useOutletContext<AccountContext>();
  if (!features.twoStep) return <Navigate replace to="/rooms" />;
  return <><Header user={user} /><main className="workspace"><AccountSecurity user={user} refresh={refresh} /></main></>;
}

function SecurityLogPage() {
  const { user } = useOutletContext<AccountContext>();
  return user.isFirmAdmin ? <><Header user={user} /><main className="workspace"><SecurityLog /></main></> : <Navigate replace to="/rooms" />;
}

function RoomShell({ pending, update, accepted }: { pending: string; update?: { base: string }; accepted: () => void }) {
  const { roomId = '' } = useParams();
  const { user } = useOutletContext<AccountContext>();
  const location = useLocation();
  const base = roomPath(roomId);
  const room = useData<RoomMe>(base + '/me');
  const forceTerms = pending === base;
  const [termsAccepted, setTermsAccepted] = useState<RoomMe>();
  const me = room.data;
  useEffect(() => {
    if (update?.base === base) room.refresh();
  }, [update, base, room.refresh]);
  const showTerms = forceTerms || Boolean(me?.termsPending && me !== termsAccepted);
  const admin = me?.role === 'room_admin';
  const writable = me?.room.status === 'active';
  if (room.code === 'two_step_required' || room.code === 'access_expired') {
    const needsTwoStep = room.code === 'two_step_required';
    return <>
      <Header user={user} />
      <main className="workspace">
        <section className="terms panel form">
          <h1>{needsTwoStep ? 'This room requires two-step sign-in' : 'Access ended'}</h1>
          {!needsTwoStep && <p>{room.error}</p>}
          <Actions>
            <Link className="button" to="/rooms">Back to rooms</Link>
            {needsTwoStep && <Link className="button primary" to="/security" state={{ returnTo: location.pathname + location.search }}>Open security settings</Link>}
          </Actions>
        </section>
      </main>
    </>;
  }
  return <>
    <Header user={user} roomName={me?.room.name} />
    {me && !showTerms && <nav className="section-tabs" aria-label="Room sections">
      <NavLink to={base + '/documents'}>Documents</NavLink>
      <NavLink to={base + '/qa'}>Q&amp;A</NavLink>
      {admin && <><NavLink to={base + '/people'}>People</NavLink><NavLink to={base + '/reports'}>Reports</NavLink><NavLink to={base + '/settings'}>Settings</NavLink></>}
    </nav>}
    <main className="workspace">
      {!me ? <>
        {room.code === 'room_frozen' ? <Notice kind="warning">{room.error}</Notice> : <Loading error={room.error} />}
        {room.error && <Link to="/rooms">Back to rooms</Link>}
      </> : showTerms ? <TermsGate base={base} initial={forceTerms ? undefined : me} accept={() => {
        setTermsAccepted(me);
        accepted();
        room.refresh();
      }} /> : <>
          {me.room.status !== 'active' && <Notice kind="warning">This room is {me.room.status} and is read-only.</Notice>}
          <Outlet key={base} context={{ base, me, user, admin, writable, refresh: room.refresh } satisfies RoomContext} />
        </>}
    </main>
  </>;
}

function TermsGate({ base, initial, accept }: { base: string; initial?: RoomMe; accept: () => void }) {
  const terms = useData<RoomMe>(initial ? null : base + '/me');
  const me = initial ?? terms.data;
  const action = useAction();
  return <section className="terms panel">
    <h1>Terms of access</h1>
    {me ? <>
      {me.teamName && <p className="muted">{me.teamName}</p>}
      <div className="terms-text">{me.termsText || 'Your team’s terms of access have changed.'}</div>
      <ErrorText error={action.error} />
      <Actions><Link className="button" to="/rooms">Back to rooms</Link>
        <button className="primary" disabled={action.busy || me.room.status !== 'active'} onClick={() => void action.run(async () => {
          await api.send(base + '/terms/accept', 'POST');
          accept();
        })}>I accept</button></Actions>
    </> : <>
      <Loading error={terms.error} />
      {terms.error && <Actions><Link className="button" to="/rooms">Back to rooms</Link><button onClick={terms.refresh}>Try again</button></Actions>}
    </>}
  </section>;
}

function AdminOnly({ children }: { children: ReactNode }) {
  const room = useRoom();
  return room.admin ? children : <Navigate replace to={room.base + '/documents'} />;
}

createRoot(document.getElementById('root')!).render(<BrowserRouter><App /></BrowserRouter>);
