import { AppHeader } from '@/components/AppHeader';
import { EventsSkeleton } from '@/components/EventsScreen';

export default function EventsLoading() {
  return (
    <>
      <AppHeader />
      <main id="main-content" className="container page" aria-busy="true">
        <div className="page-header">
          <div className="stack stack--sm">
            <span className="skeleton" style={{ width: 180, height: 32 }} />
            <span className="skeleton" style={{ width: 360, maxWidth: '100%', height: 16 }} />
          </div>
          <span className="skeleton" style={{ width: 200, height: 44 }} />
        </div>
        <div className="panel" style={{ marginBottom: 18 }}>
          <div className="row">
            <span className="skeleton" style={{ width: 180, height: 44 }} />
            <span className="skeleton" style={{ width: 180, height: 44 }} />
            <span className="skeleton" style={{ width: 180, height: 44 }} />
          </div>
        </div>
        <div className="events-panel">
          <EventsSkeleton />
        </div>
      </main>
    </>
  );
}
