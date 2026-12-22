import React from 'react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error?.message || 'Unexpected application error.' };
  }

  render() {
    if (this.state.hasError) {
      let readable = this.state.message;
      try {
        const parsed = JSON.parse(this.state.message);
        if (parsed?.error) {
          readable = `${parsed.operationType || 'operation'} failed on ${parsed.path || 'database'}: ${parsed.error}`;
        }
      } catch {
        // plain string message
      }

      const isChunkError =
        /Failed to fetch dynamically imported module/i.test(readable) ||
        /Importing a module script failed/i.test(readable) ||
        /Loading chunk [\d]+ failed/i.test(readable);

      const handleReload = async () => {
        try {
          if ('caches' in window) {
            const keys = await window.caches.keys();
            await Promise.all(keys.map((k) => window.caches.delete(k)));
          }
        } catch {
          // ignore cache clear errors
        }
        window.location.reload();
      };

      return (
        <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-white border border-red-200 rounded-lg p-6 shadow-sm">
            <h2 className="text-lg font-semibold text-slate-900">
              {isChunkError ? 'App updated — reload required' : 'Something needs attention'}
            </h2>
            <p className="mt-2 text-sm text-red-700 break-words">
              {isChunkError
                ? 'A newer version of this screen was loaded. Click Reload Application to open the latest version.'
                : readable}
            </p>
            <p className="mt-3 text-xs text-slate-500">
              Your existing cloud records remain safe and untouched. Reload the page to continue.
            </p>
            <button
              type="button"
              onClick={handleReload}
              className="mt-4 px-4 py-2 text-sm font-medium bg-teal-700 text-white rounded-md hover:bg-teal-800 cursor-pointer"
            >
              Reload Application
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
