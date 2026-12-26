import React from 'react';
import { HotelArt } from '../components/HotelArt';
import { HotelCardImage } from '../components/HotelCardImage';

interface Hotel {
  id: string;
  _id?: string;
  name: string;
  city: string;
  rating: number;
  from: number;
  blurb: string;
  am: string[];
  imageUrl?: string;
  hotelCode?: string;
  code?: string;
  dining?: string;
  fac?: string;
  address?: string;
  phone?: string;
  email?: string;
}

interface Room {
  id: string;
  hotel: string;
  type: string;
  bed: string;
  guests: number;
  price: number;
  units: number;
  am: string[];
}

interface HotelDetailPageProps {
  hotel: Hotel;
  rooms: Room[];
  isRoomsLoading?: boolean;
  roomsError?: string | null;
  onRetryRooms?: () => void;
  onNavigate: (route: string) => void;
}

const inr = (n: number) => '₹' + Number(n).toLocaleString('en-IN');
const stars = (n: number) => '★'.repeat(n) + '☆'.repeat(5 - n);

export const HotelDetailPage: React.FC<HotelDetailPageProps> = ({
  hotel,
  rooms,
  isRoomsLoading = false,
  roomsError = null,
  onRetryRooms,
  onNavigate
}) => {
  const hotelIndex = ['grand', 'bay', 'hills'].indexOf(hotel.id);

  return (
    <>
      <div className="card">
        <HotelCardImage
          imageUrl={hotel.imageUrl}
          name={hotel.name}
          index={hotelIndex >= 0 ? hotelIndex : 0}
          height={280}
          aspectRatio="16 / 9"
        />
        <div className="pad">
          <span className="gold">{stars(hotel.rating)}</span>
          <h1 style={{ fontSize: '2.6rem' }}>{hotel.name}</h1>
          <p className="mute">{hotel.city}</p>
          <p>{hotel.blurb}</p>
          <p>
            <b>Amenities</b>{' '}
            {hotel.am.map((a) => (
              <span key={a} className="tag">
                {a}
              </span>
            ))}
          </p>
          <p>
            <b>Dining</b> {hotel.dining}
            <br />
            <b>Facilities</b> {hotel.fac}
          </p>
        </div>
      </div>

      <h2 style={{ marginTop: '32px' }}>Available rooms</h2>
      {isRoomsLoading ? (
        <div className="grid">
          {[1, 2].map((i) => (
            <div key={i} className="sk" style={{ height: '240px' }} />
          ))}
        </div>
      ) : roomsError ? (
        <div className="card center" style={{ border: '1px solid #f87171' }}>
          <div className="ic">⚠</div>
          <h3>Unable to load rooms</h3>
          <p className="mute">{roomsError}</p>
          {onRetryRooms && (
            <button className="btn gold" onClick={onRetryRooms}>
              Retry Loading Rooms
            </button>
          )}
        </div>
      ) : rooms.length > 0 ? (
        <div className="grid">
          {rooms.map((r, k) => (
            <article key={r.id} className="card">
              <HotelArt index={k + 1} height={130} />
              <div className="pad">
                <h3>{r.type}</h3>
                <p className="mute small">
                  {r.bed} · up to {r.guests} guests
                </p>
                <div>
                  {r.am.map((a) => (
                    <span key={a} className="tag">
                      {a}
                    </span>
                  ))}
                </div>
                <p>
                  <b style={{ fontSize: '1.3rem' }}>{inr(r.price)}</b>{' '}
                  <span className="mute small">per night</span>
                </p>
                <button
                  className="btn gold block"
                  onClick={() => onNavigate(`book/${hotel.id}/${r.id}`)}
                >
                  Book this room
                </button>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div className="card center">
          <div className="ic">✦</div>
          <h3>No rooms listed</h3>
          <p className="mute">This hotel has no rooms yet.</p>
        </div>
      )}
    </>
  );
};
