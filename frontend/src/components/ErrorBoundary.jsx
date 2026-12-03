import React from 'react';

/** Without this, any rendering error unmounts the whole app and leaves a blank page. */
export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('UI crashed:', error, info?.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    if (this.props.fallback) return this.props.fallback(this.state.error, () => this.setState({ error: null }));
    return (
      <div style={{ padding: 32, maxWidth: 640, margin: '40px auto' }}>
        <h2>Something went wrong on this page</h2>
        <p className="muted">{String(this.state.error?.message || this.state.error)}</p>
        <button className="btn" onClick={() => window.location.reload()}>Reload</button>
      </div>
    );
  }
}
