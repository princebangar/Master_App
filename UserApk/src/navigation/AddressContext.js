import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { useAuth } from './AuthContext';
import { listAddresses, saveAddress, deleteAddress, makeDefaultAddress } from '../api/commerce';

const AddressCtx = createContext({
  addresses: [],
  selected: null,
  loading: false,
  loaded: false,
  error: '',
  select: () => {},
  save: async () => null,
  remove: async () => {},
  reload: () => {},
});

export const formatAddress = a =>
  a ? [a.line1, a.landmark, [a.area, a.city].filter(Boolean).join(', '), a.pincode].filter(Boolean).join(', ') : '';

/** The signed-in customer's saved addresses, from the server. Guests have none. */
export function AddressProvider({ children }) {
  const { user } = useAuth();
  const uid = user ? String(user.id ?? user._id ?? 'u') : ''; // reload for another account, not for a new object of the same one
  const [addresses, setAddresses] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false); // the first load has finished: skeletons are for that one only, not for a pull or a reload
  const [error, setError] = useState('');

  const reload = useCallback(async () => {
    if (!user) {
      setAddresses([]);
      setSelectedId(null);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const list = await listAddresses();
      setAddresses(list);
      setSelectedId(cur => (list.some(a => a.id === cur) ? cur : list.find(a => a.isDefault)?.id ?? list[0]?.id ?? null));
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
      setLoaded(true);
    }
  }, [uid]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    reload();
  }, [reload]);

  /** Saves (create or edit) and selects it. Throws the server's message when it refuses. */
  const save = useCallback(async a => {
    const saved = await saveAddress(a);
    setAddresses(cur => (cur.some(x => x.id === saved.id) ? cur.map(x => (x.id === saved.id ? saved : x)) : [...cur, saved]));
    setSelectedId(saved.id);
    return saved.id;
  }, []);
  const remove = useCallback(async id => {
    await deleteAddress(id);
    setAddresses(cur => cur.filter(x => x.id !== id));
    setSelectedId(cur => (cur === id ? null : cur));
  }, []);
  const select = useCallback(id => {
    setSelectedId(id);
    makeDefaultAddress(id).catch(() => {});
  }, []);

  const value = useMemo(() => {
    const selected = addresses.find(a => a.id === selectedId) ?? addresses[0] ?? null;
    return { addresses, selected, loading, loaded, error, select, save, remove, reload };
  }, [addresses, selectedId, loading, loaded, error, select, save, remove, reload]);
  return <AddressCtx.Provider value={value}>{children}</AddressCtx.Provider>;
}
export const useAddresses = () => useContext(AddressCtx);
