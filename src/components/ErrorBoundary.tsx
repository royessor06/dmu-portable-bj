import {Component, type ErrorInfo, type ReactNode} from 'react';
import {AlertTriangle, RotateCcw} from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || 'Erreur applicative inattendue.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('DMU ErrorBoundary caught:', error, info);
  }

  render() {
    if (this.state.hasError) {
      let parsedError: {error?: string; operationType?: string; path?: string} | null = null;
      try {
        parsedError = JSON.parse(this.state.message);
      } catch {
        parsedError = null;
      }

      return (
        <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
          <div className="max-w-lg w-full rounded-2xl border border-red-200 bg-white p-8 space-y-4">
            <div className="flex items-center gap-3 text-red-700">
              <AlertTriangle className="h-6 w-6 shrink-0" />
              <h1 className="font-display text-lg font-bold text-slate-900">
                Incident de sécurité ou de synchronisation Firestore
              </h1>
            </div>
            <p className="text-sm text-slate-600">
              {parsedError?.error || this.state.message}
            </p>
            {parsedError?.path && (
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 font-mono text-xs text-slate-700">
                Opération : {parsedError.operationType} · Chemin : {parsedError.path}
              </div>
            )}
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-800"
            >
              <RotateCcw className="h-4 w-4" />
              Recharger l’application
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
