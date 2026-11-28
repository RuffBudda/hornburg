import type { RoomDO } from './room/room-do';

export interface Env {
  DB: D1Database;
  ROOM: DurableObjectNamespace<RoomDO>;
  FILES: R2Bucket;
  UPLOADS: Queue<UploadMessage>;
  ASSETS: Fetcher;
  /** Optional secret. When set, POST /api/auth/bootstrap must present it. */
  BOOTSTRAP_TOKEN?: string;
  /** Two-step sign-in is offered only when this is "on". Set in wrangler.jsonc. */
  TWO_STEP?: string;
}

export const twoStepOn = (env: Env) => env.TWO_STEP === 'on';

export type Right = 'none' | 'view' | 'download' | 'original';
export type Role = 'room_admin' | 'member';
export type RoomStatus = 'active' | 'frozen' | 'archived';

export interface Actor {
  userId: string;
  email: string;
  name: string;
  ip: string;
  userAgent: string;
  /** True only when the caller is an admin of the firm that owns this room. */
  firmAdmin: boolean;
}

export interface UploadMessage {
  roomId: string;
  docId: string;
  n: number;
}

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  firmId: string | null;
  isFirmAdmin: boolean;
  /** True once the person has turned two-step sign-in on. */
  twoStep: boolean;
  /** The firm that may read this person's security events. */
  logFirmId: string | null;
}

export const MAX_PDF_BYTES = 52_428_800;
