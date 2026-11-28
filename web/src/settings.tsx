import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, apiUrl, features } from './api';
import { useRoom } from './room-context';
import type { Room, RoomStatus, Watermark } from './types';
import { Actions, ErrorText, Field, Form, Loading, Modal, Notice, Pill, useAction, useData, value } from './ui';

const verbs: Record<RoomStatus, string> = { frozen: 'Freeze', active: 'Reopen', archived: 'Archive' };

export function Settings() {
  const { base, me, user, writable, refresh } = useRoom();
  const rooms = useData<Room[]>('/rooms');
  const watermark = useData<Watermark>(base + '/watermark');
  const details = useAction();
  const access = useAction();
  const lifecycle = useAction();
  const [saved, setSaved] = useState(false);
  const [accessSaved, setAccessSaved] = useState(false);
  const [target, setTarget] = useState<RoomStatus>();
  const [erasing, setErasing] = useState(false);
  const erase = useAction();
  const navigate = useNavigate();
  const room = rooms.data?.find((item) => item.id === me.room.id);
  return <section>
    <div className="page-heading"><h1>Settings</h1></div>
    <div className="settings-stack">
      <section className="panel"><div className="section-heading"><h2>Room details</h2><Pill value={me.room.status} /></div>
        <div className="panel-body">
          {room ? <Form key={room.name + '/' + room.idleTimeoutMinutes} submit={(data) => void details.run(async () => {
            setSaved(false);
            await api.send(base, 'PATCH', { name: value(data, 'name'), idleTimeoutMinutes: Number(value(data, 'timeout')) });
            rooms.refresh();
            refresh();
            setSaved(true);
          })}>
            <div className="field-grid">
              <Field name="Room name"><input name="name" defaultValue={room.name} required maxLength={200} readOnly={!writable} /></Field>
              <Field name="Idle timeout (minutes)"><input name="timeout" type="number" min={5} max={720} defaultValue={room.idleTimeoutMinutes} required readOnly={!writable} /></Field>
            </div>
            <ErrorText error={details.error || rooms.error} />
            {saved && <Notice>Room details saved.</Notice>}
            {writable && <Actions><button className="primary" disabled={details.busy}>Save room details</button></Actions>}
          </Form> : rooms.data ? <Notice kind="error">Room details could not be found.</Notice> : <Loading error={rooms.error} />}
        </div>
      </section>

      {features.twoStep && <section className="panel"><div className="section-heading"><h2>Room access</h2></div>
        <div className="panel-body">
          {room ? <Form key={String(room.requireTwoStep)} submit={(data) => void access.run(async () => {
            setAccessSaved(false);
            await api.send(base, 'PATCH', { requireTwoStep: data.has('requireTwoStep') });
            rooms.refresh();
            setAccessSaved(true);
          })}>
            <label className="checkbox">
              <input name="requireTwoStep" type="checkbox" defaultChecked={room.requireTwoStep} disabled={!writable || access.busy} onChange={() => setAccessSaved(false)} />
              Require two-step sign-in for everyone in this room
            </label>
            {access.code === 'enable_two_step_first' ? <Notice kind="error">
              {access.error} <Link to="/security" state={{ returnTo: base + '/settings' }}>Open security settings</Link>
            </Notice> : <ErrorText error={access.error || rooms.error} />}
            {accessSaved && <Notice>Room access settings saved.</Notice>}
            {writable && <Actions><button className="primary" disabled={access.busy}>Save room access</button></Actions>}
          </Form> : rooms.data ? <Notice kind="error">Room details could not be found.</Notice> : <Loading error={rooms.error} />}
        </div>
      </section>}

      <section className="panel"><div className="section-heading"><h2>Watermark</h2></div>
        <div className="panel-body">{watermark.data ? <WatermarkForm initial={watermark.data} /> : <Loading error={watermark.error} />}</div>
      </section>

      {user.isFirmAdmin && <section className="panel"><div className="section-heading"><h2>Room lifecycle</h2></div>
        <div className="panel-body lifecycle">
          <p className="muted">{me.room.status === 'archived' ? 'The archive is permanent. Only firm administrators can access this room.' :
            'Freezing pauses team access. Archiving permanently makes the room read-only for firm administrators.'}</p>
          <ErrorText error={lifecycle.error} />
          {me.room.status !== 'archived' && <Actions>
            {writable ? <button disabled={lifecycle.busy} onClick={() => setTarget('frozen')}>Freeze room</button> :
              <button disabled={lifecycle.busy} onClick={() => setTarget('active')}>Reopen room</button>}
            <button className="danger" disabled={lifecycle.busy} onClick={() => setTarget('archived')}>Archive room</button>
          </Actions>}
          <p className="muted">The archive file holds every original document, the document index and the full audit trail.</p>
          <Actions>
            <a className="button" download href={apiUrl(base + '/archive.zip')}>Download room archive</a>
            {me.room.status === 'archived' && <button className="danger" onClick={() => setErasing(true)}>Erase room</button>}
          </Actions>
        </div>
      </section>}
    </div>
    {erasing && <Modal title="Erase this room?" close={() => setErasing(false)}>
      <Form submit={(data) => void erase.run(async () => {
        await api.send(base + '/erase', 'POST', { confirm: value(data, 'confirm') });
        navigate('/rooms', { replace: true });
      })}>
        <p>This permanently deletes every document, question and the audit trail of this room. It cannot be undone. Download the room archive first if you need a copy.</p>
        <Field name={'Type the room name to confirm: ' + me.room.name}><input name="confirm" autoComplete="off" required autoFocus /></Field>
        <ErrorText error={erase.error} />
        <Actions><button type="button" onClick={() => setErasing(false)}>Cancel</button><button className="danger" disabled={erase.busy}>Erase room permanently</button></Actions>
      </Form>
    </Modal>}
    {target && <Modal title={verbs[target] + ' room?'} close={() => setTarget(undefined)}>
      <div className="form">
        <p>{target === 'archived' ? 'Archiving is permanent. Team members and room administrators will lose access unless they are firm administrators.' :
          target === 'frozen' ? 'Team members will lose access until a firm administrator reopens the room.' :
          'Reopening restores team access and allows room administrators to make changes.'}</p>
        <ErrorText error={lifecycle.error} />
        <Actions><button autoFocus onClick={() => setTarget(undefined)}>Cancel</button>
          <button className={target === 'archived' ? 'danger' : 'primary'} disabled={lifecycle.busy} onClick={() => void lifecycle.run(async () => {
            await api.send(base + '/status', 'POST', { status: target });
            refresh();
            rooms.refresh();
            setTarget(undefined);
          })}>{verbs[target]} room</button>
        </Actions>
      </div>
    </Modal>}
  </section>;
}

