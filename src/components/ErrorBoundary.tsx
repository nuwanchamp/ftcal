import { Component, type ErrorInfo, type ReactNode } from 'react';
import { RotateCcw } from 'lucide-react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
  isPermissionError: boolean;
}

function parseErrorMessage(error: Error): { message: string; isPermissionError: boolean } {
  try {
    const parsed = JSON.parse(error.message) as {
      error?: string;
      operationType?: string;
      path?: string | null;
    };
    if (parsed && typeof parsed.error === 'string') {
      const lower = parsed.error.toLowerCase();
      const isPerm =
        lower.includes('permission') ||
        lower.includes('insufficient') ||
        lower.includes('unauthenticated');
      if (isPerm) {
        return {
          message:
            'Cloud sync was blocked by database permissions. Please sign in with a verified Google account or reload to continue offline.',
          isPermissionError: true,
        };
      }
      return {
        message: parsed.error,
        isPermissionError: false,
      };
    }
  } catch {
    // Not a JSON-wrapped Firestore error
  }
  return {
    message: error.message || 'An unexpected error occurred.',
    isPermissionError: false,
  };
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = {
    hasError: false,
    message: '',
    isPermissionError: false,
  };

  static getDerivedStateFromError(error: Error): State {
    const parsed = parseErrorMessage(error);
    return {
      hasError: true,
      message: parsed.message,
      isPermissionError: parsed.isPermissionError,
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('ErrorBoundary caught error:', error, info.componentStack);
  }

  private handleReset = (): void => {
    this.setState({ hasError: false, message: '', isPermissionError: false });
    window.location.reload();
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex min-h-screen w-screen items-center justify-center bg-[#14171b] px-5 text-[#f2f4f7]">
        <div className="w-full max-w-md rounded-2xl border border-white/12 bg-[#1c2026] p-6 shadow-2xl">
          <div className="mb-1 text-xs font-medium uppercase tracking-wider text-[#60a5fa]">
            Vecta Form
          </div>
          <h1 className="font-display text-lg font-semibold text-white">
            {this.state.isPermissionError ? 'Cloud Sync Unavailable' : 'Something Went Wrong'}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-[#a3adb8]">{this.state.message}</p>
          <button
            type="button"
            onClick={this.handleReset}
            className="mt-5 inline-flex items-center gap-2 rounded-xl bg-[#2563eb] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#3b82f6]"
          >
            <RotateCcw className="h-4 w-4" />
            Reload App
          </button>
        </div>
      </div>
    );
  }
}
