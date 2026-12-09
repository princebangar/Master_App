/**
 * @format
 */
import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import App from '../App';
test('renders correctly', async () => {
  let tree;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(<App />);
  });
  // unmount so the app's timers (splash, push permission ask) are cleared before jest tears the environment down
  await ReactTestRenderer.act(() => {
    tree.unmount();
  });
});
