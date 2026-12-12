import { getCountryName } from './country';
import {
  signToken,
  verifyToken,
  type DeckTokenPayload,
  type RoomTokenPayload,
} from './crypto';
import { MatchmakerDO, type Env } from './matchmaker';

export { MatchmakerDO };

const MAX_PDF_BYTES = 10 * 1024 * 1024; // 10 MB
const DECK_LINK_TTL_MS = 1000 * 60 * 15; // 15 minutes

function getSecret(env: Env): string {
  return env.SIGNING_SECRET || 'dealstar-default-ephemeral-signing-key';
}

function getMatchmakerStub(env: Env): DurableObjectStub<MatchmakerDO> {
  const id = env.MATCHMAKER.idFromName('global-matchmaker');
  return env.MATCHMAKER.get(id);
}

function sanitizeFilename(name: string): string {
  const base = name.split(/[/\\]/).pop() || 'pitch-deck.pdf';
  const cleaned = base.replace(/[^a-zA-Z0-9._\- ]/g, '_').trim();
  const safe = cleaned.length > 0 ? cleaned.slice(0, 120) : 'pitch-deck.pdf';
  return safe.toLowerCase().endsWith('.pdf') ? safe : `${safe}.pdf`;
}

function hasPdfMagicBytes(bytes: Uint8Array): boolean {
  // "%PDF-" in ASCII: 0x25 0x50 0x44 0x46 0x2D
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  );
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

  if (file.size > MAX_PDF_BYTES) {
    return Response.json(
      { error: 'Pitch deck must be 10 MB or smaller.' },
      { status: 413 }
    );
  }

  const lowerName = file.name.toLowerCase();
  if (
    file.type &&
    file.type !== 'application/pdf' &&
    file.type !== 'application/octet-stream'
  ) {
    return Response.json({ error: 'Only PDF files are allowed.' }, { status: 415 });
  }
  if (!lowerName.endsWith('.pdf') && file.type !== 'application/pdf') {
    return Response.json({ error: 'Only PDF files are allowed.' }, { status: 415 });
  }

  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (!hasPdfMagicBytes(bytes)) {
    return Response.json(
      { error: 'Invalid PDF file format.' },
      { status: 415 }
    );
  }

  const deckId = crypto.randomUUID();
  const filename = sanitizeFilename(file.name);
  const r2Key = `decks/${auth.roomId}/${deckId}.pdf`;
  const createdAt = Date.now();

  await env.DECKS_BUCKET.put(r2Key, bytes, {
    httpMetadata: {
      contentType: 'application/pdf',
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
      'application/pdf',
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
      sizeBytes: bytes.byteLength,
      createdAt,
    }),
  });

  return Response.json({
    ok: true,
    deckId,
    filename,
    sizeBytes: bytes.byteLength,
  });
}

async function handleDeckFetch(
  request: Request,
  env: Env,
  deckId: string
): Promise<Response> {
  const url = new URL(request.url);
  const token = url.searchParams.get('token');
  if (!token) {
    return new Response('Missing access token.', { status: 401 });
  }

  const payload = await verifyToken<DeckTokenPayload>(token, getSecret(env));
  if (!payload || payload.deckId !== deckId) {
    return new Response('Access link is invalid or has expired.', { status: 403 });
  }

  const row = await env.DB.prepare(
    'SELECT id, room_id, filename, r2_key, size_bytes FROM pitch_decks WHERE id = ?'
  )
    .bind(deckId)
    .first<{
      id: string;
      room_id: string;
      filename: string;
      r2_key: string;
      size_bytes: number;
    }>();

  if (!row || row.room_id !== payload.roomId) {
    return new Response('Document not found.', { status: 404 });
  }

  const object = await env.DECKS_BUCKET.get(row.r2_key);
  if (!object) {
    return new Response('Document not found in storage.', { status: 404 });
  }

  const isDownload = url.searchParams.get('download') === '1';
  const disposition = isDownload ? 'attachment' : 'inline';

  const headers = new Headers();
  headers.set('Content-Type', 'application/pdf');
  headers.set(
    'Content-Disposition',
    `${disposition}; filename="${row.filename.replace(/"/g, '')}"`
  );
  headers.set('Cache-Control', 'private, no-store');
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
  const token = await signToken<DeckTokenPayload>(
    {
      deckId: row.id,
      roomId: row.room_id,
      sessionId: auth.sessionId,
      exp: expiresAt,
    },
    getSecret(env)
  );

  return Response.json({
    previewUrl: `/api/decks/${row.id}?token=${encodeURIComponent(token)}`,
    downloadUrl: `/api/decks/${row.id}?token=${encodeURIComponent(token)}&download=1`,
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

      const country = getCountryName(request.cf);
      const sessionId = crypto.randomUUID();

      const headers = new Headers(request.headers);
      headers.set('X-User-Country', country);
      headers.set('X-Session-Id', sessionId);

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
