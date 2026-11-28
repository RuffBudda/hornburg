import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from './api';
import { useRoom } from './room-context';
import type { Member, Role, Staff, Team, User } from './types';
import { Actions, date, ErrorText, Field, Form, Loading, Modal, NameDialog, Pill, RowMenu, ShareLink, Table, useAction, useData, value } from './ui';

type Sharing = { title: string; token: string | null };

export function FirmStaff({ user }: { user: User }) {
  const staff = useData<Staff[]>('/people');
  const action = useAction();
  const [adding, setAdding] = useState(false);
  const [share, setShare] = useState<Sharing>();
  return <>
    <Link to="/rooms" className="breadcrumb">← Data rooms</Link>
    <div className="page-heading"><h1>Firm staff</h1><Actions>
      <Link className="button" to="/security-log">Security log</Link>
      <button className="primary" onClick={() => setAdding(true)}>Add staff member</button>
    </Actions></div>
    <ErrorText error={action.error || staff.error} />
    {staff.data ? <Table name="Firm staff" headings={['Name', 'Email', 'Role', 'Status', 'Added', 'Actions']}>
      {staff.data.map((person) => <tr key={person.id}>
        <td className="row-name">{person.name}</td><td>{person.email}</td><td>{person.isFirmAdmin ? 'Firm administrator' : 'Staff'}</td>
        <td><Pill value={person.disabled ? 'disabled' : person.hasPassword ? 'active' : 'invited'} /></td><td>{date(person.createdAt)}</td>
        <td><Actions>
          <button disabled={action.busy} onClick={() => void action.run(async () => {
            const link = await api.send<{ kind: 'invite' | 'reset'; token: string }>('/people/' + person.id + '/link', 'POST');
            setShare({ title: link.kind === 'reset' ? 'Password reset link' : 'Invite link', token: link.token });
          })}>{person.hasPassword ? 'Reset link' : 'Invite link'}</button>
          {person.id !== user.id && <button disabled={action.busy} onClick={() => void action.run(async () => {
            await api.send('/people/' + person.id + (person.disabled ? '/enable' : '/disable'), 'POST');
            staff.refresh();
          })}>{person.disabled ? 'Enable' : 'Disable'}</button>}
        </Actions></td>
      </tr>)}
      {!staff.data.length && <tr><td colSpan={6} className="empty">No staff members.</td></tr>}
    </Table> : !staff.error && <Loading />}
    {adding && <AddStaff close={() => setAdding(false)} added={(token) => {
      setAdding(false);
      setShare({ title: 'Invite link', token });
      staff.refresh();
    }} />}
    {share && <ShareLink {...share} close={() => setShare(undefined)} />}
  </>;
}

function AddStaff({ close, added }: { close: () => void; added: (token: string) => void }) {
  const action = useAction();
  return <Modal title="Add staff member" close={close}>
    <Form submit={(data) => void action.run(async () => {
      const result = await api.send<{ inviteToken: string }>('/people', 'POST', {
        name: value(data, 'name'), email: value(data, 'email'), isFirmAdmin: data.has('admin'),
      });
      added(result.inviteToken);
    })}>
      <Field name="Name"><input name="name" required maxLength={120} autoFocus /></Field>
      <Field name="Email"><input name="email" type="email" required maxLength={254} /></Field>
      <label className="checkbox"><input name="admin" type="checkbox" /> Firm administrator</label>
      <ErrorText error={action.error} /><Actions><button type="button" onClick={close}>Cancel</button><button className="primary" disabled={action.busy}>Add staff member</button></Actions>
    </Form>
  </Modal>;
}

type PeopleDialog =
  | { kind: 'addTeam' }
  | { kind: 'editTeam'; team: Team }
  | { kind: 'addPerson'; teamId?: string }
  | { kind: 'editPerson'; member: Member }
  | { kind: 'editEndDate'; member: Member };

