import { useCallback, useEffect, useRef, useState } from 'react';
import type { ClientMessage, DeckAttachment, ServerMessage } from '../shared/protocol';
import { ChatView, type ChatItem, type ChatStatus } from './components/ChatView';
import { HomeView } from './components/HomeView';

const MAX_DECK_BYTES = 10 * 1024 * 1024;
const ALLOWED_EXTENSIONS = ['.pdf', '.doc', '.docx'];
const ALLOWED_MIMES = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '',
]);

function getWsUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/api/ws`;
}

export function App() {
  const [view, setView] = useState<'home' | 'chat'>('home');
  const [status, setStatus] = useState<ChatStatus>('connecting');
  const [partnerCountry, setPartnerCountry] = useState<string | null>(null);
  const [items, setItems] = useState<ChatItem[]>([]);
  const [strangerTyping, setStrangerTyping] = useState(false);
  const [uploadingDeck, setUploadingDeck] = useState(false);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const roomTokenRef = useRef<string | null>(null);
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

  const connectAndSearch = useCallback(() => {
    closeSocket();
    setStatus('connecting');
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
          ws.send(JSON.stringify({ type: 'find' } satisfies ClientMessage));
          break;
        }
        case 'searching': {
          roomTokenRef.current = null;
          setStatus('searching');
          setPartnerCountry(null);
          setItems([]);
          setStrangerTyping(false);
          break;
        }
        case 'matched': {
          roomTokenRef.current = msg.roomToken;
          setStatus('chatting');
          setPartnerCountry(msg.partnerCountry);
          setStrangerTyping(false);
          setItems([
            {
              kind: 'system',
              id: `matched-${msg.roomId}`,
              text: `Connected with someone from ${msg.partnerCountry}.`,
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
    setView('chat');
    connectAndSearch();
  };

  const handleExit = () => {
    sendWs({ type: 'leave' });
    closeSocket();
    setView('home');
    setItems([]);
    setPartnerCountry(null);
    setStrangerTyping(false);
    setErrorNotice(null);
  };

  const handleNext = useCallback(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      connectAndSearch();
      return;
    }
    roomTokenRef.current = null;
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
        showError('Only PDF, DOC, or DOCX pitch deck documents are allowed.');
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

  const handleRefreshDeck = useCallback(
    async (deckId: string): Promise<DeckAttachment | null> => {
      const token = roomTokenRef.current;
      if (!token) return null;

      try {
        const res = await fetch(`/api/decks/${deckId}/refresh`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });
        if (!res.ok) return null;
        const data = (await res.json()) as {
          previewUrl: string;
          downloadUrl: string;
          expiresAt: number;
        };

        let updated: DeckAttachment | null = null;
        setItems((prev) =>
          prev.map((item) => {
            if (item.kind === 'deck' && item.deck.id === deckId) {
              updated = {
                ...item.deck,
                previewUrl: data.previewUrl,
                downloadUrl: data.downloadUrl,
                expiresAt: data.expiresAt,
              };
              return { ...item, deck: updated };
            }
            return item;
          })
        );
        return updated;
      } catch {
        return null;
      }
    },
    []
  );

  if (view === 'home') {
    return <HomeView onStart={handleStart} />;
  }

  return (
    <ChatView
      status={status}
      partnerCountry={partnerCountry}
      items={items}
      strangerTyping={strangerTyping}
      uploadingDeck={uploadingDeck}
      errorNotice={errorNotice}
      onSendMessage={handleSendMessage}
      onTyping={handleTyping}
      onUploadDeck={handleUploadDeck}
      onRefreshDeck={handleRefreshDeck}
      onNext={handleNext}
      onExit={handleExit}
    />
  );
}
