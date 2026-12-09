import {
  createNavigationContainerRef,
  StackActions,
  CommonActions,
} from '@react-navigation/native';
export const navigationRef = createNavigationContainerRef();
/** Pops the Login/Signup screens that sit on top of wherever the guest came from. */
export const closeAuthScreens = () => {
  const routes = navigationRef.getState()?.routes ?? [];
  let n = 0;
  for (
    let i = routes.length - 1;
    i >= 0 && (routes[i].name === 'Login' || routes[i].name === 'Signup');
    i -= 1
  )
    n += 1;
  if (n > 0) navigationRef.dispatch(StackActions.pop(n));
};

/** Back to one of the bottom tabs. Pops to the Tabs screen already in the history instead of stacking a second copy. */
export const goToTab = screen => {
  if (!navigationRef.isReady()) return;
  const has = (navigationRef.getRootState()?.routes ?? []).some(r => r.name === 'Tabs');
  if (has) navigationRef.dispatch(StackActions.popTo('Tabs', { screen }));
  else navigationRef.navigate('Tabs', { screen });
};

/**
 * After an order or booking is placed: history becomes [Tabs, <screen>], so Back from the result lands on the tab
 * the customer started from, never on the emptied Cart or the Checkout they just paid on.
 */
export const resetOverTabs = (name, params) => {
  if (!navigationRef.isReady()) return;
  const tabs = (navigationRef.getRootState()?.routes ?? []).find(r => r.name === 'Tabs');
  navigationRef.dispatch(CommonActions.reset({ index: 1, routes: [tabs || { name: 'Tabs' }, { name, params }] }));
};
