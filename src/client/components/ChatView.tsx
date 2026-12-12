import { useEffect, useRef, useState } from 'react';
import type { DeckAttachment } from '../../shared/protocol';
import { Logo } from './Logo';

export type ChatItem =
  | {
      kind: 'message';
      id: string;
      sender: 'you' | 'stranger';
      text: string;
      timestamp: number;
    }
  | {
      kind: 'deck';
      id: string;
      sender: 'you' | 'stranger';
      deck: DeckAttachment;
      timestamp: number;
    }
  | {
      kind: 'system';
      id: string;
      text: string;
    };

export type ChatStatus = 'connecting' | 'searching' | 'chatting' | 'ended';

interface ChatViewProps {
  status: ChatStatus;
  partnerCountry: string | null;
  items: ChatItem[];
  strangerTyping: boolean;
  uploadingDeck: boolean;
  errorNotice: string | null;
  onSendMessage: (text: string) => void;
  onTyping: (isTyping: boolean) => void;
  onUploadDeck: (file: File) => void;
  onRefreshDeck: (deckId: string) => Promise<DeckAttachment | null>;
  onNext: () => void;
  onExit: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getDocBadge(filename: string, contentType: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.docx') || contentType.includes('wordprocessingml')) return 'DOCX';
  if (lower.endsWith('.doc') || contentType === 'application/msword') return 'DOC';
  return 'PDF';
}

function isPdfDeck(deck: DeckAttachment): boolean {
  return (
    deck.contentType === 'application/pdf' ||
    deck.filename.toLowerCase().endsWith('.pdf')
  );
}

export function ChatView({
  status,
  partnerCountry,
  items,
  strangerTyping,
  uploadingDeck,
  errorNotice,
  onSendMessage,
  onTyping,
  onUploadDeck,
  onRefreshDeck,
  onNext,
  onExit,
}: ChatViewProps) {
  const [draft, setDraft] = useState('');
  const [previewDeck, setPreviewDeck] = useState<DeckAttachment | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const typingTimerRef = useRef<number | null>(null);
  const isTypingRef = useRef(false);

  const canInteract = status === 'chatting';

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [items, strangerTyping, status]);

