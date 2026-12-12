import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ClientMessage,
  DeckAttachment,
  ServerMessage,
  UserRole,
} from '../shared/protocol';
import { ChatView, type ChatItem, type ChatStatus } from './components/ChatView';
import { HomeView } from './components/HomeView';
import { RoleSelectView } from './components/RoleSelectView';

const MAX_DECK_BYTES = 10 * 1024 * 1024;
const ALLOWED_EXTENSIONS = ['.pdf', '.docx'];
const ALLOWED_MIMES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '',
]);

function getWsUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/api/ws`;
}

export function App() {
  const [view, setView] = useState<'home' | 'role' | 'chat'>('home');
  const [userRole, setUserRole] = useState<UserRole | null>(null);
  const [status, setStatus] = useState<ChatStatus>('connecting');
  const [partnerRole, setPartnerRole] = useState<UserRole | null>(null);
  const [partnerCountry, setPartnerCountry] = useState<string | null>(null);
  const [items, setItems] = useState<ChatItem[]>([]);
  const [strangerTyping, setStrangerTyping] = useState(false);
  const [uploadingDeck, setUploadingDeck] = useState(false);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const roomTokenRef = useRef<string | null>(null);
  const userRoleRef = useRef<UserRole | null>(null);
  const pingIntervalRef = useRef<number | null>(null);
  const errorTimerRef = useRef<number | null>(null);

  const showError = useCallback((message: string) => {
    setErrorNotice(message);
    if (errorTimerRef.current !== null) {
      window.clearTimeout(errorTimerRef.current);
    }
    errorTimerRef.current = window.setTimeout(() => {
      setErrorNotice(null);
    }, 4500);
  }, []);

  const sendWs = useCallback((msg: ClientMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }, []);

  const closeSocket = useCallback(() => {
    if (pingIntervalRef.current !== null) {
      window.clearInterval(pingIntervalRef.current);
      pingIntervalRef.current = null;
    }
    const ws = wsRef.current;
    wsRef.current = null;
    roomTokenRef.current = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
    }
  }, []);

  const connectAndSearch = useCallback(
    (role: UserRole) => {
      closeSocket();
      userRoleRef.current = role;
      setStatus('connecting');
      setPartnerRole(null);
      setPartnerCountry(null);
      setItems([]);
      setStrangerTyping(false);
      setErrorNotice(null);

      const ws = new WebSocket(getWsUrl());
      wsRef.current = ws;

      ws.onopen = () => {
        pingIntervalRef.current = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' } satisfies ClientMessage));
          }
        }, 25_000);
      };

      ws.onmessage = (event) => {
        if (typeof event.data !== 'string') return;
        let msg: ServerMessage;
        try {
          msg = JSON.parse(event.data) as ServerMessage;
        } catch {
          return;
        }

        switch (msg.type) {
          case 'connected': {
            ws.send(JSON.stringify({ type: 'find', role } satisfies ClientMessage));
            break;
          }
          case 'searching': {
            roomTokenRef.current = null;
            setStatus('searching');
            setPartnerRole(null);
            setPartnerCountry(null);
            setItems([]);
            setStrangerTyping(false);
            break;
          }
          case 'matched': {
            roomTokenRef.current = msg.roomToken;
            setStatus('chatting');
            setPartnerRole(msg.partnerRole);
            setPartnerCountry(msg.partnerCountry);
            setStrangerTyping(false);
            const roleLabel = msg.partnerRole === 'founder' ? 'Founder' : 'Investor';
            setItems([
              {
                kind: 'system',
                id: `matched-${msg.roomId}`,
                text: `Connected with ${roleLabel} · ${msg.partnerCountry}.`,
              },
            ]);
            break;
          }
        case 'message': {
          setStrangerTyping(false);
          setItems((prev) => [
            ...prev,
            {
              kind: 'message',
              id: msg.id,
              sender: msg.sender,
              text: msg.text,
              timestamp: msg.timestamp,
            },
          ]);
          break;
        }
        case 'deck': {
          setItems((prev) => [
            ...prev,
            {
              kind: 'deck',
              id: msg.id,
              sender: msg.sender,
              deck: msg.deck,
              timestamp: msg.timestamp,
            },
          ]);
          break;
        }
        case 'typing': {
          setStrangerTyping(msg.isTyping);
          break;
        }
        case 'stranger_left': {
          roomTokenRef.current = null;
          setStrangerTyping(false);
          setStatus('ended');
          // Immediately wipe all shared pitch decks from the chat screen
          setItems((prev) => prev.filter((item) => item.kind !== 'deck'));
          break;
        }
        case 'error': {
          showError(msg.message);
          break;
        }
      }
    };

    ws.onclose = () => {
      if (pingIntervalRef.current !== null) {
        window.clearInterval(pingIntervalRef.current);
        pingIntervalRef.current = null;
      }
      if (wsRef.current === ws) {
        roomTokenRef.current = null;
        setStrangerTyping(false);
        setStatus('ended');
        setItems((prev) => prev.filter((item) => item.kind !== 'deck'));
      }
    };

    ws.onerror = () => {
      showError('Connection error. Click Next to reconnect.');
    };
  }, [closeSocket, showError]);

  useEffect(() => {
    return () => {
      closeSocket();
      if (errorTimerRef.current !== null) {
        window.clearTimeout(errorTimerRef.current);
      }
    };
  }, [closeSocket]);

  const handleStart = () => {
    setView('role');
  };

  const handleSelectRole = (role: UserRole) => {
    setUserRole(role);
    setView('chat');
    connectAndSearch(role);
  };

  const handleExit = () => {
    sendWs({ type: 'leave' });
    closeSocket();
    userRoleRef.current = null;
    setUserRole(null);
    setView('home');
    setItems([]);
    setPartnerRole(null);
    setPartnerCountry(null);
    setStrangerTyping(false);
    setErrorNotice(null);
  };

  const handleNext = useCallback(() => {
    const activeRole = userRoleRef.current;
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      if (activeRole) {
        connectAndSearch(activeRole);
      }
      return;
    }
    roomTokenRef.current = null;
    setPartnerRole(null);
    setPartnerCountry(null);
    setItems([]);
    setStrangerTyping(false);
    setStatus('searching');
    ws.send(JSON.stringify({ type: 'next' } satisfies ClientMessage));
  }, [connectAndSearch]);

  const handleSendMessage = useCallback(
    (text: string) => {
      sendWs({ type: 'message', text });
    },
    [sendWs]
  );

  const handleTyping = useCallback(
    (isTyping: boolean) => {
      sendWs({ type: 'typing', isTyping });
    },
    [sendWs]
  );

  const handleUploadDeck = useCallback(
    async (file: File) => {
      const token = roomTokenRef.current;
      if (!token) {
        showError('Connect to a conversation before sharing a pitch deck.');
        return;
      }

      const lowerName = file.name.toLowerCase();
      const hasValidExt = ALLOWED_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
      const mime = (file.type || '').toLowerCase();
      if (!hasValidExt || mime.startsWith('image/') || !ALLOWED_MIMES.has(mime)) {
        showError('Only PDF or DOCX pitch deck documents are allowed.');
        return;
      }

      if (file.size === 0) {
        showError('Selected file is empty.');
        return;
      }

      if (file.size > MAX_DECK_BYTES) {
        showError('Pitch deck must be 10 MB or smaller.');
        return;
      }

      setUploadingDeck(true);
      try {
        const formData = new FormData();
        formData.append('file', file);

        const res = await fetch('/api/decks/upload', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
          },
          body: formData,
        });

        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          showError(data.error || 'Failed to upload pitch deck.');
        }
      } catch {
        showError('Upload failed. Please try again.');
      } finally {
        setUploadingDeck(false);
      }
    },
    [showError]
  );

  const handleFetchDeckBytes = useCallback(
    async (deck: DeckAttachment): Promise<ArrayBuffer> => {
      const roomToken = roomTokenRef.current;
      if (!roomToken) {
        throw new Error('Conversation ended. Document was wiped.');
      }

      let viewToken = deck.viewToken;
      if (Date.now() > deck.expiresAt - 15_000) {
        const refreshRes = await fetch(`/api/decks/${deck.id}/refresh`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${roomToken}`,
          },
        });
        if (!refreshRes.ok) {
          throw new Error('Document is no longer available.');
        }
        const refreshed = (await refreshRes.json()) as {
          viewToken: string;
          expiresAt: number;
        };
        viewToken = refreshed.viewToken;
        setItems((prev) =>
          prev.map((item) =>
            item.kind === 'deck' && item.deck.id === deck.id
              ? {
                  ...item,
                  deck: {
                    ...item.deck,
                    viewToken: refreshed.viewToken,
                    expiresAt: refreshed.expiresAt,
                  },
                }
              : item
          )
        );
      }

      const res = await fetch(`/api/decks/${deck.id}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${roomToken}`,
          'X-Deck-Token': viewToken,
        },
        cache: 'no-store',
      });

      if (!res.ok) {
        throw new Error('Document is no longer available.');
      }

      return res.arrayBuffer();
    },
    []
  );

  if (view === 'home') {
    return <HomeView onStart={handleStart} />;
  }

  if (view === 'role') {
    return <RoleSelectView onSelect={handleSelectRole} />;
  }

  return (
    <ChatView
      userRole={userRole}
      status={status}
      partnerRole={partnerRole}
      partnerCountry={partnerCountry}
      items={items}
      strangerTyping={strangerTyping}
      uploadingDeck={uploadingDeck}
      errorNotice={errorNotice}
      onSendMessage={handleSendMessage}
      onTyping={handleTyping}
      onUploadDeck={handleUploadDeck}
      onFetchDeckBytes={handleFetchDeckBytes}
      onNext={handleNext}
      onExit={handleExit}
    />
  );
}
