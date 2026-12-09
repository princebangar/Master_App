import { mapRide, placeName, cityName } from '../src/api/rideMapper';

// A ride's title used the first comma part of the drop address, so "242, Sindhi Colony, Ujjain" read "Outstation to 242".
describe('ride titles name a place, not a house number', () => {
  test('placeName skips the house number', () => {
    expect(placeName('242, Sindhi Colony, Ujjain')).toBe('Sindhi Colony');
    expect(placeName('17/C, New Palasia, Indore')).toBe('New Palasia');
    expect(placeName('Vijay Nagar, Indore')).toBe('Vijay Nagar');
    expect(placeName('42')).toBe('42'); // nothing better to show
  });

  test('cityName is the town, not the country or the state with its pincode', () => {
    expect(cityName('242, Sindhi Colony, Ujjain')).toBe('Ujjain');
    expect(cityName('242, Sindhi Colony, Ujjain, Madhya Pradesh 456010, India')).toBe('Ujjain');
    expect(cityName('Bhopal, Madhya Pradesh')).toBe('Bhopal');
    expect(cityName('MG Road, Indore, Madhya Pradesh, India')).toBe('Indore');
  });

  test('titles per service', () => {
    expect(mapRide({ _id: 'a', serviceType: 'outstation', dropAddress: '242, Sindhi Colony, Ujjain' }).title).toBe('Outstation to Ujjain');
    expect(mapRide({ _id: 'b', serviceType: 'parcel', dropAddress: '12 Test Lane, Vijay Nagar, Indore' }).title).toBe('Parcel to Vijay Nagar');
    expect(mapRide({ _id: 'c', dropAddress: '17/C, New Palasia, Indore' }).title).toBe('To New Palasia');
    expect(mapRide({ _id: 'd' }).title).toBe('Taxi ride');
  });
});