export function People() {
  const { base, me, user, writable } = useRoom();
  const teams = useData<Team[]>(base + '/teams');
  const members = useData<Member[]>(base + '/members');
  const action = useAction();
  const [dialog, setDialog] = useState<PeopleDialog>();
  const [share, setShare] = useState<Sharing>();
  const close = () => setDialog(undefined);
  function refresh() {
    members.refresh();
    teams.refresh();
  }

  function memberTable(list: Member[], name: string) {
    if (!list.length) return <p className="empty">No people in this group.</p>;
    return <Table name={name} headings={['Name', 'Email', 'Role', 'Status', 'Access end date', 'Last active', 'Actions']}>
      {list.map((member) => <tr key={member.userId}>
        <td className="row-name">{member.name}</td><td>{member.email}</td><td>{member.role === 'room_admin' ? 'Room administrator' : 'Team member'}</td>
        <td><Pill value={member.disabled ? 'disabled' : 'enabled'} /></td>
        <td>
          {member.expiresAt ? date(member.expiresAt, true) : 'No end date'}
          {member.expiresAt && Date.parse(member.expiresAt) <= Date.now() && <p><small className="error-text">Access ended</small></p>}
        </td>
        <td>{date(member.lastActiveAt, true)}</td>
        <td><RowMenu name={member.name} items={[
          { text: 'Change role or team', disabled: !writable || action.busy || member.userId === me.userId, run: () => setDialog({ kind: 'editPerson', member }) },
          { text: 'Change access end date', disabled: !writable || action.busy || member.userId === me.userId, run: () => setDialog({ kind: 'editEndDate', member }) },
          { text: member.disabled ? 'Enable' : 'Disable', disabled: !writable || action.busy || member.userId === me.userId, run: () => void action.run(async () => {
            await api.send(base + '/members/' + member.userId + (member.disabled ? '/enable' : '/disable'), 'POST');
            refresh();
          }) },
          { text: 'New invite link', disabled: !writable || action.busy, run: () => void action.run(async () => {
            const result = await api.send<{ inviteToken: string }>(base + '/people/' + member.userId + '/invite-link', 'POST');
            setShare({ title: 'Invite link', token: result.inviteToken });
          }) },
          ...(user.isFirmAdmin ? [{ text: 'Reset link', disabled: !writable || action.busy, run: () => void action.run(async () => {
            const result = await api.send<{ resetToken: string }>(base + '/people/' + member.userId + '/reset-link', 'POST');
            setShare({ title: 'Password reset link', token: result.resetToken });
          }) }] : []),
        ]} /></td>
      </tr>)}
    </Table>;
  }

  return <section>
    <div className="page-heading"><h1>People</h1><Actions>
      <button disabled={!writable} onClick={() => setDialog({ kind: 'addTeam' })}>Add team</button>
      <button className="primary" disabled={!writable || !teams.data} onClick={() => setDialog({ kind: 'addPerson' })}>Add person</button>
    </Actions></div>
    <ErrorText error={action.error || teams.error || members.error} />
    {teams.data && members.data ? <div className="group-stack">
      <section className="team-section panel"><div className="section-heading"><h2>Room administrators</h2></div>
        {memberTable(members.data.filter((member) => member.role === 'room_admin'), 'Room administrators')}
      </section>
      {teams.data.map((team) => <section className="team-section panel" key={team.id}>
        <div className="section-heading">
          <div><h2>{team.name}</h2><p className="muted">{team.memberCount} {team.memberCount === 1 ? 'person' : 'people'}</p></div>
          <Actions>
            <button onClick={() => setDialog({ kind: 'editTeam', team })}>{writable ? 'Edit team' : 'View team'}</button>
            <button disabled={!writable} onClick={() => setDialog({ kind: 'addPerson', teamId: team.id })}>Add person</button>
          </Actions>
        </div>
        {memberTable(members.data?.filter((member) => member.teamId === team.id) ?? [], team.name)}
      </section>)}
      {!teams.data.length && <p className="empty">Add a team to group people and set document access.</p>}
    </div> : !teams.error && !members.error && <Loading />}
    {dialog?.kind === 'addTeam' && <NameDialog title="Add team" button="Create team" max={120} close={close} save={async (name) => {
      await api.send(base + '/teams', 'POST', { name });
      refresh();
    }} />}
    {dialog?.kind === 'editTeam' && <EditTeam team={dialog.team} close={close} saved={refresh} />}
    {dialog?.kind === 'editEndDate' && <EditEndDate member={dialog.member} close={close} saved={members.refresh} />}
    {(dialog?.kind === 'addPerson' || dialog?.kind === 'editPerson') && <PersonDialog dialog={dialog} teams={teams.data ?? []} close={close} saved={(result) => {
      close();
      refresh();
      if (result) setShare({ title: result.inviteToken ? 'Invite link' : 'Person added', token: result.inviteToken });
    }} />}
    {share && <ShareLink {...share} close={() => setShare(undefined)} />}
  </section>;
}