  useEffect(() => {
    if (status === 'chatting') {
      inputRef.current?.focus();
    }
  }, [status]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (previewDeck) {
          setPreviewDeck(null);
          return;
        }
        e.preventDefault();
        onNext();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onNext, previewDeck]);

  const stopTyping = () => {
    if (typingTimerRef.current !== null) {
      window.clearTimeout(typingTimerRef.current);
      typingTimerRef.current = null;
    }
    if (isTypingRef.current) {
      isTypingRef.current = false;
      onTyping(false);
    }
  };

  const handleDraftChange = (value: string) => {
    setDraft(value);
    if (!canInteract) return;

    if (value.trim().length > 0) {
      if (!isTypingRef.current) {
        isTypingRef.current = true;
        onTyping(true);
      }
      if (typingTimerRef.current !== null) {
        window.clearTimeout(typingTimerRef.current);
      }
      typingTimerRef.current = window.setTimeout(() => {
        isTypingRef.current = false;
        onTyping(false);
      }, 1500);
    } else {
      stopTyping();
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canInteract) return;
    const text = draft.trim();
    if (!text) return;
    onSendMessage(text);
    setDraft('');
    stopTyping();
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !canInteract) return;
    onUploadDeck(file);
  };

  const openDeckPreview = async (deck: DeckAttachment) => {
    if (Date.now() > deck.expiresAt - 15_000) {
      const refreshed = await onRefreshDeck(deck.id);
      setPreviewDeck(refreshed ?? deck);
      return;
    }
    setPreviewDeck(deck);
  };

  const downloadDeck = async (deck: DeckAttachment) => {
    let targetUrl = deck.downloadUrl;
    if (Date.now() > deck.expiresAt - 15_000) {
      const refreshed = await onRefreshDeck(deck.id);
      if (refreshed) {
        targetUrl = refreshed.downloadUrl;
      }
    }
    const a = document.createElement('a');
    a.href = targetUrl;
    a.download = deck.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const headerStatusText =
    status === 'connecting'
      ? 'Connecting…'
      : status === 'searching'
        ? 'Finding a stranger…'
        : status === 'chatting'
          ? partnerCountry || 'Unknown'
          : partnerCountry
            ? `${partnerCountry} · Ended`
            : 'Ended';

  return (
    <div className="chat-shell">
      <header className="chat-header">
        <button type="button" className="header-brand" onClick={onExit}>
          <Logo size={24} />
          <span>Dealstar</span>
        </button>

        <div className="header-country" aria-live="polite">
          <span
            className={`status-dot ${
              status === 'chatting'
                ? 'dot-live'
                : status === 'searching' || status === 'connecting'
                  ? 'dot-searching'
                  : 'dot-ended'
            }`}
          />
          <span>{headerStatusText}</span>
        </div>
      </header>

      <main className="chat-messages">
        {status === 'searching' || status === 'connecting' ? (
          <div className="chat-center-notice">
            <span className="spinner" aria-hidden="true" />
            <p>{status === 'connecting' ? 'Connecting…' : 'Looking for someone to chat with…'}</p>
          </div>
        ) : (
          <div className="messages-list">
            {items.map((item) => {
              if (item.kind === 'system') {
                return (
                  <div key={item.id} className="system-line">
                    {item.text}
                  </div>
                );
              }

              if (item.kind === 'deck') {
                const isYou = item.sender === 'you';
                const badge = getDocBadge(item.deck.filename, item.deck.contentType);
                const canPreview = isPdfDeck(item.deck);
                return (
                  <div
                    key={item.id}
                    className={`msg-row ${isYou ? 'msg-you' : 'msg-stranger'}`}
                  >
                    <div className="deck-card">
                      <div className="deck-meta">
                        <span className="deck-badge">{badge}</span>
                        <div className="deck-info">
                          <span className="deck-name" title={item.deck.filename}>
                            {item.deck.filename}
                          </span>
                          <span className="deck-size">
                            {formatBytes(item.deck.sizeBytes)}
                          </span>
                        </div>
                      </div>
                      <div className="deck-actions">
                        {canPreview && (
                          <button
                            type="button"
                            className="deck-btn"
                            onClick={() => openDeckPreview(item.deck)}
                          >
                            Preview
                          </button>
                        )}
                        <button
                          type="button"
                          className="deck-btn deck-btn-primary"
                          onClick={() => downloadDeck(item.deck)}
                        >
                          Download
                        </button>
                      </div>
                    </div>
                  </div>
                );
              }

              const isYou = item.sender === 'you';
              return (
                <div
                  key={item.id}
                  className={`msg-row ${isYou ? 'msg-you' : 'msg-stranger'}`}
                >
                  <div className="msg-bubble">{item.text}</div>
                </div>
              );
            })}

            {strangerTyping && status === 'chatting' && (
              <div className="typing-line">Stranger is typing…</div>
            )}

            {status === 'ended' && (
              <div className="system-line system-ended">
                Stranger left the chat.
              </div>
            )}

            <div ref={bottomRef} />
          </div>
        )}
      </main>

      {errorNotice && (
        <div className="error-bar" role="alert">
          {errorNotice}
        </div>
      )}

      <footer className="chat-footer">
        <form className="composer" onSubmit={handleSubmit}>
          <button
            type="button"
            className="btn-next"
            onClick={() => {
              stopTyping();
              setDraft('');
              setPreviewDeck(null);
              onNext();
            }}
          >
            Next
            <span className="kbd-hint">Esc</span>
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            className="sr-only"
            onChange={handleFileChange}
            disabled={!canInteract || uploadingDeck}
          />

          <button
            type="button"
            className="btn-attach"
            title="Share pitch deck (PDF, DOC, or DOCX, max 10 MB)"
            aria-label="Share pitch deck document"
            disabled={!canInteract || uploadingDeck}
            onClick={() => fileInputRef.current?.click()}
          >
            {uploadingDeck ? (
              <span className="spinner spinner-sm" aria-hidden="true" />
            ) : (
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
              </svg>
            )}
          </button>

          <input
            ref={inputRef}
            type="text"
            className="msg-input"
            placeholder={canInteract ? 'Say something…' : 'Waiting for a match…'}
            value={draft}
            onChange={(e) => handleDraftChange(e.target.value)}
            disabled={!canInteract}
            maxLength={2000}
            autoComplete="off"
          />

          <button
            type="submit"
            className="btn-send"
            disabled={!canInteract || draft.trim().length === 0}
          >
            Send
          </button>
        </form>
      </footer>

      {previewDeck && (
        <div
          className="modal-backdrop"
          onClick={() => setPreviewDeck(null)}
          role="dialog"
          aria-modal="true"
          aria-label={previewDeck.filename}
        >
          <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span className="modal-title">{previewDeck.filename}</span>
              <div className="modal-actions">
                <button
                  type="button"
                  className="deck-btn deck-btn-primary"
                  onClick={() => downloadDeck(previewDeck)}
                >
                  Download
                </button>
                <button
                  type="button"
                  className="deck-btn"
                  onClick={() => setPreviewDeck(null)}
                >
                  Close
                </button>
              </div>
            </div>
            <iframe
              src={previewDeck.previewUrl}
              title={previewDeck.filename}
              className="pdf-frame"
            />
          </div>
        </div>
      )}
    </div>
  );
}
