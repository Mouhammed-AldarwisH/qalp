import { Component, ErrorInfo, ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  errorText: string;
  copied: boolean;
}

export default class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, errorText: '', copied: false };
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return {
      hasError: true,
      errorText: `${error?.name ?? 'Error'}: ${error?.message ?? 'unknown'}\n\n${error?.stack ?? ''}`.trim(),
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ErrorBoundary]', error, info);
  }

  handleCopy = () => {
    const { errorText } = this.state;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(errorText).then(() => {
        this.setState({ copied: true });
        setTimeout(() => this.setState({ copied: false }), 2500);
      }).catch(() => this.fallbackCopy(errorText));
    } else {
      this.fallbackCopy(errorText);
    }
  };

  fallbackCopy(text: string) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    this.setState({ copied: true });
    setTimeout(() => this.setState({ copied: false }), 2500);
  }

  render() {
    const { hasError, errorText, copied } = this.state;

    if (!hasError) return this.props.children;

    return (
      <div
        dir="rtl"
        style={{
          minHeight: '100dvh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#f1f5f9',
          padding: '1.5rem',
          fontFamily: 'system-ui, sans-serif',
        }}
      >
        <div
          style={{
            background: '#fff',
            borderRadius: '1rem',
            boxShadow: '0 4px 24px rgba(0,0,0,0.10)',
            padding: '2rem',
            maxWidth: '520px',
            width: '100%',
            border: '1px solid #fee2e2',
          }}
        >
          {/* Title */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginBottom: '0.75rem' }}>
            <span style={{ fontSize: '1.5rem' }}>⚠️</span>
            <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, color: '#991b1b' }}>
              حدث خطأ غير متوقع
            </h2>
          </div>

          <p style={{ margin: '0 0 1rem', fontSize: '0.85rem', color: '#475569', lineHeight: '1.6' }}>
            يرجى نسخ تفاصيل الخطأ أدناه وإرسالها لنا حتى نتمكن من إصلاحه في أقرب وقت.
          </p>

          {/* Error box */}
          <pre
            style={{
              background: '#fef2f2',
              border: '1px solid #fecaca',
              borderRadius: '0.5rem',
              padding: '0.75rem',
              fontSize: '0.72rem',
              color: '#7f1d1d',
              overflowX: 'auto',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-all',
              maxHeight: '180px',
              overflowY: 'auto',
              userSelect: 'text',
              marginBottom: '1rem',
            }}
          >
            {errorText}
          </pre>

          {/* Copy button */}
          <button
            onClick={this.handleCopy}
            style={{
              width: '100%',
              padding: '0.65rem 1rem',
              borderRadius: '0.6rem',
              border: 'none',
              cursor: 'pointer',
              fontSize: '0.875rem',
              fontWeight: 700,
              transition: 'background 0.2s',
              background: copied ? '#059669' : '#dc2626',
              color: '#fff',
            }}
          >
            {copied ? '✅ تم النسخ!' : '📋 نسخ تفاصيل الخطأ'}
          </button>
        </div>
      </div>
    );
  }
}