function rgbToHex(color: Watermark['color']) {
  return '#' + color.map((channel) => Math.round(channel * 255).toString(16).padStart(2, '0')).join('');
}

function hexToRgb(hex: string): Watermark['color'] {
  return [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255) as Watermark['color'];
}

function WatermarkForm({ initial }: { initial: Watermark }) {
  const { base, me, user, writable } = useRoom();
  const [draft, setDraft] = useState(initial);
  const [saved, setSaved] = useState(false);
  const action = useAction();
  function change(fields: Partial<Watermark>) {
    setDraft((previous) => ({ ...previous, ...fields }));
    setSaved(false);
  }
  return <div className="watermark-layout">
    <Form submit={() => void action.run(async () => {
      setSaved(false);
      const result = await api.send<Watermark>(base + '/watermark', 'PUT', draft);
      setDraft(result);
      setSaved(true);
    })}>
      <Field name="Template"><textarea required maxLength={300} rows={3} readOnly={!writable} value={draft.template} onChange={(event) => change({ template: event.target.value })} /></Field>
      <p className="muted placeholders">Available placeholders <code>{'{name} {email} {datetime} {ip} {room}'}</code></p>
      <Field name={'Opacity (' + Math.round(draft.opacity * 100) + '%)'}><input type="range" value={draft.opacity}
        min={0.05} max={0.6} step={0.01} disabled={!writable} onChange={(event) => change({ opacity: Number(event.target.value) })} /></Field>
      <Field name="Colour"><input type="color" value={rgbToHex(draft.color)} disabled={!writable} onChange={(event) => change({ color: hexToRgb(event.target.value) })} /></Field>
      <ErrorText error={action.error} />
      {saved && <Notice>Watermark saved.</Notice>}
      {writable && <Actions><button className="primary" disabled={action.busy}>Save watermark</button></Actions>}
    </Form>
    <figure className="watermark-figure">
      <WatermarkPreview watermark={draft} name={user.name} email={user.email} room={me.room.name} />
      <figcaption>Watermark preview</figcaption>
    </figure>
  </div>;
}

function WatermarkPreview({ watermark, name, email, room }: { watermark: Watermark; name: string; email: string; room: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext('2d');
    if (!element || !context) return;
    const { width, height } = element;
    const values: Record<string, string> = { name, email, room, ip: '192.0.2.1', datetime: new Date().toISOString().slice(0, 16).replace('T', ' ') };
    const custom = watermark.template.replace(/\{(name|email|room|ip|datetime)\}/g, (_, key: string) => values[key]);
    const line = custom.includes(email) ? custom : custom + ' · ' + email;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    context.fillStyle = '#45424b';
    context.font = '600 20px system-ui';
    context.fillText('Sample document', 34, 55);
    context.fillStyle = '#dddce1';
    for (const [index, length] of [1, 0.9, 0.96, 0.74, 0.88, 0.95, 0.57].entries()) {
      context.fillRect(34, 83 + index * 17, (width - 68) * length, 4);
    }
    context.fillStyle = rgbToHex(watermark.color);
    context.font = '12px system-ui';
    context.save();
    context.globalAlpha = watermark.opacity;
    context.translate(width / 2, height / 2);
    context.rotate(-Math.PI / 4);
    const reach = Math.hypot(width, height) / 2;
    const step = context.measureText(line).width + 48;
    for (let y = -reach, row = 0; y <= reach; y += 76, row++) {
      const offset = row % 2 ? step / 2 : 0;
      for (let x = -reach - step + offset; x < reach; x += step) context.fillText(line, x, y);
    }
    context.restore();
    context.globalAlpha = Math.min(1, watermark.opacity * 3);
    context.font = '10px system-ui';
    context.fillText(line, 12, height - 12);
    context.globalAlpha = 1;
  }, [watermark, name, email, room]);
  return <canvas ref={canvas} width={460} height={596} aria-label="Live preview of a page with repeated diagonal text and a watermark footer" role="img" />;
}
