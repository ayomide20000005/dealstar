import { DurableObject } from 'cloudflare:workers';
import type { ClientMessage, ServerMessage, UserRole } from '../shared/protocol';
import { signToken, type DeckTokenPayload, type RoomTokenPayload } from './crypto';

export interface Env {
  MATCHMAKER: DurableObjectNamespace<MatchmakerDO>;
  DB: D1Database;
  DECKS_BUCKET: R2Bucket;
  ASSETS: Fetcher;
  SIGNING_SECRET?: string;
}

interface SessionAttachment {
  sessionId: string;
  country: string;
  ipHash: string;
  role: UserRole | null;
  status: 'idle' | 'waiting' | 'chatting';
  roomId: string | null;
  partnerSessionId: string | null;
  queuedAt: number | null;
  contactOffer: string | null;
  msgWindowStart: number;
  msgCount: number;
}

interface BroadcastDeckRequest {
  roomId: string;
  uploaderSessionId: string;
  deckId: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  createdAt: number;
}

const ROOM_TOKEN_TTL_MS = 1000 * 60 * 60 * 6; // 6 hours
const DECK_LINK_TTL_MS = 1000 * 60 * 15; // 15 minutes
const MAX_MESSAGE_LENGTH = 2000;

export class MatchmakerDO extends DurableObject<Env> {
  private getSecret(): string {
    return this.env.SIGNING_SECRET || 'dealstar-default-ephemeral-signing-key';
  }

  private getAttachment(ws: WebSocket): SessionAttachment | null {
    try {
      const data = ws.deserializeAttachment() as SessionAttachment | null;
      return data && typeof data.sessionId === 'string' ? data : null;
    } catch {
      return null;
    }
  }

  private setAttachment(ws: WebSocket, data: SessionAttachment): void {
    try {
      ws.serializeAttachment(data);
    } catch {
      // Socket may already be closed
    }
  }