function localDateTime(instant: Date) {
  return new Date(instant.getTime() - instant.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function EditEndDate({ member, close, saved }: { member: Member; close: () => void; saved: () => void }) {
  const { base, writable } = useRoom();
  const initial = member.expiresAt ? localDateTime(new Date(member.expiresAt)) : '';
  const [endDate, setEndDate] = useState(initial);
  const action = useAction();
  return <Modal title={'Access end date · ' + member.name} close={close}>
    <Form submit={() => void action.run(async () => {
      let expiresAt = member.expiresAt;
      if (endDate !== initial) {
        const instant = new Date(endDate);
        if (endDate && (!Number.isFinite(instant.getTime()) || localDateTime(instant) !== endDate)) throw new ApiError(422, 'invalid_date');
        expiresAt = endDate ? instant.toISOString() : null;
      }
      await api.send(base + '/members/' + member.userId, 'PATCH', { expiresAt });
      saved();
      close();
    })}>
      <Field name="Access end date and time">
        <input type="datetime-local" value={endDate} onChange={(event) => setEndDate(event.target.value)} readOnly={!writable} autoFocus />
      </Field>
      <p className="muted">Times are shown in your local time. Leave this blank for no end date.</p>
      <ErrorText error={action.error} />
      <Actions>
        {endDate && <button type="button" disabled={!writable || action.busy} onClick={() => setEndDate('')}>Clear end date</button>}
        <button type="button" onClick={close}>Cancel</button>
        <button className="primary" disabled={!writable || action.busy}>Save end date</button>
      </Actions>
    </Form>
  </Modal>;
}

function EditTeam({ team, close, saved }: { team: Team; close: () => void; saved: () => void }) {
  const { base, writable } = useRoom();
  const action = useAction();
  return <Modal title={'Team · ' + team.name} close={close}>
    <Form submit={(data) => void action.run(async () => {
      const daily = value(data, 'daily');
      const total = value(data, 'total');
      await api.send(base + '/teams/' + team.id, 'PATCH', {
        name: value(data, 'name'), termsText: value(data, 'terms').trim() || null,
        qaDailyLimit: daily === '' ? null : Number(daily), qaTotalLimit: total === '' ? null : Number(total),
      });
      saved();
      close();
    })}>
      <Field name="Team name"><input name="name" defaultValue={team.name} required maxLength={120} readOnly={!writable} /></Field>
      <Field name="Terms of access"><textarea name="terms" defaultValue={team.termsText ?? ''} rows={5} maxLength={50000} readOnly={!writable} /></Field>
      <p className="muted">Changing the terms requires team members to accept them again. Blank limits mean unlimited.</p>
      <div className="field-grid">
        <Field name="Daily Q&A limit"><input type="number" name="daily" min={0} max={100000} defaultValue={team.qaDailyLimit ?? ''} readOnly={!writable} /></Field>
        <Field name="Total Q&A limit"><input type="number" name="total" min={0} max={100000} defaultValue={team.qaTotalLimit ?? ''} readOnly={!writable} /></Field>
      </div>
      <ErrorText error={action.error} />
      <Actions><button type="button" onClick={close}>{writable ? 'Cancel' : 'Done'}</button>{writable && <button className="primary" disabled={action.busy}>Save team</button>}</Actions>
    </Form>
  </Modal>;
}

function PersonDialog({ dialog, teams, close, saved }: {
  dialog: Extract<PeopleDialog, { kind: 'addPerson' | 'editPerson' }>;
  teams: Team[];
  close: () => void;
  saved: (result?: { inviteToken: string | null }) => void;
}) {
  const { base, writable } = useRoom();
  const action = useAction();
  const member = dialog.kind === 'editPerson' ? dialog.member : null;
  const [role, setRole] = useState<Role>(member?.role ?? (teams.length ? 'member' : 'room_admin'));
  const [teamId, setTeamId] = useState(member?.teamId ?? (dialog.kind === 'addPerson' ? dialog.teamId ?? '' : ''));
  return <Modal title={member ? 'Edit ' + member.name : 'Add person'} close={close}>
    <Form submit={(data) => void action.run(async () => {
      const access = { role, teamId: role === 'member' ? teamId : null };
      if (member) {
        await api.send(base + '/members/' + member.userId, 'PATCH', access);
        saved();
      } else {
        const result = await api.send<{ inviteToken: string | null }>(base + '/people', 'POST', {
          ...access, name: value(data, 'name'), email: value(data, 'email'),
        });
        saved(result);
      }
    })}>
      {!member && <><Field name="Name"><input name="name" required maxLength={120} autoFocus /></Field>
        <Field name="Email"><input name="email" type="email" maxLength={254} required /></Field></>}
      <Field name="Role"><select value={role} onChange={(event) => setRole(event.target.value as Role)}>
        <option value="member" disabled={!teams.length}>Team member</option><option value="room_admin">Room administrator</option>
      </select></Field>
      {role === 'member' && <Field name="Team"><select required value={teamId} onChange={(event) => setTeamId(event.target.value)}>
        <option value="">Select a team</option>{teams.map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}
      </select></Field>}
      {!teams.length && <p className="muted">Create a team to add team members.</p>}
      <ErrorText error={action.error} /><Actions><button type="button" onClick={close}>Cancel</button><button className="primary" disabled={!writable || action.busy}>{member ? 'Save person' : 'Add person'}</button></Actions>
    </Form>
  </Modal>;
}
