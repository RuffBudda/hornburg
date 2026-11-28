import type { Context } from 'hono';
import { now } from '../util';
import type { AppEnv } from './core';

export type SecurityEvent =
  | 'sign_in'
  | 'sign_in_failed'
  | 'sign_in_locked'
  | 'two_step_failed'
  | 'two_step_enabled'
  | 'two_step_disabled'
  | 'password_set'
  | 'password_changed'
  | 'sign_out'
  | 'link_issued'
  | 'person_added'
  | 'person_disabled'
  | 'person_enabled'
  | 'room_erased';

export interface Subject {
  id: string | null;
  email: string;
  /** The firm that may read this event: the person's own firm, or the firm that invited them. */
  firmId: string | null;
}

/**
 * Appends to the central security log. It never throws: a logging fault must
 * not turn a refused sign-in into an error page, or block a real one.
 */
export async function logEvent(c: Context<AppEnv>, event: SecurityEvent, who: Subject, detail?: string): Promise<void> {
  try {
    await c.env.DB.prepare(
      'INSERT INTO security_events (at, firm_id, user_id, email, event, detail, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
      .bind(
        now(),
        who.firmId,
        who.id,
        who.email.slice(0, 254),
        event,
        detail ?? null,
        c.req.header('CF-Connecting-IP') ?? 'unknown',
        (c.req.header('User-Agent') ?? '').slice(0, 300),
      )
      .run();
  } catch (err) {
    console.error('security log write failed', event, err);
  }
}
