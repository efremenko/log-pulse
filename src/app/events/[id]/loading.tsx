import { AppHeader } from '@/components/AppHeader';

export default function EventCardLoading() {
  return (
    <>
      <AppHeader />
      <main id="main-content" className="container page" aria-busy="true">
        <div className="stack stack--sm" style={{ marginBottom: 20 }}>
          <span className="skeleton" style={{ width: 320, maxWidth: '100%', height: 32 }} />
          <span className="skeleton" style={{ width: 520, maxWidth: '100%', height: 16 }} />
        </div>
        <div className="panel" style={{ marginBottom: 16 }}>
          <div className="stack">
            <span className="skeleton" style={{ width: '40%', height: 22 }} />
            <span className="skeleton" style={{ width: '100%', height: 56 }} />
          </div>
        </div>
        <div className="review-grid" style={{ marginTop: 0 }}>
          <div className="panel stack">
            <span className="skeleton" style={{ width: '55%', height: 24 }} />
            <span className="skeleton" style={{ width: '100%', height: 180 }} />
            <span className="skeleton" style={{ width: '100%', height: 120 }} />
          </div>
          <div className="panel stack">
            <span className="skeleton" style={{ width: '55%', height: 24 }} />
            <span className="skeleton" style={{ width: '100%', height: 180 }} />
            <span className="skeleton" style={{ width: '100%', height: 120 }} />
          </div>
        </div>
      </main>
    </>
  );
}
