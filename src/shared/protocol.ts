export interface DeckAttachment {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  previewUrl: string;
  downloadUrl: string;
  expiresAt: number;
}

export type ClientMessage =
  | { type: 'find' }
  | { type: 'message'; text: string }
  | { type: 'typing'; isTyping: boolean }
  | { type: 'next' }
  | { type: 'leave' }
  | { type: 'ping' };

export type ServerMessage =
  | { type: 'connected'; sessionId: string; country: string }
  | { type: 'searching' }
  | {
      type: 'matched';
      roomId: string;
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
  | { type: 'stranger_left' }
  | { type: 'pong' }
  | { type: 'error'; message: string };
