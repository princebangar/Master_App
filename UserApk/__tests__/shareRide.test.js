import { shareRide } from '../src/api/taxi';
import { api } from '../src/api/client';

jest.mock('../src/api/client', () => ({
  ...jest.requireActual('../src/api/client'),
  api: jest.fn(),
}));
jest.mock('../src/config', () => ({ API_URL: 'http://10.0.0.5:5000/api/v1', MEDIA_API: 'http://10.0.0.5:5000/api/v1' }));

test('the share link opens the page that follows the ride and holds only the random token', async () => {
  api.mockResolvedValueOnce({ token: 'abc_DEF-123', expiresAt: '2026-11-20T18:00:00Z' });
  const r = await shareRide('ride1', 2);
  expect(api).toHaveBeenCalledWith('/taxi/safety/trip/share', { method: 'POST', body: { rideId: 'ride1', hours: 2 } });
  expect(r.url).toBe('http://10.0.0.5:5000/api/v1/taxi/safety/track/abc_DEF-123');
});

test('a refusal (no trip in progress) reaches the caller with the server message', async () => {
  api.mockRejectedValueOnce(new Error('There is no trip in progress to share'));
  await expect(shareRide('ride1')).rejects.toThrow(/no trip in progress/);
});
