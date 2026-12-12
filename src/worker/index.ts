import { getCountryName } from './country';
import {
  hashIp,
  signToken,
  verifyToken,
  type DeckTokenPayload,
  type RoomTokenPayload,
} from './crypto';
import { MatchmakerDO, type Env } from './matchmaker';

export { MatchmakerDO };

const MAX_DECK_BYTES = 10 * 1024 * 1024; // 10 MB
const DECK_LINK_TTL_MS = 1000 * 60 * 15; // 15 minutes

type AllowedDocType = {
  ext: '.pdf' | '.docx';
  mime: string;
};

const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/octet-stream',
  '',
]);

function getSecret(env: Env): string {
  return env.SIGNING_SECRET || 'dealstar-default-ephemeral-signing-key';
}

function getMatchmakerStub(env: Env): DurableObjectStub<MatchmakerDO> {
  const id = env.MATCHMAKER.idFromName('global-matchmaker');
  return env.MATCHMAKER.get(id);
}

function sanitizeFilename(name: string, ext: '.pdf' | '.docx'): string {
  const base = name.split(/[/\\]/).pop() || `pitch-deck${ext}`;
  const cleaned = base.replace(/[^a-zA-Z0-9._\- ]/g, '_').trim();
  const safe = cleaned.length > 0 ? cleaned.slice(0, 120) : `pitch-deck${ext}`;
  return safe.toLowerCase().endsWith(ext) ? safe : `${safe}${ext}`;
}

function hasPdfMagicBytes(bytes: Uint8Array): boolean {
  // "%PDF-"
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  );
}

function hasDocxMagicBytes(bytes: Uint8Array): boolean {
  // ZIP header: PK\x03\x04
  if (
    bytes.length < 30 ||
    bytes[0] !== 0x50 ||
    bytes[1] !== 0x4b ||
    bytes[2] !== 0x03 ||
    bytes[3] !== 0x04
  ) {
    return false;
  }
  const sample = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 65536)));
  return sample.includes('word/') || sample.includes('[Content_Types].xml');
}

function detectAllowedDocument(
  filename: string,
  mimeType: string,
  bytes: Uint8Array
): AllowedDocType | null {
  const lower = filename.toLowerCase();
  const mime = (mimeType || '').toLowerCase();

  if (mime.startsWith('image/') || !ALLOWED_MIME_TYPES.has(mime)) {
    return null;
  }

  if (lower.endsWith('.pdf') && hasPdfMagicBytes(bytes)) {
    return { ext: '.pdf', mime: 'application/pdf' };
  }

  if (lower.endsWith('.docx') && hasDocxMagicBytes(bytes)) {
    return {
      ext: '.docx',
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
  }

  return null;
}

async function verifyRoomAuth(
  request: Request,
  env: Env
): Promise<RoomTokenPayload | null> {
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return null;
  const token = auth.slice('Bearer '.length).trim();
  if (!token) return null;

  const payload = await verifyToken<RoomTokenPayload>(token, getSecret(env));
  if (!payload) return null;

  const stub = getMatchmakerStub(env);
  const res = await stub.fetch('https://matchmaker/internal/verify-room', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      roomId: payload.roomId,
      sessionId: payload.sessionId,
    }),
  });

  if (!res.ok) return null;
  const data = (await res.json()) as { authorized: boolean };
  return data.authorized ? payload : null;
}

