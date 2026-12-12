import { useEffect, useRef, useState } from 'react';
import type { DeckAttachment, UserRole } from '../../shared/protocol';
import { DeckViewerModal } from './DeckViewerModal';
import { Logo } from './Logo';

export type ContactState = 'idle' | 'waiting' | 'requested' | 'revealed';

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
      kind: 'contact';
      id: string;
      contact: string;
    }
  | {
      kind: 'system';
      id: string;
      text: string;
    };

export type ChatStatus = 'connecting' | 'searching' | 'chatting' | 'ended';

interface ChatViewProps {
  userRole: UserRole | null;
  status: ChatStatus;
  partnerRole: UserRole | null;
  partnerCountry: string | null;
  items: ChatItem[];
  strangerTyping: boolean;
  uploadingDeck: boolean;
  errorNotice: string | null;
  contactState: ContactState;
  muted: boolean;
  onToggleMute: () => void;
  onSendMessage: (text: string) => void;
  onTyping: (isTyping: boolean) => void;
  onUploadDeck: (file: File) => void;
  onFetchDeckBytes: (deck: DeckAttachment) => Promise<ArrayBuffer>;
  onOfferContact: (contact: string) => void;
  onReport: () => void;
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
  return 'PDF';
}

export function ChatView({
  userRole,
  status,
  partnerRole,
  partnerCountry,
  items,
  strangerTyping,
  uploadingDeck,
  errorNotice,
  contactState,
  muted,
  onToggleMute,
  onSendMessage,
  onTyping,
  onUploadDeck,
  onFetchDeckBytes,
  onOfferContact,
  onReport,
  onNext,
  onExit,
}: ChatViewProps) {
  const [draft, setDraft] = useState('');
  const [previewDeck, setPreviewDeck] = useState<DeckAttachment | null>(null);
  const [showContactForm, setShowContactForm] = useState(false);
  const [contactDraft, setContactDraft] = useState('');
  const [confirmReport, setConfirmReport] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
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
    } else {
      // Immediately close any open viewer / popovers when chat ends or skips
      setPreviewDeck(null);
      setShowContactForm(false);
      setContactDraft('');
      setConfirmReport(false);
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

  const partnerRoleLabel =
    partnerRole === 'founder'
      ? 'Founder'
      : partnerRole === 'investor'
        ? 'Investor'
        : null;

  const partnerIdentity = partnerRoleLabel
    ? `${partnerRoleLabel} · ${partnerCountry || 'Unknown'}`
    : partnerCountry || 'Unknown';

  const waitingTarget = userRole === 'founder' ? 'an investor' : 'a founder';

  const headerStatusText =
    status === 'connecting'
      ? 'Connecting…'
      : status === 'searching'
        ? `Waiting for ${waitingTarget}…`
        : status === 'chatting'
          ? partnerIdentity
          : partnerRoleLabel
            ? `${partnerIdentity} · Ended`
            : 'Ended';

  return (
    <div className="chat-shell">
      <header className="chat-header">
        <button type="button" className="header-brand" onClick={onExit}>
          <Logo size={24} />
          <span>Dealstar</span>
        </button>

        <div className="header-right">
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
            <span className="header-country-text">{headerStatusText}</span>
          </div>

          <div className="header-actions">
            {canInteract && contactState !== 'revealed' && (
              <button
                type="button"
                className={`icon-btn ${contactState === 'requested' ? 'icon-btn-highlight' : ''}`}
                title="Share contact (mutual)"
                aria-label="Share contact"
                onClick={() => {
                  setConfirmReport(false);
                  setShowContactForm((s) => !s);
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                  <circle cx="9" cy="7" r="4" />
                  <line x1="19" y1="8" x2="19" y2="14" />
                  <line x1="22" y1="11" x2="16" y2="11" />
                </svg>
              </button>
            )}

            <button
              type="button"
              className="icon-btn"
              title={muted ? 'Unmute notifications' : 'Mute notifications'}
              aria-label={muted ? 'Unmute notifications' : 'Mute notifications'}
              onClick={onToggleMute}
            >
              {muted ? (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                  <line x1="23" y1="9" x2="17" y2="15" />
                  <line x1="17" y1="9" x2="23" y2="15" />
                </svg>
              ) : (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                  <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                </svg>
              )}
            </button>

            {canInteract && (
              <button
                type="button"
                className="icon-btn icon-btn-danger"
                title="Report user"
                aria-label="Report user"
                onClick={() => {
                  setShowContactForm(false);
                  setConfirmReport((r) => !r);
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" />
                  <line x1="4" y1="22" x2="4" y2="15" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </header>

      {canInteract && contactState === 'requested' && !showContactForm && (
        <div className="action-banner">
          <span>Partner wants to exchange contact info.</span>
          <button
            type="button"
            className="banner-btn banner-btn-primary"
            onClick={() => setShowContactForm(true)}
          >
            Share yours
          </button>
        </div>
      )}

      {canInteract && contactState === 'waiting' && !showContactForm && (
        <div className="action-banner">
          <span>Contact offered. Waiting for partner to share theirs…</span>
        </div>
      )}

      {canInteract && showContactForm && (
        <form
          className="action-banner action-banner-form"
          onSubmit={(e) => {
            e.preventDefault();
            const val = contactDraft.trim();
            if (!val) return;
            onOfferContact(val);
            setShowContactForm(false);
          }}
        >
          <input
            type="text"
            className="banner-input"
            placeholder="Email, LinkedIn, or WhatsApp…"
            value={contactDraft}
            onChange={(e) => setContactDraft(e.target.value)}
            maxLength={200}
            autoFocus
          />
          <button
            type="submit"
            className="banner-btn banner-btn-primary"
            disabled={contactDraft.trim().length === 0}
          >
            Share
          </button>
          <button
            type="button"
            className="banner-btn"
            onClick={() => setShowContactForm(false)}
          >
            Cancel
          </button>
        </form>
      )}

      {canInteract && confirmReport && (
        <div className="action-banner action-banner-danger">
          <span>Report this user and end chat?</span>
          <div className="banner-actions">
            <button
              type="button"
              className="banner-btn banner-btn-danger"
              onClick={() => {
                setConfirmReport(false);
                onReport();
              }}
            >
              Report
            </button>
            <button
              type="button"
              className="banner-btn"
              onClick={() => setConfirmReport(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <main className="chat-messages">
        {status === 'searching' || status === 'connecting' ? (
          <div className="chat-center-notice">
            <span className="spinner" aria-hidden="true" />
            <p>
              {status === 'connecting'
                ? 'Connecting…'
                : `Waiting for ${waitingTarget}…`}
            </p>
          </div>
        ) : (
          <div className="messages-list">
            {items.map((item) => {
              if (item.kind === 'contact') {
                return (
                  <div key={item.id} className="contact-card">
                    <div className="contact-card-info">
                      <span className="contact-card-label">
                        {partnerRoleLabel || 'Partner'}&apos;s contact
                      </span>
                      <span className="contact-card-value">{item.contact}</span>
                    </div>
                    <button
                      type="button"
                      className="banner-btn"
                      onClick={() => {
                        void navigator.clipboard?.writeText(item.contact);
                        setCopiedId(item.id);
                        window.setTimeout(() => setCopiedId(null), 2000);
                      }}
                    >
                      {copiedId === item.id ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                );
              }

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
                            {formatBytes(item.deck.sizeBytes)} · View only
                          </span>
                        </div>
                      </div>
                      <div className="deck-actions">
                        <button
                          type="button"
                          className="deck-btn deck-btn-primary"
                          onClick={() => setPreviewDeck(item.deck)}
                        >
                          View Pitch Deck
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
            accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            className="sr-only"
            onChange={handleFileChange}
            disabled={!canInteract || uploadingDeck}
          />

          <button
            type="button"
            className="btn-attach"
            title="Share view-only pitch deck (PDF or DOCX, max 10 MB)"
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

      {previewDeck && status === 'chatting' && (
        <DeckViewerModal
          deck={previewDeck}
          fetchDeckBytes={onFetchDeckBytes}
          onClose={() => setPreviewDeck(null)}
        />
      )}
    </div>
  );
}
