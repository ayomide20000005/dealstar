export type UserRole = 'founder' | 'investor';

export interface DeckAttachment {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  viewToken: string;
  expiresAt: number;
}

export type ClientMessage =
  | { type: 'find'; role: UserRole }
  | { type: 'message'; text: string }
  | { type: 'typing'; isTyping: boolean }
  | { type: 'contact_offer'; contact: string }
  | { type: 'report' }
  | { type: 'next' }
  | { type: 'leave' }
  | { type: 'ping' };

export type ServerMessage =
  | { type: 'connected'; sessionId: string; country: string }
  | { type: 'searching' }
  | {
      type: 'matched';
      roomId: string;
      partnerRole: UserRole;
      partnerCountry: string;
      roomToken: string;
    }
  | {
      type: 'message';
      id: string;
      sender: 'you' | 'stranger';
      text: string;
      timestamp: number;
    }
  | {
      type: 'deck';
      id: string;
      sender: 'you' | 'stranger';
      deck: DeckAttachment;
      timestamp: number;
    }
  | { type: 'typing'; isTyping: boolean }
  | { type: 'contact_waiting' }
  | { type: 'contact_requested' }
  | { type: 'contact_revealed'; partnerContact: string }
  | { type: 'reported' }
  | { type: 'stranger_left' }
  | { type: 'pong' }
  | { type: 'error'; message: string };