async function handleDeckUpload(request: Request, env: Env): Promise<Response> {
  const auth = await verifyRoomAuth(request, env);
  if (!auth) {
    return Response.json(
      { error: 'Active conversation authorization required.' },
      { status: 401 }
    );
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return Response.json({ error: 'Invalid upload payload.' }, { status: 400 });
  }

  const rawFile = formData.get('file') as unknown;
  if (
    !rawFile ||
    typeof rawFile === 'string' ||
    typeof (rawFile as File).arrayBuffer !== 'function'
  ) {
    return Response.json({ error: 'No PDF file provided.' }, { status: 400 });
  }
  const file = rawFile as File;

  if (file.size === 0) {
    return Response.json({ error: 'File is empty.' }, { status: 400 });
  }

  if (file.size > MAX_DECK_BYTES) {
    return Response.json(
      { error: 'Pitch deck must be 10 MB or smaller.' },
      { status: 413 }
    );
  }

  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const docType = detectAllowedDocument(file.name, file.type, bytes);
  if (!docType) {
    return Response.json(
      { error: 'Only PDF or DOCX pitch deck documents are allowed.' },
      { status: 415 }
    );
  }

  const deckId = crypto.randomUUID();
  const filename = sanitizeFilename(file.name, docType.ext);
  const r2Key = `decks/${auth.roomId}/${deckId}${docType.ext}`;
  const createdAt = Date.now();

  await env.DECKS_BUCKET.put(r2Key, bytes, {
    httpMetadata: {
      contentType: docType.mime,
    },
    customMetadata: {
      roomId: auth.roomId,
      filename,
    },
  });

  await env.DB.prepare(
    `INSERT INTO pitch_decks (id, room_id, uploader_session_id, filename, content_type, size_bytes, r2_key, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      deckId,
      auth.roomId,
      auth.sessionId,
      filename,
      docType.mime,
      bytes.byteLength,
      r2Key,
      createdAt
    )
    .run();

  const stub = getMatchmakerStub(env);
  await stub.fetch('https://matchmaker/internal/broadcast-deck', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      roomId: auth.roomId,
      uploaderSessionId: auth.sessionId,
      deckId,
      filename,
      contentType: docType.mime,
      sizeBytes: bytes.byteLength,
      createdAt,
    }),
  });

  return Response.json({
    ok: true,
    deckId,
    filename,
    contentType: docType.mime,
    sizeBytes: bytes.byteLength,
  });
}

async function handleDeckFetch(
  request: Request,
  env: Env,
  deckId: string
): Promise<Response> {
  // Require BOTH live active room authorization AND expiring deck token.
  // The moment either user clicks Next / leaves / disconnects, access is revoked immediately.
  const roomAuth = await verifyRoomAuth(request, env);
  if (!roomAuth) {
    return new Response('Conversation ended. Document is no longer available.', {
      status: 401,
    });
  }

  const deckToken = request.headers.get('X-Deck-Token');
  if (!deckToken) {
    return new Response('Missing view token.', { status: 401 });
  }

  const payload = await verifyToken<DeckTokenPayload>(deckToken, getSecret(env));
  if (
    !payload ||
    payload.deckId !== deckId ||
    payload.roomId !== roomAuth.roomId ||
    payload.sessionId !== roomAuth.sessionId
  ) {
    return new Response('View link is invalid or has expired.', { status: 403 });
  }

  const row = await env.DB.prepare(
    'SELECT id, room_id, filename, content_type, r2_key, size_bytes FROM pitch_decks WHERE id = ?'
  )
    .bind(deckId)
    .first<{
      id: string;
      room_id: string;
      filename: string;
      content_type: string;
      r2_key: string;
      size_bytes: number;
    }>();

  if (!row || row.room_id !== roomAuth.roomId) {
    return new Response('Document has been wiped.', { status: 404 });
  }

  const object = await env.DECKS_BUCKET.get(row.r2_key);
  if (!object) {
    return new Response('Document has been wiped.', { status: 404 });
  }

  const headers = new Headers();
  headers.set('Content-Type', row.content_type || 'application/octet-stream');
  headers.set('Content-Disposition', 'inline');
  headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  headers.set('Pragma', 'no-cache');
  headers.set('X-Content-Type-Options', 'nosniff');

  return new Response(object.body, { status: 200, headers });
}

async function handleDeckRefresh(
  request: Request,
  env: Env,
  deckId: string
): Promise<Response> {
  const auth = await verifyRoomAuth(request, env);
  if (!auth) {
    return Response.json({ error: 'Unauthorized.' }, { status: 401 });
  }

  const row = await env.DB.prepare(
    'SELECT id, room_id FROM pitch_decks WHERE id = ? AND room_id = ?'
  )
    .bind(deckId, auth.roomId)
    .first<{ id: string; room_id: string }>();

  if (!row) {
    return Response.json({ error: 'Document not found.' }, { status: 404 });
  }

  const expiresAt = Date.now() + DECK_LINK_TTL_MS;
  const viewToken = await signToken<DeckTokenPayload>(
    {
      deckId: row.id,
      roomId: row.room_id,
      sessionId: auth.sessionId,
      exp: expiresAt,
    },
    getSecret(env)
  );

  return Response.json({
    viewToken,
    expiresAt,
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/api/ws') {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return new Response('Expected WebSocket upgrade.', { status: 426 });
      }

      const rawIp = request.headers.get('CF-Connecting-IP') || 'unknown';
      const ipHash = await hashIp(rawIp, getSecret(env));

      // Check 24h abuse reports for this hashed IP (raw IP is never stored)
      if (rawIp !== 'unknown') {
        const since = Date.now() - 1000 * 60 * 60 * 24;
        const countRow = await env.DB.prepare(
          'SELECT COUNT(*) as cnt FROM user_reports WHERE reported_ip_hash = ? AND created_at > ?'
        )
          .bind(ipHash, since)
          .first<{ cnt: number }>()
          .catch(() => null);

        if (countRow && countRow.cnt >= 3) {
          return new Response('Temporarily restricted due to reports.', {
            status: 429,
          });
        }
      }

      const country = getCountryName(request.cf);
      const sessionId = crypto.randomUUID();

      const headers = new Headers(request.headers);
      headers.set('X-User-Country', country);
      headers.set('X-Session-Id', sessionId);
      headers.set('X-Ip-Hash', ipHash);

      const stub = getMatchmakerStub(env);
      return stub.fetch(new Request(request.url, { headers, method: request.method }));
    }

    if (url.pathname === '/api/decks/upload' && request.method === 'POST') {
      return handleDeckUpload(request, env);
    }

    const refreshMatch = url.pathname.match(/^\/api\/decks\/([a-f0-9-]+)\/refresh$/i);
    if (refreshMatch && request.method === 'POST') {
      return handleDeckRefresh(request, env, refreshMatch[1]);
    }

    const deckMatch = url.pathname.match(/^\/api\/decks\/([a-f0-9-]+)$/i);
    if (deckMatch && request.method === 'GET') {
      return handleDeckFetch(request, env, deckMatch[1]);
    }

    if (url.pathname === '/api/health') {
      return Response.json({ ok: true });
    }

    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
