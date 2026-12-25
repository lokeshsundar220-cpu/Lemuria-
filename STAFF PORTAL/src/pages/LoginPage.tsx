import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Pill } from '../components/Pill';
import { checkBackendHealth } from '../services/api';

interface LoginPageProps {
  department: string;
  deptName: string;
  staffList: { id: string; name: string; department: string; enabled: string }[];
  busy: boolean;
  busyMsg: string;
  loginErr: string;
  onLogin: (sid: string, pw: string, rememberWorkspace: boolean) => void;
  onBack: () => void;
}

interface DemoPreset {
  id: string;
  name: string;
  hotel: string;
}

const SHOW_DEMO_CONTROLS =
  import.meta.env.DEV || import.meta.env.VITE_ENABLE_DEMO_CONTROLS === 'true';

const DEMO_STAFF_MAP: Record<string, DemoPreset[]> = {
  housekeeping: [
    { id: 'HIL-HK-001', name: 'Kavitha Raman', hotel: 'Lemuria Hills (Ooty)' },
    { id: 'GRD-HK-001', name: 'Priya Nair', hotel: 'Lemuria Grand (Chennai)' }
  ],
  maintenance: [
    { id: 'HIL-MT-001', name: 'Bala Murugan', hotel: 'Lemuria Hills (Ooty)' },
    { id: 'GRD-MT-001', name: 'Vikram Singh', hotel: 'Lemuria Grand (Chennai)' }
  ],
  fnb: [
    { id: 'HIL-FB-001', name: 'Divya Krishnan', hotel: 'Lemuria Hills (Ooty)' },
    { id: 'GRD-FB-001', name: 'Rohan Mehra', hotel: 'Lemuria Grand (Chennai)' }
  ],
  reception: [
    { id: 'HIL-RC-001', name: 'Lakshmi Iyer', hotel: 'Lemuria Hills (Ooty)' },
    { id: 'GRD-RC-001', name: 'Ananya Desai', hotel: 'Lemuria Grand (Chennai)' }
  ],
  manager: [
    { id: 'HIL-MG-001', name: 'Ganesh Subramanian', hotel: 'Lemuria Hills (Ooty)' },
    { id: 'GRD-MG-001', name: 'Rajesh Sharma', hotel: 'Lemuria Grand (Chennai)' }
  ]
};

