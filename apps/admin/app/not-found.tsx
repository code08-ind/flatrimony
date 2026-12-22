import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="status-page">
      <div className="empty">
        <h1 className="empty-title">Page not found</h1>
        <p className="muted">The link may be old, or the item may have been removed.</p>
        <Link href="/">Go to the overview</Link>
      </div>
    </main>
  );
}
