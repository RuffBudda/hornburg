export type RoomStatus = 'active' | 'frozen' | 'archived';
export type Right = 'none' | 'view' | 'download' | 'original';
export type Role = 'room_admin' | 'member';

export interface User {
  id: string;
  email: string;
  name: string;
  firmId: string | null;
  isFirmAdmin: boolean;
  twoStep: boolean;
  firmName: string | null;
}

export interface Room {
  id: string;
  name: string;
  status: RoomStatus;
  createdAt: string;
  idleTimeoutMinutes: number;
  requireTwoStep: boolean;
}

export interface RoomMe {
  userId: string;
  role: Role;
  teamId: string | null;
  teamName: string | null;
  termsPending: boolean;
  termsText: string | null;
  room: Pick<Room, 'id' | 'name' | 'status'>;
  qaPaused: boolean;
}

export interface Team {
  id: string;
  name: string;
  termsText: string | null;
  qaDailyLimit: number | null;
  qaTotalLimit: number | null;
  memberCount: number;
}

export interface Member {
  userId: string;
  email: string;
  name: string;
  role: Role;
  teamId: string | null;
  teamName: string | null;
  disabled: boolean;
  addedAt: string;
  expiresAt: string | null;
  lastActiveAt: string | null;
}

export interface Staff {
  id: string;
  name: string;
  email: string;
  isFirmAdmin: boolean;
  disabled: boolean;
  hasPassword: boolean;
  createdAt: string;
}

export interface Version {
  n: number;
  pages: number | null;
  sizeBytes: number;
  status: 'processing' | 'ready' | 'failed';
  error: string | null;
  uploadedAt: string;
}

export interface SecurityEvent {
  id: number;
  at: string;
  email: string;
  event: string;
  detail: string | null;
  ip: string;
  userAgent: string;
}

export interface TreeNode {
  id: string;
  parentId: string | null;
  kind: 'folder' | 'document';
  name: string;
  index: string;
  right: Right;
  disabled: boolean;
  version: Version | null;
}

export interface Grant {
  teamId: string;
  nodeId: string;
  right: Right;
}

export interface DocumentInfo {
  id: string;
  name: string;
  right: Right;
  n: number | null;
  pages: number | null;
}

export interface Question {
  id: string;
  seq: number;
  subject: string;
  body: string;
  docId: string | null;
  docName: string | null;
  parentId: string | null;
  status: 'submitted' | 'assigned' | 'answered' | 'disclosed' | 'closed' | 'open';
  askedByName: string | null;
  answer: string | null;
  answeredAt: string | null;
  mine: boolean;
  createdAt: string;
  teamId?: string;
  teamName?: string | null;
  assignedTo?: string | null;
  assignedToName?: string | null;
  disclosure?: 'team' | 'all' | null;
}

export interface QaData {
  paused: boolean;
  subjects: string[];
  limits: { daily: number | null; total: number | null } | null;
  questions: Question[];
}

export interface Watermark {
  template: string;
  opacity: number;
  color: [number, number, number];
}
