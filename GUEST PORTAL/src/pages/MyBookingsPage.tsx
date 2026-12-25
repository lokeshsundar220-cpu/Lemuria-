import React, { useState } from 'react';
import { Reservation } from '../services/api';

interface MyBookingsPageProps {
  reservations: Reservation[];
  onNavigate: (route: string) => void;
}

const fmt = (d: string) =>
  d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';

export const MyBookingsPage: React.FC<MyBookingsPageProps> = ({ reservations, onNavigate }) => {
  const [activeTab, setActiveTab] = useState<'Upcoming' | 'Active' | 'Past' | 'Cancelled'>('Upcoming');

  const list = reservations.filter((r) => {
    const expired = Boolean(r.isExpired);
    if (activeTab === 'Upcoming') {
      return ['CHECK_IN_PENDING', 'BOOKED'].includes(r.status) && !expired;
    }
    if (activeTab === 'Active') {
      return r.status === 'CHECKED_IN';
    }
    if (activeTab === 'Past') {
      return r.status === 'CHECKED_OUT' || expired;
    }
    return r.status === 'CANCELLED';
  });

  const getStatusBadge = (status: string, isExpired?: boolean) => {
    if (isExpired) {
      return <span className="badge b-grey">Expired</span>;
    }
    switch (status) {
      case 'CHECK_IN_PENDING':
        return <span className="badge b-amber">Check-in pending</span>;
      case 'BOOKED':
        return <span className="badge b-blue">Booked</span>;
      case 'CHECKED_IN':
        return <span className="badge b-green">Active stay</span>;
      case 'CHECKED_OUT':
        return <span className="badge b-grey">Checked out</span>;
      default:
        return <span className="badge b-grey">{status}</span>;
    }
  };

  return (
    <>
      <h2>My bookings</h2>
      <div className="tabs">
        {(['Upcoming', 'Active', 'Past', 'Cancelled'] as const).map((tab) => (
          <button
            key={tab}
            className={tab === activeTab ? 'on' : ''}
            onClick={() => setActiveTab(tab)}
          >
            {tab}
          </button>
        ))}
      </div>

      {list.length > 0 ? (
        <div className="grid">
          {list.map((r) => (
            <article key={r.id} className="card pad">
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <b>{r.id}</b>
                {getStatusBadge(r.status, r.isExpired)}
              </div>
              <h3>{r.hotel}</h3>
              <p className="mute small">
                {r.hotelCity ? `${r.hotelCity} · ` : ''}{r.room} · {r.guests} guest(s)
                <br />
                {fmt(r.a)} → {fmt(r.b)}
              </p>
              <button
                className="btn sm ghost"
                style={{ color: 'var(--blue)' }}
                onClick={() => onNavigate('booking-details')}
              >
                View details
              </button>
            </article>
          ))}
        </div>
      ) : (
        <div className="card center">
          <div className="ic">✦</div>
          <h3>No {activeTab.toLowerCase()} bookings</h3>
          <p className="mute">Nothing to show here yet.</p>
          <button className="btn" onClick={() => onNavigate('hotels')}>
            Explore hotels
          </button>
        </div>
      )}
    </>
  );
};
