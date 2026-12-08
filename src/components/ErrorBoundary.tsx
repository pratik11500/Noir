import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
  fallbackTitle?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

function parseFriendlyError(error: Error): string {
  try {
    const parsed = JSON.parse(error.message) as { error?: string; operationType?: string; path?: string };
    if (parsed && typeof parsed.error === 'string') {
      if (parsed.error.toLowerCase().includes('permission') || parsed.error.includes('insufficient')) {
        return 'Database permission denied. Sign in with the authorized admin Google account to manage cloud-synced cookies.';
      }
      return parsed.error;
    }
  } catch {
    // Plain error message
  }
  return error.message || 'An unexpected error occurred while rendering this section.';
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: parseFriendlyError(error),
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('UI ErrorBoundary caught:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="max-w-xl mx-auto my-12 p-6 bg-[#0B0B0A] border border-[#2C1818] rounded-md">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-[#F87171] shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <h2 className="font-display text-base font-semibold text-[#F4F2EC]">
                {this.props.fallbackTitle || 'Something went wrong'}
              </h2>
              <p className="mt-1.5 text-sm text-[#A5A49E] leading-relaxed">{this.state.message}</p>
              <button
                type="button"
                onClick={() => this.setState({ hasError: false, message: '' })}
                className="mt-4 inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-md bg-[#181816] border border-[#2A2A27] text-[#F4F2EC] hover:border-[var(--accent)] transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                Try Again
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
