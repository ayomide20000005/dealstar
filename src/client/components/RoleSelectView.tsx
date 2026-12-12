import type { UserRole } from '../../shared/protocol';

interface RoleSelectViewProps {
  onSelect: (role: UserRole) => void;
}

export function RoleSelectView({ onSelect }: RoleSelectViewProps) {
  return (
    <main className="home">
      <div className="role-grid">
        <button
          type="button"
          className="role-option"
          onClick={() => onSelect('founder')}
        >
          <span className="role-option-title">I&apos;m a Founder</span>
          <span className="role-option-sub">Connect with potential investors.</span>
        </button>

        <button
          type="button"
          className="role-option"
          onClick={() => onSelect('investor')}
        >
          <span className="role-option-title">I&apos;m an Investor</span>
          <span className="role-option-sub">Connect with startup founders.</span>
        </button>
      </div>
    </main>
  );
}
