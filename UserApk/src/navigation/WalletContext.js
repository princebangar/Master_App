import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { useAuth } from './AuthContext';
import { useWalletEnabled } from './AppConfigContext';
import { getWallet, getWalletTransactions } from '../api/commerce';

const WalletCtx = createContext({
  balance: 0,
  txns: [],
  loading: false,
  loaded: false,
  error: '',
  reload: async () => {},
});

const when = d => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '');

/** The customer's wallet, from the server. Money only moves on the server; the app reads the balance and the history. */
export function WalletProvider({ children }) {
  const { user } = useAuth();
  const uid = user ? String(user.id ?? user._id ?? 'u') : ''; // reload for another account, not for a new object of the same one
  const walletOn = useWalletEnabled();
  const [balance, setBalance] = useState(0);
  const [txns, setTxns] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false); // the first load has finished: skeletons are for that one only, not for a pull or a reload
  const [error, setError] = useState('');

  const reload = useCallback(async () => {
    // no wallet for this customer (not signed in, or the admin has the wallet switched off): nothing to fetch
    if (!user || !walletOn) {
      setBalance(0);
      setTxns([]);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const [b, t] = await Promise.all([getWallet(), getWalletTransactions()]);
      setBalance(b);
      // newest first: the balance right after a row is today's balance minus every move that came after it
      let after = Number(b) || 0;
      setTxns(
        t.map((x, i) => {
          const amt = Number(x.amount) || 0;
          const credit = x.type !== 'deduction' && x.type !== 'debit' && x.kind !== 'debit';
          const row = {
            id: String(x._id || x.id || i),
            t: x.title || x.description || (credit ? 'Wallet credit' : 'Payment'),
            note: x.title && x.description && x.description !== x.title ? x.description : '',
            d: when(x.createdAt || x.at),
            at: x.createdAt || x.at || null,
            amt,
            credit,
            type: x.type || (credit ? 'addition' : 'deduction'),
            status: x.status || 'Completed',
            orderId: x.metadata?.orderId || null,
            orderNumber: x.orderNumber || null,
            orderType: x.metadata?.orderType || x.metadata?.vertical || null,
            paymentId: x.razorpayPaymentId || null,
            gatewayOrderId: x.razorpayOrderId || null,
            balanceAfter: Math.round(after * 100) / 100,
          };
          after -= credit ? amt : -amt;
          return row;
        }),
      );
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
      setLoaded(true);
    }
  }, [uid, walletOn]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    reload();
  }, [reload]);

  const value = useMemo(
    () => ({ balance, txns, loading, loaded, error, reload }),
    [balance, txns, loading, loaded, error, reload],
  );
  return <WalletCtx.Provider value={value}>{children}</WalletCtx.Provider>;
}
export const useWallet = () => useContext(WalletCtx);
