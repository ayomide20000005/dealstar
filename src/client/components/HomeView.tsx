import { Logo } from './Logo';

interface HomeViewProps {
  onStart: () => void;
}

export function HomeView({ onStart }: HomeViewProps) {
  return (
    <main className="home">
      <div className="home-card">
        <div className="home-brand">
          <Logo size={40} />
          <h1 className="home-title">Dealstar</h1>
        </div>
        <button type="button" className="btn-start" onClick={onStart}>
          Start Chatting
        </button>
      </div>
    </main>
  );
}
