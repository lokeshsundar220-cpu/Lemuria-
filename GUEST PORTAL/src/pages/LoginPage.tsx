import React, { useState, useRef } from 'react';

interface LoginPageProps {
  onLogin: (email: string, password: string, rememberMe: boolean) => Promise<void>;
  onNavigate: (route: string) => void;
  onToast: (msg: string) => void;
}

const SHOW_DEMO_CONTROLS =
  import.meta.env.DEV || import.meta.env.VITE_ENABLE_DEMO_CONTROLS === 'true';

export const LoginPage: React.FC<LoginPageProps> = ({
  onLogin,
  onNavigate,
  onToast
}) => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');
  const submittingRef = useRef(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || isSubmitting) return;

    const cleanEmail = email.trim();
    if (!cleanEmail || !password) {
      setError('Please enter both your email address and password.');
      return;
    }

    submittingRef.current = true;
    setIsSubmitting(true);
    setError('');
    try {
      await onLogin(cleanEmail, password, rememberMe);
    } catch (err: unknown) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'Unable to sign in right now. Please try again.';
      setError(message);
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <div className="split login-split">
      <div className="hero login-hero" style={{ display: 'flex', alignItems: 'flex-end' }}>
        <svg viewBox="0 0 600 300" aria-hidden="true">
          <circle cx="420" cy="90" r="46" fill="#D4A84F" opacity=".85" />
          <path
            d="M0 300V190h60v-60h70v60h40v-90h90v90h50v-40h80v40h60v-70h100v170z"
            fill="#0a2540"
          />
          <path d="M0 300V230h600v70z" fill="#0d2f4d" />
        </svg>
        <div className="in">
          <p style={{ color: 'var(--gold)' }}>Welcome back</p>
          <h1 className="login-hero-title">Your stay starts here.</h1>
        </div>
      </div>
      <div className="login-panel">
        <div className="form login-form">
          <h2>Guest sign in</h2>
          <form onSubmit={handleSubmit}>
            <label htmlFor="e">Email address</label>
            <input
              id="e"
              type="email"
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={isSubmitting}
              required
            />

            <label htmlFor="p">Password</label>
            <input
              id="p"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={isSubmitting}
              required
            />

            <label style={{ display: 'flex', gap: '10px', alignItems: 'center', fontWeight: 400 }}>
              <input
                type="checkbox"
                checked={showPassword}
                onChange={(e) => setShowPassword(e.target.checked)}
                disabled={isSubmitting}
                style={{ width: '22px', minHeight: '22px' }}
              />
              Show password
            </label>

            <label style={{ display: 'flex', gap: '10px', alignItems: 'center', fontWeight: 400 }}>
              <input
                type="checkbox"
                checked={rememberMe}
                onChange={(e) => setRememberMe(e.target.checked)}
                disabled={isSubmitting}
                style={{ width: '22px', minHeight: '22px' }}
              />
              Remember me
            </label>

            {error && <p className="box bad" role="alert">{error}</p>}

            <button
              type="submit"
              className="btn block"
              style={{ marginTop: '12px', gap: '10px' }}
              disabled={isSubmitting}
            >
              {isSubmitting ? (
                <>
                  <span className="btn-spinner" aria-hidden="true" />
                  Signing in…
                </>
              ) : (
                'Sign in'
              )}
            </button>

            <div className="row" style={{ marginTop: '14px', justifyContent: 'space-between' }}>
              <button
                type="button"
                style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', padding: 0 }}
                onClick={() => onNavigate('register')}
                disabled={isSubmitting}
              >
                Create account
              </button>
              <button
                type="button"
                style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', padding: 0 }}
                onClick={() => onToast('Please contact front desk or use email verification to recover access.')}
                disabled={isSubmitting}
              >
                Forgot password
              </button>
            </div>

            {SHOW_DEMO_CONTROLS && (
              <div style={{ marginTop: '20px', paddingTop: '16px', borderTop: '1px solid var(--line)' }}>
                <p className="mute small" style={{ marginBottom: '8px' }}>Demo guest accounts (dev only):</p>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn sm ghost"
                    style={{ fontSize: '0.75rem', padding: '4px 8px' }}
                    disabled={isSubmitting}
                    onClick={() => {
                      setEmail('s.malik@example.com');
                      setPassword('lemuria123');
                    }}
                  >
                    Sanjay Malik
                  </button>
                  <button
                    type="button"
                    className="btn sm ghost"
                    style={{ fontSize: '0.75rem', padding: '4px 8px' }}
                    disabled={isSubmitting}
                    onClick={() => {
                      setEmail('r.verma@example.com');
                      setPassword('lemuria123');
                    }}
                  >
                    Rahul Verma
                  </button>
                  <button
                    type="button"
                    className="btn sm ghost"
                    style={{ fontSize: '0.75rem', padding: '4px 8px' }}
                    disabled={isSubmitting}
                    onClick={() => {
                      setEmail('h.lindqvist@example.com');
                      setPassword('lemuria123');
                    }}
                  >
                    Hanna Lindqvist
                  </button>
                </div>
              </div>
            )}
          </form>
        </div>
      </div>
    </div>
  );
};
