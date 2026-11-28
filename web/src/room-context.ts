import { useOutletContext } from 'react-router-dom';
import type { RoomMe, User } from './types';

export interface RoomContext {
  base: string;
  me: RoomMe;
  user: User;
  admin: boolean;
  writable: boolean;
  refresh: () => void;
}

export const useRoom = () => useOutletContext<RoomContext>();