  private send(ws: WebSocket, msg: ServerMessage): void {
    try {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(msg));
      }
    } catch {
      // Ignore closed socket
    }
  }

  private findSocketBySessionId(sessionId: string): WebSocket | null {
    const sockets = this.ctx.getWebSockets();
    for (const ws of sockets) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      const att = this.getAttachment(ws);
      if (att && att.sessionId === sessionId) {
        return ws;
      }
    }
    return null;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/internal/verify-room' && request.method === 'POST') {
      const body = (await request.json()) as { roomId: string; sessionId: string };
      const ws = this.findSocketBySessionId(body.sessionId);
      const att = ws ? this.getAttachment(ws) : null;
      const authorized = Boolean(
        att && att.status === 'chatting' && att.roomId === body.roomId
      );
      return Response.json({ authorized });
    }

    if (url.pathname === '/internal/broadcast-deck' && request.method === 'POST') {
      const body = (await request.json()) as BroadcastDeckRequest;
      const delivered = await this.broadcastDeck(body);
      return Response.json({ delivered });
    }

    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket', { status: 426 });
    }

    const sessionId = request.headers.get('X-Session-Id') || crypto.randomUUID();
    const country = request.headers.get('X-User-Country') || 'Unknown';
    const ipHash = request.headers.get('X-Ip-Hash') || '';

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server);

    const attachment: SessionAttachment = {
      sessionId,
      country,
      ipHash,
      role: null,
      status: 'idle',
      roomId: null,
      partnerSessionId: null,
      queuedAt: null,
      contactOffer: null,
      msgWindowStart: 0,
      msgCount: 0,
    };
    this.setAttachment(server, attachment);

    this.send(server, {
      type: 'connected',
      sessionId,
      country,
    });

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, rawMessage: string | ArrayBuffer): Promise<void> {
    if (typeof rawMessage !== 'string') return;

    let msg: ClientMessage;
    try {
      msg = JSON.parse(rawMessage) as ClientMessage;
    } catch {
      return;
    }

    const att = this.getAttachment(ws);
    if (!att) return;

    switch (msg.type) {
      case 'ping': {
        this.send(ws, { type: 'pong' });
        break;
      }

      case 'find': {
        if (msg.role !== 'founder' && msg.role !== 'investor') {
          this.send(ws, { type: 'error', message: 'Invalid role selected.' });
          return;
        }
        if (att.status === 'chatting' || att.status === 'waiting') {
          return;
        }
        att.role = msg.role;
        this.setAttachment(ws, att);
        await this.enqueueAndMatch(ws, att);
        break;
      }

      case 'next': {
        if (!att.role) {
          this.send(ws, { type: 'error', message: 'Please select Founder or Investor first.' });
          return;
        }
        const previousPartnerId = att.partnerSessionId;
        this.leaveCurrentRoom(ws, att, true);
        await this.enqueueAndMatch(ws, att, previousPartnerId);
        break;
      }

      case 'leave': {
        this.leaveCurrentRoom(ws, att, true);
        break;
      }

      case 'message': {
        if (att.status !== 'chatting' || !att.partnerSessionId) return;
        const text = typeof msg.text === 'string' ? msg.text.trim() : '';
        if (!text || text.length > MAX_MESSAGE_LENGTH) return;

        // Lightweight spam throttle: max 10 messages per 5 seconds
        const now = Date.now();
        if (now - att.msgWindowStart > 5000) {
          att.msgWindowStart = now;
          att.msgCount = 1;
        } else {
          att.msgCount += 1;
          if (att.msgCount > 10) {
            this.send(ws, { type: 'error', message: 'Slow down a bit.' });
            return;
          }
        }
        this.setAttachment(ws, att);

        const partnerWs = this.findSocketBySessionId(att.partnerSessionId);
        if (!partnerWs) {
          this.leaveCurrentRoom(ws, att, false);
          this.send(ws, { type: 'stranger_left' });
          return;
        }

        const id = crypto.randomUUID();
        const timestamp = now;

        this.send(partnerWs, {
          type: 'message',
          id,
          sender: 'stranger',
          text,
          timestamp,
        });
        this.send(ws, {
          type: 'message',
          id,
          sender: 'you',
          text,
          timestamp,
        });
        break;
      }

      case 'contact_offer': {
        if (att.status !== 'chatting' || !att.partnerSessionId || !att.roomId) return;
        const contact = typeof msg.contact === 'string' ? msg.contact.trim() : '';
        if (!contact || contact.length > 200) {
          this.send(ws, { type: 'error', message: 'Enter valid contact info (max 200 characters).' });
          return;
        }

        const partnerWs = this.findSocketBySessionId(att.partnerSessionId);
        const partnerAtt = partnerWs ? this.getAttachment(partnerWs) : null;
        if (!partnerWs || !partnerAtt || partnerAtt.roomId !== att.roomId) {
          this.leaveCurrentRoom(ws, att, false);
          this.send(ws, { type: 'stranger_left' });
          return;
        }

        att.contactOffer = contact;
        this.setAttachment(ws, att);

        if (partnerAtt.contactOffer) {
          // Mutual consent reached: reveal both contacts simultaneously
          this.send(ws, {
            type: 'contact_revealed',
            partnerContact: partnerAtt.contactOffer,
          });
          this.send(partnerWs, {
            type: 'contact_revealed',
            partnerContact: att.contactOffer,
          });
        } else {
          this.send(ws, { type: 'contact_waiting' });
          this.send(partnerWs, { type: 'contact_requested' });
        }
        break;
      }

      case 'report': {
        if (att.status !== 'chatting' || !att.partnerSessionId || !att.roomId) return;
        const roomId = att.roomId;
        const partnerWs = this.findSocketBySessionId(att.partnerSessionId);
        const partnerAtt = partnerWs ? this.getAttachment(partnerWs) : null;

        if (partnerAtt && partnerAtt.ipHash) {
          this.ctx.waitUntil(
            this.env.DB.prepare(
              'INSERT INTO user_reports (id, reported_ip_hash, room_id, created_at) VALUES (?, ?, ?, ?)'
            )
              .bind(crypto.randomUUID(), partnerAtt.ipHash, roomId, Date.now())
              .run()
              .catch(() => {})
          );
        }

        this.leaveCurrentRoom(ws, att, true);
        this.send(ws, { type: 'reported' });
        break;
      }

      case 'typing': {
        if (att.status !== 'chatting' || !att.partnerSessionId) return;
        const partnerWs = this.findSocketBySessionId(att.partnerSessionId);
        if (partnerWs) {
          this.send(partnerWs, { type: 'typing', isTyping: Boolean(msg.isTyping) });
        }
        break;
      }
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    this.handleDisconnect(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.handleDisconnect(ws);
  }

  private handleDisconnect(ws: WebSocket): void {
    const att = this.getAttachment(ws);
    if (!att) return;
    this.leaveCurrentRoom(ws, att, true);
  }

  private async wipeRoomDecks(roomId: string): Promise<void> {
    try {
      const result = await this.env.DB.prepare(
        'SELECT r2_key FROM pitch_decks WHERE room_id = ?'
      )
        .bind(roomId)
        .all<{ r2_key: string }>();

      const keys = (result.results || []).map((r) => r.r2_key).filter(Boolean);
      if (keys.length > 0) {
        await this.env.DECKS_BUCKET.delete(keys);
      }

      await this.env.DB.prepare('DELETE FROM pitch_decks WHERE room_id = ?')
        .bind(roomId)
        .run();
    } catch {
      // Best-effort cleanup
    }
  }

  private leaveCurrentRoom(
    ws: WebSocket,
    att: SessionAttachment,
    notifyPartner: boolean
  ): void {
    const roomId = att.roomId;
    const partnerSessionId = att.partnerSessionId;

    att.status = 'idle';
    att.roomId = null;
    att.partnerSessionId = null;
    att.queuedAt = null;
    att.contactOffer = null;
    this.setAttachment(ws, att);

    if (roomId) {
      this.ctx.waitUntil(
        Promise.all([
          this.env.DB.prepare('UPDATE chat_rooms SET ended_at = ? WHERE id = ? AND ended_at IS NULL')
            .bind(Date.now(), roomId)
            .run()
            .catch(() => {}),
          this.wipeRoomDecks(roomId),
        ])
      );
    }

    if (partnerSessionId) {
      const partnerWs = this.findSocketBySessionId(partnerSessionId);
      if (partnerWs) {
        const partnerAtt = this.getAttachment(partnerWs);
        if (partnerAtt && partnerAtt.roomId === roomId) {
          partnerAtt.status = 'idle';
          partnerAtt.roomId = null;
          partnerAtt.partnerSessionId = null;
          partnerAtt.queuedAt = null;
          partnerAtt.contactOffer = null;
          this.setAttachment(partnerWs, partnerAtt);

          if (notifyPartner) {
            this.send(partnerWs, { type: 'stranger_left' });
          }
        }
      }
    }
  }

  private async enqueueAndMatch(
    ws: WebSocket,
    att: SessionAttachment,
    avoidSessionId?: string | null
  ): Promise<void> {
    if (!att.role) return;

    // Strict cross-queue matching: founders ONLY match investors, investors ONLY match founders
    const targetRole: UserRole = att.role === 'founder' ? 'investor' : 'founder';
    const sockets = this.ctx.getWebSockets();
    const oppositeQueue: Array<{ ws: WebSocket; att: SessionAttachment }> = [];

    for (const otherWs of sockets) {
      if (otherWs === ws || otherWs.readyState !== WebSocket.OPEN) continue;
      const otherAtt = this.getAttachment(otherWs);
      if (!otherAtt) continue;
      if (otherAtt.sessionId === att.sessionId) continue;
      if (otherAtt.role !== targetRole) continue;
      if (otherAtt.status !== 'waiting' || otherAtt.roomId !== null) continue;
      oppositeQueue.push({ ws: otherWs, att: otherAtt });
    }

    // Oldest waiting user in the opposite queue first (FIFO)
    oppositeQueue.sort((a, b) => (a.att.queuedAt ?? 0) - (b.att.queuedAt ?? 0));

    // Prefer someone other than the partner just skipped if another user is waiting
    const match =
      oppositeQueue.find((c) => c.att.sessionId !== avoidSessionId) ??
      oppositeQueue[0] ??
      null;

    if (!match || !match.att.role) {
      att.status = 'waiting';
      att.roomId = null;
      att.partnerSessionId = null;
      att.queuedAt = Date.now();
      this.setAttachment(ws, att);
      this.send(ws, { type: 'searching' });
      return;
    }

    // Reserve both immediately before async token signing to prevent duplicate matches
    const roomId = crypto.randomUUID();

    att.status = 'chatting';
    att.roomId = roomId;
    att.partnerSessionId = match.att.sessionId;
    att.queuedAt = null;
    this.setAttachment(ws, att);

    match.att.status = 'chatting';
    match.att.roomId = roomId;
    match.att.partnerSessionId = att.sessionId;
    match.att.queuedAt = null;
    this.setAttachment(match.ws, match.att);

    const secret = this.getSecret();
    const exp = Date.now() + ROOM_TOKEN_TTL_MS;

    const [tokenA, tokenB] = await Promise.all([
      signToken<RoomTokenPayload>({ roomId, sessionId: att.sessionId, exp }, secret),
      signToken<RoomTokenPayload>({ roomId, sessionId: match.att.sessionId, exp }, secret),
    ]);

    this.ctx.waitUntil(
      this.env.DB.prepare('INSERT INTO chat_rooms (id, created_at) VALUES (?, ?)')
        .bind(roomId, Date.now())
        .run()
        .catch(() => {})
    );

    this.send(ws, {
      type: 'matched',
      roomId,
      partnerRole: match.att.role,
      partnerCountry: match.att.country,
      roomToken: tokenA,
    });

    this.send(match.ws, {
      type: 'matched',
      roomId,
      partnerRole: att.role,
      partnerCountry: att.country,
      roomToken: tokenB,
    });
  }

  private async broadcastDeck(req: BroadcastDeckRequest): Promise<boolean> {
    const uploaderWs = this.findSocketBySessionId(req.uploaderSessionId);
    const uploaderAtt = uploaderWs ? this.getAttachment(uploaderWs) : null;

    if (!uploaderWs || !uploaderAtt || uploaderAtt.roomId !== req.roomId) {
      return false;
    }

    const partnerWs = uploaderAtt.partnerSessionId
      ? this.findSocketBySessionId(uploaderAtt.partnerSessionId)
      : null;
    const partnerAtt = partnerWs ? this.getAttachment(partnerWs) : null;

    const secret = this.getSecret();
    const expiresAt = Date.now() + DECK_LINK_TTL_MS;

    const uploaderToken = await signToken<DeckTokenPayload>(
      {
        deckId: req.deckId,
        roomId: req.roomId,
        sessionId: uploaderAtt.sessionId,
        exp: expiresAt,
      },
      secret
    );

    const msgId = crypto.randomUUID();

    this.send(uploaderWs, {
      type: 'deck',
      id: msgId,
      sender: 'you',
      timestamp: req.createdAt,
      deck: {
        id: req.deckId,
        filename: req.filename,
        contentType: req.contentType,
        sizeBytes: req.sizeBytes,
        viewToken: uploaderToken,
        expiresAt,
      },
    });

    if (partnerWs && partnerAtt && partnerAtt.roomId === req.roomId) {
      const partnerToken = await signToken<DeckTokenPayload>(
        {
          deckId: req.deckId,
          roomId: req.roomId,
          sessionId: partnerAtt.sessionId,
          exp: expiresAt,
        },
        secret
      );

      this.send(partnerWs, {
        type: 'deck',
        id: msgId,
        sender: 'stranger',
        timestamp: req.createdAt,
        deck: {
          id: req.deckId,
          filename: req.filename,
          contentType: req.contentType,
          sizeBytes: req.sizeBytes,
          viewToken: partnerToken,
          expiresAt,
        },
      });
    }

    return true;
  }
}
