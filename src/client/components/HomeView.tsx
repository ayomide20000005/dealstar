import type { UserRole } from '../../shared/protocol';
import { Logo } from './Logo';

interface HomeViewProps {
  selectedRole: UserRole | null;
  onSelectRole: (role: UserRole) => void;
  onStart: () => void;
}

export function HomeView({
  selectedRole,
  onSelectRole,
  onStart,
}: HomeViewProps) {
  return (
    <main className="home">
      <div className="home-card">
        <div className="home-brand">
          <Logo size={40} />
          <h1 className="home-title">Dealstar</h1>
        </div>

        <div className="role-grid" role="radiogroup" aria-label="Role">
          <button
            type="button"
            role="radio"
            aria-checked={selectedRole === 'founder'}
            className={`role-option ${selectedRole === 'founder' ? 'role-option-selected' : ''}`}
            onClick={() => onSelectRole('founder')}
          >
            <span className="role-option-title">I&apos;m a Founder</span>
            <span className="role-option-sub">Connect with potential investors.</span>
          </button>

          <button
            type="button"
            role="radio"
            aria-checked={selectedRole === 'investor'}
            className={`role-option ${selectedRole === 'investor' ? 'role-option-selected' : ''}`}
            onClick={() => onSelectRole('investor')}
          >
            <span className="role-option-title">I&apos;m an Investor</span>
            <span className="role-option-sub">Connect with startup founders.</span>
          </button>
        </div>

        <button
          type="button"
          className="btn-start"
          disabled={!selectedRole}
          onClick={onStart}
        >
          Start Chatting
        </button>
      </div>
    </main>
  );
}