export const LoginPage: React.FC<LoginPageProps> = ({
  department,
  deptName,
  staffList,
  busy,
  busyMsg,
  loginErr,
  onLogin,
  onBack
}) => {
  const normDept = department.toLowerCase();
  const presets = DEMO_STAFF_MAP[normDept] || [];
  const deptStaff = staffList.filter((x) => x.department.toLowerCase() === normDept);
  const placeholderId = deptStaff[0]?.id || (SHOW_DEMO_CONTROLS ? presets[0]?.id : '') || 'Staff ID or email';

  const [sid, setSid] = useState('');
  const [pw, setPw] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [rememberWorkspace, setRememberWorkspace] = useState(true);
  const [healthState, setHealthState] = useState<'checking' | 'online' | 'degraded' | 'offline'>('checking');
  const [healthMsg, setHealthMsg] = useState('');
  const submittingRef = useRef(false);

  const verifyHealth = useCallback(async () => {
    setHealthState('checking');
    setHealthMsg('');
    const result = await checkBackendHealth(8000);
    setHealthState(result.state);
    setHealthMsg(result.message || '');
  }, []);

  useEffect(() => {
    void verifyHealth();
  }, [verifyHealth]);

  useEffect(() => {
    if (!busy) {
      submittingRef.current = false;
    }
  }, [busy]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || submittingRef.current) return;
    const trimmedId = sid.trim();
    if (!trimmedId || !pw) return;
    submittingRef.current = true;
    onLogin(trimmedId, pw, rememberWorkspace);
  };

  const statusPillLabel =
    healthState === 'online'
      ? 'SYSTEM ONLINE'
      : healthState === 'degraded'
      ? 'DB OFFLINE'
      : healthState === 'offline'
      ? 'SYSTEM OFFLINE'
      : 'CHECKING…';

  return (
    <div className="login">
      <div className="lh">
        <div className="brand login-brand">
          LEMURIA<small>HOTEL OPERATIONS PLATFORM</small>
        </div>
        <h1 className="serif login-title">
          Operational Command Center
        </h1>
        <p style={{ maxWidth: '440px', color: '#b5c7db', fontSize: '15px', lineHeight: 1.6 }}>
          Coordinate five-star hotel operations, staff dispatching, guest arrivals, and feedback from
          one unified console.
        </p>
        <div style={{ marginTop: '24px' }}>
          <button className="btn gh sm" onClick={onBack} disabled={busy}>
            ← Return to Workspace Portal
          </button>
        </div>
      </div>

      <div className="lr">
        <div className="card">
          <div className="row bt">
            <b style={{ letterSpacing: '2px', fontSize: '13px' }}>SECURE STAFF WORKSPACE</b>
            <div className="row" style={{ gap: '6px' }}>
              <Pill label={statusPillLabel} />
              {(healthState === 'offline' || healthState === 'degraded') && (
                <button
                  type="button"
                  className="btn sm gh"
                  style={{ padding: '2px 8px', fontSize: '11px' }}
                  onClick={() => void verifyHealth()}
                >
                  Recheck
                </button>
              )}
            </div>
          </div>

          {healthMsg ? (
            <div className="mu" style={{ fontSize: '11.5px', color: '#f5b7b1', marginTop: '6px' }}>
              {healthMsg}
            </div>
          ) : null}

          <div style={{ margin: '14px 0 10px' }}>
            <Pill label={`${deptName} Workspace`} colorVar="--gd" />
          </div>

          {loginErr ? <div className="login-err" role="alert">⚠ {loginErr}</div> : null}

          <form onSubmit={handleSubmit}>
            <label className="l">Email or Staff ID</label>
            <input
              name="sid"
              autoComplete="username"
              placeholder={placeholderId}
              value={sid}
              onChange={(e) => setSid(e.target.value)}
              disabled={busy}
              required
            />

            <label className="l">Password</label>
            <input
              name="pw"
              type={showPw ? 'text' : 'password'}
              autoComplete="current-password"
              placeholder="••••••••"
              value={pw}
              onChange={(e) => setPw(e.target.value)}
              disabled={busy}
              required
            />

            <div className="row bt" style={{ margin: '14px 0', fontSize: '13px' }}>
              <label style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <input
                  type="checkbox"
                  style={{ width: 'auto' }}
                  checked={showPw}
                  onChange={(e) => setShowPw(e.target.checked)}
                  disabled={busy}
                />{' '}
                Show password
              </label>
              <label style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <input
                  type="checkbox"
                  style={{ width: 'auto' }}
                  checked={rememberWorkspace}
                  onChange={(e) => setRememberWorkspace(e.target.checked)}
                  disabled={busy}
                />{' '}
                Remember workspace
              </label>
            </div>

            <button
              type="submit"
              className="btn gd"
              style={{ width: '100%', padding: '12px', fontSize: '14px' }}
              disabled={busy}
            >
              {busy ? (
                <>
                  <span className="spinner"></span> {busyMsg || 'Authenticating…'}
                </>
              ) : (
                'SIGN IN TO WORKSPACE'
              )}
            </button>
          </form>

          {SHOW_DEMO_CONTROLS && presets.length > 0 && (
            <div
              className="mu"
              style={{ fontSize: '12px', marginTop: '16px', textAlign: 'center', lineHeight: 1.6 }}
            >
              <div style={{ fontWeight: 600, color: 'var(--gd)', marginBottom: '4px' }}>
                Demo Staff Profiles for {deptName} (dev only):
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', margin: '8px 0' }}>
                {presets.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="btn sm gh"
                    disabled={busy}
                    style={{
                      justifyContent: 'space-between',
                      padding: '6px 12px',
                      fontSize: '12px',
                      borderColor: sid === p.id ? 'var(--gd)' : 'var(--ln)'
                    }}
                    onClick={() => setSid(p.id)}
                  >
                    <span><b>{p.id}</b> · {p.name}</span>
                    <span style={{ fontSize: '11px', opacity: 0.8 }}>{p.hotel}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
